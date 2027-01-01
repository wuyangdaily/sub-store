import { exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ADMIN_TOKEN = "test-admin-token";
const DOWNLOAD_TOKEN = "test-download-token";

describe("record id case sensitivity", () => {
  it("preserves uppercase ids and renames case-only, download stays case-sensitive", async () => {
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "CaseSrc",
            name: "CaseSrc",
            type: "local",
            content: "trojan://password@example.com:443#Node",
          }),
        )
      ).status,
    ).toBe(200);
    // Exact-match uniqueness: the lowercase twin is a separate record.
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "casesrc",
            name: "casesrc",
            type: "local",
            content: "trojan://password@example.com:443#Node2",
          }),
        )
      ).status,
    ).toBe(200);
    expect((await workerRequest("/api/sources/CaseSrc")).status).toBe(200);
    expect((await workerRequest("/api/sources/CASESRC")).status).toBe(404);

    expect(
      (
        await workerRequest(
          "/api/collections",
          jsonInit({ id: "casecol", name: "CaseCol", sourceIds: ["CaseSrc"] }),
        )
      ).status,
    ).toBe(200);

    // Case-only rename daily -> Daily style: id changes, old id is gone.
    const renamed = await workerRequest("/api/collections/casecol", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "CaseCol", name: "CaseCol", sourceIds: ["CaseSrc"] }),
    });
    expect(renamed.status).toBe(200);
    const renamedBody = (await renamed.json()) as { data?: { id?: string } };
    expect(renamedBody.data?.id).toBe("CaseCol");
    expect((await workerRequest("/api/collections/casecol")).status).toBe(404);
    expect((await workerRequest("/api/collections/CaseCol")).status).toBe(200);

    // Download lookup is case-sensitive: new case works, old case 404s.
    expect((await download(`/download/collection/CaseCol/mihomo/${DOWNLOAD_TOKEN}`)).status).toBe(
      200,
    );
    expect((await download(`/download/collection/casecol/mihomo/${DOWNLOAD_TOKEN}`)).status).toBe(
      404,
    );

    // Case-only rename onto an existing exact id conflicts.
    expect(
      (
        await workerRequest(
          "/api/collections",
          jsonInit({ id: "conflictcol", name: "conflictcol", sourceIds: ["CaseSrc"] }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/collections",
          jsonInit({ id: "ConflictCol", name: "ConflictCol", sourceIds: ["CaseSrc"] }),
        )
      ).status,
    ).toBe(200);
    const conflict = await workerRequest("/api/collections/conflictcol", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "ConflictCol", name: "ConflictCol", sourceIds: ["CaseSrc"] }),
    });
    expect(conflict.status).toBe(409);
  });

  it("source rename rewrites collection sourceIds", async () => {
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "renamesrc",
            name: "renamesrc",
            type: "local",
            content: "trojan://password@example.com:443#Node",
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/collections",
          jsonInit({ id: "renamecol", name: "renamecol", sourceIds: ["renamesrc"] }),
        )
      ).status,
    ).toBe(200);
    const renamed = await workerRequest("/api/sources/renamesrc", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: "RenameSrc",
        name: "RenameSrc",
        type: "local",
        content: "trojan://password@example.com:443#Node",
      }),
    });
    expect(renamed.status).toBe(200);
    const collection = (await (await workerRequest("/api/collections/renamecol")).json()) as {
      data?: { sourceIds?: string[] };
    };
    expect(collection.data?.sourceIds).toEqual(["RenameSrc"]);
  });

  it("renames to an arbitrary new name, download follows the new name only", async () => {
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "DailySrc",
            name: "DailySrc",
            type: "local",
            content: "trojan://password@example.com:443#Node",
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/collections",
          jsonInit({ id: "Daily", name: "Daily", sourceIds: ["DailySrc"] }),
        )
      ).status,
    ).toBe(200);

    const renamed = await workerRequest("/api/collections/Daily", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "aily", name: "aily", sourceIds: ["DailySrc"] }),
    });
    expect(renamed.status).toBe(200);
    const renamedBody = (await renamed.json()) as { data?: { id?: string; name?: string } };
    expect(renamedBody.data?.id).toBe("aily");
    expect(renamedBody.data?.name).toBe("aily");
    expect((await workerRequest("/api/collections/Daily")).status).toBe(404);
    expect((await workerRequest("/api/collections/aily")).status).toBe(200);
    expect((await download(`/download/collection/aily/mihomo/${DOWNLOAD_TOKEN}`)).status).toBe(200);
    expect((await download(`/download/collection/Daily/mihomo/${DOWNLOAD_TOKEN}`)).status).toBe(
      404,
    );

    // Renaming onto an existing exact id conflicts and keeps the old name.
    expect(
      (
        await workerRequest(
          "/api/collections",
          jsonInit({ id: "taken", name: "taken", sourceIds: ["DailySrc"] }),
        )
      ).status,
    ).toBe(200);
    const conflict = await workerRequest("/api/collections/aily", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "taken", name: "taken", sourceIds: ["DailySrc"] }),
    });
    expect(conflict.status).toBe(409);
    expect((await workerRequest("/api/collections/aily")).status).toBe(200);
  });
});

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

async function download(path: string) {
  return workerExports.default.fetch(new Request(`https://example.com${path}`));
}
