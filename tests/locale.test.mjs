import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LOCALE,
  intlLocale,
  matchLocale,
  resolveLocale,
} from "../electron/lib/locale.mjs";
import { LANGUAGE_STORAGE_KEY, setLocale, t, translate } from "../src/lib/i18n.ts";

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
