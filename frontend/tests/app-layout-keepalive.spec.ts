import { mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { describe, expect, it, vi } from "vitest";

// AppLayout keeps the five tab pages alive; editor routes must still
// mount fresh. TabBar and the stores AppLayout reads are mocked.

vi.mock("@/components/TabBar.vue", async () => {
  const { defineComponent, h } = await import("vue");
  return { default: defineComponent({ setup: () => () => h("div", "tabbar") }) };
});
vi.mock("@/store/global", async () => {
  const { ref } = await import("vue");
  const state = { bottomSafeArea: ref(0) };
  return { useGlobalStore: () => state };
});
vi.mock("@/hooks/useWideScreenNarrowMode", async () => {
  const { ref } = await import("vue");
  return {
    useWideScreenNarrowMode: () => ({ shouldShowTabBar: ref(true) }),
  };
});

import AppLayout from "@/layout/AppLayout.vue";
import { useTabReactivated } from "@/hooks/useTabReactivated";

const tabPage = (name: string, onReactivated?: () => void) =>
  defineComponent({
    name,
    setup() {
      const count = ref(0);
      if (onReactivated) useTabReactivated(onReactivated);
      return () =>
        h(
          "button",
          { class: `page-${name}`, onClick: () => count.value++ },
          `${name}:${count.value}`,
        );
    },
  });

describe("AppLayout KeepAlive", () => {
  it("preserves tab state, refires reactivation, remounts editors", async () => {
    const reactivated = vi.fn();
    const editorMounts = vi.fn();
    const Editor = defineComponent({
      name: "SubEditor",
      setup() {
        editorMounts();
        const count = ref(0);
        return () =>
          h(
            "button",
            { class: "page-editor", onClick: () => count.value++ },
            `editor:${count.value}`,
          );
      },
    });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: "/",
          component: AppLayout,
          children: [
            { path: "/subs", component: tabPage("Sub", reactivated) },
            { path: "/files", component: tabPage("File") },
            { path: "/edit/subs/:id", component: Editor },
          ],
        },
      ],
    });
    await router.push("/subs");
    await router.isReady();
    const wrapper = mount(
      defineComponent({ setup: () => () => h(RouterView) }),
      { global: { plugins: [router] } },
    );
    const page = (cls: string) => wrapper.find(`.${cls}`);

    await page("page-Sub").trigger("click");
    expect(page("page-Sub").text()).toBe("Sub:1");
    expect(reactivated).not.toHaveBeenCalled();

    await router.push("/files");
    await nextTick();
    expect(page("page-File").exists()).toBe(true);
    expect(page("page-Sub").exists()).toBe(false);

    await router.push("/subs");
    await nextTick();
    // State survived the tab switch and the reactivation hook ran.
    expect(page("page-Sub").text()).toBe("Sub:1");
    expect(reactivated).toHaveBeenCalledTimes(1);

    await router.push("/edit/subs/a");
    await nextTick();
    await page("page-editor").trigger("click");
    expect(page("page-editor").text()).toBe("editor:1");
    await router.push("/subs");
    await nextTick();
    expect(page("page-Sub").text()).toBe("Sub:1");
    await router.push("/edit/subs/a");
    await nextTick();
    // Editors are not kept alive: fresh state on every visit.
    expect(page("page-editor").text()).toBe("editor:0");
    expect(editorMounts).toHaveBeenCalledTimes(2);
  });
});

describe("tab switch has no crossfade ghosting", () => {
  it("page wrapper is opaque and page root has no transition/animation", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const layout = readFileSync(
      resolve(process.cwd(), "src/layout/AppLayout.vue"),
      "utf8",
    );
    expect(layout).toContain("background: var(--background-color);");
    expect(layout).toContain("transition: none !important;");
    expect(layout).toContain("animation: none !important;");
    // No Vue <Transition> around the tab router-view either.
    expect(layout).not.toMatch(/<transition/i);
  });
});
