import { exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ADMIN_TOKEN = "test-admin-token";

describe("delete reference integrity", () => {
  it("blocks deleting a template used by a collection, then allows it", async () => {
    expect(
      (
        await workerRequest(
          "/api/templates",
          jsonInit({
            id: "ref10-template",
            name: "ref10-template",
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
          "/api/sources",
          jsonInit({
            id: "ref10-src",
            name: "ref10-src",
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
          jsonInit({
            id: "ref10-col",
            name: "ref10-col",
            sourceIds: ["ref10-src"],
            templateId: "ref10-template",
          }),
        )
      ).status,
    ).toBe(200);

    const blocked = await workerRequest("/api/templates/ref10-template", { method: "DELETE" });
    expect(blocked.status).toBe(409);
    expect(await messageOf(blocked)).toContain("Template is used by collections: ref10-col");
    // Still there after the blocked delete.
    expect((await workerRequest("/api/templates/ref10-template")).status).toBe(200);

    expect(
      (await workerRequest("/api/collections/ref10-col?mode=permanent", { method: "DELETE" }))
        .status,
    ).toBe(200);
    expect(
      (await workerRequest("/api/templates/ref10-template?mode=permanent", { method: "DELETE" }))
        .status,
    ).toBe(200);
  });

  it("blocks deleting a source used by a file (sourceName and process action)", async () => {
    expect(
      (
        await workerRequest(
          "/api/sources",
          jsonInit({
            id: "ref10-file-src",
            name: "ref10-file-src",
            type: "local",
            content: "trojan://password@example.com:443#Node",
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/files",
          jsonInit({
            name: "ref10-from-sub",
            displayName: "ref10-from-sub",
            type: "mihomoConfig",
            sourceType: "subscription",
            sourceName: "ref10-file-src",
            mode: "config",
            content: "",
          }),
        )
      ).status,
    ).toBe(200);

    const blocked = await workerRequest("/api/sources/ref10-file-src", { method: "DELETE" });
    expect(blocked.status).toBe(409);
    expect(await messageOf(blocked)).toContain("Source is used by files: ref10-from-sub");

    expect(
      (await workerRequest("/api/file/ref10-from-sub?mode=permanent", { method: "DELETE" })).status,
    ).toBe(200);

    // Same via an Add Proxies process action.
    expect(
      (
        await workerRequest(
          "/api/files",
          jsonInit({
            name: "ref10-process",
            displayName: "ref10-process",
            type: "mihomoConfig",
            sourceType: "none",
            sourceName: "",
            mode: "config",
            content: "",
            process: [
              {
                type: "Add Proxies From Subscription Operator",
                args: { sourceType: "subscription", sourceName: "ref10-file-src" },
              },
            ],
          }),
        )
      ).status,
    ).toBe(200);
    const blockedAgain = await workerRequest("/api/sources/ref10-file-src", { method: "DELETE" });
    expect(blockedAgain.status).toBe(409);
    expect(await messageOf(blockedAgain)).toContain("files: ref10-process");

    expect(
      (await workerRequest("/api/file/ref10-process?mode=permanent", { method: "DELETE" })).status,
    ).toBe(200);
    expect(
      (await workerRequest("/api/sources/ref10-file-src?mode=permanent", { method: "DELETE" }))
        .status,
    ).toBe(200);
  });

  it("blocks deleting a collection used by a file and a file used by another file", async () => {
    expect(
      (
        await workerRequest(
          "/api/collections",
          jsonInit({
            id: "ref10-file-col",
            name: "ref10-file-col",
            sourceIds: [],
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/files",
          jsonInit({
            name: "ref10-from-col",
            displayName: "ref10-from-col",
            type: "mihomoConfig",
            sourceType: "collection",
            sourceName: "ref10-file-col",
            mode: "config",
            content: "",
          }),
        )
      ).status,
    ).toBe(200);
    const blockedCollection = await workerRequest("/api/collections/ref10-file-col", {
      method: "DELETE",
    });
    expect(blockedCollection.status).toBe(409);
    expect(await messageOf(blockedCollection)).toContain(
      "Collection is used by files: ref10-from-col",
    );
    expect(
      (await workerRequest("/api/file/ref10-from-col?mode=permanent", { method: "DELETE" })).status,
    ).toBe(200);
    expect(
      (await workerRequest("/api/collections/ref10-file-col?mode=permanent", { method: "DELETE" }))
        .status,
    ).toBe(200);

    expect(
      (
        await workerRequest(
          "/api/files",
          jsonInit({
            name: "ref10-inner",
            displayName: "ref10-inner",
            type: "file",
            source: "local",
            content: "inner",
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await workerRequest(
          "/api/files",
          jsonInit({
            name: "ref10-outer",
            displayName: "ref10-outer",
            type: "file",
            source: "remote",
            url: "/api/file/ref10-inner",
            content: "",
          }),
        )
      ).status,
    ).toBe(200);
    const blockedFile = await workerRequest("/api/file/ref10-inner", { method: "DELETE" });
    expect(blockedFile.status).toBe(409);
    expect(await messageOf(blockedFile)).toContain("File is used by files: ref10-outer");
    expect(
      (await workerRequest("/api/file/ref10-outer?mode=permanent", { method: "DELETE" })).status,
    ).toBe(200);
    expect(
      (await workerRequest("/api/file/ref10-inner?mode=permanent", { method: "DELETE" })).status,
    ).toBe(200);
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

async function workerRequest(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${ADMIN_TOKEN}`);
  return workerExports.default.fetch(
    new Request(`https://example.com${path}`, { ...init, headers }),
  );
}
