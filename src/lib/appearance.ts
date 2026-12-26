/**
 * Interface font preferences shared by the settings dialog and the app shell.
 * The chosen family overrides the UI font stack; the chosen size scales every
 * CSS font size through the --ui-font-scale custom property.
 */

export const FONT_FAMILY_STORAGE_KEY = "acp-remote-font-family";
export const FONT_SIZE_STORAGE_KEY = "acp-remote-font-size";
export const DEFAULT_FONT_FAMILY = "inter";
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
    label: "Inter（默认）",
    stack:
      '"Inter Variable", system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  },
  {
    value: "system",
    label: "系统字体",
    stack:
      'system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  },
  {
    value: "sans-cjk",
    label: "思源黑体 / 黑体",
    stack:
      '"Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif',
  },
  {
    value: "serif",
    label: "衬线字体",
    stack:
      'Georgia, "Noto Serif CJK SC", "Songti SC", "SimSun", "Times New Roman", serif',
  },
  {
    value: "mono",
    label: "等宽字体",
    stack:
      '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, Consolas, "PingFang SC", "Microsoft YaHei", monospace',
  },
];

export function normalizeFontFamily(value: unknown): string {
  return FONT_FAMILY_OPTIONS.some((option) => option.value === value)
    ? String(value)
    : DEFAULT_FONT_FAMILY;
}

export function fontFamilyStack(value: unknown): string {
  const normalized = normalizeFontFamily(value);
  return FONT_FAMILY_OPTIONS.find((option) => option.value === normalized)!.stack;
}

export function normalizeFontSize(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_FONT_SIZE;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(parsed)));
}

/** CSS custom property multiplier for scaling every font size from the 14px base. */
export function fontSizeScale(value: unknown): number {
  return normalizeFontSize(value) / DEFAULT_FONT_SIZE;
}
