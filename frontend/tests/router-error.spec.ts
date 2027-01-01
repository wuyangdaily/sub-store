import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";

// Router onError smoke test, separate file because it needs lazy route
// components that fail to load: a stale-chunk (dynamic import) failure
// must offer the PWA refresh dialog, other errors must not, and the
// dialog must not stack while one is already visible.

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
// Stale deploy: the lazy chunk no longer exists on the server.
// A throwing factory would be wrapped by vitest ("error when mocking a
// module") and lose the message, so throw from the default getter,
// which the router touches when resolving the lazy component.
vi.mock("@/views/share/Share.vue", () =>
  Object.defineProperty({}, "default", {
    enumerable: true,
    get() {
      throw new Error(
        "Failed to fetch dynamically imported module: /chunks/share-old.js",
      );
    },
  }),
);
// Unrelated lazy-load failure.
vi.mock("@/views/archive/Archive.vue", () =>
  Object.defineProperty({}, "default", {
    enumerable: true,
    get() {
      throw new Error("boom");
    },
  }),
);

vi.mock("@/api/env", () => ({ useEnvApi: () => ({ getEnv: vi.fn() }) }));
vi.mock("@/utils/initApp", () => ({ initStores: vi.fn() }));
vi.mock("@/store/global", () => {
  const state: any = {
    env: {},
    savedPositions: {},
    setSavedPositions(key: string, value: any) {
      state.savedPositions[key] = value;
    },
  };
  return { useGlobalStore: () => state };
});
vi.mock("@/store/subs", () => ({
  useSubsStore: () => ({ cancelFetchFlows: vi.fn() }),
}));
vi.mock("@/store/appNotify", () => {
  const showNotify = vi.fn();
  return { useAppNotifyStore: () => ({ showNotify }), __showNotify: showNotify };
});
vi.mock("@/locales", () => ({
  default: { global: { t: (key: string) => key } },
}));
vi.mock("@nutui/nutui", () => {
  const Dialog = vi.fn();
  return {
    Dialog,
    Toast: { loading: vi.fn(), hide: vi.fn() },
    __Dialog: Dialog,
  };
});

import router from "@/router";
// @ts-expect-error test-only export from the mock above
import { __Dialog } from "@nutui/nutui";

const flush = async () => {
  await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

const pushExpectingFailure = async (path: string) => {
  // vue-router reports lazy-load failures via onError and rejects the
  // push promise; either way navigation must not land on the route.
  await router.push(path).catch(() => undefined);
  await flush();
  expect(router.currentRoute.value.path).not.toBe(path);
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
});

describe("router onError (stale chunk recovery)", () => {
  it("ignores non-dynamic-import navigation errors", async () => {
    await router.push("/subs");
    await flush();
    await pushExpectingFailure("/archives");
    expect(__Dialog).not.toHaveBeenCalled();
  });

  it("offers the refresh dialog on dynamic import failure, once", async () => {
    await pushExpectingFailure("/shares");
    expect(__Dialog).toHaveBeenCalledTimes(1);
    const options = __Dialog.mock.calls[0][0];
    expect(options.title).toBe(
      "globalNotify.refresh.dynamicImportFailedTitle",
    );
    expect(options.content).toBe(
      "globalNotify.refresh.dynamicImportFailedContent",
    );
    expect(options.okText).toBe("globalNotify.refresh.reloadNow");
    expect(options.cancelText).toBe("globalNotify.refresh.backHome");
    expect(options.closeOnClickOverlay).toBe(false);

    // A second failure while the dialog is visible must not stack.
    await pushExpectingFailure("/shares");
    expect(__Dialog).toHaveBeenCalledTimes(1);

    // Closing resets the guard so a later failure prompts again.
    expect(options.beforeClose()).toBe(true);
    await pushExpectingFailure("/shares");
    expect(__Dialog).toHaveBeenCalledTimes(2);
    // Leave the module-level visible flag reset for the next test.
    __Dialog.mock.calls[1][0].beforeClose();
  });

  it("cancel returns home; ok resets PWA cache and reloads", async () => {
    const reload = vi.fn();
    const original = Object.getOwnPropertyDescriptor(window, "location");
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...window.location, reload, href: "http://localhost/" },
    });
    try {
      await pushExpectingFailure("/shares");
      expect(__Dialog).toHaveBeenCalledTimes(1);
      const options = __Dialog.mock.calls[0][0];

      await options.onCancel();
      await flush();
      expect(router.currentRoute.value.path).toBe("/subs");

      await pushExpectingFailure("/shares");
      expect(__Dialog).toHaveBeenCalledTimes(2);
      vi.useFakeTimers();
      try {
        await __Dialog.mock.calls[1][0].onOk();
        // No SW/Cache Storage in jsdom: reset still schedules reload.
        await vi.advanceTimersByTimeAsync(1000);
        expect(reload).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    } finally {
      if (original) Object.defineProperty(window, "location", original);
    }
  });
});
