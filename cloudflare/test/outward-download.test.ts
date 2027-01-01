import { exports as workerExports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

const ADMIN_TOKEN = "test-admin-token";
const DOWNLOAD_TOKEN = "test-download-token";

describe("outward error sanitization and download ETag", () => {
  afterEach(() => vi.restoreAllMocks());

  it("share holders get a generic 500 while the main token keeps detail", async () => {
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "outward-src",
            name: "Outward Src",
            type: "local",
            content: "trojan://password@example.com:443#Outward%20Node",
            filters: [
              {
                type: "script",
                scriptKind: "operator",
                mode: "link",
                content: "https://scripts.example.com/secret-script.js",
              },
            ],
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/token",
          jsonInit({
            payload: { type: "sub", name: "outward-src", token: "outward-share-token" },
            options: { mode: "duration", expiresUnit: "lifetime" },
          }),
        )
      ).status,
    ).toBe(200);

    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response("nope", { status: 404 }),
    );

    const shared = await download("/share/sub/outward-src?token=outward-share-token&target=json");
    expect(shared.status).toBe(500);
    const sharedBody = await shared.text();
    expect(sharedBody).toContain("Internal server error");
    expect(sharedBody).not.toContain("scripts.example.com");
    expect(sharedBody).not.toContain("secret-script");

    const scoped = await download("/download/source/outward-src/json/outward-share-token");
    expect(scoped.status).toBe(500);
    expect(await scoped.text()).not.toContain("scripts.example.com");

    const main = await download(`/download/source/outward-src/json/${DOWNLOAD_TOKEN}`);
    expect(main.status).toBe(500);
    expect(await main.text()).toContain("scripts.example.com");
  });

  it("file share failures do not leak the remote file URL", async () => {
    expect(
      (
        await workerRequest(
          "/api/files",
          jsonInit({
            name: "outward-file",
            displayName: "Outward File",
            type: "file",
            source: "remote",
            url: "https://files.example.com/secret-file.txt",
            content: "",
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/token",
          jsonInit({
            payload: { type: "file", name: "outward-file", token: "outward-file-token" },
            options: { mode: "duration", expiresUnit: "lifetime" },
          }),
        )
      ).status,
    ).toBe(200);

    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response("nope", { status: 502 }),
    );
    const shared = await download("/share/file/outward-file?token=outward-file-token");
    expect(shared.status).toBe(500);
    const body = await shared.text();
    expect(body).toContain("Internal server error");
    expect(body).not.toContain("files.example.com");
    expect(body).not.toContain("secret-file");

    const viaApi = await download("/api/file/outward-file?token=outward-file-token");
    expect(viaApi.status).toBe(500);
    expect(await viaApi.text()).not.toContain("files.example.com");
  });

  it("downloads carry a strong ETag and answer 304 on revalidation", async () => {
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "etag-src",
            name: "ETag Src",
            type: "local",
            content: "trojan://password@example.com:443#ETag%20Node",
          }),
        )
      ).status,
    ).toBe(200);

    const first = await download(`/download/source/etag-src/json/${DOWNLOAD_TOKEN}`);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(first.headers.get("cache-control")).toBe("no-store");
    await first.text();

    const revalidated = await download(`/download/source/etag-src/json/${DOWNLOAD_TOKEN}`, {
      headers: { "if-none-match": etag! },
    });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("etag")).toBe(etag);
    expect(await revalidated.text()).toBe("");

    const weak = await download(`/download/source/etag-src/json/${DOWNLOAD_TOKEN}`, {
      headers: { "if-none-match": `W/${etag}` },
    });
    expect(weak.status).toBe(304);

    const stale = await download(`/download/source/etag-src/json/${DOWNLOAD_TOKEN}`, {
      headers: {
        "if-none-match": '"0000000000000000000000000000000000000000000000000000000000000000"',
      },
    });
    expect(stale.status).toBe(200);
    expect(await stale.text()).toContain("ETag Node");
  });

  it("response transform cannot make a token download cacheable, and 304 keeps flow info", async () => {
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "transform-cache-src",
            name: "Transform Cache Src",
            type: "remote",
            url: "https://upstream.example/transform-cache",
            content: "",
            meta: { cacheTtl: 0 },
            filters: [
              {
                type: "response",
                script:
                  "$res.header['Cache-Control'] = 'public, max-age=3600'\n$res.header['X-Custom'] = 'yes'",
              },
            ],
          }),
        )
      ).status,
    ).toBe(200);
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response("trojan://password@example.com:443#Transform%20Node", {
          headers: { "subscription-userinfo": "upload=1; download=2; total=10" },
        }),
    );

    const first = await download(`/download/source/transform-cache-src/json/${DOWNLOAD_TOKEN}`);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(first.headers.get("x-custom")).toBe("yes");
    expect(first.headers.get("subscription-userinfo")).toBe("upload=1; download=2; total=10");
    const etag = first.headers.get("etag");
    await first.text();

    const revalidated = await download(
      `/download/source/transform-cache-src/json/${DOWNLOAD_TOKEN}`,
      {
        headers: { "if-none-match": etag! },
      },
    );
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get("cache-control")).toBe("no-store");
    expect(revalidated.headers.get("subscription-userinfo")).toBe("upload=1; download=2; total=10");
    expect(await revalidated.text()).toBe("");
  });

  it("file downloads also revalidate with ETag", async () => {
    expect(
      (
        await workerRequest(
          "/api/files",
          jsonInit({
            name: "etag-file",
            displayName: "ETag File",
            type: "file",
            source: "local",
            content: "etag-file-body",
          }),
        )
      ).status,
    ).toBe(200);
    const first = await download(`/api/file/etag-file?token=${DOWNLOAD_TOKEN}`);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    await first.text();
    const revalidated = await download(`/api/file/etag-file?token=${DOWNLOAD_TOKEN}`, {
      headers: { "if-none-match": etag! },
    });
    expect(revalidated.status).toBe(304);
    expect(await revalidated.text()).toBe("");
  });
});

function jsonInit(body: Record<string, unknown>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function download(path: string, init: RequestInit = {}) {
  return workerExports.default.fetch(new Request(`https://example.com${path}`, init));
}

async function workerRequest(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
  );
}
