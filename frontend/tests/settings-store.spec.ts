import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The settings store is the largest store in the app and owns the
// appearance-setting normalization/migration rules (legacy localStorage
// keys, explicit editor-grouping opt-in, tag order rollback). Only the
// network layer, notifications and the global store are stubbed.

vi.mock("@/api/settings", () => {
  const api = { getSettings: vi.fn(), setSettings: vi.fn() };
  return { useSettingsApi: () => api, __api: api };
});

vi.mock("@/store/appNotify", () => {
  const showNotify = vi.fn();
  return { useAppNotifyStore: () => ({ showNotify }), __showNotify: showNotify };
});

vi.mock("@nutui/nutui", () => ({
  Toast: { loading: vi.fn(), hide: vi.fn() },
}));

vi.mock("@/store/global", () => {
  const store: Record<string, unknown> = {
    isSimpleMode: true,
    isLeftRight: false,
    isIconColor: false,
    isDefaultIcon: false,
    isEditorCommon: true,
    isSimpleReicon: false,
    showFloatingRefreshButton: false,
    istabBar: false,
    istabBar2: false,
    subProgressStyle: "hidden",
    setLeftRight: vi.fn(),
    setIconColor: vi.fn(),
    setIsDefaultIcon: vi.fn(),
    setEditorCommon: vi.fn(),
    setSimpleReicon: vi.fn(),
    setShowFloatingRefreshButton: vi.fn(),
    settabBar: vi.fn(),
    settabBar2: vi.fn(),
    setSubProgressStyle: vi.fn(),
  };
  return { useGlobalStore: () => store, __store: store };
});

// @ts-expect-error test-only export from the mock above
import { __api as settingsApi } from "@/api/settings";
// @ts-expect-error test-only export from the mock above
import { __showNotify as showNotify } from "@/store/appNotify";
import { normalizeGistDownloadTokenStrategy, useSettingsStore } from "@/store/settings";

const ok = (data: unknown) => ({ data: { status: "success", data } });

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
  vi.clearAllMocks();
});

describe("settings store appearance normalization", () => {
  it("defaults to the single-page editor and simple mode", () => {
    const store = useSettingsStore();
    expect(store.appearanceSetting.isSimpleMode).toBe(true);
    expect(store.appearanceSetting.editorGroupingMode).toBe("disabled");
    expect(store.appearanceSetting.editorCommonDisplayMode).toBe("expanded");
    expect(store.appearanceSetting.manualSubscriptionsDisplayMode).toBe("collapsed");
    expect(store.appearanceSetting.actionButtonsDisplayMode).toBe("responsive");
  });

  it("ignores a stored editor grouping mode unless explicitly chosen", () => {
    const store = useSettingsStore();
    store.applyAppearanceSetting({ editorGroupingMode: "always" } as any);
    expect(store.appearanceSetting.editorGroupingMode).toBe("disabled");

    store.applyAppearanceSetting({
      editorGroupingMode: "always",
      editorGroupingModeExplicit: true,
    } as any);
    expect(store.appearanceSetting.editorGroupingMode).toBe("always");
    expect(localStorage.getItem("appearanceSetting.editorGroupingMode")).toBe("always");
    expect(localStorage.getItem("appearanceSetting.editorGroupingModeExplicit")).toBe("1");
  });

  it("normalizes invalid display modes and caches tab-bar flags", () => {
    const store = useSettingsStore();
    store.applyAppearanceSetting({
      editorCommonDisplayMode: "bogus",
      manualSubscriptionsDisplayMode: "bogus",
      actionButtonsDisplayMode: "bogus",
      istabBar: true,
      istabBar2: false,
      istabBar3: true,
      listPageViewMode: "dual-column",
      useNarrowModeOnWideScreen: true,
    } as any);
    expect(store.appearanceSetting.editorCommonDisplayMode).toBe("expanded");
    expect(store.appearanceSetting.isEditorCommon).toBe(true);
    expect(store.appearanceSetting.manualSubscriptionsDisplayMode).toBe("collapsed");
    expect(store.appearanceSetting.actionButtonsDisplayMode).toBe("responsive");
    expect(localStorage.getItem("appearanceSetting.istabBar")).toBe("1");
    expect(localStorage.getItem("appearanceSetting.istabBar2")).toBe("0");
    expect(localStorage.getItem("appearanceSetting.listPageViewMode")).toBe("dual-column");
    expect(localStorage.getItem("appearanceSetting.useNarrowModeOnWideScreen")).toBe("1");
  });

  it("hidden editor-common mode flips isEditorCommon off", () => {
    const store = useSettingsStore();
    store.applyAppearanceSetting({ editorCommonDisplayMode: "hidden" } as any);
    expect(store.appearanceSetting.isEditorCommon).toBe(false);
  });
});

