import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { PluginManager } from "../electron/lib/plugins.mjs";

test("Android filters and runs a compatible market package in a Worker", async t => {
  const root = new URL("../../acp-remote-extensions/public/", import.meta.url);
  if (!existsSync(new URL("packages/official.theme-common-0.1.2.tar.gz", root))) return t.skip("Android market fixture unavailable");
  const stateDir = mkdtempSync(join(tmpdir(), "android-plugins-"));
  const manager = new PluginManager({
    stateDir, android: true, appVersion: "0.1.0-beta.10",
    fetchImpl: async url => new Response(readFileSync(new URL(
      url.endsWith("index.json") ? "index.json" : "packages/" + basename(url), root))),
  });
  t.after(() => { manager.dispose(); rmSync(stateDir, { recursive: true, force: true }); });
  manager.load();
  await manager.waitReady();
  const list = await manager.listPluginMarket();
  assert.equal(list.ok, true, list.error);
  const theme = "official.theme-common";
  assert.ok(list.plugins.some(p => p.id === theme));
  assert.ok(!list.plugins.some(p => p.id === "official.smartrouter"));
  assert.equal((await manager.installMarketPlugin("official.smartrouter")).ok, false);
  const installed = await manager.installMarketPlugin(theme);
  assert.equal(installed.ok, true, installed.error);
  assert.ok(manager.child.threadId > 0);
  assert.ok(manager.list().find(p => p.id === theme).themes.length > 0);
  assert.equal((await manager.setEnabled(theme, false)).ok, true);
  assert.equal((await manager.setEnabled(theme, true)).ok, true);
  assert.equal((await manager.removePlugin(theme, { confirm: () => true })).ok, true);
});
