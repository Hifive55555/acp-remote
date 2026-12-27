export type SupportedLocale = "en" | "zh-CN";
export const SUPPORTED_LOCALES: readonly SupportedLocale[];
export const DEFAULT_LOCALE: SupportedLocale;
export function matchLocale(tag: unknown): SupportedLocale | null;
export function resolveLocale(languages: readonly unknown[] | null | undefined): SupportedLocale;
export function intlLocale(locale: SupportedLocale): string;
export function resolveLocaleWithOverride(
  languages: readonly unknown[] | null | undefined,
  override?: unknown,
): SupportedLocale;
