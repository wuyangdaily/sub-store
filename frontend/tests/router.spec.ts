import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

// Router smoke tests against the real route table + guards. Page
// components and the API/store layer are mocked so navigation does not
// drag in NutUI or the network; the lazy NotFound route is left real
// (it only depends on vue-router) to prove unknown paths resolve.

vi.mock("@/layout/AppLayout.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return {
    default: defineComponent({
      name: "AppLayout",
      setup: () => () => h("div", "layout"),
    }),
  };
});
vi.mock("@/views/Sub.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return { default: defineComponent({ setup: () => () => h("div", "sub") }) };
});
vi.mock("@/views/File.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return { default: defineComponent({ setup: () => () => h("div", "file") }) };
});
vi.mock("@/views/My.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return { default: defineComponent({ setup: () => () => h("div", "my") }) };
});

vi.mock("@/api/env", () => {
  const getEnv = vi.fn();
  return { useEnvApi: () => ({ getEnv }), __getEnv: getEnv };
});

vi.mock("@/utils/initApp", () => {
  const initStores = vi.fn().mockResolvedValue(undefined);
  return { initStores, __initStores: initStores };
});

vi.mock("@/store/global", () => {
  const state: any = {
    env: {},
    savedPositions: {},
    setSavedPositions(key: string, value: any) {
      state.savedPositions[key] = value;
    },
  };
  return { useGlobalStore: () => state, __state: state };
});

vi.mock("@/store/subs", () => {
  const cancelFetchFlows = vi.fn();
  return {
    useSubsStore: () => ({ cancelFetchFlows }),
    __cancelFetchFlows: cancelFetchFlows,
  };
});

vi.mock("@/store/appNotify", () => {
  const showNotify = vi.fn();
  return { useAppNotifyStore: () => ({ showNotify }), __showNotify: showNotify };
});

vi.mock("@/locales", () => ({
  default: { global: { t: (key: string) => key } },
}));

vi.mock("@nutui/nutui", () => {
  const Dialog = vi.fn();
  const Toast = { loading: vi.fn(), hide: vi.fn() };
  return { Dialog, Toast, __Dialog: Dialog, __Toast: Toast };
});

// @ts-expect-error test-only export from the mock above
import { __getEnv } from "@/api/env";
import router from "@/router";
// @ts-expect-error test-only export from the mock above
import { __state as globalState } from "@/store/global";
// @ts-expect-error test-only export from the mock above
import { __cancelFetchFlows } from "@/store/subs";
// @ts-expect-error test-only export from the mock above
import { __initStores } from "@/utils/initApp";
// @ts-expect-error test-only export from the mock above
import { __Toast } from "@nutui/nutui";


const flush = async () => {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

beforeAll(() => {
  window.scrollTo = vi.fn() as any;
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  }) as any;
});

beforeEach(() => {
  vi.clearAllMocks();
  globalState.env = {};
  globalState.savedPositions = {};
  document.title = "";
});

describe("route table", () => {
  it("has the five tab routes with needTabBar meta", () => {
    for (const path of ["/subs", "/files", "/shares", "/archives", "/my"]) {
      const resolved = router.resolve(path);
      expect(resolved.path).toBe(path);
      expect(resolved.meta.needTabBar).toBe(true);
    }
  });

  it("redirects /, /tools and /logs to /subs", async () => {
    // resolve() does not follow redirects; check the records, then
    // prove it by navigating.
    for (const path of ["/", "/tools", "/logs"]) {
      const record = router.getRoutes().find((route) => route.path === path);
      expect(record?.redirect).toBe("/subs");
    }
    await router.push("/tools");
    await flush();
    expect(router.currentRoute.value.path).toBe("/subs");
    expect(router.currentRoute.value.redirectedFrom?.path).toBe("/tools");
    await router.push("/logs");
    await flush();
    expect(router.currentRoute.value.path).toBe("/subs");
  });

  it("resolves editor routes with typed params, without loading them", () => {
    const sub = router.resolve("/edit/subs/abc");
    expect(sub.params).toEqual({ editType: "subs", id: "abc" });
    expect(sub.meta.title).toBe("subEditor");
    expect(sub.meta.needTabBar).toBe(false);

    const collection = router.resolve("/edit/collections/xyz");
    expect(collection.params).toEqual({ editType: "collections", id: "xyz" });

    const file = router.resolve("/edit/files/f1");
    expect(file.params).toEqual({ editType: "files", id: "f1" });
    expect(file.meta.title).toBe("fileEditor");

    const share = router.resolve("/edit/shares/s1");
    expect(share.params).toEqual({ name: "s1" });
    expect(share.meta.title).toBe("shareEditor");
  });

  it("sends unknown paths and bad editor types to NotFound", () => {
    for (const path of ["/nope", "/edit/bogus/abc", "/settings/nope"]) {
      const resolved = router.resolve(path);
      expect(resolved.meta.title).toBe("notFound");
      expect(resolved.matched.length).toBeGreaterThan(0);
    }
    expect(router.resolve("/404").meta.title).toBe("notFound");
  });
});

