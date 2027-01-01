import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_LOCALE,
  intlLocale,
  matchLocale,
  resolveLocale,
  resolveLocaleWithOverride,
} from "../electron/lib/locale.mjs";
import { translate as translateBackend } from "../electron/lib/i18n.mjs";
import { LANGUAGE_STORAGE_KEY, setLocale, t, translate } from "../src/lib/i18n.ts";
import { zhCN } from "../src/lib/i18n/zh-CN/index.ts";
import zhCNBackend from "../electron/lib/i18n/zh-CN/index.mjs";

test("locale: system language mapping prefers a supported base language", () => {
  assert.equal(DEFAULT_LOCALE, "en");
  assert.equal(matchLocale("en"), "en");
  assert.equal(matchLocale("en-US"), "en");
  assert.equal(matchLocale("zh"), "zh-CN");
  assert.equal(matchLocale("zh-CN"), "zh-CN");
  assert.equal(matchLocale("zh_Hans_CN"), "zh-CN");
  assert.equal(matchLocale("fr-FR"), null);
  assert.equal(matchLocale(""), null);
  assert.equal(matchLocale(null), null);
  assert.equal(resolveLocale(["en-US"]), "en");
  assert.equal(resolveLocale(["zh-CN"]), "zh-CN");
  assert.equal(resolveLocale(["zh-TW"]), "zh-CN");
  assert.equal(resolveLocale(["fr-FR", "en-GB"]), "en");
  assert.equal(resolveLocale(["fr-FR", "zh-CN", "en"]), "zh-CN");
  assert.equal(resolveLocale(["ja-JP"]), "en");
  assert.equal(resolveLocale([]), "en");
  assert.equal(resolveLocale(undefined), "en");
  assert.equal(intlLocale("zh-CN"), "zh-CN");
  assert.equal(intlLocale("en"), "en-US");

  // Explicit overrides only apply when they name a supported language.
  assert.equal(resolveLocaleWithOverride(["fr-FR"], "zh-CN"), "zh-CN");
  assert.equal(resolveLocaleWithOverride(["zh-CN"], "en"), "en");
  assert.equal(resolveLocaleWithOverride(["zh-CN"], "fr-FR"), "zh-CN");
  assert.equal(resolveLocaleWithOverride(["fr-FR"], "fr-FR"), "en");
  assert.equal(resolveLocaleWithOverride([], undefined), "en");
});

test("renderer i18n: English is the source and fallback, Chinese comes from the catalogue", () => {
  setLocale("en");
  assert.equal(t("Cancel"), "Cancel");
  assert.equal(t("Connected to {server}", { server: "devbox" }), "Connected to devbox");

  setLocale("zh-CN");
  assert.equal(t("Cancel"), "取消");
  assert.equal(t("Connected to {server}", { server: "devbox" }), "已连接到 devbox");

  // A locale we do not ship falls back to English, including missing keys.
  setLocale("fr-FR");
  assert.equal(t("Cancel"), "Cancel");
  assert.equal(translate("en", "A key without a translation"), "A key without a translation");
  setLocale("en");
});

test("backend i18n: English source keys translate through the main-process catalogue", () => {
  assert.equal(translateBackend("en", "Conversation not found"), "Conversation not found");
  assert.equal(translateBackend("zh-CN", "Conversation not found"), "会话不存在");
  assert.equal(translateBackend("zh-TW", "Conversation not found"), "会话不存在");
  assert.equal(translateBackend("fr-FR", "Conversation not found"), "Conversation not found");
  assert.equal(translateBackend("en", "A missing backend key"), "A missing backend key");
  assert.equal(
    translateBackend("en", "Host is not connected", { extra: "ignored" }),
    "Host is not connected",
  );
});

test("sidebar, archive, tag, and plugin-package strings are localized in zh-CN", () => {
  setLocale("zh-CN");
  const expected = {
    "Show archived": "显示已归档",
    "Showing archived": "正在显示已归档",
    "Edit tags": "编辑标签",
    "Archive conversation": "归档会话",
    "Restore conversation": "恢复会话",
    "Delete conversation permanently": "永久删除对话",
    "Conversation archived": "已归档会话",
    "Conversation restored": "已恢复会话",
    "Untagged": "未标记",
    "Archived": "已归档",
    "Enter comma-separated tags": "输入以逗号分隔的标签",
    "Failed to update tags": "更新标签失败",
    "No archived conversations": "没有已归档的会话",
    "Filter by tag": "按标签筛选",
    "Conversation tags": "会话标签",
  };
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(t(key), value, key);
  }
  assert.equal(translate("zh-CN", "Edit tags"), "编辑标签");
  setLocale("en");
  assert.equal(t("Edit tags"), "Edit tags");

  assert.equal(translateBackend("zh-CN", "Plugin (.tar.gz)"), "插件包 (.tar.gz)");
  assert.equal(translateBackend("zh-CN", "Archived"), "已归档");
  assert.equal(translateBackend("zh-CN", "A running conversation cannot be archived"), "运行中的会话无法归档");
  assert.equal(translateBackend("zh-CN", "Tag name cannot be empty"), "标签名称不能为空");
  assert.equal(translateBackend("zh-CN", "A tag with this name already exists"), "已存在同名标签");
  assert.equal(translateBackend("zh-CN", "Tag not found"), "标签不存在");
  assert.equal(translateBackend("zh-CN", "This tag is managed by the system"), "该标签由系统管理");
  assert.equal(translateBackend("zh-CN", "tag ID"), "标签 ID");
});

