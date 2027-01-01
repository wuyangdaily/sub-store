import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Store smoke tests: real Pinia stores, with only the network/API layer
// mocked out (same approach as cloudflare-adapter.spec.ts). The point is
// that store state, getters, localStorage persistence and the
// fetch-into-state actions keep working, not full coverage.

vi.mock("@/api/env", () => {
  const getEnv = vi.fn();
  const checkFrontendUpdate = vi.fn().mockResolvedValue(null);
  return {
    useEnvApi: () => ({ getEnv }),
    checkFrontendUpdate,
    __getEnv: getEnv,
  };
});

vi.mock("@/api", () => ({ default: { defaults: { baseURL: "" } } }));

vi.mock("@/utils/initApp", () => {
  const initStores = vi.fn().mockResolvedValue(undefined);
  return { initStores, __initStores: initStores };
});

vi.mock("@/hooks/useHostAPI", () => ({ getHostAPIUrl: () => "" }));

vi.mock("@/api/subs", () => {
  const api = { getSubs: vi.fn(), getCollections: vi.fn(), getOne: vi.fn() };
  return { useSubsApi: () => api, __api: api };
});

vi.mock("@/api/files", () => {
  const api = { getFiles: vi.fn(), getWholeFile: vi.fn() };
  return { useFilesApi: () => api, __api: api };
});

vi.mock("@/api/share", () => {
  const api = { getShares: vi.fn() };
  return { useShareApi: () => api, __api: api };
});

vi.mock("@/store/appNotify", () => {
  const showNotify = vi.fn();
  return { useAppNotifyStore: () => ({ showNotify }), __showNotify: showNotify };
});

import service from "@/api";
// @ts-expect-error test-only export from the mock above
import { __getEnv } from "@/api/env";
// @ts-expect-error test-only export from the mock above
import { __api as filesApi } from "@/api/files";
// @ts-expect-error test-only export from the mock above
import { __api as shareApi } from "@/api/share";
// @ts-expect-error test-only export from the mock above
import { __api as subsApi } from "@/api/subs";
import { useCodeStore } from "@/store/codeStore";
import { useGlobalStore } from "@/store/global";
import { useListPageViewStore } from "@/store/listPageView";
import { useListSearchStore } from "@/store/listSearch";
import { useMethodStore } from "@/store/methodStore";
import { useSubsStore } from "@/store/subs";
import { useSystemStore } from "@/store/system";
// @ts-expect-error test-only export from the mock above
import { __initStores } from "@/utils/initApp";

const ok = (data: unknown) => ({ data: { status: "success", data } });

beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
  vi.clearAllMocks();
  (service as any).defaults.baseURL = "";
  // jsdom has no matchMedia; the system store reads it at creation.
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as any;
});

