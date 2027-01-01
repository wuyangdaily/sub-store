import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertRemoteUrlAllowed,
  createFetchDeadline,
  guardedFetch,
  isPrivateHostname,
  totalFetchBudgetMs,
} from "../src/lib/remote-fetch";
import { buildSubscriptionResult } from "../src/lib/subscription";
import type { SubscriptionCollection, SubscriptionSource } from "../src/types";

afterEach(() => vi.restoreAllMocks());

describe("private target detection", () => {
  it("blocks private, reserved and intranet hosts", () => {
    for (const host of [
      "localhost",
      "api.localhost",
      "printer.local",
      "metadata.google.internal",
      "nas.lan",
      "intranet",
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fd00::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "64:ff9b::a9fe:a9fe",
      "2002:7f00:1::1",
    ]) {
      expect(isPrivateHostname(host), host).toBe(true);
    }
  });

  it("allows public hosts", () => {
    for (const host of [
      "example.com",
      "upstream.example",
      "8.8.8.8",
      "172.32.0.1",
      "192.169.0.1",
      "2606:4700:4700::1111",
      "::ffff:808:808",
    ]) {
      expect(isPrivateHostname(host), host).toBe(false);
    }
  });

  it("rejects non-http schemes and private initial URLs", () => {
    expect(() => assertRemoteUrlAllowed("file:///etc/passwd")).toThrow("unsupported scheme");
    expect(() => assertRemoteUrlAllowed("https://127.0.0.1/sub")).toThrow("private or reserved");
    expect(() => assertRemoteUrlAllowed("not a url")).toThrow("invalid URL");
  });
});

describe("self-reference guard", () => {
  const selfHost = "store.example.com";

  it("blocks own download/share/API routes as initial URLs", () => {
    for (const path of ["/download/source/a/json/token", "/share/sub/a?token=x", "/api/file/a"]) {
      expect(
        () => assertRemoteUrlAllowed(`https://${selfHost}${path}`, { selfHost }),
        path,
      ).toThrow("own download/share/API route");
    }
  });

  it("allows an admin-configured static file on the own host", () => {
    expect(
      assertRemoteUrlAllowed(`https://${selfHost}/static/sub.txt`, { selfHost }).pathname,
    ).toBe("/static/sub.txt");
  });

  it("blocks an external redirect back to the own host", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: `https://${selfHost}/static/sub.txt` },
          }),
      ),
    );
    await expect(guardedFetch("https://upstream.example/sub", {}, { selfHost })).rejects.toThrow(
      "redirect back to this service's own host",
    );
  });

  it("a remote source pointing at the own download route never fetches", async () => {
    const fetchMock = vi.fn<() => Promise<Response>>(
      async () => new Response("trojan://pw@node.example.com:443#n"),
    );
    vi.stubGlobal("fetch", fetchMock);
    const source: SubscriptionSource = {
      id: "self",
      name: "Self",
      type: "remote",
      url: "https://example.com/download/source/other/json/token",
      content: "",
      enabled: true,
    };
    await expect(
      buildSubscriptionResult({
        source,
        sources: [source],
        requestUrl: new URL("https://example.com/download/source/self/json"),
        target: "json",
        settings: { remoteCacheTtl: 0 },
      }),
    ).rejects.toThrow("own download/share/API route");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("redirect handling", () => {
  it("follows bounded redirects and counts each hop", async () => {
    const fetchMock = vi.fn<(input: string) => Promise<Response>>(async (input) => {
      if (input.endsWith("/a")) {
        return new Response(null, { status: 302, headers: { location: "/b" } });
      }
      return new Response("ok");
    });
    vi.stubGlobal("fetch", fetchMock);
    let hops = 0;
    const response = await guardedFetch(
      "https://upstream.example/a",
      {},
      {
        onRedirect: () => {
          hops += 1;
        },
      },
    );
    expect(await response.text()).toBe("ok");
    expect(hops).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("blocks redirects to private targets", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data" },
          }),
      ),
    );
    await expect(guardedFetch("https://upstream.example/sub", {})).rejects.toThrow(
      "private or reserved",
    );
  });

  it("detects redirect loops and caps hop count", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (input: string) =>
          new Response(null, {
            status: 302,
            headers: { location: input.endsWith("/a") ? "/b" : "/a" },
          }),
      ),
    );
    await expect(guardedFetch("https://upstream.example/a", {})).rejects.toThrow("redirect loop");

    let count = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        count += 1;
        return new Response(null, { status: 302, headers: { location: `/hop-${count}` } });
      }),
    );
    await expect(
      guardedFetch("https://upstream.example/hop-0", {}, { maxRedirects: 3 }),
    ).rejects.toThrow("too many redirects");
  });

  it("strips credential headers only when a hop crosses origins", async () => {
    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        seen.push({ ...(init?.headers as Record<string, string>) });
        if (input === "https://upstream.example/a") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://upstream.example/b" },
          });
        }
        if (input === "https://upstream.example/b") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://cdn.example/c" },
          });
        }
        return new Response("ok");
      }),
    );
    await guardedFetch(
      "https://upstream.example/a",
      {
        headers: { authorization: "Bearer secret", "x-custom": "keep-me", "user-agent": "ua" },
      },
      { sensitiveHeaders: ["x-custom"] },
    );
    expect(seen[1].authorization).toBe("Bearer secret");
    expect(seen[2].authorization).toBeUndefined();
    expect(seen[2]["x-custom"]).toBeUndefined();
    expect(seen[2]["user-agent"]).toBe("ua");
  });

  it("passes 304 through untouched", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 304 })),
    );
    const response = await guardedFetch("https://upstream.example/sub", {});
    expect(response.status).toBe(304);
  });
});

describe("total fetch deadline", () => {
  it("derives a bounded total from the per-request timeout", () => {
    expect(totalFetchBudgetMs(1000)).toBe(60_000);
    expect(totalFetchBudgetMs(30_000)).toBe(60_000);
    expect(totalFetchBudgetMs(120_000)).toBe(180_000);
  });

  it("refuses to start a fetch after the deadline", async () => {
    const fetchMock = vi.fn<() => Promise<Response>>(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    const deadline = createFetchDeadline(1000, Date.now() - 2000);
    await expect(guardedFetch("https://upstream.example/sub", {}, { deadline })).rejects.toThrow(
      "total time limit",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("caps serial source fetches at the shared deadline", async () => {
    const fetchMock = vi.fn<(input: string) => Promise<Response>>(async (input) => {
      // First source answers, but only after the total deadline.
      await new Promise((resolve) => setTimeout(resolve, 80));
      return new Response(`trojan://pw@node.example.com:443#${input.includes("a") ? "a" : "b"}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const sources: SubscriptionSource[] = ["a", "b"].map((id) => ({
      id,
      name: id,
      type: "remote",
      url: `https://upstream.example/${id}`,
      content: "",
      enabled: true,
    }));
    const collection: SubscriptionCollection = {
      id: "c",
      name: "C",
      sourceIds: ["a", "b"],
      filters: [],
      templateId: "mihomo-basic",
      ignoreFailed: false,
      enabled: true,
    };
    await expect(
      buildSubscriptionResult({
        collection,
        sources,
        requestUrl: new URL("https://example.com/download/collection/c/json"),
        target: "json",
        settings: { remoteCacheTtl: 0, backendRequestConcurrency: 1 },
        deadline: createFetchDeadline(30),
      }),
    ).rejects.toThrow("total time limit");
    // The second serial fetch never starts.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
