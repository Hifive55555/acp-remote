import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Controller } from "../electron/lib/controller.mjs";
import { writeMockHarnessPlugin } from "./helpers.mjs";

const enabled = process.env.ACP_REMOTE_WINDOWS_NODE_E2E === "1";
const NODE_ID = process.env.ACP_REMOTE_WINDOWS_NODE_ID || "p_6388d9b81e03ab13";
const NODE_PUBLIC_KEY = process.env.ACP_REMOTE_WINDOWS_NODE_PUBLIC_KEY ||
  "MCowBQYDK2VwAyEAVhg35rhfeGXxTJc9DEnmP0SjbiP9FtPlKh4ZKtPGFM8=";

test("Controller routes a local conversation through a signed Windows node capability", {
  skip: !enabled,
  timeout: 60_000,
}, async () => {
  const pluginRoot = writeMockHarnessPlugin({ id: "official.mock" });
  const sshPlugin = join(pluginRoot, "ssh-node");
  cpSync(join(process.cwd(), "official-plugins/official.ssh-node-transport"), sshPlugin, { recursive: true });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-controller-windows-node-"));
  let controller = null;
  try {
    const config = {
      nodes: [{
        name: process.env.ACP_REMOTE_WINDOWS_NODE_NAME || "Windows node",
        nodeId: NODE_ID,
        expectedPublicKey: NODE_PUBLIC_KEY,
        host: process.env.ACP_REMOTE_WINDOWS_NODE_HOST,
        user: process.env.ACP_REMOTE_WINDOWS_NODE_USER,
        port: Number(process.env.ACP_REMOTE_WINDOWS_NODE_PORT || 22),
        identityFile: process.env.ACP_REMOTE_WINDOWS_NODE_KEY || "",
        hostKeyAlias: process.env.ACP_REMOTE_WINDOWS_NODE_HOST_KEY_ALIAS || "",
        agentPath: process.env.ACP_REMOTE_WINDOWS_NODE_AGENT,
        statePath: process.env.ACP_REMOTE_WINDOWS_NODE_STATE,
        workspace: process.env.ACP_REMOTE_WINDOWS_NODE_WORKSPACE,
        allowUnsigned: false,
      }],
    };
    mkdirSync(join(stateDir, "plugin-data"), { recursive: true });
    writeFileSync(
      join(stateDir, "plugin-data", "official.ssh-node-transport.json"),
      JSON.stringify({ version: 1, values: { config } }),
      { mode: 0o600 },
    );
    writeFileSync(
      join(stateDir, "plugins.json"),
      JSON.stringify({ version: 1, enabled: { "official.ssh-node-transport": true, "official.mock": true } }),
      { mode: 0o600 },
    );
    controller = new Controller({
      statePath: join(stateDir, "state.json"),
      officialPluginsDir: pluginRoot,
      hostScriptPath: join(process.cwd(), "host/host.mjs"),
      transportHostScriptPath: join(process.cwd(), "electron/lib/node-network/transport-host.mjs"),
      appVersion: "0.1.0-beta.13",
      locale: "zh-CN",
    });
    controller.load();
    await controller.pluginManager.waitReady();
    await controller.syncPluginHarnesses();
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !controller.network.nodes().some((node) => node.id === NODE_ID)) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(controller.network.nodes().some((node) => node.id === NODE_ID));
    const connected = await controller.connectProfile({ mode: "local" });
    const harness = connected.info.harnesses.find((entry) => entry.id === "official.mock");
    assert.ok(harness);
    const created = await controller.createConversation({
      harnessId: harness.id,
      profileId: "localhost",
      localWorkspace: mkdtempSync(join(tmpdir(), "acp-node-conversation-")),
    });
    assert.equal(created.ok, true, created.error);
    const conversation = controller.findConversation(created.id);
    const result = await controller.invokeNodeCapabilityForConversation(conversation, {
      nodeId: NODE_ID,
      capability: { pluginId: "core.windows-node", id: "storage", kind: "storage.workspace" },
      request: { op: "write", path: "controller-e2e.txt", content: "controller-ok" },
    });
    assert.equal(result.bytes, 13);
    assert.ok(conversation.networkSessionId);
    assert.ok(controller.network.requireSession(conversation.networkSessionId).binding?.slots);
  } finally {
    await controller?.dispose?.();
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(pluginRoot, { recursive: true, force: true });
  }
});
