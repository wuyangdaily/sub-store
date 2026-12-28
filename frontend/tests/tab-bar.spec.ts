import { mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";

// TabBar only reads a few store fields; mock the stores so the test does
// not drag in the API layer / NutUI. State objects are exported from the
// mocks so each test can tweak them before mounting.
vi.mock("@/store/global", async () => {
  const { ref } = await import("vue");
  const state = {
    bottomSafeArea: ref(0),
    env: ref<any>({ hasNewVersion: false, feature: { share: true } }),
  };
  return { useGlobalStore: () => state, __state: state };
});

vi.mock("@/store/settings", async () => {
  const { ref } = await import("vue");
  const state = {
    appearanceSetting: ref<any>({}),
    hasFetchedSettings: ref(true),
    hasCachedAppearanceNavigationSetting: ref(false),
  };
  return { useSettingsStore: () => state, __state: state };
});

vi.mock("@/hooks/useWideScreenNarrowMode", async () => {
  const { ref } = await import("vue");
  return {
    useWideScreenNarrowMode: () => ({
      isWideScreenNarrowModeActive: ref(false),
    }),
  };
});

import TabBar from "@/components/TabBar.vue";
// @ts-expect-error test-only export from the mock above
import { __state as globalState } from "@/store/global";
// @ts-expect-error test-only export from the mock above
import { __state as settingsState } from "@/store/settings";

const NutTabbarStub = defineComponent({
  name: "NutTabbar",
  props: { visible: { type: Number, default: 0 } },
  setup: (_props, { slots }) => () =>
    h("div", { class: "nut-tabbar-stub" }, slots.default?.()),
});

const NutTabbarItemStub = defineComponent({
  name: "NutTabbarItem",
  props: {
    to: { type: String, default: "" },
    icon: { type: String, default: "" },
    dot: { type: Boolean, default: false },
  },
  setup: (props, { slots }) => () =>
    h(
      "div",
      { class: "nut-tabbar-item-stub", "data-to": props.to, "data-icon": props.icon },
      slots.icon?.(),
    ),
});

const mountAt = async (path: string) => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ["/subs", "/files", "/shares", "/archives", "/my", "/settings"].map(
      (p) => ({ path: p, component: defineComponent(() => () => h("div")) }),
    ),
  });
  await router.push(path);
  await router.isReady();
  return mount(TabBar, {
    global: {
      plugins: [router],
      mocks: { $t: (key: string) => key },
      stubs: {
        "nut-tabbar": NutTabbarStub,
        "nut-tabbar-item": NutTabbarItemStub,
      },
    },
  });
};

const items = (wrapper: Awaited<ReturnType<typeof mountAt>>) =>
  wrapper.findAll(".nut-tabbar-item-stub");

describe("TabBar", () => {
  beforeEach(() => {
    globalState.env.value = { hasNewVersion: false, feature: { share: true } };
    settingsState.appearanceSetting.value = {};
    settingsState.hasFetchedSettings.value = true;
    settingsState.hasCachedAppearanceNavigationSetting.value = false;
  });

  it("renders the five tabs in order: subs, files, shares, archives, my", async () => {
    const wrapper = await mountAt("/subs");
    const tabs = items(wrapper);
    expect(tabs).toHaveLength(5);
    expect(tabs.map((t) => t.attributes("data-to"))).toEqual([
      "/subs",
      "/files",
      "/shares",
      "/archives",
      "/my",
    ]);
    // Font icons for subs/files/my; outline SVGs for shares/archives.
    expect(tabs.map((t) => t.attributes("data-icon"))).toEqual([
      "link",
      "category",
      "",
      "",
      "setting",
    ]);
    expect(wrapper.findAll(".outline-tab-icon")).toHaveLength(2);
    // Icon-only tabs carry localized aria-labels (mocked $t echoes keys).
    expect(tabs.map((t) => t.attributes("aria-label"))).toEqual([
      "tabBar.sub",
      "tabBar.file",
      "tabBar.share",
      "tabBar.archive",
      "tabBar.my",
    ]);
    for (const tab of tabs) {
      expect((tab.element as HTMLElement).style.display).not.toBe("none");
    }
  });

  it.each([
    ["/subs", 0],
    ["/files", 1],
    ["/shares", 2],
    ["/archives", 3],
    ["/my", 4],
    ["/settings", 4],
  ])("marks tab %s active (index %i)", async (path, index) => {
    const wrapper = await mountAt(path);
    expect(wrapper.findComponent(NutTabbarStub).props("visible")).toBe(index);
  });

  it("hides files/share tabs when appearance settings say so", async () => {
    settingsState.appearanceSetting.value = { istabBar2: true, istabBar3: true };
    const wrapper = await mountAt("/subs");
    const tabs = items(wrapper);
    expect((tabs[1].element as HTMLElement).style.display).toBe("none");
    expect((tabs[2].element as HTMLElement).style.display).toBe("none");
    expect((tabs[0].element as HTMLElement).style.display).not.toBe("none");
  });

  it("hides the share tab when the backend reports no share feature", async () => {
    globalState.env.value = { hasNewVersion: false, feature: { share: false } };
    const wrapper = await mountAt("/subs");
    expect((items(wrapper)[2].element as HTMLElement).style.display).toBe("none");
  });
});
