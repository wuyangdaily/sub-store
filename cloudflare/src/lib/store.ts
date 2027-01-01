import {
  BUILTIN_TEMPLATE_IDS,
  BUILTIN_TEMPLATES,
  DEFAULT_TEMPLATE_CONFIG,
  DEFAULT_TEMPLATE_ID,
} from "./defaults";
import {
  assertCollectionSourceCount,
  assertD1RowSize,
  assertD1TextSize,
  MAX_COLLECTION_SOURCES,
} from "./limits";
import { normalizeTargetAlias } from "./targets";
import {
  hashShareToken,
  listSharesForBackup,
  restoreDownloadGrantStatement,
} from "./compatibility-resources";
import type {
  AppSettings,
  AppConfig,
  CollectionRecord,
  FileProcessAction,
  FileRecord,
  FilterRule,
  SourceRecord,
  SubscriptionCollection,
  SubscriptionSource,
  SubscriptionTarget,
  TemplateRecord,
} from "../types";

type JsonObject = Record<string, unknown>;

type SourceRow = {
  id: string;
  name: string;
  type: string;
  url: string;
  content?: string;
  enabled: number;
  filters_json: string;
  meta_json?: string;
  created_at: number;
  updated_at: number;
};

type CollectionRow = {
  id: string;
  name: string;
  source_ids_json: string;
  filters_json: string;
  template_id: string;
  ignore_failed: number;
  enabled: number;
  meta_json?: string;
  created_at: number;
  updated_at: number;
};

type TemplateRow = {
  id: string;
  name: string;
  target: string;
  config_json?: string;
  created_at: number;
  updated_at: number;
};

type FileRow = {
  id: string;
  display_name: string;
  type: string;
  source: string;
  source_type: string;
  source_name: string;
  mode: string;
  url: string;
  content?: string;
  process_json: string;
  meta_json?: string;
  created_at: number;
  updated_at: number;
};

type SettingsRow = {
  id: string;
  value_json: string;
  updated_at: number;
};

const SETTINGS_ID = "default";

// Explicit column projections: list queries omit the large content/config
// columns (detail queries load them), so opening the panel never pulls
// every local subscription/file/template body out of D1.
const SOURCE_COLUMNS =
  "id, name, type, url, content, enabled, filters_json, meta_json, created_at, updated_at";
const SOURCE_SUMMARY_COLUMNS =
  "id, name, type, url, enabled, filters_json, meta_json, created_at, updated_at";
const COLLECTION_COLUMNS =
  "id, name, source_ids_json, filters_json, template_id, ignore_failed, enabled, meta_json, created_at, updated_at";
const TEMPLATE_COLUMNS = "id, name, target, config_json, created_at, updated_at";
const TEMPLATE_SUMMARY_COLUMNS = "id, name, target, created_at, updated_at";
const FILE_COLUMNS =
  "id, display_name, type, source, source_type, source_name, mode, url, content, process_json, meta_json, created_at, updated_at";
const FILE_SUMMARY_COLUMNS =
  "id, display_name, type, source, source_type, source_name, mode, url, process_json, meta_json, created_at, updated_at";

export class StorageImportError extends Error {}

/** A concurrent write won the race; the caller should reload and retry. */
export class ConflictError extends Error {}

/**
 * Write options for the prepare/upsert pairs:
 * - insertOnly: INSERT ... ON CONFLICT DO NOTHING, so a create that
 *   raced another create fails instead of silently overwriting it
 *   (the old check-then-upsert window).
 * - expectedUpdatedAt: UPDATE ... WHERE updated_at = ?, so a PATCH
 *   built from a stale read fails instead of whole-row overwriting a
 *   concurrent edit. updated_at doubles as the row version; writers
 *   bump it monotonically (max(now, previous + 1)) so two writes in
 *   the same millisecond still produce distinct versions.
 */
export type WriteOptions = {
  createdAt?: number;
  insertOnly?: boolean;
  expectedUpdatedAt?: number;
  /** Current id when a PATCH renames the record (case changes included). */
  renameFrom?: string;
};

function nextUpdatedAt(existingUpdatedAt: number | undefined, now = Date.now()) {
  return existingUpdatedAt === undefined ? now : Math.max(now, existingUpdatedAt + 1);
}

function assertWriteApplied(changes: number, options: WriteOptions, label: string) {
  if (changes > 0) return;
  if (options.insertOnly) throw new ConflictError(`${label} already exists`);
  if (options.expectedUpdatedAt !== undefined) {
    throw new ConflictError(`${label} was modified concurrently; reload and retry`);
  }
}

/**
 * Reference rewrites for a record rename, run in the same batch as the
 * row update: share grants and legacy share tokens follow the new id,
 * files pointing at the record follow, and (for sources) collections
 * listing the old id in source_ids_json are rewritten. Ids are
 * case-sensitive, so even a case-only rename (daily -> Daily) rewrites.
 */
async function renameReferenceStatements(
  env: SubStoreEnv,
  kind: "source" | "collection",
  oldId: string,
  newId: string,
) {
  if (oldId === newId) return [];
  const statements = [
    env.DB.prepare(
      "UPDATE download_grants SET resource_id = ? WHERE resource_type = ? AND resource_id = ?",
    ).bind(newId, kind, oldId),
    env.DB.prepare(
      "UPDATE legacy_share_tokens SET resource_id = ? WHERE resource_type = ? AND resource_id = ?",
    ).bind(newId, kind, oldId),
    kind === "collection"
      ? env.DB.prepare(
          "UPDATE files SET source_name = ? WHERE source_type = 'collection' AND source_name = ?",
        ).bind(newId, oldId)
      : env.DB.prepare(
          "UPDATE files SET source_name = ? WHERE source_type <> 'collection' AND source_name = ?",
        ).bind(newId, oldId),
  ];
  if (kind === "source") {
    for (const collection of await listCollections(env)) {
      if (!collection.sourceIds.includes(oldId)) continue;
      statements.push(
        env.DB.prepare("UPDATE collections SET source_ids_json = ? WHERE id = ?").bind(
          JSON.stringify(collection.sourceIds.map((id) => (id === oldId ? newId : id))),
          collection.id,
        ),
      );
    }
  }
  return statements;
}

export async function getAppConfig(env: SubStoreEnv): Promise<AppConfig> {
  const [sources, collections, templates, files, settings] = await Promise.all([
    listSources(env, { includeContent: true }),
    listCollections(env),
    listTemplates(env, { includeConfig: true }),
    listFiles(env, { includeContent: true }),
    readSettings(env),
  ]);
  return { sources, collections, templates, files, settings };
}

/**
 * Source list. By default this is the summary projection (no content
 * column; records carry contentOmitted) used by the panel list, tags and
 * cache clearing. Pass includeContent only where bodies are really
 * needed (export, subscription builds over all sources).
 */
export async function listSources(
  env: SubStoreEnv,
  options: { includeContent?: boolean; limit?: number } = {},
) {
  const columns = options.includeContent ? SOURCE_COLUMNS : SOURCE_SUMMARY_COLUMNS;
  const rows =
    options.limit === undefined
      ? await env.DB.prepare(
          `SELECT ${columns} FROM sources ORDER BY created_at ASC`,
        ).all<SourceRow>()
      : await env.DB.prepare(`SELECT ${columns} FROM sources ORDER BY created_at ASC LIMIT ?`)
          .bind(options.limit)
          .all<SourceRow>();
  return rows.results.map((row) => sourceFromRow(row, !options.includeContent));
}

/** Lightweight id/name listing that avoids loading every source's content. */
export async function listSourceNames(env: SubStoreEnv) {
  const rows = await env.DB.prepare("SELECT id, name FROM sources").all<{
    id: string;
    name: string;
  }>();
  return rows.results;
}

