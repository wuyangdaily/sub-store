import { beforeEach, describe, expect, it } from "vitest";

import {
  getShareCreatePath,
  getShareEditPath,
  parseShareEditorRouteIdentity,
  readStashedShareEditorToken,
  stashShareEditorToken,
  stripTokenFromShareEditorUrl,
} from "@/utils/share";

describe("share editor token stripping", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it("removes only the token parameter, keeping type and hash", () => {
    expect(
      stripTokenFromShareEditorUrl("/edit/shares/My%20Sub?type=sub&token=secret"),
    ).toBe("/edit/shares/My%20Sub?type=sub");
    expect(
      stripTokenFromShareEditorUrl("/edit/shares/a?token=secret&type=col#frag"),
    ).toBe("/edit/shares/a?type=col#frag");
    expect(stripTokenFromShareEditorUrl("/edit/shares/a?token=secret")).toBe(
      "/edit/shares/a",
    );
  });

  it("leaves token-free URLs untouched", () => {
    const url = "/edit/shares/a?type=sub&mode=create";
    expect(stripTokenFromShareEditorUrl(url)).toBe(url);
  });

  it("round-trips the edit identity through the session stash", () => {
    const identity = parseShareEditorRouteIdentity({
      name: "My Sub",
      queryType: "sub",
      queryToken: "secret",
    });
    expect(identity.mode).toBe("edit");
    stashShareEditorToken(identity);

    expect(readStashedShareEditorToken("sub", "My Sub")).toBe("secret");
    // A different source must not inherit the stashed token.
    expect(readStashedShareEditorToken("col", "My Sub")).toBe("");
    expect(readStashedShareEditorToken("sub", "Other")).toBe("");
    expect(readStashedShareEditorToken(null, "My Sub")).toBe("");
  });

  it("does not stash create identities", () => {
    stashShareEditorToken(
      parseShareEditorRouteIdentity({ name: "a", queryType: "sub" }),
    );
    expect(readStashedShareEditorToken("sub", "a")).toBe("");
  });

  it("marks create paths so they are not mistaken for stripped edit URLs", () => {
    expect(getShareCreatePath("sub", "a")).toBe(
      "/edit/shares/a?type=sub&mode=create",
    );
    expect(getShareCreatePath()).toContain("mode=create");
    expect(getShareEditPath("sub", "a", "secret")).toBe(
      "/edit/shares/a?type=sub&token=secret",
    );
  });
});
