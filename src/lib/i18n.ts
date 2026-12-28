import { readPreference, savePreference } from "./preferences.ts";
import { useSyncExternalStore } from "react";
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  intlLocale,
  matchLocale,
  resolveLocale,
} from "../../electron/lib/locale.mjs";
import { zhCN } from "./i18n/zh-CN/index.ts";

export type Locale = "en" | "zh-CN";
export type LanguagePreference = Locale | "system";
export { DEFAULT_LOCALE, SUPPORTED_LOCALES, matchLocale, resolveLocale };
export const LANGUAGE_STORAGE_KEY = "acp-remote-language";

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

function readLanguagePreference(): LanguagePreference {
  if (typeof window !== "undefined") {
    try {
      return matchLocale(readPreference(LANGUAGE_STORAGE_KEY)) ?? "system";
    } catch {
      // Storage can be unavailable in browser previews.
    }
  }
  return "system";
}

let languagePreference = readLanguagePreference();
let currentLocale: Locale =
  languagePreference === "system" ? resolveLocale(detectSystemLanguages()) : languagePreference;
const listeners = new Set<() => void>();

/** The active interface locale. */
export function getLocale(): Locale {
  return currentLocale;
}

/** Apply a language without writing the user's saved preference. */
export function setLocale(next: string | null | undefined): Locale {
  const locale = matchLocale(next) || DEFAULT_LOCALE;
  const changed = currentLocale !== locale;
  currentLocale = locale;
  if (typeof document !== "undefined") document.documentElement.lang = locale;
  if (changed) listeners.forEach((listener) => listener());
  return currentLocale;
}

export function getLanguagePreference(): LanguagePreference {
  return languagePreference;
}

/** Save the setting, then update visible text without remounting the renderer. */
export function setLanguagePreference(next: LanguagePreference): void {
  const previous = languagePreference;
  languagePreference = next;
  try {
    if (typeof window !== "undefined") savePreference(LANGUAGE_STORAGE_KEY, next);
  } catch {
    // Switching languages still works when storage is unavailable.
  }
  const locale = next === "system" ? resolveLocale(detectSystemLanguages()) : next;
  const changed = getLocale() !== locale;
  setLocale(locale);
  if (!changed && previous !== next) listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Subscribe when a component is memoized or derives localized values with useMemo. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, getLocale);
}

export function useLanguagePreference(): LanguagePreference {
  return useSyncExternalStore(subscribe, getLanguagePreference, getLanguagePreference);
}

if (typeof window !== "undefined") {
  window.addEventListener("languagechange", () => {
    if (languagePreference === "system") setLocale(resolveLocale(detectSystemLanguages()));
  });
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
