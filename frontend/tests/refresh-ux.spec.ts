import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("refresh UX guards", () => {
  it("NavBar refresh is soft (no reload / cache reset)", () => {
    const src = read("../src/components/NavBar.vue");
    expect(src).not.toContain("resetPwaCacheAndReload");
    expect(src).not.toContain("window.location.reload");
    expect(src).toContain("initStores(true, true, true)");
  });
  it("no service worker / controllerchange reload logic remains", () => {
    expect(read("../src/utils/pwa.ts")).not.toContain("controllerchange");
    expect(read("../src/main.ts")).not.toContain("setupPwaAutoUpdate");
  });
  it("flow keeps previous success and retries once", () => {
    const src = read("../src/store/subs.ts");
    expect(src).toContain("loadFlowCache");
    expect(src).toContain("attempt < 2");
    expect(src).toContain("keepPrevious");
    expect(src).toContain("NO_FLOW_INFO");
  });
  it("flow cache stores no-flow state, loading only when unknown", () => {
    expect(read("../src/utils/flowCache.ts")).toContain("isCacheableFlow");
    const item = read("../src/components/SubListItem.vue");
    expect(item).toContain("!target && isFlowFetching.value");
    expect(read("../src/App.vue")).toContain("!(name in flows.value)");
  });
  it("manual refresh coalesces and banner dedupes", () => {
    expect(read("../src/utils/initApp.ts")).toContain("manualRefreshInFlight");
    expect(read("../src/store/appNotify.ts")).toContain("toastId: safeTitle");
  });
  it("entry CSS is inlined into index.html, no async-CSS gate", () => {
    const vite = read("../vite.config.ts");
    // Entry stylesheets inline at build time: styled skeleton and
    // app from the first parse, no render-blocking request and no
    // mount gate (async CSS flashed/stranded in some iOS browsers).
    expect(vite).toContain("return `<style>${css}</style>`;");
    expect(vite).not.toContain("data-shell-async-css");
    expect(vite).not.toContain('media="print"');
    const main = read("../src/main.ts");
    expect(main).not.toContain("enableShellStylesheets");
    expect(main).not.toContain("stylesReady");
    expect(main).not.toContain("appEl.style.visibility");
    expect(main).toContain("app.mount('#app');");
  });
  it("no offline precache; sw.js is self-destroying", () => {
    const vite = read("../vite.config.ts");
    expect(vite).not.toContain("VitePWA");
    expect(vite).not.toContain("navigateFallback");
    const sw = read("../public/sw.js");
    expect(sw).toContain("registration.unregister()");
    expect(sw).toContain("caches.delete");
  });
});
