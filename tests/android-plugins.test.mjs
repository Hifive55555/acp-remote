import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename, resolve } from "node:path";
import { PluginManager } from "../electron/lib/plugins.mjs";
import { cleanupDir, waitForChildExit } from "./helpers.mjs";

test("Android filters and runs a compatible market package in a Worker", async t => {
  const root = process.env.ACP_REMOTE_EXTENSIONS_DIR
    ? new URL(`file://${resolve(process.env.ACP_REMOTE_EXTENSIONS_DIR, "public")}/`)
    : new URL("../../acp-remote-extensions/public/", import.meta.url);
  if (!existsSync(new URL("index.json", root))) return t.skip("Android market fixture unavailable");
  const index = JSON.parse(readFileSync(new URL("index.json", root), "utf8"));
  const stateDir = mkdtempSync(join(tmpdir(), "android-plugins-"));
  const manager = new PluginManager({
    stateDir, android: true, appVersion: "0.1.0-beta.10",
    fetchImpl: async url => new Response(readFileSync(new URL(
      url.endsWith("index.json") ? "index.json" : "packages/" + basename(url), root))),
  });
  t.after(async () => {
    const hostExit = waitForChildExit(manager.child);
    manager.dispose();
    await hostExit;
    await cleanupDir(stateDir);
  });
  manager.load();
  await manager.waitReady();
  const list = await manager.listPluginMarket();
  assert.equal(list.ok, true, list.error);
  const compatible = index.plugins
    .filter(entry => entry.platforms?.includes("android") && entry.id.startsWith("official."))
    .map(entry => entry.id)
    .sort();
  assert.deepEqual(list.plugins.map(p => p.id).sort(), compatible);
  const themes = [
    "official.theme-common",
    "official.theme-codex",
    "official.theme-dsh",
    "official.theme-new-year",
    "official.theme-smartrouter",
  ];
  for (const theme of themes) assert.ok(list.plugins.some(p => p.id === theme), theme);
  assert.ok(list.plugins.some(p => p.id === "official.quota-commons"));
  assert.ok(!list.plugins.some(p => p.id === "official.smartrouter"));
  assert.ok(!list.plugins.some(p => p.id.startsWith("official.harness-")));
  assert.equal((await manager.installMarketPlugin("official.smartrouter")).ok, false);
  for (const theme of themes) {
    const installed = await manager.installMarketPlugin(theme);
    assert.equal(installed.ok, true, installed.error);
    assert.ok(manager.list().find(p => p.id === theme)?.themes?.length > 0, theme);
  }
  assert.ok(manager.child.threadId > 0);
  const quota = await manager.installMarketPlugin("official.quota-commons");
  assert.equal(quota.ok, true, quota.error);
  const quotaPlugin = manager.list().find(p => p.id === "official.quota-commons");
  assert.ok(quotaPlugin?.settings?.length > 0);
  assert.ok(quotaPlugin?.sidebar?.length > 0);
  assert.ok(quotaPlugin?.panels?.length > 0);
  assert.equal((await manager.setEnabled("official.theme-common", false)).ok, true);
  assert.equal((await manager.setEnabled("official.theme-common", true)).ok, true);
  assert.equal((await manager.removePlugin("official.theme-common", { confirm: () => true })).ok, true);
});
