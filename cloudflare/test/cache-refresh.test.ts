import { exports as workerExports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearCacheKeys } from "../src/lib/remote-cache";

const ADMIN_TOKEN = "test-admin-token";
const DOWNLOAD_TOKEN = "test-download-token";

describe("cache refresh completeness", () => {
  afterEach(() => vi.restoreAllMocks());

  it("clearCacheKeys caps deletes, dedupes, and reports truncation", async () => {
    const deleteMock = vi.spyOn(caches.default, "delete").mockImplementation(async () => true);
    const entries = Array.from({ length: 10 }, (_, index) => ({
      namespace: index % 2 ? "file" : "source",
      key: new Request(`https://sub-store-cache.invalid/test/${index}`),
    }));
    entries.push(entries[0]);
    const result = await clearCacheKeys(entries, 4);
    expect(result.attempted).toBe(4);
    expect(result.cleared).toBe(4);
    expect(result.skipped).toBe(6);
    expect(result.truncated).toBe(true);
    expect(deleteMock).toHaveBeenCalledTimes(4);
    expect(result.byNamespace.source.attempted).toBe(2);
    expect(result.byNamespace.file.attempted).toBe(2);
  });

  it("refresh clears subscription, file, script and flow caches", async () => {
    const counts = new Map<string, number>();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      counts.set(url, (counts.get(url) ?? 0) + 1);
      if (url.endsWith("/op.js")) {
        return new Response("function operator(proxies) { return proxies; }");
      }
      if (url.endsWith("/body.txt")) return new Response("file-body");
      if (url.endsWith("/flow")) {
        return new Response("ok", {
          headers: { "subscription-userinfo": "upload=1; download=2; total=3000" },
        });
      }
      return new Response("trojan://password@remote.example.com:443#Refresh%20Node");
    });
    try {
      // Remote subscription source.
      expect(
        (
          await workerRequest(
            "/api/sources",
            jsonInit({
              id: "refresh9-sub",
              name: "refresh9-sub",
              type: "remote",
              url: "https://refresh9.example.com/sub",
            }),
          )
        ).status,
      ).toBe(200);
      // Local source whose operator script is remote (script cache).
      expect(
        (
          await workerRequest(
            "/api/sources",
            jsonInit({
              id: "refresh9-script",
              name: "refresh9-script",
              type: "local",
              content: "trojan://password@remote.example.com:443#Script%20Node",
              filters: [
                {
                  type: "script",
                  scriptKind: "operator",
                  mode: "link",
                  content: "https://refresh9.example.com/op.js",
                },
              ],
            }),
          )
        ).status,
      ).toBe(200);
      // Flow source (flow cache; also a remote subscription).
      expect(
        (
          await workerRequest(
            "/api/sources",
            jsonInit({
              id: "refresh9-flow",
              name: "refresh9-flow",
              type: "remote",
              url: "https://refresh9.example.com/flow",
            }),
          )
        ).status,
      ).toBe(200);
      // Remote file (file cache).
      expect(
        (
          await workerRequest(
            "/api/files",
            jsonInit({
              name: "refresh9-file",
              displayName: "refresh9-file",
              type: "file",
              source: "remote",
              url: "https://refresh9.example.com/body.txt",
              content: "",
            }),
          )
        ).status,
      ).toBe(200);

      const exercise = async () => {
        expect(
          (await workerRequest(`/download/source/refresh9-sub/json/${DOWNLOAD_TOKEN}`, {}, false))
            .status,
        ).toBe(200);
        expect(
          (
            await workerRequest(
              `/download/source/refresh9-script/json/${DOWNLOAD_TOKEN}`,
              {},
              false,
            )
          ).status,
        ).toBe(200);
        expect(
          (await workerRequest(`/api/file/refresh9-file?token=${DOWNLOAD_TOKEN}`, {}, false))
            .status,
        ).toBe(200);
        expect((await workerRequest("/api/source/flow/refresh9-flow")).status).toBe(200);
      };

      await exercise();
      const afterFirst = new Map(counts);
      // Second round is fully cached: no upstream refetch anywhere.
      await exercise();
      expect(counts).toEqual(afterFirst);

      const refreshed = await workerRequest("/api/utils/refresh");
      expect(refreshed.status).toBe(200);
      const data = ((await refreshed.json()) as { data: Record<string, unknown> }).data;
      expect(data.truncated).toBe(false);
      expect(Number(data.sources)).toBeGreaterThanOrEqual(2);
      expect(Number(data.files)).toBeGreaterThanOrEqual(1);
      expect(Number(data.scripts)).toBeGreaterThanOrEqual(1);
      expect(Number(data.flow)).toBeGreaterThanOrEqual(1);
      const byNamespace = data.byNamespace as Record<
        string,
        { attempted: number; cleared: number }
      >;
      for (const namespace of ["source", "file", "script", "flow"]) {
        expect(byNamespace[namespace]?.attempted, namespace).toBeGreaterThanOrEqual(1);
        expect(byNamespace[namespace]?.cleared, namespace).toBeGreaterThanOrEqual(1);
      }

      // Every cache type refetches after the refresh.
      await exercise();
      for (const [url, count] of afterFirst) {
        expect(counts.get(url), url).toBe(count + 1);
      }
      expect(fetchMock).toHaveBeenCalled();
    } finally {
      fetchMock.mockRestore();
    }
  });
});

function jsonInit(body: Record<string, unknown>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function workerRequest(path: string, init: RequestInit = {}, includeAdmin = true) {
  const headers = new Headers(init.headers);
  if (includeAdmin) headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
  );
}
