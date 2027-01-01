import { env, exports as workerExports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

const ADMIN_TOKEN = "test-admin-token";
const DOWNLOAD_TOKEN = "test-download-token";

describe("Worker and D1 integration", () => {
  it("applies migrations and keeps built-in templates out of D1", async () => {
    const tables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    ).all<{ name: string }>();
    expect(tables.results.map((row) => row.name)).toEqual(
      expect.arrayContaining([
        "app_settings",
        "collections",
        "d1_migrations",
        "download_grants",
        "recycle_bin",
        "sources",
        "templates",
      ]),
    );

    const columns = await env.DB.prepare("PRAGMA table_info(sources)").all<{ name: string }>();
    expect(columns.results.map((row) => row.name)).toContain("meta_json");
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM templates").first("count")).toBe(0);
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM collections WHERE id = 'daily'").first(
        "count",
      ),
    ).toBe(1);
  });

  it("requires admin auth and returns hardened responses", async () => {
    const unauthorized = await workerRequest("/api/env", {}, false);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(unauthorized.headers.get("referrer-policy")).toBe("no-referrer");
    expect(unauthorized.headers.get("x-content-type-options")).toBe("nosniff");
    expect(unauthorized.headers.get("x-frame-options")).toBe("DENY");

    const authorized = await workerRequest("/api/env");
    expect(authorized.status).toBe(200);
    expect(getPath(await jsonObject(authorized), "status")).toBe("success");

    // Official frontend probes /api/utils/env and string-compares version.
    const officialEnv = await workerRequest("/api/utils/env");
    expect(officialEnv.status).toBe(200);
    const officialBody = await jsonObject(officialEnv);
    expect(getPath(officialBody, "data", "version")).toBe("2.35.1");
    expect(getPath(officialBody, "data", "backend")).toBe("Cloudflare");
    expect(
      getPath(officialBody, "data", "meta", "node", "env", "SUB_STORE_BACKEND_CUSTOM_NAME"),
    ).toBeTruthy();
    expect(getPath(officialBody, "data", "feature", "share")).toBe(true);
    expect(getPath(officialBody, "data", "feature", "archive")).toBe(true);
    expect(getPath(officialBody, "data", "feature", "tags")).toBe(true);
  });

  it("publishes build-time script metadata and executes saved script actions", async () => {
    const scriptsResponse = await workerRequest("/api/scripts");
    expect(scriptsResponse.status).toBe(200);
    const scripts = getPath(await jsonObject(scriptsResponse), "data");
    expect(Array.isArray(scripts) ? scripts.map((script) => getPath(script, "id")) : []).toEqual(
      expect.arrayContaining(["tls-fingerprint", "name-regex-filter"]),
    );

    const create = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "scripted-source",
        name: "Scripted Source",
        type: "local",
        content: "trojan://password@example.com:443#Scripted%20Node",
        filters: [
          {
            type: "script",
            scriptId: "tls-fingerprint",
            scriptKind: "operator",
            arguments: { fingerprint: "safari" },
          },
        ],
      }),
    });
    expect(create.status).toBe(200);

    const download = await workerRequest(
      `/download/source/scripted-source/json/${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(download.status).toBe(200);
    expect(await download.text()).toContain('"tls-fingerprint": "safari"');

    const invalid = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "missing-script-source",
        name: "Missing Script",
        type: "local",
        content: "trojan://password@example.com:443#Node",
        filters: [{ type: "script", scriptId: "missing-script" }],
      }),
    });
    expect(invalid.status).toBe(400);
    expect(getPath(await jsonObject(invalid), "error", "message")).toContain("Unknown script");
  });

  it("applies 修改响应 response actions at download and rejects unsupported forms on save", async () => {
    const script = [
      "$res.status = 201",
      "$res.header['X-Custom'] = 'new'",
      "$res.header['x-sub-store-cache'] = undefined",
      "$res.body = '# transformed\\n' + $res.body",
    ].join("\n");
    const create = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "response-source",
        name: "Response Source",
        type: "local",
        content: "trojan://password@example.com:443#Response%20Node",
        filters: [{ type: "response", script }],
        meta: {
          actions: [
            {
              id: "action-1",
              type: "Response Transformer",
              args: { mode: "script", content: script },
              customName: "",
              disabled: false,
            },
          ],
        },
      }),
    });
    expect(create.status).toBe(200);
    const saved = getPath(await jsonObject(create), "data") as Record<string, unknown>;
    expect(JSON.stringify(getPath(saved, "meta", "actions"))).toContain("Response Transformer");

    const download = await workerRequest(
      `/download/source/response-source/json/${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(download.status).toBe(201);
    expect(download.headers.get("x-custom")).toBe("new");
    expect(download.headers.get("x-sub-store-cache")).toBeNull();
    expect(await download.text()).toContain("# transformed\n");

    const collection = await workerRequest("/api/collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "response-collection",
        name: "Response Collection",
        sourceIds: ["response-source"],
        filters: [{ type: "response", headers: { "X-Collection": "yes" }, bodySuffix: "\n# end" }],
      }),
    });
    expect(collection.status).toBe(200);
    const collectionDownload = await workerRequest(
      `/download/collection/response-collection/json/${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    // Collection download uses the collection's own response actions only.
    expect(collectionDownload.status).toBe(200);
    expect(collectionDownload.headers.get("x-collection")).toBe("yes");
    expect(collectionDownload.headers.get("x-custom")).toBeNull();
    expect(await collectionDownload.text()).toContain("# end");

    const invalid = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "response-link-source",
        name: "Response Link",
        type: "local",
        content: "trojan://password@example.com:443#Node",
        filters: [{ type: "response", mode: "link", content: "https://example.com/res.js" }],
      }),
    });
    expect(invalid.status).toBe(400);
    expect(getPath(await jsonObject(invalid), "error", "message")).toContain(
      "remote link scripts are not executed",
    );
  });

  it("hardens the download-only host boundary", async () => {
    const response = await workerExports.default.fetch(
      new Request("https://downloads.example.com/"),
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("permissions-policy")).toContain("camera=()");

    const spoofedHost = await workerRequest("/api/env", {
      headers: { "x-forwarded-host": "downloads.example.com" },
    });
    expect(spoofedHost.status).toBe(200);
  });

  it("renames records on PATCH and preserves omitted fields in partial updates", async () => {
    const sourceCreate = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "patch-source",
        name: "Patch Source",
        type: "local",
        content: "trojan://password@example.com:443#Patch%20Node",
        enabled: true,
        meta: { remark: "keep-me" },
      }),
    });
    expect(sourceCreate.status).toBe(200);

    const sourcePatch = await workerRequest("/api/sources/patch-source", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "renamed-source", name: "Updated Source" }),
    });
    const patchedSource = getPath(await jsonObject(sourcePatch), "data") as Record<string, unknown>;
    expect(sourcePatch.status).toBe(200);
    expect(patchedSource.id).toBe("renamed-source");
    expect(patchedSource.name).toBe("Updated Source");
    expect(patchedSource.content).toContain("Patch%20Node");
    expect(getPath(patchedSource, "meta", "remark")).toBe("keep-me");
    expect((await workerRequest("/api/sources/renamed-source")).status).toBe(200);
    expect((await workerRequest("/api/sources/patch-source")).status).toBe(404);

    const linkResponse = await workerRequest("/api/link/source/renamed-source?target=json", {
      headers: { "x-forwarded-host": "attacker.example" },
    });
    expect(getPath(await jsonObject(linkResponse), "data", "url")).toBe(
      `https://downloads.example.com/download/source/renamed-source/json?token=${DOWNLOAD_TOKEN}`,
    );

    const collectionCreate = await workerRequest("/api/collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "patch-collection",
        name: "Patch Collection",
        sourceIds: ["renamed-source"],
        templateId: "mihomo-basic",
        ignoreFailed: false,
        enabled: true,
      }),
    });
    expect(collectionCreate.status).toBe(200);

    const collectionPatch = await workerRequest("/api/collections/patch-collection", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "renamed-collection", name: "Updated Collection" }),
    });
    const patchedCollection = getPath(await jsonObject(collectionPatch), "data") as Record<
      string,
      unknown
    >;
    expect(collectionPatch.status).toBe(200);
    expect(patchedCollection.id).toBe("renamed-collection");
    expect(patchedCollection.sourceIds).toEqual(["renamed-source"]);
    expect(patchedCollection.templateId).toBe("mihomo-basic");
    expect(patchedCollection.ignoreFailed).toBe(false);

    const blockedDelete = await workerRequest("/api/sources/renamed-source", { method: "DELETE" });
    expect(blockedDelete.status).toBe(409);
    expect(getPath(await jsonObject(blockedDelete), "error", "message")).toContain(
      "renamed-collection",
    );
  });

  it("treats an empty sourceIds list as all enabled sources", async () => {
    for (const [id, nodeName] of [
      ["all-source-a", "All Node A"],
      ["all-source-b", "All Node B"],
    ]) {
      const response = await workerRequest("/api/sources", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id,
          name: id,
          type: "local",
          content: `trojan://password@example.com:443#${encodeURIComponent(nodeName)}`,
          enabled: true,
        }),
      });
      expect(response.status).toBe(200);
    }

    const collection = await workerRequest("/api/collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "all-enabled",
        name: "All Enabled",
        sourceIds: [],
        templateId: "mihomo-basic",
        enabled: true,
      }),
    });
    expect(collection.status).toBe(200);

    const download = await workerRequest(
      `/download/collection/all-enabled/json/${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(download.status).toBe(200);
    const body = await download.text();
    expect(body).toContain("All Node A");
    expect(body).toContain("All Node B");
  });

  it("rejects invalid and duplicate record ids", async () => {
    const invalid = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "Invalid ID",
        name: "Invalid",
        type: "local",
        content: "trojan://password@example.com:443#Invalid",
      }),
    });
    expect(invalid.status).toBe(400);

    const invalidType = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "invalid-type", name: "Invalid", type: "file", content: "x" }),
    });
    expect(invalidType.status).toBe(400);

    const invalidSourceIds = await workerRequest("/api/collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "invalid-source-ids",
        name: "Invalid",
        sourceIds: "all-source-a",
        templateId: "mihomo-basic",
      }),
    });
    expect(invalidSourceIds.status).toBe(400);

    const duplicatePayload = JSON.stringify({
      id: "duplicate-source",
      name: "Duplicate",
      type: "local",
      content: "trojan://password@example.com:443#Duplicate",
    });
    const first = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: duplicatePayload,
    });
    expect(first.status).toBe(200);

    const duplicate = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: duplicatePayload,
    });
    expect(duplicate.status).toBe(409);
  });

  it("serves code-owned built-ins and restores custom storage in one request", async () => {
    const templatesResponse = await workerRequest("/api/templates");
    const initialTemplates = getPath(await jsonObject(templatesResponse), "data");
    expect(Array.isArray(initialTemplates) ? initialTemplates.length : 0).toBe(7);

    const restoreResponse = await workerRequest("/api/storage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        settings: { defaultTimeout: "15000" },
        sources: [
          {
            id: "test-local",
            name: "Test Local",
            type: "local",
            content:
              "vless://00000000-0000-4000-8000-000000000001@example.com:443?security=tls#Test%20Node",
            enabled: true,
          },
        ],
        templates: [
          {
            id: "test-template",
            name: "Test Template",
            target: "mihomo",
            config: {
              proxyGroups: [{ name: "Proxy", type: "select", proxies: ["$all"] }],
              rules: ["MATCH,Proxy"],
            },
          },
        ],
        collections: [
          {
            id: "test-collection",
            name: "测试集合",
            sourceIds: ["test-local"],
            templateId: "test-template",
            enabled: true,
          },
        ],
      }),
    });
    expect(restoreResponse.status).toBe(200);
    expect(getPath(await jsonObject(restoreResponse), "data", "sources")).toBe(1);

    const customCount = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM templates WHERE id = 'test-template'",
    ).first("count");
    expect(customCount).toBe(1);

    const download = await workerRequest(
      `/download/collection/test-collection/mihomo/${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toContain("text/yaml");
    expect(await download.text()).toContain("Test Node");

    const shadowrocketLinkResponse = await workerRequest(
      "/api/link/collection/test-collection?target=shadowrocket",
    );
    const shadowrocketData = await jsonObject(shadowrocketLinkResponse);
    const expectedDownloadUrl = `https://downloads.example.com/download/collection/test-collection/shadowrocket?token=${DOWNLOAD_TOKEN}`;
    expect(getPath(shadowrocketData, "data", "url")).toBe(expectedDownloadUrl);
    expect(getPath(shadowrocketData, "data", "subscriptionUrl")).toBe(expectedDownloadUrl);
    const shadowrocketImportUrl = String(getPath(shadowrocketData, "data", "importUrl"));
    const [encodedUrl, encodedRemark] = shadowrocketImportUrl.split("#");
    expect(atob(encodedUrl.slice("sub://".length))).toBe(expectedDownloadUrl);
    expect(decodeURIComponent(encodedRemark)).toBe("测试集合");

    const mihomoLinkResponse = await workerRequest(
      "/api/link/collection/test-collection?target=mihomo",
    );
    const mihomoData = await jsonObject(mihomoLinkResponse);
    expect(getPath(mihomoData, "data", "importUrl")).toBeUndefined();
  });

  it("rejects oversized API bodies", async () => {
    const response = await workerRequest("/api/storage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "x".repeat(4 * 1024 * 1024) }),
    });
    expect(response.status).toBe(413);
  });

  it("converts proxies and rules without saving records", async () => {
    const proxy = await workerRequest("/api/proxy/parse", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: "trojan://password@example.com:443#One%20Shot",
        target: "surge-mac",
      }),
    });
    expect(proxy.status).toBe(200);
    expect(getPath(await jsonObject(proxy), "data", "content")).toContain("One Shot");

    const rules = await workerRequest("/api/rule/parse", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "DOMAIN-SUFFIX,example.com,Proxy", target: "qx" }),
    });
    expect(rules.status).toBe(200);
    expect(getPath(await jsonObject(rules), "data", "content")).toContain("HOST-SUFFIX");
  });

  it("creates scoped share links and enforces resource and target restrictions", async () => {
    await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "shared-source",
        name: "Shared Source",
        type: "local",
        content: "trojan://password@example.com:443#Shared%20Node",
      }),
    });
    const create = await workerRequest("/api/shares", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        resourceType: "source",
        resourceId: "shared-source",
        target: "json",
        expiresIn: 3600,
      }),
    });
    expect(create.status).toBe(200);
    const payload = await jsonObject(create);
    const token = String(getPath(payload, "data", "token"));
    const id = String(getPath(payload, "data", "id"));
    expect(token.length).toBeGreaterThan(20);

    const allowed = await workerRequest(
      `/download/source/shared-source/json?token=${encodeURIComponent(token)}`,
      {},
      false,
    );
    expect(allowed.status).toBe(200);
    const wrongTarget = await workerRequest(
      `/download/source/shared-source/mihomo?token=${encodeURIComponent(token)}`,
      {},
      false,
    );
    expect(wrongTarget.status).toBe(403);

    await workerRequest(`/api/shares/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    const disabled = await workerRequest(
      `/download/source/shared-source/json?token=${encodeURIComponent(token)}`,
      {},
      false,
    );
    expect(disabled.status).toBe(403);
  });

  it("archives deleted configuration and restores it without overwrite", async () => {
    await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "recycled-source",
        name: "Recycled Source",
        type: "local",
        content: "trojan://password@example.com:443#Recycle%20Node",
      }),
    });
    expect((await workerRequest("/api/sources/recycled-source", { method: "DELETE" })).status).toBe(
      200,
    );
    expect((await workerRequest("/api/sources/recycled-source")).status).toBe(404);

    const recycle = await workerRequest("/api/recycle-bin");
    const entries = getPath(await jsonObject(recycle), "data");
    const entry = Array.isArray(entries)
      ? entries.find((item) => getPath(item, "resourceId") === "recycled-source")
      : undefined;
    expect(entry).toBeTruthy();
    const entryId = String(getPath(entry, "id"));
    expect(
      (await workerRequest(`/api/recycle-bin/${entryId}/restore`, { method: "POST" })).status,
    ).toBe(200);
    expect((await workerRequest("/api/sources/recycled-source")).status).toBe(200);
  });
});

describe("admin and download auth hardening", () => {
  afterEach(() => vi.restoreAllMocks());

  it("does not accept the admin token from the query string", async () => {
    const queryOnly = await workerRequest(`/api/env?token=${ADMIN_TOKEN}`, {}, false);
    expect(queryOnly.status).toBe(401);
    expect((await workerRequest(`/api/sources?token=${ADMIN_TOKEN}`, {}, false)).status).toBe(401);

    expect((await workerRequest(`/api/env?token=${ADMIN_TOKEN}`)).status).toBe(200);
    const headerToken = await workerRequest(
      "/api/env",
      { headers: { "x-sub-store-token": ADMIN_TOKEN } },
      false,
    );
    expect(headerToken.status).toBe(200);
    const wrong = await workerRequest(
      "/api/env",
      { headers: { authorization: "Bearer wrong-token" } },
      false,
    );
    expect(wrong.status).toBe(401);
  });

  it("ignores content overrides for scoped share tokens but honors them for the main token", async () => {
    await createSource({
      id: "override-source",
      content: "trojan://password@example.com:443#Stored%20Node",
    });
    const token = await createShare({
      resourceType: "source",
      resourceId: "override-source",
      target: "json",
    });
    const override = encodeURIComponent(
      "trojan://password@override.example.com:443#Override%20Node",
    );

    const scoped = await workerRequest(
      `/download/source/override-source/json?token=${encodeURIComponent(token)}&content=${override}`,
      {},
      false,
    );
    expect(scoped.status).toBe(200);
    const scopedBody = await scoped.text();
    expect(scopedBody).toContain("Stored Node");
    expect(scopedBody).not.toContain("Override Node");

    const main = await workerRequest(
      `/download/source/override-source/json?token=${DOWNLOAD_TOKEN}&content=${override}`,
      {},
      false,
    );
    expect(main.status).toBe(200);
    const mainBody = await main.text();
    expect(mainBody).toContain("Override Node");
    expect(mainBody).not.toContain("Stored Node");
  });

  it("ignores url and refresh overrides for scoped share tokens", async () => {
    const upstream = "https://upstream.example/scoped-refresh";
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () => new Response("trojan://password@remote.example.com:443#Remote%20Node"),
      );
    await createSource({
      id: "refresh-source",
      type: "remote",
      url: upstream,
      meta: { cacheTtl: 0 },
    });
    const token = await createShare({
      resourceType: "source",
      resourceId: "refresh-source",
      target: "json",
    });
    const evil = encodeURIComponent("https://evil.example/steal");

    const scoped = await workerRequest(
      `/download/source/refresh-source/json?token=${encodeURIComponent(token)}&refresh=1&url=${evil}`,
      {},
      false,
    );
    expect(scoped.status).toBe(200);
    expect(scoped.headers.get("x-sub-store-cache")).toBe("miss");
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([upstream]);

    const scopedNoCache = await workerRequest(
      `/download/source/refresh-source/json?token=${encodeURIComponent(token)}&noCache=true`,
      {},
      false,
    );
    expect(scopedNoCache.headers.get("x-sub-store-cache")).toBe("miss");

    fetchMock.mockClear();
    const main = await workerRequest(
      `/download/source/refresh-source/json?token=${DOWNLOAD_TOKEN}&refresh=1&url=${evil}`,
      {},
      false,
    );
    expect(main.status).toBe(200);
    expect(main.headers.get("x-sub-store-cache")).toBe("refresh");
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      "https://evil.example/steal",
    ]);
  });

  it("honors includeUnsupportedProxy, prettyYaml and noFlow download params", async () => {
    await createSource({
      id: "render-options-source",
      content: JSON.stringify({
        proxies: [
          {
            name: "Trojan Node",
            type: "trojan",
            server: "example.com",
            port: 443,
            password: "secret",
          },
          { name: "Masque Node", type: "masque-surge", server: "masque.example.com", port: 443 },
        ],
      }),
      meta: { subUserinfo: "upload=1; download=2; total=10" },
    });

    const plain = await workerRequest(
      `/download/source/render-options-source/mihomo/${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(plain.status).toBe(200);
    expect(plain.headers.get("subscription-userinfo")).toContain("total=10");
    const plainBody = await plain.text();
    expect(plainBody).not.toContain("Masque Node");
    expect(plainBody).not.toContain("\n\nproxies:");

    const fancy = await workerRequest(
      `/download/source/render-options-source/mihomo/${DOWNLOAD_TOKEN}?includeUnsupportedProxy=true&prettyYaml=true&noFlow=true`,
      {},
      false,
    );
    expect(fancy.status).toBe(200);
    expect(fancy.headers.get("subscription-userinfo")).toBeNull();
    const fancyBody = await fancy.text();
    expect(fancyBody).toContain("Masque Node");
    expect(fancyBody).toContain("\n\nproxies:");

    // /api/link embeds the options in the copied URL.
    const link = await workerRequest(
      "/api/link/source/render-options-source?target=ClashMeta&includeUnsupportedProxy=true&prettyYaml=true&noFlow=true",
    );
    expect(link.status).toBe(200);
    const linkUrl = new URL(String(getPath(await jsonObject(link), "data", "url")));
    expect(linkUrl.searchParams.get("includeUnsupportedProxy")).toBe("true");
    expect(linkUrl.searchParams.get("prettyYaml")).toBe("true");
    expect(linkUrl.searchParams.get("noFlow")).toBe("true");
    const viaLink = await workerRequest(`${linkUrl.pathname}${linkUrl.search}`, {}, false);
    expect(viaLink.status).toBe(200);
    expect(viaLink.headers.get("subscription-userinfo")).toBeNull();
    expect(await viaLink.text()).toContain("Masque Node");

    // Unknown boolean spellings are explicit errors, never silent false.
    expect(
      (
        await workerRequest(
          `/download/source/render-options-source/mihomo/${DOWNLOAD_TOKEN}?prettyYaml=yes`,
          {},
          false,
        )
      ).status,
    ).toBe(400);
    expect((await workerRequest("/api/link/source/render-options-source?noFlow=yes")).status).toBe(
      400,
    );
  });

  it("clears the remote subscription cache via /api/utils/refresh", async () => {
    const upstream = "https://upstream.example/clear-cache";
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () => new Response("trojan://password@remote.example.com:443#Cached%20Node"),
      );
    try {
      await createSource({ id: "clear-cache-source", type: "remote", url: upstream });
      const download = () =>
        workerRequest(`/download/source/clear-cache-source/json/${DOWNLOAD_TOKEN}`, {}, false);

      expect((await download()).headers.get("x-sub-store-cache")).toBe("miss");
      expect((await download()).headers.get("x-sub-store-cache")).toBe("hit");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      expect((await workerRequest("/api/utils/refresh", {}, false)).status).toBe(401);
      const cleared = await workerRequest("/api/utils/refresh");
      expect(cleared.status).toBe(200);
      const clearedData = getPath(await jsonObject(cleared), "data") as Record<string, unknown>;
      expect(Number(clearedData.cleared)).toBeGreaterThanOrEqual(1);
      expect(Number(clearedData.sources)).toBeGreaterThanOrEqual(1);

      // Next download refetches upstream instead of serving the cache.
      expect((await download()).headers.get("x-sub-store-cache")).toBe("miss");
      expect(fetchMock).toHaveBeenCalledTimes(2);

      const alias = await workerRequest("/api/utils/refresh-cache", { method: "POST" });
      expect(alias.status).toBe(200);
      expect((await download()).headers.get("x-sub-store-cache")).toBe("miss");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("caches successful source flow for two minutes", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response("trojan://password@remote.example.com:443#Flow%20Node", {
          headers: {
            "subscription-userinfo": "upload=10; download=20; total=1000; expire=1893456000",
          },
        }),
    );
    try {
      await createSource({
        id: "flow-cache-source",
        type: "remote",
        url: "https://upstream.example/flow-cache",
      });
      const flow = () => workerRequest("/api/source/flow/flow-cache-source");

      const first = await flow();
      expect(first.status).toBe(200);
      const firstData = getPath(await jsonObject(first), "data") as Record<string, unknown>;
      expect(firstData.total).toBe(1000);
      expect(firstData.usage).toEqual({ upload: 10, download: 20 });

      // A refresh inside the TTL is served from cache, not the panel.
      const second = await flow();
      expect(second.status).toBe(200);
      expect(getPath(await jsonObject(second), "data", "total")).toBe(1000);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Past the 2-minute TTL the panel is queried again.
      const realNow = Date.now();
      const dateSpy = vi.spyOn(Date, "now").mockReturnValue(realNow + 121_000);
      try {
        expect((await flow()).status).toBe(200);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        dateSpy.mockRestore();
      }
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("negative-caches no-flow and failed flow queries for 30 seconds", async () => {
    const attempts = new Map<string, number>();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      const attempt = (attempts.get(url) ?? 0) + 1;
      attempts.set(url, attempt);
      if (attempt === 1 && url.endsWith("/flow-noflow")) return new Response("no flow here");
      if (attempt === 1 && url.endsWith("/flow-error")) throw new Error("panel down");
      return new Response("ok", {
        headers: { "subscription-userinfo": "upload=1; download=2; total=2000" },
      });
    });
    try {
      await createSource({
        id: "flow-noflow-source",
        type: "remote",
        url: "https://upstream.example/flow-noflow",
      });
      await createSource({
        id: "flow-error-source",
        type: "remote",
        url: "https://upstream.example/flow-error",
      });

      const noFlow = await workerRequest("/api/source/flow/flow-noflow-source");
      expect(noFlow.status).toBe(400);
      expect(getPath(await jsonObject(noFlow), "error", "message")).toBe("No flow info");
      // Inside the 30s negative TTL the panel is not hit again.
      const stillNoFlow = await workerRequest("/api/source/flow/flow-noflow-source");
      expect(stillNoFlow.status).toBe(400);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const failedFlow = await workerRequest("/api/source/flow/flow-error-source");
      expect(failedFlow.status).toBe(500);
      const stillFailed = await workerRequest("/api/source/flow/flow-error-source");
      expect(stillFailed.status).toBe(500);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Past 30s both retry the panel and recover.
      const realNow = Date.now();
      const dateSpy = vi.spyOn(Date, "now").mockReturnValue(realNow + 31_000);
      try {
        const retried = await workerRequest("/api/source/flow/flow-noflow-source");
        expect(retried.status).toBe(200);
        expect(getPath(await jsonObject(retried), "data", "total")).toBe(2000);
        const recovered = await workerRequest("/api/source/flow/flow-error-source");
        expect(recovered.status).toBe(200);
        expect(getPath(await jsonObject(recovered), "data", "total")).toBe(2000);
        expect(fetchMock).toHaveBeenCalledTimes(4);
      } finally {
        dateSpy.mockRestore();
      }
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("misses the flow cache when the source URL changes", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input) =>
        new Response("ok", {
          headers: {
            "subscription-userinfo": `upload=1; download=2; total=${String(input).endsWith("/flow-url-b") ? 4000 : 3000}`,
          },
        }),
    );
    try {
      await createSource({
        id: "flow-url-source",
        type: "remote",
        url: "https://upstream.example/flow-url-a",
      });
      const flow = () => workerRequest("/api/source/flow/flow-url-source");
      expect(getPath(await jsonObject(await flow()), "data", "total")).toBe(3000);
      expect(getPath(await jsonObject(await flow()), "data", "total")).toBe(3000);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const patched = await workerRequest("/api/sources/flow-url-source", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://upstream.example/flow-url-b" }),
      });
      expect(patched.status).toBe(200);
      expect(getPath(await jsonObject(await flow()), "data", "total")).toBe(4000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("removes share grants together with their source or collection", async () => {
    await createSource({
      id: "grant-source",
      content: "trojan://password@example.com:443#Grant%20Node",
    });
    const sourceToken = await createShare({
      resourceType: "source",
      resourceId: "grant-source",
      target: "json",
    });
    const sourceUrl = `/download/source/grant-source/json?token=${encodeURIComponent(sourceToken)}`;
    expect((await workerRequest(sourceUrl, {}, false)).status).toBe(200);

    expect((await workerRequest("/api/sources/grant-source", { method: "DELETE" })).status).toBe(
      200,
    );
    expect(await grantCount("source", "grant-source")).toBe(0);
    await createSource({
      id: "grant-source",
      content: "trojan://password@example.com:443#Grant%20Node",
    });
    expect((await workerRequest(sourceUrl, {}, false)).status).toBe(403);

    const collection = await workerRequest("/api/collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "grant-collection",
        name: "Grant Collection",
        sourceIds: ["grant-source"],
        templateId: "mihomo-basic",
      }),
    });
    expect(collection.status).toBe(200);
    const collectionToken = await createShare({
      resourceType: "collection",
      resourceId: "grant-collection",
      target: "json",
    });
    const collectionUrl = `/download/collection/grant-collection/json?token=${encodeURIComponent(collectionToken)}`;
    expect((await workerRequest(collectionUrl, {}, false)).status).toBe(200);

    expect(
      (await workerRequest("/api/collections/grant-collection", { method: "DELETE" })).status,
    ).toBe(200);
    expect(await grantCount("collection", "grant-collection")).toBe(0);
    const recreated = await workerRequest("/api/collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "grant-collection",
        name: "Grant Collection",
        sourceIds: ["grant-source"],
        templateId: "mihomo-basic",
      }),
    });
    expect(recreated.status).toBe(200);
    expect((await workerRequest(collectionUrl, {}, false)).status).toBe(403);
  });
});

