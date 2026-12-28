import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { applyPendingMigrations, MIGRATIONS } from "../src/lib/migrations";

const EXPECTED_TABLES = [
  "app_settings",
  "collections",
  "d1_migrations",
  "download_grants",
  "files",
  "recycle_bin",
  "sources",
  "templates",
];

async function dropAllTables(): Promise<void> {
  // Explicit list: enumerating sqlite_master also returns D1-internal
  // tables that cannot be dropped (SQLITE_AUTH).
  for (const table of [...EXPECTED_TABLES, "recycle_bin_new", "download_grants_new"]) {
    await env.DB.prepare(`DROP TABLE IF EXISTS "${table}"`).run();
  }
}

async function tableNames(): Promise<string[]> {
  const rows = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
  ).all<{ name: string }>();
  return rows.results.map((row) => row.name);
}

async function columnNames(table: string): Promise<string[]> {
  const rows = await env.DB.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  return rows.results.map((row) => row.name);
}

async function migrationRows(): Promise<{ name: string; applied_at: string | null }[]> {
  const rows = await env.DB.prepare(
    "SELECT name, applied_at FROM d1_migrations ORDER BY name",
  ).all<{ name: string; applied_at: string | null }>();
  return rows.results;
}

describe("D1 auto-migration", () => {
  it("embedded list mirrors the SQL migration files", () => {
    expect(MIGRATIONS.map((migration) => migration.name)).toEqual(
      env.TEST_MIGRATIONS.map((migration) => migration.name),
    );
  });

  it("bootstraps a fresh empty D1 fully", async () => {
    await dropAllTables();
    await applyPendingMigrations(env.DB);

    expect(await tableNames()).toEqual(expect.arrayContaining(EXPECTED_TABLES));
    expect(await columnNames("recycle_bin")).toContain("sort_order");
    expect(await columnNames("download_grants")).toEqual(
      expect.arrayContaining(["token", "display_name", "count_limit", "sort_order"]),
    );
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM collections WHERE id = 'daily'")
      .first("count")).toBe(1);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM templates").first("count")).toBe(0);

    const rows = await migrationRows();
    expect(rows.map((row) => row.name)).toEqual([...MIGRATIONS.map((migration) => migration.name)].sort());
    expect(rows.every((row) => row.applied_at)).toBe(true);
  });

  it("is a no-op on an up-to-date database", async () => {
    await env.DB.prepare(
      `INSERT INTO sources (id, name, type, url, content, enabled, filters_json, meta_json, created_at, updated_at)
       VALUES ('keep-me', 'Keep', 'local', '', 'node', 1, '[]', '{}', 1, 1)`,
    ).run();
    const before = await migrationRows();

    await applyPendingMigrations(env.DB);
    await applyPendingMigrations(env.DB);

    expect(await migrationRows()).toEqual(before);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM sources WHERE id = 'keep-me'")
      .first("count")).toBe(1);
  });

  it("records legacy schema without re-running rebuilds when rows are missing", async () => {
    // Data that a 0004/0006 rebuild re-run would destroy or reset.
    await env.DB.prepare(
      `INSERT INTO download_grants (id, token_hash, token, resource_type, resource_id, created_at, updated_at)
       VALUES ('grant-1', 'hash-1', 'plain-token', 'file', 'file-1', 1, 1)`,
    ).run();
    await env.DB.prepare(
      `INSERT INTO recycle_bin (id, resource_type, resource_id, snapshot_json, deleted_at, sort_order)
       VALUES ('bin-1', 'file', 'file-1', '{}', 1, 5)`,
    ).run();
    await env.DB.prepare(
      "INSERT INTO files (id, created_at, updated_at) VALUES ('file-1', 1, 1)",
    ).run();
    await env.DB.prepare("DELETE FROM d1_migrations").run();

    await applyPendingMigrations(env.DB);

    expect(await env.DB.prepare("SELECT token FROM download_grants WHERE id = 'grant-1'")
      .first("token")).toBe("plain-token");
    expect(await env.DB.prepare("SELECT sort_order FROM recycle_bin WHERE id = 'bin-1'")
      .first("sort_order")).toBe(5);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM files WHERE id = 'file-1'")
      .first("count")).toBe(1);
    const rows = await migrationRows();
    expect(rows).toHaveLength(MIGRATIONS.length);
    expect(rows.every((row) => row.applied_at)).toBe(true);
  });

  it("recovers from a partially applied 0004 (files missing, leftover rebuild table)", async () => {
    await env.DB.prepare("DROP TABLE files").run();
    await env.DB.prepare("CREATE TABLE recycle_bin_new (id TEXT PRIMARY KEY)").run();
    await env.DB.prepare("DELETE FROM d1_migrations WHERE name = '0004_files.sql'").run();

    await applyPendingMigrations(env.DB);

    expect(await tableNames()).toContain("files");
    expect(await tableNames()).not.toContain("recycle_bin_new");
    // Recycle entry and its manual order survive the rebuild.
    expect(await env.DB.prepare("SELECT sort_order FROM recycle_bin WHERE id = 'bin-1'")
      .first("sort_order")).toBe(5);
    expect((await migrationRows()).map((row) => row.name)).toContain("0004_files.sql");
  });

  it("concurrent passes apply each migration exactly once", async () => {
    await dropAllTables();

    await Promise.all([
      applyPendingMigrations(env.DB),
      applyPendingMigrations(env.DB),
      applyPendingMigrations(env.DB),
    ]);

    expect(await tableNames()).toEqual(expect.arrayContaining(EXPECTED_TABLES));
    const rows = await migrationRows();
    expect(rows).toHaveLength(MIGRATIONS.length);
    expect(rows.every((row) => row.applied_at)).toBe(true);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM collections WHERE id = 'daily'")
      .first("count")).toBe(1);
  });
});
