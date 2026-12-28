import { describe, expect, it } from "vitest";
import { BUILTIN_TEMPLATES, DAILY_TEMPLATE } from "../src/lib/defaults";
import { buildSubscription } from "../src/lib/subscription";

const LOCAL_SOURCE = {
  id: "daily-smoke",
  name: "Daily Smoke",
  type: "local" as const,
  url: "",
  content: [
    "trojan://password@example.com:443?sni=example.com#Node%20A",
    "vless://00000000-0000-4000-8000-000000000002@example.com:443?security=tls#Node%20B",
  ].join("\n"),
};

describe("daily builtin template", () => {
  it("is registered as a builtin template", () => {
    expect(BUILTIN_TEMPLATES.some((t) => t.id === "daily-mihomo")).toBe(true);
    const entry = BUILTIN_TEMPLATES.find((t) => t.id === "daily-mihomo");
    expect(entry?.name).toBe("Daily");
    expect(entry?.target).toBe("mihomo");
    expect(entry?.config).toBe(DAILY_TEMPLATE);
    expect(DAILY_TEMPLATE.proxyGroups?.length).toBe(17);
    expect(DAILY_TEMPLATE.rules?.length).toBe(67);
    expect(Object.keys(DAILY_TEMPLATE.ruleProviders ?? {}).length).toBe(38);
  });

  it("renders the full daily config", async () => {
    const output = await buildSubscription({
      source: LOCAL_SOURCE,
      sources: [],
      requestUrl: new URL("https://example.com/download/source/daily-smoke/mihomo"),
      target: "mihomo",
      template: { id: "daily-mihomo", name: "Daily", target: "mihomo", config: DAILY_TEMPLATE },
    });
    // core sections from daily.yaml
    expect(output).toContain("mixed-port: 7890");
    expect(output).toContain("sniffer:");
    expect(output).toContain("force-dns-mapping: true");
    expect(output).toContain("fake-ip-range: 198.18.0.1/16");
    expect(output).toContain("https://dns.alidns.com/dns-query");
    // proxy groups
    for (const group of [
      "手动选择",
      "自动选择",
      "YouTube",
      "Ai+",
      "Telegram",
      "游戏平台+",
      "全球代理",
      "漏网之鱼",
    ]) {
      expect(output).toContain(`- name: ${group}`);
    }
    expect(output).toContain("Node A");
    expect(output).toContain("Node B");
    // rule providers + rules
    expect(output).toContain("OpenAI:");
    expect(output).toContain("CN-IP-ipcidr:");
    expect(output).toContain("RULE-SET,OpenAI,Ai+");
    expect(output).toContain("RULE-SET,CN-IP-ipcidr,DIRECT");
    expect(output).toContain("MATCH,漏网之鱼");
    // client-only settings are intentionally not emitted by the renderer
    expect(output).not.toContain("external-controller");
    expect(output).not.toContain("bind-address");
  });
});
