import { exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ADMIN_TOKEN = "test-admin-token";
const LOCAL_CONTENT = "trojan://password@example.com:443#Projection%20Node";
const FILE_CONTENT = "projection-file-body";

describe("D1 list column projection", () => {
  it("omits source/file/template bodies in lists and serves them in details", async () => {
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "projection-src",
            name: "Projection Src",
            type: "local",
            content: LOCAL_CONTENT,
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/files",
          jsonInit({
            name: "projection-file",
            displayName: "Projection File",
            type: "file",
            source: "local",
            content: FILE_CONTENT,
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/templates",
          jsonInit({
            id: "projection-template",
            name: "Projection Template",
            target: "mihomo",
            config: { "mixed-port": 7890, rules: ["MATCH,DIRECT"] },
          }),
        )
      ).status,
    ).toBe(200);

    const sources = await dataList("/api/sources");
    const source = sources.find((item) => item.id === "projection-src");
    expect(source?.content).toBe("");
    expect(source?.contentOmitted).toBe(true);
    const sourceDetail = await dataObject("/api/sources/projection-src");
    expect(sourceDetail.content).toBe(LOCAL_CONTENT);
    expect(sourceDetail.contentOmitted).toBeUndefined();

    const files = await dataList("/api/files");
    const file = files.find((item) => item.name === "projection-file");
    expect(file?.content).toBe("");
    expect(file?.contentOmitted).toBe(true);
    // wholeFiles keeps whole-record semantics; wholeFile is the detail.
    const whole = await dataList("/api/wholeFiles");
    expect(whole.find((item) => item.name === "projection-file")?.content).toBe(FILE_CONTENT);
    const fileDetail = await dataObject("/api/wholeFile/projection-file");
    expect(fileDetail.content).toBe(FILE_CONTENT);
    expect(fileDetail.contentOmitted).toBeUndefined();

    const templates = await dataList("/api/templates");
    const template = templates.find((item) => item.id === "projection-template");
    expect(template?.config).toEqual({});
    expect(template?.configOmitted).toBe(true);
    const builtin = templates.find((item) => item.id === "mihomo-basic");
    expect(builtin?.configOmitted).toBe(true);
    const templateDetail = await dataObject("/api/templates/projection-template");
    expect(templateDetail.configOmitted).toBeUndefined();
    expect(JSON.stringify(templateDetail.config)).toContain("MATCH,DIRECT");
    const builtinDetail = await dataObject("/api/templates/mihomo-basic");
    expect(JSON.stringify(builtinDetail.config)).toContain("proxyGroups");
  });

  it("echoing a summary back on PATCH preserves the stored body", async () => {
    // The list eye toggle sends the whole summary record.
    const toggle = await workerRequest("/api/sources/projection-src", {
      ...jsonInit({
        id: "projection-src",
        name: "Projection Src",
        type: "local",
        url: "",
        content: "",
        contentOmitted: true,
        filters: [],
        enabled: false,
        meta: {},
      }),
      method: "PATCH",
    });
    expect(toggle.status).toBe(200);
    expect((await dataObject("/api/sources/projection-src")).content).toBe(LOCAL_CONTENT);

    const filePatch = await workerRequest("/api/file/projection-file", {
      ...jsonInit({ name: "projection-file", content: "", contentOmitted: true, remark: "kept" }),
      method: "PATCH",
    });
    expect(filePatch.status).toBe(200);
    const fileDetail = await dataObject("/api/wholeFile/projection-file");
    expect(fileDetail.content).toBe(FILE_CONTENT);
    expect(fileDetail.contentOmitted).toBeUndefined();

    const templatePatch = await workerRequest("/api/templates/projection-template", {
      ...jsonInit({
        id: "projection-template",
        name: "Projection Template Renamed",
        configOmitted: true,
      }),
      method: "PATCH",
    });
    expect(templatePatch.status).toBe(200);
    const templateDetail = await dataObject("/api/templates/projection-template");
    expect(JSON.stringify(templateDetail.config)).toContain("MATCH,DIRECT");
  });

  it("rejects creating a copy from an omitted summary", async () => {
    const sourceCopy = await workerRequest(
      "/api/sources",
      jsonInit({
        id: "projection-src-copy",
        name: "Copy",
        type: "local",
        content: "",
        contentOmitted: true,
      }),
    );
    expect(sourceCopy.status).toBe(400);
    const fileCopy = await workerRequest(
      "/api/files",
      jsonInit({
        name: "projection-file-copy",
        type: "file",
        source: "local",
        content: "",
        contentOmitted: true,
      }),
    );
    expect(fileCopy.status).toBe(400);
  });

  it("archive list extracts display fields without snapshot bodies", async () => {
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "projection-archive-src",
            name: "Archive Src",
            type: "local",
            content: LOCAL_CONTENT,
            meta: { remark: "archive-note", tag: ["proj"], icon: "https://example.com/i.png" },
          }),
        )
      ).status,
    ).toBe(200);
    const deleted = await workerRequest("/api/sources/projection-archive-src?mode=archive", {
      method: "DELETE",
    });
    expect(deleted.status).toBe(200);

    const archives = await dataList("/api/archives");
    const entry = archives.find((item) => item.name === "projection-archive-src");
    expect(entry?.remark).toBe("archive-note");
    expect(entry?.tag).toEqual(["proj"]);
    expect(JSON.stringify(entry)).not.toContain("trojan://");

    const recycle = await dataList("/api/recycle-bin");
    const recycleEntry = recycle.find((item) => item.resourceId === "projection-archive-src");
    expect(JSON.stringify(recycleEntry)).not.toContain("trojan://");
    expect(JSON.stringify(recycleEntry)).not.toContain("tokenHash");

    // Restore still reads the full snapshot.
    const restore = await workerRequest(`/api/archives/${entry?.id}/restore`, { method: "POST" });
    expect(restore.status).toBe(200);
    expect((await dataObject("/api/sources/projection-archive-src")).content).toBe(LOCAL_CONTENT);
  });
});

async function dataList(path: string) {
  const response = await workerRequest(path);
  expect(response.status, path).toBe(200);
  return getPath(await jsonObject(response), "data") as Record<string, unknown>[];
}

async function dataObject(path: string) {
  const response = await workerRequest(path);
  expect(response.status, path).toBe(200);
  return getPath(await jsonObject(response), "data") as Record<string, unknown>;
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
