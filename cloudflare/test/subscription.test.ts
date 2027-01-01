import { afterEach, describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  ACL4SSR_NO_EMOJI_TEMPLATE,
  ACL4SSR_TEMPLATE,
  LOYALSOLDIER_WHITELIST_TEMPLATE,
} from "../src/lib/defaults";
import { MAX_REMOTE_SOURCE_RESPONSE_BYTES, MAX_REMOTE_SOURCE_URLS } from "../src/lib/limits";
import { readResponseText } from "../src/lib/read";
import {
  buildSubscription,
  buildSubscriptionResult,
  convertSubscriptionContent,
  normalizeTargetAlias,
  validateSubscriptionContent,
} from "../src/lib/subscription";

const remoteSource = (id: string, host: string, enabled = true) => ({
  id,
  name: id,
  type: "remote" as const,
  url: `https://${host}/sub`,
  content: "",
  enabled,
});

const stripComments = (text: string) =>
  text
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .join("\n");

describe("subscription parsing and limits", () => {
  afterEach(() => vi.restoreAllMocks());

  it("normalizes target aliases and parses URI subscriptions", () => {
    expect(normalizeTargetAlias("clash-meta")).toBe("mihomo");
    expect(normalizeTargetAlias("singbox")).toBe("sing-box");
    expect(normalizeTargetAlias("surge-mac")).toBe("surge-mac");
    const nodes = validateSubscriptionContent(
      "vless://00000000-0000-4000-8000-000000000002@example.com:443?security=tls#Parsed%20Node",
    );
    expect(nodes).toHaveLength(1);
    expect(nodes[0].name).toBe("Parsed Node");
  });

  it("renders every advertised target", async () => {
    const targets = [
      "mihomo",
      "stash",
      "surge",
      "surge-mac",
      "surfboard",
      "loon",
      "egern",
      "shadowrocket",
      "qx",
      "sing-box",
      "v2ray",
      "uri",
      "json",
    ] as const;
    for (const target of targets) {
      const output = await buildSubscription({
        source: {
          id: "target-smoke",
          name: "Target Smoke",
          type: "local",
          url: "",
          content: "trojan://password@example.com:443?sni=example.com#Target%20Node",
        },
        sources: [],
        requestUrl: new URL(`https://example.com/download/source/target-smoke/${target}`),
        target,
      });
      expect(output.length, `${target} output`).toBeGreaterThan(0);
    }
  });

  it("parses JSON5 and converts Surge Mac-only node types", async () => {
    const json5 = `{
      // compatible comment
      proxies: [
        { name: 'Snell Node', type: 'snell', server: 'example.com', port: 443, psk: 'secret', },
      ],
    }`;
    expect(validateSubscriptionContent(json5)).toHaveLength(1);
    const converted = await convertSubscriptionContent({ content: json5, target: "surge-mac" });
    expect(converted.content).toContain("Snell Node=snell,example.com,443");
    expect(converted.emitted).toBe(1);
  });

  it("captures allowlisted remote response metadata", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("trojan://password@example.com:443#Remote%20Node", {
        headers: {
          "subscription-userinfo": "upload=1; download=2; total=10",
          "profile-web-page-url": "https://example.com/dashboard",
          "profile-update-interval": "12",
        },
      }),
    );
    const result = await buildSubscriptionResult({
      source: {
        id: "remote-meta",
        name: "Remote Meta",
        type: "remote",
        url: "https://example.com/sub",
        content: "",
      },
      sources: [],
      requestUrl: new URL("https://example.com/download/source/remote-meta/json"),
      target: "json",
      settings: { remoteCacheTtl: 0 },
    });
    expect(result.metadata.subscriptionUserinfo).toContain("total=10");
    expect(result.metadata.profileWebPageUrl).toBe("https://example.com/dashboard");
    expect(result.metadata.profileUpdateInterval).toBe("12");
  });

  it("uses a hashed Cache API key for repeat remote fetches", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("trojan://password@cache.example.com:443#Cached%20Node", {
        headers: { etag: '"cache-v1"' },
      }),
    );
    const options = {
      source: {
        id: "remote-cache",
        name: "Remote Cache",
        type: "remote" as const,
        url: "https://private.example/sub?token=secret-value",
        content: "",
      },
      sources: [],
      requestUrl: new URL("https://example.com/download/source/remote-cache/json"),
      target: "json" as const,
      settings: { remoteCacheTtl: 300 },
    };
    await buildSubscriptionResult(options);
    const cached = await buildSubscriptionResult(options);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(cached.metadata.cacheStatus).toBe("hit");
  });

  it("rejects prototype-polluting field paths in rename/delete-field actions", async () => {
    const content = "trojan://password@example.com:443#Path%20Node";
    for (const field of [
      "__proto__.polluted",
      "constructor.prototype.polluted",
      "a.__proto__",
      "prototype",
      "name.constructor",
    ]) {
      await expect(
        convertSubscriptionContent({
          content,
          target: "json",
          filters: [{ type: "rename", field, pattern: "Path", replacement: "polluted" }],
        }),
      ).rejects.toThrow(/Invalid field path/);
      await expect(
        convertSubscriptionContent({
          content,
          target: "json",
          filters: [{ type: "delete-field", field, pattern: "Path" }],
        }),
      ).rejects.toThrow(/Invalid field path/);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // Ordinary nested paths still work.
    const output = await convertSubscriptionContent({
      content,
      target: "json",
      filters: [{ type: "rename", field: "name", pattern: "Path", replacement: "Renamed" }],
    });
    expect(output.content).toContain("Renamed Node");
  });

  it("renders a JSON target from a local source", async () => {
    const output = await buildSubscription({
      source: {
        id: "local",
        name: "Local",
        type: "local",
        url: "",
        content: "trojan://password@example.com:443?sni=example.com#Trojan%20Node",
      },
      sources: [],
      requestUrl: new URL("https://example.com/download/source/local/json"),
      target: "json",
    });
    const payload: unknown = JSON.parse(output);
    expect(
      payload && typeof payload === "object" ? Reflect.get(payload, "proxies") : undefined,
    ).toHaveLength(1);
  });

  it("runs build-time script operators with arguments", async () => {
    const output = await buildSubscription({
      source: {
        id: "script-operator",
        name: "Script Operator",
        type: "local",
        url: "",
        content: "trojan://password@example.com:443?sni=example.com#Script%20Node",
        filters: [
          {
            type: "script",
            scriptId: "tls-fingerprint",
            scriptKind: "operator",
            arguments: { fingerprint: "firefox" },
          },
        ],
      },
      sources: [],
      requestUrl: new URL("https://example.com/download/source/script-operator/json"),
      target: "json",
    });
    const payload = JSON.parse(output) as { proxies: Array<Record<string, unknown>> };
    expect(payload.proxies[0]["tls-fingerprint"]).toBe("firefox");
  });

  it("runs build-time script filters and rejects unavailable scripts", async () => {
    const source = {
      id: "script-filter",
      name: "Script Filter",
      type: "local" as const,
      url: "",
      content: [
        "trojan://password@example.com:443#HK%20Node",
        "trojan://password@example.net:443#US%20Node",
      ].join("\n"),
      filters: [
        {
          type: "script",
          scriptId: "name-regex-filter",
          scriptKind: "filter" as const,
          arguments: { pattern: "^HK", keep: true },
        },
      ],
    };
    const output = await buildSubscription({
      source,
      sources: [],
      requestUrl: new URL("https://example.com/download/source/script-filter/json"),
      target: "json",
    });
    expect(output).toContain("HK Node");
    expect(output).not.toContain("US Node");

    await expect(
      buildSubscription({
        source: { ...source, filters: [{ type: "script", scriptId: "missing-script" }] },
        sources: [],
        requestUrl: new URL("https://example.com/download/source/script-filter/json"),
        target: "json",
      }),
    ).rejects.toThrow("Unknown script: missing-script");
  });

  it("limits script actions per processing stage", async () => {
    await expect(
      buildSubscription({
        source: {
          id: "too-many-scripts",
          name: "Too Many Scripts",
          type: "local",
          url: "",
          content: "trojan://password@example.com:443#Node",
          filters: Array.from({ length: 9 }, () => ({
            type: "script",
            scriptId: "tls-fingerprint",
            scriptKind: "operator" as const,
            arguments: { fingerprint: "chrome" },
          })),
        },
        sources: [],
        requestUrl: new URL("https://example.com/download/source/too-many-scripts/json"),
        target: "json",
      }),
    ).rejects.toThrow("At most 8 script actions");
  });

  it("rejects sources with too many remote URLs before fetching", async () => {
    const urls = Array.from(
      { length: MAX_REMOTE_SOURCE_URLS + 1 },
      (_, index) => `https://example.com/${index}`,
    ).join("\n");
    await expect(
      buildSubscription({
        source: { id: "remote", name: "Remote", type: "remote", url: urls, content: "" },
        sources: [],
        requestUrl: new URL("https://example.com/download/source/remote/json"),
        target: "json",
      }),
    ).rejects.toThrow(`${MAX_REMOTE_SOURCE_URLS} URL limit`);
  });

  it("stops reading oversized remote responses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("x".repeat(MAX_REMOTE_SOURCE_RESPONSE_BYTES + 1), { status: 200 }),
    );
    await expect(
      buildSubscription({
        source: {
          id: "remote",
          name: "Remote",
          type: "remote",
          url: "https://example.com/sub",
          content: "",
        },
        sources: [],
        requestUrl: new URL("https://example.com/download/source/remote/json"),
        target: "json",
      }),
    ).rejects.toThrow("2 MiB limit");
  });

  it("honors Content-Length before consuming a response stream", async () => {
    const response = new Response("small", { headers: { "content-length": "999" } });
    await expect(readResponseText(response, 10, "Test response")).rejects.toThrow("10 byte limit");
  });

  it("sets format: text for .list rule-providers and uses valid SteamCN ruleset path", async () => {
    for (const template of [ACL4SSR_TEMPLATE, ACL4SSR_NO_EMOJI_TEMPLATE]) {
      const providers = template.ruleProviders as Record<string, { url: string; format?: string }>;
      expect(providers.SteamCN.url).toBe(
        "https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/Ruleset/SteamCN.list",
      );
      for (const provider of Object.values(providers)) {
        expect(provider.format).toBe(provider.url.endsWith(".list") ? "text" : undefined);
      }
    }

    const loyalProviders = LOYALSOLDIER_WHITELIST_TEMPLATE.ruleProviders as Record<
      string,
      { url: string; format?: string }
    >;
    for (const provider of Object.values(loyalProviders)) {
      expect(provider.format).toBeUndefined();
    }

    const rendered = await buildSubscription({
      source: {
        id: "acl4ssr-check",
        name: "ACL4SSR Check",
        type: "local",
        url: "",
        content: "trojan://password@example.com:443#Node",
      },
      sources: [],
      requestUrl: new URL("https://example.com/download/source/acl4ssr-check/mihomo"),
      target: "mihomo",
      template: {
        id: "acl4ssr-mihomo",
        name: "ACL4SSR Mihomo",
        target: "mihomo",
        config: ACL4SSR_TEMPLATE,
      },
    });
    expect(rendered).toContain("format: text");
    expect(rendered).toContain("Clash/Ruleset/SteamCN.list");
  });
});

