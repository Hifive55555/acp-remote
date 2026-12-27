import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LOCALE,
  intlLocale,
  matchLocale,
  resolveLocale,
} from "../electron/lib/locale.mjs";
import { setLocale, t, translate } from "../src/lib/i18n.ts";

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
