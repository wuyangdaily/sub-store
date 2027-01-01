import { describe, expect, it } from "vitest";
import {
  decodeQxAlpn,
  encodeQxAlpn,
  getEchConfigList,
  getSnellObfsMode,
  getXhttpHost,
  isLikelyJsonSubscription,
  isValidEgernVlessEncryption,
  isValidMieruPortSpec,
  isValidMihomoSnell,
  isValidSnellV6Psk,
  normalizeSnellV6Mode,
  normalizeSurgeClientFingerprint,
  normalizeVlessEncryption,
  parseQxParameterPairs,
  parseXhttpExtra,
  safeDecodeComponent,
  sanitizeQxName,
  sanitizeSurgeName,
  uriUserInfoAuth,
} from "../src/lib/protocol-helpers";
import { applyScriptAction, isIPv4, isIPv6, parseScriptLink } from "../src/lib/scripts";
import type { FilterRule, ProxyNode } from "../src/types";

// Meaningful coverage for the large pure-logic modules the route tests only
// reach indirectly: protocol field normalization (a wrong value silently
// breaks a client target) and user-script language semantics beyond the
// happy-path operator/filter forms.

const nodes = (): ProxyNode[] => [
  { name: "HK 01", type: "ss", server: "hk.example.com", port: 443 },
  { name: "US 02", type: "ss", server: "us.example.com", port: 80 },
];

const operator = (content: string, args?: Record<string, unknown>): FilterRule => ({
  type: "script",
  scriptKind: "operator",
  mode: "script",
  content,
  arguments: args,
});

const run = (filter: FilterRule) => applyScriptAction(nodes(), filter, "mihomo", { sourceId: "t" });

describe("protocol helpers: snell", () => {
  it("normalizes v6 modes and validates PSK byte length", () => {
    expect(normalizeSnellV6Mode(" UNSHAPED ")).toBe("unshaped");
    expect(normalizeSnellV6Mode("bogus")).toBeUndefined();
    expect(normalizeSnellV6Mode("")).toBeUndefined();
    expect(isValidSnellV6Psk("short")).toBe(false);
    expect(isValidSnellV6Psk("123456789012")).toBe(true);
    // Byte length, not character count: 4 CJK chars = 12 bytes.
    expect(isValidSnellV6Psk("密码密码")).toBe(true);
    expect(isValidSnellV6Psk(undefined)).toBe(false);
  });

  it("validates mihomo snell versions and obfs combinations", () => {
    const base = { name: "s", type: "snell", server: "h", port: 443 } as ProxyNode;
    expect(isValidMihomoSnell({ ...base, version: 4, psk: "pw", obfs: "http" })).toBe(true);
    // http obfs is not a v6 mode.
    expect(isValidMihomoSnell({ ...base, version: 6, psk: "123456789012", obfs: "http" })).toBe(
      false,
    );
    expect(
      isValidMihomoSnell({ ...base, version: 6, psk: "123456789012", mode: "unsafe-raw" }),
    ).toBe(true);
    expect(isValidMihomoSnell({ ...base, version: 6, psk: "short" })).toBe(false);
    expect(isValidMihomoSnell({ ...base, version: 9, psk: "pw" })).toBe(false);
    expect(isValidMihomoSnell({ ...base, version: 4 })).toBe(false);
    expect(getSnellObfsMode({ ...base, "obfs-opts": { mode: " TLS " } })).toBe("tls");
    expect(getSnellObfsMode(base)).toBe("");
  });
});

