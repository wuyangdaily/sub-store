import { describe, expect, it } from "vitest";
import { MAX_COLLECTION_SOURCES, MAX_OUTPUT_BYTES, MAX_TOTAL_NODES } from "../src/lib/limits";
import {
  buildSubscriptionResult,
  convertSubscriptionContent,
  validateSubscriptionContent,
} from "../src/lib/subscription";
import { parseYamlBounded } from "../src/lib/yaml-guard";
import type { SubscriptionSource } from "../src/types";

function localSource(id: string, nodes: number): SubscriptionSource {
  const content = Array.from(
    { length: nodes },
    (_, index) => `trojan://password@node-${index}.example.com:443#${id}-${index}`,
  ).join("\n");
  return { id, name: id, type: "local", url: "", content, enabled: true };
}

describe("global aggregate caps", () => {
  it("rejects a collection referencing more than the source cap", async () => {
    const sources = Array.from({ length: MAX_COLLECTION_SOURCES + 1 }, (_, index) =>
      localSource(`cap-src-${index}`, 1),
    );
    await expect(
      buildSubscriptionResult({
        collection: {
          id: "cap-col",
          name: "cap-col",
          sourceIds: sources.map((source) => source.id),
          ignoreFailed: true,
        },
        sources,
        requestUrl: new URL("https://example.com/download"),
        target: "json",
      }),
    ).rejects.toThrow(`exceeding the limit of ${MAX_COLLECTION_SOURCES} sources per collection`);
  });

  it("rejects aggregate nodes over the cap even when each source is under it", async () => {
    const perSource = Math.floor(MAX_TOTAL_NODES / 2) + 1;
    const sources = [localSource("agg-a", perSource), localSource("agg-b", perSource)];
    await expect(
      buildSubscriptionResult({
        collection: {
          id: "agg-col",
          name: "agg-col",
          sourceIds: ["agg-a", "agg-b"],
          // ignoreFailed must not hide the aggregate cap as a missing source.
          ignoreFailed: true,
        },
        sources,
        requestUrl: new URL("https://example.com/download"),
        target: "json",
      }),
    ).rejects.toThrow(`exceeding the limit of ${MAX_TOTAL_NODES} nodes per build`);
  });

  it("rejects a single source over the node cap", () => {
    const content = Array.from(
      { length: MAX_TOTAL_NODES + 1 },
      (_, index) => `trojan://password@node-${index}.example.com:443#n${index}`,
    ).join("\n");
    expect(() => validateSubscriptionContent(content)).toThrow("nodes per build");
  });

  it("rejects output over the byte cap", async () => {
    // Few nodes, but each name is huge: node count stays legal while the
    // rendered body exceeds the output cap.
    const longName = "x".repeat(1024 * 1024);
    const content = Array.from(
      { length: Math.floor(MAX_OUTPUT_BYTES / (1024 * 1024)) + 2 },
      (_, index) => `trojan://password@node-${index}.example.com:443#${longName}${index}`,
    ).join("\n");
    await expect(convertSubscriptionContent({ content, target: "uri" })).rejects.toThrow(
      "output limit",
    );
  });

  it("allows ordinary anchor reuse but rejects alias amplification", () => {
    const normal = [
      "proxies:",
      "  - &base {name: A, type: trojan, server: a.example.com, port: 443, password: pw}",
      "  - *base",
    ].join("\n");
    expect(() => parseYamlBounded(normal)).not.toThrow();
    expect(validateSubscriptionContent(normal)).toHaveLength(2);

    // Billion-laughs shape: every anchor is referenced only a few times
    // (under the per-anchor alias cap) but the expanded graph explodes.
    const lines = ['a: &a ["lol","lol","lol"]'];
    const names = ["b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m"];
    let previous = "a";
    for (const name of names) {
      lines.push(
        `${name}: &${name} [${Array.from({ length: 3 }, () => `*${previous}`).join(",")}]`,
      );
      previous = name;
    }
    lines.push(`proxies: [*${previous}]`);
    expect(() => parseYamlBounded(lines.join("\n"), "Subscription YAML")).toThrow(
      /anchors\/aliases/,
    );
    expect(() => validateSubscriptionContent(lines.join("\n"))).toThrow(/anchors\/aliases/);
  });
});