describe("navigation guards", () => {
  it("sets the title and keeps flow fetching alive on /subs", async () => {
    await router.push("/my");
    await flush();
    vi.clearAllMocks();
    document.title = "";
    await router.push("/subs");
    await flush();
    expect(router.currentRoute.value.path).toBe("/subs");
    expect(document.title).toBe("Sub-Store");
    expect(__cancelFetchFlows).not.toHaveBeenCalled();
  });

  it("cancels flow fetching when leaving /subs and saves scroll pos", async () => {
    await router.push("/subs");
    vi.clearAllMocks();
    await router.push("/files");
    await flush();
    expect(router.currentRoute.value.path).toBe("/files");
    expect(__cancelFetchFlows).toHaveBeenCalledTimes(1);
    // Tab switch: saved position is reset to top, not the live scroll.
    expect(globalState.savedPositions["/subs"]).toEqual({ left: 0, top: 0 });
    expect(window.scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ top: 0 }),
    );
  });

  it("navigates to an unknown path (real lazy NotFound loads)", async () => {
    await router.push("/definitely-not-a-page");
    await flush();
    expect(router.currentRoute.value.path).toBe("/definitely-not-a-page");
    expect(router.currentRoute.value.meta.title).toBe("notFound");
    expect(__cancelFetchFlows).toHaveBeenCalled();
  });

  it("restores the saved scroll position coming from a non-tab route", async () => {
    await router.push("/404");
    await flush();
    globalState.savedPositions["/files"] = { left: 0, top: 123 };
    (window.scrollTo as any).mockClear();
    await router.push("/files");
    await flush();
    expect(window.scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ top: 123 }),
    );
  });

  it("does not probe env before the backend is known", async () => {
    globalState.env = {};
    await router.push("/my");
    await flush();
    expect(__getEnv).not.toHaveBeenCalled();
    expect(__initStores).not.toHaveBeenCalled();
  });

  it("probes env on navigation and stays put when backend is unchanged", async () => {
    globalState.env = { backend: "cloudflare", version: "2.35.0" };
    __getEnv.mockResolvedValue({
      data: {
        status: "success",
        data: { backend: "cloudflare", version: "2.35.0" },
      },
    });
    await router.push("/subs");
    await flush();
    expect(__getEnv).toHaveBeenCalled();
    expect(__initStores).not.toHaveBeenCalled();
    expect(__Toast.loading).not.toHaveBeenCalled();
  });

  it("reloads stores when the backend/version changes underfoot", async () => {
    globalState.env = { backend: "cloudflare", version: "2.35.0" };
    __getEnv.mockResolvedValue({
      data: {
        status: "success",
        data: { backend: "cloudflare", version: "9.9.9" },
      },
    });
    await router.push("/files");
    await flush();
    expect(__Toast.loading).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ id: "fetchLoading" }),
    );
    expect(__initStores).toHaveBeenCalledWith(false, true, true);
    expect(__Toast.hide).toHaveBeenCalledWith("fetchLoading");
  });
});
