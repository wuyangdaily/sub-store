import { describe, expect, it, vi } from "vitest";

// scheduleEditorPrefetch has module-level once-only state, so each
// test imports a fresh copy.
const freshModule = async () => {
  vi.resetModules();
  return import("@/utils/editorPrefetch");
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("scheduleEditorPrefetch", () => {
  it("loads editor chunks sequentially once idle fires", async () => {
    const { scheduleEditorPrefetch } = await freshModule();
    const order: string[] = [];
    const loaders = ["sub", "file", "share"].map((name) => async () => {
      order.push(name);
    });
    let idleCallback: (() => void) | undefined;
    const scheduled = scheduleEditorPrefetch({
      loaders,
      connection: { effectiveType: "4g" },
      scheduleIdle: (cb) => {
        idleCallback = cb;
      },
    });
    expect(scheduled).toBe(true);
    expect(order).toEqual([]);
    idleCallback?.();
    await flush();
    expect(order).toEqual(["sub", "file", "share"]);

    // Once only: a second call schedules nothing.
    expect(
      scheduleEditorPrefetch({ loaders, scheduleIdle: (cb) => cb() }),
    ).toBe(false);
    await flush();
    expect(order).toEqual(["sub", "file", "share"]);
  });

  it("skips Save-Data and 2g-class connections", async () => {
    for (const connection of [
      { saveData: true },
      { effectiveType: "2g" },
      { effectiveType: "slow-2g" },
    ]) {
      const { scheduleEditorPrefetch } = await freshModule();
      const load = vi.fn(async () => {});
      const scheduled = scheduleEditorPrefetch({
        loaders: [load],
        connection,
        scheduleIdle: (cb) => cb(),
      });
      expect(scheduled).toBe(false);
      await flush();
      expect(load).not.toHaveBeenCalled();
    }
  });

  it("ignores loader failures and continues with the rest", async () => {
    const { scheduleEditorPrefetch } = await freshModule();
    const second = vi.fn(async () => {});
    scheduleEditorPrefetch({
      loaders: [
        async () => {
          throw new Error("offline");
        },
        second,
      ],
      connection: null,
      scheduleIdle: (cb) => cb(),
    });
    await flush();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
