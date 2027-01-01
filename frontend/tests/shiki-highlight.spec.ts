import { describe, expect, it } from "vitest";

import {
  SHIKI_HIGHLIGHT_LIMITS,
  exceedsShikiHighlightLimits,
} from "@/views/editCode/shikiHighlight";

describe("shiki highlight size cap", () => {
  const { maxChars, maxLines, maxLineLength } = SHIKI_HIGHLIGHT_LIMITS;

  it("allows ordinary documents", () => {
    expect(exceedsShikiHighlightLimits("")).toBe(false);
    expect(exceedsShikiHighlightLimits("a: 1\nb: 2\n")).toBe(false);
  });

  it("rejects documents over the character cap", () => {
    const code = "ab\n".repeat(Math.ceil((maxChars + 1) / 3));
    expect(code.length).toBeGreaterThan(maxChars);
    expect(exceedsShikiHighlightLimits(code)).toBe(true);
  });

  it("rejects documents over the line cap even when short", () => {
    expect(exceedsShikiHighlightLimits("a\n".repeat(maxLines))).toBe(true);
    expect(exceedsShikiHighlightLimits("a\n".repeat(maxLines - 1))).toBe(false);
  });

  it("rejects a single very long line (minified content)", () => {
    expect(exceedsShikiHighlightLimits("x".repeat(maxLineLength + 1))).toBe(true);
    expect(exceedsShikiHighlightLimits("x".repeat(maxLineLength))).toBe(false);
  });
});
