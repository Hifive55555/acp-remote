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

const LOCALE_TAG_RE = /^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/;
const MAX_LOCALIZED_LOCALES = 16;

/** Normalize a BCP 47-ish locale tag for lookup ("zh_CN" -> "zh-cn"). */
export function normalizeLocaleTag(tag) {
  if (typeof tag !== "string") return null;
  const normalized = tag.trim().toLowerCase().replace(/_/g, "-");
  if (!normalized || !LOCALE_TAG_RE.test(normalized)) return null;
  return normalized;
}

/** Lookup candidates for a locale, most specific first: zh-cn, then zh. */
export function localeCandidates(tag) {
  const normalized = normalizeLocaleTag(tag);
  if (!normalized) return [];
  const base = normalized.split("-")[0];
  return base === normalized ? [normalized] : [normalized, base];
}

/**
 * Keep the localized display fields of a plugin manifest or market entry.
 * `limits` maps field names to their maximum length, for example
 * `{ name: 160, description: 2000 }`.
 */
export function normalizeLocalizedFields(value, limits = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = {};
  let count = 0;
  for (const [rawTag, rawEntry] of Object.entries(value)) {
    if (count >= MAX_LOCALIZED_LOCALES) break;
    const tag = normalizeLocaleTag(rawTag);
    if (!tag || !rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue;
    const entry = {};
    for (const [field, max] of Object.entries(limits)) {
      const raw = rawEntry[field];
      if (typeof raw !== "string") continue;
      const text = raw.trim().slice(0, max);
      if (text) entry[field] = text;
    }
    if (Object.keys(entry).length) {
      result[tag] = entry;
      count += 1;
    }
  }
  return count ? result : null;
}

/**
 * Pick a field from normalized localized metadata. The base manifest field is
 * the final fallback, so every plugin keeps its existing single-language text
 * when a translation is missing.
 */
export function localizedField(locales, field, locale, fallback = "") {
  if (!locales || typeof locales !== "object") return fallback;
  const candidates = localeCandidates(locale);
  for (const candidate of candidates) {
    for (const [rawTag, entry] of Object.entries(locales)) {
      if (normalizeLocaleTag(rawTag) !== candidate) continue;
      const text = entry && entry[field];
      if (typeof text === "string" && text) return text;
    }
  }
  // A plugin may only ship a region-specific translation (en-US for the "en"
  // UI locale, or zh-CN for the "zh" fallback).
  const base = candidates[candidates.length - 1];
  if (base) {
    for (const [rawTag, entry] of Object.entries(locales)) {
      const tag = normalizeLocaleTag(rawTag);
      if (!tag || tag.split("-")[0] !== base) continue;
      const text = entry && entry[field];
      if (typeof text === "string" && text) return text;
    }
  }
  return fallback;
}

/**
 * Resolve a localized text value contributed at runtime. `value` is either a
 * plain string or a map keyed by locale tag, for example
 * `{ en: "Details", "zh-CN": "详情" }`. Current locale, the base language,
 * the explicit fallback, English, then the first translation are tried.
 */
export function localizedText(value, locale, fallback = undefined) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return typeof fallback === "string" ? fallback : "";
  }
  const candidates = localeCandidates(locale);
  for (const candidate of candidates) {
    for (const [rawTag, rawText] of Object.entries(value)) {
      if (normalizeLocaleTag(rawTag) !== candidate) continue;
      if (typeof rawText === "string") return rawText;
    }
  }
  const base = candidates[candidates.length - 1];
  if (base) {
    for (const [rawTag, rawText] of Object.entries(value)) {
      const tag = normalizeLocaleTag(rawTag);
      if (tag && tag.split("-")[0] === base && typeof rawText === "string") return rawText;
    }
  }
  if (typeof fallback === "string") return fallback;
  if (typeof value.en === "string") return value.en;
  for (const rawText of Object.values(value)) {
    if (typeof rawText === "string") return rawText;
  }
  return "";
}

/** Interpolate `{name}` placeholders in a localized text template. */
export function formatLocalizedText(template, vars) {
  if (!vars || typeof vars !== "object") return template;
  return String(template).replace(/\{(\w+)\}/g, (whole, name) => {
    const value = vars[name];
    return value === undefined || value === null ? whole : String(value);
  });
}
