import { mount } from "@vue/test-utils";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import FontAwesomeIcon from "@/components/FontAwesomeIcon.vue";
import { faIcons } from "@/components/fontAwesomeIcons";

// The lightweight FontAwesomeIcon replaces @fortawesome/vue-fontawesome
// + fontawesome-svg-core. These tests pin the rendered output to what
// that runtime produced for the forms used across the ~134 usages, and
// keep the registered icon list aligned with the templates.

describe("FontAwesomeIcon rendering", () => {
  it("renders the same svg the FA runtime produced", () => {
    const wrapper = mount(FontAwesomeIcon, {
      props: { icon: "fa-solid fa-plus" },
    });
    const svg = wrapper.find("svg");
    expect(svg.exists()).toBe(true);
    expect(svg.attributes("aria-hidden")).toBe("true");
    expect(svg.attributes("focusable")).toBe("false");
    expect(svg.attributes("data-prefix")).toBe("fas");
    expect(svg.attributes("data-icon")).toBe("plus");
    expect(svg.attributes("role")).toBe("img");
    expect(svg.attributes("xmlns")).toBe("http://www.w3.org/2000/svg");
    expect(svg.attributes("viewBox")).toBe("0 0 448 512");
    expect(svg.classes()).toEqual(["svg-inline--fa", "fa-plus"]);
    const path = svg.find("path");
    expect(path.attributes("fill")).toBe("currentColor");
    expect(path.attributes("d")).toBe(faIcons.plus.icon[4]);
  });

  it("accepts the fa-icon prefix form used in ActionBlock", () => {
    const wrapper = mount(FontAwesomeIcon, {
      props: { icon: "fa-icon fa-plus" },
    });
    expect(wrapper.find("svg").attributes("data-icon")).toBe("plus");
  });

  it("reacts to dynamic icon changes (eye / eye-slash toggle)", async () => {
    const wrapper = mount(FontAwesomeIcon, {
      props: { icon: "fa-solid fa-eye" },
    });
    expect(wrapper.find("svg").attributes("viewBox")).toBe("0 0 576 512");
    await wrapper.setProps({ icon: "fa-solid fa-eye-slash" });
    const svg = wrapper.find("svg");
    expect(svg.attributes("data-icon")).toBe("eye-slash");
    expect(svg.attributes("viewBox")).toBe("0 0 576 512");
    expect(svg.classes()).toContain("fa-eye-slash");
    expect(svg.find("path").attributes("d")).toBe(faIcons["eye-slash"].icon[4]);
  });

  it("renders a <title> child and aria-labelledby when titled", () => {
    const wrapper = mount(FontAwesomeIcon, {
      props: { icon: "fa-solid fa-toggle-on", title: "Simple mode" },
    });
    const svg = wrapper.find("svg");
    expect(svg.attributes("aria-hidden")).toBeUndefined();
    expect(svg.attributes("focusable")).toBeUndefined();
    const title = svg.find("title");
    expect(title.text()).toBe("Simple mode");
    expect(svg.attributes("aria-labelledby")).toBe(title.attributes("id"));
    expect(title.attributes("id")).toBeTruthy();
  });

  it("lets caller attrs override defaults and merges class", async () => {
    const onClick = vi.fn();
    const wrapper = mount(FontAwesomeIcon, {
      props: { icon: "fa-solid fa-trash-can" },
      attrs: {
        class: "fa-lg custom",
        role: "button",
        tabindex: "0",
        "aria-label": "Delete",
        onClick,
      },
    });
    const svg = wrapper.find("svg");
    expect(svg.classes()).toEqual([
      "svg-inline--fa",
      "fa-trash-can",
      "fa-lg",
      "custom",
    ]);
    expect(svg.attributes("role")).toBe("button");
    expect(svg.attributes("tabindex")).toBe("0");
    expect(svg.attributes("aria-label")).toBe("Delete");
    await svg.trigger("click");
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("renders nothing for an unregistered icon", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const wrapper = mount(FontAwesomeIcon, {
      props: { icon: "fa-solid fa-not-a-real-icon" },
    });
    expect(wrapper.find("svg").exists()).toBe(false);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("icon registry alignment", () => {
  const collectSources = (dir: string): string[] =>
    readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) return collectSources(full);
      return /\.(vue|ts)$/.test(entry) ? [full] : [];
    });

  it("registers exactly the icon names used in src templates", () => {
    const srcDir = join(__dirname, "..", "src");
    const used = new Set<string>();
    for (const file of collectSources(srcDir)) {
      if (file.endsWith("fontAwesomeIcons.ts")) continue;
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/fa-(?:solid|icon) fa-([a-z0-9-]+)/g)) {
        used.add(match[1]);
      }
    }
    expect([...used].sort()).toEqual(Object.keys(faIcons).sort());
  });
});
