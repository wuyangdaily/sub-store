import { env, exports as workerExports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { mainTokenWarnings, outwardFailed, redactErrorText, redactPath } from "../src/lib/http";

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
      expect(await response.text(), `${method} ${path}`).toContain(
        "Request body must be valid JSON",
      );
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
    )
      .bind("large-archive", "large-archive", "x".repeat(1_960_000), now, now)
      .run();

    const deleted = await workerRequest("/api/sources/large-archive", { method: "DELETE" });
    expect(deleted.status).toBe(413);
    expect(await deleted.text()).toContain("Archive snapshot exceeds");

    // Nothing was deleted or archived.
    const stillThere = await workerRequest("/api/sources/large-archive");
    expect(stillThere.status).toBe(200);
    await env.DB.prepare("DELETE FROM sources WHERE id = ?").bind("large-archive").run();
  });
});

describe("unknown API/download paths", () => {
  it("returns JSON 404 instead of the SPA shell", async () => {
    const cases: Array<[string, RequestInit]> = [
      ["/api/does-not-exist", {}],
      ["/api/does-not-exist", { method: "POST" }],
      ["/api", {}],
      ["/download/does-not-exist", {}],
      ["/download/source", {}],
      ["/download/source/name/mihomo/token/extra", {}],
      ["/share/does-not-exist", {}],
    ];
    for (const [path, init] of cases) {
      const response = await workerRequest(path, init);
      expect(response.status, path).toBe(404);
      expect(response.headers.get("content-type"), path).toContain("application/json");
      const body = (await response.json()) as { status: string; error: { code: number } };
      expect(body.status, path).toBe("failed");
      expect(body.error.code, path).toBe(404);
    }
    // Unauthenticated unknown API paths still get the JSON 401, not HTML.
    const unauthenticated = await workerExports.default.fetch(
      new Request("https://example.com/api/does-not-exist"),
    );
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("content-type")).toContain("application/json");
  });

  it("preserves download-host isolation for unknown paths", async () => {
    const apiOnDownloadHost = await workerExports.default.fetch(
      new Request("https://downloads.example.com/api/env", {
        headers: { authorization: `Bearer ${ADMIN_TOKEN}` },
      }),
    );
    expect(apiOnDownloadHost.status).toBe(404);
    expect(await apiOnDownloadHost.text()).not.toContain("Sub-Store");

    const unknownDownload = await workerExports.default.fetch(
      new Request("https://downloads.example.com/download/does-not-exist"),
    );
    expect(unknownDownload.status).toBe(404);
    expect(unknownDownload.headers.get("content-type")).toContain("application/json");

    const rootOnDownloadHost = await workerExports.default.fetch(
      new Request("https://downloads.example.com/some-frontend-route"),
    );
    expect(rootOnDownloadHost.status).toBe(404);
  });
});

describe("main token strength warnings", () => {
  const strongA = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8";
  const strongB = "f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1";

  it("accepts two distinct strong tokens silently", () => {
    expect(
      mainTokenWarnings({
        ADMIN_TOKEN: strongA,
        DOWNLOAD_TOKEN: strongB,
      }),
    ).toEqual([]);
  });

  it("warns on weak, repeated, common and missing tokens without echoing values", () => {
    const warnings = mainTokenWarnings({
      ADMIN_TOKEN: "short-secret",
      DOWNLOAD_TOKEN: undefined,
    });
    expect(warnings.map((warning) => warning.code)).toEqual([
      "ADMIN_TOKEN_weak",
      "DOWNLOAD_TOKEN_missing",
    ]);
    expect(JSON.stringify(warnings)).not.toContain("short-secret");

    expect(
      mainTokenWarnings({
        ADMIN_TOKEN: "a".repeat(64),
        DOWNLOAD_TOKEN: "password",
      }).map((warning) => warning.code),
    ).toEqual(["ADMIN_TOKEN_weak", "DOWNLOAD_TOKEN_weak"]);
  });

  it("warns when both main tokens are identical, even if strong", () => {
    const warnings = mainTokenWarnings({
      ADMIN_TOKEN: strongA,
      DOWNLOAD_TOKEN: strongA,
    });
    expect(warnings.map((warning) => warning.code)).toEqual(["main_tokens_equal"]);
    expect(JSON.stringify(warnings)).not.toContain(strongA);
  });

  it("exposes warnings on admin /api/env but never blocks the request", async () => {
    // Test bindings use short tokens, so warnings are present; the
    // endpoint (and by extension the deployment) still works.
    const response = await workerRequest("/api/env");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { security: { mainTokenWarnings: Array<{ code: string }> } };
    };
    const codes = body.data.security.mainTokenWarnings.map((warning) => warning.code);
    expect(codes).toContain("ADMIN_TOKEN_weak");
    expect(JSON.stringify(body)).not.toContain(ADMIN_TOKEN);
  });
});

