import { getLocaleConfig } from "@/locales/languages";

// Display timestamps follow the UI locale (field order/separators via
// Intl) instead of a fixed YYYY-MM-DD pattern. Callers pass the reactive
// i18n locale so switching language re-renders; without one, the stored
// locale is used.
export const formatDisplayDateTime = (
  timestamp: number,
  locale?: string | null,
): string => {
  const storedLocale =
    locale ??
    (typeof localStorage !== "undefined"
      ? localStorage.getItem("locale")
      : null);
  return new Intl.DateTimeFormat(getLocaleConfig(storedLocale).htmlLang, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(timestamp);
};