export async function sortSources(env: SubStoreEnv, ids: string[]) {
  const now = Date.now();
  const statements = ids.map((id, index) =>
    env.DB.prepare("UPDATE sources SET created_at = ?, updated_at = ? WHERE id = ?").bind(
      now + index,
      now,
      id,
    ),
  );
  if (statements.length > 0) await env.DB.batch(statements);
  return listSources(env);
}

export async function upsertSource(
  env: SubStoreEnv,
  input: Partial<SourceRecord>,
  options: WriteOptions = {},
) {
  const { source, statement, statements } = await prepareSourceUpsert(env, input, options);
  const results = await env.DB.batch([statement, ...statements]);
  assertWriteApplied(results[0].meta.changes, options, "Source id");
  return source;
}

/** Builds the upsert without running it so callers can run it inside a larger D1 batch. */
export async function prepareSourceUpsert(
  env: SubStoreEnv,
  input: Partial<SourceRecord>,
  options: WriteOptions = {},
) {
  const now = Date.now();
  const id = toId(input.id || input.name || "source");
  const existing = await getSource(env, options.renameFrom || id);
  const source: SourceRecord = {
    id,
    name: stringValue(input.name, existing?.name || id),
    type: input.type === "local" ? "local" : "remote",
    url: stringValue(input.url, existing?.url || ""),
    content: stringValue(input.content, existing?.content || ""),
    enabled: input.enabled ?? existing?.enabled ?? true,
    filters: normalizeFilters(input.filters || existing?.filters || []),
    meta: normalizeMeta(input.meta, existing?.meta),
    createdAt: existing?.createdAt || options.createdAt || now,
    updatedAt: nextUpdatedAt(existing?.updatedAt, now),
  };
  return {
    source,
    statement: sourceUpsertStatement(env, source, options),
    statements: options.renameFrom
      ? await renameReferenceStatements(env, "source", options.renameFrom, id)
      : [],
  };
}

function sourceUpsertStatement(env: SubStoreEnv, source: SourceRecord, options: WriteOptions = {}) {
  const filtersJson = JSON.stringify(source.filters);
  const metaJson = JSON.stringify(source.meta);
  assertD1TextSize(source.content, "Source content");
  assertD1TextSize(source.url, "Source url");
  assertD1TextSize(filtersJson, "Source filters");
  assertD1TextSize(metaJson, "Source meta");
  assertD1RowSize(
    [source.id, source.name, source.type, source.url, source.content, filtersJson, metaJson],
    "Source",
  );
  if (options.expectedUpdatedAt !== undefined) {
    return env.DB.prepare(
      `UPDATE sources SET id = ?, name = ?, type = ?, url = ?, content = ?, enabled = ?,
         filters_json = ?, meta_json = ?, updated_at = ?
       WHERE id = ? AND updated_at = ?`,
    ).bind(
      source.id,
      source.name,
      source.type,
      source.url,
      source.content,
      boolInt(source.enabled),
      filtersJson,
      metaJson,
      source.updatedAt,
      options.renameFrom || source.id,
      options.expectedUpdatedAt,
    );
  }
  return env.DB.prepare(
    `INSERT INTO sources (id, name, type, url, content, enabled, filters_json, meta_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) ${
       options.insertOnly
         ? "DO NOTHING"
         : `DO UPDATE SET
       name = excluded.name,
       type = excluded.type,
       url = excluded.url,
       content = excluded.content,
       enabled = excluded.enabled,
       filters_json = excluded.filters_json,
       meta_json = excluded.meta_json,
       updated_at = excluded.updated_at`
     }`,
  ).bind(
    source.id,
    source.name,
    source.type,
    source.url,
    source.content,
    boolInt(source.enabled),
    filtersJson,
    metaJson,
    source.createdAt,
    source.updatedAt,
  );
}

export async function getSource(env: SubStoreEnv, id: string) {
  const row = await env.DB.prepare(`SELECT ${SOURCE_COLUMNS} FROM sources WHERE id = ?`)
    .bind(id)
    .first<SourceRow>();
  return row ? sourceFromRow(row) : undefined;
}

export async function listCollections(env: SubStoreEnv, options: { limit?: number } = {}) {
  const rows =
    options.limit === undefined
      ? await env.DB.prepare(
          `SELECT ${COLLECTION_COLUMNS} FROM collections ORDER BY created_at ASC`,
        ).all<CollectionRow>()
      : await env.DB.prepare(
          `SELECT ${COLLECTION_COLUMNS} FROM collections ORDER BY created_at ASC LIMIT ?`,
        )
          .bind(options.limit)
          .all<CollectionRow>();
  return rows.results.map(collectionFromRow);
}

export async function sortCollections(env: SubStoreEnv, ids: string[]) {
  const now = Date.now();
  const statements = ids.map((id, index) =>
    env.DB.prepare("UPDATE collections SET created_at = ?, updated_at = ? WHERE id = ?").bind(
      now + index,
      now,
      id,
    ),
  );
  if (statements.length > 0) await env.DB.batch(statements);
  return listCollections(env);
}

export async function upsertCollection(
  env: SubStoreEnv,
  input: Partial<CollectionRecord>,
  options: WriteOptions = {},
) {
  const { collection, statement, statements } = await prepareCollectionUpsert(env, input, options);
  const results = await env.DB.batch([statement, ...statements]);
  assertWriteApplied(results[0].meta.changes, options, "Collection id");
  return collection;
}

/** Builds the upsert without running it so callers can run it inside a larger D1 batch. */
export async function prepareCollectionUpsert(
  env: SubStoreEnv,
  input: Partial<CollectionRecord>,
  options: WriteOptions = {},
) {
  const now = Date.now();
  const id = toId(input.id || input.name || "collection");
  const existing = await getCollection(env, options.renameFrom || id);
  const collection: CollectionRecord = {
    id,
    name: stringValue(input.name, existing?.name || id),
    sourceIds: stringArray(input.sourceIds || existing?.sourceIds || []),
    filters: normalizeFilters(input.filters || existing?.filters || []),
    templateId: stringValue(input.templateId, existing?.templateId || DEFAULT_TEMPLATE_ID),
    ignoreFailed: input.ignoreFailed ?? existing?.ignoreFailed ?? true,
    enabled: input.enabled ?? existing?.enabled ?? true,
    meta: normalizeMeta(input.meta, existing?.meta),
    createdAt: existing?.createdAt || options.createdAt || now,
    updatedAt: nextUpdatedAt(existing?.updatedAt, now),
  };
  return {
    collection,
    statement: collectionUpsertStatement(env, collection, options),
    statements: options.renameFrom
      ? await renameReferenceStatements(env, "collection", options.renameFrom, id)
      : [],
  };
}

