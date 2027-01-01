import test from "node:test";
import assert from "node:assert/strict";
import { setLocale } from "../src/lib/i18n.ts";
import {
  COLOR_THEME_STORAGE_KEY,
  applyThemeColors,
  collectThemePacks,
  resolveColorTheme,
  themeCssVariables,
  themeCurrentLabel,
  themePackKey,
  themeVariantIncludesPackName,
  themeVariantLabel,
} from "../src/lib/themes.ts";
import {
  THEME_TOKENS,
  normalizeThemeColorValue,
  normalizeThemeContribution,
} from "../electron/lib/theme-protocol.mjs";

// The renderer test suite runs against the Chinese catalogue by default.
setLocale("zh-CN");

test("theme contributions are validated and normalized", () => {
  const pack = normalizeThemeContribution({
    id: "new-year",
    name: " 过年主题色 ",
    description: " 红金配色 ",
    themes: [
      {
        id: "light",
        name: " 浅色 ",
        mode: "light",
        colors: { background: " #fff8f0 ", primary: "var(--red)", "shadow-sm": "0 1px 2px #000" },
      },
      { id: "dark", mode: "dark", colors: { background: "#1b1211", primary: "#d93a3f" } },
    ],
  });
  assert.equal(pack.ok, true);
  assert.equal(pack.theme.id, "new-year");
  assert.equal(pack.theme.name, "过年主题色");
  assert.equal(pack.theme.description, "红金配色");
  assert.deepEqual(pack.theme.themes[0], {
    id: "light",
    mode: "light",
    name: "浅色",
    colors: {
      background: "#fff8f0",
      primary: "var(--red)",
      "shadow-sm": "0 1px 2px #000",
    },
  });
  assert.equal(pack.theme.themes[1].name, undefined);

  const invalid = [
    [{ id: "bad id", name: "Bad", themes: [{ id: "light", mode: "light", colors: { background: "#fff" } }] }, /id/],
    [{ id: "ok", name: "", themes: [{ id: "light", mode: "light", colors: { background: "#fff" } }] }, /name/],
    [{ id: "ok", name: "OK", themes: [] }, /themes/],
    [
      {
        id: "ok",
        name: "OK",
        themes: [
          { id: "a", mode: "light", colors: { background: "#fff" } },
          { id: "b", mode: "light", colors: { background: "#000" } },
        ],
      },
      /light/,
    ],
    [
      {
        id: "ok",
        name: "OK",
        themes: [{ id: "light", mode: "light", colors: { "not-a-token": "#fff" } }],
      },
      /not-a-token/,
    ],
    [
      {
        id: "ok",
        name: "OK",
        themes: [{ id: "light", mode: "light", colors: { background: "url(https://example.com/x.png)" } }],
      },
      /background/,
    ],
    [
      {
        id: "ok",
        name: "OK",
        themes: [{ id: "light", mode: "light", colors: { background: "#fff\u0000" } }],
      },
      /background/,
    ],
  ];
  for (const [contribution, pattern] of invalid) {
    const result = normalizeThemeContribution(contribution);
    assert.equal(result.ok, false, JSON.stringify(contribution));
    assert.match(`${result.error.key} ${JSON.stringify(result.error.vars)}`, pattern);
  }
  assert.equal(normalizeThemeColorValue(" #fff "), "#fff");
  assert.equal(normalizeThemeColorValue("; color: red"), null);
  assert.ok(THEME_TOKENS.includes("background"));
  assert.ok(THEME_TOKENS.includes("code-keyword"));
  assert.ok(THEME_TOKENS.includes("user-bubble"));
});

