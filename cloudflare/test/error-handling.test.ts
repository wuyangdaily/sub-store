import { env, exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ADMIN_TOKEN = "test-admin-token";

describe("unified error handling", () => {
  it("rejects malformed JSON consistently instead of treating it as empty input", async () => {
    const malformed: Array<[string, string]> = [
      ["PATCH", "/api/settings"],
      ["POST", "/api/sources"],
      ["PUT", "/api/sources"],
      ["POST", "/api/storage"],
      ["POST", "/api/preview/source"],
      ["POST", "/api/token"],
      ["POST", "/api/sort/sources"],
    ];
    for (const [method, path] of malformed) {
      const response = await workerRequest(path, {
        method,
        headers: { "content-type": "application/json" },
        body: "{not json",
      });
      expect(response.status, `${method} ${path}`).toBe(400);
      expect(await response.text(), `${method} ${path}`).toContain("Request body must be valid JSON");
    }

    const nonObject = await workerRequest("/api/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: "[]",
    });
    expect(nonObject.status).toBe(400);
    expect(await nonObject.text()).toContain("Request body must be a JSON object");

    const nonArray = await workerRequest("/api/sort/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(nonArray.status).toBe(400);
    expect(await nonArray.text()).toContain("Request body must be a JSON array");

    // An empty body still reads as {} for optional-input endpoints.
    const empty = await workerRequest("/api/utils/age/key-pair", { method: "POST" });
    expect(empty.status).toBe(200);
  });

  it("asserts D1 size for settings and whole rows, not just single columns", async () => {
    const settings = await workerRequest("/api/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ oversized: "x".repeat(1_950_001) }),
    });
    expect(settings.status).toBe(413);
    expect(await settings.text()).toContain("Settings exceeds");

    // Each column is under the per-column cap; together they exceed the row cap.
    const source = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "oversized-row",
        name: "oversized-row",
        type: "local",
        content: "x".repeat(1_000_000),
        meta: { remark: "y".repeat(1_000_000) },
      }),
    });
    expect(source.status).toBe(413);
    expect(await source.text()).toContain("row storage limit");
  });

  it("refuses to archive a source whose snapshot exceeds the D1 row limit", async () => {
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO sources (id, name, type, url, content, enabled, filters_json, meta_json, created_at, updated_at)
       VALUES (?, ?, 'local', '', ?, 1, '[]', '{}', ?, ?)`,
    ).bind("large-archive", "large-archive", "x".repeat(1_960_000), now, now).run();

    const deleted = await workerRequest("/api/sources/large-archive", { method: "DELETE" });
    expect(deleted.status).toBe(413);
    expect(await deleted.text()).toContain("Archive snapshot exceeds");

    // Nothing was deleted or archived.
    const stillThere = await workerRequest("/api/sources/large-archive");
    expect(stillThere.status).toBe(200);
    await env.DB.prepare("DELETE FROM sources WHERE id = ?").bind("large-archive").run();
  });
});

async function workerRequest(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(new Request(`https://example.com${path}`, { ...init, headers }));
}
