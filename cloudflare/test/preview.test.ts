import { describe, expect, it } from "vitest";
import { previewSubscription } from "../src/lib/subscription";
import type { SubscriptionSource } from "../src/types";

const localSource = (
  id: string,
  name: string,
  nodeName: string,
  enabled = true,
): SubscriptionSource => ({
  id,
  name,
  type: "local",
  url: "",
  content: `trojan://password@example.com:443?sni=example.com#${encodeURIComponent(nodeName)}`,
  enabled,
});

const failingSource: SubscriptionSource = {
  id: "broken",
  name: "Broken",
  type: "remote",
  url: "not-a-url",
  content: "",
  enabled: true,
};

describe("collection preview", () => {
  it("excludes disabled sources", async () => {
    const result = await previewSubscription({
      collection: { id: "daily", name: "Daily", sourceIds: [], ignoreFailed: true },
      sources: [localSource("a", "A", "Node A"), localSource("b", "B", "Node B", false)],
    });
    expect(result.processed.map((node) => node.name)).toEqual(["Node A"]);
  });

  it("skips a failing source when ignoreFailed is set", async () => {
    const result = await previewSubscription({
      collection: { id: "daily", name: "Daily", sourceIds: [], ignoreFailed: true },
      sources: [localSource("a", "A", "Node A"), failingSource],
    });
    expect(result.processed.map((node) => node.name)).toEqual(["Node A"]);
  });

  it("surfaces the failure when ignoreFailed is off", async () => {
    await expect(
      previewSubscription({
        collection: { id: "daily", name: "Daily", sourceIds: [], ignoreFailed: false },
        sources: [localSource("a", "A", "Node A"), failingSource],
      }),
    ).rejects.toThrow(/has no valid URL/);
  });

  it("still previews a disabled source on its own", async () => {
    const source = localSource("b", "B", "Node B", false);
    const result = await previewSubscription({ source, sources: [source] });
    expect(result.processed.map((node) => node.name)).toEqual(["Node B"]);
  });
});

describe("preview pairing", () => {
  it("keeps ids stable when an early node is filtered out", async () => {
    const source: SubscriptionSource = {
      id: "a",
      name: "A",
      type: "local",
      url: "",
      content: [
        "trojan://password@example.com:443?sni=example.com#Drop%20Me",
        "trojan://password@example.com:443?sni=example.com#Keep%20One",
        "trojan://password@example.com:443?sni=example.com#Keep%20Two",
      ].join("\n"),
      enabled: true,
    };
    const result = await previewSubscription({
      collection: {
        id: "daily",
        name: "Daily",
        sourceIds: [],
        ignoreFailed: true,
        filters: [{ type: "exclude", field: "name", pattern: "Drop" }],
      },
      sources: [source],
    });
    const originalIds = new Set(result.original.map((node) => node.id));
    expect(result.processed.map((node) => node.name)).toEqual(["Keep One", "Keep Two"]);
    for (const node of result.processed) {
      expect(originalIds.has(node.id as string)).toBe(true);
      const paired = result.original.find((item) => item.id === node.id);
      expect(paired?.name).toBe(node.name);
    }
    const processedIds = new Set(result.processed.map((node) => node.id));
    const filtered = result.original.filter((node) => !processedIds.has(node.id));
    expect(filtered.map((node) => node.name)).toEqual(["Drop Me"]);
  });
});

describe("quick settings （常用配置）", () => {
  it("applies all nine quick options", async () => {
    const source: SubscriptionSource = {
      id: "a",
      name: "A",
      type: "local",
      url: "",
      content: [
        "vmess://eyJ2IjoiMiIsInBzIjoiVm1lc3MgTm9kZSIsImFkZCI6ImV4YW1wbGUuY29tIiwicG9ydCI6NDQzLCJpZCI6IjEyMzQ1Njc4LTEyMzQtMTIzNC0xMjM0LTEyMzQ1Njc4OTAxMiIsImFpZCI6MCwibmV0IjoidGNwIiwidHlwZSI6Im5vbmUiLCJob3N0IjoiIiwicGF0aCI6IiIsInRscyI6InRscyJ9",
        "trojan://password@example.com:443?sni=example.com#%E5%89%A9%E4%BD%99%E6%B5%81%E9%87%8F",
        "trojan://password@example.com:443?sni=example.com#%E5%A5%97%E9%A4%90%E5%88%B0%E6%9C%9F",
        "trojan://password@example.com:443?sni=example.com#%E8%B7%9D%E7%A6%BB%E9%87%8D%E7%BD%AE",
        "trojan://password@example.com:443?sni=example.com#%E5%80%8D%E7%8E%87%E8%AF%B4%E6%98%8E",
        "trojan://password@example.com:443?sni=example.com#%E8%8A%82%E7%82%B9%E5%A4%B1%E6%95%88",
        "trojan://password@example.com:443?sni=example.com#%E8%AF%B7%E6%9B%B4%E6%96%B0%E8%AE%A2%E9%98%85",
        "trojan://password@example.com:443?sni=example.com#%E6%87%92%E4%BA%BA%E8%8A%82%E7%82%B9",
      ].join("\n"),
      enabled: true,
      filters: [
        {
          type: "quick",
          useless: "ENABLED",
          udp: "ENABLED",
          scert: "ENABLED",
          tfo: "ENABLED",
          "vmess aead": "ENABLED",
          reuse: "ENABLED",
          "block-quic": "on",
          ecn: "on",
          "ip-version": "prefer-v4",
        },
      ],
    };
    const result = await previewSubscription({ source, sources: [source] });
    expect(result.processed.map((node) => node.name)).toEqual(["Vmess Node"]);
    const node = result.processed[0];
    expect(node.udp).toBe(true);
    expect(node.tfo).toBe(true);
    expect(node["skip-cert-verify"]).toBe(true);
    expect(node.aead).toBe(true);
    expect(node.smux).toEqual({ enabled: true });
    expect(node["block-quic"]).toBe("on");
    expect(node.ecn).toBe(true);
    expect(node["ip-version"]).toBe("prefer-v4");
  });
});
