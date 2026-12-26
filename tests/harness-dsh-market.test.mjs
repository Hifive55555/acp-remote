// End-to-end test for the official DSH Harness plugin: the plugin is no longer
// builtin and is installed from the built acp-remote-extensions market, which
// stays in an independent repository. When that market build is unavailable
// the test skips cleanly (same pattern as tests/smartrouter.test.mjs).

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Controller } from "../electron/lib/controller.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "host/host.mjs");
const pluginHostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");

/**
 * Resolve a built market whose index actually contains official.harness-dsh.
 * Candidate order: explicit env overrides, the sibling extensions checkout and
 * the migration worktree used while the DSH plugin is being developed.
 */
function resolveMarketDir() {
  const candidates = [
    process.env.ACP_REMOTE_DSH_MARKET_DIR,
    process.env.ACP_REMOTE_EXTENSIONS_MARKET_DIR,
    join(repoRoot, "..", "acp-remote-extensions", "public"),
    join(repoRoot, "..", "acp-remote-extensions-harness", "public"),
  ].filter(Boolean);
  for (const candidate of candidates) {
    const dir = resolve(candidate);
    const indexFile = join(dir, "index.json");
    if (!existsSync(indexFile)) continue;
    try {
      const parsed = JSON.parse(readFileSync(indexFile, "utf8"));
      const plugins = Array.isArray(parsed) ? parsed : parsed?.plugins;
      if (Array.isArray(plugins) && plugins.some((entry) => entry?.id === "official.harness-dsh")) return dir;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

async function startMarketServer(marketDir, t) {
  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const target = join(marketDir, decodeURIComponent(url.pathname).replace(/^\/+/, ""));
    if (!target.startsWith(marketDir) || !existsSync(target) || !statSync(target).isFile()) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "Content-Type": target.endsWith(".json") ? "application/json" : "application/octet-stream",
    });
    res.end(readFileSync(target));
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
  const address = server.address();
  return `http://127.0.0.1:${address.port}/index.json`;
}

const marketDir = resolveMarketDir();

test("official.harness-dsh installs from the built market and exposes a plugin dsh harness on the local Host", {
  timeout: 120000,
}, async (t) => {
  if (!marketDir) return t.skip("built acp-remote-extensions market with official.harness-dsh not found");

  const home = mkdtempSync(join(tmpdir(), "acp-remote-dsh-market-home-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
  });

  const marketUrl = await startMarketServer(marketDir, t);
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-dsh-market-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    pluginMarketUrl: marketUrl,
    appVersion: "0.1.0-beta.2",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const listed = await controller.listPluginMarket();
  assert.equal(listed.ok, true, listed.error);
  const entry = listed.plugins.find((item) => item.id === "official.harness-dsh");
  assert.ok(entry, "market index includes official.harness-dsh");
  assert.equal(entry.version, "0.1.0");
  assert.equal(entry.installed, false);
  assert.equal(entry.compatible, true, entry.incompatibleReason || "");
  assert.equal(entry.incompatibleReason, null);

  const installed = await controller.installPluginFromMarket("official.harness-dsh");
  assert.equal(installed.ok, true, installed.error);
  assert.equal(installed.installed, true);
  assert.equal(installed.version, entry.version);

  const plugin = controller.getSnapshot().plugins.find((item) => item.id === "official.harness-dsh");
  assert.ok(plugin, "installed plugin is listed");
  assert.equal(plugin.status, "active", plugin.error || "");
  assert.equal(plugin.enabled, true);
  assert.deepEqual(plugin.harnessErrors, []);
  assert.deepEqual(plugin.harnesses, [
    { id: "dsh", kind: "dsh", name: "DeepSeek Harness", supportsOnlyA: true, adapter: false },
  ]);

  const contributions = controller.pluginManager.harnessContributions();
  assert.deepEqual(contributions.errors, []);
  assert.equal(contributions.items.length, 1);
  assert.equal(contributions.items[0].pluginId, "official.harness-dsh");
  assert.deepEqual(contributions.items[0].harness, {
    id: "dsh",
    kind: "dsh",
    name: "DeepSeek Harness",
    description: "DeepSeek Harness 官方 ACP 适配（dsh --profile acp）",
    command: "dsh",
    args: ["--profile", "acp"],
    versionArgs: ["--version"],
    supportsOnlyA: true,
    onlyA: { args: ["--patch", "$HOME/.acp-remote/patches/only-a.yml"] },
  });
  assert.deepEqual(contributions.items[0].files, []);

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  assert.equal(snapshot.connection.harnessSyncError, null);
  const listedDsh = snapshot.connection.info.harnesses.find((harness) => harness.id === "dsh");
  assert.ok(listedDsh, "local Host lists the plugin-contributed dsh harness");
  assert.equal(listedDsh.source, "plugin");
  assert.equal(listedDsh.pluginId, "official.harness-dsh");
  assert.equal(listedDsh.kind, "dsh");
  assert.equal(listedDsh.name, "DeepSeek Harness");
  assert.equal(listedDsh.supportsOnlyA, true);
  assert.deepEqual(listedDsh.args, ["--profile", "acp"]);
  assert.equal(typeof listedDsh.available, "boolean");
  if (!listedDsh.available) assert.match(listedDsh.error, /未找到命令 dsh/);
  assert.equal(listedDsh.onlyA, undefined, "public snapshot hides the onlyA strategy");
  assert.equal(listedDsh.env, undefined, "public snapshot hides harness env");

  const registry = JSON.parse(readFileSync(join(home, ".acp-remote", "plugin-harnesses.json"), "utf8"));
  assert.equal(registry.harnesses.length, 1);
  assert.equal(registry.harnesses[0].pluginId, "official.harness-dsh");
  assert.deepEqual(registry.harnesses[0].harness.onlyA.args, ["--patch", "$HOME/.acp-remote/patches/only-a.yml"]);

  const afterInstall = await controller.listPluginMarket();
  assert.equal(afterInstall.ok, true, afterInstall.error);
  const installedEntry = afterInstall.plugins.find((item) => item.id === "official.harness-dsh");
  assert.equal(installedEntry.installed, true);
  assert.equal(installedEntry.enabled, true);
  assert.equal(installedEntry.installedVersion, "0.1.0");
});

test("official.harness-dsh is reported incompatible to an appVersion below 0.1.0-beta.2", async (t) => {
  if (!marketDir) return t.skip("built acp-remote-extensions market with official.harness-dsh not found");

  const marketUrl = await startMarketServer(marketDir, t);
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-dsh-market-legacy-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    pluginMarketUrl: marketUrl,
    appVersion: "0.1.0-beta.1",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const listed = await controller.listPluginMarket();
  assert.equal(listed.ok, true, listed.error);
  const entry = listed.plugins.find((item) => item.id === "official.harness-dsh");
  assert.ok(entry, "market index includes official.harness-dsh");
  assert.equal(entry.compatible, false, "beta.1 cannot install a plugin requiring >=0.1.0-beta.2");
  assert.match(entry.incompatibleReason, />=0\.1\.0-beta\.2/);
  assert.match(entry.incompatibleReason, /0\.1\.0-beta\.1/);

  const installed = await controller.installPluginFromMarket("official.harness-dsh");
  assert.equal(installed.ok, false);
  assert.match(installed.error, /需要 ACP Remote >=0\.1\.0-beta\.2|0\.1\.0-beta\.1/);
  assert.equal(
    controller.getSnapshot().plugins.some((plugin) => plugin.id === "official.harness-dsh"),
    false,
    "an incompatible plugin is not installed",
  );
});
