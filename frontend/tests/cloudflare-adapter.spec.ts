import { describe, expect, it, vi } from "vitest";

// The adapter module imports the axios request layer; stub it out, these
// tests only exercise the pure shape converters.
vi.mock("@/api", () => ({ default: vi.fn() }));

import {
  fromApiCollection,
  fromApiSource,
  toApiCollection,
  toApiSource,
} from "@/api/cloudflare";

describe("cloudflare adapter: Sub <-> source", () => {
  const uiSub: any = {
    name: "src1",
    displayName: "源一",
    source: "remote",
    url: "https://example.com/sub",
    remark: "note",
    icon: "https://example.com/icon.png",
    tag: ["A", "B"],
    enabled: false,
    process: [
      { id: "p1", type: "Type Filter", args: { keep: true, value: ["ss", "vless"] } },
      { id: "p2", type: "Sort Operator", args: "desc" },
      {
        id: "p3",
        type: "Regex Filter",
        args: { keep: false, regex: ["过期"] },
        disabled: true,
      },
    ],
  };

  it("converts an official Sub to the API source shape", () => {
    const api = toApiSource(uiSub);
    expect(api.id).toBe("src1");
    expect(api.name).toBe("源一");
    expect(api.type).toBe("remote");
    expect(api.url).toBe("https://example.com/sub");
    expect(api.enabled).toBe(false);
    // Enabled actions become backend filters; the disabled one does not.
    expect(api.filters).toEqual([
      { type: "include", field: "type", pattern: "^(?:ss|vless)$" },
      { type: "sort", direction: "desc" },
    ]);
    // Editor state + extra UI fields ride along in meta.
    expect(api.meta.actions.map((a: any) => a.id)).toEqual(["p1", "p2", "p3"]);
    expect(api.meta.actions[2].disabled).toBe(true);
    expect(api.meta.tag).toEqual(["A", "B"]);
    expect(api.meta.remark).toBe("note");
    expect(api.meta.icon).toBe("https://example.com/icon.png");
  });

  it("round-trips Sub -> API -> Sub preserving identity and process", () => {
    const back: any = fromApiSource(toApiSource(uiSub));
    expect(back.name).toBe("src1");
    expect(back.displayName).toBe("源一");
    expect(back["display-name"]).toBe("源一");
    expect(back.source).toBe("remote");
    expect(back.url).toBe(uiSub.url);
    expect(back.enabled).toBe(false);
    expect(back.tag).toEqual(["A", "B"]);
    expect(back.remark).toBe("note");
    // toActionMeta normalizes a missing `disabled` to false.
    expect(back.process).toEqual(
      uiSub.process.map((step: any) => ({ disabled: false, ...step })),
    );
  });

  it("keeps local source content and defaults enabled to true", () => {
    const api = toApiSource({
      name: "local1",
      source: "local",
      content: "ss://example",
      process: [],
    });
    expect(api.type).toBe("local");
    expect(api.content).toBe("ss://example");
    expect(api.enabled).toBe(true);
    const back: any = fromApiSource(api);
    expect(back.source).toBe("local");
    expect(back.content).toBe("ss://example");
    expect(back.enabled).toBe(true);
  });

  it("rebuilds process from backend filters when meta.actions is absent", () => {
    const ui: any = fromApiSource({
      id: "legacy",
      name: "旧源",
      type: "remote",
      url: "https://example.com/legacy",
      filters: [
        { type: "include", field: "type", pattern: "^(?:trojan|hysteria2)$" },
        { type: "sort", direction: "asc" },
      ],
      meta: { tag: "X, Y" },
    });
    expect(ui.name).toBe("legacy");
    expect(ui.tag).toEqual(["X", "Y"]);
    expect(ui.process).toHaveLength(2);
    expect(ui.process[0].type).toBe("Type Filter");
    expect(ui.process[0].args).toEqual({ keep: true, value: ["trojan", "hysteria2"] });
    expect(ui.process[1]).toMatchObject({ type: "Sort Operator", args: "asc" });
    for (const step of ui.process) expect(step.id).toBeTruthy();
  });
});

describe("cloudflare adapter: Collection <-> collection", () => {
  const uiCollection: any = {
    name: "col1",
    displayName: "组合一",
    subscriptions: ["src1", "src2"],
    templateId: "daily-mihomo",
    ignoreFailedRemoteSub: "disabled",
    tag: ["C"],
    enabled: true,
    process: [{ id: "c1", type: "Sort Operator", args: "asc" }],
  };

  it("converts an official Collection to the API shape", () => {
    const api = toApiCollection(uiCollection);
    expect(api.id).toBe("col1");
    expect(api.name).toBe("组合一");
    expect(api.sourceIds).toEqual(["src1", "src2"]);
    expect(api.templateId).toBe("daily-mihomo");
    expect(api.ignoreFailed).toBe(false);
    expect(api.filters).toEqual([{ type: "sort", direction: "asc" }]);
    expect(api.meta.actions.map((a: any) => a.id)).toEqual(["c1"]);
    expect(api.meta.tag).toEqual(["C"]);
  });

  it("round-trips Collection -> API -> Collection", () => {
    const back: any = fromApiCollection(toApiCollection(uiCollection));
    expect(back.name).toBe("col1");
    expect(back.displayName).toBe("组合一");
    expect(back.subscriptions).toEqual(["src1", "src2"]);
    expect(back.templateId).toBe("daily-mihomo");
    expect(back.ignoreFailedRemoteSub).toBe("disabled");
    expect(back.tag).toEqual(["C"]);
    expect(back.process).toEqual(
      uiCollection.process.map((step: any) => ({ disabled: false, ...step })),
    );
  });

  it("applies defaults: mihomo-basic template, quiet ignore-failed, enabled", () => {
    const api = toApiCollection({ name: "col2", subscriptions: [], process: [] });
    expect(api.templateId).toBe("mihomo-basic");
    expect(api.ignoreFailed).toBe(true);
    const back: any = fromApiCollection({
      id: "col2",
      name: "col2",
      sourceIds: [],
      filters: [],
      meta: {},
    });
    expect(back.templateId).toBe("mihomo-basic");
    expect(back.ignoreFailedRemoteSub).toBe("quiet");
    expect(back.enabled).toBe(true);
    expect(back.subscriptions).toEqual([]);
  });
});

describe("cloudflare adapter: list summary contentOmitted", () => {
  it("carries the marker through both directions without leaking into meta", () => {
    const ui: any = fromApiSource({
      id: "summary1",
      name: "Summary",
      type: "local",
      url: "",
      content: "",
      contentOmitted: true,
      filters: [],
      enabled: true,
      meta: {},
    });
    expect(ui.content).toBe("");
    expect(ui.contentOmitted).toBe(true);
    const api = toApiSource(ui);
    expect(api.contentOmitted).toBe(true);
    expect(api.meta.contentOmitted).toBeUndefined();
  });

  it("detail records have no marker", () => {
    const ui: any = fromApiSource({
      id: "detail1",
      name: "Detail",
      type: "local",
      url: "",
      content: "ss://example",
      filters: [],
      enabled: true,
      meta: {},
    });
    expect(ui.contentOmitted).toBeUndefined();
    expect(toApiSource(ui).contentOmitted).toBeUndefined();
  });
});