test("renderer collects enabled theme packs and resolves light/dark variants", () => {
  const lightOnly = {
    id: "light-only",
    name: "Only Light",
    themes: [{ id: "light", mode: "light", colors: { background: "#fafafa" } }],
  };
  const selected = {
    id: "new-year",
    name: "过年主题色",
    themes: [
      { id: "light", mode: "light", name: "浅色", colors: { background: "#fff8f0" } },
      { id: "dark", mode: "dark", name: "深色", colors: { background: "#1b1211" } },
    ],
  };
  const plugins = [
    {
      id: "official.theme-new-year",
      name: "过年主题色",
      enabled: true,
      status: "active",
      themes: [selected, lightOnly],
    },
    {
      id: "official.theme-disabled",
      name: "Disabled",
      enabled: false,
      status: "disabled",
      themes: [{ id: "disabled", name: "Disabled", themes: [{ id: "dark", mode: "dark", colors: { background: "#000" } }] }],
    },
  ];
  const packs = collectThemePacks(plugins);
  assert.equal(packs.length, 2);
  assert.equal(packs[0].pluginId, "official.theme-new-year");
  assert.equal(themePackKey(packs[0]), "official.theme-new-year::new-year");
  assert.notEqual(themePackKey(packs[0]), themePackKey(packs[1]));

  const key = themePackKey(packs[0]);
  assert.equal(resolveColorTheme(packs, key, "dark").variant.colors.background, "#1b1211");
  assert.equal(resolveColorTheme(packs, key, "light").variant.colors.background, "#fff8f0");
  assert.equal(
    resolveColorTheme(packs, themePackKey(packs[1]), "dark").variant.colors.background,
    "#fafafa",
    "a light-only pack falls back to its only variant",
  );
  assert.equal(resolveColorTheme(packs, "missing::theme", "dark"), null);
  assert.equal(resolveColorTheme(packs, "", "dark"), null);

  assert.equal(themeVariantLabel(packs[0].themes[1]), "深色");
  assert.equal(themeVariantLabel({ id: "x", mode: "light", colors: {} }), "浅色");
  assert.equal(COLOR_THEME_STORAGE_KEY, "acp-remote-color-theme");
});

test("theme hint omits a pack name repeated by the variant label", () => {
  setLocale("zh-CN");
  const dracula = { id: "dracula", mode: "dark", name: "Dracula", colors: {} };
  const alucard = { id: "alucard", mode: "light", name: "Dracula Alucard", colors: {} };
  assert.equal(themeVariantIncludesPackName("Dracula", "Dracula"), true);
  assert.equal(themeVariantIncludesPackName("Dracula", "Dracula Alucard"), true);
  assert.equal(themeVariantIncludesPackName("Dracula", "Draculaura"), false);
  assert.equal(themeVariantIncludesPackName("过年主题色", "浅色"), false);
  assert.equal(themeCurrentLabel({ name: "Dracula" }, dracula), "当前主题：Dracula");
  assert.equal(themeCurrentLabel({ name: "Dracula" }, alucard), "当前主题：Dracula Alucard");
  assert.equal(
    themeCurrentLabel({ name: "Dracula" }, { id: "dark", mode: "dark", colors: {} }),
    "当前主题：Dracula · 深色",
  );
  assert.equal(
    themeCurrentLabel({ name: "过年主题色" }, { id: "light", mode: "light", name: "浅色", colors: {} }),
    "当前主题：过年主题色 · 浅色",
  );
  setLocale("en");
  assert.equal(themeCurrentLabel({ name: "Dracula" }, dracula), "Current theme: Dracula");
  setLocale("zh-CN");
});

test("theme colors map to known CSS variables and clear removed tokens", () => {
  const variables = themeCssVariables({
    background: "#fff",
    primary: " #c62828 ",
    "not-a-token": "red",
    border: "",
  });
  assert.deepEqual(variables, { "--background": "#fff", "--primary": "#c62828" });

  const properties = new Map();
  const root = {
    setProperty: (name, value) => properties.set(name, value),
    removeProperty: (name) => properties.delete(name),
  };
  applyThemeColors(root, { background: "#fff", primary: "#c62828" });
  assert.equal(properties.get("--background"), "#fff");
  assert.equal(properties.get("--primary"), "#c62828");
  assert.equal(properties.has("--not-a-token"), false);
  applyThemeColors(root, null);
  assert.equal(properties.size, 0);
});