async function newExpiryShare() {
  await createSource({
    id: "expiry-source",
    content: "trojan://password@example.com:443#Expiry%20Node",
    allowExisting: true,
  });
  const create = await workerRequest("/api/shares", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      resourceType: "source",
      resourceId: "expiry-source",
      target: "json",
      expiresIn: 3600,
    }),
  });
  expect(create.status).toBe(200);
  const grant = getPath(await jsonObject(create), "data") as Record<string, unknown>;
  expect(typeof grant.expiresAt).toBe("number");
  return String(grant.id);
}

function patchExpiryShare(id: string, body: Record<string, unknown>) {
  return workerRequest(`/api/shares/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("share expiry validation", () => {
  const newShare = newExpiryShare;
  const patchShare = patchExpiryShare;

  it("rejects past, non-numeric, zero and too-distant expiresAt values", async () => {
    const id = await newShare();
    const before = (
      getPath(await jsonObject(await workerRequest("/api/shares")), "data") as Array<
        Record<string, unknown>
      >
    ).find((item) => item.id === id);
    for (const expiresAt of [
      Date.now() - 60_000,
      "abc",
      "NaN",
      0,
      "0",
      "",
      "  ",
      -1,
      Date.now() + 400 * 24 * 60 * 60 * 1000,
      true,
      {},
    ]) {
      const response = await patchShare(id, { expiresAt });
      expect(response.status, JSON.stringify(expiresAt)).toBe(400);
    }
    const after = (
      getPath(await jsonObject(await workerRequest("/api/shares")), "data") as Array<
        Record<string, unknown>
      >
    ).find((item) => item.id === id);
    expect(after?.expiresAt).toBe(before?.expiresAt);
  });

  it("accepts a future timestamp and clears the expiry with null", async () => {
    const id = await newShare();
    const future = Date.now() + 2 * 24 * 60 * 60 * 1000;
    const updated = await patchShare(id, { expiresAt: future });
    expect(updated.status).toBe(200);
    expect(getPath(await jsonObject(updated), "data", "expiresAt")).toBe(future);

    const cleared = await patchShare(id, { expiresAt: null });
    expect(cleared.status).toBe(200);
    expect(getPath(await jsonObject(cleared), "data", "expiresAt")).toBeUndefined();
    expect(
      await env.DB.prepare("SELECT expires_at FROM download_grants WHERE id = ?")
        .bind(id)
        .first("expires_at"),
    ).toBeNull();

    // Omitting expiresAt leaves it untouched; toggling enabled alone still works.
    const toggled = await patchShare(id, { enabled: false });
    expect(toggled.status).toBe(200);
    expect(getPath(await jsonObject(toggled), "data", "enabled")).toBe(false);
    expect((await patchShare("does-not-exist", { expiresAt: null })).status).toBe(404);
  });
});

describe("recycle bin restore", () => {
  it("keeps createdAt and removes the entry in the same operation", async () => {
    const OLD = 1_000_000;
    await createSource({
      id: "restore-source",
      content: "trojan://password@example.com:443#Restore%20Node",
    });
    await env.DB.prepare("UPDATE sources SET created_at = ? WHERE id = 'restore-source'")
      .bind(OLD)
      .run();
    const collection = await workerRequest("/api/collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "restore-collection",
        name: "Restore Collection",
        sourceIds: [],
        templateId: "mihomo-basic",
      }),
    });
    expect(collection.status).toBe(200);
    await env.DB.prepare("UPDATE collections SET created_at = ? WHERE id = 'restore-collection'")
      .bind(OLD)
      .run();
    const template = await workerRequest("/api/templates", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "restore-template",
        name: "Restore Template",
        target: "mihomo",
        config: {
          proxyGroups: [{ name: "Proxy", type: "select", proxies: ["$all"] }],
          rules: ["MATCH,Proxy"],
        },
      }),
    });
    expect(template.status).toBe(200);
    await env.DB.prepare("UPDATE templates SET created_at = ? WHERE id = 'restore-template'")
      .bind(OLD)
      .run();

    for (const [kind, id, table] of [
      ["sources", "restore-source", "sources"],
      ["collections", "restore-collection", "collections"],
      ["templates", "restore-template", "templates"],
    ] as const) {
      expect(
        (await workerRequest(`/api/${kind}/${id}`, { method: "DELETE" })).status,
        `delete ${id}`,
      ).toBe(200);
      const entryId = await recycleEntryId(id);
      expect(entryId, `recycle entry for ${id}`).toBeTruthy();

      const restore = await workerRequest(`/api/recycle-bin/${entryId}/restore`, {
        method: "POST",
      });
      expect(restore.status, `restore ${id}`).toBe(200);
      expect(
        await env.DB.prepare(`SELECT created_at FROM ${table} WHERE id = ?`)
          .bind(id)
          .first("created_at"),
      ).toBe(OLD);
      expect(await recycleEntryId(id)).toBeUndefined();
      expect(
        (await workerRequest(`/api/recycle-bin/${entryId}/restore`, { method: "POST" })).status,
      ).toBe(404);
    }
  });

  it("archives with mode=archive and deletes for good with mode=permanent", async () => {
    await createSource({
      id: "mode-archive-source",
      content: "trojan://password@example.com:443#Mode%20Archive",
    });
    const archived = await workerRequest("/api/sources/mode-archive-source?mode=archive", {
      method: "DELETE",
    });
    expect(archived.status).toBe(200);
    expect(getPath(await jsonObject(archived), "data", "mode")).toBe("archive");
    expect(await recycleEntryId("mode-archive-source")).toBeTruthy();

    await createSource({
      id: "mode-permanent-source",
      content: "trojan://password@example.com:443#Mode%20Permanent",
    });
    const permanent = await workerRequest("/api/sources/mode-permanent-source?mode=permanent", {
      method: "DELETE",
    });
    expect(permanent.status).toBe(200);
    expect(getPath(await jsonObject(permanent), "data", "mode")).toBe("permanent");
    expect((await workerRequest("/api/sources/mode-permanent-source")).status).toBe(404);
    // Truly permanent: no recycle-bin snapshot to restore from.
    expect(await recycleEntryId("mode-permanent-source")).toBeUndefined();

    const collection = await workerRequest("/api/collections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "mode-permanent-collection",
        name: "Mode Permanent",
        sourceIds: [],
        templateId: "mihomo-basic",
      }),
    });
    expect(collection.status).toBe(200);
    expect(
      (
        await workerRequest("/api/collections/mode-permanent-collection?mode=permanent", {
          method: "DELETE",
        })
      ).status,
    ).toBe(200);
    expect(await recycleEntryId("mode-permanent-collection")).toBeUndefined();

    // An unknown mode is an explicit error and must not delete anything.
    await createSource({
      id: "mode-invalid-source",
      content: "trojan://password@example.com:443#Mode%20Invalid",
    });
    expect(
      (await workerRequest("/api/sources/mode-invalid-source?mode=trash", { method: "DELETE" }))
        .status,
    ).toBe(400);
    expect((await workerRequest("/api/sources/mode-invalid-source")).status).toBe(200);
  });

  it("does not drop the entry when the restore conflicts with an existing id", async () => {
    await createSource({
      id: "conflict-source",
      content: "trojan://password@example.com:443#Conflict%20Node",
    });
    expect((await workerRequest("/api/sources/conflict-source", { method: "DELETE" })).status).toBe(
      200,
    );
    const entryId = await recycleEntryId("conflict-source");
    await createSource({
      id: "conflict-source",
      content: "trojan://password@example.com:443#Conflict%20Node",
    });

    expect(
      (await workerRequest(`/api/recycle-bin/${entryId}/restore`, { method: "POST" })).status,
    ).toBe(409);
    expect(await recycleEntryId("conflict-source")).toBe(entryId);
  });

  it("restores a deleted share with its original token", async () => {
    await createSource({
      id: "share-restore-source",
      content: "trojan://password@example.com:443#Share%20Restore",
    });
    const create = await workerRequest("/api/shares", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        resourceType: "source",
        resourceId: "share-restore-source",
        target: "json",
      }),
    });
    const payload = await jsonObject(create);
    const token = String(getPath(payload, "data", "token"));
    const shareId = String(getPath(payload, "data", "id"));
    const url = `/download/source/share-restore-source/json?token=${encodeURIComponent(token)}`;

    expect((await workerRequest(`/api/shares/${shareId}`, { method: "DELETE" })).status).toBe(200);
    expect((await workerRequest(url, {}, false)).status).toBe(403);
    const entryId = await recycleEntryId(shareId);
    expect(
      (await workerRequest(`/api/recycle-bin/${entryId}/restore`, { method: "POST" })).status,
    ).toBe(200);
    expect((await workerRequest(url, {}, false)).status).toBe(200);
  });
});

describe("storage limits and import", () => {
  it("returns 413 when stored text exceeds the D1 limit", async () => {
    const tooBig = "x".repeat(1_950_000);
    const create = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "huge-source", name: "Huge", type: "local", content: tooBig }),
    });
    expect(create.status).toBe(413);
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM sources WHERE id = 'huge-source'").first(
        "count",
      ),
    ).toBe(0);

    // The limit counts UTF-8 bytes, not characters: 700k CJK characters are ~2.1 MB.
    const multibyte = await workerRequest("/api/sources", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "huge-cjk-source",
        name: "Huge CJK",
        type: "local",
        content: "节".repeat(700_000),
      }),
    });
    expect(multibyte.status).toBe(413);

    await createSource({
      id: "growing-source",
      content: "trojan://password@example.com:443#Small",
    });
    const patch = await workerRequest("/api/sources/growing-source", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: tooBig }),
    });
    expect(patch.status).toBe(413);
    const stored = await workerRequest("/api/sources/growing-source");
    expect(getPath(await jsonObject(stored), "data", "content")).toContain("Small");

    const importResponse = await workerRequest("/api/storage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sources: [{ id: "huge-import", name: "Huge", type: "local", content: tooBig }],
      }),
    });
    expect(importResponse.status).toBe(413);
  });

  it("rejects imports where two ids normalize to the same id", async () => {
    const response = await workerRequest("/api/storage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sources: [
          {
            id: "Import Dup",
            name: "First",
            type: "local",
            content: "trojan://password@example.com:443#First",
          },
          {
            id: "Import-Dup",
            name: "Second",
            type: "local",
            content: "trojan://password@example.com:443#Second",
          },
        ],
      }),
    });
    expect(response.status).toBe(400);
    expect(String(getPath(await jsonObject(response), "error", "message"))).toContain("Import-Dup");
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS count FROM sources WHERE id = 'Import-Dup'").first(
        "count",
      ),
    ).toBe(0);

    for (const key of ["collections", "templates"] as const) {
      const duplicate = await workerRequest("/api/storage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          [key]: [
            { id: "Same Name", name: "A", config: {} },
            { name: "Same-Name", config: {} },
          ],
        }),
      });
      expect(duplicate.status, key).toBe(400);
    }
  });

  it("normalizes imported ids and rejects entries without an id or name", async () => {
    const response = await workerRequest("/api/storage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sources: [
          {
            id: "  Spaced Source  ",
            name: "Spaced",
            type: "local",
            content: "trojan://password@example.com:443#Spaced",
          },
          { id: "UPPER_Case", type: "local", content: "trojan://password@example.com:443#Upper" },
        ],
        collections: [
          { name: "Named Collection", sourceIds: ["Spaced-Source"], templateId: "mihomo-basic" },
        ],
      }),
    });
    expect(response.status).toBe(200);
    const data = getPath(await jsonObject(response), "data") as Record<string, unknown>;
    expect(data.sources).toBe(2);
    expect(data.collections).toBe(1);

    expect((await workerRequest("/api/sources/Spaced-Source")).status).toBe(200);
    expect((await workerRequest("/api/sources/UPPER_Case")).status).toBe(200);
    expect((await workerRequest("/api/collections/Named-Collection")).status).toBe(200);
    expect(
      await env.DB.prepare(
        "SELECT COUNT(*) AS count FROM sources WHERE id IN ('item', '') OR name = ''",
      ).first("count"),
    ).toBe(0);

    // Malformed entries reject the whole import instead of being
    // silently skipped (nothing from the payload is applied).
    for (const sources of [
      [{ type: "local", content: "trojan://password@example.com:443#Anonymous" }],
      [{ id: "", name: "", content: "x" }],
      [null],
      ["not-an-object"],
    ]) {
      const rejected = await workerRequest("/api/storage", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sources }),
      });
      expect(rejected.status).toBe(400);
    }
  });
});

describe("settings", () => {
  it("clamps backendRequestConcurrency to the supported range", async () => {
    const patchSettings = (backendRequestConcurrency: unknown) =>
      workerRequest("/api/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ backendRequestConcurrency }),
      });

    const high = await patchSettings("50");
    expect(high.status).toBe(200);
    expect(getPath(await jsonObject(high), "data", "backendRequestConcurrency")).toBe("6");
    const stored = await workerRequest("/api/settings");
    expect(getPath(await jsonObject(stored), "data", "backendRequestConcurrency")).toBe("6");

    expect(
      getPath(await jsonObject(await patchSettings(0)), "data", "backendRequestConcurrency"),
    ).toBe("1");
    expect(
      getPath(await jsonObject(await patchSettings(4.9)), "data", "backendRequestConcurrency"),
    ).toBe("4");

    for (const invalid of ["abc", true, {}, [], "Infinity"]) {
      const response = await patchSettings(invalid);
      expect(response.status, JSON.stringify(invalid)).toBe(400);
    }
    // A rejected value must not overwrite the stored one.
    const after = await workerRequest("/api/settings");
    expect(getPath(await jsonObject(after), "data", "backendRequestConcurrency")).toBe("4");
    expect((await patchSettings("3")).status).toBe(200);
  });
});

describe("downloads with non-ASCII data", () => {
  afterEach(() => vi.restoreAllMocks());

  it("renders base64 local sources with Chinese names", async () => {
    const lines = [
      "trojan://password@hk.example.com:443?sni=hk.example.com#%E9%A6%99%E6%B8%AF%20%E4%BC%98%E8%B4%A8",
      `vmess://${toBase64(JSON.stringify({ v: "2", ps: "日本 vmess", add: "jp.example.com", port: "443", id: "00000000-0000-4000-8000-000000000003", aid: "0", net: "tcp" }))}`,
    ];
    await createSource({
      id: "base64-local",
      content: toBase64(lines.join("\n")).replace(/(.{60})/g, "$1\n"),
    });

    for (const target of ["json", "mihomo"]) {
      const download = await workerRequest(
        `/download/source/base64-local/${target}/${DOWNLOAD_TOKEN}`,
        {},
        false,
      );
      expect(download.status, target).toBe(200);
      const body = await download.text();
      expect(body, target).toContain("香港 优质");
      expect(body, target).toContain("日本 vmess");
    }
    const uri = await workerRequest(
      `/download/source/base64-local/uri/${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(uri.status).toBe(200);
    expect(await uri.text()).toContain(`#${encodeURIComponent("香港 优质")}`);
  });

  it("does not fail when upstream-style metadata contains Chinese text", async () => {
    await createSource({
      id: "chinese-meta",
      content: "trojan://password@example.com:443#Meta%20Node",
      meta: {
        contentDisposition: "attachment; filename*=UTF-8''%E8%AE%A2%E9%98%85.yaml",
        subUserinfo: "upload=1; download=2; total=10",
        profileWebPageUrl: "https://example.com/订阅",
      },
    });
    const download = await workerRequest(
      `/download/source/chinese-meta/json/${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toBe(
      "attachment; filename=\"__.yaml\"; filename*=UTF-8''%E8%AE%A2%E9%98%85.yaml",
    );
    expect(download.headers.get("subscription-userinfo")).toBe("upload=1; download=2; total=10");
    expect(download.headers.get("profile-web-page-url")).toBeNull();

    await createSource({
      id: "chinese-quoted",
      content: "trojan://password@example.com:443#Meta%20Node",
      meta: { contentDisposition: 'attachment; filename="订阅 配置.yaml"' },
    });
    const quoted = await workerRequest(
      `/download/source/chinese-quoted/json/${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(quoted.status).toBe(200);
    const disposition = quoted.headers.get("content-disposition") || "";
    expect(disposition).toMatch(/^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
    expect(disposition).toContain(encodeURIComponent("订阅 配置.yaml"));
  });

  it("forwards a Chinese Content-Disposition from a remote source", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response("trojan://password@example.com:443#Remote", {
          headers: {
            "content-disposition": "attachment; filename*=UTF-8''%E8%AE%A2%E9%98%85.yaml",
          },
        }),
    );
    await createSource({
      id: "chinese-remote",
      type: "remote",
      url: "https://upstream.example/chinese",
      meta: { cacheTtl: 0 },
    });
    const download = await workerRequest(
      `/download/source/chinese-remote/json/${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain(
      "filename*=UTF-8''%E8%AE%A2%E9%98%85.yaml",
    );
  });
});

async function createSource(input: {
  id: string;
  type?: "local" | "remote";
  content?: string;
  url?: string;
  meta?: Record<string, unknown>;
  allowExisting?: boolean;
}) {
  const response = await workerRequest("/api/sources", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: input.id,
      name: input.id,
      type: input.type ?? "local",
      content: input.content ?? "",
      url: input.url ?? "",
      meta: input.meta ?? {},
      enabled: true,
    }),
  });
  if (input.allowExisting && response.status === 409) return;
  expect(response.status, `create source ${input.id}`).toBe(200);
}

async function createShare(input: {
  resourceType: "source" | "collection";
  resourceId: string;
  target?: string;
}) {
  const response = await workerRequest("/api/shares", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  expect(response.status, "create share").toBe(200);
  return String(getPath(await jsonObject(response), "data", "token"));
}

async function grantCount(resourceType: string, resourceId: string) {
  return env.DB.prepare(
    "SELECT COUNT(*) AS count FROM download_grants WHERE resource_type = ? AND resource_id = ?",
  )
    .bind(resourceType, resourceId)
    .first<number>("count");
}

async function recycleEntryId(resourceId: string) {
  const entries = getPath(await jsonObject(await workerRequest("/api/recycle-bin")), "data");
  const entry = Array.isArray(entries)
    ? entries.find((item) => getPath(item, "resourceId") === resourceId)
    : undefined;
  return entry ? String(getPath(entry, "id")) : undefined;
}

function toBase64(text: string) {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function workerRequest(path: string, init: RequestInit = {}, includeAdmin = true) {
  const headers = new Headers(init.headers);
  if (includeAdmin) headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
  );
}

async function jsonObject(response: Response) {
  const input: unknown = await response.json();
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Expected a JSON object");
  return input as Record<string, unknown>;
}

function getPath(input: Record<string, unknown>, ...path: string[]): unknown {
  let current: unknown = input;
  for (const key of path) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = Reflect.get(current, key);
  }
  return current;
}
