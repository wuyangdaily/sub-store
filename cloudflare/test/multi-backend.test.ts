import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// A frontend on another origin may select this deployment as its backend
// （后端管理）: preflights must pass without a token, API responses carry
// CORS headers, and the page CSP must allow connecting to remote backends.
describe("multi-backend access", () => {
  it("answers CORS preflight without an admin token", async () => {
    const res = await SELF.fetch("https://example.com/api/utils/env", {
      method: "OPTIONS",
      headers: {
        Origin: "https://other.example.com",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
      },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-headers")).toContain("Authorization");
  });

  it("still requires the admin token and sends CORS headers on 401", async () => {
    const res = await SELF.fetch("https://example.com/api/utils/env", {
      headers: { Origin: "https://other.example.com" },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("CSP allows https and local http backend connections", async () => {
    const res = await SELF.fetch("https://example.com/api/utils/env");
    const csp = res.headers.get("content-security-policy") || "";
    expect(csp).toContain("connect-src 'self' https:");
    expect(csp).toContain("http://localhost:*");
  });
});