function collectionUpsertStatement(
  env: SubStoreEnv,
  collection: CollectionRecord,
  options: WriteOptions = {},
) {
  assertCollectionSourceCount(
    collection.sourceIds.length,
    `Collection ${collection.name || collection.id}`,
  );
  const sourceIdsJson = JSON.stringify(collection.sourceIds);
  const filtersJson = JSON.stringify(collection.filters);
  const metaJson = JSON.stringify(collection.meta);
  assertD1TextSize(sourceIdsJson, "Collection sourceIds");
  assertD1TextSize(filtersJson, "Collection filters");
  assertD1TextSize(metaJson, "Collection meta");
  assertD1RowSize(
    [collection.id, collection.name, sourceIdsJson, filtersJson, collection.templateId, metaJson],
    "Collection",
  );
  if (options.expectedUpdatedAt !== undefined) {
    return env.DB.prepare(
      `UPDATE collections SET id = ?, name = ?, source_ids_json = ?, filters_json = ?, template_id = ?,
         ignore_failed = ?, enabled = ?, meta_json = ?, updated_at = ?
       WHERE id = ? AND updated_at = ?`,
    ).bind(
      collection.id,
      collection.name,
      sourceIdsJson,
      filtersJson,
      collection.templateId,
      boolInt(collection.ignoreFailed),
      boolInt(collection.enabled),
      metaJson,
      collection.updatedAt,
      options.renameFrom || collection.id,
      options.expectedUpdatedAt,
    );
  }
  return env.DB.prepare(
    `INSERT INTO collections (id, name, source_ids_json, filters_json, template_id, ignore_failed, enabled, meta_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) ${
       options.insertOnly
         ? "DO NOTHING"
         : `DO UPDATE SET
       name = excluded.name,
       source_ids_json = excluded.source_ids_json,
       filters_json = excluded.filters_json,
       template_id = excluded.template_id,
       ignore_failed = excluded.ignore_failed,
       enabled = excluded.enabled,
       meta_json = excluded.meta_json,
       updated_at = excluded.updated_at`
     }`,
  ).bind(
    collection.id,
    collection.name,
    sourceIdsJson,
    filtersJson,
    collection.templateId,
    boolInt(collection.ignoreFailed),
    boolInt(collection.enabled),
    metaJson,
    collection.createdAt,
    collection.updatedAt,
  );
}

export async function getCollection(env: SubStoreEnv, id: string) {
  const row = await env.DB.prepare(`SELECT ${COLLECTION_COLUMNS} FROM collections WHERE id = ?`)
    .bind(id)
    .first<CollectionRow>();
  return row ? collectionFromRow(row) : undefined;
}

export async function listTemplates(
  env: SubStoreEnv,
  options: { includeConfig?: boolean; limit?: number } = {},
) {
  const columns = options.includeConfig ? TEMPLATE_COLUMNS : TEMPLATE_SUMMARY_COLUMNS;
  const rows =
    options.limit === undefined
      ? await env.DB.prepare(
          `SELECT ${columns} FROM templates ORDER BY created_at ASC`,
        ).all<TemplateRow>()
      : await env.DB.prepare(`SELECT ${columns} FROM templates ORDER BY created_at ASC LIMIT ?`)
          .bind(options.limit)
          .all<TemplateRow>();
  const custom = rows.results
    .filter((row) => !BUILTIN_TEMPLATE_IDS.has(row.id))
    .map((row) => templateFromRow(row, !options.includeConfig));
  const builtin = BUILTIN_TEMPLATES.map((template) =>
    builtinTemplateRecord(template, !options.includeConfig),
  );
  return [...builtin, ...custom];
}

export async function upsertTemplate(
  env: SubStoreEnv,
  input: Partial<TemplateRecord>,
  options: WriteOptions = {},
) {
  const { template, statement } = await prepareTemplateUpsert(env, input, options);
  const result = await statement.run();
  assertWriteApplied(result.meta.changes, options, "Template id");
  return template;
}

/** Builds the upsert without running it so callers can run it inside a larger D1 batch. */
export async function prepareTemplateUpsert(
  env: SubStoreEnv,
  input: Partial<TemplateRecord>,
  options: WriteOptions = {},
) {
  const now = Date.now();
  const id = toId(input.id || input.name || "template");
  if (BUILTIN_TEMPLATE_IDS.has(id)) throw new Error("Built-in templates cannot be modified");
  const existing = await getTemplate(env, id);
  const template: TemplateRecord = {
    id,
    name: stringValue(input.name, existing?.name || id),
    target: normalizeTargetValue(input.target || existing?.target || "mihomo"),
    config: parseConfig(input.config || existing?.config || DEFAULT_TEMPLATE_CONFIG),
    createdAt: existing?.createdAt || options.createdAt || now,
    updatedAt: nextUpdatedAt(existing?.updatedAt, now),
  };
  return { template, statement: templateUpsertStatement(env, template, options) };
}

function templateUpsertStatement(
  env: SubStoreEnv,
  template: TemplateRecord,
  options: WriteOptions = {},
) {
  const configJson = JSON.stringify(template.config);
  assertD1TextSize(configJson, "Template config");
  assertD1RowSize([template.id, template.name, template.target, configJson], "Template");
  if (options.expectedUpdatedAt !== undefined) {
    return env.DB.prepare(
      `UPDATE templates SET name = ?, target = ?, config_json = ?, updated_at = ?
       WHERE id = ? AND updated_at = ?`,
    ).bind(
      template.name,
      template.target,
      configJson,
      template.updatedAt,
      template.id,
      options.expectedUpdatedAt,
    );
  }
  return env.DB.prepare(
    `INSERT INTO templates (id, name, target, config_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) ${
       options.insertOnly
         ? "DO NOTHING"
         : `DO UPDATE SET
       name = excluded.name,
       target = excluded.target,
       config_json = excluded.config_json,
       updated_at = excluded.updated_at`
     }`,
  ).bind(
    template.id,
    template.name,
    template.target,
    configJson,
    template.createdAt,
    template.updatedAt,
  );
}

export async function getTemplate(env: SubStoreEnv, id: string) {
  const builtin = BUILTIN_TEMPLATES.find((template) => template.id === id);
  if (builtin) return builtinTemplateRecord(builtin);
  const row = await env.DB.prepare(`SELECT ${TEMPLATE_COLUMNS} FROM templates WHERE id = ?`)
    .bind(id)
    .first<TemplateRow>();
  return row ? templateFromRow(row) : undefined;
}

/** File list; summary projection (no content) unless includeContent. */
export async function listFiles(
  env: SubStoreEnv,
  options: { includeContent?: boolean; limit?: number } = {},
) {
  const columns = options.includeContent ? FILE_COLUMNS : FILE_SUMMARY_COLUMNS;
  const rows =
    options.limit === undefined
      ? await env.DB.prepare(`SELECT ${columns} FROM files ORDER BY created_at ASC`).all<FileRow>()
      : await env.DB.prepare(`SELECT ${columns} FROM files ORDER BY created_at ASC LIMIT ?`)
          .bind(options.limit)
          .all<FileRow>();
  return rows.results.map((row) => fileFromRow(row, !options.includeContent));
}

export async function sortFiles(env: SubStoreEnv, names: string[]) {
  const now = Date.now();
  const statements = names.map((name, index) =>
    env.DB.prepare("UPDATE files SET created_at = ?, updated_at = ? WHERE id = ?").bind(
      now + index,
      now,
      name,
    ),
  );
  if (statements.length > 0) await env.DB.batch(statements);
  return listFiles(env);
}

export async function upsertFile(
  env: SubStoreEnv,
  input: Partial<FileRecord>,
  options: WriteOptions = {},
) {
  const { file, statement } = await prepareFileUpsert(env, input, options);
  const result = await statement.run();
  assertWriteApplied(result.meta.changes, options, "File name");
  return file;
}

/** Builds the upsert without running it so callers can run it inside a larger D1 batch. */
export async function prepareFileUpsert(
  env: SubStoreEnv,
  input: Partial<FileRecord>,
  options: WriteOptions = {},
) {
  const now = Date.now();
  const name = stringValue(input.name, "").trim();
  const existing = name ? await getFile(env, name) : undefined;
  const file: FileRecord = {
    name,
    displayName: stringValue(input.displayName, existing?.displayName || name),
    type: normalizeFileType(input.type || existing?.type),
    source:
      input.source === "remote" || (!input.source && existing?.source === "remote")
        ? "remote"
        : "local",
    sourceType: stringValue(input.sourceType, existing?.sourceType || ""),
    sourceName: stringValue(input.sourceName, existing?.sourceName || ""),
    mode:
      input.mode === "proxy" || (!input.mode && existing?.mode === "proxy") ? "proxy" : "config",
    url: stringValue(input.url, existing?.url || ""),
    content: stringValue(input.content, existing?.content || ""),
    process: normalizeFileProcess(input.process || existing?.process || []),
    meta: normalizeMeta(input.meta, existing?.meta),
    createdAt: existing?.createdAt || options.createdAt || now,
    updatedAt: nextUpdatedAt(existing?.updatedAt, now),
  };
  return { file, statement: fileUpsertStatement(env, file, options) };
}

