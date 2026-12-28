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
 * - A migration with a completed d1_migrations row is never re-run
 *   (table-rebuild migrations 0004/0006 included).
 * - A migration whose schema signature is already present but whose row
 *   is missing (applied manually, or the row was lost) is only recorded,
 *   never re-run, so existing data is untouched.
 * - Applying is claimed with an atomic INSERT ... WHERE NOT EXISTS
 *   pending row (applied_at = ''), so concurrent isolates cannot apply
 *   the same migration twice; losers poll for completion. A pending row
 *   left behind by a crashed isolate is taken over after a timeout.
 * - Rebuild statements copy the intersection of old/new columns, so a
 *   partially applied legacy database keeps newer columns (e.g.
 *   recycle_bin.sort_order, download_grants.token) instead of losing them.
 *
 * Adding a migration: add the SQL file under cloudflare/migrations/ AND
 * an entry below with a schema signature that is true exactly when the
 * migration's effect is present.
 */

type SchemaSnapshot = {
  /** table name -> CREATE TABLE sql */
  tables: Map<string, string>;
  /** table name -> column names */
  columns: Map<string, Set<string>>;
  /** index names present in sqlite_master */
  indexes: Set<string>;
  builtinTemplateCount: number;
};

type Migration = {
  name: string;
  /** True when this migration's effect is already present in the schema. */
  applied: (schema: SchemaSnapshot) => boolean;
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

const RECYCLE_BIN_COLUMNS = [
  "id",
  "resource_type",
  "resource_id",
  "snapshot_json",
  "deleted_at",
  "sort_order",
];

const DOWNLOAD_GRANT_COLUMNS = [
  "id",
  "token_hash",
  "token",
  "resource_type",
  "resource_id",
  "target",
  "expires_at",
  "enabled",
  "display_name",
  "remark",
  "tag_json",
  "icon",
  "is_icon_color",
  "icon_fit",
  "age_public_key",
  "mode",
  "expires_in",
  "expires_value",
  "expires_unit",
  "count_limit",
  "used_count",
  "sort_order",
  "created_at",
  "updated_at",
];

function hasTables(schema: SchemaSnapshot, ...names: string[]): boolean {
  return names.every((name) => schema.tables.has(name));
}

function hasColumns(schema: SchemaSnapshot, table: string, ...columns: string[]): boolean {
  const existing = schema.columns.get(table);
  return existing !== undefined && columns.every((column) => existing.has(column));
}

/** Columns of `table` that also exist in the replacement table definition. */
function copyableColumns(
  schema: SchemaSnapshot,
  table: string,
  replacementColumns: string[],
): string[] {
  const existing = schema.columns.get(table) ?? new Set<string>();
  return replacementColumns.filter((column) => existing.has(column));
}

export const MIGRATIONS: Migration[] = [
  {
    name: "0001_initial.sql",
    applied: (schema) => hasTables(schema, "sources", "collections", "templates", "app_settings"),
    statements: () => [
      `CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'remote',
        url TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        filters_json TEXT NOT NULL DEFAULT '[]',
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        source_ids_json TEXT NOT NULL DEFAULT '[]',
        filters_json TEXT NOT NULL DEFAULT '[]',
        template_id TEXT NOT NULL DEFAULT 'mihomo-basic',
        ignore_failed INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        meta_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS templates (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        target TEXT NOT NULL DEFAULT 'mihomo',
        config_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS app_settings (
        id TEXT PRIMARY KEY,
        value_json TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL
      )`,
      DAILY_COLLECTION_INSERT,
    ],
  },
  {
    name: "0002_runtime_schema_cleanup.sql",
    // Effect: app_settings exists and built-in templates are code-owned
    // (no copies in D1). On a fresh database 0001 already leaves templates
    // empty, so this is recorded without re-running; a legacy database
    // still holding built-in copies fails the signature and gets cleaned.
    applied: (schema) =>
      hasTables(schema, "app_settings", "templates") && schema.builtinTemplateCount === 0,
    statements: () => [
      `CREATE TABLE IF NOT EXISTS app_settings (
        id TEXT PRIMARY KEY,
        value_json TEXT NOT NULL DEFAULT '{}',
        updated_at INTEGER NOT NULL
      )`,
      DAILY_COLLECTION_INSERT,
      `DELETE FROM templates WHERE id IN (${BUILTIN_TEMPLATE_IDS.map((id) => `'${id}'`).join(", ")})`,
    ],
  },
  {
    name: "0003_compatibility_resources.sql",
    applied: (schema) => hasTables(schema, "download_grants", "recycle_bin"),
    statements: () => [
      `CREATE TABLE IF NOT EXISTS download_grants (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        resource_type TEXT NOT NULL CHECK (resource_type IN ('source', 'collection')),
        resource_id TEXT NOT NULL,
        target TEXT NOT NULL DEFAULT '',
        expires_at INTEGER,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_download_grants_token_hash ON download_grants(token_hash)",
      "CREATE INDEX IF NOT EXISTS idx_download_grants_resource ON download_grants(resource_type, resource_id)",
      `CREATE TABLE IF NOT EXISTS recycle_bin (
        id TEXT PRIMARY KEY,
        resource_type TEXT NOT NULL CHECK (resource_type IN ('source', 'collection', 'template', 'share')),
        resource_id TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        deleted_at INTEGER NOT NULL
      )`,
      "CREATE INDEX IF NOT EXISTS idx_recycle_bin_deleted_at ON recycle_bin(deleted_at DESC)",
    ],
  },
  {
    name: "0004_files.sql",
    applied: (schema) =>
      hasTables(schema, "files", "recycle_bin")
      && (schema.tables.get("recycle_bin") ?? "").includes("'file'"),
    statements: (schema) => {
      // If 0005 already ran, keep sort_order through the rebuild.
      const keepSortOrder = hasColumns(schema, "recycle_bin", "sort_order");
      const columns = copyableColumns(schema, "recycle_bin", RECYCLE_BIN_COLUMNS);
      return [
        `CREATE TABLE IF NOT EXISTS files (
          id TEXT PRIMARY KEY,
          display_name TEXT NOT NULL DEFAULT '',
          type TEXT NOT NULL DEFAULT 'file',
          source TEXT NOT NULL DEFAULT 'local',
          source_type TEXT NOT NULL DEFAULT '',
          source_name TEXT NOT NULL DEFAULT '',
          mode TEXT NOT NULL DEFAULT 'config',
          url TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL DEFAULT '',
          process_json TEXT NOT NULL DEFAULT '[]',
          meta_json TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
        // Widen recycle_bin.resource_type to include 'file' (SQLite cannot
        // alter a CHECK in place). Drop any leftover from a partial apply.
        "DROP TABLE IF EXISTS recycle_bin_new",
        `CREATE TABLE recycle_bin_new (
          id TEXT PRIMARY KEY,
          resource_type TEXT NOT NULL CHECK (resource_type IN ('source', 'collection', 'template', 'share', 'file')),
          resource_id TEXT NOT NULL,
          snapshot_json TEXT NOT NULL,
          deleted_at INTEGER NOT NULL${keepSortOrder ? ",\n          sort_order INTEGER NOT NULL DEFAULT 0" : ""}
        )`,
        `INSERT OR IGNORE INTO recycle_bin_new (${columns.join(", ")})
         SELECT ${columns.join(", ")} FROM recycle_bin`,
        "DROP TABLE recycle_bin",
        "ALTER TABLE recycle_bin_new RENAME TO recycle_bin",
        "CREATE INDEX IF NOT EXISTS idx_recycle_bin_deleted_at ON recycle_bin(deleted_at DESC)",
      ];
    },
  },
  {
    name: "0005_archive_sort.sql",
    applied: (schema) => hasColumns(schema, "recycle_bin", "sort_order"),
    statements: () => [
      "ALTER TABLE recycle_bin ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0",
    ],
  },
  {
    name: "0006_shares.sql",
    applied: (schema) =>
      hasColumns(schema, "download_grants", ...DOWNLOAD_GRANT_COLUMNS)
      && (schema.tables.get("download_grants") ?? "").includes("'file'"),
    statements: (schema) => {
      const columns = copyableColumns(schema, "download_grants", DOWNLOAD_GRANT_COLUMNS);
      return [
        "DROP TABLE IF EXISTS download_grants_new",
        `CREATE TABLE download_grants_new (
          id TEXT PRIMARY KEY,
          token_hash TEXT NOT NULL,
          token TEXT,
          resource_type TEXT NOT NULL CHECK (resource_type IN ('source', 'collection', 'file')),
          resource_id TEXT NOT NULL,
          target TEXT NOT NULL DEFAULT '',
          expires_at INTEGER,
          enabled INTEGER NOT NULL DEFAULT 1,
          display_name TEXT NOT NULL DEFAULT '',
          remark TEXT NOT NULL DEFAULT '',
          tag_json TEXT NOT NULL DEFAULT '[]',
          icon TEXT NOT NULL DEFAULT '',
          is_icon_color INTEGER,
          icon_fit TEXT NOT NULL DEFAULT '',
          age_public_key TEXT NOT NULL DEFAULT '',
          mode TEXT NOT NULL DEFAULT '',
          expires_in TEXT NOT NULL DEFAULT '',
          expires_value TEXT NOT NULL DEFAULT '',
          expires_unit TEXT NOT NULL DEFAULT '',
          count_limit INTEGER,
          used_count INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
        `INSERT INTO download_grants_new (${columns.join(", ")})
         SELECT ${columns.join(", ")} FROM download_grants`,
        "DROP TABLE download_grants",
        "ALTER TABLE download_grants_new RENAME TO download_grants",
        "CREATE INDEX IF NOT EXISTS idx_download_grants_token_hash ON download_grants(token_hash)",
        "CREATE INDEX IF NOT EXISTS idx_download_grants_resource ON download_grants(resource_type, resource_id)",
      ];
    },
  },
  {
    name: "0007_share_token_unique.sql",
    applied: (schema) =>
      schema.indexes.has("idx_download_grants_identity_unique")
      && schema.tables.has("legacy_share_tokens"),
    statements: () => [
      `CREATE TABLE IF NOT EXISTS legacy_share_tokens (
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        PRIMARY KEY (resource_type, resource_id, token_hash)
      )`,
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
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_download_grants_identity_unique ON download_grants(resource_type, resource_id, token_hash)",
    ],
  },
];

const PENDING_POLL_INTERVAL_MS = 100;
const PENDING_TIMEOUT_MS = 5000;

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
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS d1_migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT,
        applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
      )`,
    )
    .run();

  const recorded = await recordedMigrations(db);
  if (MIGRATIONS.every((migration) => recorded.get(migration.name) === "applied")) return;

  for (const migration of MIGRATIONS) {
    await processMigration(db, migration);
  }
}

type RecordState = "applied" | "pending";

async function recordedMigrations(db: D1Database): Promise<Map<string, RecordState>> {
  const rows = await db
    .prepare("SELECT name, applied_at FROM d1_migrations")
    .all<{ name: string; applied_at: string | null }>();
  const recorded = new Map<string, RecordState>();
  for (const row of rows.results) {
    const state: RecordState = row.applied_at ? "applied" : "pending";
    // A completed row wins over a stray pending duplicate.
    if (recorded.get(row.name) !== "applied") recorded.set(row.name, state);
  }
  return recorded;
}

async function recordState(db: D1Database, name: string): Promise<RecordState | undefined> {
  return (await recordedMigrations(db)).get(name);
}

async function processMigration(db: D1Database, migration: Migration): Promise<void> {
  for (;;) {
    const state = await recordState(db, migration.name);
    if (state === "applied") return;

    if (state === "pending") {
      if (await waitForCompletion(db, migration.name)) return;
      // Still pending after the timeout: the claiming isolate crashed, or
      // the schema was applied without completing the row. Either way the
      // signature decides; clear the stale claim and fall through.
      if (migration.applied(await snapshotSchema(db))) {
        await markApplied(db, migration.name);
        return;
      }
      await db
        .prepare(
          "DELETE FROM d1_migrations WHERE name = ? AND (applied_at = '' OR applied_at IS NULL)",
        )
        .bind(migration.name)
        .run();
      continue;
    }

    const schema = await snapshotSchema(db);
    if (migration.applied(schema)) {
      // Already in effect (manual apply / lost row): record, never re-run.
      await db
        .prepare(
          `INSERT INTO d1_migrations (name)
           SELECT ? WHERE NOT EXISTS (SELECT 1 FROM d1_migrations WHERE name = ?)`,
        )
        .bind(migration.name, migration.name)
        .run();
      continue;
    }

    const claim = await db
      .prepare(
        `INSERT INTO d1_migrations (name, applied_at)
         SELECT ?, '' WHERE NOT EXISTS (SELECT 1 FROM d1_migrations WHERE name = ?)`,
      )
      .bind(migration.name, migration.name)
      .run();
    if (!claim.meta.changes) continue; // Another isolate claimed it; poll above.

    try {
      // Re-check after claiming: the schema may have been applied manually
      // between the snapshot and the claim.
      const fresh = await snapshotSchema(db);
      if (!migration.applied(fresh)) {
        await db.batch(migration.statements(fresh).map((sql) => db.prepare(sql)));
      }
    } catch (error) {
      await db
        .prepare(
          "DELETE FROM d1_migrations WHERE name = ? AND (applied_at = '' OR applied_at IS NULL)",
        )
        .bind(migration.name)
        .run()
        .catch(() => undefined);
      throw error;
    }
    await markApplied(db, migration.name);
    return;
  }
}

async function waitForCompletion(db: D1Database, name: string): Promise<boolean> {
  const deadline = Date.now() + PENDING_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, PENDING_POLL_INTERVAL_MS));
    const state = await recordState(db, name);
    if (state === "applied") return true;
    if (state === undefined) return false;
  }
  return false;
}

async function markApplied(db: D1Database, name: string): Promise<void> {
  await db
    .prepare(
      `UPDATE d1_migrations SET applied_at = CURRENT_TIMESTAMP
       WHERE name = ? AND (applied_at = '' OR applied_at IS NULL)`,
    )
    .bind(name)
    .run();
}

const SNAPSHOT_TABLES = [
  "sources",
  "collections",
  "templates",
  "app_settings",
  "download_grants",
  "recycle_bin",
  "files",
];

async function snapshotSchema(db: D1Database): Promise<SchemaSnapshot> {
  const tableRows = await db
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'")
    .all<{ name: string; sql: string | null }>();
  const tables = new Map(tableRows.results.map((row) => [row.name, row.sql ?? ""]));
  const indexRows = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
    .all<{ name: string }>();
  const indexes = new Set(indexRows.results.map((row) => row.name));

  const columns = new Map<string, Set<string>>();
  for (const table of SNAPSHOT_TABLES) {
    if (!tables.has(table)) continue;
    const rows = await db
      .prepare(`PRAGMA table_info(${table})`)
      .all<{ name: string }>();
    columns.set(table, new Set(rows.results.map((row) => row.name)));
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
