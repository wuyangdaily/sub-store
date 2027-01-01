/**
 * Idempotent D1 auto-migration.
 *
 * The SQL files in cloudflare/migrations/ remain the canonical history
 * (wrangler can still apply them), but the Worker no longer depends on
 * someone remembering to run them: the first DB-backed request in each
 * isolate applies whatever is missing, in order, and records it in the
 * same d1_migrations table wrangler uses.
 *
 * Safety rules:
 * - A migration is done only when its full schema signature (tables,
 *   columns, indexes incl. uniqueness/columns, CHECK widenings) is
 *   present. A recorded d1_migrations row alone is never trusted: if
 *   the schema behind a recorded migration is missing pieces (dropped
 *   table/column/index, partial manual apply), the migration is
 *   repaired in place — additive ALTER/CREATE INDEX where possible,
 *   a data-copying rebuild only when a CHECK or primary key forces it.
 * - A migration whose signature is already present but whose row is
 *   missing (applied manually, or the row was lost) is only recorded,
 *   never re-run, so existing data is untouched.
 * - Applying/repairing is claimed atomically: the d1_migrations row is
 *   transitioned to `pending:<token>:<epochMs>` with a single UPDATE
 *   (or INSERT ... WHERE NOT EXISTS when no row exists), so concurrent
 *   isolates cannot apply the same migration twice; losers poll. The
 *   owner heartbeats the claim timestamp while it works and only the
 *   exact claim token can complete or release it, so a slow-but-alive
 *   owner is never taken over (the old fixed 5s takeover could delete
 *   a live claim and double-apply a rebuild). Takeover happens only
 *   once a claim's heartbeat is stale, via an atomic UPDATE that
 *   exactly one waiter wins.
 * - Rebuild statements copy the intersection of old/new columns, so a
 *   partially applied legacy database keeps newer columns (e.g.
 *   recycle_bin.sort_order, download_grants.token) instead of losing them.
 * - After applying, the signature is re-verified before the row is
 *   marked applied; a repair that did not take is an error, not a
 *   recorded success.
 *
 * Adding a migration: add the SQL file under cloudflare/migrations/ AND
 * an entry below with a schema signature that is true exactly when the
 * migration's effect is present, plus repair statements that converge
 * any partial state to that signature.
 */

type IndexInfo = {
  table: string;
  unique: boolean;
  columns: string[];
};

type SchemaSnapshot = {
  /** table name -> CREATE TABLE sql */
  tables: Map<string, string>;
  /** table name -> column names */
  columns: Map<string, Set<string>>;
  /** index name -> definition */
  indexes: Map<string, IndexInfo>;
  builtinTemplateCount: number;
};

type Migration = {
  name: string;
  /** True when this migration's effect is already present in the schema. */
  applied: (schema: SchemaSnapshot) => boolean;
  /** Statements converging a partial/absent schema to the signature. */
  statements: (schema: SchemaSnapshot) => string[];
};

const BUILTIN_TEMPLATE_IDS = [
  "mihomo-basic",
  "acl4ssr-mihomo",
  "acl4ssr-mihomo-no-emoji",
  "loyalsoldier-whitelist",
  "loyalsoldier-blacklist",
  "ai-streaming-mihomo",
];

const DAILY_COLLECTION_INSERT = `INSERT OR IGNORE INTO collections (
  id, name, source_ids_json, filters_json, template_id, ignore_failed,
  enabled, meta_json, created_at, updated_at
) VALUES (
  'daily', 'Daily', '[]', '[]', 'acl4ssr-mihomo', 1, 1, '{}',
  CAST(strftime('%s', 'now') AS INTEGER) * 1000,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000
)`;

/**
 * Column definitions per table shape. `def` is the CREATE TABLE
 * definition; `addDef` is the ALTER TABLE ADD COLUMN form (SQLite
 * requires a non-null default for NOT NULL additions, and cannot add
 * a PRIMARY KEY column at all — those force a rebuild).
 */
type ColumnSpec = { name: string; def: string; addDef?: string };
const col = (name: string, def: string, addDef?: string): ColumnSpec => ({ name, def, addDef });

