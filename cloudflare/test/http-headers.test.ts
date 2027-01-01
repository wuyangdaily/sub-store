import { describe, expect, it } from "vitest";
import { applySecurityHeaders } from "../src/lib/http";

const cacheControl = (path: string, init?: ResponseInit) =>
  applySecurityHeaders(new Response("ok", init), `https://example.com${path}`).headers.get(
    "cache-control",
  );

describe("security headers", () => {
  it("sets HSTS and keeps the CSP directives the frontend needs", () => {
    const headers = applySecurityHeaders(new Response("ok"), "https://example.com/subs").headers;
    expect(headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
    const csp = headers.get("content-security-policy") || "";
    expect(csp).toContain("img-src 'self' data: blob: https:");
    expect(csp).toContain("connect-src 'self' https:");
    // No 'unsafe-eval': i18n JIT mode + runtime-only Vue; see http.ts.
    // The sha256 hash whitelists the one inline shell script in
    // frontend/index.html (sync enforced by shell-skeleton.spec.ts).
    expect(csp).toContain("script-src 'self' 'sha256-");
    expect(csp).not.toContain("unsafe-eval");
  });
});

describe("static asset cache headers", () => {
  it("caches hashed assets immutably", () => {
    expect(cacheControl("/chunks/main-6039b2d5.js")).toBe("public, max-age=31536000, immutable");
    expect(cacheControl("/css/main-f175a4d3.css")).toBe("public, max-age=31536000, immutable");
    expect(cacheControl("/fonts/roboto-light-1234abcd.woff2")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(cacheControl("/images/logo-1234abcd.png")).toBe("public, max-age=31536000, immutable");
    expect(cacheControl("/index-6a46e1f1.js")).toBe("public, max-age=31536000, immutable");
  });

  it("revalidates the shell, service worker and SPA routes", () => {
    expect(cacheControl("/")).toBe("no-cache");
    expect(cacheControl("/index.html")).toBe("no-cache");
    expect(cacheControl("/sw.js")).toBe("no-cache");
    expect(cacheControl("/subs")).toBe("no-cache");
  });

  it("keeps handler cache headers for api/download/share", () => {
    expect(cacheControl("/api/env")).toBe("no-store");
    expect(
      cacheControl("/download/collection/x/mihomo", {
        headers: { "cache-control": "public, s-maxage=60" },
      }),
    ).toBe("public, s-maxage=60");
  });
});