describe("protocol helpers: quantumult x", () => {
  it("round-trips ALPN hex and rejects malformed values", () => {
    expect(encodeQxAlpn(["h2", "http/1.1"])).toBe("02683208687474702f312e31");
    expect(decodeQxAlpn("02:68:32:08:68:74:74:70:2f:31:2e:31")).toEqual(["h2", "http/1.1"]);
    expect(decodeQxAlpn("02683")).toBeUndefined(); // odd length
    expect(decodeQxAlpn("056832")).toBeUndefined(); // length overruns
    expect(decodeQxAlpn("zz")).toBeUndefined();
    expect(encodeQxAlpn("")).toBeUndefined();
    expect(encodeQxAlpn("h2, h3")).toBe(encodeQxAlpn(["h2", "h3"]));
  });

  it("keeps commas inside password values until the next key", () => {
    const pairs = parseQxParameterPairs(
      'shadowsocks=hk.example.com:443, method=aes-256-gcm, password=p@ss,with,commas, udp-relay=true, tag="quoted, tag"',
    );
    expect(pairs.get("method")).toBe("aes-256-gcm");
    expect(pairs.get("password")).toBe("p@ss,with,commas");
    expect(pairs.get("udp-relay")).toBe("true");
    expect(pairs.get("tag")).toBe("quoted, tag");
    // Junk segments without a valid key are skipped, not fatal.
    expect(parseQxParameterPairs("junk, a=1, =2, b=3").get("b")).toBe("3");
  });

  it("sanitizes names that would break line-based formats", () => {
    expect(sanitizeSurgeName("HK, 01 = fast")).toBe("HK 01 fast");
    expect(sanitizeSurgeName("# comment")).toBe("comment");
    expect(sanitizeSurgeName(",,,")).toBe("proxy");
    expect(sanitizeQxName("a;b=c")).toBe("a b c");
  });
});

describe("protocol helpers: fingerprints, encryption, xhttp, ech", () => {
  it("maps client fingerprints to surge families", () => {
    expect(normalizeSurgeClientFingerprint("chrome120")).toBe("chromium-155");
    expect(normalizeSurgeClientFingerprint("HelloSafari")).toBe("apple-26");
    expect(normalizeSurgeClientFingerprint("firefox")).toBe("auto");
    expect(normalizeSurgeClientFingerprint("auto")).toBe("auto");
    expect(normalizeSurgeClientFingerprint("unknown-thing")).toBeUndefined();
    expect(normalizeSurgeClientFingerprint(42)).toBeUndefined();
  });

  it("validates vless encryption shapes", () => {
    expect(normalizeVlessEncryption(" none ")).toBeUndefined();
    expect(normalizeVlessEncryption("mlkem768x25519plus.native.0rtt.key")).toBe(
      "mlkem768x25519plus.native.0rtt.key",
    );
    expect(isValidEgernVlessEncryption("mlkem768x25519plus.native.0rtt.abc")).toBe(true);
    expect(isValidEgernVlessEncryption("mlkem768x25519plus.native.2rtt.abc")).toBe(false);
    // A trailing padding spec alone is not a key setting.
    expect(isValidEgernVlessEncryption("mlkem768x25519plus.native.0rtt.100-200-300")).toBe(false);
  });

  it("extracts ech config and xhttp host from nested opts", () => {
    const base = { name: "v", type: "vless", server: "h", port: 443 } as ProxyNode;
    expect(getEchConfigList({ ...base, "ech-opts": { config: " abc " } })).toBe("abc");
    expect(getEchConfigList({ ...base, "ech-config": "xyz" })).toBe("xyz");
    expect(getEchConfigList(base)).toBeUndefined();
    expect(parseXhttpExtra('{"mode":"auto"}')).toEqual({ mode: "auto" });
    expect(parseXhttpExtra("[1]")).toBeUndefined();
    expect(parseXhttpExtra("nope")).toBeUndefined();
    expect(getXhttpHost({ headers: { Host: "cdn.example.com" } })).toBe("cdn.example.com");
    expect(getXhttpHost({ host: " direct.example.com " })).toBe("direct.example.com");
    expect(getXhttpHost(undefined)).toBeUndefined();
  });

  it("misc: mieru ports, URI auth, JSON detection", () => {
    expect(isValidMieruPortSpec("443")).toEqual({ isRange: false, start: 443, end: 443 });
    expect(isValidMieruPortSpec("1000-2000")).toEqual({ isRange: true, start: 1000, end: 2000 });
    expect(isValidMieruPortSpec("2000-1000")).toBeUndefined();
    expect(isValidMieruPortSpec("0")).toBeUndefined();
    expect(uriUserInfoAuth(new URL("trojan://p%40ss@host:443"))).toBe("p@ss");
    expect(uriUserInfoAuth(new URL("ss://user:pass@host:8388"))).toBe("user:pass");
    expect(safeDecodeComponent("%E0%A4%A")).toBe("%E0%A4%A");
    expect(isLikelyJsonSubscription('  {"proxies":[]}')).toBe(true);
    expect(isLikelyJsonSubscription("[Proxy]\na = ss, h, 443")).toBe(false);
    expect(isLikelyJsonSubscription('[{"name":"x"}]')).toBe(true);
  });
});

