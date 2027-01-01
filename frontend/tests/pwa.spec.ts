import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isDynamicImportFailure, resetPwaCacheAndReload } from "@/utils/pwa";

// There is no offline cache: no service worker is registered and no
// precache is built. public/sw.js is a self-destroying worker that
// legacy clients update to; it clears their caches and unregisters.
// What the app owns is the stale-chunk recovery logic in
// @/utils/pwa, tested here against a mocked
// navigator.serviceWorker / Cache Storage, plus guards that the
// no-cache setup stays that way.

const reload = vi.fn();
const originalLocation = Object.getOwnPropertyDescriptor(window, "location");

const stubLocation = () => {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...window.location, reload, href: "http://localhost/" },
  });
};

const stubServiceWorker = (value: unknown) => {
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value,
  });
};

const stubCaches = (value: unknown) => {
  Object.defineProperty(window, "caches", {
    configurable: true,
    value,
  });
};

describe("no offline cache guards", () => {
  const root = [
    resolve(process.cwd()),
    resolve(process.cwd(), "frontend"),
  ].find((candidate) => existsSync(resolve(candidate, "vite.config.ts")))!;
  const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");

  it("builds no precache and registers no service worker", () => {
    const config = read("vite.config.ts");
    expect(config).not.toContain("VitePWA");
    expect(config).not.toContain("workbox");
    expect(config).not.toContain("precache");
    const main = read("src/main.ts");
    expect(main).not.toContain("serviceWorker");
    expect(main).not.toContain("setupPwaAutoUpdate");
    expect(read("src/utils/pwa.ts")).not.toContain("controllerchange");
    expect(read("index.html")).not.toContain("registerSW");
  });

  it("ships a self-destroying sw.js for legacy clients", () => {
    const sw = read("public/sw.js");
    expect(sw).toContain("skipWaiting");
    expect(sw).toContain("caches.delete");
    expect(sw).toContain("registration.unregister()");
    expect(sw).not.toContain("precache");
    expect(sw).not.toContain("addEventListener(\"fetch\"");
  });

  it("keeps the manifest for add-to-home-screen", () => {
    expect(read("index.html")).toContain(
      '<link rel="manifest" href="/manifest.webmanifest" />',
    );
    const manifest = JSON.parse(read("public/manifest.webmanifest"));
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons.length).toBeGreaterThan(0);
  });
});

describe("resetPwaCacheAndReload", () => {
  beforeEach(() => {
    reload.mockClear();
    stubLocation();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    // @ts-expect-error removing the stubs restores the jsdom defaults
    delete navigator.serviceWorker;
    // removing the stubs restores the jsdom defaults
    delete window.caches;
    if (originalLocation) {
      Object.defineProperty(window, "location", originalLocation);
    }
  });

  it("unregisters every SW, deletes every cache, notifies, then reloads", async () => {
    const unregisterA = vi.fn().mockResolvedValue(true);
    const unregisterB = vi.fn().mockResolvedValue(true);
    stubServiceWorker({
      controller: {},
      getRegistrations: vi
        .fn()
        .mockResolvedValue([
          { unregister: unregisterA },
          { unregister: unregisterB },
        ]),
    });
    const deleteCache = vi.fn().mockResolvedValue(true);
    stubCaches({
      keys: vi.fn().mockResolvedValue(["precache-v1", "runtime-v1"]),
      delete: deleteCache,
    });
    const notify = vi.fn();
    const t = (key: string) => `t:${key}`;

    const done = resetPwaCacheAndReload({ notify, t, reloadDelay: 500 });
    await vi.advanceTimersByTimeAsync(0);
    await done;

    expect(unregisterA).toHaveBeenCalledTimes(1);
    expect(unregisterB).toHaveBeenCalledTimes(1);
    expect(deleteCache).toHaveBeenCalledWith("precache-v1");
    expect(deleteCache).toHaveBeenCalledWith("runtime-v1");
    expect(notify.mock.calls.map(([arg]) => arg.title)).toEqual([
      "t:globalNotify.refresh.rePwaing",
      "t:globalNotify.refresh.rePwa",
    ]);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("still reloads when unregister/cache deletion reject", async () => {
    stubServiceWorker({
      controller: {},
      getRegistrations: vi
        .fn()
        .mockResolvedValue([
          { unregister: vi.fn().mockRejectedValue(new Error("nope")) },
        ]),
    });
    stubCaches({
      keys: vi.fn().mockResolvedValue(["precache-v1"]),
      delete: vi.fn().mockRejectedValue(new Error("nope")),
    });

    await resetPwaCacheAndReload({ reloadDelay: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("works without SW/Cache Storage support and defaults to key text", async () => {
    // @ts-expect-error jsdom has neither API by default
    delete navigator.serviceWorker;
    // jsdom has neither API by default
    delete window.caches;
    const notify = vi.fn();

    await resetPwaCacheAndReload({ notify });
    expect(notify.mock.calls.map(([arg]) => arg.title)).toEqual([
      "globalNotify.refresh.rePwaing",
      "globalNotify.refresh.rePwa",
    ]);
    // Default reload delay is 1000ms.
    await vi.advanceTimersByTimeAsync(999);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("isDynamicImportFailure", () => {
  it.each([
    new Error("Failed to fetch dynamically imported module: /chunks/x.js"),
    new Error("error loading dynamically imported module"),
    new Error("Unable to preload CSS for /css/x.css"),
    new Error("Importing a module script failed."),
    new Error("Failed to load module script: expected a JavaScript module"),
    new Error("Loading chunk 42 failed."),
    Object.assign(new Error("boom"), { name: "ChunkLoadError" }),
    "Failed to fetch dynamically imported module",
  ])("recognizes stale-chunk failures: %s", (error) => {
    expect(isDynamicImportFailure(error)).toBe(true);
  });

  it.each([new Error("Network Error"), new Error("401"), "", null, undefined, 42])(
    "does not flag unrelated errors: %s",
    (error) => {
      expect(isDynamicImportFailure(error)).toBe(false);
    },
  );
});