describe("global store", () => {
  it("defaults from empty localStorage", () => {
    const store = useGlobalStore();
    expect(store.isLoading).toBe(true);
    expect(store.env).toEqual({});
    expect(store.isSimpleMode).toBe(true);
    expect(store.isEditorCommon).toBe(true);
    expect(store.subProgressStyle).toBe("hidden");
    expect(store.savedPositions).toEqual({});
    expect(store.defaultIconCollections.length).toBeGreaterThan(0);
  });

  it("restores persisted preferences from localStorage", () => {
    localStorage.setItem("isSimpleMode", "0");
    localStorage.setItem("isLr", "1");
    localStorage.setItem("subProgressStyle", "circle");
    localStorage.setItem("customIconCollections", JSON.stringify(["a"]));
    const store = useGlobalStore();
    expect(store.isSimpleMode).toBe(false);
    expect(store.isLeftRight).toBe(true);
    expect(store.subProgressStyle).toBe("circle");
    expect(store.customIconCollections).toEqual(["a"]);
  });

  it("setters persist (and clear) their localStorage keys", () => {
    const store = useGlobalStore();
    store.setSimpleMode(false);
    expect(localStorage.getItem("isSimpleMode")).toBe("0");
    store.setLeftRight(true);
    expect(localStorage.getItem("isLr")).toBe("1");
    store.setLeftRight(false);
    expect(localStorage.getItem("isLr")).toBeNull();
    store.setSubProgressStyle("bar");
    expect(localStorage.getItem("subProgressStyle")).toBe("bar");
    store.setSubProgressStyle("hidden");
    expect(localStorage.getItem("subProgressStyle")).toBeNull();
    store.setSavedPositions("/subs", { left: 0, top: 42 });
    expect(store.savedPositions["/subs"]).toEqual({ left: 0, top: 42 });
  });

  it("merges custom icon collections without duplicates", () => {
    const store = useGlobalStore();
    store.setCustomIconCollections(["a", "b"]);
    store.setCustomIconCollections(["b", "c"]);
    expect(store.customIconCollections).toEqual(["a", "b", "c"]);
    expect(JSON.parse(localStorage.getItem("customIconCollections")!)).toEqual([
      "a",
      "b",
      "c",
    ]);
    store.setCustomIconCollections([]);
    expect(store.customIconCollections).toEqual([]);
    expect(localStorage.getItem("customIconCollections")).toBeNull();
  });

  it("setEnv stores a successful env payload", async () => {
    __getEnv.mockResolvedValue(
      ok({ backend: "cloudflare", version: "2.35.0" }),
    );
    const store = useGlobalStore();
    const env = await store.setEnv();
    expect(env?.backend).toBe("cloudflare");
    expect(store.env.version).toBe("2.35.0");
    expect(store.isDockerDeployment).toBe(false);
  });

  it("setEnv returns null on failure, throws in strict mode", async () => {
    __getEnv.mockResolvedValue({ data: { status: "failed", data: null } });
    const store = useGlobalStore();
    await expect(store.setEnv()).resolves.toBeNull();
    expect(store.env).toEqual({});
    await expect(store.setEnv({ strict: true })).rejects.toThrow(
      "ENV_LOAD_FAILED",
    );
  });

  it("setHostAPI repoints the API service and reloads stores", async () => {
    const store = useGlobalStore();
    store.env = { backend: "old" } as any;
    await store.setHostAPI("https://backend.example.com");
    expect(store.ishostApi).toBe("https://backend.example.com");
    expect((service as any).defaults.baseURL).toBe(
      "https://backend.example.com",
    );
    expect(store.env).toEqual({});
    expect(__initStores).toHaveBeenCalledWith(true, true, true);
  });

  it("setHostAPI with skipInit does not reload stores", async () => {
    const store = useGlobalStore();
    await store.setHostAPI("https://backend.example.com", { skipInit: true });
    expect(store.ishostApi).toBe("https://backend.example.com");
    expect(__initStores).not.toHaveBeenCalled();
  });
});

describe("subs store", () => {
  it("starts empty; getters track inserted data", () => {
    const store = useSubsStore();
    expect(store.hasSubs).toBe(false);
    expect(store.hasCollections).toBe(false);
    expect(store.hasFiles).toBe(false);
    expect(store.hasShares).toBe(false);
    store.subs = [{ name: "a" }, { name: "b" }] as any;
    store.collections = [{ name: "c" }] as any;
    store.files = [{ name: "f" }] as any;
    store.shares = [{ token: "t1" }] as any;
    expect(store.hasSubs).toBe(true);
    expect(store.getOneSub("b")?.name).toBe("b");
    expect(store.getOneSub("missing")).toBeUndefined();
    expect(store.getOneCollection("c")?.name).toBe("c");
    expect(store.getOneFile("f")?.name).toBe("f");
    expect(store.getOneShare("t1")?.token).toBe("t1");
  });

  it("fetchSubsData fills subs/collections/files/shares", async () => {
    subsApi.getSubs.mockResolvedValue(ok([{ name: "a", tag: "X, Y" }]));
    subsApi.getCollections.mockResolvedValue(ok([{ name: "c" }]));
    filesApi.getFiles.mockResolvedValue(ok([{ name: "f" }]));
    shareApi.getShares.mockResolvedValue(
      ok([{ token: "t1", tag: ["S"], count: "3", usedCount: 1 }]),
    );
    const store = useSubsStore();
    await expect(store.fetchSubsData()).resolves.toBe(true);
    expect(store.subs[0].name).toBe("a");
    expect(store.subs[0].tag).toEqual(["X", "Y"]);
    expect(store.collections).toHaveLength(1);
    expect(store.files).toHaveLength(1);
    expect(store.shares[0].tag).toEqual(["S"]);
    expect(store.shares[0].count).toBe(3);
  });

  it("fetchSubsData reports partial failure but keeps what loaded", async () => {
    subsApi.getSubs.mockResolvedValue(ok([{ name: "a" }]));
    subsApi.getCollections.mockRejectedValue(new Error("down"));
    filesApi.getFiles.mockResolvedValue({ data: { status: "failed" } });
    shareApi.getShares.mockResolvedValue(ok([]));
    const store = useSubsStore();
    await expect(store.fetchSubsData()).resolves.toBe(false);
    expect(store.subs).toHaveLength(1);
    expect(store.collections).toEqual([]);
    expect(store.files).toEqual([]);
  });

  it("setOneData / updateOneData replace a single record", async () => {
    const store = useSubsStore();
    store.subs = [{ name: "a", remark: "old" }] as any;
    store.setOneData("subs", "a", { name: "a", remark: "new" });
    expect((store.subs[0] as any).remark).toBe("new");
    store.setOneData("subs", "missing", { name: "missing" });
    expect(store.subs).toHaveLength(1);

    subsApi.getOne.mockResolvedValue(ok({ name: "a", remark: "fetched" }));
    await store.updateOneData("subs", "a");
    expect(subsApi.getOne).toHaveBeenCalledWith("sub", "a");
    expect((store.subs[0] as any).remark).toBe("fetched");
  });

  it("cancelFetchFlows is a safe no-op; fetchFlows skips outside /subs", async () => {
    const store = useSubsStore();
    expect(() => store.cancelFetchFlows()).not.toThrow();
    // jsdom starts on "/", not "/subs".
    await expect(store.fetchFlows()).resolves.toBeUndefined();
  });
});

