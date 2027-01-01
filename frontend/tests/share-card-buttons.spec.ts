import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("share card buttons", () => {
  it("orders eye toggle, copy, pen, trash with no link button", () => {
    const src = read("../src/components/ShareListItem.vue");
    const actions = src.slice(
      src.indexOf('class="link-item-actions"'),
      src.indexOf("</div>", src.indexOf('data-testid="link-delete-button"')),
    );
    const order = [
      "share-enabled-toggle",
      "fa-clone",
      "fa-pen-nib",
      "fa-trash-can",
    ].map((marker) => actions.indexOf(marker));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(actions).not.toContain("fa-link");
    expect(src).not.toContain("onClickShareLink");
  });

  it("shows created, expire and remaining on one line without a label", () => {
    const src = read("../src/components/ShareListItem.vue");
    expect(src).not.toContain("createTimeLabel");
    expect(src).toContain(
      "[createTime.value, expiresTime.value, leftTime.value]",
    );
    expect(src).toContain('class="sub-item-remark share-time-line"');
    expect(src).toMatch(/\.share-time-line \{[^}]*-webkit-line-clamp: 1;/);
    expect(src).toMatch(/\.share-time-line \{[\s\S]*?text-overflow: ellipsis;/);
  });

  it("teleported share/archive toolbars only render on their own tab", () => {
    // KeepAlive + Teleport to body: ungated, the share selection/create
    // buttons linger on the subs/files tabs overlapping search and
    // duplicating the add button.
    const share = read("../src/views/share/Share.vue");
    expect(share).toContain(
      `v-if="hasShares && route.path === '/shares'" class="link-nav-action-layer"`,
    );
    const archive = read("../src/views/archive/Archive.vue");
    expect(archive).toContain(
      `v-if="hasEntries && route.path === '/archives'" class="archive-nav-action-layer"`,
    );
  });

  it("archive selection toggle sits in the third toolbar slot", () => {
    // NavBar left buttons step 7px + index * 30px (refresh, search),
    // so the teleported selection toggle belongs at 67px on the
    // archive tab; 46px overlapped the search icon.
    const archive = read("../src/views/archive/Archive.vue");
    expect(archive).toMatch(/\.archive-top-selection-toggle \{[\s\S]*?left: 67px;/);
  });

  it("share toolbar orders refresh, add, search, multi-select", () => {
    // Slots step 7px + index * 30px: refresh (NavBar), add (teleport,
    // right after refresh), search (NavBar, add slot reserved),
    // multi-select (teleport, after refresh + add + search).
    const share = read("../src/views/share/Share.vue");
    expect(share).toContain("Share toolbar order: refresh, add, search, multi-select");
    expect(share).toContain(
      "const refreshSlot = appearanceSetting.value.showFloatingRefreshButton ? 0 : 1;",
    );
    expect(share).toContain("1; // search");
    const navBar = read("../src/components/NavBar.vue");
    expect(navBar).toContain('buttons.push("share-add");');
    expect(navBar).toContain(
      'search: appearanceSetting.value.showFloatingAddButton ? "46px" : "80px",',
    );
  });

  it("logo click opens node preview, pen remains share edit", () => {
    const src = read("../src/components/ShareListItem.vue");
    const logo = src.slice(
      src.indexOf('class="sub-img-wrappers"'),
      src.indexOf('class="sub-item-content"'),
    );
    expect(logo).toContain('@click.stop="onClickLogoPreview"');
    expect(logo).not.toContain("onClickEdit");
    // sub/collection shares reuse CompareTable, file shares FilePreview
    expect(src).toContain("<CompareTable");
    expect(src).toContain("<FilePreview");
    expect(src).toContain('type.value === "col" ? "collection" : "sub"');
    expect(src).toContain('subsApi.compareSub("file", fileData)');
    // pen button still edits the share
    expect(src).toMatch(/fa-pen-nib[\s\S]*?onClickEdit|onClickEdit[\s\S]*?fa-pen-nib/);
  });

  it("eye toggles share enabled state and greys disabled cards", () => {
    const src = read("../src/components/ShareListItem.vue");
    expect(src).toContain("setShareEnabled");
    expect(src).toContain("fa-eye-slash");
    expect(src).toContain("'is-disabled-share': props.data?.enabled === false");
    expect(src).toMatch(/\.is-disabled-share \{\s*opacity: 0\.55;/);
  });
});
