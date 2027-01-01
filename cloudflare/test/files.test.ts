import { exports as workerExports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

const ADMIN_TOKEN = "test-admin-token";
const DOWNLOAD_TOKEN = "test-download-token";

describe("managed files", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates, lists, edits, renames, sorts and exports files", async () => {
    const create = await workerRequest(
      "/api/files",
      jsonInit({
        name: "b9-plain",
        displayName: "Plain File",
        type: "file",
        source: "local",
        content: "hello file\n",
        tag: ["b9"],
        remark: "note",
      }),
    );
    expect(create.status).toBe(200);
    const created = getPath(await jsonObject(create), "data") as Record<string, unknown>;
    expect(created.name).toBe("b9-plain");
    expect(created["display-name"]).toBe("Plain File");
    expect(created.tag).toEqual(["b9"]);

    const duplicate = await workerRequest(
      "/api/files",
      jsonInit({
        name: "b9-plain",
        type: "file",
        source: "local",
        content: "x",
      }),
    );
    expect(duplicate.status).toBe(409);

    const invalid = await workerRequest(
      "/api/files",
      jsonInit({
        name: "bad/name",
        type: "file",
        source: "local",
        content: "x",
      }),
    );
    expect(invalid.status).toBe(400);

    await workerRequest(
      "/api/files",
      jsonInit({
        name: "b9-second",
        type: "file",
        source: "local",
        content: "second",
      }),
    );

    const whole = await workerRequest("/api/wholeFiles");
    const files = getPath(await jsonObject(whole), "data") as Record<string, unknown>[];
    const plain = files.find((file) => file.name === "b9-plain");
    expect(plain?.content).toBe("hello file\n");
    expect(plain?.process).toEqual([]);

    const edit = await workerRequest("/api/file/b9-plain", {
      ...jsonInit({
        name: "b9-renamed",
        displayName: "Renamed",
        type: "file",
        source: "local",
        content: "edited\n",
      }),
      method: "PATCH",
    });
    expect(edit.status).toBe(200);
    expect((await workerRequest("/api/wholeFile/b9-plain")).status).toBe(404);
    const renamed = getPath(
      await jsonObject(await workerRequest("/api/wholeFile/b9-renamed")),
      "data",
    ) as Record<string, unknown>;
    expect(renamed.content).toBe("edited\n");
    expect(renamed.remark).toBe("note");

    const sort = await workerRequest("/api/sort/files", jsonInit(["b9-second", "b9-renamed"]));
    expect(sort.status).toBe(200);
    const sorted = getPath(await jsonObject(sort), "data") as Record<string, unknown>[];
    const names = sorted
      .map((file) => file.name)
      .filter((name) => name === "b9-second" || name === "b9-renamed");
    expect(names).toEqual(["b9-second", "b9-renamed"]);

    const exported = await workerRequest("/api/wholeFile/b9-renamed?raw=1");
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-disposition")).toContain("sub-store_file_b9-renamed.json");
    expect((await jsonObject(exported)).content).toBe("edited\n");
  });

  it("downloads generated content only with download or admin token", async () => {
    await workerRequest(
      "/api/files",
      jsonInit({
        name: "b9-download",
        displayName: "Download Me",
        type: "file",
        source: "local",
        content: "secret content",
        download: true,
      }),
    );

    const anonymous = await workerRequest("/api/file/b9-download", {}, false);
    expect(anonymous.status).toBe(403);

    const wrong = await workerRequest("/api/file/b9-download?token=nope", {}, false);
    expect(wrong.status).toBe(403);

    const viaToken = await workerRequest(
      `/api/file/b9-download?token=${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(viaToken.status).toBe(200);
    expect(await viaToken.text()).toBe("secret content");
    expect(viaToken.headers.get("content-disposition")).toContain("Download%20Me");

    const viaAdmin = await workerRequest("/api/file/b9-download");
    expect(viaAdmin.status).toBe(200);
    expect(await viaAdmin.text()).toBe("secret content");

    const link = await workerRequest("/api/link/file/b9-download");
    expect(link.status).toBe(200);
    const url = String(getPath(await jsonObject(link), "data", "url"));
    expect(url).toBe(`https://example.com/api/file/b9-download?token=${DOWNLOAD_TOKEN}`);

    const missing = await workerRequest(`/api/file/b9-missing?token=${DOWNLOAD_TOKEN}`, {}, false);
    expect(missing.status).toBe(404);
  });

  it("generates mihomo config from a subscription and adds nodes from another", async () => {
    await createSource("b9-main-source", "trojan://password@main.example.com:443#Main%20Node");
    await createSource("b9-extra-source", "trojan://password@extra.example.com:443#Extra%20Node");

    const create = await workerRequest(
      "/api/files",
      jsonInit({
        name: "b9-mihomo",
        type: "mihomoConfig",
        sourceType: "subscription",
        sourceName: "b9-main-source",
        process: [
          {
            id: "add-1",
            type: "Add Proxies From Subscription Operator",
            args: { sourceType: "subscription", sourceName: "b9-extra-source", position: "back" },
          },
        ],
      }),
    );
    expect(create.status).toBe(200);

    const download = await workerRequest(`/api/file/b9-mihomo?token=${DOWNLOAD_TOKEN}`, {}, false);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toContain("text/yaml");
    const body = await download.text();
    expect(body).toContain("Main Node");
    expect(body).toContain("Extra Node");
    expect(body.indexOf("Main Node")).toBeLessThan(body.indexOf("Extra Node"));
  });

  it("adds nodes to a local mihomo config with front/replace positions", async () => {
    await createSource("b9-front-source", "trojan://password@front.example.com:443#Front%20Node");
    const localConfig = [
      "mixed-port: 7890",
      "proxies:",
      "  - name: Local Node",
      "    type: direct",
      "",
    ].join("\n");

    const preview = await workerRequest(
      "/api/preview/file",
      jsonInit({
        name: "b9-local-mihomo",
        type: "mihomoConfig",
        sourceType: "local",
        mode: "config",
        content: localConfig,
        process: [
          {
            id: "add-front",
            type: "Add Proxies From Subscription Operator",
            args: { sourceType: "subscription", sourceName: "b9-front-source", position: "front" },
          },
        ],
      }),
    );
    expect(preview.status).toBe(200);
    const processed = String(getPath(await jsonObject(preview), "data", "processed"));
    expect(processed).toContain("mixed-port: 7890");
    expect(processed.indexOf("Front Node")).toBeLessThan(processed.indexOf("Local Node"));

    const replaced = await workerRequest(
      "/api/preview/file",
      jsonInit({
        name: "b9-local-mihomo",
        type: "mihomoConfig",
        sourceType: "local",
        mode: "config",
        content: localConfig,
        process: [
          {
            id: "add-replace",
            type: "Add Proxies From Subscription Operator",
            args: {
              sourceType: "subscription",
              sourceName: "b9-front-source",
              position: "replace",
            },
          },
        ],
      }),
    );
    const replacedBody = String(getPath(await jsonObject(replaced), "data", "processed"));
    expect(replacedBody).toContain("Front Node");
    expect(replacedBody).not.toContain("Local Node");
  });

  it("fetches remote file content and resolves internal file references", async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === "https://files.example.com/remote.txt") {
        return new Response("remote body", { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await workerRequest(
      "/api/files",
      jsonInit({
        name: "b9-remote",
        type: "file",
        source: "remote",
        url: "https://files.example.com/remote.txt",
      }),
    );
    const remote = await workerRequest(`/api/file/b9-remote?token=${DOWNLOAD_TOKEN}`, {}, false);
    expect(remote.status).toBe(200);
    expect(await remote.text()).toBe("remote body");

    await workerRequest(
      "/api/files",
      jsonInit({
        name: "b9-internal-ref",
        type: "file",
        source: "remote",
        url: "/api/file/b9-remote",
      }),
    );
    const internal = await workerRequest(
      `/api/file/b9-internal-ref?token=${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(internal.status).toBe(200);
    expect(await internal.text()).toBe("remote body");
  });

  it("rejects unsupported script actions instead of skipping them", async () => {
    const preview = await workerRequest(
      "/api/preview/file",
      jsonInit({
        name: "b9-scripted",
        type: "file",
        source: "local",
        content: "x",
        process: [{ id: "s1", type: "Script Operator", args: { content: "1", mode: "link" } }],
      }),
    );
    expect(preview.status).toBe(400);
    expect(String(getPath(await jsonObject(preview), "error", "message"))).toContain(
      "not supported",
    );
  });

  it("deletes files into the recycle bin and restores them", async () => {
    await workerRequest(
      "/api/files",
      jsonInit({
        name: "b9-recycled",
        type: "file",
        source: "local",
        content: "recycle me",
      }),
    );

    const deleted = await workerRequest("/api/file/b9-recycled", { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect((await workerRequest("/api/wholeFile/b9-recycled")).status).toBe(404);

    const entries = getPath(
      await jsonObject(await workerRequest("/api/recycle-bin")),
      "data",
    ) as Record<string, unknown>[];
    const entry = entries.find((item) => item.resourceId === "b9-recycled");
    expect(entry?.resourceType).toBe("file");

    const restored = await workerRequest(`/api/recycle-bin/${entry?.id}/restore`, {
      method: "POST",
    });
    expect(restored.status).toBe(200);
    const file = getPath(
      await jsonObject(await workerRequest("/api/wholeFile/b9-recycled")),
      "data",
    ) as Record<string, unknown>;
    expect(file.content).toBe("recycle me");

    const permanent = await workerRequest("/api/file/b9-recycled?mode=permanent", {
      method: "DELETE",
    });
    expect(permanent.status).toBe(200);
    const after = getPath(
      await jsonObject(await workerRequest("/api/recycle-bin")),
      "data",
    ) as Record<string, unknown>[];
    expect(after.some((item) => item.resourceId === "b9-recycled")).toBe(false);
  });
});

async function createSource(id: string, content: string) {
  const response = await workerRequest(
    "/api/sources",
    jsonInit({
      id,
      name: id,
      type: "local",
      content,
      url: "",
      meta: {},
      enabled: true,
    }),
  );
  expect([200, 409]).toContain(response.status);
}

function jsonInit(body: unknown): RequestInit {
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