function fileUpsertStatement(env: SubStoreEnv, file: FileRecord, options: WriteOptions = {}) {
  const processJson = JSON.stringify(file.process);
  const metaJson = JSON.stringify(file.meta);
  assertD1TextSize(file.content, "File content");
  assertD1TextSize(file.url, "File url");
  assertD1TextSize(processJson, "File process");
  assertD1TextSize(metaJson, "File meta");
  assertD1RowSize(
    [
      file.name,
      file.displayName,
      file.type,
      file.source,
      file.sourceType,
      file.sourceName,
      file.mode,
      file.url,
      file.content,
      processJson,
      metaJson,
    ],
    "File",
  );
  if (options.expectedUpdatedAt !== undefined) {
    return env.DB.prepare(
      `UPDATE files SET display_name = ?, type = ?, source = ?, source_type = ?, source_name = ?,
         mode = ?, url = ?, content = ?, process_json = ?, meta_json = ?, updated_at = ?
       WHERE id = ? AND updated_at = ?`,
    ).bind(
      file.displayName,
      file.type,
      file.source,
      file.sourceType,
      file.sourceName,
      file.mode,
      file.url,
      file.content,
      processJson,
      metaJson,
      file.updatedAt,
      file.name,
      options.expectedUpdatedAt,
    );
  }
  return env.DB.prepare(
    `INSERT INTO files (id, display_name, type, source, source_type, source_name, mode, url, content, process_json, meta_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) ${
       options.insertOnly
         ? "DO NOTHING"
         : `DO UPDATE SET
       display_name = excluded.display_name,
       type = excluded.type,
       source = excluded.source,
       source_type = excluded.source_type,
       source_name = excluded.source_name,
       mode = excluded.mode,
       url = excluded.url,
       content = excluded.content,
       process_json = excluded.process_json,
       meta_json = excluded.meta_json,
       updated_at = excluded.updated_at`
     }`,
  ).bind(
    file.name,
    file.displayName,
    file.type,
    file.source,
    file.sourceType,
    file.sourceName,
    file.mode,
    file.url,
    file.content,
    processJson,
    metaJson,
    file.createdAt,
    file.updatedAt,
  );
}

export async function getFile(env: SubStoreEnv, name: string) {
  const row = await env.DB.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id = ?`)
    .bind(name)
    .first<FileRow>();
  return row ? fileFromRow(row) : undefined;
}

export function normalizeFileType(value: unknown): FileRecord["type"] {
  return value === "mihomoConfig" || value === "mihomoProfile" ? "mihomoConfig" : "file";
}

function normalizeFileProcess(value: unknown): FileProcessAction[] {
  return Array.isArray(value)
    ? (value.filter(
        (item) =>
          item && typeof item === "object" && typeof (item as FileProcessAction).type === "string",
      ) as FileProcessAction[])
    : [];
}

function fileFromRow(row: FileRow, summary = false): FileRecord {
  return {
    name: row.id,
    displayName: row.display_name || row.id,
    type: normalizeFileType(row.type),
    source: row.source === "remote" ? "remote" : "local",
    sourceType: row.source_type || "",
    sourceName: row.source_name || "",
    mode: row.mode === "proxy" ? "proxy" : "config",
    url: row.url,
    content: row.content ?? "",
    process: normalizeFileProcess(parseJson(row.process_json, [])),
    meta: normalizeMeta(parseJson(row.meta_json || "{}", {})),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(summary ? { contentOmitted: true } : {}),
  };
}

export async function getSettings(env: SubStoreEnv): Promise<AppSettings> {
  return readSettings(env);
}

async function readSettings(env: SubStoreEnv): Promise<AppSettings> {
  return (await readSettingsWithVersion(env)).settings;
}

/** Settings plus the row version (updated_at; undefined when no row yet). */
export async function readSettingsWithVersion(
  env: SubStoreEnv,
): Promise<{ settings: AppSettings; updatedAt?: number }> {
  const row = await env.DB.prepare(
    "SELECT id, value_json, updated_at FROM app_settings WHERE id = ?",
  )
    .bind(SETTINGS_ID)
    .first<SettingsRow>();
  return {
    settings: normalizeMeta(parseJson(row?.value_json || "{}", {})),
    updatedAt: row?.updated_at,
  };
}

/**
 * Deep-merge settings update guarded by the row version: the write only
 * lands when updated_at still matches the read, otherwise the merge is
 * redone against the winner's settings. Concurrent PATCHes therefore
 * keep each other's keys instead of whole-row overwriting them.
 */
export async function updateSettings(env: SubStoreEnv, next: AppSettings) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { settings: current, updatedAt } = await readSettingsWithVersion(env);
    const settings = mergeDeep(current, next);
    const result = await settingsUpsertStatement(env, settings, nextUpdatedAt(updatedAt), {
      expectedUpdatedAt: updatedAt ?? null,
    }).run();
    if (result.meta.changes > 0) return settings;
  }
  throw new ConflictError("Settings were modified concurrently; reload and retry");
}

/**
 * Builds the settings upsert without running it so callers can batch it
 * with other writes. expectedUpdatedAt guards the write: a number
 * requires that exact row version, null requires the row to still be
 * absent (ON CONFLICT DO NOTHING); omitted keeps the unconditional
 * upsert for callers that deliberately overwrite (import merge).
 */
export function settingsUpsertStatement(
  env: SubStoreEnv,
  settings: AppSettings,
  now = Date.now(),
  options: { expectedUpdatedAt?: number | null } = {},
) {
  const valueJson = JSON.stringify(settings);
  assertD1TextSize(valueJson, "Settings");
  assertD1RowSize([SETTINGS_ID, valueJson], "Settings");
  if (options.expectedUpdatedAt === null) {
    return env.DB.prepare(
      `INSERT INTO app_settings (id, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
    ).bind(SETTINGS_ID, valueJson, now);
  }
  if (options.expectedUpdatedAt !== undefined) {
    return env.DB.prepare(
      `INSERT INTO app_settings (id, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         value_json = excluded.value_json,
         updated_at = excluded.updated_at
       WHERE app_settings.updated_at = ?`,
    ).bind(SETTINGS_ID, valueJson, now, options.expectedUpdatedAt);
  }
  return env.DB.prepare(
    `INSERT INTO app_settings (id, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       value_json = excluded.value_json,
       updated_at = excluded.updated_at`,
  ).bind(SETTINGS_ID, valueJson, now);
}

/**
 * Backup export (version 2): settings, sources, collections, custom
 * templates, files and shares. Shares carry their plain token and/or
 * token hash so restored links keep working — treat the backup file
 * as a credential, like the subscription URLs it already contains.
 * Version 1 backups (no shares) still import.
 */
export async function exportStorage(env: SubStoreEnv) {
  const [config, shares] = await Promise.all([getAppConfig(env), listSharesForBackup(env)]);
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    settings: config.settings || {},
    sources: config.sources,
    collections: config.collections,
    templates: config.templates.filter((template) => !BUILTIN_TEMPLATE_IDS.has(template.id)),
    files: config.files,
    shares,
  };
}

