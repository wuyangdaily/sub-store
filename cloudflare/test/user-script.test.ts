import { afterEach, describe, expect, it, vi } from "vitest";
import { applyScriptAction, parseScriptLink, validateScriptActions } from "../src/lib/scripts";
import type { FilterRule, ProxyNode } from "../src/types";

const nodes = (): ProxyNode[] => [
  { name: "HK 01", type: "ss", server: "hk.example.com", port: 443 },
  { name: "US 02", type: "ss", server: "us.example.com", port: 80 },
  { name: "JP 03", type: "vmess", server: "jp.example.com", port: 443 },
];

const run = (filter: FilterRule, proxies = nodes()) =>
  applyScriptAction(proxies, filter, "mihomo", { sourceId: "test" });

afterEach(() => vi.unstubAllGlobals());

describe("user Script Operator (local content)", () => {
  it("runs an async operator function with $arguments and regex rename/filter", async () => {
    const output = await run({
      type: "script",
      scriptKind: "operator",
      mode: "script",
      arguments: { prefix: "P", keep: "HK|JP" },
      content: `
        async function operator(proxies, targetPlatform) {
          const re = new RegExp($arguments.keep);
          return proxies
            .filter((p) => re.test(p.name))
            .map((p) => ({ ...p, name: $arguments.prefix + "-" + p.name.replace(/\\s+/g, "_"), udp: true }));
        }`,
    });
    expect(output.map((p) => p.name)).toEqual(["P-HK_01", "P-JP_03"]);
    expect(output[0].udp).toBe(true);
  });

  it("runs the $server shortcut form", async () => {
    const output = await run({
      type: "script",
      scriptKind: "operator",
      mode: "script",
      content: `$server.name = "prefix-" + $server.name; $server.ecn = true; $server["test-url"] = "http://1.0.0.1/generate_204";`,
    });
    expect(output.map((p) => p.name)).toEqual(["prefix-HK 01", "prefix-US 02", "prefix-JP 03"]);
    expect(output[0].ecn).toBe(true);
  });

  it("supports destructuring, template literals, loops, sort and ProxyUtils", async () => {
    const output = await run({
      type: "script",
      scriptKind: "operator",
      mode: "script",
      content: `
        function operator(proxies) {
          const out = [];
          for (const p of proxies) {
            const { name, ...rest } = p;
            out.push({ name: \`\${name} \${ProxyUtils.isIPv4(p.server) ? "ip" : "host"}\`, ...rest });
          }
          return out.sort((a, b) => b.name.localeCompare(a.name));
        }`,
    });
    expect(output.map((p) => p.name)).toEqual(["US 02 host", "JP 03 host", "HK 01 host"]);
  });

  it("does not mutate the caller's nodes", async () => {
    const input = nodes();
    await run({ type: "script", scriptKind: "operator", mode: "script", content: `$server.name = "x";` }, input);
    expect(input[0].name).toBe("HK 01");
  });
});

describe("user Script Filter (local content)", () => {
  it("runs a filter function returning booleans", async () => {
    const output = await run({
      type: "script",
      scriptKind: "filter",
      mode: "script",
      content: `async function filter(proxies) { return proxies.map((p) => /HK|JP/.test(p.name)); }`,
    });
    expect(output.map((p) => p.name)).toEqual(["HK 01", "JP 03"]);
  });

  it("runs the shortcut return form with $arguments", async () => {
    const output = await run({
      type: "script",
      scriptKind: "filter",
      mode: "script",
      arguments: { port: 443 },
      content: `return Number($server.port) === $arguments.port && $substore.env === "Cloudflare";`,
    });
    expect(output.map((p) => p.name)).toEqual(["HK 01", "JP 03"]);
  });
});

describe("user script link mode", () => {
  it("parses official link arguments and noCache flag", () => {
    expect(parseScriptLink("https://example.com/s.js#prefix=HK&flag#noCache")).toEqual({
      url: "https://example.com/s.js",
      arguments: { prefix: "HK", flag: true },
      noCache: true,
    });
  });

  it("fetches the remote script and merges link arguments", async () => {
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(async () =>
      new Response(`function operator(proxies) { return proxies.map((p) => ({ ...p, name: $arguments.prefix + p.name })); }`, { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const output = await run({
      type: "script",
      scriptKind: "operator",
      mode: "link",
      content: "https://example.com/rename.js#prefix=%5BHK%5D%20",
    });
    expect(fetchMock).toHaveBeenCalledWith("https://example.com/rename.js", expect.anything());
    expect(output[0].name).toBe("[HK] HK 01");
  });

  it("fails explicitly when the remote script cannot be fetched", async () => {
    vi.stubGlobal("fetch", vi.fn<() => Promise<Response>>(async () => new Response("nope", { status: 404 })));
    await expect(
      run({ type: "script", scriptKind: "operator", mode: "link", content: "https://example.com/missing.js" }),
    ).rejects.toThrow(/Remote script fetch failed: 404/);
  });
});

describe("user script sandbox limits", () => {
  it("rejects unsupported syntax with an explicit limitation error", async () => {
    await expect(
      run({ type: "script", scriptKind: "operator", mode: "script", content: `class X {}` }),
    ).rejects.toThrow(/Unsupported script feature: class/);
    await expect(
      run({ type: "script", scriptKind: "operator", mode: "script", content: `function operator(p) { return eval("p"); }` }),
    ).rejects.toThrow(/Unsupported script feature: eval/);
    await expect(
      run({ type: "script", scriptKind: "operator", mode: "script", content: `function operator(p) { return p.map((x) => x.constructor); }` }),
    ).rejects.toThrow(/Unsupported script feature: access to 'constructor'/);
    await expect(
      run({ type: "script", scriptKind: "operator", mode: "script", content: `async function operator(p) { await produceArtifact({}); return p; }` }),
    ).rejects.toThrow(/produceArtifact/);
  });

  it("stops infinite loops at the step budget", async () => {
    await expect(
      run({ type: "script", scriptKind: "operator", mode: "script", content: `while (true) {}` }),
    ).rejects.toThrow(/step execution budget/);
  });

  it("validates user script actions", () => {
    expect(validateScriptActions([{ type: "script", scriptKind: "operator", mode: "script", content: "$server.udp = true;" }])).toBeUndefined();
    expect(validateScriptActions([{ type: "script", scriptKind: "operator", mode: "link", content: "ftp://example.com/s.js" }])).toMatch(/http or https/);
    expect(validateScriptActions([{ type: "script", scriptKind: "operator", mode: "script", content: " " }])).toMatch(/requires script content/);
    expect(validateScriptActions([{ type: "script", scriptId: "missing" }])).toMatch(/Unknown script/);
  });
});
