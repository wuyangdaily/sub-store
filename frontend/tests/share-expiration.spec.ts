import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  formatShareTimestamp,
  getShareExpirationFormState,
  getSharePublicUrl,
  isShareLifetimeExpiration,
  isValidShareBaseUrl,
  resolveShareDisplayIconState,
  supportsShareExpirationDatetime,
  supportsShareExpirationLifetime,
} from "@/utils/share";

// utils/share.ts drives the share editor's expiration form: every stored
// shape (duration/datetime/count/lifetime, plus legacy exp-only rows) must
// round-trip into the form state the editor shows.
const NOW = new Date("2026-12-28T00:00:00Z").getTime();
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe("getShareExpirationFormState", () => {
  it("defaults to an empty day duration", () => {
    expect(getShareExpirationFormState({})).toEqual({
      mode: "duration",
      expiresValue: "",
      expiresUnit: "day",
      exactDatetime: null,
    });
  });

  it("keeps lifetime shares as lifetime, not a huge duration", () => {
    expect(getShareExpirationFormState({ mode: "duration", expiresUnit: "lifetime" }))
      .toEqual({ mode: "duration", expiresValue: "", expiresUnit: "lifetime", exactDatetime: null });
    expect(isShareLifetimeExpiration({ mode: "duration", expiresUnit: "lifetime" })).toBe(true);
    expect(isShareLifetimeExpiration({ mode: "count", expiresUnit: "lifetime" })).toBe(false);
  });

  it("prefers the stored value/unit the user typed over expiresIn", () => {
    expect(getShareExpirationFormState({
      mode: "duration",
      expiresValue: "2",
      expiresUnit: "month",
      expiresIn: "7d",
    })).toEqual({ mode: "duration", expiresValue: "2", expiresUnit: "month", exactDatetime: null });
  });

  it("parses expiresIn durations into the coarsest sensible unit", () => {
    expect(getShareExpirationFormState({ expiresIn: "7d" }).expiresValue).toBe("7");
    expect(getShareExpirationFormState({ expiresIn: "7d" }).expiresUnit).toBe("day");
    expect(getShareExpirationFormState({ expiresIn: "60d" })).toMatchObject({
      expiresValue: "2",
      expiresUnit: "month",
    });
    expect(getShareExpirationFormState({ expiresIn: "2w" })).toMatchObject({
      expiresValue: "14",
      expiresUnit: "day",
    });
    expect(getShareExpirationFormState({ expiresIn: "1y" })).toMatchObject({
      expiresValue: "1",
      expiresUnit: "year",
    });
    // Sub-day durations the form cannot express fall back to the default.
    expect(getShareExpirationFormState({ expiresIn: "12h" }).expiresValue).toBe("");
    expect(getShareExpirationFormState({ expiresIn: "garbage" }).expiresValue).toBe("");
  });

  it("datetime mode prefers exp, then expiresAt", () => {
    expect(getShareExpirationFormState({ mode: "datetime", exp: NOW + DAY, expiresAt: NOW + 2 * DAY }))
      .toMatchObject({ mode: "datetime", exactDatetime: NOW + DAY });
    expect(getShareExpirationFormState({ mode: "datetime", expiresAt: NOW + 2 * DAY }))
      .toMatchObject({ mode: "datetime", exactDatetime: NOW + 2 * DAY });
    expect(getShareExpirationFormState({ mode: "datetime" }))
      .toMatchObject({ mode: "datetime", exactDatetime: null });
  });

  it("legacy exp-only shares keep their absolute cutoff", () => {
    expect(getShareExpirationFormState({ exp: NOW + DAY }))
      .toMatchObject({ mode: "datetime", exactDatetime: NOW + DAY });
  });

  it("count mode only accepts a positive integer count", () => {
    expect(getShareExpirationFormState({ mode: "count", count: 5 }))
      .toMatchObject({ mode: "count", expiresValue: "5" });
    expect(getShareExpirationFormState({ mode: "count", count: 0 }).expiresValue).toBe("");
    expect(getShareExpirationFormState({ mode: "count", count: 2.5 }).expiresValue).toBe("");
  });

  it("a future expiresAt without other fields becomes a duration", () => {
    expect(getShareExpirationFormState({ mode: "duration", expiresAt: NOW + 30 * DAY }))
      .toMatchObject({ mode: "duration", expiresValue: "1", expiresUnit: "month" });
    // Already expired: nothing sensible to prefill.
    expect(getShareExpirationFormState({ mode: "duration", expiresAt: NOW - DAY }).expiresValue)
      .toBe("");
  });
});

describe("share display helpers", () => {
  it("icon resolution prefers share, then source, then fallback", () => {
    expect(resolveShareDisplayIconState({
      share: { icon: " https://x/share.png ", isIconColor: false },
      source: { icon: "https://x/source.png" },
      fallbackIcon: "fallback",
    })).toEqual({ icon: "https://x/share.png", isIconColor: false, iconFit: undefined });
    expect(resolveShareDisplayIconState({
      share: { icon: "  " },
      source: { icon: "https://x/source.png", iconFit: "cover" as any },
      fallbackIcon: "fallback",
    })).toMatchObject({ icon: "https://x/source.png", isIconColor: true });
    expect(resolveShareDisplayIconState({ fallbackIcon: "fallback" }))
      .toEqual({ icon: "fallback", isIconColor: true, iconFit: undefined });
  });

  it("timestamp formatting blanks invalid values", () => {
    expect(formatShareTimestamp(null)).toBe("");
    expect(formatShareTimestamp("nope")).toBe("");
    expect(formatShareTimestamp(NOW)).toMatch(/^\d{4}[-/]\d{2}[-/]\d{2} \d{2}:\d{2}$/);
  });

  it("backend version gates", () => {
    expect(supportsShareExpirationDatetime("2.22.6")).toBe(true);
    expect(supportsShareExpirationDatetime("2.22.5")).toBe(false);
    expect(supportsShareExpirationLifetime("2.35.0")).toBe(true);
    expect(supportsShareExpirationLifetime(null)).toBe(false);
  });

  it("public URL building honors share base URL and secret path", () => {
    expect(getSharePublicUrl({
      host: "https://example.com",
      secretPath: "",
      type: "sub",
      name: "my sub",
      token: "tok",
    })).toBe("https://example.com/share/sub/my%20sub?token=tok");
    expect(getSharePublicUrl({
      host: "https://example.com/secret",
      secretPath: "/secret",
      type: "file",
      name: "f",
      token: "tok",
    })).toBe("https://example.com/share/file/f?token=tok");
    expect(getSharePublicUrl({
      host: "https://example.com",
      shareBaseUrl: "https://dl.example.com/",
      secretPath: "",
      type: "col",
      name: "c",
      token: "tok",
    })).toBe("https://dl.example.com/share/col/c?token=tok");
    expect(() => getSharePublicUrl({
      host: "https://example.com",
      secretPath: "secret",
      type: "sub",
      name: "s",
      token: "tok",
    })).toThrow("INVALID_SECRET_PATH");
  });

  it("share base URL validation", () => {
    expect(isValidShareBaseUrl("")).toBe(true);
    expect(isValidShareBaseUrl("https://dl.example.com")).toBe(true);
    expect(isValidShareBaseUrl("ftp://dl.example.com")).toBe(false);
    expect(isValidShareBaseUrl("not a url")).toBe(false);
  });
});
