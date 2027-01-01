import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// When no admin token is stored, the token dialog covers the page and
// the skeleton cards must not show behind it:
// - frontend/index.html carries one inline script that adds
//   .shell-no-token to <html> before first paint (CSS hides the cards,
//   the top/bottom bars stay). CSP script-src is 'self' + that
//   script's sha256 hash, duplicated in public/_headers and
//   cloudflare/src/lib/http.ts — this test recomputes the hash so
//   editing the script without updating both CSP copies fails here
//   instead of silently breaking in production.
// - src/views/Sub.vue gates its loading skeleton on adminTokenState.

const readRepoFile = (relative: string) => {
  // import.meta.url is not a file: URL under vitest+jsdom; resolve from
  // the cwd instead (frontend/ for `pnpm --dir frontend run test`).
  const candidates = [
    resolve(process.cwd(), relative),
    resolve(process.cwd(), "frontend", relative),
    resolve(process.cwd(), "..", relative),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) throw new Error(`cannot find ${relative} from ${process.cwd()}`);
  return readFileSync(path, "utf8");
};

describe("shell skeleton without a token", () => {
  const indexHtml = readRepoFile("index.html");

  it("hides the shell cards via .shell-no-token set before paint", () => {
    expect(indexHtml).toContain(".shell-no-token .app-shell__card { display: none; }");
    expect(indexHtml).toContain("classList.add('shell-no-token')");
    expect(indexHtml).toContain("substore_admin_token");
  });

  it("keeps the CSP sha256 hash in sync with the inline script", () => {
    const match = indexHtml.match(/<script>([\s\S]*?)<\/script>/);
    expect(match, "inline shell script in index.html").toBeTruthy();
    const hash = createHash("sha256").update(match![1]).digest("base64");
    const directive = `script-src 'self' 'sha256-${hash}';`;
    expect(readRepoFile("public/_headers")).toContain(directive);
    expect(readRepoFile("../cloudflare/src/lib/http.ts")).toContain(directive);
  });

  it("gates the Sub.vue loading skeleton on a stored token", () => {
    const subVue = readRepoFile("src/views/Sub.vue");
    expect(subVue).toContain(
      'v-if="isLoading && adminTokenState && !hasSubs && !hasCollections"',
    );
  });
});
