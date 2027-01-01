import { exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ADMIN_TOKEN = "test-admin-token";

describe("Batch tag management", () => {
  it("advertises feature.tags and creates custom tags", async () => {
    const envBody = await jsonObject(await workerRequest("/api/env"));
    expect(getPath(envBody, "data", "feature", "tags")).toBe(true);

    await setSettings({ tagOrder: [], customTags: [] });
    const created = await workerRequest("/api/tags", jsonInit({ name: "  custom-one  " }));
    expect(created.status).toBe(200);
    const createdBody = await jsonObject(created);
    expect(getPath(createdBody, "data", "customTags")).toEqual(["custom-one"]);
    // No custom order yet: creating a tag must not invent one.
    expect(getPath(createdBody, "data", "tagOrder")).toEqual([]);

    const duplicate = await workerRequest("/api/tags", jsonInit({ name: "custom-one" }));
    expect(duplicate.status).toBe(409);
    expect(getPath(await jsonObject(duplicate), "error", "message")).toContain("already exists");

    const comma = await workerRequest("/api/tags", jsonInit({ name: "a,b" }));
    expect(comma.status).toBe(400);

    const listed = await jsonObject(await workerRequest("/api/tags"));
    const tags = getPath(listed, "data", "tags") as Array<Record<string, unknown>>;
    expect(tags.map((tag) => tag.name)).toContain("custom-one");
    expect(getPath(listed, "data", "customTags")).toEqual(["custom-one"]);
  });

  it("previews and applies a rename across sources, collections, and settings", async () => {
    await createSource("tag-src-a", "Tag Src A", { tag: ["hk", "fast"] });
    await createSource("tag-src-b", "Tag Src B", { tag: ["jp"] });
    await createSource("tag-src-c", "Tag Src C", { tag: "hk, keep" });
    await createCollection("tag-col", "Tag Col", ["tag-src-a"], {
      tag: ["fav"],
      subscriptionTags: ["hk"],
    });
    await setSettings({ tagOrder: ["hk", "jp", "fav"], customTags: ["hk"] });

    const preview = await workerRequest(
      "/api/tags/preview",
      jsonInit({ action: "rename", from: "hk", to: "jp" }),
    );
    expect(preview.status).toBe(200);
    const impact = getPath(await jsonObject(preview), "data") as Record<string, unknown>;
    expect(impact.items).toEqual([
      { scope: "subs", name: "Tag Src A" },
      { scope: "subs", name: "Tag Src C" },
      { scope: "collections", name: "Tag Col", subscriptionTags: true },
    ]);
    // subscriptionTags [hk] selected A+C; after the rename [jp] also selects B.
    expect(impact.collections).toEqual([
      { name: "Tag Col", added: ["Tag Src B"], removed: [], shares: [] },
    ]);

    const renamed = await workerRequest(
      "/api/tags/rename",
      jsonInit({ from: "hk", to: "jp", expectedImpact: impact }),
    );
    expect(renamed.status).toBe(200);
    const renamedBody = await jsonObject(renamed);
    expect(getPath(renamedBody, "data", "totalUpdated")).toBe(3);
    expect(getPath(renamedBody, "data", "tagOrder")).toEqual(["jp", "fav"]);
    expect(getPath(renamedBody, "data", "customTags")).toEqual(["jp"]);

    expect(await sourceTags("tag-src-a")).toEqual(["jp", "fast"]);
    // Legacy comma-string tags are rewritten as arrays.
    expect(await sourceTags("tag-src-c")).toEqual(["jp", "keep"]);
    const collection = await jsonObject(await workerRequest("/api/collections/tag-col"));
    expect(getPath(collection, "data", "meta", "tag")).toEqual(["fav"]);
    expect(getPath(collection, "data", "meta", "subscriptionTags")).toEqual(["jp"]);

    const settings = await jsonObject(await workerRequest("/api/settings"));
    expect(getPath(settings, "data", "tagOrder")).toEqual(["jp", "fav"]);
    expect(getPath(settings, "data", "customTags")).toEqual(["jp"]);
  });

  it("rejects a stale preview with TAG_IMPACT_CHANGED and changes nothing", async () => {
    await createSource("tag-stale-a", "Tag Stale A", { tag: ["stale"] });
    const preview = await workerRequest(
      "/api/tags/preview",
      jsonInit({ action: "rename", from: "stale", to: "fresh" }),
    );
    const impact = getPath(await jsonObject(preview), "data");

    await createSource("tag-stale-b", "Tag Stale B", { tag: ["stale"] });
    const renamed = await workerRequest(
      "/api/tags/rename",
      jsonInit({ from: "stale", to: "fresh", expectedImpact: impact }),
    );
    expect(renamed.status).toBe(409);
    expect(getPath(await jsonObject(renamed), "error", "code")).toBe("TAG_IMPACT_CHANGED");
    expect(await sourceTags("tag-stale-a")).toEqual(["stale"]);
    expect(await sourceTags("tag-stale-b")).toEqual(["stale"]);
  });

  it("merges and deletes tags, deduping items that carried several sources", async () => {
    await createSource("tag-merge-a", "Tag Merge A", { tag: ["m1", "m2", "stay"] });
    await createSource("tag-merge-b", "Tag Merge B", { tag: ["m2"] });
    await setSettings({ tagOrder: ["m1", "m2", "stay"], customTags: ["m1"] });

    const mergePreview = await workerRequest(
      "/api/tags/preview",
      jsonInit({ action: "merge", sources: ["m1", "m2"], target: "merged" }),
    );
    const mergeImpact = getPath(await jsonObject(mergePreview), "data");
    const merged = await workerRequest(
      "/api/tags/merge",
      jsonInit({ sources: ["m1", "m2"], target: "merged", expectedImpact: mergeImpact }),
    );
    expect(merged.status).toBe(200);
    expect(getPath(await jsonObject(merged), "data", "tagOrder")).toEqual(["merged", "stay"]);
    expect(await sourceTags("tag-merge-a")).toEqual(["merged", "stay"]);
    expect(await sourceTags("tag-merge-b")).toEqual(["merged"]);

    const deletePreview = await workerRequest(
      "/api/tags/preview",
      jsonInit({ action: "delete", tags: ["merged"] }),
    );
    const deleteImpact = getPath(await jsonObject(deletePreview), "data");
    const deleted = await workerRequest(
      "/api/tags/delete",
      jsonInit({ tags: ["merged"], expectedImpact: deleteImpact }),
    );
    expect(deleted.status).toBe(200);
    const deletedBody = await jsonObject(deleted);
    expect(getPath(deletedBody, "data", "totalUpdated")).toBe(2);
    expect(getPath(deletedBody, "data", "tagOrder")).toEqual(["stay"]);
    expect(getPath(deletedBody, "data", "customTags")).toEqual([]);
    expect(await sourceTags("tag-merge-a")).toEqual(["stay"]);
    expect(await sourceTags("tag-merge-b")).toEqual([]);
  });

  it("reorders tags and rejects unknown names in the order", async () => {
    await createSource("tag-order-a", "Tag Order A", { tag: ["o1", "o2"] });
    const reordered = await workerRequest("/api/tags/order", jsonInit({ tagOrder: ["o2", "o1"] }));
    expect(reordered.status).toBe(200);
    expect(getPath(await jsonObject(reordered), "data", "tagOrder")).toEqual(["o2", "o1"]);

    const unknown = await workerRequest("/api/tags/order", jsonInit({ tagOrder: ["o1", "nope"] }));
    expect(unknown.status).toBe(400);
    expect(getPath(await jsonObject(unknown), "error", "message")).toContain("nope");

    const reset = await workerRequest("/api/tags/order", jsonInit({ tagOrder: [] }));
    expect(reset.status).toBe(200);
    expect(getPath(await jsonObject(reset), "data", "tagOrder")).toEqual([]);
  });

  it("fails explicitly on invalid mutations", async () => {
    const cases: Array<[string, Record<string, unknown>, number]> = [
      [
        "/api/tags/rename",
        { from: "x", to: "x", expectedImpact: { items: [], collections: [] } },
        400,
      ],
      ["/api/tags/rename", { from: "x", to: "y" }, 400],
      [
        "/api/tags/merge",
        { sources: ["x"], target: "x", expectedImpact: { items: [], collections: [] } },
        400,
      ],
      ["/api/tags/delete", { tags: [], expectedImpact: { items: [], collections: [] } }, 400],
      ["/api/tags/preview", { action: "bogus" }, 400],
      [
        "/api/tags/rename",
        { from: "never-existed", to: "y", expectedImpact: { items: [], collections: [] } },
        404,
      ],
    ];
    for (const [path, body, status] of cases) {
      const response = await workerRequest(path, jsonInit(body));
      expect(response.status, `${path} ${JSON.stringify(body)}`).toBe(status);
      expect(getPath(await jsonObject(response), "status")).toBe("failed");
    }
  });
});

async function createSource(id: string, name: string, meta: Record<string, unknown>) {
  const response = await workerRequest(
    "/api/sources",
    jsonInit({
      id,
      name,
      type: "local",
      content: `trojan://password@example.com:443#${encodeURIComponent(name)}`,
      meta,
    }),
  );
  expect(response.status, `create source ${id}`).toBe(200);
}

async function createCollection(
  id: string,
  name: string,
  sourceIds: string[],
  meta: Record<string, unknown>,
) {
  const response = await workerRequest("/api/collections", jsonInit({ id, name, sourceIds, meta }));
  expect(response.status, `create collection ${id}`).toBe(200);
}

async function setSettings(input: Record<string, unknown>) {
  const response = await workerRequest("/api/settings", { ...jsonInit(input), method: "PATCH" });
  expect(response.status, "patch settings").toBe(200);
}

async function sourceTags(id: string) {
  const body = await jsonObject(await workerRequest(`/api/sources/${id}`));
  return getPath(body, "data", "meta", "tag");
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
