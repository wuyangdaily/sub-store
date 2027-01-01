import { env, exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { getSettings, getSource, updateSettings, upsertSource } from "../src/lib/store";
import {
  createDownloadGrant,
  listShares,
  updateDownloadGrant,
} from "../src/lib/compatibility-resources";

const ADMIN_TOKEN = "test-admin-token";

describe("D1 concurrency guards", () => {
  it("concurrent creates of the same id: one wins, the other gets 409", async () => {
    const [first, second] = await Promise.all([
      createRaceSource("Race A"),
      createRaceSource("Race B"),
    ]);
    expect([first.status, second.status].toSorted((a, b) => a - b)).toEqual([200, 409]);
    const stored = await getSource(env, "race11-src");
    expect(["Race A", "Race B"]).toContain(stored?.name);
  });

  it("a PATCH built on a stale version fails instead of overwriting", async () => {
    const created = await upsertSource(
      env,
      {
        id: "race11-patch",
        name: "Original",
        type: "local",
        content: "trojan://password@example.com:443#Node",
      },
      { insertOnly: true },
    );
    // A concurrent edit lands first, bumping the version.
    await upsertSource(
      env,
      { ...created, name: "Concurrent" },
      { expectedUpdatedAt: created.updatedAt },
    );
    await expect(
      upsertSource(
        env,
        { ...created, name: "Stale overwrite" },
        { expectedUpdatedAt: created.updatedAt },
      ),
    ).rejects.toThrow(/modified concurrently/);
    expect((await getSource(env, "race11-patch"))?.name).toBe("Concurrent");

    // Insert-only against an existing id also conflicts.
    await expect(upsertSource(env, { ...created }, { insertOnly: true })).rejects.toThrow(
      /already exists/,
    );
  });

  it("concurrent settings merges keep both writers' keys", async () => {
    await Promise.all([
      updateSettings(env, { race11KeyA: "a" }),
      updateSettings(env, { race11KeyB: "b" }),
      updateSettings(env, { race11KeyC: "c" }),
    ]);
    const settings = await getSettings(env);
    expect(settings.race11KeyA).toBe("a");
    expect(settings.race11KeyB).toBe("b");
    expect(settings.race11KeyC).toBe("c");
  });

  it("concurrent share creates get distinct sort orders; field updates do not clobber", async () => {
    await upsertSource(
      env,
      {
        id: "race11-share-src",
        name: "race11-share-src",
        type: "local",
        content: "trojan://password@example.com:443#Node",
      },
      { insertOnly: true },
    ).catch(() => undefined);
    const grants = await Promise.all(
      Array.from({ length: 5 }, () =>
        createDownloadGrant(env, { resourceType: "source", resourceId: "race11-share-src" }),
      ),
    );
    const orders = grants.map((grant) => grant.grant!.sortOrder);
    expect(new Set(orders).size).toBe(orders.length);

    const target = grants[0].grant!;
    const expiresAt = Date.now() + 60_000;
    await Promise.all([
      updateDownloadGrant(env, target.id, { enabled: false }),
      updateDownloadGrant(env, target.id, { expiresAt }),
    ]);
    const stored = (await listShares(env)).find((share) => share.id === target.id);
    expect(stored?.enabled).toBe(false);
    expect(stored?.expiresAt).toBe(expiresAt);
  });
});

function createRaceSource(name: string) {
  return workerRequest(
    "/api/sources",
    jsonInit({
      id: "race11-src",
      name,
      type: "local",
      content: "trojan://password@example.com:443#Node",
    }),
  );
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
