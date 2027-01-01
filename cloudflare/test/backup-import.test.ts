import { env, exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ADMIN_TOKEN = "test-admin-token";
const DOWNLOAD_TOKEN = "test-download-token";

describe("backup export/import", () => {
  it("exports shares and restores them so links keep working", async () => {
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "backup12-src",
            name: "backup12-src",
            type: "local",
            content: "trojan://password@example.com:443#Backup%20Node",
          }),
        )
      ).status,
    ).toBe(200);
    const shareCreate = await workerRequest(
      "/api/token",
      jsonInit({
        payload: { type: "sub", name: "backup12-src", token: "backup12-share-token" },
        options: { mode: "count", count: 5, usedCount: 1 },
      }),
    );
    expect(shareCreate.status).toBe(200);

    const exported = await workerRequest("/api/storage");
    expect(exported.status).toBe(200);
    const backup = (await exported.json()) as {
      version: number;
      shares: Array<Record<string, unknown>>;
      sources: Array<Record<string, unknown>>;
    };
    expect(backup.version).toBe(2);
    const share = backup.shares.find((entry) => entry.resourceId === "backup12-src");
    expect(share?.token).toBe("backup12-share-token");
    expect(String(share?.tokenHash)).toMatch(/^[0-9a-f]{64}$/);
    expect(share?.count).toBe(5);
    expect(share?.usedCount).toBe(1);

    // Wipe the share and the source, then restore from the backup:
    // the share link must work again with its count intact.
    await env.DB.prepare("DELETE FROM download_grants WHERE resource_id = 'backup12-src'").run();
    await env.DB.prepare("DELETE FROM sources WHERE id = 'backup12-src'").run();
    const restore = await workerRequest(
      "/api/storage",
      jsonInit({
        version: backup.version,
        sources: backup.sources.filter((source) => source.id === "backup12-src"),
        shares: [share],
      }),
    );
    expect(restore.status).toBe(200);
    const restoreData = ((await restore.json()) as { data: Record<string, unknown> }).data;
    expect(restoreData.shares).toBe(1);
    expect(restoreData.mode).toBe("merge");

    const download = await workerRequest(
      "/share/sub/backup12-src?token=backup12-share-token",
      {},
      false,
    );
    expect(download.status).toBe(200);
    expect(await download.text()).toContain("Backup");
  });

  it("merge reports overwritten ids; add-only rejects them untouched", async () => {
    const payload = {
      sources: [
        {
          id: "backup12-src",
          name: "Overwritten Name",
          type: "local",
          content: "trojan://password@example.com:443#Other%20Node",
        },
      ],
    };
    const addOnly = await workerRequest("/api/storage", jsonInit({ ...payload, mode: "add-only" }));
    expect(addOnly.status).toBe(400);
    expect(await messageOf(addOnly)).toContain("add-only");
    expect(
      await messageOf(
        await workerRequest("/api/storage", jsonInit({ ...payload, overwrite: false })),
      ),
    ).toContain("backup12-src");
    // Untouched by the rejected imports.
    const before = await workerRequest("/api/sources/backup12-src");
    expect(((await before.json()) as { data: { name: string } }).data.name).toBe("backup12-src");

    const merge = await workerRequest("/api/storage", jsonInit(payload));
    expect(merge.status).toBe(200);
    const data = ((await merge.json()) as { data: { overwritten: { sources: string[] } } }).data;
    expect(data.overwritten.sources).toEqual(["backup12-src"]);
    const after = await workerRequest("/api/sources/backup12-src");
    expect(((await after.json()) as { data: { name: string } }).data.name).toBe("Overwritten Name");
  });

  it("rejects dangling references, bad versions and malformed sections", async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ version: 99, sources: [] }, "Unsupported backup version"],
      [{ sources: "nope" }, "must be an array"],
      [{ settings: [] }, "settings must be an object"],
      [{ subs: [] }, "no recognized backup sections"],
      [{ collections: [{ id: "backup12-col", sourceIds: ["missing-src"] }] }, "missing sources"],
      [
        { collections: [{ id: "backup12-col", sourceIds: [], templateId: "missing-template" }] },
        "missing template",
      ],
      [
        {
          shares: [
            {
              id: "backup12-share",
              resourceType: "source",
              resourceId: "missing-src",
              token: "backup12-token-value",
            },
          ],
        },
        "missing source",
      ],
      [
        {
          shares: [
            {
              id: "backup12-share",
              resourceType: "source",
              resourceId: "backup12-src",
            },
          ],
        },
        "token or tokenHash",
      ],
      [
        { sources: [{ id: "backup12-bad", type: "remote", url: "ftp://example.com/sub" }] },
        "http or https",
      ],
      [{ mode: "replace", sources: [] }, 'mode must be "merge" or "add-only"'],
    ];
    for (const [payload, fragment] of cases) {
      const response = await workerRequest("/api/storage", jsonInit(payload));
      expect(response.status, JSON.stringify(payload)).toBe(400);
      expect(await messageOf(response), JSON.stringify(payload)).toContain(fragment);
    }
    // Nothing from the rejected payloads was applied.
    expect((await workerRequest("/api/collections/backup12-col")).status).toBe(404);
  });

  it("settings-only import deep-merges (clear-data semantics preserved)", async () => {
    expect(
      (
        await workerRequest("/api/settings", {
          ...jsonInit({ backup12Setting: { keep: true, change: "before" } }),
          method: "PATCH",
        })
      ).status,
    ).toBe(200);
    const clearData = await workerRequest(
      "/api/storage",
      jsonInit({
        content: JSON.stringify({ settings: { backup12Setting: { change: "after" } } }),
      }),
    );
    expect(clearData.status).toBe(200);
    const settings = await workerRequest("/api/settings");
    const data = ((await settings.json()) as { data: Record<string, unknown> }).data;
    expect(data.backup12Setting).toEqual({ keep: true, change: "after" });
  });

  it("version 1 backups without shares still import", async () => {
    const response = await workerRequest(
      "/api/storage",
      jsonInit({
        version: 1,
        sources: [
          {
            id: "backup12-v1",
            name: "backup12-v1",
            type: "local",
            content: "trojan://password@example.com:443#V1%20Node",
          },
        ],
      }),
    );
    expect(response.status).toBe(200);
    const data = ((await response.json()) as { data: Record<string, unknown> }).data;
    expect(data.shares).toBe(0);
    expect(DOWNLOAD_TOKEN).toBeTruthy();
  });
});

async function messageOf(response: Response): Promise<string> {
  const body = (await response.json()) as { error?: { message?: string } };
  return body.error?.message || "";
}

function jsonInit(body: Record<string, unknown>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function workerRequest(path: string, init: RequestInit = {}, includeAdmin = true) {
  const headers = new Headers(init.headers);
  if (includeAdmin) headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
  );
}
