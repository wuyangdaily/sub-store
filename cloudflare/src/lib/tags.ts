import {
  ConflictError,
  listCollections,
  listSources,
  readSettingsWithVersion,
  settingsUpsertStatement,
} from "./store";
import { assertD1TextSize } from "./limits";
import type { CollectionRecord, SourceRecord } from "../types";

/**
 * Batch tag management (official frontend TagManagerPopup contract).
 *
 * Tags live in source/collection `meta.tag` (array, or a legacy comma
 * string), collection `meta.subscriptionTags` (legacy tag-based membership
 * references kept for data compatibility), and settings `tagOrder` /
 * `customTags`. This backend has no file/artifact/share tag storage, so
 * impact items only carry the `subs` and `collections` scopes.
 *
 * Every mutation is planned against a fresh snapshot, optionally checked
 * against the caller's previewed impact, and applied as one D1 batch so a
 * failure cannot leave half the records renamed.
 */

export type TagMutation =
  | { action: "rename"; from: string; to: string }
  | { action: "merge"; sources: string[]; target: string }
  | { action: "delete"; tags: string[] };

export type TagImpactItem = {
  scope: "subs" | "collections";
  name: string;
  subscriptionTags?: boolean;
};

export type TagImpact = {
  items: TagImpactItem[];
  collections: Array<{ name: string; added: string[]; removed: string[]; shares: string[] }>;
};

export class TagError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const MAX_TAG_NAME_LENGTH = 256;
const MAX_MUTATION_TAGS = 100;

/** Mirrors the frontend normalizeTagArray: array or comma string, trimmed, deduped. */
export function normalizeTagArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return [
      ...new Set(
        value.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean),
      ),
    ];
  }
  if (typeof value === "string") {
    return [
      ...new Set(
        value
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      ),
    ];
  }
  return [];
}

function validateTagName(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new TagError(`${label} is required`);
  }
  const name = value.trim();
  if (name.includes(",")) throw new TagError(`${label} must not contain a comma`);
  if (name.length > MAX_TAG_NAME_LENGTH) {
    throw new TagError(`${label} must be at most ${MAX_TAG_NAME_LENGTH} characters`);
  }
  return name;
}

function validateTagList(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new TagError(`${label} must be an array of tag names`);
  const names = [...new Set(value.map((item) => validateTagName(item, label)))];
  if (names.length === 0) throw new TagError(`${label} must not be empty`);
  if (names.length > MAX_MUTATION_TAGS) {
    throw new TagError(`${label} must contain at most ${MAX_MUTATION_TAGS} tags`);
  }
  return names;
}

/** Parses and validates a mutation body; `action` comes from the route/preview payload. */
export function parseTagMutation(input: Record<string, unknown>, action?: string): TagMutation {
  const kind = action || (typeof input.action === "string" ? input.action : "");
  if (kind === "rename") {
    const from = validateTagName(input.from, "Tag rename source");
    const to = validateTagName(input.to, "Tag rename target");
    if (from === to) throw new TagError("Tag rename target must differ from the source tag");
    return { action: "rename", from, to };
  }
  if (kind === "merge") {
    const target = validateTagName(input.target, "Tag merge target");
    const sources = validateTagList(input.sources, "Tag merge sources").filter(
      (name) => name !== target,
    );
    if (sources.length === 0) {
      throw new TagError("Tag merge sources must contain at least one tag other than the target");
    }
    return { action: "merge", sources, target };
  }
  if (kind === "delete") {
    return { action: "delete", tags: validateTagList(input.tags, "Tags to delete") };
  }
  throw new TagError("Tag action must be rename, merge, or delete");
}

function affectedTags(change: TagMutation): string[] {
  if (change.action === "rename") return [change.from];
  if (change.action === "merge") return change.sources;
  return change.tags;
}

