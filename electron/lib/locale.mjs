// Locale negotiation shared by the Electron main process, preload, host-side
// clients and the renderer. Pure ESM with no runtime dependencies so it can be
// imported from Node tests, the main process and the Vite bundle.
//
// The app currently ships English and Simplified Chinese. English is the
// fallback for every unsupported or missing system locale, and also for any
// translation key a future locale does not provide.

export const SUPPORTED_LOCALES = Object.freeze(["en", "zh-CN"]);
export const DEFAULT_LOCALE = "en";

/**
 * Narrow a BCP 47-ish tag ("zh_CN", "en-GB", "zh-Hant-TW") to a supported
 * locale. Matching is done on the base language: any Chinese locale maps to
 * Simplified Chinese, any English locale maps to English. This avoids showing
 * English to a Chinese user whose region/script variant we have not packaged
 * separately yet. Unknown languages return null so the caller can fall back.
 */
export function matchLocale(tag) {
  if (typeof tag !== "string") return null;
  const normalized = tag.trim().toLowerCase().replace(/_/g, "-");
  if (!normalized) return null;
  const base = normalized.split("-")[0];
  if (base === "zh") return "zh-CN";
  if (base === "en") return "en";
  return null;
}

/**
 * Pick the best supported locale from an ordered preference list (for example
 * `app.getPreferredSystemLanguages()` or `navigator.languages`). Missing or
 * unsupported entries are skipped; if nothing matches, English is returned.
 */
export function resolveLocale(languages) {
  if (Array.isArray(languages)) {
    for (const language of languages) {
      const match = matchLocale(language);
      if (match) return match;
    }
  }
  return DEFAULT_LOCALE;
}

/** Locale tag for Intl / toLocaleString formatting. */
export function intlLocale(locale) {
  return locale === "zh-CN" ? "zh-CN" : "en-US";
}

/**
 * Resolve the locale with an explicit override (typically the
 * ACP_REMOTE_LOCALE environment variable). An override only applies when it
 * names a supported language; otherwise the ordered system list is used.
 */
export function resolveLocaleWithOverride(languages, override) {
  const matched = matchLocale(override);
  if (matched) return matched;
  return resolveLocale(languages);
}
