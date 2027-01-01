import { beforeEach, describe, expect, it } from "vitest";

import {
  applyTagMutationLocally,
  buildTagSummaries,
  collectCrossModuleTags,
  readTagFilter,
  resolveFilterTagAfterMutation,
  saveTagFilter,
  syncLocalStorageTagFiltersAfterMutation,
  transformTags,
} from "@/utils/tags";

// Cross-module tag accounting: subscriptionTags membership must not inflate
// totals, unused custom tags stay visible, and a saved list filter must
// follow a rename/merge/delete instead of pointing at a vanished tag.
const data = {
  subs: [{ tag: ["jp", "fast"] }, { tag: "jp, slow" }],
  collections: [{ tag: ["jp"], subscriptionTags: ["fast"] }],
  shares: [{ tag: ["shared"] }],
  files: [{ tag: ["jp", "file-only"] }],
  artifacts: [{ tag: ["shared"] }],
  customTags: ["unused"],
  tagOrder: ["fast", "jp"],
};

beforeEach(() => localStorage.clear());

describe("buildTagSummaries", () => {
  it("counts per module without double-counting subscriptionTags", () => {
    const summaries = buildTagSummaries(data);
    const byName = new Map(summaries.map((item) => [item.name, item]));
    expect(byName.get("jp")).toMatchObject({
      totalCount: 4,
      counts: { subs: 2, collections: 1, subCol: 3, file: 1 },
    });
    expect(byName.get("fast")).toMatchObject({
      totalCount: 1,
      counts: { subs: 1, subscriptionTags: 1 },
    });
    expect(byName.get("unused")?.totalCount).toBe(0);
    // tagOrder wins over alphabetical for the ordered prefix.
    expect(summaries.slice(0, 2).map((item) => item.name)).toEqual(["fast", "jp"]);
  });

  it("collectCrossModuleTags splits current vs other modules", () => {
    const result = collectCrossModuleTags({ ...data, currentModule: "file" });
    expect(result.currentTags).toContain("file-only");
    expect(result.currentTags).toContain("jp");
    // Unused custom tags are offered in the current module too.
    expect(result.currentTags).toContain("unused");
    const shared = result.otherTags.find((item) => item.value === "shared");
    expect(shared?.modules).toEqual(["share", "artifact"]);
    expect(result.allOrderedTags).toContain("slow");
  });

  it("includeOtherModules=false hides foreign tags", () => {
    const result = collectCrossModuleTags({
      ...data,
      currentModule: "file",
      includeOtherModules: false,
    });
    expect(result.otherTags).toEqual([]);
    expect(result.currentTags).not.toContain("shared");
  });
});

describe("tag mutations", () => {
  it("transformTags renames, merges (deduped) and deletes", () => {
    expect(transformTags(["a", "b"], { action: "rename", from: "a", to: "c" }))
      .toEqual(["c", "b"]);
    expect(transformTags(["a", "b", "c"], { action: "merge", sources: ["a", "b"], target: "c" }))
      .toEqual(["c"]);
    expect(transformTags("a,b", { action: "delete", tags: ["a"] })).toEqual(["b"]);
  });

  it("applyTagMutationLocally rewrites every list incl. subscriptionTags", () => {
    const local = structuredClone(data) as typeof data;
    applyTagMutationLocally(local, { action: "rename", from: "fast", to: "quick" });
    expect(local.subs[0].tag).toEqual(["jp", "quick"]);
    expect(local.collections[0].subscriptionTags).toEqual(["quick"]);
  });

  it("saved filters follow mutations and reset to all on delete", () => {
    saveTagFilter("subCol", "tag:jp");
    expect(readTagFilter("subCol")).toBe("tag:jp");
    syncLocalStorageTagFiltersAfterMutation({
      action: "rename",
      from: "jp",
      to: "japan",
      modules: ["subCol"],
    });
    expect(readTagFilter("subCol")).toBe("tag:japan");
    syncLocalStorageTagFiltersAfterMutation({
      action: "delete",
      tags: ["japan"],
      modules: ["subCol"],
    });
    expect(readTagFilter("subCol")).not.toBe("tag:japan");
    // A mutation in another module leaves this filter alone.
    expect(resolveFilterTagAfterMutation("tag:jp", "file", {
      action: "rename",
      from: "jp",
      to: "japan",
      modules: ["share"],
    })).toBe("tag:jp");
    saveTagFilter("subCol", "all");
    expect(localStorage.getItem("sub-tag:v2")).toBeNull();
  });
});
