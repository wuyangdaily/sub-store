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

const operator = (content: string): FilterRule => ({
  type: "script",
  scriptKind: "operator",
  mode: "script",
  content,
});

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
    await run(
      { type: "script", scriptKind: "operator", mode: "script", content: `$server.name = "x";` },
      input,
    );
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
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
      async () =>
        new Response(
          `function operator(proxies) { return proxies.map((p) => ({ ...p, name: $arguments.prefix + p.name })); }`,
          { status: 200 },
        ),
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
    vi.stubGlobal(
      "fetch",
      vi.fn<() => Promise<Response>>(async () => new Response("nope", { status: 404 })),
    );
    await expect(
      run({
        type: "script",
        scriptKind: "operator",
        mode: "link",
        content: "https://example.com/missing.js",
      }),
    ).rejects.toThrow(/Remote script fetch failed: 404/);
  });
});

describe("user script host-function isolation", () => {
  it("remote scripts cannot access or call waitUntil/consumeSubrequest via context", async () => {
    const waitUntil = vi.fn<() => void>();
    const consumeSubrequest = vi.fn<() => boolean>(() => true);
    vi.stubGlobal(
      "fetch",
      vi.fn<() => Promise<Response>>(
        async () =>
          new Response(
            `
        function operator(proxies, targetPlatform, context) {
          return proxies.map((p) => ({ ...p, name: [
            typeof context.waitUntil,
            typeof context.consumeSubrequest,
            Object.keys(context).sort().join(","),
            context.sourceId,
          ].join("|") }));
        }`,
            { status: 200 },
          ),
      ),
    );
    const output = await applyScriptAction(
      nodes(),
      {
        type: "script",
        scriptKind: "operator",
        mode: "link",
        content: "https://example.com/host.js",
      },
      "mihomo",
      {
        sourceId: "src-1",
        collectionId: "col-1",
        waitUntil,
        consumeSubrequest,
        budget: { remaining: 1 },
      },
    );
    expect(output[0].name).toBe("undefined|undefined|collectionId,sourceId|src-1");
    // The fetch itself may use the budget/waitUntil host-side; the
    // script must not have added calls of its own beyond that. The
    // name assertion above proves it never even saw the functions.
    expect(consumeSubrequest.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("strips function values from $arguments/$options and blocks prototype pollution via Object.assign", async () => {
    const output = await applyScriptAction(
      nodes(),
      {
        type: "script",
        scriptKind: "operator",
        mode: "script",
        arguments: { keep: "yes", hostFn: () => "leaked", nested: { alsoFn: () => 1, value: 2 } },
        options: { optFn: () => 1 },
        content: `
          function operator(proxies) {
            return proxies.map((p) => ({ ...p, name: [
              $arguments.keep, typeof $arguments.hostFn, typeof $arguments.nested.alsoFn,
              $arguments.nested.value, typeof $options.optFn,
            ].join("|") }));
          }`,
      },
      "mihomo",
      { sourceId: "test" },
    );
    expect(output[0].name).toBe("yes|undefined|undefined|2|undefined");

    await expect(
      run({
        type: "script",
        scriptKind: "operator",
        mode: "script",
        content: `Object.assign({}, JSON.parse('{"__proto__":{"polluted":1}}'));`,
      }),
    ).rejects.toThrow(/__proto__/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("cannot mutate shared host built-ins for later requests", async () => {
    await expect(
      run({
        type: "script",
        scriptKind: "operator",
        mode: "script",
        content: `Math.floor = () => 0;`,
      }),
    ).rejects.toThrow(/read only|Cannot assign|not extensible|frozen/i);
    await expect(
      run({
        type: "script",
        scriptKind: "operator",
        mode: "script",
        content: `Object.assign(JSON, { parse: () => ({}) });`,
      }),
    ).rejects.toThrow(/read only|Cannot assign|not extensible|frozen/i);
    expect(Math.floor(1.9)).toBe(1);
    expect(JSON.parse('{"a":1}')).toEqual({ a: 1 });
  });
});

describe("user script native-operation DoS caps", () => {
  it("caps String.repeat/padStart/concat doubling, including destructured and .call forms", async () => {
    await expect(run(operator(`$server.name = "x".repeat(2_000_000);`))).rejects.toThrow(
      /String\.repeat/,
    );
    await expect(
      run(operator(`const r = "x".repeat; $server.name = r.call("y", 2_000_000);`)),
    ).rejects.toThrow(/String\.repeat/);
    await expect(run(operator(`$server.name = "".padStart(2_000_000, "x");`))).rejects.toThrow(
      /padStart/,
    );
    await expect(
      run(operator(`let s = "x".repeat(600_000); s += s; $server.name = s;`)),
    ).rejects.toThrow(/string/);
    await expect(
      run(operator(`$server.name = "a".repeat(500_000).concat("b".repeat(600_000));`)),
    ).rejects.toThrow(/concat/);
    // Under the cap still works.
    const output = await run(operator(`$server.name = "x".repeat(100);`));
    expect(output[0].name).toHaveLength(100);
  });

  it("caps join, Array construction/from, spread and JSON.stringify expansion", async () => {
    await expect(
      run(
        operator(`
      const big = "x".repeat(100_000);
      $server.name = [big, big, big, big, big, big, big, big, big, big, big].join("");
    `),
      ),
    ).rejects.toThrow(/join/);
    await expect(
      run(operator(`const a = new Array(200_000); $server.name = String(a.length);`)),
    ).rejects.toThrow(/Array constructor/);
    await expect(
      run(operator(`const a = Array.from({ length: 200_000 }); $server.name = String(a.length);`)),
    ).rejects.toThrow(/Array\.from/);
    await expect(
      run(operator(`const a = [..."x".repeat(200_000)]; $server.name = String(a.length);`)),
    ).rejects.toThrow(/spread/);
    await expect(
      run(
        operator(`
      const big = "x".repeat(600_000);
      $server.name = JSON.stringify([big, big]);
    `),
      ),
    ).rejects.toThrow(/JSON\.stringify/);
    await expect(
      run({
        ...operator(`$server.name = ProxyUtils.Base64.encode($arguments.big);`),
        arguments: { big: "x".repeat(1_100_000) },
      }),
    ).rejects.toThrow(/Base64\.encode/);
  });

  it("rejects catastrophic regex shapes in literals, RegExp() and string-pattern methods", async () => {
    await expect(run(operator(`return /(a+)+$/.test($server.name);`))).rejects.toThrow(
      /catastrophic regex/,
    );
    await expect(
      run(operator(`const re = new RegExp("(a|aa)+$"); return re.test($server.name);`)),
    ).rejects.toThrow(/catastrophic regex/);
    await expect(
      run(operator(`const re = RegExp(".*.*x"); return re.test($server.name);`)),
    ).rejects.toThrow(/catastrophic regex/);
    await expect(
      run(operator(`$server.name = $server.name.match("([a-z]+)*$")[0];`)),
    ).rejects.toThrow(/catastrophic regex/);
    await expect(
      run(operator(`const re = new RegExp("a".repeat(3_000)); return re.test($server.name);`)),
    ).rejects.toThrow(/regex pattern/);
    await expect(
      run(
        operator(`
      const long = "a".repeat(200_000);
      return /a+$/.test(long);
    `),
      ),
    ).rejects.toThrow(/regex input/);
    // Ordinary patterns still work, including quantified groups
    // without inner quantifiers and optional inner quantifiers.
    const output = await run({
      type: "script",
      scriptKind: "filter",
      mode: "script",
      content: `return /^(HK|US) \\d+$/.test($server.name) || /(\\d+)?$/.test($server.name);`,
    });
    expect(output.map((p) => p.name)).toEqual(["HK 01", "US 02", "JP 03"]);
  });

  it("caps operator output field, node and total sizes", async () => {
    await expect(run(operator(`$server.name = "x".repeat(70_000);`))).rejects.toThrow(
      /field size limit/,
    );
    await expect(
      run(
        operator(`
      function operator(proxies) {
        return proxies.map((p) => ({ ...p, name: "ok", blob: "x".repeat(60_000), blob2: "y".repeat(60_000), blob3: "z".repeat(60_000), blob4: "w".repeat(60_000), blob5: "v".repeat(60_000) }));
      }
    `),
      ),
    ).rejects.toThrow(/serialized size limit/);
    await expect(run(operator(`$server.extra = () => 1;`))).rejects.toThrow(/invalid node/);
    // A large-but-legal field passes.
    const output = await run(operator(`$server.remark = "x".repeat(10_000);`));
    expect(String(output[0].remark)).toHaveLength(10_000);
  });
});

describe("user script sandbox limits", () => {
  it("rejects unsupported syntax with an explicit limitation error", async () => {
    await expect(
      run({ type: "script", scriptKind: "operator", mode: "script", content: `class X {}` }),
    ).rejects.toThrow(/Unsupported script feature: class/);
    await expect(
      run({
        type: "script",
        scriptKind: "operator",
        mode: "script",
        content: `function operator(p) { return eval("p"); }`,
      }),
    ).rejects.toThrow(/Unsupported script feature: eval/);
    await expect(
      run({
        type: "script",
        scriptKind: "operator",
        mode: "script",
        content: `function operator(p) { return p.map((x) => x.constructor); }`,
      }),
    ).rejects.toThrow(/Unsupported script feature: access to 'constructor'/);
    await expect(
      run({
        type: "script",
        scriptKind: "operator",
        mode: "script",
        content: `async function operator(p) { await produceArtifact({}); return p; }`,
      }),
    ).rejects.toThrow(/produceArtifact/);
  });

  it("stops infinite loops at the step budget", async () => {
    await expect(
      run({ type: "script", scriptKind: "operator", mode: "script", content: `while (true) {}` }),
    ).rejects.toThrow(/step execution budget/);
  });

  it("validates user script actions", () => {
    expect(
      validateScriptActions([
        { type: "script", scriptKind: "operator", mode: "script", content: "$server.udp = true;" },
      ]),
    ).toBeUndefined();
    expect(
      validateScriptActions([
        { type: "script", scriptKind: "operator", mode: "link", content: "ftp://example.com/s.js" },
      ]),
    ).toMatch(/http or https/);
    expect(
      validateScriptActions([
        { type: "script", scriptKind: "operator", mode: "script", content: " " },
      ]),
    ).toMatch(/requires script content/);
    expect(validateScriptActions([{ type: "script", scriptId: "missing" }])).toMatch(
      /Unknown script/,
    );
  });
});
