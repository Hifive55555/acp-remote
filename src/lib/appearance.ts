import { t } from "./i18n.ts";

/**
 * Interface font preferences shared by the settings dialog and the app shell.
 * The chosen family overrides the UI font stack; the chosen size scales every
 * CSS font size through the --ui-font-scale custom property.
 */

export const FONT_FAMILY_STORAGE_KEY = "acp-remote-font-family";
export const FONT_SIZE_STORAGE_KEY = "acp-remote-font-size";
export const HARNESS_MARKER_STORAGE_KEY = "acp-remote-harness-marker";
export type HarnessMarkerStyle = "color" | "icon";

export function normalizeHarnessMarker(value: unknown): HarnessMarkerStyle {
  return value === "icon" ? "icon" : "color";
}

export const DEFAULT_FONT_FAMILY = "inter";
export const SYSTEM_FONT_PREFIX = "font:";
export const DEFAULT_FONT_SIZE = 14;
export const MIN_FONT_SIZE = 12;
export const MAX_FONT_SIZE = 18;
export const FONT_SIZE_OPTIONS = [12, 13, 14, 15, 16, 17, 18] as const;

export type FontFamilyOption = {
  value: string;
  label: string;
  stack: string;
};

export const FONT_FAMILY_OPTIONS: FontFamilyOption[] = [
  {
    value: "inter",
    label: "Inter (Default)",
    stack:
      '"Inter Variable", system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  },
  {
    value: "system",
    label: "System font",
    stack:
      'system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  },
  {
    value: "sans-cjk",
    label: "Noto Sans CJK / Heiti",
    stack:
      '"Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif',
  },
  {
    value: "serif",
    label: "Serif",
    stack:
      'Georgia, "Noto Serif CJK SC", "Songti SC", "SimSun", "Times New Roman", serif',
  },
  {
    value: "mono",
    label: "Monospace",
    stack:
      '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, Consolas, "PingFang SC", "Microsoft YaHei", monospace',
  },
];

const FALLBACK_FONT_STACK =
  'system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';
const MAX_FONT_FAMILY_LENGTH = 120;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** Stored value for a system-installed font family chosen in the settings. */
export function systemFontValue(family: string): string {
  return `${SYSTEM_FONT_PREFIX}${family.trim()}`;
}

export function normalizeFontFamily(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_FONT_FAMILY;
  if (FONT_FAMILY_OPTIONS.some((option) => option.value === value)) return value;
  if (!value.startsWith(SYSTEM_FONT_PREFIX)) return DEFAULT_FONT_FAMILY;
  const family = value.slice(SYSTEM_FONT_PREFIX.length).trim();
  if (
    !family ||
    family.length > MAX_FONT_FAMILY_LENGTH ||
    CONTROL_CHARACTERS.test(family)
  ) {
    return DEFAULT_FONT_FAMILY;
  }
  return systemFontValue(family);
}

export function fontFamilyStack(value: unknown): string {
  const normalized = normalizeFontFamily(value);
  const preset = FONT_FAMILY_OPTIONS.find((option) => option.value === normalized);
  if (preset) return preset.stack;
  const family = normalized.slice(SYSTEM_FONT_PREFIX.length);
  const quoted = `"${family.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  return `${quoted}, ${FALLBACK_FONT_STACK}`;
}

export function fontFamilyLabel(value: unknown): string {
  const normalized = normalizeFontFamily(value);
  const preset = FONT_FAMILY_OPTIONS.find((option) => option.value === normalized);
  if (preset) return t(preset.label);
  return normalized.slice(SYSTEM_FONT_PREFIX.length);
}

export function normalizeFontSize(value: unknown): number {
  if (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "")
  ) {
    return DEFAULT_FONT_SIZE;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_FONT_SIZE;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(parsed)));
}

/** CSS custom property multiplier for scaling every font size from the 14px base. */
export function fontSizeScale(value: unknown): number {
  return normalizeFontSize(value) / DEFAULT_FONT_SIZE;
}