/**
 * Backup import. Explicit merge semantics, nothing silent:
 * - mode "merge" (default, the historical restore behavior): records
 *   whose id already exists are overwritten by the imported record,
 *   and the response lists every overwritten id per section.
 * - mode "add-only" (or overwrite: false): any id/identity that
 *   already exists rejects the whole import before anything is written.
 * - Settings always deep-merge into the stored settings (never a
 *   whole-row replace), in both modes — the frontend clear-data action
 *   relies on importing a settings-only payload.
 * Validation is strict: malformed entries, duplicate ids, dangling
 * references (collection -> source/template, file -> source/collection,
 * share -> resource) and unsupported versions reject the import with a
 * readable message instead of being silently skipped or half-applied.
 * References may point at records already in D1, not only at records
 * inside the payload.
 */
export async function importStorage(env: SubStoreEnv, input: unknown) {
  const payload = normalizeStoragePayload(input);
  const now = Date.now();

  const [existingSources, existingCollections, existingTemplates, existingFiles, existingShares] =
    await Promise.all([
      idSet(env, "sources"),
      idSet(env, "collections"),
      idSet(env, "templates"),
      idSet(env, "files"),
      listSharesForBackup(env),
    ]);
  const existingShareIds = new Set(existingShares.map((share) => share.id));
  const existingShareIdentities = new Map(
    existingShares.map((share) => [shareIdentityKey(share), share.id]),
  );

  // Resolve share token hashes (token-only entries get hashed; a token
  // whose hash disagrees with a supplied tokenHash is rejected).
  for (const share of payload.shares) {
    if (share.token) {
      const hash = await hashShareToken(share.token);
      if (share.tokenHash && share.tokenHash !== hash) {
        throw new StorageImportError(`Share ${share.id} token does not match its tokenHash`);
      }
      share.tokenHash = hash;
    }
  }

  validateImportReferences(payload, {
    sources: existingSources,
    collections: existingCollections,
    templates: existingTemplates,
    files: existingFiles,
  });

  const overwritten = {
    sources: payload.sources.map((record) => record.id!).filter((id) => existingSources.has(id)),
    collections: payload.collections
      .map((record) => record.id!)
      .filter((id) => existingCollections.has(id)),
    templates: payload.templates
      .map((record) => record.id!)
      .filter((id) => existingTemplates.has(id)),
    files: payload.files.map((record) => record.name!).filter((name) => existingFiles.has(name)),
    shares: payload.shares.map((share) => share.id).filter((id) => existingShareIds.has(id)),
  };
  const identityConflicts = payload.shares.filter((share) => {
    const owner = existingShareIdentities.get(shareIdentityKey(share));
    return owner !== undefined && owner !== share.id;
  });
  if (identityConflicts.length > 0) {
    throw new StorageImportError(
      `Share token already exists for the same resource: ${identityConflicts.map((share) => share.id).join(", ")}`,
    );
  }
  if (payload.mode === "add-only") {
    const conflicts = Object.entries(overwritten)
      .filter(([, ids]) => ids.length > 0)
      .map(([section, ids]) => `${section}: ${ids.join(", ")}`);
    if (conflicts.length > 0) {
      throw new StorageImportError(
        `Import would overwrite existing records (add-only mode): ${conflicts.join("; ")}`,
      );
    }
  }

  const insertOnly = payload.mode === "add-only";
  const { settings: currentSettings, updatedAt: settingsUpdatedAt } =
    await readSettingsWithVersion(env);
  const settings = mergeDeep(currentSettings, payload.settings);
  const statements: D1PreparedStatement[] = [
    settingsUpsertStatement(env, settings, Math.max(now, (settingsUpdatedAt ?? 0) + 1), {
      expectedUpdatedAt: settingsUpdatedAt ?? null,
    }),
    ...sourceImportStatements(env, payload.sources, now, insertOnly),
    ...templateImportStatements(env, payload.templates, now, insertOnly),
    ...collectionImportStatements(env, payload.collections, now, insertOnly),
    ...fileImportStatements(env, payload.files, now, insertOnly),
    ...payload.shares.map((share) =>
      restoreDownloadGrantStatement(env, { ...share }, { upsert: !insertOnly, insertOnly }),
    ),
  ];
  const results = await env.DB.batch(statements);
  // Settings changed under the import: redo the deep merge against the
  // winner instead of losing either side's keys.
  if (results[0].meta.changes === 0) {
    await updateSettings(env, payload.settings);
  }
  return {
    restored: true,
    mode: payload.mode,
    sources: payload.sources.length,
    collections: payload.collections.length,
    templates: payload.templates.length,
    files: payload.files.length,
    shares: payload.shares.length,
    overwritten,
  };
}

async function idSet(env: SubStoreEnv, table: string): Promise<Set<string>> {
  const rows = await env.DB.prepare(`SELECT id FROM ${table}`).all<{ id: string }>();
  return new Set(rows.results.map((row) => row.id));
}

type ImportShare = {
  id: string;
  token?: string;
  tokenHash?: string;
  resourceType: "source" | "collection" | "file";
  resourceId: string;
  [key: string]: unknown;
};

function shareIdentityKey(share: { resourceType: string; resourceId: string; tokenHash?: string }) {
  return `${share.resourceType}\n${share.resourceId}\n${share.tokenHash || ""}`;
}

function validateImportReferences(
  payload: ReturnType<typeof normalizeStoragePayload>,
  existing: {
    sources: Set<string>;
    collections: Set<string>;
    templates: Set<string>;
    files: Set<string>;
  },
) {
  const sourceIds = new Set([...existing.sources, ...payload.sources.map((record) => record.id!)]);
  const collectionIds = new Set([
    ...existing.collections,
    ...payload.collections.map((record) => record.id!),
  ]);
  const templateIds = new Set([
    ...BUILTIN_TEMPLATE_IDS,
    ...existing.templates,
    ...payload.templates.map((record) => record.id!),
  ]);
  const fileNames = new Set([...existing.files, ...payload.files.map((record) => record.name!)]);

  for (const collection of payload.collections) {
    const missing = (collection.sourceIds || []).filter((id) => !sourceIds.has(id));
    if (missing.length > 0) {
      throw new StorageImportError(
        `Collection ${collection.id} references missing sources: ${missing.join(", ")}`,
      );
    }
    if (collection.templateId && !templateIds.has(collection.templateId)) {
      throw new StorageImportError(
        `Collection ${collection.id} references missing template: ${collection.templateId}`,
      );
    }
  }
  for (const file of payload.files) {
    const checkRef = (sourceType: unknown, sourceName: unknown) => {
      if (typeof sourceName !== "string" || !sourceName) return;
      if (sourceType === "collection" && !collectionIds.has(sourceName)) {
        throw new StorageImportError(
          `File ${file.name} references missing collection: ${sourceName}`,
        );
      }
      if (sourceType === "subscription" && !sourceIds.has(sourceName)) {
        throw new StorageImportError(`File ${file.name} references missing source: ${sourceName}`);
      }
    };
    checkRef(file.sourceType, file.sourceName);
    for (const action of file.process || []) {
      if (action.type !== "Add Proxies From Subscription Operator" || action.disabled === true)
        continue;
      const args = action.args || {};
      checkRef(args.sourceType === "collection" ? "collection" : "subscription", args.sourceName);
    }
  }
  for (const share of payload.shares) {
    const known =
      share.resourceType === "source"
        ? sourceIds
        : share.resourceType === "collection"
          ? collectionIds
          : fileNames;
    if (!known.has(share.resourceId)) {
      throw new StorageImportError(
        `Share ${share.id} references missing ${share.resourceType}: ${share.resourceId}`,
      );
    }
  }
}

/**
 * Loads sources for a subscription build. With explicit `sourceIds` only the matching rows are read
 * (by id or name, like the build-time lookup), still in created order.
 */
