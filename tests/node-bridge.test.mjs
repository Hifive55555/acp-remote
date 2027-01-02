import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarness } from "./helpers.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const hostScript = join(here, "..", "host", "host.mjs");
const agentScript = join(here, "node-bridge-acp-agent.mjs");

test("node bridge exposes remote capability tools and routes invocation RPCs", { timeout: 20_000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), "acp-node-bridge-test-"));
  const workspace = join(home, "workspace");
  mkdirSync(workspace, { recursive: true });
  writeMockHarness(home, {
    id: "node-bridge-test",
    kind: "node-bridge-test",
    name: "Node Bridge Test",
    command: process.execPath,
    args: [agentScript],
    versionArgs: ["--version"],
  });
  const proc = spawn(process.execPath, [hostScript], {
    env: { ...process.env, HOME: home, USERPROFILE: home, ACP_REMOTE_LOCALE: "zh-CN" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map();
  let nextId = 1;
  const send = (message) => proc.stdin.write(`${JSON.stringify(message)}\n`);
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });
  const rl = createInterface({ input: proc.stdout });
  let agentText = "";
  rl.on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.type === "rpc") {
      if (message.method === "bridge.nodeList") {
        send({ type: "rpc", id: message.id, result: { nodes: [{
          id: "p_1234567890abcdef",
          name: "Windows B",
          platform: "win32",
          enabled: true,
          capabilities: [{ pluginId: "core.windows-node", id: "terminal", kind: "terminal.shell" }],
        }] } });
      } else if (message.method === "bridge.nodeInvoke") {
        send({ type: "rpc", id: message.id, result: { exitCode: 0, stdout: "node-ok\n", stderr: "" } });
      }
      return;
    }
    if (message.id !== undefined && !message.method) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(message.error.message));
      else entry.resolve(message.result);
      return;
    }
    if (message.method === "session.event" && message.params?.update?.sessionUpdate === "agent_message_chunk") {
      agentText += message.params.update.content?.text || "";
    }
  });
  try {
    const created = await request("session.create", {
      harnessId: "node-bridge-test",
      cwd: workspace,
      clientBridge: false,
      nodeBridge: true,
    });
    assert.deepEqual(created.bridge.tools, ["execution_node_list", "execution_node_shell", "execution_node_read_file", "execution_node_write_file", "execution_node_render"]);
    const turn = await request("session.prompt", { sessionId: created.sessionId, text: "use B" });
    assert.equal(turn.stopReason, "end_turn");
    assert.match(agentText, /tools:execution_node_list,execution_node_shell,execution_node_read_file,execution_node_write_file,execution_node_render/);
    assert.match(agentText, /Windows B/);
    assert.match(agentText, /node-ok/);
  } finally {
    proc.kill("SIGTERM");
  }
});
