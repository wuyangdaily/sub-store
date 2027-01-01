import { exports as workerExports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applySubrequestSettings,
  clearRemoteSubscriptionCache,
  createProvisionalSubrequestBudget,
  withCountedD1,
} from "../src/lib/subscription";
import type { SubscriptionSource } from "../src/types";

const ADMIN_TOKEN = "test-admin-token";
const DOWNLOAD_TOKEN = "test-download-token";

describe("subrequest budget", () => {
  afterEach(() => vi.restoreAllMocks());

  it("counts executed D1 queries and batch statements, not prepare/bind", async () => {
    const statement = {
      bind: () => statement,
      first: async () => ({ ok: 1 }),
      run: async () => ({ meta: { changes: 1 } }),
      all: async () => ({ results: [] }),
      raw: async () => [],
    };
    const env = {
      DB: {
        prepare: () => statement,
        batch: async (statements: unknown[]) => statements.map(() => ({ results: [] })),
        exec: async () => ({ count: 1, duration: 0 }),
        dump: async () => new ArrayBuffer(0),
        withSession: () => {
          throw new Error("unused");
        },
      },
    } as unknown as SubStoreEnv;
    const budget = createProvisionalSubrequestBudget(undefined);
    budget.limit = 4;
    const counted = withCountedD1(env, budget);

    const prepared = counted.DB.prepare("SELECT 1").bind(1);
    expect(budget.used).toBe(0);
    await prepared.first();
    await counted.DB.prepare("SELECT 2").all();
    await counted.DB.batch([counted.DB.prepare("A"), counted.DB.prepare("B")]);
    expect(budget.used).toBe(4);
    await expect(counted.DB.prepare("SELECT 3").run()).rejects.toThrow(
      "Subrequest budget exhausted (4); D1 queries, cache operations and upstream fetches all count toward it",
    );

    // Stored settings win over the provisional limit, including disabling.
    expect(applySubrequestSettings(budget, { subrequestLimit: 100 }, undefined)?.limit).toBe(100);
    expect(applySubrequestSettings(budget, { subrequestLimit: 0 }, undefined)).toBeUndefined();
    await counted.DB.prepare("SELECT 4").run();
  });

  it("counts download-path D1 queries against the upstream fetch budget", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      const index = url.split("/").pop();
      return new Response(`trojan://password@h${index}.example.com:443#Budget7%20${index}`);
    });
    const sourceIds: string[] = [];
    for (let index = 0; index < 8; index += 1) {
      const id = `budget7-src-${index}`;
      sourceIds.push(id);
      const created = await workerRequest(
        "/api/sources",
        jsonInit({
          id,
          name: id,
          type: "remote",
          url: `https://budget7.example/${index}`,
          meta: { cacheTtl: 0 },
        }),
      );
      expect(created.status).toBe(200);
    }
    const collection = await workerRequest(
      "/api/collections",
      jsonInit({
        id: "budget7-col",
        name: "budget7-col",
        sourceIds,
        ignoreFailed: false,
      }),
    );
    expect(collection.status).toBe(200);

    await patchSettings({ subrequestLimit: 10, remoteCacheTtl: 0 });
    try {
      const response = await workerExports.default.fetch(
        new Request(`https://example.com/download/collection/budget7-col/json/${DOWNLOAD_TOKEN}`),
      );
      // Collection + settings + sources are 3 D1 subrequests, leaving 7
      // of the 10 for upstream fetches; the 8th source cannot fetch.
      expect(response.status).toBe(500);
      expect(await response.text()).toContain("Subrequest budget exhausted (10)");
      expect(fetchMock).toHaveBeenCalledTimes(7);
    } finally {
      await patchSettings({ subrequestLimit: 45, remoteCacheTtl: 300 });
    }
  });

  it("clears remote cache keys concurrently with bounded parallelism", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const deleteMock = vi.spyOn(caches.default, "delete").mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight -= 1;
      return true;
    });
    const sources: SubscriptionSource[] = Array.from({ length: 10 }, (_, index) => ({
      id: `clear7-${index}`,
      name: `clear7-${index}`,
      type: "remote",
      url: `https://clear7.example/${index}`,
      content: "",
    }));
    const result = await clearRemoteSubscriptionCache(sources, {}, "");
    expect(result.sources).toBe(10);
    expect(result.attempted).toBe(20);
    expect(result.cleared).toBe(20);
    expect(deleteMock).toHaveBeenCalledTimes(20);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(6);
  });
});

async function patchSettings(body: Record<string, unknown>) {
  const response = await workerRequest("/api/settings", { ...jsonInit(body), method: "PATCH" });
  expect(response.status).toBe(200);
}

function jsonInit(body: Record<string, unknown>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function workerRequest(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
  );
}