describe("download render options", () => {
  afterEach(() => vi.restoreAllMocks());

  const content = JSON.stringify({
    proxies: [
      { name: "Trojan Node", type: "trojan", server: "example.com", port: 443, password: "secret" },
      { name: "Masque Node", type: "masque-surge", server: "masque.example.com", port: 443 },
    ],
  });
  const build = (
    target: "mihomo" | "surge" | "uri" | "sing-box",
    options: Record<string, unknown> = {},
  ) =>
    buildSubscription({
      source: { id: "render-options", name: "Render Options", type: "local", url: "", content },
      sources: [],
      requestUrl: new URL(`https://example.com/download/source/render-options/${target}`),
      target,
      ...options,
    });

  it("includeUnsupportedProxy keeps nodes the target cannot represent", async () => {
    expect(await build("mihomo")).not.toContain("Masque Node");
    const mihomo = await build("mihomo", { includeUnsupportedProxy: true });
    expect(mihomo).toContain("Masque Node");
    expect(mihomo).toContain("masque-surge");

    expect(await build("surge")).not.toContain("Masque Node");
    expect(await build("surge", { includeUnsupportedProxy: true })).toContain(
      "Masque Node=masque-surge,masque.example.com,443",
    );

    expect(await build("uri")).not.toContain("Masque");
    expect(await build("uri", { includeUnsupportedProxy: true })).toContain(
      "masque-surge://masque.example.com:443#Masque%20Node",
    );

    const singBox = JSON.parse(await build("sing-box", { includeUnsupportedProxy: true }));
    expect(singBox.outbounds).toContainEqual(
      expect.objectContaining({ type: "masque-surge", tag: "Masque Node" }),
    );
    const singBoxDefault = JSON.parse(await build("sing-box"));
    expect(singBoxDefault.outbounds.map((item: { tag: string }) => item.tag)).not.toContain(
      "Masque Node",
    );
  });

  it("prettyYaml separates YAML sections without changing the document", async () => {
    const plain = await build("mihomo", { includeUnsupportedProxy: true });
    const pretty = await build("mihomo", { includeUnsupportedProxy: true, prettyYaml: true });
    expect(pretty).not.toBe(plain);
    expect(plain).not.toContain("\n\nproxies:");
    expect(pretty).toContain("\n\nproxies:");
    expect(pretty).toContain("\n\nproxy-groups:");
    expect(parseYaml(stripComments(pretty))).toEqual(parseYaml(stripComments(plain)));
  });

  it("noFlow omits subscription-userinfo metadata", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response("trojan://password@example.com:443#Flow%20Node", {
          headers: { "subscription-userinfo": "upload=1; download=2; total=10" },
        }),
    );
    const options = {
      source: {
        id: "no-flow",
        name: "No Flow",
        type: "remote" as const,
        url: "https://flow.example/sub",
        content: "",
      },
      sources: [],
      requestUrl: new URL("https://example.com/download/source/no-flow/json"),
      target: "json" as const,
      settings: { remoteCacheTtl: 0 },
    };
    expect((await buildSubscriptionResult(options)).metadata.subscriptionUserinfo).toContain(
      "total=10",
    );
    expect(
      (await buildSubscriptionResult({ ...options, noFlow: true })).metadata.subscriptionUserinfo,
    ).toBeUndefined();
  });

  it("merges collection flow across enabled sources, earliest expire wins", async () => {
    const flowByHost: Record<string, string | undefined> = {
      "a.example": "upload=100; download=200; total=1000; expire=2000000000",
      "b.example": "upload=10; download=20; total=500; expire=1900000000",
      "c.example": undefined,
      "d.example": "upload=999; download=999; total=9999; expire=1800000000",
    };
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input: RequestInfo | URL) => {
        const host = new URL(String(input)).host;
        const flow = flowByHost[host];
        return new Response(`trojan://password@${host}:443#Node%20${host}`, {
          headers: flow ? { "subscription-userinfo": flow } : {},
        });
      });
    const sources = [
      remoteSource("a", "a.example"),
      remoteSource("b", "b.example"),
      remoteSource("c", "c.example"),
      remoteSource("d", "d.example", false),
    ];
    const buildCollection = (meta?: Record<string, unknown>) =>
      buildSubscriptionResult({
        collection: { id: "daily", name: "Daily", sourceIds: [], meta },
        sources,
        requestUrl: new URL("https://example.com/download/collection/daily/json"),
        target: "json",
        settings: { remoteCacheTtl: 0 },
      });

    // Disabled source d is neither fetched nor counted; c has no flow.
    expect((await buildCollection()).metadata.subscriptionUserinfo).toBe(
      "upload=110; download=220; total=1500; expire=1900000000",
    );
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("d.example"))).toBe(false);
    // firstSubFlow off: no flow header at all.
    expect(
      (await buildCollection({ firstSubFlow: false })).metadata.subscriptionUserinfo,
    ).toBeUndefined();
  });

  it("passes a single collection flow through verbatim and omits none", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const host = new URL(String(input)).host;
      return new Response(`trojan://password@${host}:443#Node%20${host}`, {
        headers:
          host === "a.example"
            ? {
                "subscription-userinfo":
                  "upload=1; download=2; total=10; expire=2000000000; reset_day=14",
              }
            : {},
      });
    });
    const single = await buildSubscriptionResult({
      collection: { id: "one", name: "One", sourceIds: ["a", "b"] },
      sources: [remoteSource("a", "a.example"), remoteSource("b", "b.example")],
      requestUrl: new URL("https://example.com/download/collection/one/json"),
      target: "json",
      settings: { remoteCacheTtl: 0 },
    });
    expect(single.metadata.subscriptionUserinfo).toBe(
      "upload=1; download=2; total=10; expire=2000000000; reset_day=14",
    );

    const none = await buildSubscriptionResult({
      collection: { id: "none", name: "None", sourceIds: ["b"] },
      sources: [remoteSource("b", "b.example")],
      requestUrl: new URL("https://example.com/download/collection/none/json"),
      target: "json",
      settings: { remoteCacheTtl: 0 },
    });
    expect(none.metadata.subscriptionUserinfo).toBeUndefined();
  });

  it("names a collection download after the collection, not the first source", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
      const host = new URL(String(input)).host;
      return new Response(`trojan://password@${host}:443#Node%20${host}`, {
        headers: {
          "content-disposition": 'attachment; filename="SSONE.yaml"',
          "subscription-userinfo": "upload=1; download=2; total=10",
        },
      });
    });
    const collection = await buildSubscriptionResult({
      collection: { id: "daily", name: "Daily", sourceIds: ["a"] },
      sources: [remoteSource("a", "a.example")],
      requestUrl: new URL("https://example.com/download/collection/daily/json"),
      target: "json",
      settings: { remoteCacheTtl: 0 },
    });
    expect(collection.metadata.profileTitle).toBe("Daily");
    // No content-disposition: the first source's attachment disposition
    // must not leak through, so browsers preview the config inline.
    expect(collection.metadata.contentDisposition).toBeUndefined();

    // Non-ASCII display names use the base64: profile-title form.
    const chinese = await buildSubscriptionResult({
      collection: { id: "daily", name: "Daily", sourceIds: ["a"], meta: { displayName: "日常" } },
      sources: [remoteSource("a", "a.example")],
      requestUrl: new URL("https://example.com/download/collection/daily/json"),
      target: "json",
      settings: { remoteCacheTtl: 0 },
    });
    expect(chinese.metadata.profileTitle).toBe(
      `base64:${Buffer.from("日常", "utf8").toString("base64")}`,
    );
    expect(chinese.metadata.contentDisposition).toBeUndefined();

    // Single-source download is unchanged: upstream disposition passes
    // through and no profile-title is invented.
    const single = await buildSubscriptionResult({
      source: remoteSource("a", "a.example"),
      sources: [],
      requestUrl: new URL("https://example.com/download/source/a/json"),
      target: "json",
      settings: { remoteCacheTtl: 0 },
    });
    expect(single.metadata.profileTitle).toBeUndefined();
    expect(single.metadata.contentDisposition).toContain('filename="SSONE.yaml"');
  });
});