/** Mirrors the frontend transformTags. */
export function transformTags(value: unknown, change: TagMutation): string[] {
  const tags = normalizeTagArray(value);
  if (change.action === "delete") return tags.filter((tag) => !change.tags.includes(tag));
  const sources = change.action === "rename" ? [change.from] : change.sources;
  const target = change.action === "rename" ? change.to : change.target;
  return [...new Set(tags.map((tag) => (sources.includes(tag) ? target : tag)))];
}

type TagState = {
  sources: SourceRecord[];
  collections: CollectionRecord[];
  settings: Record<string, unknown>;
  settingsUpdatedAt?: number;
  tagOrder: string[];
  customTags: string[];
};

async function loadTagState(env: SubStoreEnv): Promise<TagState> {
  const [sources, collections, { settings, updatedAt }] = await Promise.all([
    listSources(env),
    listCollections(env),
    readSettingsWithVersion(env),
  ]);
  return {
    sources,
    collections,
    settings,
    settingsUpdatedAt: updatedAt,
    tagOrder: normalizeTagArray(settings.tagOrder),
    customTags: normalizeTagArray(settings.customTags),
  };
}

function knownTags(state: TagState): Set<string> {
  const names = new Set<string>(state.customTags);
  for (const source of state.sources)
    normalizeTagArray(source.meta.tag).forEach((tag) => names.add(tag));
  for (const collection of state.collections) {
    normalizeTagArray(collection.meta.tag).forEach((tag) => names.add(tag));
    normalizeTagArray(collection.meta.subscriptionTags).forEach((tag) => names.add(tag));
  }
  return names;
}

function displayName(record: { id: string; name: string }): string {
  return record.name || record.id;
}

function computeImpact(state: TagState, change: TagMutation): TagImpact {
  const affected = new Set(affectedTags(change));
  const items: TagImpactItem[] = [];

  for (const source of state.sources) {
    if (normalizeTagArray(source.meta.tag).some((tag) => affected.has(tag))) {
      items.push({ scope: "subs", name: displayName(source) });
    }
  }

  const collections: TagImpact["collections"] = [];
  for (const collection of state.collections) {
    const tagHit = normalizeTagArray(collection.meta.tag).some((tag) => affected.has(tag));
    const subscriptionTags = normalizeTagArray(collection.meta.subscriptionTags);
    const subscriptionHit = subscriptionTags.some((tag) => affected.has(tag));
    if (tagHit || subscriptionHit) {
      items.push({
        scope: "collections",
        name: displayName(collection),
        ...(subscriptionHit ? { subscriptionTags: true } : {}),
      });
    }

    // Legacy tag-based membership: which sources the collection's
    // subscriptionTags select before vs after the mutation.
    if (subscriptionTags.length > 0) {
      const nextSubscriptionTags = transformTags(subscriptionTags, change);
      const before = state.sources.filter((source) =>
        normalizeTagArray(source.meta.tag).some((tag) => subscriptionTags.includes(tag)),
      );
      const after = state.sources.filter((source) =>
        transformTags(source.meta.tag, change).some((tag) => nextSubscriptionTags.includes(tag)),
      );
      const beforeIds = new Set(before.map((source) => source.id));
      const afterIds = new Set(after.map((source) => source.id));
      const added = after.filter((source) => !beforeIds.has(source.id)).map(displayName);
      const removed = before.filter((source) => !afterIds.has(source.id)).map(displayName);
      if (added.length > 0 || removed.length > 0) {
        collections.push({ name: displayName(collection), added, removed, shares: [] });
      }
    }
  }

  return { items, collections };
}

function canonicalImpact(value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const impact = value as Record<string, unknown>;
  if (!Array.isArray(impact.items) || !Array.isArray(impact.collections)) return undefined;
  const items = impact.items.map((item) => {
    const entry = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    return {
      scope: entry.scope,
      name: entry.name,
      ...(entry.subscriptionTags ? { subscriptionTags: true } : {}),
    };
  });
  const collections = impact.collections.map((item) => {
    const entry = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    return {
      name: entry.name,
      added: Array.isArray(entry.added) ? entry.added : [],
      removed: Array.isArray(entry.removed) ? entry.removed : [],
      shares: Array.isArray(entry.shares) ? entry.shares : [],
    };
  });
  return JSON.stringify({ items, collections });
}