describe("small UI stores", () => {
  it("listSearch opens, normalizes and closes on route change", () => {
    const store = useListSearchStore();
    expect(store.hasQuery).toBe(false);
    store.open("/subs");
    store.setQuery("  Foo ");
    expect(store.isSearchOpen).toBe(true);
    expect(store.normalizedQuery).toBe("foo");
    expect(store.hasQuery).toBe(true);
    store.syncRoute("/subs", true);
    expect(store.isSearchOpen).toBe(true);
    store.syncRoute("/files", true);
    expect(store.isSearchOpen).toBe(false);
    expect(store.query).toBe("");
    store.open("/files");
    store.syncRoute("/files", false);
    expect(store.isSearchOpen).toBe(false);
  });

  it("listPageView locks/unlocks single column per route", () => {
    const store = useListPageViewStore();
    expect(store.hasSingleColumnLock).toBe(false);
    store.lockToSingleColumn("/subs");
    expect(store.hasSingleColumnLock).toBe(true);
    store.unlockSingleColumn("/files");
    expect(store.hasSingleColumnLock).toBe(true);
    store.unlockSingleColumn("/subs");
    expect(store.hasSingleColumnLock).toBe(false);
  });

  it("codeStore holds editor text per id", () => {
    const store = useCodeStore();
    store.setEditCode("sub:a", "hello");
    store.setEditCode("sub:b", { toString: () => "world" });
    store.setEditCode("sub:c", null as any);
    expect(store.EditCode).toEqual({
      "sub:a": "hello",
      "sub:b": "world",
      "sub:c": "",
    });
    store.CodeClear("sub:a", true);
    expect(store.CodeClear["sub:a"]).toBe(true);
  });

  it("methodStore registers, invokes and removes methods", () => {
    const store = useMethodStore();
    const fn = vi.fn();
    expect(store.hasMethod("refresh")).toBe(false);
    store.invokeMethod("refresh");
    store.registerMethod("refresh", fn);
    expect(store.hasMethod("refresh")).toBe(true);
    store.invokeMethod("refresh", 1, "x");
    expect(fn).toHaveBeenCalledWith(1, "x");
    store.removeMethod("refresh");
    expect(store.hasMethod("refresh")).toBe(false);
  });

  it("system store derives nav metrics and tracks resize", () => {
    const store = useSystemStore();
    expect(store.isPWA).toBe(false);
    expect(store.navBarHeight).toBe("56px");
    expect(store.navBartop).toBe("0px");
    store.setIsPWA(true);
    // jsdom defaults to landscape; the PWA top inset applies in portrait.
    store.isLandscape = false;
    expect(store.navBarHeight).toBe("125px");
    expect(store.navBartop).toBe("85px");
    store.setStatusBarHeight(24);
    expect(store.statusBarHeight).toBe(24);
    store.handleResize();
    expect(store.screenWidth).toBe(window.innerWidth);
    expect(store.screenHeight).toBe(window.innerHeight);
  });
});
