import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The notify store is the one store stores.spec.ts mocks away (everything
// else imports it), so it gets its own file with vue3-toastify mocked.

vi.mock("vue3-toastify", () => {
  const toast = Object.assign(vi.fn(), {
    TYPE: {
      INFO: "info",
      SUCCESS: "success",
      ERROR: "error",
      WARNING: "warning",
      DEFAULT: "default",
    },
  });
  return { toast, __toast: toast };
});
vi.mock("vue3-toastify/dist/index.css", () => ({}));

import { useAppNotifyStore } from "@/store/appNotify";
import i18n, { loadLocaleMessages } from "@/locales";
// @ts-expect-error test-only export from the mock above
import { __toast } from "vue3-toastify";

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as any;
});

describe("appNotify store", () => {
  it("renders title + content as escaped HTML with mapped type", async () => {
    const store = useAppNotifyStore();
    store.showNotify({
      title: "<b>hi</b>",
      content: "line1\nline2 & more",
      type: "success",
      duration: 1234,
    } as any);
    await vi.waitFor(() => expect(__toast).toHaveBeenCalledTimes(1));
    const [html, options] = __toast.mock.calls[0];
    expect(html).toContain("<strong>&lt;b&gt;hi&lt;/b&gt;</strong>");
    expect(html).toContain("line1<br/>line2 &amp; more");
    expect(options.type).toBe("success");
    expect(options.autoClose).toBe(1234);
    expect(options.dangerouslyHTMLString).toBe(true);
  });

  it("falls back to a default title and duration", async () => {
    await loadLocaleMessages("zh");
    i18n.global.locale.value = "zh";
    const store = useAppNotifyStore();
    store.showNotify({ title: "   ", type: "danger" } as any);
    await vi.waitFor(() => expect(__toast).toHaveBeenCalledTimes(1));
    const [html, options] = __toast.mock.calls[0];
    expect(html).toContain("操作失败");
    expect(options.type).toBe("error");
    expect(options.autoClose).toBe(2500);

    store.showNotify({ title: "" } as any);
    await vi.waitFor(() => expect(__toast).toHaveBeenCalledTimes(2));
    const [html2, options2] = __toast.mock.calls[1];
    expect(html2).toContain("通知");
    expect(options2.type).toBe("info");
  });

  it("tracks visibility flag", () => {
    const store = useAppNotifyStore();
    expect(store.isVisible).toBe(false);
    store.setVisible(true);
    expect(store.isVisible).toBe(true);
  });
});