describe("settings store fetch/change", () => {
  it("fetchSettings maps the payload and normalizes tags/strategy", async () => {
    settingsApi.getSettings.mockResolvedValue(ok({
      defaultUserAgent: "ua",
      backendRequestConcurrency: 3,
      gistDownloadTokenStrategy: "bogus",
      tagOrder: [" jp ", "jp", "fast"],
      customTags: "a,b",
      theme: { auto: false, name: "dark", dark: "dark", light: "light" },
      appearanceSetting: { isSimpleMode: false },
    }));
    const store = useSettingsStore();
    await store.fetchSettings();
    expect(store.defaultUserAgent).toBe("ua");
    expect(store.backendRequestConcurrency).toBe("3");
    expect(store.gistDownloadTokenStrategy).toBe("ask");
    expect(store.tagOrder).toEqual(["jp", "fast"]);
    expect(store.hasFetchedSettings).toBe(true);
    expect(store.hasRemoteAppearanceSetting).toBe(true);
    expect(store.appearanceSetting.isSimpleMode).toBe(false);
    expect(localStorage.getItem("appearanceSetting.isSimpleMode")).toBe("0");
  });

  it("fetchSettings failure notifies and stays unfetched", async () => {
    settingsApi.getSettings.mockResolvedValue({ data: { status: "failed" } });
    const store = useSettingsStore();
    await store.fetchSettings();
    expect(store.hasFetchedSettings).toBe(false);
    expect(showNotify).toHaveBeenCalledWith(expect.objectContaining({ type: "danger" }));
  });

  it("changeSettings reports the backend error message", async () => {
    settingsApi.setSettings.mockResolvedValue({
      data: { status: "failed", error: { message: "nope" } },
    });
    const store = useSettingsStore();
    await expect(store.changeSettings({} as any)).resolves.toBe(false);
    expect(showNotify).toHaveBeenCalledWith({ title: "nope", type: "danger" });
  });

  it("normalizeGistDownloadTokenStrategy only accepts known values", () => {
    expect(normalizeGistDownloadTokenStrategy("keep")).toBe("keep");
    expect(normalizeGistDownloadTokenStrategy("overwrite")).toBe("overwrite");
    expect(normalizeGistDownloadTokenStrategy(undefined)).toBe("ask");
  });
});

describe("settings store tag mutations roll back on failure", () => {
  it("changeCustomTags restores the previous tags when the API fails", async () => {
    const store = useSettingsStore();
    store.customTags = ["old"];
    store.tagOrder = ["old"];
    settingsApi.setSettings.mockRejectedValue(new Error("down"));
    await expect(store.changeCustomTags(["new"], { tagOrder: ["new"] })).resolves.toBe(false);
    expect(store.customTags).toEqual(["old"]);
    expect(store.tagOrder).toEqual(["old"]);
  });

  it("changeTagOrder adopts the server-normalized order", async () => {
    const store = useSettingsStore();
    settingsApi.setSettings.mockResolvedValue(ok({ tagOrder: ["b", "a", "b"] }));
    await expect(store.changeTagOrder(["a", "b"])).resolves.toBe(true);
    expect(store.tagOrder).toEqual(["b", "a"]);
    expect(settingsApi.setSettings).toHaveBeenCalledWith({ tagOrder: ["a", "b"] });
  });

  it("changeAppearanceSetting sends only the changed keys", async () => {
    const store = useSettingsStore();
    settingsApi.setSettings.mockResolvedValue(ok({
      appearanceSetting: { isSimpleMode: false },
    }));
    await store.changeAppearanceSetting({
      appearanceSetting: {
        isSimpleMode: false,
        editorGroupingMode: store.appearanceSetting.editorGroupingMode,
      },
    } as any);
    const sent = settingsApi.setSettings.mock.calls[0][0];
    expect(sent.appearanceSetting).toEqual({ isSimpleMode: false });
    expect(store.appearanceSetting.isSimpleMode).toBe(false);
  });
});
