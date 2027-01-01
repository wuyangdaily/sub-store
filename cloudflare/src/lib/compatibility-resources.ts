import { normalizeTargetAlias } from "./targets";
import { assertD1RowSize } from "./limits";
import type {
  DownloadGrantRecord,
  RecycleBinRecord,
  ShareExpirationMode,
  ShareResourceType,
  SubscriptionTarget,
} from "../types";

type GrantRow = {
  id: string;
  token_hash: string;
  token: string | null;
  resource_type: string;
  resource_id: string;
  target: string;
  expires_at: number | null;
  enabled: number;
  display_name: string;
  remark: string;
  tag_json: string;
  icon: string;
  is_icon_color: number | null;
  icon_fit: string;
  age_public_key: string;
  mode: string;
  expires_in: string;
  expires_value: string;
  expires_unit: string;
  count_limit: number | null;
  used_count: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
};

type RecycleRow = {
  id: string;
  resource_type: string;
  resource_id: string;
  snapshot_json: string;
  deleted_at: number;
};

const MAX_RECYCLE_ENTRIES = 50;

export type ShareInput = {
  resourceType: ShareResourceType;
  resourceId: string;
  token?: string;
  target?: SubscriptionTarget;
  expiresAt?: number;
  enabled?: boolean;
  displayName?: string;
  remark?: string;
  tag?: string[];
  icon?: string;
  isIconColor?: boolean;
  iconFit?: string;
  agePublicKey?: string;
  mode?: ShareExpirationMode;
  expiresIn?: string;
  expiresValue?: string;
  expiresUnit?: string;
  count?: number;
  usedCount?: number;
  sortOrder?: number;
};

const GRANT_COLUMNS = `id, token_hash, token, resource_type, resource_id, target,
  expires_at, enabled, display_name, remark, tag_json, icon, is_icon_color,
  icon_fit, age_public_key, mode, expires_in, expires_value, expires_unit,
  count_limit, used_count, sort_order, created_at, updated_at`;
// List projection: grantFromRow never exposes the hash, so lists do not
// read it out of D1 at all. Detail/snapshot/authorize keep GRANT_COLUMNS.
const GRANT_LIST_COLUMNS = GRANT_COLUMNS.replace("token_hash, ", "");

export async function createDownloadGrant(env: SubStoreEnv, input: ShareInput) {
  const now = Date.now();
  const id = crypto.randomUUID();
  const token = input.token || randomToken();
  const tokenHash = await sha256Hex(token);
  const tagJson = JSON.stringify(input.tag || []);
  assertD1RowSize(
    [
      id,
      tokenHash,
      token,
      input.resourceType,
      input.resourceId,
      input.target,
      input.displayName,
      input.remark,
      tagJson,
      input.icon,
      input.iconFit,
      input.agePublicKey,
      input.mode,
      input.expiresIn,
      input.expiresValue,
      input.expiresUnit,
    ],
    "Share",
  );
  // sort_order is computed inside the INSERT so concurrent creates
  // cannot read the same MAX and collide on the same position.
  const inserted = await env.DB.prepare(
    `INSERT INTO download_grants (${GRANT_COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
       COALESCE(?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM download_grants)), ?, ?)
     RETURNING ${GRANT_COLUMNS}`,
  )
    .bind(
      id,
      tokenHash,
      // The plain token is kept so the official share page can list, edit
      // and rebuild the public URL (official backend does the same).
      token,
      input.resourceType,
      input.resourceId,
      input.target || "",
      input.expiresAt || null,
      input.enabled === false ? 0 : 1,
      input.displayName || "",
      input.remark || "",
      tagJson,
      input.icon || "",
      input.isIconColor === undefined ? null : input.isIconColor ? 1 : 0,
      input.iconFit || "",
      input.agePublicKey || "",
      input.mode || "",
      input.expiresIn || "",
      input.expiresValue || "",
      input.expiresUnit || "",
      input.count || null,
      input.usedCount || 0,
      input.sortOrder ?? null,
      now,
      now,
    )
    .first<GrantRow>();
  return { grant: inserted ? grantFromRow(inserted) : await getDownloadGrant(env, id), token };
}

