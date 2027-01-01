import { describe, expect, it, vi } from "vitest";

import { handleKeyboardClickActivation } from "@/utils/keyboardClick";

const keydown = (target: HTMLElement, key: string) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  Object.defineProperty(event, "target", { value: target });
  handleKeyboardClickActivation(event);
  return event;
};

describe("keyboard click activation", () => {
  it("activates role=button/switch/checkbox elements on Enter and Space", () => {
    for (const role of ["button", "switch", "checkbox"]) {
      const el = document.createElement("div");
      el.setAttribute("role", role);
      const onClick = vi.fn();
      el.addEventListener("click", onClick);
      keydown(el, "Enter");
      keydown(el, " ");
      expect(onClick).toHaveBeenCalledTimes(2);
    }
  });

  it("ignores other keys and non-interactive elements", () => {
    const el = document.createElement("div");
    el.setAttribute("role", "button");
    const onClick = vi.fn();
    el.addEventListener("click", onClick);
    keydown(el, "Tab");
    keydown(document.createElement("div"), "Enter");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("does not double-fire native buttons or already-handled events", () => {
    const button = document.createElement("button");
    button.setAttribute("role", "tab");
    const onClick = vi.fn();
    button.addEventListener("click", onClick);
    keydown(button, "Enter");

    const el = document.createElement("div");
    el.setAttribute("role", "button");
    el.addEventListener("click", onClick);
    const handled = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(handled, "target", { value: el });
    handled.preventDefault();
    handleKeyboardClickActivation(handled);

    expect(onClick).not.toHaveBeenCalled();
  });

  it("respects aria-disabled", () => {
    const el = document.createElement("div");
    el.setAttribute("role", "button");
    el.setAttribute("aria-disabled", "true");
    const onClick = vi.fn();
    el.addEventListener("click", onClick);
    keydown(el, "Enter");
    expect(onClick).not.toHaveBeenCalled();
  });
});
