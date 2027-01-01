import { env, exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { applyPendingMigrations } from "../src/lib/migrations";

const ADMIN_TOKEN = "test-admin-token";

describe("share custom token minimum and unique identity", () => {
  it("rejects new custom tokens shorter than 8 characters", async () => {
    await createSource("token-src");
    const short = await createShare("token-src", "short");
    expect(short.status).toBe(400);
    expect(JSON.stringify(await short.json())).toContain("at least 8");
    const ok = await createShare("token-src", "eight888");
    expect(ok.status).toBe(200);
  });

  it("unique index backstops duplicate identities but allows reuse across resources", async () => {
    await createSource("token-src-2");
    // Same token, different resource: a different share (official model).
    expect((await createShare("token-src-2", "eight888")).status).toBe(200);
    // Direct duplicate insert hits the unique index.
    const row = await env.DB.prepare(
      "SELECT token_hash FROM download_grants WHERE resource_id = 'token-src' AND token = 'eight888'",
    ).first<{ token_hash: string }>();
    await expect(
      env.DB.prepare(
        `INSERT INTO download_grants (id, token_hash, token, resource_type, resource_id, created_at, updated_at)
       VALUES ('dup-id', ?, 'eight888', 'source', 'token-src', 1, 1)`,
      )
        .bind(row!.token_hash)
        .run(),
    ).rejects.toThrow(/UNIQUE/i);
  });

  it("migration 0007 grandfathers short tokens and collapses duplicates", async () => {
    // Simulate a pre-0007 database: no index, a short-token share, and
    // an exact duplicate identity from the old race.
    await env.DB.prepare("DROP INDEX IF EXISTS idx_download_grants_identity_unique").run();
    await env.DB.prepare("DELETE FROM legacy_share_tokens").run();
    await env.DB.prepare(
      "DELETE FROM d1_migrations WHERE name = '0007_share_token_unique.sql'",
    ).run();
    const shortHash = await sha256Hex("abc");
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO download_grants (id, token_hash, token, resource_type, resource_id, created_at, updated_at)
         VALUES ('legacy-1', ?, 'abc', 'source', 'token-src', 10, 10)`,
      ).bind(shortHash),
      env.DB.prepare(
        `INSERT INTO download_grants (id, token_hash, token, resource_type, resource_id, created_at, updated_at)
         VALUES ('legacy-2', ?, 'abc', 'source', 'token-src', 20, 20)`,
      ).bind(shortHash),
    ]);

    await applyPendingMigrations(env.DB);

    // Earliest duplicate kept, link identity intact, index present.
    const kept = await env.DB.prepare(
      "SELECT id FROM download_grants WHERE resource_id = 'token-src' AND token = 'abc'",
    ).all<{ id: string }>();
    expect(kept.results.map((row) => row.id)).toEqual(["legacy-1"]);
    const index = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_download_grants_identity_unique'",
    ).first();
    expect(index).toBeTruthy();

    // The legacy short token still works and can be recreated on edit
    // (delete + create with the same token).
    const download = await workerExports.default.fetch(
      new Request("https://example.com/share/sub/token-src?token=abc&target=json"),
    );
    expect(download.status).toBe(200);
    const deleted = await workerRequest("/api/token/abc?type=sub&name=token-src", {
      method: "DELETE",
    });
    expect(deleted.status).toBe(200);
    const recreated = await createShare("token-src", "abc");
    expect(recreated.status).toBe(200);
    // But a different short token is still refused.
    expect((await createShare("token-src", "xyz")).status).toBe(400);
  });
});

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function createSource(id: string) {
  const response = await workerRequest(
    "/api/sources",
    jsonInit({
      id,
      name: id,
      type: "local",
      content: "trojan://password@example.com:443#Token%20Node",
    }),
  );
  expect(response.status).toBe(200);
}

function createShare(name: string, token: string) {
  return workerRequest(
    "/api/token",
    jsonInit({
      payload: { type: "sub", name, token },
      options: { mode: "duration", expiresUnit: "lifetime" },
    }),
  );
}

function jsonInit(body: Record<string, unknown>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function workerRequest(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
  );
}
