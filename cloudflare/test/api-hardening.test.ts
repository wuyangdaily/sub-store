import { env, exports as workerExports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

const ADMIN_TOKEN = "test-admin-token";
const DOWNLOAD_TOKEN = "test-download-token";

// Item 28 backend hardening: /api/file CORS, API GET ETag/304, admin
// audit log, list count caps, legacy short-token record cleanup.

afterEach(() => vi.restoreAllMocks());

describe("/api/file CORS tightening", () => {
  it("file downloads get no CORS grant; admin file calls keep it", async () => {
    expect(
      (
        await workerRequest(
          "/api/files",
          jsonInit({
            name: "cors-file",
            displayName: "CORS File",
            type: "file",
            source: "local",
            content: "cors-body",
          }),
        )
      ).status,
    ).toBe(200);

    const download = await workerRequest(
      `/api/file/cors-file?token=${DOWNLOAD_TOKEN}`,
      { headers: { Origin: "https://evil.example.com" } },
      false,
    );
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("cors-body");
    expect(download.headers.get("access-control-allow-origin")).toBeNull();

    // A cross-origin GET preflight is not granted either.
    const preflight = await workerRequest(
      "/api/file/cors-file",
      {
        method: "OPTIONS",
        headers: {
          Origin: "https://evil.example.com",
          "Access-Control-Request-Method": "GET",
        },
      },
      false,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();

    // Admin management on the same path (cross-origin frontend) and the
    // rest of the admin API keep the wildcard.
    const patchPreflight = await workerRequest(
      "/api/file/cors-file",
      {
        method: "OPTIONS",
        headers: {
          Origin: "https://other.example.com",
          "Access-Control-Request-Method": "PATCH",
          "Access-Control-Request-Headers": "authorization",
        },
      },
      false,
    );
    expect(patchPreflight.headers.get("access-control-allow-origin")).toBe("*");
    const admin = await workerRequest("/api/files", {
      headers: { Origin: "https://other.example.com" },
    });
    expect(admin.headers.get("access-control-allow-origin")).toBe("*");
  });
});

describe("API GET ETag/304", () => {
  it("revalidates safe admin JSON GETs and changes after a mutation", async () => {
    await createSource("etag-api-src");
    const first = await workerRequest("/api/sources");
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(first.headers.get("cache-control")).toBe("no-store");
    await first.text();

    const revalidated = await workerRequest("/api/sources", {
      headers: { "if-none-match": etag! },
    });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("etag")).toBe(etag);
    expect(await revalidated.text()).toBe("");

    const stale = await workerRequest("/api/sources", {
      headers: {
        "if-none-match": '"0000000000000000000000000000000000000000000000000000000000000000"',
      },
    });
    expect(stale.status).toBe(200);
    await stale.text();

    await createSource("etag-api-src-2");
    const changed = await workerRequest("/api/sources", {
      headers: { "if-none-match": etag! },
    });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
    await changed.text();
  });

  it("does not ETag credential-bearing or unauthenticated responses", async () => {
    const storage = await workerRequest("/api/storage");
    expect(storage.status).toBe(200);
    expect(storage.headers.get("etag")).toBeNull();
    await storage.text();

    const link = await workerRequest("/api/link/source/etag-api-src");
    expect(link.status).toBe(200);
    expect(link.headers.get("etag")).toBeNull();
    await link.text();

    const unauthorized = await workerRequest("/api/sources", {}, false);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("etag")).toBeNull();
  });
});

describe("admin audit log", () => {
  it("logs mutations and rejected attempts without secret values", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const created = await workerRequest(
      "/api/sources",
      jsonInit({
        id: "audit-src",
        name: "Audit",
        type: "local",
        content: "trojan://audit-secret-password@example.com:443#Audit",
      }),
    );
    expect(created.status).toBe(200);
    await workerRequest("/api/sources"); // plain read: not audited
    await workerRequest("/api/sources", {}, false); // rejected: audited
    await workerRequest("/api/storage"); // sensitive export: audited

    const lines = info.mock.calls.map((call) => String(call[0]));
    const audits = lines
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter((entry) => entry?.scope === "admin-audit");
    expect(audits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "POST", route: "/api/sources", status: 200 }),
        expect.objectContaining({ method: "GET", route: "/api/sources", status: 401 }),
        expect.objectContaining({ method: "GET", route: "/api/storage", status: 200 }),
      ]),
    );
    expect(
      audits.some(
        (entry) => entry.method === "GET" && entry.route === "/api/sources" && entry.status === 200,
      ),
    ).toBe(false);
    const joined = lines.join("\n");
    expect(joined).not.toContain("audit-secret-password");
    expect(joined).not.toContain(ADMIN_TOKEN);
    expect(joined).not.toContain(DOWNLOAD_TOKEN);
  });
});

