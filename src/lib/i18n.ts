import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  intlLocale,
  matchLocale,
  resolveLocale,
} from "../../electron/lib/locale.mjs";
import { zhCN } from "./i18n/zh-CN/index.ts";

export type Locale = "en" | "zh-CN";
export { DEFAULT_LOCALE, SUPPORTED_LOCALES, matchLocale, resolveLocale };

/**
 * System language preferences exposed by the preload bridge. A plain browser
 * preview (and the Node tests importing renderer helpers) falls back to
 * `navigator.languages` / `Intl`.
 */
function detectSystemLanguages(): string[] {
  if (typeof window !== "undefined") {
    const bridge = window.acpRemote;
    if (Array.isArray(bridge?.systemLanguages) && bridge.systemLanguages.length > 0) {
      return [...bridge.systemLanguages];
    }
    const languages = window.navigator?.languages;
    if (Array.isArray(languages) && languages.length > 0) return [...languages];
    if (window.navigator?.language) return [window.navigator.language];
  }
  if (typeof Intl !== "undefined") {
    try {
      const locale = Intl.DateTimeFormat().resolvedOptions().locale;
      if (locale) return [locale];
    } catch {
      /* fall through to the default locale */
    }
  }
  return [];
}

let currentLocale: Locale = resolveLocale(detectSystemLanguages());

/** The active interface locale (system language, resolved once at startup). */
export function getLocale(): Locale {
  return currentLocale;
}

/**
 * Resolve and install an explicit locale. Kept for tests and for future
 * language-switching UI; the shipping app follows the system language.
 */
export function setLocale(next: string | null | undefined): Locale {
  currentLocale = matchLocale(next) || DEFAULT_LOCALE;
  if (typeof document !== "undefined") document.documentElement.lang = currentLocale;
  return currentLocale;
}

export function intlLocaleFor(locale: Locale = currentLocale): string {
  return intlLocale(locale);
}

export type TranslationVars = Record<string, string | number | null | undefined>;

/**
 * Translate an English message key. English is the canonical catalogue, so an
 * unknown key is rendered as-is (the English source text), matching the
 * required English fallback for missing translations.
 */
export function translate(
  locale: Locale,
  key: string,
  vars?: TranslationVars,
): string {
  const template = locale === "zh-CN" ? zhCN[key] ?? key : key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = vars[name];
    return value === undefined || value === null ? whole : String(value);
  });
}

/** Translate using the active interface locale. */
export function t(key: string, vars?: TranslationVars): string {
  return translate(currentLocale, key, vars);
}

export function localeTag(locale: Locale = currentLocale): string {
  return locale;
}
