// Click-only elements (div/span/NutUI views) that carry an interactive
// role + tabindex become keyboard-operable: Enter/Space on the focused
// element fires the same click a pointer would. Native interactive
// elements are excluded (they already activate natively; a synthetic
// click would double-fire), as are events a component handler already
// handled (explicit @keydown.*.prevent handlers set defaultPrevented
// before the event bubbles to document).
const ACTIVATABLE_SELECTOR =
  '[role="button"], [role="switch"], [role="checkbox"], [role="radio"], [role="tab"]';
const NATIVE_INTERACTIVE_SELECTOR =
  "button, a[href], input, select, textarea, summary, [contenteditable]";

export const handleKeyboardClickActivation = (event: KeyboardEvent) => {
  if (event.defaultPrevented || event.repeat) return;
  if (event.key !== "Enter" && event.key !== " ") return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;

  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (!target.matches(ACTIVATABLE_SELECTOR)) return;
  if (target.matches(NATIVE_INTERACTIVE_SELECTOR)) return;
  if (target.getAttribute("aria-disabled") === "true") return;
  if ((target as HTMLButtonElement).disabled) return;

  event.preventDefault();
  target.click();
};

export const installKeyboardClickActivation = () => {
  document.addEventListener("keydown", handleKeyboardClickActivation);
};