export async function listTags(env: SubStoreEnv) {
  const state = await loadTagState(env);
  const summaries = new Map<
    string,
    {
      name: string;
      totalCount: number;
      counts: {
        subCol: number;
        subs: number;
        collections: number;
        subscriptionTags: number;
        share: number;
        file: number;
        artifact: number;
      };
    }
  >();
  const ensure = (name: string) => {
    let entry = summaries.get(name);
    if (!entry) {
      entry = {
        name,
        totalCount: 0,
        counts: {
          subCol: 0,
          subs: 0,
          collections: 0,
          subscriptionTags: 0,
          share: 0,
          file: 0,
          artifact: 0,
        },
      };
      summaries.set(name, entry);
    }
    return entry;
  };
  for (const source of state.sources) {
    for (const tag of normalizeTagArray(source.meta.tag)) {
      const entry = ensure(tag);
      entry.counts.subs += 1;
      entry.counts.subCol += 1;
      entry.totalCount += 1;
    }
  }
  for (const collection of state.collections) {
    for (const tag of normalizeTagArray(collection.meta.tag)) {
      const entry = ensure(tag);
      entry.counts.collections += 1;
      entry.counts.subCol += 1;
      entry.totalCount += 1;
    }
    for (const tag of normalizeTagArray(collection.meta.subscriptionTags)) {
      ensure(tag).counts.subscriptionTags += 1;
    }
  }
  state.customTags.forEach((tag) => ensure(tag));

  const remaining = new Set(summaries.keys());
  const ordered = state.tagOrder.filter((name) => remaining.delete(name));
  const tags = [...ordered, ...remaining].map((name) => summaries.get(name)!);
  return { tags, tagOrder: state.tagOrder, customTags: state.customTags };
}

export async function createTag(env: SubStoreEnv, input: Record<string, unknown>) {
  const name = validateTagName(input.name, "Tag name");
  // Version-guarded settings write with retry: a concurrent settings
  // edit is merged against, not whole-row overwritten.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const state = await loadTagState(env);
    if (knownTags(state).has(name)) throw new TagError(`Tag already exists: ${name}`, 409);
    const customTags = [...state.customTags, name];
    // Match the frontend's legacy path: only extend an existing custom order.
    const tagOrder = state.tagOrder.length > 0 ? [...state.tagOrder, name] : state.tagOrder;
    const result = await settingsUpsertStatement(
      env,
      { ...state.settings, customTags, tagOrder },
      Math.max(Date.now(), (state.settingsUpdatedAt ?? 0) + 1),
      { expectedUpdatedAt: state.settingsUpdatedAt ?? null },
    ).run();
    if (result.meta.changes > 0) return { name, customTags, tagOrder };
  }
  throw new ConflictError("Settings were modified concurrently; reload and retry");
}

export async function previewTagMutation(env: SubStoreEnv, change: TagMutation) {
  const state = await loadTagState(env);
  return computeImpact(state, change);
}

