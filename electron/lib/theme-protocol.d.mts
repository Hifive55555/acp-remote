export type ThemeMode = "light" | "dark";

export type ThemeContributionError = {
  key: string;
  vars?: Record<string, unknown>;
};

export type ThemeVariant = {
  id: string;
  name?: string;
  mode: ThemeMode;
  colors: Record<string, string>;
};

export type ThemePack = {
  id: string;
  name: string;
  description?: string;
  themes: ThemeVariant[];
};

export const THEME_ID_RE: RegExp;
export const THEME_MODES: readonly ThemeMode[];
export const MAX_PLUGIN_THEME_PACKS: number;
export const MAX_THEMES_PER_PACK: number;
export const MAX_THEME_NAME_CHARS: number;
export const MAX_THEME_DESCRIPTION_CHARS: number;
export const MAX_THEME_COLOR_VALUE_CHARS: number;
export const THEME_TOKENS: readonly string[];

export function isPlainObject(value: unknown): value is Record<string, unknown>;
export function normalizeThemeColorValue(value: unknown): string | null;
export function normalizeThemeContribution(
  raw: unknown,
): { ok: true; theme: ThemePack } | { ok: false; error: ThemeContributionError };
