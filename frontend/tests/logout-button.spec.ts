import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("logout button guards", () => {
  it("shows only on /my, rightmost, same icon size as refresh", () => {
    const src = read("../src/components/NavBar.vue");
    expect(src).toContain('route.path === "/my"');
    expect(src).toContain("fa-right-from-bracket");
    // Right-side icons share the 14px size with the left refresh icon.
    expect(src).toContain(".navBar-right-icon");
    expect(src).toMatch(/\.navBar-right-icon \{[^}]*width: 14px/);
    expect(src).toMatch(/\.icon \{[^}]*width: 14px/);
  });
  it("right slot has no nested plain <template> dropping its buttons", () => {
    const src = read("../src/components/NavBar.vue");
    const rightSlot = src.slice(src.indexOf("<template #right>"));
    expect(rightSlot).not.toMatch(/<template #right>\s*<template>/);
  });
  it("confirms, clears token + caches, returns home, reopens token dialog without reload", () => {
    const src = read("../src/components/NavBar.vue");
    expect(src).toContain('t("logout.confirmTitle")');
    expect(src).toContain("clearStoredAdminToken()");
    expect(src).toContain("clearFlowCache()");
    // In-memory stores cleared too, or the home tab behind the token
    // dialog still shows the previous session's cards.
    expect(src).toContain("clearSessionStores()");
    const initApp = read("../src/utils/initApp.ts");
    expect(initApp).toContain("export const clearSessionStores");
    expect(initApp).toContain("subsStore.$reset()");
    expect(initApp).toContain("useArchiveStore().$reset()");
    expect(initApp).toContain("settingsStore.$reset()");
    expect(initApp).toContain("globalStore.env = {}");
    expect(src).toContain('router.push("/subs")');
    expect(src).toContain("notifyUnauthorized()");
    expect(src).not.toContain("window.location.reload");
    expect(read("../src/utils/flowCache.ts")).toContain("clearFlowCache");
  });
});

describe("logout home matches fresh no-token home", () => {
  it("resets to the fresh boot loading state, no empty illustration", () => {
    const initApp = read("../src/utils/initApp.ts");
    expect(initApp).toContain("globalStore.setFetchResult(false)");
    expect(initApp).toContain("globalStore.setLoading(true)");
    const sub = read("../src/views/Sub.vue");
    expect(sub).toContain(
      "!isLoading && fetchResult && adminTokenState && !hasSubs && !hasCollections",
    );
    expect(sub).toContain("!isLoading && !fetchResult && adminTokenState");
  });
});
