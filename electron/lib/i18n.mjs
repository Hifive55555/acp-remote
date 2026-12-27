// Backend (Electron main process) message catalogue. English is the canonical
// source language, so an unknown key or an unsupported system locale produces
// the English text. `host/host.mjs` is deployed as a standalone script and
// carries its own minimal copy of this logic.
import { DEFAULT_LOCALE, matchLocale, resolveLocaleWithOverride } from "./locale.mjs";
import zhCN from "./i18n/zh-CN/index.mjs";

function runtimeLocale() {
  let systemLanguage = null;
  try {
    systemLanguage = Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    /* use the fallback */
  }
  const override = typeof process !== "undefined" ? process.env.ACP_REMOTE_LOCALE : null;
  return resolveLocaleWithOverride(systemLanguage ? [systemLanguage] : [], override);
}

let currentLocale = runtimeLocale();

export function getLocale() {
  return currentLocale;
}

/** Install an explicit locale for this process (main process passes app locale). */
export function setLocale(locale) {
  currentLocale = matchLocale(locale) || DEFAULT_LOCALE;
  return currentLocale;
}

/** Resolve from an ordered language list plus the environment override. */
export function resolveBackendLocale(languages) {
  const override = typeof process !== "undefined" ? process.env.ACP_REMOTE_LOCALE : null;
  return resolveLocaleWithOverride(languages, override);
}

export function translate(locale, key, vars) {
  const normalized = matchLocale(locale) || DEFAULT_LOCALE;
  const template = normalized === "zh-CN" ? zhCN[key] ?? key : key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name) => {
    const value = vars[name];
    return value === undefined || value === null ? whole : String(value);
  });
}

/** Translate an English message key with the active backend locale. */
export function t(key, vars) {
  return translate(currentLocale, key, vars);
}
