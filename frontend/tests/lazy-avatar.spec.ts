import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";

import LazyAvatar from "@/components/LazyAvatar.vue";

// LazyAvatar replaces nut-avatar for remote icons/avatars; pin the
// nut-avatar-compatible DOM and the lazy img attributes.

const nutIconStub = {
  props: ["name"],
  template: '<span class="nut-icon-stub" :data-name="name" />',
};
const global = { stubs: { "nut-icon": nutIconStub } };

describe("LazyAvatar", () => {
  it("renders a lazy, async-decoded img with nut-avatar classes/styles", () => {
    const wrapper = mount(LazyAvatar, {
      props: { size: "48", url: "https://example.com/icon.png", bgColor: "", alt: "" },
      attrs: { class: "sub-item-customer-icon" },
      global,
    });
    const root = wrapper.find(".nut-avatar");
    expect(root.classes()).toEqual([
      "nut-avatar",
      "nut-avatar-48",
      "nut-avatar-round",
      "sub-item-customer-icon",
    ]);
    expect(root.attributes("style")).toContain("width: 48px");
    expect(root.attributes("style")).toContain("height: 48px");
    const img = root.find("img");
    expect(img.attributes("src")).toBe("https://example.com/icon.png");
    expect(img.attributes("loading")).toBe("lazy");
    expect(img.attributes("decoding")).toBe("async");
    expect(img.attributes("alt")).toBe("");
  });

  it("emits onError so My can fall back from the GitHub avatar", async () => {
    const wrapper = mount(LazyAvatar, {
      props: { size: "72", url: "https://example.com/a.png", bgColor: "var(--card-color)" },
      global,
    });
    await wrapper.find("img").trigger("error");
    expect(wrapper.emitted("onError")).toHaveLength(1);
  });

  it("renders the icon branch when there is no url", () => {
    const wrapper = mount(LazyAvatar, {
      props: { size: "72", url: "", icon: "/avatar.svg" },
      global,
    });
    expect(wrapper.find("img").exists()).toBe(false);
    const icon = wrapper.find(".nut-icon-stub");
    expect(icon.exists()).toBe(true);
    expect(icon.attributes("data-name")).toBe("/avatar.svg");
    expect(icon.classes()).toContain("icon");
  });

  it("merges fallthrough style (editor chooser --icon-fit)", () => {
    const wrapper = mount(LazyAvatar, {
      props: { size: "36", url: "https://example.com/i.png", bgColor: "" },
      attrs: { style: { "--icon-fit": "contain" }, class: "icon" },
      global,
    });
    const root = wrapper.find(".nut-avatar");
    expect(root.attributes("style")).toContain("--icon-fit: contain");
    expect(root.attributes("style")).toContain("width: 36px");
    expect(root.classes()).toContain("icon");
  });
});
