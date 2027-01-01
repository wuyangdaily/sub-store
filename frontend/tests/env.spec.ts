import { beforeEach, describe, expect, it, vi } from "vitest";

// Regression: getEnv used to await the GitHub latest-release check
// (5s timeout) before resolving, while initStores races the env load
// against a 3s backend timeout. Slow api.github.com therefore made
// the first load show 数据加载失败; a refresh worked once warm.

vi.mock("@/api", () => {
  const request = vi.fn();
  return { default: request, __request: request };
});

// @ts-expect-error test-only export from the mock above
import { __request } from "@/api";
import { checkFrontendUpdate, useEnvApi } from "@/api/env";

const envResponse = {
  data: { status: "success", data: { backend: "cloudflare", version: "2.35.0" } },
};

describe("getEnv", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    __request.mockReset();
  });

  it("resolves from the backend without waiting on GitHub", async () => {
    __request.mockResolvedValue(envResponse);
    // GitHub never answers within the test.
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() => new Promise(() => {}));

    const res = await useEnvApi().getEnv();

    expect((res as any).data.data.backend).toBe("cloudflare");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("checkFrontendUpdate reports a newer release", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ tag_name: "v2.36.0" }),
    } as Response);

    const patch = await checkFrontendUpdate("2.35.0");

    expect(patch?.hasNewVersion).toBe(true);
    expect(patch?.latestVersion).toBe("v2.36.0");
  });

  it("checkFrontendUpdate is silent on failure", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    await expect(checkFrontendUpdate("2.35.0")).resolves.toBeNull();
  });
});
