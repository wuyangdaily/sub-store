import { beforeEach, describe, expect, it } from "vitest";
import {
  clearListCache,
  loadListCache,
  saveListCache,
  sanitizeCollectionForCache,
  sanitizeSubForCache,
} from "@/utils/listCache";

describe("listCache", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("strips secrets from cached subs/collections", () => {
    const sub = sanitizeSubForCache({
      name: "a",
      displayName: "A",
      source: "remote",
      url: "https://example.com/sub?token=secret",
      content: "local-content",
      ua: "ua",
      subUserinfo: "userinfo",
      "age-public-key": "age1secret",
      process: [{ type: "Script", args: { content: "evil" } }],
      enabled: false,
      tag: ["t"],
    });
    expect(sub).toEqual({
      name: "a",
      displayName: "A",
      source: "remote",
      enabled: false,
      tag: ["t"],
      process: [],
    });

    const collection = sanitizeCollectionForCache({
      name: "c",
      subscriptions: ["a"],
      proxy: "http://proxy-secret",
      subUserinfo: "userinfo",
      "age-public-key": "age1secret",
      process: [{ type: "Script", args: {} }],
    });
    expect(collection).toEqual({
      name: "c",
      subscriptions: ["a"],
      process: [],
    });
  });

  it("round-trips through localStorage without secret fields", () => {
    saveListCache(
      [{ name: "a", source: "remote", url: "https://example.com/?token=x" }],
      [{ name: "c", subscriptions: ["a"] }],
    );
    const raw = Object.values(localStorage).join("");
    expect(raw).not.toContain("token=x");
    const loaded = loadListCache();
    expect(loaded?.subs[0].name).toBe("a");
    expect(loaded?.subs[0].url).toBeUndefined();
    expect(loaded?.collections[0].name).toBe("c");
  });

  it("clearListCache drops every backend entry", () => {
    saveListCache([{ name: "a", source: "remote" }], []);
    localStorage.setItem("substore_list_cache_v1@https://other.example", "{}");
    clearListCache();
    expect(loadListCache()).toBeNull();
    expect(localStorage.getItem("substore_list_cache_v1@https://other.example")).toBeNull();
  });

  it("expires stale entries", () => {
    saveListCache([{ name: "a", source: "remote" }], []);
    const key = Object.keys(localStorage).find((k) => k.startsWith("substore_list_cache_v1@"))!;
    const parsed = JSON.parse(localStorage.getItem(key)!);
    parsed.savedAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
    localStorage.setItem(key, JSON.stringify(parsed));
    expect(loadListCache()).toBeNull();
  });
});
