import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// iOS Safari zooms the page when a focused text field's font-size is
// below 16px. The fix is one mobile-only rule in global.scss raising
// input/textarea/select to 16px; the viewport must stay pinch-zoomable
// (no maximum-scale / user-scalable=no) and desktop must keep 14px, so
// the rule has to stay inside a phone-width media query.
const readFrontendFile = (relativePath: string) => {
  // import.meta.url is not a file: URL under vitest+jsdom; resolve from
  // the cwd instead (frontend/ for `pnpm --dir frontend run test`).
  const filePath = [
    resolve(process.cwd(), relativePath),
    resolve(process.cwd(), "frontend", relativePath),
  ].find((candidate) => existsSync(candidate))!;
  return readFileSync(filePath, "utf8");
};

describe("iOS input focus zoom guard", () => {
  const globalScss = readFrontendFile("src/assets/styles/global.scss");
  const indexHtml = readFrontendFile("index.html");

  it("raises editable fields to 16px inside a phone media query only", () => {
    const mediaStart = globalScss.indexOf("@media screen and (max-width: 767px)");
    expect(mediaStart).toBeGreaterThanOrEqual(0);
    const mediaBlock = globalScss.slice(mediaStart, mediaStart + 600);
    expect(mediaBlock).toContain("textarea");
    expect(mediaBlock).toContain("select");
    expect(mediaBlock).toContain("font-size: 16px !important");
    // No unconditional (desktop) 16px field rule outside the media query.
    const outsideMedia =
      globalScss.slice(0, mediaStart) + globalScss.slice(mediaStart + 600);
    expect(outsideMedia).not.toContain("font-size: 16px !important");
  });

  it("keeps the viewport pinch-zoomable", () => {
    expect(indexHtml).not.toContain("maximum-scale");
    expect(indexHtml).not.toContain("user-scalable");
  });
});
