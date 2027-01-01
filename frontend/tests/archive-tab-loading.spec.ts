import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Archive refetches on every tab reactivation. Its empty/error states
// are gated on !pageLoading, so setting pageLoading on background
// refetches blanked the page for ~1s per switch (empty archive).
// Only the first load may set it, matching the other tabs whose
// empty states use the global isLoading that refetches never set.

const readRepoFile = (relative: string) => {
  const candidates = [
    resolve(process.cwd(), relative),
    resolve(process.cwd(), "frontend", relative),
    resolve(process.cwd(), "..", relative),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) throw new Error(`cannot find ${relative} from ${process.cwd()}`);
  return readFileSync(path, "utf8");
};

describe("archive tab loading gate", () => {
  const archiveVue = readRepoFile("src/views/archive/Archive.vue");

  it("only gates empty/error states on the first load", () => {
    // Seeded from the store: init preloads entries, so the first
    // switch renders instantly like files/shares.
    expect(archiveVue).toContain(
      "const hasLoadedOnce = ref(archiveStore.loaded);",
    );
    expect(archiveVue).toContain(
      "if (!hasLoadedOnce.value && !archiveStore.loaded) pageLoading.value = true;",
    );
    expect(archiveVue).toContain("hasLoadedOnce.value = true;");
    expect(archiveVue).not.toMatch(/const init = async \(\) => \{\s*pageLoading\.value = true;/);
  });
});

describe("archive preload during init", () => {
  it("initApp preloads entries at low priority without blocking", () => {
    const initApp = readRepoFile("src/utils/initApp.ts");
    expect(initApp).toContain(
      "void useArchiveStore().fetchEntries({ priority: -10 })",
    );
  });

  it("store tracks loaded state and dedupes in-flight fetches", () => {
    const store = readRepoFile("src/store/archive.ts");
    expect(store).toContain("loaded: false,");
    expect(store).toContain("this.loaded = true;");
    expect(store).toContain("if (fetchEntriesInFlight) return fetchEntriesInFlight;");
  });
});