export async function mutateTags(env: SubStoreEnv, change: TagMutation, expectedImpact: unknown) {
  const expected = canonicalImpact(expectedImpact);
  if (expected === undefined) {
    throw new TagError("expectedImpact from the tag preview is required");
  }
  const state = await loadTagState(env);
  const known = knownTags(state);
  const missing = affectedTags(change).filter((name) => !known.has(name));
  if (missing.length > 0) throw new TagError(`Tag not found: ${missing.join(", ")}`, 404);
  const impact = computeImpact(state, change);
  if (canonicalImpact(impact) !== expected) {
    throw new TagError(
      "Tag usage changed since the preview; review the updated impact and retry",
      409,
      "TAG_IMPACT_CHANGED",
    );
  }

  const now = Date.now();
  const statements: D1PreparedStatement[] = [];
  let totalUpdated = 0;

  for (const source of state.sources) {
    const next = transformTags(source.meta.tag, change);
    if (JSON.stringify(next) === JSON.stringify(normalizeTagArray(source.meta.tag))) continue;
    const metaJson = JSON.stringify({ ...source.meta, tag: next });
    assertD1TextSize(metaJson, "Source meta");
    statements.push(
      env.DB.prepare(
        "UPDATE sources SET meta_json = ?, updated_at = ? WHERE id = ? AND updated_at = ?",
      ).bind(metaJson, Math.max(now, source.updatedAt + 1), source.id, source.updatedAt),
    );
    totalUpdated += 1;
  }
  for (const collection of state.collections) {
    const nextTag = transformTags(collection.meta.tag, change);
    const hasSubscriptionTags = "subscriptionTags" in collection.meta;
    const nextSubscriptionTags = transformTags(collection.meta.subscriptionTags, change);
    const tagChanged =
      JSON.stringify(nextTag) !== JSON.stringify(normalizeTagArray(collection.meta.tag));
    const subscriptionChanged =
      hasSubscriptionTags &&
      JSON.stringify(nextSubscriptionTags) !==
        JSON.stringify(normalizeTagArray(collection.meta.subscriptionTags));
    if (!tagChanged && !subscriptionChanged) continue;
    const metaJson = JSON.stringify({
      ...collection.meta,
      tag: nextTag,
      ...(hasSubscriptionTags ? { subscriptionTags: nextSubscriptionTags } : {}),
    });
    assertD1TextSize(metaJson, "Collection meta");
    statements.push(
      env.DB.prepare(
        "UPDATE collections SET meta_json = ?, updated_at = ? WHERE id = ? AND updated_at = ?",
      ).bind(
        metaJson,
        Math.max(now, collection.updatedAt + 1),
        collection.id,
        collection.updatedAt,
      ),
    );
    totalUpdated += 1;
  }

  const tagOrder = transformTags(state.tagOrder, change);
  const customTags = transformTags(state.customTags, change);
  statements.push(
    settingsUpsertStatement(
      env,
      { ...state.settings, tagOrder, customTags },
      Math.max(now, (state.settingsUpdatedAt ?? 0) + 1),
      { expectedUpdatedAt: state.settingsUpdatedAt ?? null },
    ),
  );
  const results = await env.DB.batch(statements);
  // Every statement is version-conditional; a no-op means a concurrent
  // edit landed after the snapshot. Transforms already applied by this
  // batch are idempotent, so a fresh preview + retry converges.
  if (results.some((result) => result.meta.changes === 0)) {
    throw new TagError(
      "Tag usage changed since the preview; review the updated impact and retry",
      409,
      "TAG_IMPACT_CHANGED",
    );
  }

  return { action: change.action, totalUpdated, tagOrder, customTags, impact };
}

export async function updateTagOrder(env: SubStoreEnv, input: Record<string, unknown>) {
  if (!Array.isArray(input.tagOrder)) throw new TagError("tagOrder must be an array of tag names");
  const tagOrder = input.tagOrder.length === 0 ? [] : validateTagList(input.tagOrder, "tagOrder");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const state = await loadTagState(env);
    const known = knownTags(state);
    const unknown = tagOrder.filter((name) => !known.has(name));
    if (unknown.length > 0) throw new TagError(`Unknown tags in tagOrder: ${unknown.join(", ")}`);
    const result = await settingsUpsertStatement(
      env,
      { ...state.settings, tagOrder },
      Math.max(Date.now(), (state.settingsUpdatedAt ?? 0) + 1),
      { expectedUpdatedAt: state.settingsUpdatedAt ?? null },
    ).run();
    if (result.meta.changes > 0) return { tagOrder, customTags: state.customTags };
  }
  throw new ConflictError("Settings were modified concurrently; reload and retry");
}