describe("log redaction", () => {
  it("redacts share tokens in /api/token/:token and download paths", () => {
    expect(redactPath("/api/token/share-secret-value")).toBe("/api/token/:token");
    expect(redactPath("/api/token/share-secret-value/extra")).toBe("/api/token/:token/:token");
    expect(redactPath("/download/source/name/mihomo/download-secret")).toBe(
      "/download/source/name/mihomo/:token",
    );
    expect(redactPath("/api/tokens")).toBe("/api/tokens");
    expect(redactPath("/api/sources/name")).toBe("/api/sources/name");
  });

  it("redacts Bearer/Basic, password, token and age secret key shapes", () => {
    const ageKey = `AGE-SECRET-KEY-1${"Q".repeat(58)}`;
    const agePqKey = `AGE-SECRET-KEY-PQ-1${"Q".repeat(58)}`;
    const text = [
      "Authorization: Bearer admin-secret-value",
      "authorization=Basic dXNlcjpwYXNz",
      "password=hunter2secret",
      '"password": "json-secret"',
      "obfs-password: yaml-secret",
      "x-sub-store-token: header-secret",
      "?token=query-secret&x=1",
      `age key ${ageKey} and ${agePqKey}`,
      '"age-secret-key": "quoted-age-secret"',
      "trojan://node-password@example.com:443#Node",
      "https://example.com/sub?token=url-secret",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart",
      "-----BEGIN PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----",
    ].join("\n");
    const redacted = redactErrorText(text);
    for (const secret of [
      "admin-secret-value",
      "dXNlcjpwYXNz",
      "hunter2secret",
      "json-secret",
      "yaml-secret",
      "header-secret",
      "query-secret",
      ageKey,
      agePqKey,
      "quoted-age-secret",
      "node-password",
      "url-secret",
      "signaturepart",
      "abc123",
    ]) {
      expect(redacted).not.toContain(secret);
    }
    // Ordinary wording without a secret value survives.
    expect(redactErrorText("Download token is invalid")).toBe("Download token is invalid");
    expect(redactErrorText("Share token must be at least 8 characters")).toBe(
      "Share token must be at least 8 characters",
    );
  });

  it("outwardFailed logs neither the path token nor secret shapes in the error", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const context = {
        req: { path: "/api/token/share-secret-value" },
        json: (body: unknown, status: number) => new Response(JSON.stringify(body), { status }),
      };
      const response = outwardFailed(
        context as never,
        new Error(
          `upstream said Bearer bearer-secret password=pw-secret AGE-SECRET-KEY-1${"Q".repeat(58)}`,
        ),
        "test-scope",
      );
      expect(response.status).toBe(500);
      const logged = spy.mock.calls.map((call) => String(call[0])).join("\n");
      expect(logged).toContain("/api/token/:token");
      expect(logged).not.toContain("share-secret-value");
      expect(logged).not.toContain("bearer-secret");
      expect(logged).not.toContain("pw-secret");
      expect(logged).not.toContain("AGE-SECRET-KEY");
    } finally {
      spy.mockRestore();
    }
  });
});

async function workerRequest(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
  );
}
