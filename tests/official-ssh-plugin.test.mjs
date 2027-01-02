import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PluginManager } from "../electron/lib/plugins.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

test("bundled SSH node transport is discovered as an enabled official plugin", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-official-node-plugin-"));
  const manager = new PluginManager({
    stateDir,
    officialPluginsDir: join(repoRoot, "official-plugins"),
    hostScriptPath: join(repoRoot, "electron/lib/plugin-host.mjs"),
    appVersion: "0.1.0-beta.13",
    locale: "zh-CN",
  });
  t.after(() => manager.dispose());

  manager.load();
  await manager.waitReady();

  const plugin = manager.list().find((entry) => entry.id === "official.ssh-node-transport");
  assert.ok(plugin, "the bundled official plugin is present");
  assert.equal(plugin.source, "official");
  assert.equal(plugin.enabled, true);
  assert.equal(plugin.status, "active");
  const transport = manager.listTransportPlugins().find((entry) => entry.id === plugin.id);
  assert.ok(transport);
  assert.ok(
    transport.transportMainPath
      .replaceAll("\\", "/")
      .endsWith("official.ssh-node-transport/transport.mjs"),
  );
});