export async function getSubscriptionSources(
  env: SubStoreEnv,
  sourceIds: string[] = [],
): Promise<SubscriptionSource[]> {
  if (sourceIds.length === 0)
    return (await listSources(env, { includeContent: true })).map(sourceToSubscription);
  const idsJson = JSON.stringify(sourceIds);
  const rows = await env.DB.prepare(
    `SELECT ${SOURCE_COLUMNS} FROM sources
     WHERE id IN (SELECT value FROM json_each(?1)) OR name IN (SELECT value FROM json_each(?1))
     ORDER BY created_at ASC`,
  )
    .bind(idsJson)
    .all<SourceRow>();
  return rows.results.map((row) => sourceToSubscription(sourceFromRow(row)));
}

export function sourceToSubscription(source: SourceRecord): SubscriptionSource {
  return {
    id: source.id,
    name: source.name,
    type: source.type,
    url: source.url,
    content: source.content,
    filters: source.filters,
    enabled: source.enabled,
    meta: source.meta,
  };
}

export async function getSubscriptionCollection(
  env: SubStoreEnv,
  id: string,
): Promise<SubscriptionCollection | undefined> {
  const collection = await getCollection(env, id);
  if (!collection || !collection.enabled) return undefined;
  return collectionToSubscription(collection);
}

export async function getRoutingTemplate(env: SubStoreEnv, id: string | undefined) {
  const template = await getTemplate(env, id || DEFAULT_TEMPLATE_ID);
  return template
    ? { id: template.id, name: template.name, target: template.target, config: template.config }
    : undefined;
}

function builtinTemplateRecord(
  template: (typeof BUILTIN_TEMPLATES)[number],
  summary = false,
): TemplateRecord {
  return {
    ...template,
    ...(summary ? { config: {}, configOmitted: true } : {}),
    createdAt: 0,
    updatedAt: 0,
  };
}

function sourceImportStatements(
  env: SubStoreEnv,
  sources: Partial<SourceRecord>[],
  now: number,
  insertOnly = false,
) {
  return sources.map((input, index) => {
    const id = toId(input.id || input.name || "source");
    return sourceUpsertStatement(
      env,
      {
        id,
        name: stringValue(input.name, id),
        type: input.type === "local" ? "local" : "remote",
        url: stringValue(input.url, ""),
        content: stringValue(input.content, ""),
        enabled: input.enabled !== false,
        filters: normalizeFilters(input.filters),
        meta: normalizeMeta(input.meta),
        createdAt: now + index,
        updatedAt: now,
      },
      { insertOnly },
    );
  });
}

function templateImportStatements(
  env: SubStoreEnv,
  templates: Partial<TemplateRecord>[],
  now: number,
  insertOnly = false,
) {
  return templates
    .filter((input) => !BUILTIN_TEMPLATE_IDS.has(toId(input.id || input.name || "template")))
    .map((input, index) => {
      const id = toId(input.id || input.name || "template");
      return templateUpsertStatement(
        env,
        {
          id,
          name: stringValue(input.name, id),
          target: normalizeTargetValue(input.target),
          config: parseConfig(input.config || DEFAULT_TEMPLATE_CONFIG),
          createdAt: now + index,
          updatedAt: now,
        },
        { insertOnly },
      );
    });
}

function collectionImportStatements(
  env: SubStoreEnv,
  collections: Partial<CollectionRecord>[],
  now: number,
  insertOnly = false,
) {
  return collections.map((input, index) => {
    const id = toId(input.id || input.name || "collection");
    return collectionUpsertStatement(
      env,
      {
        id,
        name: stringValue(input.name, id),
        sourceIds: stringArray(input.sourceIds),
        filters: normalizeFilters(input.filters),
        templateId: stringValue(input.templateId, DEFAULT_TEMPLATE_ID),
        ignoreFailed: input.ignoreFailed !== false,
        enabled: input.enabled !== false,
        meta: normalizeMeta(input.meta),
        createdAt: now + index,
        updatedAt: now,
      },
      { insertOnly },
    );
  });
}

function fileImportStatements(
  env: SubStoreEnv,
  files: Partial<FileRecord>[],
  now: number,
  insertOnly = false,
) {
  return files.map((input, index) => {
    const name = stringValue(input.name, "");
    return fileUpsertStatement(
      env,
      {
        name,
        displayName: stringValue(input.displayName, name),
        type: normalizeFileType(input.type),
        source: input.source === "remote" ? "remote" : "local",
        sourceType: stringValue(input.sourceType, ""),
        sourceName: stringValue(input.sourceName, ""),
        mode: input.mode === "proxy" ? "proxy" : "config",
        url: stringValue(input.url, ""),
        content: stringValue(input.content, ""),
        process: normalizeFileProcess(input.process),
        meta: normalizeMeta(input.meta),
        createdAt: now + index,
        updatedAt: now,
      },
      { insertOnly },
    );
  });
}

function sourceFromRow(row: SourceRow, summary = false): SourceRecord {
  return {
    id: row.id,
    name: row.name,
    type: row.type === "local" ? "local" : "remote",
    url: row.url,
    content: row.content ?? "",
    enabled: Boolean(row.enabled),
    filters: normalizeFilters(parseJson(row.filters_json, [])),
    meta: normalizeMeta(parseJson(row.meta_json || "{}", {})),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(summary ? { contentOmitted: true } : {}),
  };
}

