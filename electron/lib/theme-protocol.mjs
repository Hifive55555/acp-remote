// Shared theme contribution schema for plugins.
//
// A theme plugin registers a "theme pack": a named collection of one or more
// concrete themes. Each theme targets a light or dark appearance mode and maps
// ACP Remote's semantic CSS design tokens to CSS color values. The host process
// validates contributions before they cross the plugin boundary; the plugin
// manager validates them again defensively before exposing them to the renderer.
//
// Keep this file dependency-free: it is used by the extension host, the main
// process, and the renderer.

export const THEME_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const THEME_MODES = Object.freeze(["light", "dark"]);
export const MAX_PLUGIN_THEME_PACKS = 8;
export const MAX_THEMES_PER_PACK = 8;
export const MAX_THEME_NAME_CHARS = 80;
export const MAX_THEME_DESCRIPTION_CHARS = 300;
export const MAX_THEME_COLOR_VALUE_CHARS = 200;

/**
 * Design tokens a theme may override, in canonical order. These mirror the
 * custom properties declared in `src/styles.css`. Keep the renderer token list
 * and this list as the single source of truth.
 */
export const THEME_TOKENS = Object.freeze([
  "background",
  "foreground",
  "card",
  "card-foreground",
  "muted",
  "muted-foreground",
  "border",
  "border-strong",
  "primary",
  "primary-foreground",
  "accent",
  "accent-foreground",
  "sidebar",
  "sidebar-foreground",
  "sidebar-accent",
  "ring",
  "destructive",
  "ok",
  "warn",
  "info",
  "violet",
  "plugin-accent-lightness",
  "shadow-sm",
  "shadow-md",
  "shadow-lg",
  "overlay",
  "commit-bar",
  "selection",
  "link",
  "user-bubble",
  "code-background",
  "code-keyword",
  "code-string",
  "code-number",
  "code-function",
  "code-comment",
  "code-meta",
  "code-addition",
  "code-deletion",
]);

const THEME_TOKEN_SET = new Set(THEME_TOKENS);
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
// Values are set with CSSStyleDeclaration.setProperty, so they cannot break out
// of a declaration. Reject constructs that could load resources or run script
// in an old browser anyway; plugins are trusted, but themes should stay data.
const UNSAFE_CSS_VALUE = /[;{}]|(?:url|expression)\s*\(/i;

export function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function fail(key, vars) {
  return { ok: false, error: { key, vars } };
}

/** Validate one CSS value. Returns the trimmed value, or null when invalid. */
export function normalizeThemeColorValue(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > MAX_THEME_COLOR_VALUE_CHARS) return null;
  if (CONTROL_CHARACTERS.test(text)) return null;
  if (UNSAFE_CSS_VALUE.test(text)) return null;
  return text;
}

/**
 * Validate and normalize a `ctx.themes.register(...)` contribution.
 *
 * Shape:
 *   {
 *     id: string,
 *     name: string,
 *     description?: string,
 *     themes: [{
 *       id: string,
 *       name?: string,
 *       mode: "light" | "dark",
 *       colors: { [token]: cssValue }
 *     }]
 *   }
 *
 * Failures are returned as translation keys instead of thrown so both the
 * extension host and the plugin manager can localize the same error.
 */
export function normalizeThemeContribution(raw) {
  if (!isPlainObject(raw)) return fail("ctx.themes.register requires a plain object");

  const id = raw.id;
  if (typeof id !== "string" || !THEME_ID_RE.test(id)) {
    return fail("Invalid theme pack id: {id} (must match {pattern})", {
      id: JSON.stringify(id),
      pattern: THEME_ID_RE,
    });
  }
  if (typeof raw.name !== "string" || !raw.name.trim()) {
    return fail('Theme pack "{id}" must provide a non-empty name', { id });
  }
  const name = raw.name.trim();
  if (name.length > MAX_THEME_NAME_CHARS) {
    return fail('Theme pack "{id}" name is too long (max {max} characters)', {
      id,
      max: MAX_THEME_NAME_CHARS,
    });
  }
  let description;
  if (raw.description !== undefined && raw.description !== null) {
    if (typeof raw.description !== "string") {
      return fail('Theme pack "{id}" description must be a string', { id });
    }
    description = raw.description.trim();
    if (description.length > MAX_THEME_DESCRIPTION_CHARS) {
      return fail('Theme pack "{id}" description is too long (max {max} characters)', {
        id,
        max: MAX_THEME_DESCRIPTION_CHARS,
      });
    }
  }

  if (!Array.isArray(raw.themes) || raw.themes.length === 0) {
    return fail('Theme pack "{id}" must provide a non-empty themes array', { id });
  }
  if (raw.themes.length > MAX_THEMES_PER_PACK) {
    return fail('Theme pack "{id}" has too many themes (max {max})', {
      id,
      max: MAX_THEMES_PER_PACK,
    });
  }

  const themes = [];
  const seenIds = new Set();
  const seenModes = new Set();
  for (const entry of raw.themes) {
    if (!isPlainObject(entry)) {
      return fail('Theme pack "{id}" has an invalid theme entry', { id });
    }
    const themeId = entry.id;
    if (typeof themeId !== "string" || !THEME_ID_RE.test(themeId)) {
      return fail('Invalid theme id in pack "{id}": {themeId}', {
        id,
        themeId: JSON.stringify(themeId),
      });
    }
    if (seenIds.has(themeId)) {
      return fail('Theme pack "{id}" has duplicate theme id: {themeId}', { id, themeId });
    }
    const mode = entry.mode;
    if (mode !== "light" && mode !== "dark") {
      return fail('Theme pack "{id}" theme "{themeId}" must have mode "light" or "dark"', {
        id,
        themeId,
      });
    }
    if (seenModes.has(mode)) {
      return fail('Theme pack "{id}" has more than one "{mode}" theme', { id, mode });
    }
    let label;
    if (entry.name !== undefined && entry.name !== null) {
      if (typeof entry.name !== "string") {
        return fail('Theme pack "{id}" theme "{themeId}" name must be a string', { id, themeId });
      }
      label = entry.name.trim();
      if (label.length > MAX_THEME_NAME_CHARS) {
        return fail(
          'Theme pack "{id}" theme "{themeId}" name is too long (max {max} characters)',
          { id, themeId, max: MAX_THEME_NAME_CHARS },
        );
      }
      if (!label) label = undefined;
    }
    if (!isPlainObject(entry.colors) || Object.keys(entry.colors).length === 0) {
      return fail('Theme pack "{id}" theme "{themeId}" must provide a non-empty colors object', {
        id,
        themeId,
      });
    }
    const colors = {};
    for (const [token, rawValue] of Object.entries(entry.colors)) {
      if (!THEME_TOKEN_SET.has(token)) {
        return fail('Theme pack "{id}" theme "{themeId}" has an unknown color token: {token}', {
          id,
          themeId,
          token,
        });
      }
      const value = normalizeThemeColorValue(rawValue);
      if (value === null) {
        return fail(
          'Theme pack "{id}" theme "{themeId}" has an invalid value for color token: {token}',
          { id, themeId, token },
        );
      }
      colors[token] = value;
    }
    const normalized = { id: themeId, mode, colors };
    if (label) normalized.name = label;
    themes.push(normalized);
    seenIds.add(themeId);
    seenModes.add(mode);
  }

  const theme = { id, name, themes };
  if (description) theme.description = description;
  return { ok: true, theme };
}
