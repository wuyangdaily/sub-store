import { mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "vue-i18n";

import TokenDialog from "@/components/TokenDialog.vue";
import zh from "@/locales/zh";
import { ADMIN_TOKEN_STORAGE_KEY, adminTokenState } from "@/utils/adminToken";

const mountDialog = (modelValue = true) =>
  mount(TokenDialog, {
    props: { modelValue },
    attachTo: document.body,
    global: {
      plugins: [
        createI18n({ legacy: false, locale: "zh", messages: { zh } }),
      ],
    },
  });

// The dialog teleports to <body>, so query the document, not the wrapper.
const overlay = () => document.querySelector(".token-overlay");
const saveButton = () =>
  document.querySelector<HTMLButtonElement>(".token-save");
const input = () => document.querySelector<HTMLInputElement>(".token-input");

const typeToken = async (wrapper: ReturnType<typeof mountDialog>, value: string) => {
  const el = input();
  if (!el) throw new Error("token input not rendered");
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  await wrapper.vm.$nextTick();
};

describe("TokenDialog", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200 })));
    localStorage.clear();
    adminTokenState.value = "";
    document.body.innerHTML = "";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  it("renders overlay, card, title and save button when open", () => {
    const wrapper = mountDialog();
    expect(overlay()).not.toBeNull();
    const card = document.querySelector(".token-card");
    expect(card?.getAttribute("role")).toBe("dialog");
    expect(document.querySelector(".token-title")?.textContent).toContain(
      zh.tokenDialog.title,
    );
    expect(saveButton()?.textContent).toContain(zh.tokenDialog.save);
    expect(input()?.type).toBe("password");
    wrapper.unmount();
  });

  it("renders nothing when closed", () => {
    const wrapper = mountDialog(false);
    expect(overlay()).toBeNull();
    wrapper.unmount();
  });

  it("disables save for empty or whitespace-only token", async () => {
    const wrapper = mountDialog();
    expect(saveButton()?.disabled).toBe(true);
    await typeToken(wrapper, "   ");
    expect(saveButton()?.disabled).toBe(true);
    await typeToken(wrapper, "abc");
    expect(saveButton()?.disabled).toBe(false);
    wrapper.unmount();
  });

  it("stores the trimmed token and emits close + saved on save", async () => {
    const wrapper = mountDialog();
    await typeToken(wrapper, "  my-token  ");
    saveButton()?.click();
    await vi.waitFor(() =>
      expect(localStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe("my-token"),
    );
    expect(adminTokenState.value).toBe("my-token");
    expect(wrapper.emitted("update:modelValue")).toEqual([[false]]);
    expect(wrapper.emitted("saved")).toHaveLength(1);
    wrapper.unmount();
  });

  it("focuses the input on open and traps Tab inside the card", async () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();
    const wrapper = mountDialog();
    await wrapper.vm.$nextTick();
    expect(document.activeElement).toBe(input());

    // Only the input is focusable while save is disabled and clear is
    // hidden: Tab and Shift+Tab both stay on it.
    const tab = () =>
      document
        .querySelector(".token-overlay")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
        );
    tab();
    expect(document.activeElement).toBe(input());

    await typeToken(wrapper, "x");
    // Focus order is now input -> clear -> save; from save, Tab wraps
    // back to the input instead of escaping to the page.
    saveButton()?.focus();
    tab();
    expect(document.activeElement).toBe(input());
    input()?.focus();
    document
      .querySelector(".token-overlay")
      ?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    expect(document.activeElement).toBe(saveButton());

    await wrapper.setProps({ modelValue: false });
    expect(document.activeElement).toBe(outside);
    wrapper.unmount();
  });

  it("saves on Enter and clears via the clear button", async () => {
    const wrapper = mountDialog();
    await typeToken(wrapper, "enter-token");
    input()?.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Enter", bubbles: true }),
    );
    await vi.waitFor(() =>
      expect(localStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe("enter-token"),
    );
    wrapper.unmount();

    const again = mountDialog();
    await typeToken(again, "x");
    document.querySelector<HTMLButtonElement>(".token-clear")?.click();
    await again.vm.$nextTick();
    expect(input()?.value).toBe("");
    expect(saveButton()?.disabled).toBe(true);
    again.unmount();
  });

  it("keeps dialog open and clears input on wrong token", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 401 })));
    const wrapper = mountDialog();
    await typeToken(wrapper, "wrong-token");
    saveButton()?.click();
    await vi.waitFor(() =>
      expect(document.querySelector(".token-error")?.textContent).toContain(
        zh.tokenDialog.invalid,
      ),
    );
    expect(overlay()).not.toBeNull();
    expect(input()?.value).toBe("");
    expect(localStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBeNull();
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    expect(wrapper.emitted("saved")).toBeUndefined();
    wrapper.unmount();
  });
});
