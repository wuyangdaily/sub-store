import { describe, expect, it } from "vitest";
import { createI18n } from "vue-i18n";

import en from "@/locales/en";
import ru from "@/locales/ru";
import zh from "@/locales/zh";
import { formatDisplayDateTime } from "@/utils/dateTime";

// Mirrors the pluralRules wiring in src/locales/index.ts (importing it
// would start locale loading); keep the two in sync.
const ruPluralRule = (choice: number, choicesLength: number) => {
  const category = new Intl.PluralRules("ru").select(choice);
  const index = category === "one" ? 0 : category === "few" ? 1 : 2;
  return Math.min(index, choicesLength - 1);
};

const makeI18n = (locale: string) =>
  createI18n({
    legacy: false,
    locale,
    messages: { zh, en, ru },
    pluralRules: { ru: ruPluralRule },
  });

describe("pluralization", () => {
  it("selects English one/other forms", () => {
    const { t } = makeI18n("en").global;
    expect(t("extra.copiedChars", { count: 1 }, 1)).toBe("Copied 1 character");
    expect(t("extra.copiedChars", { count: 2 }, 2)).toBe("Copied 2 characters");
    expect(t("sharePage.leftDays", { count: 1 }, 1)).toContain("1 day");
    expect(t("sharePage.leftDays", { count: 3 }, 3)).toContain("3 days");
  });

  it("selects Russian one/few/many forms", () => {
    const { t } = makeI18n("ru").global;
    expect(t("tagManage.itemCount", { count: 1 }, 1)).toBe("1 элемент");
    expect(t("tagManage.itemCount", { count: 3 }, 3)).toBe("3 элемента");
    expect(t("tagManage.itemCount", { count: 5 }, 5)).toBe("5 элементов");
    expect(t("tagManage.itemCount", { count: 21 }, 21)).toBe("21 элемент");
    expect(t("sharePage.leftDays", { count: 2 }, 2)).toContain("2 дня");
  });

  it("keeps the single Chinese form", () => {
    const { t } = makeI18n("zh").global;
    expect(t("tagManage.itemCount", { count: 1 }, 1)).toBe("1 项");
    expect(t("tagManage.itemCount", { count: 5 }, 5)).toBe("5 项");
  });
});

describe("date localization", () => {
  const timestamp = new Date(2026, 0, 2, 3, 4).getTime();

  it("orders fields per locale", () => {
    expect(formatDisplayDateTime(timestamp, "zh")).toContain("2026");
    expect(formatDisplayDateTime(timestamp, "zh")).toMatch(/^2026/);
    expect(formatDisplayDateTime(timestamp, "en")).toMatch(/^01\/02\/2026/);
    expect(formatDisplayDateTime(timestamp, "ru")).toMatch(/^02\.01\.2026/);
  });

  it("keeps 24-hour time", () => {
    const evening = new Date(2026, 0, 2, 23, 4).getTime();
    expect(formatDisplayDateTime(evening, "en")).toContain("23:04");
  });
});