const SOURCES_COLUMNS: ColumnSpec[] = [
  col("id", "TEXT PRIMARY KEY"),
  col("name", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT ''"),
  col("type", "TEXT NOT NULL DEFAULT 'remote'"),
  col("url", "TEXT NOT NULL DEFAULT ''"),
  col("content", "TEXT NOT NULL DEFAULT ''"),
  col("enabled", "INTEGER NOT NULL DEFAULT 1"),
  col("filters_json", "TEXT NOT NULL DEFAULT '[]'"),
  col("meta_json", "TEXT NOT NULL DEFAULT '{}'"),
  col("created_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
  col("updated_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
];

const COLLECTIONS_COLUMNS: ColumnSpec[] = [
  col("id", "TEXT PRIMARY KEY"),
  col("name", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT ''"),
  col("source_ids_json", "TEXT NOT NULL DEFAULT '[]'"),
  col("filters_json", "TEXT NOT NULL DEFAULT '[]'"),
  col("template_id", "TEXT NOT NULL DEFAULT 'mihomo-basic'"),
  col("ignore_failed", "INTEGER NOT NULL DEFAULT 1"),
  col("enabled", "INTEGER NOT NULL DEFAULT 1"),
  col("meta_json", "TEXT NOT NULL DEFAULT '{}'"),
  col("created_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
  col("updated_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
];

const TEMPLATES_COLUMNS: ColumnSpec[] = [
  col("id", "TEXT PRIMARY KEY"),
  col("name", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT ''"),
  col("target", "TEXT NOT NULL DEFAULT 'mihomo'"),
  col("config_json", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT '{}'"),
  col("created_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
  col("updated_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
];

const APP_SETTINGS_COLUMNS: ColumnSpec[] = [
  col("id", "TEXT PRIMARY KEY"),
  col("value_json", "TEXT NOT NULL DEFAULT '{}'"),
  col("updated_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
];

const DOWNLOAD_GRANTS_BASE_COLUMNS: ColumnSpec[] = [
  col("id", "TEXT PRIMARY KEY"),
  // The SQL file declares token_hash UNIQUE here; 0006 rebuilds the
  // table without it. The embedded form omits it so a 0003 repair
  // rebuild of a newer table cannot resurrect the constraint.
  col("token_hash", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT ''"),
  col(
    "resource_type",
    "TEXT NOT NULL CHECK (resource_type IN ('source', 'collection'))",
    "TEXT NOT NULL DEFAULT 'source' CHECK (resource_type IN ('source', 'collection'))",
  ),
  col("resource_id", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT ''"),
  col("target", "TEXT NOT NULL DEFAULT ''"),
  col("expires_at", "INTEGER"),
  col("enabled", "INTEGER NOT NULL DEFAULT 1"),
  col("created_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
  col("updated_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
];

const DOWNLOAD_GRANTS_COLUMNS: ColumnSpec[] = [
  col("id", "TEXT PRIMARY KEY"),
  col("token_hash", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT ''"),
  col("token", "TEXT"),
  col(
    "resource_type",
    "TEXT NOT NULL CHECK (resource_type IN ('source', 'collection', 'file'))",
    "TEXT NOT NULL DEFAULT 'source' CHECK (resource_type IN ('source', 'collection', 'file'))",
  ),
  col("resource_id", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT ''"),
  col("target", "TEXT NOT NULL DEFAULT ''"),
  col("expires_at", "INTEGER"),
  col("enabled", "INTEGER NOT NULL DEFAULT 1"),
  col("display_name", "TEXT NOT NULL DEFAULT ''"),
  col("remark", "TEXT NOT NULL DEFAULT ''"),
  col("tag_json", "TEXT NOT NULL DEFAULT '[]'"),
  col("icon", "TEXT NOT NULL DEFAULT ''"),
  col("is_icon_color", "INTEGER"),
  col("icon_fit", "TEXT NOT NULL DEFAULT ''"),
  col("age_public_key", "TEXT NOT NULL DEFAULT ''"),
  col("mode", "TEXT NOT NULL DEFAULT ''"),
  col("expires_in", "TEXT NOT NULL DEFAULT ''"),
  col("expires_value", "TEXT NOT NULL DEFAULT ''"),
  col("expires_unit", "TEXT NOT NULL DEFAULT ''"),
  col("count_limit", "INTEGER"),
  col("used_count", "INTEGER NOT NULL DEFAULT 0"),
  col("sort_order", "INTEGER NOT NULL DEFAULT 0"),
  col("created_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
  col("updated_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
];

const RECYCLE_BIN_BASE_COLUMNS: ColumnSpec[] = [
  col("id", "TEXT PRIMARY KEY"),
  col(
    "resource_type",
    "TEXT NOT NULL CHECK (resource_type IN ('source', 'collection', 'template', 'share'))",
    "TEXT NOT NULL DEFAULT 'source' CHECK (resource_type IN ('source', 'collection', 'template', 'share'))",
  ),
  col("resource_id", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT ''"),
  col("snapshot_json", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT '{}'"),
  col("deleted_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
];

const RECYCLE_BIN_COLUMNS: ColumnSpec[] = [
  col("id", "TEXT PRIMARY KEY"),
  col(
    "resource_type",
    "TEXT NOT NULL CHECK (resource_type IN ('source', 'collection', 'template', 'share', 'file'))",
    "TEXT NOT NULL DEFAULT 'source' CHECK (resource_type IN ('source', 'collection', 'template', 'share', 'file'))",
  ),
  col("resource_id", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT ''"),
  col("snapshot_json", "TEXT NOT NULL", "TEXT NOT NULL DEFAULT '{}'"),
  col("deleted_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
  col("sort_order", "INTEGER NOT NULL DEFAULT 0"),
];

const FILES_COLUMNS: ColumnSpec[] = [
  col("id", "TEXT PRIMARY KEY"),
  col("display_name", "TEXT NOT NULL DEFAULT ''"),
  col("type", "TEXT NOT NULL DEFAULT 'file'"),
  col("source", "TEXT NOT NULL DEFAULT 'local'"),
  col("source_type", "TEXT NOT NULL DEFAULT ''"),
  col("source_name", "TEXT NOT NULL DEFAULT ''"),
  col("mode", "TEXT NOT NULL DEFAULT 'config'"),
  col("url", "TEXT NOT NULL DEFAULT ''"),
  col("content", "TEXT NOT NULL DEFAULT ''"),
  col("process_json", "TEXT NOT NULL DEFAULT '[]'"),
  col("meta_json", "TEXT NOT NULL DEFAULT '{}'"),
  col("created_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
  col("updated_at", "INTEGER NOT NULL", "INTEGER NOT NULL DEFAULT 0"),
];

const LEGACY_SHARE_TOKENS_COLUMNS: ColumnSpec[] = [
  col("resource_type", "TEXT NOT NULL"),
  col("resource_id", "TEXT NOT NULL"),
  col("token_hash", "TEXT NOT NULL"),
];
const LEGACY_SHARE_TOKENS_PK = "PRIMARY KEY (resource_type, resource_id, token_hash)";

function names(columns: ColumnSpec[]): string[] {
  return columns.map((column) => column.name);
}

function hasColumns(schema: SchemaSnapshot, table: string, ...columns: string[]): boolean {
  const existing = schema.columns.get(table);
  return existing !== undefined && columns.every((column) => existing.has(column));
}

function hasIndex(
  schema: SchemaSnapshot,
  name: string,
  table: string,
  columns: string[],
  unique = false,
): boolean {
  const index = schema.indexes.get(name);
  return (
    index !== undefined &&
    index.table === table &&
    index.unique === unique &&
    index.columns.length === columns.length &&
    index.columns.every((column, position) => column === columns[position])
  );
}

function createTableSql(table: string, columns: ColumnSpec[], constraint?: string): string {
  const definitions = columns.map((column) => `${column.name} ${column.def}`);
  if (constraint) definitions.push(constraint);
  return `CREATE TABLE IF NOT EXISTS ${table} (\n  ${definitions.join(",\n  ")}\n)`;
}

/** Rebuild `table` with `columns`, copying the column intersection. */
function rebuildTableStatements(
  schema: SchemaSnapshot,
  table: string,
  columns: ColumnSpec[],
  constraint?: string,
): string[] {
  const existing = schema.columns.get(table) ?? new Set<string>();
  const copyable = names(columns).filter((name) => existing.has(name));
  const definitions = columns.map((column) => `${column.name} ${column.def}`);
  if (constraint) definitions.push(constraint);
  return [
    `DROP TABLE IF EXISTS ${table}_new`,
    `CREATE TABLE ${table}_new (\n  ${definitions.join(",\n  ")}\n)`,
    ...(copyable.length > 0
      ? [
          `INSERT OR IGNORE INTO ${table}_new (${copyable.join(", ")})
         SELECT ${copyable.join(", ")} FROM ${table}`,
        ]
      : []),
    `DROP TABLE ${table}`,
    `ALTER TABLE ${table}_new RENAME TO ${table}`,
  ];
}

type EnsureTableOptions = {
  /** Columns that cannot be added in place; missing one forces a rebuild. */
  pkColumns?: string[];
  constraint?: string;
  /**
   * Later-shape columns to preserve through a rebuild when they already
   * exist (an early migration repairing a newer table must not drop
   * columns a later migration added).
   */
  preserveColumns?: ColumnSpec[];
  /** Rebuild even when additive repair would do (CHECK widening). */
  forceRebuild?: boolean;
};

/**
 * Statements making `table` carry at least `columns`: create when
 * absent, add missing columns in place, rebuild only when a primary
 * key column is missing or the caller forces it.
 */
function ensureTableStatements(
  schema: SchemaSnapshot,
  table: string,
  columns: ColumnSpec[],
  options: EnsureTableOptions = {},
): string[] {
  if (!schema.tables.has(table)) {
    return [createTableSql(table, columns, options.constraint)];
  }
  const existing = schema.columns.get(table) ?? new Set<string>();
  const pkColumns = options.pkColumns ?? ["id"];
  if (options.forceRebuild || pkColumns.some((name) => !existing.has(name))) {
    const preserved = (options.preserveColumns ?? []).filter(
      (column) => existing.has(column.name) && !columns.some((known) => known.name === column.name),
    );
    return rebuildTableStatements(schema, table, [...columns, ...preserved], options.constraint);
  }
  return columns
    .filter((column) => !existing.has(column.name))
    .map(
      (column) => `ALTER TABLE ${table} ADD COLUMN ${column.name} ${column.addDef ?? column.def}`,
    );
}

/** Create `name` index when absent; drop and recreate when misshapen. */
function ensureIndexStatements(
  schema: SchemaSnapshot,
  name: string,
  table: string,
  columns: string[],
  options: { unique?: boolean; createSql?: string; forceRecreate?: boolean } = {},
): string[] {
  const create =
    options.createSql ??
    `CREATE ${options.unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${name} ON ${table}(${columns.join(", ")})`;
  // forceRecreate: the table is being rebuilt in the same batch, which
  // drops its indexes even though the snapshot still shows them.
  if (options.forceRecreate) return [`DROP INDEX IF EXISTS ${name}`, create];
  if (hasIndex(schema, name, table, columns, options.unique ?? false)) return [];
  return schema.indexes.has(name) ? [`DROP INDEX ${name}`, create] : [create];
}

/** True when ensureTableStatements will rebuild `table` in this batch. */
function willRebuild(schema: SchemaSnapshot, table: string, forceRebuild = false): boolean {
  return schema.tables.has(table) && (forceRebuild || !hasColumns(schema, table, "id"));
}

const GRANT_INDEXES = (schema: SchemaSnapshot, forceRecreate = false): string[] => [
  ...ensureIndexStatements(
    schema,
    "idx_download_grants_token_hash",
    "download_grants",
    ["token_hash"],
    { forceRecreate },
  ),
  ...ensureIndexStatements(
    schema,
    "idx_download_grants_resource",
    "download_grants",
    ["resource_type", "resource_id"],
    { forceRecreate },
  ),
];
const grantIndexesPresent = (schema: SchemaSnapshot): boolean =>
  hasIndex(schema, "idx_download_grants_token_hash", "download_grants", ["token_hash"]) &&
  hasIndex(schema, "idx_download_grants_resource", "download_grants", [
    "resource_type",
    "resource_id",
  ]);

const recycleIndexStatements = (schema: SchemaSnapshot, forceRecreate = false): string[] =>
  ensureIndexStatements(schema, "idx_recycle_bin_deleted_at", "recycle_bin", ["deleted_at"], {
    createSql:
      "CREATE INDEX IF NOT EXISTS idx_recycle_bin_deleted_at ON recycle_bin(deleted_at DESC)",
    forceRecreate,
  });

export const MIGRATIONS: Migration[] = [
  {
    name: "0001_initial.sql",
    applied: (schema) =>
      hasColumns(schema, "sources", ...names(SOURCES_COLUMNS)) &&
      hasColumns(schema, "collections", ...names(COLLECTIONS_COLUMNS)) &&
      hasColumns(schema, "templates", ...names(TEMPLATES_COLUMNS)) &&
      hasColumns(schema, "app_settings", ...names(APP_SETTINGS_COLUMNS)),
    statements: (schema) => [
      ...ensureTableStatements(schema, "sources", SOURCES_COLUMNS),
      ...ensureTableStatements(schema, "collections", COLLECTIONS_COLUMNS),
      ...ensureTableStatements(schema, "templates", TEMPLATES_COLUMNS),
      ...ensureTableStatements(schema, "app_settings", APP_SETTINGS_COLUMNS),
      // Seed Daily only on a genuinely fresh collections table; a
      // repair must not resurrect a collection the user deleted.
      ...(schema.tables.has("collections") ? [] : [DAILY_COLLECTION_INSERT]),
    ],
  },
  {
    name: "0002_runtime_schema_cleanup.sql",
    // Effect: app_settings/templates carry their columns and built-in
    // templates are code-owned (no copies in D1). On a fresh database
    // 0001 already leaves templates empty, so this is recorded without
    // re-running; a legacy database still holding built-in copies
    // fails the signature and gets cleaned.
    applied: (schema) =>
      hasColumns(schema, "app_settings", ...names(APP_SETTINGS_COLUMNS)) &&
      hasColumns(schema, "templates", ...names(TEMPLATES_COLUMNS)) &&
      schema.builtinTemplateCount === 0,
    statements: (schema) => [
      ...ensureTableStatements(schema, "app_settings", APP_SETTINGS_COLUMNS),
      ...ensureTableStatements(schema, "templates", TEMPLATES_COLUMNS),
      ...(schema.tables.has("collections")
        ? []
        : [
            ...ensureTableStatements(schema, "collections", COLLECTIONS_COLUMNS),
            DAILY_COLLECTION_INSERT,
          ]),
      `DELETE FROM templates WHERE id IN (${BUILTIN_TEMPLATE_IDS.map((id) => `'${id}'`).join(", ")})`,
    ],
  },
  {
    name: "0003_compatibility_resources.sql",
    applied: (schema) =>
      hasColumns(schema, "download_grants", ...names(DOWNLOAD_GRANTS_BASE_COLUMNS)) &&
      hasColumns(schema, "recycle_bin", ...names(RECYCLE_BIN_BASE_COLUMNS)) &&
      grantIndexesPresent(schema) &&
      hasIndex(schema, "idx_recycle_bin_deleted_at", "recycle_bin", ["deleted_at"]),
    statements: (schema) => [
      ...ensureTableStatements(schema, "download_grants", DOWNLOAD_GRANTS_BASE_COLUMNS, {
        preserveColumns: DOWNLOAD_GRANTS_COLUMNS,
      }),
      ...ensureTableStatements(schema, "recycle_bin", RECYCLE_BIN_BASE_COLUMNS, {
        preserveColumns: RECYCLE_BIN_COLUMNS,
      }),
      ...GRANT_INDEXES(schema, willRebuild(schema, "download_grants")),
      ...recycleIndexStatements(schema, willRebuild(schema, "recycle_bin")),
    ],
  },
  {
    name: "0004_files.sql",
    applied: (schema) =>
      hasColumns(schema, "files", ...names(FILES_COLUMNS)) &&
      hasColumns(schema, "recycle_bin", ...names(RECYCLE_BIN_BASE_COLUMNS)) &&
      (schema.tables.get("recycle_bin") ?? "").includes("'file'") &&
      hasIndex(schema, "idx_recycle_bin_deleted_at", "recycle_bin", ["deleted_at"]),
    statements: (schema) => {
      // Widen recycle_bin.resource_type to include 'file' (SQLite
      // cannot alter a CHECK in place); when the widened CHECK is
      // already there, missing columns are added in place instead of
      // rebuilding. sort_order (0005) is preserved through a rebuild.
      const widened = (schema.tables.get("recycle_bin") ?? "").includes("'file'");
      const keepSortOrder = hasColumns(schema, "recycle_bin", "sort_order");
      const recycleColumns = keepSortOrder
        ? RECYCLE_BIN_COLUMNS
        : RECYCLE_BIN_COLUMNS.filter((column) => column.name !== "sort_order");
      return [
        // Leftover from a partial rebuild apply; never live data.
        "DROP TABLE IF EXISTS recycle_bin_new",
        ...ensureTableStatements(schema, "files", FILES_COLUMNS),
        ...ensureTableStatements(schema, "recycle_bin", recycleColumns, {
          forceRebuild: schema.tables.has("recycle_bin") && !widened,
        }),
        ...recycleIndexStatements(schema, willRebuild(schema, "recycle_bin", !widened)),
      ];
    },
  },
  {
    name: "0005_archive_sort.sql",
    applied: (schema) => hasColumns(schema, "recycle_bin", "sort_order"),
    statements: (schema) => [
      ...ensureTableStatements(schema, "recycle_bin", RECYCLE_BIN_COLUMNS, {
        preserveColumns: RECYCLE_BIN_COLUMNS,
      }),
      // A rebuild above (missing id) drops the index 0003/0004 made.
      ...recycleIndexStatements(schema, willRebuild(schema, "recycle_bin")),
    ],
  },
  {
    name: "0006_shares.sql",
    applied: (schema) =>
      hasColumns(schema, "download_grants", ...names(DOWNLOAD_GRANTS_COLUMNS)) &&
      (schema.tables.get("download_grants") ?? "").includes("'file'") &&
      grantIndexesPresent(schema),
    statements: (schema) => {
      // Same CHECK-widening rule as 0004: rebuild only when the
      // widened CHECK is absent; otherwise add columns/indexes in
      // place so a recorded-but-damaged table keeps its rows as-is.
      const widened = (schema.tables.get("download_grants") ?? "").includes("'file'");
      return [
        "DROP TABLE IF EXISTS download_grants_new",
        ...ensureTableStatements(schema, "download_grants", DOWNLOAD_GRANTS_COLUMNS, {
          forceRebuild: schema.tables.has("download_grants") && !widened,
        }),
        ...GRANT_INDEXES(schema, willRebuild(schema, "download_grants", !widened)),
      ];
    },
  },
  {
    name: "0007_share_token_unique.sql",
    applied: (schema) =>
      hasColumns(schema, "legacy_share_tokens", ...names(LEGACY_SHARE_TOKENS_COLUMNS)) &&
      hasIndex(
        schema,
        "idx_download_grants_identity_unique",
        "download_grants",
        ["resource_type", "resource_id", "token_hash"],
        true,
      ),
    statements: (schema) => [
      ...ensureTableStatements(schema, "legacy_share_tokens", LEGACY_SHARE_TOKENS_COLUMNS, {
        pkColumns: names(LEGACY_SHARE_TOKENS_COLUMNS),
        constraint: LEGACY_SHARE_TOKENS_PK,
      }),
      // Grandfather pre-existing short custom tokens: edit is
      // delete + recreate, so without this their owners could never
      // save an edit again under the new minimum length.
      `INSERT OR IGNORE INTO legacy_share_tokens (resource_type, resource_id, token_hash)
       SELECT resource_type, resource_id, token_hash FROM download_grants
       WHERE token IS NOT NULL AND length(token) < 8`,
      // Exact duplicate identities (only reachable through the old
      // check-then-insert race) collapse to the earliest row so the
      // unique index can be created; the share link keeps working.
      `DELETE FROM download_grants
       WHERE EXISTS (
         SELECT 1 FROM download_grants AS earlier
         WHERE earlier.resource_type = download_grants.resource_type
           AND earlier.resource_id = download_grants.resource_id
           AND earlier.token_hash = download_grants.token_hash
           AND (earlier.created_at < download_grants.created_at
             OR (earlier.created_at = download_grants.created_at AND earlier.id < download_grants.id))
       )`,
      ...ensureIndexStatements(
        schema,
        "idx_download_grants_identity_unique",
        "download_grants",
        ["resource_type", "resource_id", "token_hash"],
        { unique: true },
      ),
    ],
  },
];

const CLAIM_POLL_INTERVAL_MS = 100;
/** A claim whose heartbeat is older than this may be taken over. */
const CLAIM_TTL_MS = 10_000;
const CLAIM_HEARTBEAT_MS = 2_000;
/** Give up waiting on another isolate's claim after this long. */
const CLAIM_WAIT_LIMIT_MS = 60_000;

const inFlight = new WeakMap<D1Database, Promise<void>>();

/**
 * Apply any missing migrations once per isolate. Concurrent requests in
 * the same isolate share one promise; a failure clears the cache so the
 * next request retries instead of serving 500s until the isolate dies.
 */
export function ensureMigrated(db: D1Database): Promise<void> {
  let promise = inFlight.get(db);
  if (!promise) {
    promise = applyPendingMigrations(db).catch((error) => {
      inFlight.delete(db);
      throw error;
    });
    inFlight.set(db, promise);
  }
  return promise;
}

/** Uncached migration pass; exported for tests. */
export async function applyPendingMigrations(db: D1Database): Promise<void> {
  // Fast path only when every migration is both recorded applied AND
  // its schema signature verifies; a recorded row over a damaged
  // schema falls through to repair below. The d1_migrations CREATE
  // rides in the snapshot batch; recorded rows are read after it so a
  // fresh database does not SELECT from a missing table.
  const schema = await snapshotSchema(db, true);
  const recorded = await allRecordedRows(db);
  const settled = MIGRATIONS.every(
    (migration) =>
      (recorded.get(migration.name) ?? []).some(isAppliedValue) && migration.applied(schema),
  );
  if (settled) return;

  for (const migration of MIGRATIONS) {
    await processMigration(db, migration);
  }
}

type RecordedValue = string | null;

function isAppliedValue(value: RecordedValue): boolean {
  return Boolean(value) && !String(value).startsWith("pending:");
}

/** Epoch ms of a pending claim; legacy ''/NULL claims count as stale. */
function claimClaimedAt(value: RecordedValue): number | undefined {
  if (isAppliedValue(value)) return undefined;
  const match = /^pending:[^:]+:(\d+)$/.exec(value ?? "");
  return match ? Number(match[1]) : 0;
}

function hasFreshClaim(values: RecordedValue[], now = Date.now()): boolean {
  return values.some((value) => {
    const claimedAt = claimClaimedAt(value);
    return claimedAt !== undefined && now - claimedAt < CLAIM_TTL_MS;
  });
}

async function allRecordedRows(db: D1Database): Promise<Map<string, RecordedValue[]>> {
  const rows = await db
    .prepare("SELECT name, applied_at FROM d1_migrations")
    .all<{ name: string; applied_at: RecordedValue }>();
  const recorded = new Map<string, RecordedValue[]>();
  for (const row of rows.results) {
    const values = recorded.get(row.name) ?? [];
    values.push(row.applied_at);
    recorded.set(row.name, values);
  }
  return recorded;
}

async function recordedRows(db: D1Database, name: string): Promise<RecordedValue[]> {
  const rows = await db
    .prepare("SELECT applied_at FROM d1_migrations WHERE name = ?")
    .bind(name)
    .all<{ applied_at: RecordedValue }>();
  return rows.results.map((row) => row.applied_at);
}

type Claim = {
  token: string;
  /** Every applied_at value this claim has used (heartbeats rotate it). */
  values: Set<string>;
  /** Applied timestamp to restore on failure; null deletes the claim. */
  previous: string | null;
};

function claimValue(token: string): string {
  return `pending:${token}:${Date.now()}`;
}

/**
 * Atomically claim `name` for applying/repairing. Returns undefined
 * when another isolate holds a fresh claim. The single UPDATE matches
 * only applied, legacy-pending or heartbeat-stale rows, so exactly one
 * contender transitions them; a fresh claim is never overwritten.
 */
async function tryClaim(
  db: D1Database,
  name: string,
  values: RecordedValue[],
): Promise<Claim | undefined> {
  const token = crypto.randomUUID();
  const value = claimValue(token);
  if (values.length === 0) {
    const inserted = await db
      .prepare(
        `INSERT INTO d1_migrations (name, applied_at)
         SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM d1_migrations WHERE name = ?)`,
      )
      .bind(name, value, name)
      .run();
    return inserted.meta.changes ? { token, values: new Set([value]), previous: null } : undefined;
  }
  const staleBefore = Date.now() - CLAIM_TTL_MS;
  const updated = await db
    .prepare(
      `UPDATE d1_migrations SET applied_at = ?
       WHERE name = ? AND (
         applied_at IS NULL OR applied_at = ''
         OR applied_at NOT LIKE 'pending:%'
         OR CAST(substr(applied_at, -13) AS INTEGER) < ?
       )`,
    )
    .bind(value, name, staleBefore)
    .run();
  if (!updated.meta.changes) return undefined;
  const previous = values.find(isAppliedValue) ?? null;
  return { token, values: new Set([value]), previous: previous || null };
}

function startHeartbeat(db: D1Database, name: string, claim: Claim): () => void {
  let current = [...claim.values][0];
  const timer = setInterval(() => {
    const next = claimValue(claim.token);
    // Register before the write lands so completion/release matching
    // any claim value cannot miss an in-flight heartbeat.
    claim.values.add(next);
    void db
      .prepare("UPDATE d1_migrations SET applied_at = ? WHERE name = ? AND applied_at = ?")
      .bind(next, name, current)
      .run()
      .then((result) => {
        if (result.meta.changes) current = next;
      })
      .catch(() => undefined);
  }, CLAIM_HEARTBEAT_MS);
  return () => clearInterval(timer);
}

function claimPlaceholders(claim: Claim): string {
  return [...claim.values].map(() => "?").join(", ");
}

/** Mark applied only if this claim still owns the row. */
async function completeClaim(db: D1Database, name: string, claim: Claim): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE d1_migrations SET applied_at = CURRENT_TIMESTAMP
       WHERE name = ? AND applied_at IN (${claimPlaceholders(claim)})`,
    )
    .bind(name, ...claim.values)
    .run();
  return Boolean(result.meta.changes);
}

/** Undo a failed claim: restore the recorded row, or remove ours. */
async function releaseClaim(db: D1Database, name: string, claim: Claim): Promise<void> {
  if (claim.previous) {
    await db
      .prepare(
        `UPDATE d1_migrations SET applied_at = ?
         WHERE name = ? AND applied_at IN (${claimPlaceholders(claim)})`,
      )
      .bind(claim.previous, name, ...claim.values)
      .run();
  } else {
    await db
      .prepare(
        `DELETE FROM d1_migrations
         WHERE name = ? AND applied_at IN (${claimPlaceholders(claim)})`,
      )
      .bind(name, ...claim.values)
      .run();
  }
}

async function processMigration(db: D1Database, migration: Migration): Promise<void> {
  const waitStartedAt = Date.now();
  for (;;) {
    const [values, schema] = await Promise.all([
      recordedRows(db, migration.name),
      snapshotSchema(db),
    ]);
    const recordedApplied = values.some(isAppliedValue);

    if (migration.applied(schema)) {
      if (recordedApplied) return;
      if (!hasFreshClaim(values)) {
        // Signature present, row missing or stale-claimed: record it
        // without re-running. A fresh claim means the owner is about
        // to record it; wait below instead of stealing completion.
        if (values.length === 0) {
          await db
            .prepare(
              `INSERT INTO d1_migrations (name)
               SELECT ? WHERE NOT EXISTS (SELECT 1 FROM d1_migrations WHERE name = ?)`,
            )
            .bind(migration.name, migration.name)
            .run();
        } else {
          await db
            .prepare(
              `UPDATE d1_migrations SET applied_at = CURRENT_TIMESTAMP
               WHERE name = ? AND (
                 applied_at IS NULL OR applied_at = ''
                 OR (applied_at LIKE 'pending:%'
                   AND CAST(substr(applied_at, -13) AS INTEGER) < ?)
               )`,
            )
            .bind(migration.name, Date.now() - CLAIM_TTL_MS)
            .run();
        }
        continue;
      }
    } else if (!hasFreshClaim(values)) {
      const claim = await tryClaim(db, migration.name, values);
      if (claim) {
        const stopHeartbeat = startHeartbeat(db, migration.name, claim);
        try {
          // Re-check after claiming: the schema may have been repaired
          // manually between the snapshot and the claim.
          const fresh = await snapshotSchema(db);
          if (!migration.applied(fresh)) {
            const statements = migration.statements(fresh);
            if (statements.length > 0) {
              await db.batch(statements.map((sql) => db.prepare(sql)));
            }
            const verified = await snapshotSchema(db);
            if (!migration.applied(verified)) {
              throw new Error(
                `Migration ${migration.name} did not converge to its schema signature`,
              );
            }
          }
        } catch (error) {
          stopHeartbeat();
          await releaseClaim(db, migration.name, claim).catch(() => undefined);
          throw error;
        }
        stopHeartbeat();
        if (await completeClaim(db, migration.name, claim)) return;
        // Taken over after a heartbeat stall: loop and re-evaluate
        // against whoever owns it now instead of forcing completion.
        continue;
      }
    }

    // Another isolate holds a fresh claim (or won the claim race):
    // poll until it completes, releases, or its heartbeat goes stale.
    if (Date.now() - waitStartedAt > CLAIM_WAIT_LIMIT_MS) {
      throw new Error(`Migration ${migration.name} is still being applied by another isolate`);
    }
    await new Promise((resolve) => setTimeout(resolve, CLAIM_POLL_INTERVAL_MS));
  }
}

const SNAPSHOT_TABLES = [
  "sources",
  "collections",
  "templates",
  "app_settings",
  "download_grants",
  "recycle_bin",
  "files",
  "legacy_share_tokens",
];

async function snapshotSchema(
  db: D1Database,
  ensureMigrationsTable = false,
): Promise<SchemaSnapshot> {
  // One D1 batch (single round trip) instead of ~30 serial PRAGMA
  // queries: this runs on the first API request of every cold isolate,
  // and each serial D1 query costs a network round trip in production.
  const tablePlaceholders = SNAPSHOT_TABLES.map(() => "?").join(", ");
  const batchResults = await db.batch([
    ...(ensureMigrationsTable
      ? [
          db.prepare(
            `CREATE TABLE IF NOT EXISTS d1_migrations (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              name TEXT,
              applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
            )`,
          ),
        ]
      : []),
    db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'"),
    db
      .prepare(
        `SELECT m.name AS tbl, p.name AS col FROM sqlite_master m
         JOIN pragma_table_info(m.name) p
         WHERE m.type = 'table' AND m.name IN (${tablePlaceholders})`,
      )
      .bind(...SNAPSHOT_TABLES),
    db.prepare(
      `SELECT m.name, m.tbl_name, il."unique" AS is_unique FROM sqlite_master m
       LEFT JOIN pragma_index_list(m.tbl_name) il ON il.name = m.name
       WHERE m.type = 'index'`,
    ),
    db.prepare(
      `SELECT m.name AS idx, p.name AS col FROM sqlite_master m
       JOIN pragma_index_info(m.name) p
       WHERE m.type = 'index' ORDER BY m.name, p.seqno`,
    ),
  ]);
  const [tableResult, columnResult, indexResult, indexColumnResult] = batchResults.slice(
    ensureMigrationsTable ? 1 : 0,
  );
  const tables = new Map(
    (tableResult.results as { name: string; sql: string | null }[]).map((row) => [
      row.name,
      row.sql ?? "",
    ]),
  );
  const columns = new Map<string, Set<string>>();
  for (const row of columnResult.results as { tbl: string; col: string }[]) {
    let set = columns.get(row.tbl);
    if (!set) columns.set(row.tbl, (set = new Set()));
    set.add(row.col);
  }
  const indexes = new Map<string, IndexInfo>();
  for (const row of indexResult.results as {
    name: string;
    tbl_name: string;
    is_unique: number | null;
  }[]) {
    // Unique/columns detail only for snapshot tables, matching the
    // previous per-table PRAGMA walk; other indexes stay name-only.
    const detailed = SNAPSHOT_TABLES.includes(row.tbl_name);
    indexes.set(row.name, {
      table: row.tbl_name,
      unique: detailed ? Boolean(row.is_unique) : false,
      columns: [],
    });
  }
  for (const row of indexColumnResult.results as { idx: string; col: string | null }[]) {
    const index = indexes.get(row.idx);
    if (index && SNAPSHOT_TABLES.includes(index.table)) index.columns.push(row.col ?? "");
  }

  let builtinTemplateCount = 0;
  if (tables.has("templates")) {
    const placeholders = BUILTIN_TEMPLATE_IDS.map(() => "?").join(", ");
    builtinTemplateCount = Number(
      (await db
        .prepare(`SELECT COUNT(*) AS count FROM templates WHERE id IN (${placeholders})`)
        .bind(...BUILTIN_TEMPLATE_IDS)
        .first("count")) ?? 0,
    );
  }

  return { tables, columns, indexes, builtinTemplateCount };
}
