import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeMarketIndex } from "../electron/lib/plugin-market.mjs";
import { PluginManager } from "../electron/lib/plugins.mjs";

const INDEX_URL = "https://example.test/index.json";

function marketEntry(overrides = {}) {
  return {
    id: "test.plugin",
    name: "Test Plugin",
    version: "1.0.0",
    description: "test plugin",
    apiVersion: 1,
    permissions: [],
    download: {
      url: "https://example.test/packages/test.plugin-1.0.0.tar.gz",
      sha256: "a".repeat(64),
      size: 1,
    },
    ...overrides,
  };
}

function normalize(entries) {
  return normalizeMarketIndex(
    { version: 1, updatedAt: "2026-01-01T00:00:00.000Z", plugins: entries },
    INDEX_URL,
  );
}

test("plugin market metadata: normalizes valid categories and tags", () => {
  const index = normalize([
    marketEntry({
      category: "  harness ",
      tags: ["#Codex", "  Open   AI  ", "# 中文  标签 "],
    }),
  ]);
  assert.equal(index.plugins.length, 1);
  assert.equal(index.plugins[0].category, "harness");
  assert.deepEqual(index.plugins[0].tags, ["codex", "open ai", "中文 标签"]);
  assert.deepEqual(index.warnings, []);
});

test("plugin market metadata: older indexes without metadata stay compatible", () => {
  const index = normalize([marketEntry()]);
  assert.equal(index.plugins.length, 1);
  assert.equal(index.plugins[0].category, "other");
  assert.deepEqual(index.plugins[0].tags, []);
  assert.deepEqual(index.warnings, []);
});

test("plugin market metadata: unknown categories degrade without dropping plugins", () => {
  const index = normalize([
    marketEntry({ id: "test.unknown", category: "tools" }),
    marketEntry({ id: "test.upper", category: "HARNESS" }),
    marketEntry({ id: "test.number", category: 42 }),
    marketEntry({ id: "test.empty", category: "  " }),
  ]);
  assert.equal(index.plugins.length, 4);
  for (const plugin of index.plugins) assert.equal(plugin.category, "other");
  assert.equal(index.warnings.length, 2);
  assert.match(index.warnings[0], /test\.unknown/);
  assert.match(index.warnings[1], /test\.upper/);
});

test("plugin market metadata: tags drop bad entries, dedupe, and cap at six", () => {
  const index = normalize([
    marketEntry({
      tags: [
        "One",
        "one",
        42,
        "",
        "  #Two  ",
        "three four",
        "x".repeat(25),
        "四",
        "五",
        "六",
        "七",
      ],
    }),
  ]);
  assert.equal(index.plugins.length, 1);
  assert.deepEqual(index.plugins[0].tags, ["one", "two", "three four", "四", "五", "六"]);
  assert.equal(index.warnings.length, 1);
  assert.match(index.warnings[0], /test\.plugin/);
});

test("plugin market metadata: absent or non-array tags become an empty list", () => {
  for (const tags of [undefined, null, "codex", { name: "codex" }]) {
    const index = normalize([marketEntry({ tags })]);
    assert.equal(index.plugins.length, 1);
    assert.deepEqual(index.plugins[0].tags, []);
    assert.deepEqual(index.warnings, []);
  }
});

test("plugin market metadata: platforms are validated, normalized, and exposed", () => {
  const index = normalize([
    marketEntry({
      id: "test.android",
      platforms: [" Android ", "desktop", "android", "ios", 42],
    }),
    marketEntry({ id: "test.legacy" }),
    marketEntry({ id: "test.invalid", platforms: "android" }),
  ]);
  assert.equal(index.plugins.length, 3);
  assert.deepEqual(index.plugins.find(p => p.id === "test.android").platforms, ["android", "desktop"]);
  assert.equal(index.plugins.find(p => p.id === "test.legacy").platforms, undefined);
  assert.equal(index.plugins.find(p => p.id === "test.invalid").platforms, undefined);
  assert.equal(index.warnings.length, 2);
});

test("plugin market metadata: listPluginMarket passes normalized metadata through", async () => {
  const indexDocument = {
    version: 1,
    plugins: [
      marketEntry({
        id: "test.integration",
        category: "integrations",
        tags: ["#Gateway", "  Multi   Model "],
      }),
    ],
  };
  const manager = new PluginManager({
    stateDir: mkdtempSync(join(tmpdir(), "acp-remote-market-metadata-")),
    appVersion: "0.1.0-beta.5",
    marketUrl: INDEX_URL,
    fetchImpl: async () => ({
      ok: true,
      json: async () => indexDocument,
    }),
  });
  const listed = await manager.listPluginMarket();
  assert.equal(listed.ok, true, listed.error);
  assert.equal(listed.plugins.length, 1);
  assert.equal(listed.plugins[0].category, "integrations");
  assert.deepEqual(listed.plugins[0].tags, ["gateway", "multi model"]);
});

test("plugin manager exposes manifest category and tags on installed plugins", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-installed-metadata-"));
  const pluginDir = join(stateDir, "plugins", "test.theme");
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, "plugin.json"),
    JSON.stringify({
      id: "test.theme",
      name: "Test Theme",
      version: "1.0.0",
      description: "A test theme",
      apiVersion: 1,
      main: "index.mjs",
      category: "appearance",
      tags: ["#Festival", "Dark"],
    }),
  );
  writeFileSync(join(pluginDir, "index.mjs"), "export default function activate() {}\n");

  const localDir = join(stateDir, "plugins", "test.local");
  mkdirSync(localDir, { recursive: true });
  writeFileSync(
    join(localDir, "plugin.json"),
    JSON.stringify({
      id: "test.local",
      name: "Test Local",
      version: "0.1.0",
      apiVersion: 1,
      main: "index.mjs",
    }),
  );
  writeFileSync(join(localDir, "index.mjs"), "export default function activate() {}\n");

  const manager = new PluginManager({ stateDir, appVersion: "0.1.0-beta.6" });
  manager.scan();
  const listed = new Map(manager.list().map((plugin) => [plugin.id, plugin]));
  assert.equal(listed.get("test.theme").category, "appearance");
  assert.deepEqual(listed.get("test.theme").tags, ["festival", "dark"]);
  assert.equal(listed.get("test.local").category, undefined);
  assert.deepEqual(listed.get("test.local").tags, []);
  manager.dispose();
});

test("withdrawn versions cannot be installed even if still listed in the catalog", async t => {
  const entry = marketEntry({ usage: "Open settings" });
  const revoked = [null, {}, { id: entry.id, version: entry.version, sha256: entry.download.sha256 }];
  const manager = new PluginManager({
    stateDir: join(tmpdir(), "acp-withdrawn-metadata"),
    marketUrl: INDEX_URL,
    fetchImpl: async () => Response.json({ version: 2, plugins: [entry], revoked }),
  });
  t.after(() => manager.dispose());
  const result = await manager.listPluginMarket();
  assert.equal(result.ok, true, result.error);
  assert.equal(result.plugins[0].usage, entry.usage);
  assert.equal(result.plugins[0].compatible, false);
  let prompted = false;
  const install = await manager.installMarketPlugin(entry.id, { confirm: () => { prompted = true; return false; } });
  assert.equal(install.ok, false);
  assert.equal(install.error, result.plugins[0].incompatibleReason);
  assert.equal(prompted, false);
});
