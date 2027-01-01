import { exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ADMIN_TOKEN = "test-admin-token";

type ArchiveEntry = {
  id: string;
  archivedAt?: number;
  itemType: string;
  shareType?: string;
  name?: string;
  displayName?: string;
  remark?: string | null;
  tag?: string[];
  snapshot?: Record<string, unknown>;
};

describe("archive page API over the recycle bin", () => {
  it("maps sources, collections, templates, files and shares to archive entries", async () => {
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "b8-source",
            name: "B8 Source",
            type: "local",
            content: "trojan://password@example.com:443#B8",
            meta: { remark: "source note", tag: ["b8"], icon: "https://example.com/icon.png" },
            enabled: true,
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/collections",
          jsonInit({
            id: "b8-collection",
            name: "B8 Collection",
            sourceIds: [],
            templateId: "mihomo-basic",
            meta: { remark: "collection note", tag: "b8,group" },
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/templates",
          jsonInit({
            id: "b8-template",
            name: "B8 Template",
            target: "mihomo",
            config: {
              proxyGroups: [{ name: "Proxy", type: "select", proxies: ["$all"] }],
              rules: ["MATCH,Proxy"],
            },
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/files",
          jsonInit({
            name: "b8-file",
            displayName: "B8 File",
            type: "file",
            source: "local",
            content: "archived file",
            remark: "file note",
            tag: ["b8"],
          }),
        )
      ).status,
    ).toBe(200);
    const shareCreate = await workerRequest(
      "/api/shares",
      jsonInit({
        resourceType: "source",
        resourceId: "b8-source",
        target: "json",
      }),
    );
    expect(shareCreate.status).toBe(200);
    const shareId = String(getPath(await jsonObject(shareCreate), "data", "id"));

    for (const path of [
      `/api/shares/${shareId}`,
      "/api/file/b8-file",
      "/api/templates/b8-template",
      "/api/collections/b8-collection",
      "/api/sources/b8-source",
    ]) {
      expect((await workerRequest(`${path}?mode=archive`, { method: "DELETE" })).status, path).toBe(
        200,
      );
    }

    const entries = await archiveEntries();
    const byName = new Map(
      entries.filter((entry) => entry.itemType !== "share").map((entry) => [entry.name, entry]),
    );
    // The share entry is named after its target resource.
    const share = entries.find((entry) => entry.itemType === "share" && entry.name === "b8-source");
    expect(share?.shareType).toBe("sub");
    expect(share?.snapshot).toEqual({ type: "sub", name: "b8-source" });

    expect(byName.get("b8-source")).toMatchObject({
      itemType: "sub",
      displayName: "B8 Source",
      remark: "source note",
      tag: ["b8"],
    });
    expect(byName.get("b8-source")?.snapshot?.icon).toBe("https://example.com/icon.png");
    expect(byName.get("b8-collection")).toMatchObject({
      itemType: "col",
      displayName: "B8 Collection",
      remark: "collection note",
      tag: ["b8", "group"],
    });
    expect(byName.get("b8-template")).toMatchObject({
      itemType: "template",
      displayName: "B8 Template",
      remark: "mihomo",
    });
    expect(byName.get("b8-file")).toMatchObject({
      itemType: "file",
      displayName: "B8 File",
      remark: "file note",
      tag: ["b8"],
    });
    for (const entry of entries) expect(entry.archivedAt).toBeGreaterThan(0);

    // Display snapshots only: no subscription content, template config or
    // share token hash leaks through either list view.
    const archivesText = JSON.stringify(entries);
    expect(archivesText).not.toContain("trojan://");
    expect(archivesText).not.toContain("tokenHash");
    const recycleText = JSON.stringify(
      getPath(await jsonObject(await workerRequest("/api/recycle-bin")), "data"),
    );
    expect(recycleText).not.toContain("tokenHash");
    // Same rows in the toolbox recycle bin.
    expect(recycleText).toContain("b8-template");
  });

  it("restores and permanently deletes through /archives, in sync with the recycle bin", async () => {
    const entries = await archiveEntries();
    const template = entries.find(
      (entry) => entry.itemType === "template" && entry.name === "b8-template",
    );
    expect(template).toBeTruthy();
    expect(
      (await workerRequest(`/api/archives/${template?.id}/restore`, { method: "POST" })).status,
    ).toBe(200);
    expect((await workerRequest("/api/templates/b8-template")).status).toBe(200);
    expect((await archiveEntries()).some((entry) => entry.id === template?.id)).toBe(false);
    expect(
      (await workerRequest(`/api/archives/${template?.id}/restore`, { method: "POST" })).status,
    ).toBe(404);

    const file = (await archiveEntries()).find(
      (entry) => entry.itemType === "file" && entry.name === "b8-file",
    );
    expect(file).toBeTruthy();
    expect((await workerRequest(`/api/archives/${file?.id}`, { method: "DELETE" })).status).toBe(
      200,
    );
    expect((await workerRequest("/api/wholeFile/b8-file")).status).toBe(404);
    const recycle = getPath(
      await jsonObject(await workerRequest("/api/recycle-bin")),
      "data",
    ) as Record<string, unknown>[];
    expect(recycle.some((entry) => entry.id === file?.id)).toBe(false);
    expect((await workerRequest(`/api/archives/${file?.id}`, { method: "DELETE" })).status).toBe(
      404,
    );
  });

  it("persists the drag sort order and keeps new archives on top", async () => {
    const before = (await archiveEntries()).filter((entry) => entry.name?.startsWith("b8-"));
    expect(before.length).toBeGreaterThanOrEqual(2);
    const reversed = before.toReversed().map((entry) => entry.id);
    const sorted = await workerRequest("/api/sort/archives", jsonInit(reversed));
    expect(sorted.status).toBe(200);
    const after = (await archiveEntries()).filter((entry) => reversed.includes(entry.id));
    expect(after.map((entry) => entry.id)).toEqual(reversed);
    // archivedAt is untouched by sorting.
    const timesBefore = new Map(before.map((entry) => [entry.id, entry.archivedAt]));
    for (const entry of after) expect(entry.archivedAt).toBe(timesBefore.get(entry.id));

    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "b8-newest",
            name: "B8 Newest",
            type: "local",
            content: "trojan://password@example.com:443#Newest",
            meta: {},
            enabled: true,
          }),
        )
      ).status,
    ).toBe(200);
    expect((await workerRequest("/api/sources/b8-newest", { method: "DELETE" })).status).toBe(200);
    expect((await archiveEntries())[0]?.name).toBe("b8-newest");
  });

  it("requires admin auth", async () => {
    expect((await workerRequest("/api/archives", {}, false)).status).toBe(401);
  });
});

async function archiveEntries(): Promise<ArchiveEntry[]> {
  const response = await workerRequest("/api/archives");
  expect(response.status).toBe(200);
  return getPath(await jsonObject(response), "data") as ArchiveEntry[];
}

function jsonInit(body: unknown): RequestInit {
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

async function jsonObject(response: Response) {
  const input: unknown = await response.json();
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Expected a JSON object");
  return input as Record<string, unknown>;
}

function getPath(input: Record<string, unknown>, ...path: string[]): unknown {
  let current: unknown = input;
  for (const key of path) {
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = Reflect.get(current, key);
  }
  return current;
}