describe("list count caps", () => {
  it("caps the sources list at 1000 and reports truncation", async () => {
    const statements = [];
    for (let index = 0; index < 1005; index += 1) {
      statements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO sources (id, name, type, url, content, enabled, filters_json, meta_json, created_at, updated_at)
         VALUES (?, ?, 'local', '', '', 1, '[]', '{}', ?, ?)`,
        ).bind(`cap-src-${index}`, `cap-src-${index}`, 1_000_000 + index, 1_000_000 + index),
      );
    }
    // D1 batch is fine with this size in the test pool; chunk anyway.
    for (let offset = 0; offset < statements.length; offset += 200) {
      await env.DB.batch(statements.slice(offset, offset + 200));
    }
    try {
      const res = await workerRequest("/api/sources");
      expect(res.status).toBe(200);
      expect(res.headers.get("x-sub-store-list-truncated")).toBe("true");
      const body = (await res.json()) as { data: unknown[] };
      expect(body.data).toHaveLength(1000);
    } finally {
      await env.DB.prepare("DELETE FROM sources WHERE id LIKE 'cap-src-%'").run();
    }
    const after = await workerRequest("/api/sources");
    expect(after.headers.get("x-sub-store-list-truncated")).toBeNull();
    await after.text();
  });
});

describe("legacy short-token record cleanup", () => {
  it("explicit permanent share delete drops the grandfather record; edit keeps it", async () => {
    await createSource("legacy-clean-src");
    await seedLegacyToken("source", "legacy-clean-src", "abc");
    expect((await createShare("legacy-clean-src", "abc")).status).toBe(200);

    // Editor delete+create (no mode) keeps the record.
    expect(
      (
        await workerRequest("/api/token/abc?type=sub&name=legacy-clean-src", {
          method: "DELETE",
        })
      ).status,
    ).toBe(200);
    expect((await createShare("legacy-clean-src", "abc")).status).toBe(200);

    // Explicit permanent delete cleans it: the weak token is gone for good.
    expect(
      (
        await workerRequest("/api/token/abc?type=sub&name=legacy-clean-src&mode=permanent", {
          method: "DELETE",
        })
      ).status,
    ).toBe(200);
    expect(await legacyTokenCount("legacy-clean-src")).toBe(0);
    expect((await createShare("legacy-clean-src", "abc")).status).toBe(400);
  });

  it("replacing a legacy share with a long token prunes the record", async () => {
    await createSource("legacy-replace-src");
    await seedLegacyToken("source", "legacy-replace-src", "abc");
    expect((await createShare("legacy-replace-src", "abc")).status).toBe(200);
    expect(
      (
        await workerRequest("/api/token/abc?type=sub&name=legacy-replace-src", {
          method: "DELETE",
        })
      ).status,
    ).toBe(200);
    expect((await createShare("legacy-replace-src", "a-long-enough-token")).status).toBe(200);
    expect(await legacyTokenCount("legacy-replace-src")).toBe(0);
    expect((await createShare("legacy-replace-src", "abc")).status).toBe(400);
  });

  it("permanent resource delete cleans records; archive keeps them until discarded", async () => {
    await createSource("legacy-perm-src");
    await seedLegacyToken("source", "legacy-perm-src", "abc");
    expect(
      (
        await workerRequest("/api/sources/legacy-perm-src?mode=permanent", {
          method: "DELETE",
        })
      ).status,
    ).toBe(200);
    expect(await legacyTokenCount("legacy-perm-src")).toBe(0);
    await createSource("legacy-perm-src");
    expect((await createShare("legacy-perm-src", "abc")).status).toBe(400);

    await createSource("legacy-arch-src");
    await seedLegacyToken("source", "legacy-arch-src", "abc");
    expect(
      (
        await workerRequest("/api/sources/legacy-arch-src?mode=archive", {
          method: "DELETE",
        })
      ).status,
    ).toBe(200);
    expect(await legacyTokenCount("legacy-arch-src")).toBe(1);
    const archives = await workerRequest("/api/archives");
    const entries = ((await archives.json()) as { data: Array<{ id: string; name: string }> }).data;
    const entry = entries.find((item) => item.name === "legacy-arch-src");
    expect(entry).toBeTruthy();
    expect((await workerRequest(`/api/archives/${entry!.id}`, { method: "DELETE" })).status).toBe(
      200,
    );
    expect(await legacyTokenCount("legacy-arch-src")).toBe(0);
  });
});

async function seedLegacyToken(resourceType: string, resourceId: string, token: string) {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO legacy_share_tokens (resource_type, resource_id, token_hash) VALUES (?, ?, ?)",
  )
    .bind(resourceType, resourceId, await sha256Hex(token))
    .run();
}

async function legacyTokenCount(resourceId: string) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM legacy_share_tokens WHERE resource_id = ?",
  )
    .bind(resourceId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}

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
      content: "trojan://password@example.com:443#Node",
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

async function workerRequest(path: string, init: RequestInit = {}, admin = true) {
  const headers = new Headers(init.headers);
  if (admin) headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
  );
}