function collectionFromRow(row: CollectionRow): CollectionRecord {
  return {
    id: row.id,
    name: row.name,
    sourceIds: stringArray(parseJson(row.source_ids_json, [])),
    filters: normalizeFilters(parseJson(row.filters_json, [])),
    templateId: row.template_id,
    ignoreFailed: Boolean(row.ignore_failed),
    enabled: Boolean(row.enabled),
    meta: normalizeMeta(parseJson(row.meta_json || "{}", {})),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function templateFromRow(row: TemplateRow, summary = false): TemplateRecord {
  return {
    id: row.id,
    name: row.name,
    target: normalizeTargetValue(row.target),
    config: summary ? {} : parseConfig(parseJson(row.config_json ?? "{}", DEFAULT_TEMPLATE_CONFIG)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(summary ? { configOmitted: true } : {}),
  };
}

function collectionToSubscription(collection: CollectionRecord): SubscriptionCollection {
  return {
    id: collection.id,
    name: collection.name,
    sourceIds: collection.sourceIds,
    filters: collection.filters,
    templateId: collection.templateId,
    ignoreFailed: collection.ignoreFailed,
    enabled: collection.enabled,
    meta: collection.meta,
  };
}

function normalizeFilters(value: unknown): FilterRule[] {
  return Array.isArray(value)
    ? (value.filter((item) => item && typeof item === "object") as FilterRule[])
    : [];
}

const MAX_IMPORT_SECTION_ENTRIES = 1000;
const IMPORT_SECTIONS = [
  "settings",
  "sources",
  "collections",
  "templates",
  "files",
  "shares",
] as const;

function importError(message: string): never {
  throw new StorageImportError(message);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function importSection(payload: Record<string, unknown>, key: string): unknown[] {
  const value = payload[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) importError(`Import ${key} must be an array`);
  if (value.length > MAX_IMPORT_SECTION_ENTRIES) {
    importError(
      `Import ${key} contains ${value.length} entries, exceeding the limit of ${MAX_IMPORT_SECTION_ENTRIES}`,
    );
  }
  return value;
}

function importEntry(value: unknown, label: string, index: number): Record<string, unknown> {
  if (!isPlainRecord(value)) importError(`${label} at index ${index} must be an object`);
  return value;
}

function optionalString(entry: Record<string, unknown>, key: string, label: string) {
  const value = entry[key];
  if (value !== undefined && typeof value !== "string") {
    importError(`${label} ${key} must be a string`);
  }
  return typeof value === "string" ? value : undefined;
}

function optionalBoolean(entry: Record<string, unknown>, key: string, label: string) {
  const value = entry[key];
  if (value !== undefined && typeof value !== "boolean") {
    importError(`${label} ${key} must be a boolean`);
  }
  return typeof value === "boolean" ? value : undefined;
}

function optionalRecord(entry: Record<string, unknown>, key: string, label: string) {
  const value = entry[key];
  if (value !== undefined && !isPlainRecord(value)) {
    importError(`${label} ${key} must be an object`);
  }
  return isPlainRecord(value) ? value : undefined;
}

function optionalObjectArray(entry: Record<string, unknown>, key: string, label: string) {
  const value = entry[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => !isPlainRecord(item))) {
    importError(`${label} ${key} must be an array of objects`);
  }
  return value;
}

function normalizeStoragePayload(input: unknown): {
  mode: "merge" | "add-only";
  settings: Record<string, unknown>;
  sources: Partial<SourceRecord>[];
  collections: Partial<CollectionRecord>[];
  templates: Partial<TemplateRecord>[];
  files: Partial<FileRecord>[];
  shares: ImportShare[];
} {
  if (typeof input === "string") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(input);
    } catch {
      importError("Import content is not valid JSON");
    }
    return normalizeStoragePayload(parsed);
  }
  if (!isPlainRecord(input)) importError("Import payload must be a JSON object");
  const payload = input;
  if (typeof payload.content === "string") {
    return normalizeStoragePayload(payload.content);
  }
  if (payload.content !== undefined) importError("Import content must be a JSON string");
  if (payload.version !== undefined && payload.version !== 1 && payload.version !== 2) {
    importError(`Unsupported backup version: ${String(payload.version)}`);
  }
  let mode: "merge" | "add-only" = "merge";
  if (payload.mode !== undefined) {
    if (payload.mode !== "merge" && payload.mode !== "add-only") {
      importError('Import mode must be "merge" or "add-only"');
    }
    mode = payload.mode;
  }
  if (payload.overwrite !== undefined) {
    if (typeof payload.overwrite !== "boolean") importError("Import overwrite must be a boolean");
    if (!payload.overwrite) mode = "add-only";
  }
  if (!IMPORT_SECTIONS.some((key) => key in payload)) {
    importError(
      `Import payload contains no recognized backup sections (${IMPORT_SECTIONS.join(", ")})`,
    );
  }
  if (payload.settings !== undefined && !isPlainRecord(payload.settings)) {
    importError("Import settings must be an object");
  }

  const sources = importSection(payload, "sources").map((entry, index) =>
    normalizeSourceInput(importEntry(entry, "Source", index), index),
  );
  const collections = importSection(payload, "collections").map((entry, index) =>
    normalizeCollectionInput(importEntry(entry, "Collection", index), index),
  );
  const templates = importSection(payload, "templates")
    .map((entry, index) => normalizeTemplateInput(importEntry(entry, "Template", index), index))
    .filter((template): template is Partial<TemplateRecord> => template !== undefined);
  const files = importSection(payload, "files").map((entry, index) =>
    normalizeFileInput(importEntry(entry, "File", index), index),
  );
  const shares = importSection(payload, "shares").map((entry, index) =>
    normalizeShareInput(importEntry(entry, "Share", index), index),
  );

  validateImportIds(sources, "Source");
  validateImportIds(collections, "Collection");
  validateImportIds(templates, "Template");
  const fileNames = new Set<string>();
  for (const file of files) {
    if (fileNames.has(file.name || "")) {
      importError(`File name appears more than once in the import: ${file.name}`);
    }
    fileNames.add(file.name || "");
  }
  const shareIds = new Set<string>();
  const shareIdentities = new Set<string>();
  for (const share of shares) {
    if (shareIds.has(share.id))
      importError(`Share id appears more than once in the import: ${share.id}`);
    shareIds.add(share.id);
    const identity = shareIdentityKey(share);
    if (share.tokenHash && shareIdentities.has(identity)) {
      importError(
        `Share token appears more than once for the same resource in the import: ${share.id}`,
      );
    }
    shareIdentities.add(identity);
  }
  return {
    mode,
    settings: isPlainRecord(payload.settings) ? payload.settings : {},
    sources,
    collections,
    templates,
    files,
    shares,
  };
}

// Imported ids are normalized the same way as before (so older backups keep importing),
// but two different entries may not collapse to one id and silently overwrite each other.
function validateImportIds(records: { id?: string }[], label: string) {
  const seen = new Set<string>();
  for (const record of records) {
    const normalized = toId(record.id || "");
    if (seen.has(normalized)) {
      importError(`${label} id appears more than once in the import: ${normalized}`);
    }
    seen.add(normalized);
    record.id = normalized;
  }
}

function requiredImportId(entry: Record<string, unknown>, label: string, index: number) {
  const id = optionalString(entry, "id", label);
  const name = optionalString(entry, "name", label);
  const value = (id || name || "").trim();
  if (!value) importError(`${label} at index ${index} requires an id or name`);
  return { id: value, name: name || value };
}

function normalizeSourceInput(
  source: Record<string, unknown>,
  index: number,
): Partial<SourceRecord> {
  const { id, name } = requiredImportId(source, "Source", index);
  const label = `Source ${id}`;
  const type = optionalString(source, "type", label);
  if (type !== undefined && type !== "remote" && type !== "local") {
    importError(`${label} type must be remote or local`);
  }
  const url = optionalString(source, "url", label) || "";
  const content = optionalString(source, "content", label) || "";
  if (type === "local" && !content) importError(`${label} is local but has no content`);
  if (type !== "local") {
    const urls = url
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (urls.length === 0) importError(`${label} is remote but has no URL`);
    if (urls.some((item) => !/^https?:\/\//i.test(item))) {
      importError(`${label} URLs must use http or https`);
    }
  }
  return {
    id,
    name,
    type: type === "local" ? "local" : "remote",
    url,
    content,
    enabled: optionalBoolean(source, "enabled", label) !== false,
    filters: normalizeFilters(optionalObjectArray(source, "filters", label)),
    meta: normalizeMeta(optionalRecord(source, "meta", label)),
  };
}

function normalizeCollectionInput(
  collection: Record<string, unknown>,
  index: number,
): Partial<CollectionRecord> {
  const { id, name } = requiredImportId(collection, "Collection", index);
  const label = `Collection ${id}`;
  const rawSourceIds = collection.sourceIds;
  if (
    rawSourceIds !== undefined &&
    (!Array.isArray(rawSourceIds) || rawSourceIds.some((item) => typeof item !== "string"))
  ) {
    importError(`${label} sourceIds must be an array of strings`);
  }
  const sourceIds = Array.isArray(rawSourceIds) ? rawSourceIds.filter(Boolean) : [];
  if (sourceIds.length > MAX_COLLECTION_SOURCES) {
    importError(
      `${label} references ${sourceIds.length} sources, exceeding the limit of ${MAX_COLLECTION_SOURCES} sources per collection`,
    );
  }
  return {
    id,
    name,
    sourceIds,
    filters: normalizeFilters(optionalObjectArray(collection, "filters", label)),
    templateId: optionalString(collection, "templateId", label) || DEFAULT_TEMPLATE_ID,
    ignoreFailed: optionalBoolean(collection, "ignoreFailed", label) !== false,
    enabled: optionalBoolean(collection, "enabled", label) !== false,
    meta: normalizeMeta(optionalRecord(collection, "meta", label)),
  };
}

function normalizeTemplateInput(
  template: Record<string, unknown>,
  index: number,
): Partial<TemplateRecord> | undefined {
  const { id, name } = requiredImportId(template, "Template", index);
  const label = `Template ${id}`;
  // Built-in templates are code-owned; a backup listing one is skipped
  // (export never includes them), not an error.
  if (BUILTIN_TEMPLATE_IDS.has(toId(id))) return undefined;
  const target = optionalString(template, "target", label);
  if (target !== undefined && !normalizeTargetAlias(target)) {
    importError(`${label} target is not supported: ${target}`);
  }
  const config = optionalRecord(template, "config", label);
  return {
    id,
    name,
    target: normalizeTargetValue(target),
    config: parseConfig(config || DEFAULT_TEMPLATE_CONFIG),
  };
}

function normalizeFileInput(file: Record<string, unknown>, index: number): Partial<FileRecord> {
  const name = (optionalString(file, "name", "File") || "").trim();
  if (!name) importError(`File at index ${index} requires a name`);
  const label = `File ${name}`;
  if (name.length > 128 || name.includes("/") || /[\u0000-\u001f\u007f]/.test(name)) {
    importError(
      `${label} name must be at most 128 characters and contain no slash or control characters`,
    );
  }
  const type = optionalString(file, "type", label);
  if (type !== undefined && !["file", "mihomoConfig", "mihomoProfile"].includes(type)) {
    importError(`${label} type must be file or mihomoConfig`);
  }
  const source = optionalString(file, "source", label);
  if (source !== undefined && source !== "local" && source !== "remote") {
    importError(`${label} source must be local or remote`);
  }
  const mode = optionalString(file, "mode", label);
  if (mode !== undefined && mode !== "config" && mode !== "proxy") {
    importError(`${label} mode must be config or proxy`);
  }
  const process = optionalObjectArray(file, "process", label);
  if (process?.some((action) => typeof action.type !== "string" || !action.type)) {
    importError(`${label} process actions require a type`);
  }
  const meta = optionalRecord(file, "meta", label);
  const { meta: _meta, ...rest } = file;
  for (const key of [
    "name",
    "displayName",
    "display-name",
    "type",
    "source",
    "sourceType",
    "sourceName",
    "mode",
    "url",
    "content",
    "process",
    "createdAt",
    "updatedAt",
  ]) {
    delete rest[key];
  }
  return {
    name,
    displayName:
      optionalString(file, "displayName", label) ||
      optionalString(file, "display-name", label) ||
      name,
    type: normalizeFileType(type),
    source: source === "remote" ? "remote" : "local",
    sourceType: optionalString(file, "sourceType", label) || "",
    sourceName: optionalString(file, "sourceName", label) || "",
    mode: mode === "proxy" ? "proxy" : "config",
    url: optionalString(file, "url", label) || "",
    content: optionalString(file, "content", label) || "",
    process: normalizeFileProcess(process),
    meta: normalizeMeta(meta, rest),
  };
}

function normalizeShareInput(share: Record<string, unknown>, index: number): ImportShare {
  const id = (optionalString(share, "id", "Share") || "").trim();
  if (!id) importError(`Share at index ${index} requires an id`);
  const label = `Share ${id}`;
  const rawType =
    optionalString(share, "resourceType", label) || optionalString(share, "type", label);
  const resourceType = rawType === "sub" ? "source" : rawType === "col" ? "collection" : rawType;
  if (resourceType !== "source" && resourceType !== "collection" && resourceType !== "file") {
    importError(`${label} resourceType must be source, collection or file`);
  }
  const resourceId = (
    optionalString(share, "resourceId", label) ||
    optionalString(share, "name", label) ||
    ""
  ).trim();
  if (!resourceId) importError(`${label} requires a resourceId`);
  const token = optionalString(share, "token", label) || undefined;
  const tokenHash = optionalString(share, "tokenHash", label) || undefined;
  if (!token && !tokenHash) importError(`${label} requires a token or tokenHash`);
  if (tokenHash && !/^[0-9a-f]{64}$/i.test(tokenHash)) {
    importError(`${label} tokenHash must be a SHA-256 hex digest`);
  }
  const target = optionalString(share, "target", label);
  if (target && !normalizeTargetAlias(target)) {
    importError(`${label} target is not supported: ${target}`);
  }
  const mode = optionalString(share, "mode", label);
  if (mode && !["duration", "datetime", "count"].includes(mode)) {
    importError(`${label} mode must be duration, datetime or count`);
  }
  const count = share.count;
  if (
    count !== undefined &&
    count !== null &&
    (!Number.isSafeInteger(count) || (count as number) <= 0)
  ) {
    importError(`${label} count must be a positive integer`);
  }
  const usedCount = share.usedCount;
  if (
    usedCount !== undefined &&
    (!Number.isSafeInteger(usedCount) ||
      (usedCount as number) < 0 ||
      (typeof count === "number" && (usedCount as number) > count))
  ) {
    importError(`${label} usedCount must be an integer between 0 and count`);
  }
  const expiresAt = share.expiresAt;
  if (expiresAt !== undefined && expiresAt !== null && !Number.isFinite(expiresAt)) {
    importError(`${label} expiresAt must be a timestamp`);
  }
  const tag = share.tag;
  if (tag !== undefined && (!Array.isArray(tag) || tag.some((item) => typeof item !== "string"))) {
    importError(`${label} tag must be an array of strings`);
  }
  for (const key of [
    "displayName",
    "remark",
    "icon",
    "iconFit",
    "agePublicKey",
    "expiresIn",
    "expiresValue",
    "expiresUnit",
  ]) {
    optionalString(share, key, label);
  }
  optionalBoolean(share, "enabled", label);
  optionalBoolean(share, "isIconColor", label);
  return {
    ...share,
    id,
    token,
    tokenHash: tokenHash?.toLowerCase(),
    resourceType,
    resourceId,
  };
}

function parseConfig(value: unknown) {
  return value && typeof value === "object"
    ? normalizeMihomoTemplateConfig(value as JsonObject)
    : BUILTIN_TEMPLATES[0].config;
}

export function normalizeMihomoTemplateConfig(input: JsonObject) {
  const output: JsonObject = { ...input };
  copyAlias(output, "mixed-port", "mixedPort");
  copyAlias(output, "allow-lan", "allowLan");
  copyAlias(output, "log-level", "logLevel");
  copyAlias(output, "proxy-groups", "proxyGroups");
  copyAlias(output, "rule-providers", "ruleProviders");
  return output;
}

function copyAlias(input: JsonObject, from: string, to: string) {
  if (input[to] === undefined && input[from] !== undefined) input[to] = input[from];
  delete input[from];
}

function normalizeMeta(input: unknown, fallback: unknown = {}): Record<string, unknown> {
  if (input && typeof input === "object" && !Array.isArray(input))
    return input as Record<string, unknown>;
  if (fallback && typeof fallback === "object" && !Array.isArray(fallback))
    return fallback as Record<string, unknown>;
  return {};
}

function mergeDeep(
  base: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const output: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(next)) {
    if (isPlainObject(value) && isPlainObject(output[key])) {
      output[key] = mergeDeep(
        output[key] as Record<string, unknown>,
        value as Record<string, unknown>,
      );
    } else if (value !== undefined) {
      output[key] = value;
    }
  }
  return output;
}

function isPlainObject(input: unknown) {
  return Boolean(input && typeof input === "object" && !Array.isArray(input));
}

function parseJson<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function stringArray(value: unknown) {
  return Array.isArray(value) ? value.map(String).filter(Boolean) : [];
}

function normalizeTargetValue(value: unknown): SubscriptionTarget {
  return normalizeTargetAlias(value) || "mihomo";
}

function stringValue(value: unknown, fallback: string) {
  return typeof value === "string" ? value : fallback;
}

function boolInt(value: boolean) {
  return value ? 1 : 0;
}

function toId(input: string) {
  return (
    input
      .trim()
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "item"
  );
}
