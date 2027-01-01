import { exports as workerExports, env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { decryptAge, generateAgeKeyPair } from "../src/lib/age";

const ADMIN_TOKEN = "test-admin-token";
const DOWNLOAD_TOKEN = "test-download-token";

describe("official share management", () => {
  it("exposes feature.share and serves sub/collection shares via /share", async () => {
    const envBody = await jsonObject(await workerRequest("/api/env"));
    expect(getPath(envBody, "data", "feature", "share")).toBe(true);

    await createSource("b7-src", "B7 Src");
    const created = await createOfficialShare({
      payload: {
        type: "sub",
        name: "b7-src",
        displayName: "B7 Share",
        remark: "note",
        tag: ["b7"],
      },
      options: { expiresIn: "30d", expiresValue: "30", expiresUnit: "day" },
    });
    expect(created.type).toBe("sub");
    expect(created.displayName).toBe("B7 Share");
    expect(created.mode).toBe("duration");
    expect(Number(created.expiresAt)).toBeGreaterThan(Date.now());
    const token = String(created.token);
    expect(token.length).toBeGreaterThan(10);

    const listed = await listOfficialShares();
    const found = listed.find((share) => share.token === token);
    expect(found?.tag).toEqual(["b7"]);
    expect(found?.enabled).toBe(true);

    const viaShare = await download(`/share/sub/b7-src?token=${token}&target=mihomo`);
    expect(viaShare.status).toBe(200);
    expect(await viaShare.text()).toContain("B7 Src Node");

    const viaDownload = await download(`/download/source/b7-src/mihomo/${token}`);
    expect(viaDownload.status).toBe(200);
    expect(await viaDownload.text()).toContain("B7 Src Node");

    const wrong = await download(`/share/sub/b7-src?token=not-a-share&target=mihomo`);
    expect(wrong.status).toBe(403);

    // Collection share with a custom token.
    const collection = await workerRequest(
      "/api/collections",
      jsonInit({
        id: "b7-col",
        name: "B7 Col",
        sourceIds: ["b7-src"],
      }),
    );
    expect(collection.status).toBe(200);
    await createOfficialShare({
      payload: { type: "col", name: "b7-col", token: "b7-custom-token" },
      options: { mode: "duration", expiresUnit: "lifetime" },
    });
    const colDownload = await download("/share/col/b7-col?token=b7-custom-token&target=mihomo");
    expect(colDownload.status).toBe(200);
    expect(await colDownload.text()).toContain("B7 Src Node");

    // Duplicate identity is refused; the same token on another
    // resource is a different share; main tokens cannot be reused.
    const duplicate = await workerRequest(
      "/api/token",
      jsonInit({
        payload: { type: "col", name: "b7-col", token: "b7-custom-token" },
        options: { mode: "duration", expiresUnit: "lifetime" },
      }),
    );
    expect(duplicate.status).toBe(409);
    await createOfficialShare({
      payload: { type: "sub", name: "b7-src", token: "b7-custom-token" },
      options: { mode: "duration", expiresUnit: "lifetime" },
    });
    const mainTokenReuse = await workerRequest(
      "/api/token",
      jsonInit({
        payload: { type: "sub", name: "b7-src", token: DOWNLOAD_TOKEN },
        options: {},
      }),
    );
    expect(mainTokenReuse.status).toBe(400);
    const missing = await workerRequest(
      "/api/token",
      jsonInit({
        payload: { type: "sub", name: "b7-missing" },
        options: {},
      }),
    );
    expect(missing.status).toBe(404);
  });

  it("spends count-limited shares atomically and then treats them as invalid", async () => {
    await createSource("b7-count-src", "B7 Count");
    const created = await createOfficialShare({
      payload: { type: "sub", name: "b7-count-src", token: "b7-count-token" },
      options: { mode: "count", count: 2, usedCount: 0 },
    });
    expect(created.count).toBe(2);
    expect(created.usedCount).toBe(0);
    expect(created.expiresAt).toBeNull();

    for (let i = 0; i < 2; i += 1) {
      const ok = await download("/share/sub/b7-count-src?token=b7-count-token&target=mihomo");
      expect(ok.status).toBe(200);
      expect(await ok.text()).toContain("B7 Count Node");
    }
    const exhausted = await download("/share/sub/b7-count-src?token=b7-count-token&target=mihomo");
    expect(exhausted.status).toBe(403);

    const listed = await listOfficialShares();
    expect(listed.find((share) => share.token === "b7-count-token")?.usedCount).toBe(2);

    // With the B6 fake node on, exhaustion returns the fake node.
    await setFakeNode(true);
    try {
      const fake = await download("/share/sub/b7-count-src?token=b7-count-token&target=mihomo");
      expect(fake.status).toBe(200);
      expect(fake.headers.get("x-sub-store-fake-node")).toBe("invalid-share");
      expect(await fake.text()).toContain("分享已失效");
    } finally {
      await setFakeNode(false);
    }

    // Parallel downloads cannot exceed the limit.
    await createOfficialShare({
      payload: { type: "sub", name: "b7-count-src", token: "b7-race-token" },
      options: { mode: "count", count: 1, usedCount: 0 },
    });
    const results = await Promise.all([
      download("/share/sub/b7-count-src?token=b7-race-token&target=mihomo"),
      download("/share/sub/b7-count-src?token=b7-race-token&target=mihomo"),
    ]);
    expect(results.map((r) => r.status).toSorted()).toEqual([200, 403]);

    const badCount = await workerRequest(
      "/api/token",
      jsonInit({
        payload: { type: "sub", name: "b7-count-src" },
        options: { mode: "count", count: 0 },
      }),
    );
    expect(badCount.status).toBe(400);
  });

  it("encrypts age shares to the share's public key and rejects bad keys", async () => {
    await createSource("b7-age-src", "B7 Age");
    const pair = generateAgeKeyPair();
    await createOfficialShare({
      payload: {
        type: "sub",
        name: "b7-age-src",
        token: "b7-age-token",
        "age-public-key": pair["age-public-key"],
      },
      options: { mode: "duration", expiresUnit: "lifetime" },
    });
    const response = await download("/share/sub/b7-age-src?token=b7-age-token&target=mihomo");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body.startsWith("-----BEGIN AGE ENCRYPTED FILE-----")).toBe(true);
    expect(body).not.toContain("B7 Age Node");
    const plain = new TextDecoder().decode(await decryptAge(body, pair["age-secret-key"]));
    expect(plain).toContain("B7 Age Node");

    const bad = await workerRequest(
      "/api/token",
      jsonInit({
        payload: { type: "sub", name: "b7-age-src", "age-public-key": "age1invalid" },
        options: {},
      }),
    );
    expect(bad.status).toBe(400);
  });

  it("shares files with count and age, outside the toolbox list", async () => {
    const file = await workerRequest(
      "/api/files",
      jsonInit({
        name: "b7-file",
        displayName: "B7 File",
        type: "file",
        source: "local",
        content: "b7 file content\n",
      }),
    );
    expect(file.status).toBe(200);

    await createOfficialShare({
      payload: { type: "file", name: "b7-file", token: "b7-file-token" },
      options: { mode: "count", count: 2, usedCount: 0 },
    });
    const viaShare = await download("/share/file/b7-file?token=b7-file-token");
    expect(viaShare.status).toBe(200);
    expect(await viaShare.text()).toBe("b7 file content\n");

    const viaApiFile = await download("/api/file/b7-file?token=b7-file-token");
    expect(viaApiFile.status).toBe(200);
    expect(await viaApiFile.text()).toBe("b7 file content\n");

    const exhausted = await download("/share/file/b7-file?token=b7-file-token");
    expect(exhausted.status).toBe(403);

    const toolbox = getPath(await jsonObject(await workerRequest("/api/shares")), "data") as Record<
      string,
      unknown
    >[];
    expect(toolbox.some((grant) => grant.resourceType === "file")).toBe(false);
    const official = await listOfficialShares();
    expect(official.some((share) => share.type === "file" && share.name === "b7-file")).toBe(true);

    // Age-encrypted file share.
    const pair = generateAgeKeyPair();
    await createOfficialShare({
      payload: {
        type: "file",
        name: "b7-file",
        token: "b7-file-age-token",
        "age-public-key": pair["age-public-key"],
      },
      options: { mode: "duration", expiresUnit: "lifetime" },
    });
    const encrypted = await download("/share/file/b7-file?token=b7-file-age-token");
    expect(encrypted.status).toBe(200);
    const plain = new TextDecoder().decode(
      await decryptAge(await encrypted.text(), pair["age-secret-key"]),
    );
    expect(plain).toBe("b7 file content\n");
  });

  it("keeps toolbox grants visible, toggleable and editable in the official page", async () => {
    await createSource("b7-compat-src", "B7 Compat");
    const toolboxCreate = await workerRequest(
      "/api/shares",
      jsonInit({
        resourceType: "source",
        resourceId: "b7-compat-src",
        target: "mihomo",
      }),
    );
    expect(toolboxCreate.status).toBe(200);
    const grant = getPath(await jsonObject(toolboxCreate), "data") as Record<string, unknown>;
    const grantId = String(grant.id);
    const toolboxToken = String(grant.token);

    // Simulate a pre-B7 grant: only the hash was kept.
    await env.DB.prepare("UPDATE download_grants SET token = NULL WHERE id = ?")
      .bind(grantId)
      .run();

    const listed = await listOfficialShares();
    const legacy = listed.find((share) => share.id === grantId);
    expect(legacy?.type).toBe("sub");
    expect(legacy?.name).toBe("b7-compat-src");
    expect(legacy?.token).toBe(grantId);
    expect(legacy?.mode).toBe("duration");
    expect(legacy?.expiresUnit).toBe("lifetime");
    expect(legacy?.target).toBe("mihomo");

    // Both the original toolbox link and the official id-token work.
    const viaToolbox = await download(`/download/source/b7-compat-src/mihomo/${toolboxToken}`);
    expect(viaToolbox.status).toBe(200);
    const viaOfficial = await download(`/share/sub/b7-compat-src?token=${grantId}&target=mihomo`);
    expect(viaOfficial.status).toBe(200);
    const wrongTarget = await download(`/share/sub/b7-compat-src?token=${grantId}&target=surge`);
    expect(wrongTarget.status).toBe(403);

    // Disable from the official page; toolbox sees the same state.
    const patch = await workerRequest(`/api/token/${grantId}`, {
      ...jsonInit({ type: "sub", name: "b7-compat-src", enabled: false }),
      method: "PATCH",
    });
    expect(patch.status).toBe(200);
    const disabled = await download(`/share/sub/b7-compat-src?token=${grantId}&target=mihomo`);
    expect(disabled.status).toBe(403);
    const toolbox = getPath(await jsonObject(await workerRequest("/api/shares")), "data") as Record<
      string,
      unknown
    >[];
    expect(toolbox.find((item) => item.id === grantId)?.enabled).toBe(false);

    // Editor edit flow: delete without mode (no archive) + recreate
    // with the same token, carrying enabled/target over.
    const recycleBefore = await recycleCount();
    const del = await workerRequest(`/api/token/${grantId}?type=sub&name=b7-compat-src`, {
      method: "DELETE",
    });
    expect(del.status).toBe(200);
    expect(await recycleCount()).toBe(recycleBefore);
    const recreated = await createOfficialShare({
      payload: {
        type: "sub",
        name: "b7-compat-src",
        token: grantId,
        enabled: false,
        target: "mihomo",
        displayName: "Edited",
      },
      options: { mode: "duration", expiresUnit: "lifetime" },
    });
    expect(recreated.enabled).toBe(false);
    expect(recreated.target).toBe("mihomo");
    const stillDisabled = await download(`/share/sub/b7-compat-src?token=${grantId}&target=mihomo`);
    expect(stillDisabled.status).toBe(403);
  });

  it("honours datetime expiry, delete modes, restore and sort", async () => {
    await createSource("b7-misc-src", "B7 Misc");
    await createOfficialShare({
      payload: { type: "sub", name: "b7-misc-src", token: "b7-expired-token" },
      options: { mode: "datetime", exp: Date.now() - 1000 },
    });
    const expired = await download("/share/sub/b7-misc-src?token=b7-expired-token&target=mihomo");
    expect(expired.status).toBe(403);

    await createOfficialShare({
      payload: { type: "sub", name: "b7-misc-src", token: "b7-archive-token" },
      options: { mode: "duration", expiresUnit: "lifetime" },
    });
    const archive = await workerRequest(
      "/api/token/b7-archive-token?type=sub&name=b7-misc-src&mode=archive",
      { method: "DELETE" },
    );
    expect(archive.status).toBe(200);
    const gone = await download("/share/sub/b7-misc-src?token=b7-archive-token&target=mihomo");
    expect(gone.status).toBe(403);

    const recycle = getPath(
      await jsonObject(await workerRequest("/api/recycle-bin")),
      "data",
    ) as Record<string, unknown>[];
    const entry = recycle.find(
      (item) =>
        item.resourceType === "share" &&
        (item.snapshot as Record<string, unknown>)?.resourceId === "b7-misc-src",
    );
    expect(entry).toBeTruthy();
    const restore = await workerRequest(
      `/api/recycle-bin/${String(entry!.id)}/restore`,
      jsonInit({}),
    );
    expect(restore.status).toBe(200);
    const back = await download("/share/sub/b7-misc-src?token=b7-archive-token&target=mihomo");
    expect(back.status).toBe(200);

    const recycleBefore = await recycleCount();
    const permanent = await workerRequest(
      "/api/token/b7-archive-token?type=sub&name=b7-misc-src&mode=permanent",
      { method: "DELETE" },
    );
    expect(permanent.status).toBe(200);
    expect(await recycleCount()).toBe(recycleBefore);

    const badMode = await workerRequest(
      "/api/token/b7-expired-token?type=sub&name=b7-misc-src&mode=shred",
      { method: "DELETE" },
    );
    expect(badMode.status).toBe(400);

    // Sort keys are type-name-token as the Share page sends them.
    await createOfficialShare({
      payload: { type: "sub", name: "b7-misc-src", token: "b7-sort-a" },
      options: {},
    });
    await createOfficialShare({
      payload: { type: "sub", name: "b7-misc-src", token: "b7-sort-b" },
      options: {},
    });
    const sort = await workerRequest("/api/sort/tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(["sub-b7-misc-src-b7-sort-b", "sub-b7-misc-src-b7-sort-a"]),
    });
    expect(sort.status).toBe(200);
    const listed = await listOfficialShares();
    const aIndex = listed.findIndex((share) => share.token === "b7-sort-a");
    const bIndex = listed.findIndex((share) => share.token === "b7-sort-b");
    expect(bIndex).toBeLessThan(aIndex);
  });
  it("does not spend a counted share when its resource is missing or disabled", async () => {
    // Disabled source: 404, count untouched, then re-enable and spend it.
    await createSource("b8-src", "B8 Src");
    await createOfficialShare({
      payload: { type: "sub", name: "b8-src", token: "b8-count-token" },
      options: { mode: "count", count: 1, usedCount: 0 },
    });
    const disable = await workerRequest("/api/sources/b8-src", {
      ...jsonInit({ enabled: false }),
      method: "PATCH",
    });
    expect(disable.status).toBe(200);
    const disabled = await download("/share/sub/b8-src?token=b8-count-token&target=mihomo");
    expect(disabled.status).toBe(404);
    const viaDownload = await download("/download/source/b8-src/mihomo/b8-count-token");
    expect(viaDownload.status).toBe(404);
    let listed = await listOfficialShares();
    expect(listed.find((share) => share.token === "b8-count-token")?.usedCount).toBe(0);

    const enable = await workerRequest("/api/sources/b8-src", {
      ...jsonInit({ enabled: true }),
      method: "PATCH",
    });
    expect(enable.status).toBe(200);
    const ok = await download("/share/sub/b8-src?token=b8-count-token&target=mihomo");
    expect(ok.status).toBe(200);
    listed = await listOfficialShares();
    expect(listed.find((share) => share.token === "b8-count-token")?.usedCount).toBe(1);

    // Deleted file row (grant left behind): both file paths 404 without
    // spending, and recreating the file revives the same counted share.
    const file = await workerRequest(
      "/api/files",
      jsonInit({
        name: "b8-file",
        displayName: "B8 File",
        type: "file",
        source: "local",
        content: "b8 file content\n",
      }),
    );
    expect(file.status).toBe(200);
    await createOfficialShare({
      payload: { type: "file", name: "b8-file", token: "b8-file-token" },
      options: { mode: "count", count: 1, usedCount: 0 },
    });
    await env.DB.prepare("DELETE FROM files WHERE id = ?").bind("b8-file").run();
    expect((await download("/share/file/b8-file?token=b8-file-token")).status).toBe(404);
    expect((await download("/api/file/b8-file?token=b8-file-token")).status).toBe(404);
    listed = await listOfficialShares();
    expect(listed.find((share) => share.token === "b8-file-token")?.usedCount).toBe(0);

    const recreated = await workerRequest(
      "/api/files",
      jsonInit({
        name: "b8-file",
        displayName: "B8 File",
        type: "file",
        source: "local",
        content: "b8 file content\n",
      }),
    );
    expect(recreated.status).toBe(200);
    const fileOk = await download("/share/file/b8-file?token=b8-file-token");
    expect(fileOk.status).toBe(200);
    expect(await fileOk.text()).toBe("b8 file content\n");
  });

  it("judges auth before resource existence and validates options before spending", async () => {
    // Parallel auth/resource loads must not leak existence to bad tokens.
    expect((await download("/download/collection/b18-missing/mihomo/wrong-token")).status).toBe(
      403,
    );
    expect(
      (await download(`/download/collection/b18-missing/mihomo/${DOWNLOAD_TOKEN}`)).status,
    ).toBe(404);
    expect((await download("/share/col/b18-missing?token=wrong-token&target=mihomo")).status).toBe(
      403,
    );

    await createSource("b18-src", "B18 Src");
    await createOfficialShare({
      payload: { type: "sub", name: "b18-src", token: "b18-count-token" },
      options: { mode: "count", count: 1, usedCount: 0 },
    });
    const invalid = await download(
      "/share/sub/b18-src?token=b18-count-token&target=mihomo&prettyYaml=maybe",
    );
    expect(invalid.status).toBe(400);
    const listed = await listOfficialShares();
    expect(listed.find((share) => share.token === "b18-count-token")?.usedCount).toBe(0);
    expect((await download("/share/sub/b18-src?token=b18-count-token&target=mihomo")).status).toBe(
      200,
    );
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

async function createOfficialShare(input: Record<string, unknown>) {
  const response = await workerRequest("/api/token", jsonInit(input));
  expect(response.status, "create official share").toBe(200);
  return getPath(await jsonObject(response), "data") as Record<string, unknown>;
}

async function listOfficialShares() {
  const response = await workerRequest("/api/tokens");
  expect(response.status).toBe(200);
  return getPath(await jsonObject(response), "data") as Record<string, unknown>[];
}

async function recycleCount() {
  const recycle = getPath(
    await jsonObject(await workerRequest("/api/recycle-bin")),
    "data",
  ) as unknown[];
  return recycle.length;
}

async function setFakeNode(enabled: boolean) {
  const response = await workerRequest("/api/settings", {
    ...jsonInit({ appearanceSetting: { invalidShareFakeNode: enabled } }),
    method: "PATCH",
  });
  expect(response.status, "patch settings").toBe(200);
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
