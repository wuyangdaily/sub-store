import { nextTick } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Multi-backend management: probing distinguishes ok / needs-token /
// unreachable, duplicate names are refused, deleting a backend drops its
// stored admin token, and switching persists the choice. Module state is
// shared across callers by design, so these tests run in order and clean
// up after themselves.

vi.mock("axios", () => {
  const get = vi.fn();
  return { default: { get }, __get: get };
});

vi.mock("@/store/appNotify", () => {
  const showNotify = vi.fn();
  return { useAppNotifyStore: () => ({ showNotify }), __showNotify: showNotify };
});

vi.mock("@/store/global", () => {
  const store = {
    env: {},
    setFetchResult: vi.fn(),
    setHostAPI: vi.fn().mockResolvedValue(undefined),
  };
  return { useGlobalStore: () => store, __store: store };
});

// @ts-expect-error test-only export from the mock above
import { __get as axiosGet } from "axios";
import { probeBackend, useHostAPI } from "@/hooks/useHostAPI";
import { adminTokenStorageKeyForUrl } from "@/utils/adminToken";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("probeBackend", () => {
  it("ok when env answers success, sending the stored token for that backend", async () => {
    localStorage.setItem(adminTokenStorageKeyForUrl("https://a.example.com"), "tok-a");
    axiosGet.mockResolvedValue({ data: { status: "success" } });
    await expect(probeBackend("https://a.example.com")).resolves.toBe("ok");
    expect(axiosGet).toHaveBeenCalledWith(
      "https://a.example.com/api/utils/env",
      expect.objectContaining({ headers: { Authorization: "Bearer tok-a" } }),
    );
    localStorage.removeItem(adminTokenStorageKeyForUrl("https://a.example.com"));
  });

  it("401 means reachable but needs a token; anything else is unreachable", async () => {
    axiosGet.mockRejectedValueOnce({ response: { status: 401 } });
    await expect(probeBackend("https://b.example.com")).resolves.toBe("unauthorized");
    axiosGet.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    await expect(probeBackend("https://b.example.com")).resolves.toBe("unreachable");
    axiosGet.mockResolvedValueOnce({ data: { status: "failed" } });
    await expect(probeBackend("https://b.example.com")).resolves.toBe("unreachable");
  });
});

describe("useHostAPI backend list", () => {
  it("adds (with probe), refuses duplicates and unreachable backends", async () => {
    const host = useHostAPI();
    axiosGet.mockResolvedValue({ data: { status: "success" } });
    await expect(host.addApi({ name: "alpha", url: "https://alpha.example.com/" }))
      .resolves.toBe(true);
    // Trailing slash is normalized away in storage.
    expect(host.apis.value.find((api) => api.name === "alpha")?.url)
      .toBe("https://alpha.example.com");

    await expect(host.addApi({ name: "alpha", url: "https://other.example.com" }))
      .resolves.toBe(false);

    axiosGet.mockRejectedValue(new Error("down"));
    await expect(host.addApi({ name: "beta", url: "https://beta.example.com" }))
      .resolves.toBe(false);
    expect(host.apis.value.some((api) => api.name === "beta")).toBe(false);

    // skipConnectionCheck adds without probing (URL-parameter flow).
    await expect(host.addApi({ name: "beta", url: "https://beta.example.com" }, true))
      .resolves.toBe(true);
  });

  it("switching persists current; unknown names are ignored", async () => {
    const host = useHostAPI();
    host.setCurrent("does-not-exist");
    expect(host.currentName.value).not.toBe("does-not-exist");
    host.setCurrent("alpha");
    await nextTick();
    expect(host.currentName.value).toBe("alpha");
    expect(host.currentUrl.value).toBe("https://alpha.example.com");
    expect(JSON.parse(localStorage.getItem("hostAPI") || "{}").current).toBe("alpha");
  });

  it("editApiName refuses a name another backend already uses", async () => {
    const host = useHostAPI();
    await expect(host.editApiName({ name: "alpha", url: "https://beta.example.com" }))
      .resolves.toBe(false);
    await expect(host.editApiName({ name: "beta2", url: "https://beta.example.com" }))
      .resolves.toBe(true);
    expect(host.apis.value.some((api) => api.name === "beta2")).toBe(true);
  });

  it("deleting the current backend drops its token and falls back", async () => {
    const host = useHostAPI();
    const key = adminTokenStorageKeyForUrl("https://alpha.example.com");
    localStorage.setItem(key, "tok-alpha");
    host.deleteApi("alpha");
    expect(localStorage.getItem(key)).toBeNull();
    expect(host.apis.value.some((api) => api.name === "alpha")).toBe(false);
    await nextTick();
    expect(host.currentName.value).toBe("beta2");
    host.deleteApi("beta2");
    await nextTick();
    expect(host.currentName.value).toBe("");
    expect(host.currentUrl.value).toBe(window.location.origin);
  });
});