describe("scripts helpers", () => {
  it("isIPv4/isIPv6 reject near-misses", () => {
    expect(isIPv4("192.168.1.1")).toBe(true);
    expect(isIPv4("256.1.1.1")).toBe(false);
    expect(isIPv4("1.2.3")).toBe(false);
    expect(isIPv6("2001:db8::1")).toBe(true);
    expect(isIPv6("fe80::1")).toBe(true);
    expect(isIPv6("2001:db8::g")).toBe(false);
    expect(isIPv6("example.com")).toBe(false);
  });

  it("parseScriptLink decodes arguments and flags", () => {
    expect(parseScriptLink("https://example.com/s.js#name=a%20b&count=3&flag")).toEqual({
      url: "https://example.com/s.js",
      arguments: { name: "a b", count: "3", flag: true },
      noCache: false,
    });
    expect(parseScriptLink("https://example.com/s.js")).toEqual({
      url: "https://example.com/s.js",
      arguments: {},
      noCache: false,
    });
  });
});

describe("user script language semantics", () => {
  it("switch, try/catch/finally and optional chaining", async () => {
    const output = await run(
      operator(`
      function operator(proxies) {
        return proxies.map((p) => {
          let label;
          switch (p.port) {
            case 443: label = "https"; break;
            case 80: label = "http"; break;
            default: label = "other";
          }
          let suffix = "";
          try {
            suffix = p.missing?.deep ?? "none";
            throw new Error("boom");
          } catch (e) {
            suffix += ":" + e.message;
          } finally {
            suffix += ":done";
          }
          return { ...p, name: label + "/" + suffix };
        });
      }`),
    );
    expect(output.map((p) => p.name)).toEqual(["https/none:boom:done", "http/none:boom:done"]);
  });

  it("Map/Set, closures and array/object built-ins", async () => {
    const output = await run(
      operator(`
      function operator(proxies) {
        const seen = new Set(proxies.map((p) => p.type));
        const byPort = new Map(proxies.map((p) => [p.port, p.name]));
        const counter = (() => { let n = 0; return () => ++n; })();
        return proxies.map((p) => ({
          ...p,
          name: [seen.size, byPort.get(p.port), counter(),
            Object.keys(p).includes("server"),
            [3, 1, 2].sort((a, b) => a - b).join("-"),
            "a,b,c".split(",").length].join("|"),
        }));
      }`),
    );
    expect(output[0].name).toBe("1|HK 01|1|true|1-2-3|3");
    expect(output[1].name).toBe("1|US 02|2|true|1-2-3|3");
  });

  it("arithmetic, comparison and logical operators keep JS semantics", async () => {
    const output = await run(
      operator(`
      function operator(proxies) {
        return proxies.map((p) => ({ ...p, name: [
          7 % 3, 2 ** 10, 1 + 2 * 3, (1 + 2) * 3,
          "5" == 5, "5" === 5, null ?? "fallback", 0 || "or", 1 && "and",
          !false, typeof p.port, p.port > 100 ? "high" : "low",
        ].join("|") }));
      }`),
    );
    expect(output[0].name).toBe("1|1024|7|9|true|false|fallback|or|and|true|number|high");
    expect(output[1].name).toContain("low");
  });

  it("a filter returning the wrong shape fails explicitly", async () => {
    await expect(
      applyScriptAction(
        nodes(),
        {
          type: "script",
          scriptKind: "filter",
          mode: "script",
          content: "function filter(proxies) { return [true]; }",
        },
        "mihomo",
        { sourceId: "t" },
      ),
    ).rejects.toThrow(/must return one boolean per input node/);
    await expect(
      run(operator("function operator(proxies) { return proxies[0]; }")),
    ).rejects.toThrow(/operator must return a node array/);
  });
});
