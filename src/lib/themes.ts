import { THEME_TOKENS } from "../../electron/lib/theme-protocol.mjs";
import { t } from "./i18n.ts";
import type {
  PluginInfo,
  PluginThemeMode,
  PluginThemePack,
  PluginThemeVariant,
} from "./types";

export const COLOR_THEME_STORAGE_KEY = "acp-remote-color-theme";

/** A theme pack plus the plugin that contributed it (used for the setting key). */
export type ThemePack = PluginThemePack & { pluginId: string; pluginName: string };

export type ResolvedColorTheme = {
  pack: ThemePack;
  variant: PluginThemeVariant;
};

/** Collect theme packs from enabled, active plugins. */
export function collectThemePacks(plugins: PluginInfo[] | null | undefined): ThemePack[] {
  if (!Array.isArray(plugins)) return [];
  const packs: ThemePack[] = [];
  for (const plugin of plugins) {
    if (!plugin || !plugin.enabled || plugin.status !== "active") continue;
    const contributed = Array.isArray(plugin.themes) ? plugin.themes : [];
    for (const pack of contributed) {
      if (!pack || typeof pack.id !== "string" || !Array.isArray(pack.themes)) continue;
      const variants = pack.themes.filter(
        (variant) =>
          variant &&
          (variant.mode === "light" || variant.mode === "dark") &&
          variant.colors &&
          typeof variant.colors === "object",
      );
      if (variants.length === 0) continue;
      packs.push({
        ...pack,
        themes: variants,
        pluginId: plugin.id,
        pluginName: plugin.name,
      });
    }
  }
  return packs;
}

/** Stable setting key; plugin and theme-pack ids cannot contain "::". */
export function themePackKey(pack: Pick<ThemePack, "pluginId" | "id">): string {
  return `${pack.pluginId}::${pack.id}`;
}

/** Pick the variant for the current appearance mode, falling back to any variant. */
export function resolveThemeVariant(
  pack: ThemePack,
  mode: PluginThemeMode,
): PluginThemeVariant | null {
  return pack.themes.find((variant) => variant.mode === mode) ?? pack.themes[0] ?? null;
}

/**
 * Resolve the selected setting to a concrete variant. A disabled or missing
 * plugin yields null, so the renderer falls back to the built-in theme.
 */
export function resolveColorTheme(
  packs: ThemePack[],
  key: string,
  mode: PluginThemeMode,
): ResolvedColorTheme | null {
  if (!key) return null;
  const pack = packs.find((item) => themePackKey(item) === key);
  if (!pack) return null;
  const variant = resolveThemeVariant(pack, mode);
  if (!variant) return null;
  return { pack, variant };
}

/** Human-readable variant name; plugin-provided names win over light/dark. */
export function themeVariantLabel(variant: PluginThemeVariant): string {
  if (variant.name) return variant.name;
  return t(variant.mode === "dark" ? "Dark" : "Light");
}

/** Safe subset of theme colors as CSS custom properties. */
export function themeCssVariables(colors: Record<string, string> | null | undefined): Record<string, string> {
  const variables: Record<string, string> = {};
  if (!colors) return variables;
  for (const token of THEME_TOKENS) {
    const value = colors[token];
    if (typeof value === "string" && value.trim()) {
      variables[`--${token}`] = value.trim();
    }
  }
  return variables;
}

type ThemeRoot = Pick<CSSStyleDeclaration, "setProperty" | "removeProperty">;

/**
 * Apply a theme pack's tokens to the document root. Every known token not
 * present in the theme is removed, restoring the stylesheet's built-in value.
 */
export function applyThemeColors(
  root: ThemeRoot,
  colors: Record<string, string> | null | undefined,
): void {
  const variables = themeCssVariables(colors);
  for (const token of THEME_TOKENS) {
    const name = `--${token}`;
    if (Object.prototype.hasOwnProperty.call(variables, name)) {
      root.setProperty(name, variables[name]);
    } else {
      root.removeProperty(name);
    }
  }
}
