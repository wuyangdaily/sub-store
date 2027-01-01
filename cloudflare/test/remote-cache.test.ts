import { env, exports as workerExports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyScriptAction } from "../src/lib/scripts";
import { generateFileContent } from "../src/lib/files";
import type { ProxyNode } from "../src/types";

const ADMIN_TOKEN = "test-admin-token";
const DOWNLOAD_TOKEN = "test-download-token";
const NODE: ProxyNode = { name: "Node", type: "trojan", server: "example.com", port: 443 };

describe("remote file and script cache", () => {
  afterEach(() => vi.restoreAllMocks());

  it("caches remote file bodies and honors #noCache", async () => {
    let version = 0;
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(`file-v${++version}`));
    await createRemoteFile("cache-file", "https://cache-file.example.com/body.txt");

    expect(await downloadFile("cache-file")).toBe("file-v1");
    expect(await downloadFile("cache-file")).toBe("file-v1");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await createRemoteFile("cache-file-nocache", "https://cache-file.example.com/body.txt#noCache");
    expect(await downloadFile("cache-file-nocache")).toBe("file-v2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("caps remote file URL rows and combined size", async () => {
    const many = Array.from({ length: 9 }, (_, i) => `https://rows.example.com/${i}.txt`).join(
      "\n",
    );
    await createRemoteFile("cache-file-rows", many);
    const rows = await workerRequest(
      `/api/file/cache-file-rows?token=${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(rows.status).toBe(500);
    expect(await rows.text()).toContain("8 URL limit");

    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response("x".repeat(1500 * 1024)),
    );
    const big = Array.from(
      { length: 6 },
      (_, i) => `https://big.example.com/${i}.txt#noCache`,
    ).join("\n");
    await createRemoteFile("cache-file-big", big);
    const combined = await workerRequest(
      `/api/file/cache-file-big?token=${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(combined.status).toBe(500);
    expect(await combined.text()).toContain("combined limit");
  });

  it("caches remote scripts and honors #noCache", async () => {
    let version = 0;
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async () =>
          new Response(
            `function operator(proxies) { return proxies.map((p) => ({ ...p, name: "v${++version}-" + p.name })); }`,
          ),
      );
    expect((await runScript("https://cache-script.example.com/op.js"))[0].name).toBe("v1-Node");
    expect((await runScript("https://cache-script.example.com/op.js"))[0].name).toBe("v1-Node");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await runScript("https://cache-script.example.com/op.js#x=1#noCache"))[0].name).toBe(
      "v2-Node",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("serves stale remote script on upstream failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(
        async () =>
          new Response(
            `function operator(proxies) { return proxies.map((p) => ({ ...p, name: "stale-" + p.name })); }`,
          ),
      )
      .mockImplementation(async () => new Response("nope", { status: 502 }));
    const content = "https://stale-script.example.com/op.js#cacheTtl=1";
    expect((await runScript(content))[0].name).toBe("stale-Node");
    const realNow = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(realNow + 5000);
    expect((await runScript(content))[0].name).toBe("stale-Node");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const logs = warn.mock.calls.map((call) => String(call[0]));
    const entry = logs
      .map((line) => JSON.parse(line))
      .find((item) => item.scope === "remote-script-stale");
    expect(entry?.host).toBe("stale-script.example.com");
    expect(logs.join("\n")).not.toContain("/op.js");
  });
  it("negative-caches remote file failures; #noCache bypasses and success clears", async () => {
    let down = true;
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        down ? new Response("nope", { status: 502 }) : new Response("recovered"),
      );
    await createRemoteFile("neg-file", "https://neg-file.example.com/body.txt");
    const first = await workerRequest(`/api/file/neg-file?token=${DOWNLOAD_TOKEN}`, {}, false);
    expect(first.status).toBe(500);
    const second = await workerRequest(`/api/file/neg-file?token=${DOWNLOAD_TOKEN}`, {}, false);
    expect(second.status).toBe(500);
    expect(await second.text()).toContain("502");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await createRemoteFile("neg-file-nocache", "https://neg-file.example.com/body.txt#noCache");
    const bypass = await workerRequest(
      `/api/file/neg-file-nocache?token=${DOWNLOAD_TOKEN}`,
      {},
      false,
    );
    expect(bypass.status).toBe(500);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    down = false;
    expect(await downloadFile("neg-file-nocache")).toBe("recovered");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // Negative entry cleared and positive entry stored by the bypass.
    expect(await downloadFile("neg-file")).toBe("recovered");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("serves stale remote file from the negative entry without refetching", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(async () => new Response("stale-file-body"))
      .mockImplementation(async () => new Response("nope", { status: 502 }));
    await createRemoteFile("neg-stale-file", "https://neg-stale.example.com/body.txt#cacheTtl=1");
    expect(await downloadFile("neg-stale-file")).toBe("stale-file-body");
    const realNow = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(realNow + 5000);
    expect(await downloadFile("neg-stale-file")).toBe("stale-file-body");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await downloadFile("neg-stale-file")).toBe("stale-file-body");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("negative-caches remote script failures and stale script wins", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("nope", { status: 502 }));
    await expect(runScript("https://neg-script.example.com/op.js")).rejects.toThrow("502");
    await expect(runScript("https://neg-script.example.com/op.js")).rejects.toThrow("502");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(runScript("https://neg-script.example.com/op.js#x=1#noCache")).rejects.toThrow(
      "502",
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("writes the script cache via waitUntil instead of blocking on it", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(`function operator(proxies) { return proxies; }`),
    );
    let releasePut: (() => void) | undefined;
    const putMock = vi.spyOn(caches.default, "put").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releasePut = resolve;
        }),
    );
    const pending: Promise<unknown>[] = [];
    const result = await runScript("https://waituntil-script.example.com/op.js", {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    });
    expect(result[0].name).toBe("Node");
    expect(putMock).toHaveBeenCalledTimes(1);
    expect(pending).toHaveLength(1);
    releasePut?.();
    await pending[0];
  });

  it("fetches remote file URLs concurrently and joins them in line order", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      const index = Number(url.split("/").pop());
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Later lines finish first; the join must still follow line order.
      await new Promise((resolve) => setTimeout(resolve, (3 - index) * 20));
      inFlight -= 1;
      return new Response(`part-${index}`);
    });
    const urls = [0, 1, 2]
      .map((index) => `https://multi-file.example.com/${index}#noCache`)
      .join("\n");
    await createRemoteFile("multi-file", urls);
    expect(await downloadFile("multi-file")).toBe("part-0\npart-1\npart-2");
    expect(maxInFlight).toBeGreaterThan(1);
  });

  it("keeps successful parts with ignoreFailedRemoteFile and allows duplicate internal references", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      return url.includes("bad")
        ? new Response("nope", { status: 502 })
        : new Response("good-part");
    });
    await createRemoteFile(
      "multi-ignore",
      "https://multi-ignore.example.com/bad#noCache\nhttps://multi-ignore.example.com/good#noCache",
      { ignoreFailedRemoteFile: "enabled" },
    );
    expect(await downloadFile("multi-ignore")).toBe("good-part");
    const logs = warn.mock.calls.map((call) => String(call[0]));
    const entry = logs
      .map((line) => JSON.parse(line))
      .find((item) => item.scope === "remote-file-ignore-failed");
    expect(entry?.host).toBe("multi-ignore.example.com");
    expect(logs.join("\n")).not.toContain("/bad");

    const inner = await workerRequest("/api/files", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "multi-inner",
        displayName: "multi-inner",
        type: "file",
        source: "local",
        content: "inner-body",
      }),
    });
    expect(inner.status).toBe(200);
    await createRemoteFile("multi-dup", "/api/file/multi-inner\n/api/file/multi-inner");
    expect(await downloadFile("multi-dup")).toBe("inner-body\ninner-body");
  });

  it("does not let ignoreFailedRemoteFile swallow budget exhaustion", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("part"));
    await expect(
      generateFileContent(
        env,
        {
          name: "multi-budget",
          displayName: "multi-budget",
          type: "file",
          source: "remote",
          sourceType: "",
          sourceName: "",
          mode: "config",
          url: [0, 1, 2]
            .map((index) => `https://multi-budget.example.com/${index}#noCache`)
            .join("\n"),
          content: "",
          process: [],
          meta: { ignoreFailedRemoteFile: "enabled" },
          createdAt: 0,
          updatedAt: 0,
        },
        {
          requestUrl: new URL("https://example.com/api/file/multi-budget"),
          budget: { limit: 2, used: 0 },
        },
      ),
    ).rejects.toThrow("Subrequest budget exhausted (2)");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

function runScript(content: string, context: Record<string, unknown> = {}) {
  return applyScriptAction(
    [NODE],
    {
      type: "script",
      scriptKind: "operator",
      mode: "link",
      content,
    },
    "json",
    context,
  );
}

async function createRemoteFile(name: string, url: string, meta: Record<string, unknown> = {}) {
  const response = await workerRequest("/api/files", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name,
      displayName: name,
      type: "file",
      source: "remote",
      url,
      content: "",
      meta,
    }),
  });
  expect(response.status).toBe(200);
}

async function downloadFile(name: string) {
  const response = await workerRequest(`/api/file/${name}?token=${DOWNLOAD_TOKEN}`, {}, false);
  expect(response.status).toBe(200);
  return response.text();
}

async function workerRequest(path: string, init: RequestInit = {}, includeAdmin = true) {
  const headers = new Headers(init.headers);
  if (includeAdmin) headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
  );
}
