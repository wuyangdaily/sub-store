import { watch } from "vue";
import { createI18n } from "vue-i18n";

import {
  getInitialLocale,
  normalizeLocale,
  syncDocumentLang,
  type SupportedLocale,
} from "./languages";

// Only the active locale is downloaded: each message bundle is a dynamic
// import, loaded before first mount (initial locale) or on language switch.
const localeLoaders: Record<SupportedLocale, () => Promise<{ default: any }>> = {
  zh: () => import("./zh"),
  en: () => import("./en"),
  ru: () => import("./ru"),
};

const i18n = createI18n({
  // Composition API mode (vue-i18n v11; legacy mode is deprecated) with
  // $t injected into templates.
  legacy: false,
  globalInjection: true,
  locale: getInitialLocale(), // 初始化配置语言
  messages: {},
  pluralRules: {
    // vue-i18n's default rule is English-shaped; Russian needs
    // one/few/many forms (message order: one | few | many).
    ru: (choice: number, choicesLength: number) => {
      const category = new Intl.PluralRules("ru").select(choice);
      const index = category === "one" ? 0 : category === "few" ? 1 : 2;
      return Math.min(index, choicesLength - 1);
    },
  },
});

syncDocumentLang(getInitialLocale());
watch(
  () => i18n.global.locale.value,
  (locale) => syncDocumentLang(locale),
);

const loadedLocales = new Set<SupportedLocale>();
const pendingLocales = new Map<SupportedLocale, Promise<void>>();

export const loadLocaleMessages = (locale: string): Promise<void> => {
  const normalized = normalizeLocale(locale);
  if (loadedLocales.has(normalized)) return Promise.resolve();
  const pending = pendingLocales.get(normalized);
  if (pending) return pending;

  const promise = localeLoaders[normalized]()
    .then((module) => {
      i18n.global.setLocaleMessage(normalized, module.default);
      loadedLocales.add(normalized);
    })
    .finally(() => {
      pendingLocales.delete(normalized);
    });
  pendingLocales.set(normalized, promise);
  return promise;
};

// Start fetching the initial locale as soon as this module evaluates so it
// downloads in parallel with the rest of main; initializeApp awaits the
// same pending promise before mounting.
void loadLocaleMessages(getInitialLocale()).catch(() => undefined);

export default i18n;
