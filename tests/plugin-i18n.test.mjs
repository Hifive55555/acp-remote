import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PluginManager, validatePluginManifest } from "../electron/lib/plugins.mjs";
import { normalizeMarketIndex } from "../electron/lib/plugin-market.mjs";
import {
  formatLocalizedText,
  localizedField,
  localizedText,
  normalizeLocalizedFields,
} from "../electron/lib/locale.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");

function writePlugin(root, dirName, manifest, source) {
  const dir = join(root, dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify({ ...manifest, main: manifest.main || "index.mjs" }, null, 2),
  );
  writeFileSync(join(dir, "index.mjs"), source || "export default function activate() {}\n");
  return dir;
}

function marketEntry(overrides = {}) {
  return {
    id: "test.market",
    name: "基础名称",
    version: "1.0.0",
    description: "基础描述",
    usage: "基础用法",
    apiVersion: 1,
    download: {
      url: "packages/test.market-1.0.0.tar.gz",
      sha256: "a".repeat(64),
      size: 1,
    },
    ...overrides,
  };
}

test("localized metadata: lookup, base-language fallback, and English fallback", () => {
  assert.equal(localizedText({ en: "Details", "zh-CN": "详情" }, "en"), "Details");
  assert.equal(localizedText({ en: "Details", "zh-CN": "详情" }, "zh-CN"), "详情");
  assert.equal(localizedText({ en: "Details", "zh-CN": "详情" }, "zh"), "详情");
  assert.equal(localizedText({ en: "Details", "zh-CN": "详情" }, "ja"), "Details");
  assert.equal(formatLocalizedText("Try {name}", { name: "this" }), "Try this");

  const locales = normalizeLocalizedFields(
    {
      en: { name: "English", description: "Description", usage: "Usage" },
      "zh_CN": { name: "中文" },
    },
    { name: 160, description: 2000, usage: 2000 },
  );
  assert.deepEqual(locales.en, { name: "English", description: "Description", usage: "Usage" });
  assert.deepEqual(locales["zh-cn"], { name: "中文" });
  assert.equal(
    normalizeLocalizedFields({ en: { usage: "x".repeat(2001) } }, { usage: 2000 }).en.usage.length,
    2000,
  );
  assert.equal(localizedField(locales, "name", "zh-CN", "fallback"), "中文");
  assert.equal(localizedField(locales, "name", "fr", "fallback"), "fallback");
});

test("plugin metadata localizes in manifests, the market index, and installed plugin lists", async () => {
  const validated = validatePluginManifest(
    {
      id: "test.i18n",
      name: "基础名称",
      version: "1.0.0",
      description: "基础描述",
      locales: {
        en: { name: "English name", description: "English description", usage: "English usage" },
        "zh-CN": { name: "中文名称" },
      },
      apiVersion: 1,
      main: "index.mjs",
    },
    { appVersion: "0.1.0" },
  );
  assert.deepEqual(validated.errors, []);
  assert.deepEqual(validated.manifest.locales.en, {
    name: "English name",
    description: "English description",
    usage: "English usage",
  });

  const index = normalizeMarketIndex(
    {
      version: 1,
      plugins: [
        marketEntry({
          locales: {
            en: {
              name: "English market name",
              description: "English market description",
              usage: "English market usage",
            },
          },
        }),
      ],
    },
    "https://example.test/index.json",
  );
  assert.equal(index.plugins[0].locales.en.name, "English market name");
  assert.equal(index.plugins[0].locales.en.usage, "English market usage");

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-i18n-"));
  writePlugin(join(stateDir, "plugins"), "i18n", {
    id: "test.i18n",
    name: "基础名称",
    version: "1.0.0",
    description: "基础描述",
    locales: {
      en: { name: "English name", description: "English description" },
    },
    apiVersion: 1,
  });
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0",
    locale: "en",
  });
  manager.load();
  await manager.waitReady();
  assert.equal(manager.list()[0].name, "English name");
  assert.equal(manager.list()[0].description, "English description");

  await manager.setLocale("zh-CN");
  assert.equal(manager.list()[0].name, "基础名称");
  assert.equal(manager.list()[0].description, "基础描述");
  manager.dispose();
});

test("the plugin market returns localized names, descriptions, usage, and changelogs with base fallback", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-market-i18n-"));
  const entries = [
    marketEntry({
      id: "test.localized",
      locales: {
        en: {
          name: "English market name",
          description: "English market description",
          usage: "English usage",
          changelog: "English changelog",
        },
        "zh-CN": { name: "中文市场名称" },
      },
    }),
  ];
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ version: 1, plugins: entries }),
    headers: { get: () => null },
  });
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0",
    locale: "en",
    fetchImpl,
  });
  let listed = await manager.listPluginMarket();
  assert.equal(listed.ok, true, listed.error);
  assert.equal(listed.plugins[0].name, "English market name");
  assert.equal(listed.plugins[0].description, "English market description");
  assert.equal(listed.plugins[0].usage, "English usage");
  assert.equal(listed.plugins[0].changelog, "English changelog");

  await manager.setLocale("zh-CN");
  listed = await manager.listPluginMarket();
  assert.equal(listed.plugins[0].name, "中文市场名称");
  assert.equal(listed.plugins[0].description, "基础描述");
  assert.equal(listed.plugins[0].usage, "基础用法");
  assert.equal(listed.plugins[0].changelog, null);
  manager.dispose();
});

test("the plugin host exposes ctx.locale and refreshes contribution text after a locale switch", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-locale-"));
  writePlugin(
    join(stateDir, "plugins"),
    "locale",
    {
      id: "test.locale",
      name: "Locale",
      version: "1.0.0",
      apiVersion: 1,
    },
    `
      export default function activate(ctx) {
        ctx.panels.register({
          id: "main",
          title: ctx.locale.text({ en: "Details", "zh-CN": "详情" }),
          description: ctx.locale.current,
          render: () => ({
            title: ctx.locale.text({ en: "Panel title", "zh-CN": "面板标题" }),
            description: ctx.locale.t("English {name}", { name: ctx.locale.current }),
          }),
        });
      }
    `,
  );
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0",
    locale: "en",
  });
  manager.load();
  await manager.waitReady();
  await manager.setEnabled("test.locale", true);
  let plugin = manager.list().find((item) => item.id === "test.locale");
  assert.equal(plugin.status, "active");
  assert.equal(plugin.panels[0].title, "Details");
  assert.equal(plugin.panels[0].description, "en");
  let rendered = await manager.renderPanel("test.locale", "main", {});
  assert.equal(rendered.view.title, "Panel title");
  assert.equal(rendered.view.description, "English en");

  await manager.setLocale("zh-CN");
  plugin = manager.list().find((item) => item.id === "test.locale");
  assert.equal(plugin.panels[0].title, "详情");
  assert.equal(plugin.panels[0].description, "zh-CN");
  rendered = await manager.renderPanel("test.locale", "main", {});
  assert.equal(rendered.view.title, "面板标题");
  assert.equal(rendered.view.description, "English zh-CN");
  manager.dispose();
});
