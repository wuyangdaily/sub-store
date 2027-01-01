import { exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const ADMIN_TOKEN = "test-admin-token";
const DOWNLOAD_TOKEN = "test-download-token";

describe("Invalid share fake node", () => {
  it("defaults off: invalid tokens keep the explicit 403", async () => {
    await createSource("fake-src", "Fake Src");
    const settings = await jsonObject(await workerRequest("/api/settings"));
    expect(getPath(settings, "data", "appearanceSetting", "invalidShareFakeNode")).toBe(false);

    const invalid = await download("/download/source/fake-src/mihomo/not-a-real-token");
    expect(invalid.status).toBe(403);
    expect(invalid.headers.get("x-sub-store-fake-node")).toBeNull();

    const noToken = await download("/download/source/fake-src/mihomo");
    expect(noToken.status).toBe(403);
  });

  it("returns one fake node for unknown, expired, disabled, and wrong-target share tokens when on", async () => {
    await setFakeNode(true);

    const unknown = await download("/download/source/fake-src/mihomo/not-a-real-token");
    expect(unknown.status).toBe(200);
    expect(unknown.headers.get("x-sub-store-fake-node")).toBe("invalid-share");
    expect(unknown.headers.get("cache-control")).toBe("no-store");
    const unknownBody = await unknown.text();
    expect(unknownBody).toContain("分享已失效");
    expect(unknownBody).not.toContain("Fake Src Node");

    // No token at all is not a share link: still an explicit error.
    const noToken = await download("/download/source/fake-src/mihomo");
    expect(noToken.status).toBe(403);

    // Expired grant.
    const expiredToken = await createShare({ resourceType: "source", resourceId: "fake-src" });
    await expireShare(expiredToken);
    const expired = await download(`/download/source/fake-src/mihomo/${expiredToken}`);
    expect(expired.status).toBe(200);
    expect(await expired.text()).toContain("分享已失效");

    // Disabled grant.
    const disabled = await createShareWithId({ resourceType: "source", resourceId: "fake-src" });
    const patch = await workerRequest(`/api/shares/${disabled.id}`, {
      ...jsonInit({ enabled: false }),
      method: "PATCH",
    });
    expect(patch.status).toBe(200);
    const disabledResponse = await download(`/download/source/fake-src/mihomo/${disabled.token}`);
    expect(disabledResponse.status).toBe(200);
    expect(await disabledResponse.text()).toContain("分享已失效");

    // Grant restricted to another target.
    const restrictedToken = await createShare({
      resourceType: "source",
      resourceId: "fake-src",
      target: "surge",
    });
    const wrongTarget = await download(`/download/source/fake-src/mihomo/${restrictedToken}`);
    expect(wrongTarget.status).toBe(200);
    expect(await wrongTarget.text()).toContain("分享已失效");
    // ...while the allowed target still serves the real nodes.
    const allowed = await download(`/download/source/fake-src/surge/${restrictedToken}`);
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("x-sub-store-fake-node")).toBeNull();
    expect(await allowed.text()).toContain("Fake Src Node");
  });

  it("renders the fake node for every target format", async () => {
    await setFakeNode(true);
    for (const target of [
      "mihomo",
      "stash",
      "surge",
      "surge-mac",
      "surfboard",
      "loon",
      "egern",
      "shadowrocket",
      "qx",
      "sing-box",
      "v2ray",
      "uri",
      "json",
    ]) {
      const response = await download(`/download/collection/fake-col/${target}/not-a-real-token`);
      expect(response.status, target).toBe(200);
      const body = await response.text();
      const decoded = target === "v2ray" ? atob(body.trim()) : body;
      expect(decodeURIComponent(decoded), target).toContain("分享已失效");
    }
  });

  it("fakes a scoped share whose resource was disabled, but not main-token 404s", async () => {
    await createSource("fake-disabled-src", "Fake Disabled Src");
    const token = await createShare({ resourceType: "source", resourceId: "fake-disabled-src" });
    const disable = await workerRequest("/api/sources/fake-disabled-src", {
      ...jsonInit({ enabled: false }),
      method: "PATCH",
    });
    expect(disable.status).toBe(200);

    await setFakeNode(true);
    const scoped = await download(`/download/source/fake-disabled-src/mihomo/${token}`);
    expect(scoped.status).toBe(200);
    expect(await scoped.text()).toContain("分享已失效");

    const main = await download(`/download/source/fake-disabled-src/mihomo/${DOWNLOAD_TOKEN}`);
    expect(main.status).toBe(404);

    await setFakeNode(false);
    const scopedOff = await download(`/download/source/fake-disabled-src/mihomo/${token}`);
    expect(scopedOff.status).toBe(404);
    const invalidOff = await download("/download/source/fake-src/mihomo/not-a-real-token");
    expect(invalidOff.status).toBe(403);
  });

  it("keeps valid scoped shares and the main token serving real nodes", async () => {
    await setFakeNode(true);
    const token = await createShare({ resourceType: "source", resourceId: "fake-src" });
    const scoped = await download(`/download/source/fake-src/mihomo/${token}`);
    expect(scoped.status).toBe(200);
    expect(scoped.headers.get("x-sub-store-fake-node")).toBeNull();
    expect(await scoped.text()).toContain("Fake Src Node");

    const main = await download(`/download/source/fake-src/mihomo/${DOWNLOAD_TOKEN}`);
    expect(main.status).toBe(200);
    expect(await main.text()).toContain("Fake Src Node");
  });
});

async function createSource(id: string, name: string) {
  const response = await workerRequest(
    "/api/sources",
    jsonInit({
      id,
      name,
      type: "local",
      content: `trojan://password@example.com:443#${encodeURIComponent(`${name} Node`)}`,
    }),
  );
  expect(response.status, `create source ${id}`).toBe(200);
}

async function createShare(input: { resourceType: string; resourceId: string; target?: string }) {
  return (await createShareWithId(input)).token;
}

async function createShareWithId(input: {
  resourceType: string;
  resourceId: string;
  target?: string;
}) {
  const response = await workerRequest("/api/shares", jsonInit(input));
  expect(response.status, "create share").toBe(200);
  const body = await jsonObject(response);
  return {
    id: String(getPath(body, "data", "id")),
    token: String(getPath(body, "data", "token")),
  };
}

async function expireShare(token: string) {
  // Backdate the grant directly; the API only accepts future expiries.
  const { env } = await import("cloudflare:workers");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  await env.DB.prepare("UPDATE download_grants SET expires_at = ? WHERE token_hash = ?")
    .bind(Date.now() - 1000, hash)
    .run();
}

async function setFakeNode(enabled: boolean) {
  const response = await workerRequest("/api/settings", {
    ...jsonInit({ appearanceSetting: { invalidShareFakeNode: enabled } }),
    method: "PATCH",
  });
  expect(response.status, "patch settings").toBe(200);
  const body = await jsonObject(response);
  expect(getPath(body, "data", "appearanceSetting", "invalidShareFakeNode")).toBe(enabled);
}

function jsonInit(body: Record<string, unknown>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function download(path: string) {
  return workerExports.default.fetch(new Request(`https://example.com${path}`));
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
