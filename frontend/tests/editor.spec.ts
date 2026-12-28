import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick } from "vue";
import { createI18n } from "vue-i18n";

// Editor mount smoke test: the real CodeMirror 6 editor (cmView) in
// jsdom. Only the settings/notify stores are mocked; the code store is
// real, because cmView <-> codeStore sync is the behavior worth pinning.
// Language is pinned to plaintext so no async grammar/shiki loading or
// language detection races the assertions.

vi.mock("@/store/settings", async () => {
  const { ref } = await import("vue");
  const theme = ref({ auto: false, name: "light" });
  return { useSettingsStore: () => ({ theme }), __theme: theme };
});

vi.mock("@/store/appNotify", () => {
  const showNotify = vi.fn();
  return { useAppNotifyStore: () => ({ showNotify }), __showNotify: showNotify };
});

import zh from "@/locales/zh";
import { useCodeStore } from "@/store/codeStore";
import CmView from "@/views/editCode/cmView.vue";

const FontAwesomeStub = defineComponent({
  name: "FontAwesomeIcon",
  props: { icon: { type: String, default: "" } },
  setup: (props) => () => h("i", { "data-icon": props.icon }),
});

const rect = {
  x: 0,
  y: 0,
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
  toJSON: () => ({}),
};

beforeAll(() => {
  // CodeMirror measures text with Range/Element geometry APIs that
  // jsdom does not implement; zero-size rects are enough for a mount.
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  Range.prototype.getClientRects = () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    }) as unknown as DOMRectList;
  Element.prototype.getClientRects = Range.prototype.getClientRects;
  Element.prototype.scrollIntoView = vi.fn();
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as any;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as any;
});

let wrappers: ReturnType<typeof mount>[] = [];

const mountEditor = (props: Record<string, unknown> = {}) => {
  const wrapper = mount(CmView, {
    props: { id: "test-editor", editorLanguage: "plaintext", ...props },
    attachTo: document.body,
    global: {
      plugins: [
        createI18n({ legacy: false, locale: "zh", messages: { zh } }),
      ],
      components: { "font-awesome-icon": FontAwesomeStub },
    },
  });
  wrappers.push(wrapper);
  return wrapper;
};

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = "";
  setActivePinia(createPinia());
});

afterEach(() => {
  for (const wrapper of wrappers) wrapper.unmount();
  wrappers = [];
  document.body.innerHTML = "";
});

describe("cmView editor mount", () => {
  it("mounts CodeMirror with the code store content and toolbar", async () => {
    const codeStore = useCodeStore();
    codeStore.setEditCode("test-editor", "line one\nline two");
    const wrapper = mountEditor();
    await nextTick();

    const editor = wrapper.find(".cm-editor");
    expect(editor.exists()).toBe(true);
    const content = wrapper.find(".cm-content");
    expect(content.exists()).toBe(true);
    expect(content.text()).toContain("line one");
    expect(content.text()).toContain("line two");
    expect(content.attributes("contenteditable")).toBe("true");
    // Line numbers gutter + toolbar (language select pinned to plaintext).
    expect(wrapper.find(".cm-lineNumbers").exists()).toBe(true);
    const select = wrapper.find<HTMLSelectElement>("select.language-select");
    expect(select.exists()).toBe(true);
    expect(select.element.value).toBe("plaintext");
    expect(wrapper.findAll(".cm-toolbar-actions button").length).toBeGreaterThan(3);
  });

  it("syncs external code store changes into the document", async () => {
    const codeStore = useCodeStore();
    codeStore.setEditCode("test-editor", "before");
    const wrapper = mountEditor();
    await nextTick();
    expect(wrapper.find(".cm-content").text()).toContain("before");

    codeStore.setEditCode("test-editor", "after");
    await nextTick();
    await nextTick();
    expect(wrapper.find(".cm-content").text()).toContain("after");
    expect(wrapper.find(".cm-content").text()).not.toContain("before");
  });

  it("mounts read-only and without a placeholder crash on empty code", async () => {
    const wrapper = mountEditor({ isReadOnly: true, placeholder: "empty" });
    await nextTick();
    const content = wrapper.find(".cm-content");
    expect(content.exists()).toBe(true);
    // cmView sets EditorState.readOnly (blocks edit transactions) but
    // not EditorView.editable, so the DOM stays contenteditable; the
    // visible read-only difference is the missing import-file button.
    expect(wrapper.find("input.cm-file-input").exists()).toBe(false);
    expect(wrapper.find(".cm-placeholder").text()).toBe("empty");
  });

  it("emits update:editorLanguage when the language select changes", async () => {
    const wrapper = mountEditor();
    await nextTick();
    const select = wrapper.find<HTMLSelectElement>("select.language-select");
    await select.setValue("json");
    expect(wrapper.emitted("update:editorLanguage")).toEqual([["json"]]);
    await select.setValue("auto");
    expect(wrapper.emitted("update:editorLanguage")?.[1]).toEqual([undefined]);
  });

  it("unmounts cleanly", async () => {
    const codeStore = useCodeStore();
    codeStore.setEditCode("test-editor", "bye");
    const wrapper = mountEditor();
    await nextTick();
    expect(wrapper.find(".cm-editor").exists()).toBe(true);
    wrapper.unmount();
    wrappers = wrappers.filter((w) => w !== wrapper);
    expect(document.querySelector(".cm-editor")).toBeNull();
  });
});