/** Toolbox list: newest first, as before B7. */
export async function listDownloadGrants(
  env: SubStoreEnv,
  options: { limit?: number; excludeFile?: boolean } = {},
) {
  // The file exclusion is in SQL, not after LIMIT: filtering a capped
  // page in memory would silently drop older non-file grants.
  const where = options.excludeFile ? "WHERE resource_type != 'file'" : "";
  const rows =
    options.limit === undefined
      ? await env.DB.prepare(
          `SELECT ${GRANT_LIST_COLUMNS} FROM download_grants ${where} ORDER BY created_at DESC`,
        ).all<GrantRow>()
      : await env.DB.prepare(
          `SELECT ${GRANT_LIST_COLUMNS} FROM download_grants ${where} ORDER BY created_at DESC LIMIT ?`,
        )
          .bind(options.limit)
          .all<GrantRow>();
  return rows.results.map(grantFromRow);
}

/** Official share list: explicit sort order, then creation order. */
export async function listShares(env: SubStoreEnv, options: { limit?: number } = {}) {
  const rows =
    options.limit === undefined
      ? await env.DB.prepare(
          `SELECT ${GRANT_LIST_COLUMNS} FROM download_grants ORDER BY sort_order ASC, created_at ASC`,
        ).all<GrantRow>()
      : await env.DB.prepare(
          `SELECT ${GRANT_LIST_COLUMNS} FROM download_grants ORDER BY sort_order ASC, created_at ASC LIMIT ?`,
        )
          .bind(options.limit)
          .all<GrantRow>();
  return rows.results.map(grantFromRow);
}

/**
 * Every share for backup export, including the token hash: legacy
 * toolbox grants have no plain token, so the hash is the only way a
 * restore can keep their links working. Backup files therefore carry
 * live share credentials, like the subscription URLs they already hold.
 */
export async function listSharesForBackup(env: SubStoreEnv) {
  const rows = await env.DB.prepare(
    `SELECT ${GRANT_COLUMNS} FROM download_grants ORDER BY sort_order ASC, created_at ASC`,
  ).all<GrantRow>();
  return rows.results.map((row) => ({ ...grantFromRow(row), tokenHash: row.token_hash }));
}

export async function getDownloadGrant(env: SubStoreEnv, id: string) {
  const row = await env.DB.prepare(`SELECT ${GRANT_COLUMNS} FROM download_grants WHERE id = ?`)
    .bind(id)
    .first<GrantRow>();
  return row ? grantFromRow(row) : undefined;
}

export async function getDownloadGrantSnapshot(env: SubStoreEnv, id: string) {
  const row = await env.DB.prepare(`SELECT ${GRANT_COLUMNS} FROM download_grants WHERE id = ?`)
    .bind(id)
    .first<GrantRow>();
  return row ? { ...grantFromRow(row), tokenHash: row.token_hash } : undefined;
}

/**
 * Official identity is (type, name, token). Legacy toolbox grants have
 * no plain token; the official page addresses them by grant id, so an
 * id match counts only while token is still NULL.
 */