test("sidebar, archive, and tag UI literal translation keys stay in the zh-CN catalogues", () => {
  const rendererFiles = [
    "src/App.tsx",
    "src/components/Sidebar.tsx",
    "src/components/AppSettingsModal.tsx",
    "src/components/ConversationTagsModal.tsx",
    "src/components/ConversationTagsSettings.tsx",
    "src/components/ConfirmDialog.tsx",
    "src/lib/format.ts",
  ];
  const missing = [];
  const keyPattern = /\bt\(\s*"((?:[^"\\]|\\.)*)"/g;
  for (const file of rendererFiles) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    for (const match of source.matchAll(keyPattern)) {
      const key = JSON.parse(`"${match[1]}"`);
      if (!(key in zhCN)) missing.push(`${file}: ${key}`);
    }
  }
  const mainSource = readFileSync(new URL("../electron/main.mjs", import.meta.url), "utf8");
  for (const match of mainSource.matchAll(keyPattern)) {
    const key = JSON.parse(`"${match[1]}"`);
    if (!(key in zhCNBackend)) missing.push(`electron/main.mjs: ${key}`);
  }
  assert.deepEqual(missing, []);
});

test("renderer language preferences: follow the system, override it, and restore after restart", async () => {
  const values = new Map();
  const documentElement = { lang: "" };
  const languageChangeListeners = [];
  const window = {
    navigator: { languages: ["zh-CN", "en-US"] },
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    },
    addEventListener: (type, listener) => {
      if (type === "languagechange") languageChangeListeners.push(listener);
    },
  };
  globalThis.window = window;
  globalThis.document = { documentElement };
  try {
    const app = await import("../src/lib/i18n.ts?language-test-run=initial");
    assert.equal(app.getLanguagePreference(), "system");
    assert.equal(app.getLocale(), "zh-CN");

    app.setLanguagePreference("en");
    assert.equal(app.t("Language"), "Language");
    assert.equal(values.get(LANGUAGE_STORAGE_KEY), "en");
    assert.equal(documentElement.lang, "en");

    const restarted = await import("../src/lib/i18n.ts?language-test-run=restarted");
    assert.equal(restarted.getLanguagePreference(), "en");
    assert.equal(restarted.t("Language"), "Language");

    restarted.setLanguagePreference("system");
    assert.equal(restarted.t("Language"), "语言");
    assert.equal(values.get(LANGUAGE_STORAGE_KEY), "system");
    assert.equal(documentElement.lang, "zh-CN");

    window.navigator.languages = ["en-US"];
    languageChangeListeners.forEach((listener) => listener());
    assert.equal(restarted.getLocale(), "en");
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
});

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { zhCN } from "../src/lib/i18n/zh-CN/index.ts";

test("renderer literal t() keys stay aligned with the zh-CN catalogue", () => {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const srcRoot = join(repoRoot, "src");
  const files = [];
  const collect = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === "i18n") continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) collect(path);
      else if (/\.(ts|tsx)$/.test(entry.name)) files.push(path);
    }
  };
  collect(srcRoot);
  const keys = new Set();
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/\bt\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/g)) {
      const literal = match[1] !== undefined ? `"${match[1]}"` : `'${match[2]}'`;
      let key;
      try {
        key = Function(`return ${literal}`)();
      } catch {
        continue;
      }
      if (typeof key === "string" && key) keys.add(key);
    }
  }
  // Keys tracked by the sidebar/archive/tag localization issue (#11) live in
  // the sidebar catalogue and are excluded here until that fix merges.
  const trackedElsewhere = new Set([
    "Conversation archived",
    "Conversation restored",
    "Enter comma-separated tags",
    "Failed to update tags",
    "Edit tags",
    "Restore conversation",
    "Archive conversation",
    "Delete conversation permanently",
    "Showing archived",
    "Show archived",
    "Untagged",
  ]);
  const missing = [...keys].filter((key) => !(key in zhCN) && !trackedElsewhere.has(key)).sort();
  assert.deepEqual(missing, []);
  // Explicitly pin the onboarding renderer keys from #18.
  for (const key of [
    "The current turn is still running",
    "The current conversation is starting; please wait",
    "Workspace path on server B must be absolute (starting with /)",
    "Tag name cannot be empty",
    "{title} (fork)",
    "The selected turn was not found",
    "Open conversations",
    "UI",
    "Design",
  ]) {
    assert.equal(typeof zhCN[key], "string", `${key} has a zh-CN translation`);
    assert.ok(zhCN[key].length > 0, `${key} translation is non-empty`);
  }
});
