import { exports as workerExports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

const ADMIN_TOKEN = "test-admin-token";

describe("node-info timeout and size caps", () => {
  afterEach(() => vi.restoreAllMocks());

  it("times out a hung provider instead of pinning the request", async () => {
    await setDefaultTimeout(1000);
    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const started = Date.now();
    const response = await nodeInfo("203.0.113.9");
    expect(response.status).toBe(502);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(JSON.stringify(await response.json())).toContain("timed out");
  });

  it("caps the provider response size", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () => new Response(JSON.stringify({ ip: "203.0.113.9", pad: "x".repeat(100 * 1024) })),
    );
    const response = await nodeInfo("203.0.113.9");
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).toContain("exceeds");
  });

  it("caps DoH responses while resolving hostnames", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("dns-query")) {
        return new Response(JSON.stringify({ Answer: [], pad: "x".repeat(100 * 1024) }));
      }
      return new Response(JSON.stringify({ ip: "203.0.113.9", country: "XX" }));
    });
    const response = await nodeInfo("node.example.com");
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).toContain("Cannot resolve");
    // Both A and AAAA lookups were attempted and capped.
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).includes("dns-query")),
    ).toHaveLength(2);
  });

  it("still returns provider data on the happy path", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            ip: "203.0.113.9",
            country: "XX",
            region: "R",
            city: "C",
            connection: { asn: 64500 },
          }),
        ),
    );
    const response = await nodeInfo("203.0.113.9");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { country: string } };
    expect(body.data.country).toBe("XX");
  });
  it("falls back to the next provider when ipwho.is rate-limits", async () => {
    const seen: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      seen.push(url);
      if (url.includes("ipwho.is"))
        return new Response(JSON.stringify({ success: false, message: "rate limit" }), {
          status: 429,
        });
      return new Response(
        JSON.stringify({
          ip: "203.0.113.10",
          country: "United States",
          region: "California",
          city: "Los Angeles",
          asn: 197196,
          asn_organization: "Panstar Cloud Limited",
          isp: "Panstar Cloud",
        }),
      );
    });
    const response = await nodeInfo("203.0.113.10");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { city: string; connection: { asn: number; org: string } };
    };
    expect(body.data.city).toBe("Los Angeles");
    expect(body.data.connection.asn).toBe(197196);
    expect(body.data.connection.org).toBe("Panstar Cloud Limited");
    expect(seen.some((url) => url.includes("api.ip.sb"))).toBe(true);
  });

  it("resolves hostnames via Google DoH when Cloudflare DoH fails", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("cloudflare-dns.com")) return new Response("blocked", { status: 403 });
      if (url.includes("dns.google"))
        return new Response(JSON.stringify({ Answer: [{ type: 1, data: "203.0.113.11" }] }));
      return new Response(
        JSON.stringify({ ip: "203.0.113.11", country: "XX", region: "R", city: "C" }),
      );
    });
    const response = await nodeInfo("node2.example.com:10000");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { ip: string } };
    expect(body.data.ip).toBe("203.0.113.11");
  });
});

async function setDefaultTimeout(ms: number) {
  const response = await workerRequest("/api/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ defaultTimeout: String(ms) }),
  });
  expect(response.status).toBe(200);
}

function nodeInfo(server: string) {
  return workerRequest("/api/utils/node-info", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ server }),
  });
}

async function workerRequest(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
  );
}