export async function findShareByIdentity(
  env: SubStoreEnv,
  resourceType: ShareResourceType,
  resourceId: string,
  token: string,
) {
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT ${GRANT_COLUMNS} FROM download_grants
     WHERE resource_type = ? AND resource_id = ?
       AND (token_hash = ? OR (token IS NULL AND id = ?))
     LIMIT 1`,
  )
    .bind(resourceType, resourceId, tokenHash, token)
    .first<GrantRow>();
  return row ? { ...grantFromRow(row), tokenHash: row.token_hash } : undefined;
}

/** Minimum length for new custom share tokens (see migration 0007). */
export const MIN_SHARE_TOKEN_LENGTH = 8;

/**
 * True when this exact share identity already used a short custom token
 * before the minimum existed; such shares may keep their token on edit.
 */
export async function isLegacyShareToken(
  env: SubStoreEnv,
  resourceType: ShareResourceType,
  resourceId: string,
  token: string,
): Promise<boolean> {
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    "SELECT token_hash FROM legacy_share_tokens WHERE resource_type = ? AND resource_id = ? AND token_hash = ?",
  )
    .bind(resourceType, resourceId, tokenHash)
    .first();
  return Boolean(row);
}

/**
 * Legacy short-token grandfather records (migration 0007) must not outlive
 * the share they grandfather: a permanently deleted share/resource, or a
 * share replaced by a long-token one, must not leave behind a standing
 * permission to recreate a weak short token for that resource. The
 * NOT EXISTS guard keeps a record whose grant is still live (archive
 * restore, the editor's delete+create edit, a recreated resource), so
 * cleanup can run on any of those paths without breaking them.
 */
const LEGACY_TOKEN_LIVE_GRANT_GUARD = `NOT EXISTS (
  SELECT 1 FROM download_grants
  WHERE download_grants.resource_type = legacy_share_tokens.resource_type
    AND download_grants.resource_id = legacy_share_tokens.resource_id
    AND download_grants.token_hash = legacy_share_tokens.token_hash
)`;

export function deleteLegacyShareTokenStatement(
  env: SubStoreEnv,
  resourceType: ShareResourceType,
  resourceId: string,
  tokenHash: string,
) {
  return env.DB.prepare(
    `DELETE FROM legacy_share_tokens
     WHERE resource_type = ? AND resource_id = ? AND token_hash = ?
       AND ${LEGACY_TOKEN_LIVE_GRANT_GUARD}`,
  ).bind(resourceType, resourceId, tokenHash);
}

export function deleteLegacyShareTokensForResourceStatement(
  env: SubStoreEnv,
  resourceType: ShareResourceType,
  resourceId: string,
) {
  return env.DB.prepare(
    `DELETE FROM legacy_share_tokens
     WHERE resource_type = ? AND resource_id = ?
       AND ${LEGACY_TOKEN_LIVE_GRANT_GUARD}`,
  ).bind(resourceType, resourceId);
}

/** Drop grandfather records for one resource whose grant is gone. */
export async function pruneLegacyShareTokensForResource(
  env: SubStoreEnv,
  resourceType: ShareResourceType,
  resourceId: string,
) {
  await deleteLegacyShareTokensForResourceStatement(env, resourceType, resourceId).run();
}

export async function updateDownloadGrant(
  env: SubStoreEnv,
  id: string,
  input: { enabled?: boolean; expiresAt?: number | null },
) {
  // Only the provided fields are written, in one UPDATE: the old
  // read-merge-write could resurrect a stale enabled/expiresAt over a
  // concurrent toggle. No fields provided reads the row back unchanged.
  const assignments: string[] = [];
  const values: unknown[] = [];
  if (input.enabled !== undefined) {
    assignments.push("enabled = ?");
    values.push(input.enabled ? 1 : 0);
  }
  if (input.expiresAt !== undefined) {
    assignments.push("expires_at = ?");
    values.push(input.expiresAt || null);
  }
  if (assignments.length === 0) return getDownloadGrant(env, id);
  assignments.push("updated_at = ?");
  values.push(Date.now(), id);
  const updated = await env.DB.prepare(
    `UPDATE download_grants SET ${assignments.join(", ")} WHERE id = ?
     RETURNING ${GRANT_COLUMNS}`,
  )
    .bind(...values)
    .first<GrantRow>();
  return updated ? grantFromRow(updated) : undefined;
}

export async function sortShares(env: SubStoreEnv, keys: string[]) {
  const shares = await listShares(env);
  const byKey = new Map(shares.map((share) => [shareSortKey(share), share.id]));
  const statements: D1PreparedStatement[] = [];
  keys.forEach((key, index) => {
    const id = byKey.get(key);
    if (id) {
      statements.push(
        env.DB.prepare("UPDATE download_grants SET sort_order = ? WHERE id = ?").bind(index, id),
      );
    }
  });
  if (statements.length > 0) await env.DB.batch(statements);
  return listShares(env);
}

/** The drag-sort key the official Share page sends: `type-name-token`. */
export function shareSortKey(share: DownloadGrantRecord) {
  const type =
    share.resourceType === "source" ? "sub" : share.resourceType === "collection" ? "col" : "file";
  return `${type}-${share.resourceId}-${share.token || share.id}`;
}

// Share links must not outlive their resource, or recreating the same id would revive them.
export function deleteResourceGrantsStatement(
  env: SubStoreEnv,
  resourceType: ShareResourceType,
  resourceId: string,
) {
  return env.DB.prepare(
    "DELETE FROM download_grants WHERE resource_type = ? AND resource_id = ?",
  ).bind(resourceType, resourceId);
}

export function renameResourceGrantsStatement(
  env: SubStoreEnv,
  resourceType: ShareResourceType,
  fromId: string,
  toId: string,
) {
  return env.DB.prepare(
    "UPDATE download_grants SET resource_id = ?, updated_at = ? WHERE resource_type = ? AND resource_id = ?",
  ).bind(toId, Date.now(), resourceType, fromId);
}

export function restoreDownloadGrantStatement(
  env: SubStoreEnv,
  snapshot: Record<string, unknown>,
  options: { upsert?: boolean; insertOnly?: boolean } = {},
) {
  const id = stringValue(snapshot.id);
  const tokenHash = stringValue(snapshot.tokenHash);
  const resourceType: ShareResourceType =
    snapshot.resourceType === "collection"
      ? "collection"
      : snapshot.resourceType === "file"
        ? "file"
        : "source";
  const resourceId = stringValue(snapshot.resourceId);
  if (!id || !tokenHash || !resourceId) throw new Error("Share snapshot is invalid");
  const target = normalizeTargetAlias(snapshot.target) || undefined;
  const createdAt = numberValue(snapshot.createdAt) || Date.now();
  const tag = Array.isArray(snapshot.tag)
    ? snapshot.tag.filter((item): item is string => typeof item === "string")
    : [];
  assertD1RowSize(
    [
      id,
      tokenHash,
      stringValue(snapshot.token),
      resourceType,
      resourceId,
      target,
      stringValue(snapshot.displayName),
      stringValue(snapshot.remark),
      JSON.stringify(tag),
      stringValue(snapshot.icon),
      stringValue(snapshot.iconFit),
      stringValue(snapshot.agePublicKey),
    ],
    "Share",
  );
  const conflict = options.insertOnly
    ? " ON CONFLICT(id) DO NOTHING"
    : options.upsert
      ? ` ON CONFLICT(id) DO UPDATE SET
           token_hash = excluded.token_hash, token = excluded.token,
           resource_type = excluded.resource_type, resource_id = excluded.resource_id,
           target = excluded.target, expires_at = excluded.expires_at,
           enabled = excluded.enabled, display_name = excluded.display_name,
           remark = excluded.remark, tag_json = excluded.tag_json, icon = excluded.icon,
           is_icon_color = excluded.is_icon_color, icon_fit = excluded.icon_fit,
           age_public_key = excluded.age_public_key, mode = excluded.mode,
           expires_in = excluded.expires_in, expires_value = excluded.expires_value,
           expires_unit = excluded.expires_unit, count_limit = excluded.count_limit,
           used_count = excluded.used_count, sort_order = excluded.sort_order,
           updated_at = excluded.updated_at`
      : "";
  return env.DB.prepare(
    `INSERT INTO download_grants (${GRANT_COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${conflict}`,
  ).bind(
    id,
    tokenHash,
    stringValue(snapshot.token) || null,
    resourceType,
    resourceId,
    target || "",
    numberValue(snapshot.expiresAt) || null,
    snapshot.enabled === false ? 0 : 1,
    stringValue(snapshot.displayName),
    stringValue(snapshot.remark),
    JSON.stringify(tag),
    stringValue(snapshot.icon),
    typeof snapshot.isIconColor === "boolean" ? (snapshot.isIconColor ? 1 : 0) : null,
    stringValue(snapshot.iconFit),
    stringValue(snapshot.agePublicKey),
    ["duration", "datetime", "count"].includes(stringValue(snapshot.mode))
      ? stringValue(snapshot.mode)
      : "",
    stringValue(snapshot.expiresIn),
    stringValue(snapshot.expiresValue),
    stringValue(snapshot.expiresUnit),
    numberValue(snapshot.count) || null,
    numberValue(snapshot.usedCount) || 0,
    numberValue(snapshot.sortOrder) || 0,
    createdAt,
    Date.now(),
  );
}

/**
 * Two-phase share authorization so a counted share is only spent once
 * its resource is known to exist: peek validates the token (known,
 * enabled, unexpired, not exhausted, target allowed) without touching
 * used_count; the caller then loads the resource and, only if it is
 * present (and enabled, for sources/collections), calls
 * consumeShareDownload. A share whose resource was deleted/disabled
 * therefore keeps its remaining count.
 */
export async function peekShareDownload(
  env: SubStoreEnv,
  token: string | undefined,
  resourceType: ShareResourceType,
  resourceId: string,
  target?: SubscriptionTarget,
): Promise<DownloadGrantRecord | undefined> {
  if (!token) return undefined;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT ${GRANT_COLUMNS} FROM download_grants
     WHERE resource_type = ? AND resource_id = ?
       AND (token_hash = ? OR (token IS NULL AND id = ?))
     LIMIT 1`,
  )
    .bind(resourceType, resourceId, tokenHash, token)
    .first<GrantRow>();
  if (!row || !row.enabled) return undefined;
  if (row.expires_at !== null && row.expires_at <= Date.now()) return undefined;
  if (row.count_limit !== null && row.used_count >= row.count_limit) return undefined;
  const restrictedTarget = normalizeTargetAlias(row.target);
  if (restrictedTarget && target && restrictedTarget !== target) return undefined;
  return grantFromRow(row);
}

/**
 * Atomically consumes one use of a peeked share. The consume is a
 * single conditional UPDATE so parallel downloads cannot exceed the
 * limit even though both peeked successfully; a failed render after
 * this point still counts as a use (official semantics: the count is
 * spent on access). Returns the grant (for its age key) or undefined
 * when the share was disabled, expired or exhausted in the meantime.
 */
export async function consumeShareDownload(
  env: SubStoreEnv,
  grant: DownloadGrantRecord,
): Promise<DownloadGrantRecord | undefined> {
  const now = Date.now();
  const consumed = await env.DB.prepare(
    `UPDATE download_grants
     SET used_count = used_count + 1, updated_at = ?
     WHERE id = ? AND enabled = 1
       AND (expires_at IS NULL OR expires_at > ?)
       AND (count_limit IS NULL OR used_count < count_limit)
     RETURNING used_count, updated_at`,
  )
    .bind(now, grant.id, now)
    .first<{ used_count: number; updated_at: number }>();
  if (!consumed) return undefined;
  return { ...grant, usedCount: consumed.used_count, updatedAt: consumed.updated_at };
}

function grantFromRow(row: GrantRow): DownloadGrantRecord {
  return {
    id: row.id,
    token: row.token || undefined,
    resourceType:
      row.resource_type === "collection" || row.resource_type === "file"
        ? row.resource_type
        : "source",
    resourceId: row.resource_id,
    target: normalizeTargetAlias(row.target),
    expiresAt: row.expires_at || undefined,
    enabled: Boolean(row.enabled),
    displayName: row.display_name || "",
    remark: row.remark || "",
    tag: parseTagJson(row.tag_json),
    icon: row.icon || undefined,
    isIconColor: row.is_icon_color === null ? undefined : Boolean(row.is_icon_color),
    iconFit: row.icon_fit || undefined,
    agePublicKey: row.age_public_key || undefined,
    mode:
      row.mode === "duration" || row.mode === "datetime" || row.mode === "count"
        ? row.mode
        : undefined,
    expiresIn: row.expires_in || undefined,
    expiresValue: row.expires_value || undefined,
    expiresUnit: row.expires_unit || undefined,
    count: row.count_limit || undefined,
    usedCount: row.used_count || 0,
    sortOrder: row.sort_order || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseTagJson(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value || "[]");
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export type ResourceDeleteMode = "archive" | "permanent";

/**
 * Deletes a resource either into the recycle bin ("archive", the default for
 * callers that pass no mode) or for good ("permanent": no recycle entry is
 * written, so the snapshot cannot be restored from the toolbox recycle bin).
 */
export async function deleteResource(
  env: SubStoreEnv,
  resourceType: RecycleBinRecord["resourceType"],
  resourceId: string,
  snapshot: Record<string, unknown>,
  deleteStatements: D1PreparedStatement | D1PreparedStatement[],
  mode: ResourceDeleteMode = "archive",
) {
  if (mode === "permanent") {
    await env.DB.batch(Array.isArray(deleteStatements) ? deleteStatements : [deleteStatements]);
    return { resourceType, resourceId, mode };
  }
  const archived = await archiveAndDeleteResource(
    env,
    resourceType,
    resourceId,
    snapshot,
    deleteStatements,
  );
  return { ...archived, mode };
}

export async function archiveAndDeleteResource(
  env: SubStoreEnv,
  resourceType: RecycleBinRecord["resourceType"],
  resourceId: string,
  snapshot: Record<string, unknown>,
  deleteStatements: D1PreparedStatement | D1PreparedStatement[],
) {
  const deletedAt = Date.now();
  const id = crypto.randomUUID();
  const snapshotJson = JSON.stringify(snapshot);
  // A large source/file snapshot can exceed D1's row limit even when
  // the live row fit; fail with 413 before deleting anything instead
  // of a raw D1 error mid-batch.
  assertD1RowSize([id, resourceType, resourceId, snapshotJson], "Archive snapshot");
  await env.DB.batch([
    // sort_order below the current minimum puts the newest archive on top
    // of the archive page without disturbing a manual drag order.
    env.DB.prepare(
      `INSERT INTO recycle_bin (id, resource_type, resource_id, snapshot_json, deleted_at, sort_order)
       VALUES (?, ?, ?, ?, ?, COALESCE((SELECT MIN(sort_order) FROM recycle_bin), 0) - 1)`,
    ).bind(id, resourceType, resourceId, snapshotJson, deletedAt),
    ...(Array.isArray(deleteStatements) ? deleteStatements : [deleteStatements]),
    env.DB.prepare(
      `DELETE FROM recycle_bin WHERE id IN (
         SELECT id FROM recycle_bin ORDER BY deleted_at DESC LIMIT -1 OFFSET ?
       )`,
    ).bind(MAX_RECYCLE_ENTRIES),
  ]);
  return { id, resourceType, resourceId, deletedAt };
}

type RecycleSummaryRow = {
  id: string;
  resource_type: string;
  resource_id: string;
  deleted_at: number;
  display_name: string | null;
  snapshot_name: string | null;
  target: string | null;
  snapshot_resource_type: string | null;
  snapshot_resource_id: string | null;
  remark: string | null;
  tag: string | null;
  icon: string | null;
  is_icon_color: number | null;
  icon_fit: string | null;
  meta_remark: string | null;
  meta_tag: string | null;
  meta_icon: string | null;
  meta_is_icon_color: number | null;
  meta_icon_fit: string | null;
};

/**
 * Archive/recycle list projection: only the display fields are extracted
 * from snapshot_json in SQL, so listing never loads stored subscription
 * content, file bodies or template configs. Restore reads the full row
 * via getRecycleBinEntry. The returned snapshot keeps the shape
 * recycleEntryToArchiveEntry consumes.
 */
export async function listRecycleBin(env: SubStoreEnv) {
  const rows = await env.DB.prepare(
    `SELECT id, resource_type, resource_id, deleted_at,
       json_extract(snapshot_json, '$.displayName') AS display_name,
       json_extract(snapshot_json, '$.name') AS snapshot_name,
       json_extract(snapshot_json, '$.target') AS target,
       json_extract(snapshot_json, '$.resourceType') AS snapshot_resource_type,
       json_extract(snapshot_json, '$.resourceId') AS snapshot_resource_id,
       json_extract(snapshot_json, '$.remark') AS remark,
       json_extract(snapshot_json, '$.tag') AS tag,
       json_extract(snapshot_json, '$.icon') AS icon,
       json_extract(snapshot_json, '$.isIconColor') AS is_icon_color,
       json_extract(snapshot_json, '$.iconFit') AS icon_fit,
       json_extract(snapshot_json, '$.meta.remark') AS meta_remark,
       json_extract(snapshot_json, '$.meta.tag') AS meta_tag,
       json_extract(snapshot_json, '$.meta.icon') AS meta_icon,
       json_extract(snapshot_json, '$.meta.isIconColor') AS meta_is_icon_color,
       json_extract(snapshot_json, '$.meta.iconFit') AS meta_icon_fit
     FROM recycle_bin ORDER BY sort_order ASC, deleted_at DESC LIMIT ?`,
  )
    .bind(MAX_RECYCLE_ENTRIES)
    .all<RecycleSummaryRow>();
  return rows.results.map(recycleSummaryFromRow);
}

function recycleSummaryFromRow(row: RecycleSummaryRow): RecycleBinRecord {
  const meta: Record<string, unknown> = {};
  if (row.meta_remark !== null) meta.remark = row.meta_remark;
  if (row.meta_tag !== null) meta.tag = parseSnapshotTag(row.meta_tag);
  if (row.meta_icon !== null) meta.icon = row.meta_icon;
  if (row.meta_is_icon_color !== null) meta.isIconColor = Boolean(row.meta_is_icon_color);
  if (row.meta_icon_fit !== null) meta.iconFit = row.meta_icon_fit;
  const snapshot: Record<string, unknown> = { meta };
  if (row.display_name !== null) snapshot.displayName = row.display_name;
  if (row.snapshot_name !== null) snapshot.name = row.snapshot_name;
  if (row.target !== null) snapshot.target = row.target;
  if (row.snapshot_resource_type !== null) snapshot.resourceType = row.snapshot_resource_type;
  if (row.snapshot_resource_id !== null) snapshot.resourceId = row.snapshot_resource_id;
  if (row.remark !== null) snapshot.remark = row.remark;
  if (row.tag !== null) snapshot.tag = parseSnapshotTag(row.tag);
  if (row.icon !== null) snapshot.icon = row.icon;
  if (row.is_icon_color !== null) snapshot.isIconColor = Boolean(row.is_icon_color);
  if (row.icon_fit !== null) snapshot.iconFit = row.icon_fit;
  return {
    id: row.id,
    resourceType: recycleResourceType(row.resource_type),
    resourceId: row.resource_id,
    snapshot,
    deletedAt: row.deleted_at,
  };
}

function parseSnapshotTag(value: string): unknown {
  // json_extract returns arrays/objects as JSON text, scalars as values.
  if (value.startsWith("[") || value.startsWith("{")) {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

function recycleResourceType(value: string): RecycleBinRecord["resourceType"] {
  return ["source", "collection", "template", "share", "file"].includes(value)
    ? (value as RecycleBinRecord["resourceType"])
    : "source";
}

/** Persists the archive page's drag order; unknown ids are ignored. */
export async function sortRecycleBin(env: SubStoreEnv, ids: string[]) {
  const uniqueIds = [...new Set(ids.filter(Boolean))];
  if (uniqueIds.length > 0) {
    await env.DB.batch(
      uniqueIds.map((id, index) =>
        env.DB.prepare("UPDATE recycle_bin SET sort_order = ? WHERE id = ?").bind(index, id),
      ),
    );
  }
  return listRecycleBin(env);
}

/**
 * Maps a recycle-bin row to the official archive page's entry shape
 * (ArchiveEntry in the frontend). The snapshot is reduced to display
 * fields only: subscription URLs/content and the share token hash never
 * leave through the archive list.
 */
export function recycleEntryToArchiveEntry(entry: RecycleBinRecord) {
  const snapshot = entry.snapshot || {};
  const meta =
    snapshot.meta && typeof snapshot.meta === "object" && !Array.isArray(snapshot.meta)
      ? (snapshot.meta as Record<string, unknown>)
      : {};
  // Sources/collections keep display fields in meta; files spread them at
  // the top level of their API snapshot.
  const display = entry.resourceType === "file" ? snapshot : meta;
  const base = {
    id: entry.id,
    archivedAt: entry.deletedAt,
    name: entry.resourceId,
    displayName:
      stringValue(snapshot.displayName) || stringValue(snapshot.name) || entry.resourceId,
    remark: stringValue(display.remark) || null,
    tag: tagList(display.tag),
    snapshot: {
      name: entry.resourceId,
      icon: stringValue(display.icon) || undefined,
      isIconColor: display.isIconColor !== false,
      iconFit: stringValue(display.iconFit) || undefined,
    },
  };
  switch (entry.resourceType) {
    case "collection":
      return { ...base, itemType: "col" as const };
    case "template":
      return {
        ...base,
        itemType: "template" as const,
        remark: stringValue(snapshot.target) || null,
      };
    case "file":
      return { ...base, itemType: "file" as const };
    case "share": {
      const shareType =
        snapshot.resourceType === "collection" ? ("col" as const) : ("sub" as const);
      const targetId = stringValue(snapshot.resourceId) || entry.resourceId;
      return {
        ...base,
        itemType: "share" as const,
        shareType,
        name: targetId,
        displayName: targetId,
        remark: null,
        tag: [] as string[],
        // ArchiveListItem resolves the share icon from snapshot.type/name.
        snapshot: { type: shareType, name: targetId },
      };
    }
    default:
      return { ...base, itemType: "sub" as const };
  }
}

function tagList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === "string")
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  return [];
}

export async function getRecycleBinEntry(env: SubStoreEnv, id: string) {
  const row = await env.DB.prepare(
    "SELECT id, resource_type, resource_id, snapshot_json, deleted_at FROM recycle_bin WHERE id = ?",
  )
    .bind(id)
    .first<RecycleRow>();
  return row ? recycleFromRow(row) : undefined;
}

export async function deleteRecycleBinEntry(env: SubStoreEnv, id: string) {
  await recycleBinDeleteStatement(env, id).run();
}

export function recycleBinDeleteStatement(env: SubStoreEnv, id: string) {
  return env.DB.prepare("DELETE FROM recycle_bin WHERE id = ?").bind(id);
}

function recycleFromRow(row: RecycleRow): RecycleBinRecord {
  const resourceType = ["source", "collection", "template", "share", "file"].includes(
    row.resource_type,
  )
    ? (row.resource_type as RecycleBinRecord["resourceType"])
    : "source";
  return {
    id: row.id,
    resourceType,
    resourceId: row.resource_id,
    snapshot: parseSnapshot(row.snapshot_json),
    deletedAt: row.deleted_at,
  };
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function hashShareToken(value: string) {
  return sha256Hex(value);
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseSnapshot(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : "";
}

function numberValue(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}
