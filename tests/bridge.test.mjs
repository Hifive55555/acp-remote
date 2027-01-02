// Tests for the "computer A" bridge: the remote harness gets MCP tools that
// execute on the desktop client inside the conversation's local workspace.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { handleBridgeRpc } from "../electron/lib/bridge-a.mjs";
import { writeMockHarness } from "./helpers.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const hostScript = join(here, "..", "host", "host.mjs");
const agentScript = join(here, "bridge-acp-agent.mjs");

function makeHome() {
  const root = mkdtempSync(join(tmpdir(), "acp-bridge-test-"));
  const home = join(root, "home");
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  // Bridge tests spawn the Host directly, so register the mock Harness in the
  // Host's plugin-Harness registry (the only discovery source).
  writeMockHarness(home, {
    id: "bridge-test",
    kind: "bridge-test",
    name: "Bridge Test Agent",
    command: process.execPath,
    args: [agentScript],
    versionArgs: ["--version"],
  });
  writeFileSync(join(root, "outside.txt"), "secret\n");
  return { root, home, workspace };
}

test("host bridge executes A tools inside the client workspace", async () => {
  const { root, home, workspace } = makeHome();
  const proc = spawn(process.execPath, [hostScript], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map();
  let nextId = 1;
  const send = (msg) => proc.stdin.write(JSON.stringify(msg) + "\n");
  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  const rl = createInterface({ input: proc.stdout });
  let agentText = "";
  rl.on("line", async (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.type === "rpc") {
      try {
        const result = await handleBridgeRpc(msg.method, msg.params, () => workspace);
        send({ type: "rpc", id: msg.id, result });
      } catch (error) {
        send({ type: "rpc", id: msg.id, error: { message: error.message } });
      }
      return;
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message));
        else entry.resolve(msg.result);
      }
      return;
    }
    if (msg.method === "session.event") {
      const u = msg.params?.update;
      if (u?.sessionUpdate === "agent_message_chunk") agentText += u.content?.text || "";
    }
  });
  proc.stderr.on("data", () => {});

  try {
    const created = await request("session.create", { harnessId: "bridge-test", cwd: workspace });
    assert.ok(created.bridge?.id, "session.create should report a bridge");
    assert.deepEqual(created.bridge.tools, ["local_shell", "local_read_file", "local_write_file", "local_list_dir"]);

    const turn = await request("session.prompt", { sessionId: created.sessionId, text: "run bridge tools" });
    assert.equal(turn.stopReason, "end_turn");

    // Wait for the text event.
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !existsSync(join(workspace, "written-by-agent.txt"))) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(readFileSync(join(workspace, "written-by-agent.txt"), "utf8"), "hello A\n");
    assert.equal(existsSync(join(root, "outside.txt")), true);
    assert.match(agentText, /tools:local_shell,local_read_file,local_write_file,local_list_dir/);
    assert.match(agentText, /from-A:/);
    assert.match(agentText, /escape:.*error:.*超出工作区/);
  } finally {
    proc.kill("SIGTERM");
  }
});

test("A bridge file tools reject paths outside the workspace", async () => {
  const { workspace } = makeHome();
  const workspaceForBridge = () => workspace;
  await assert.rejects(
    handleBridgeRpc("bridge.readFile", { bridgeId: "x", path: "../outside.txt" }, workspaceForBridge),
    /超出工作区/,
  );
  await assert.rejects(
    handleBridgeRpc("bridge.writeFile", { bridgeId: "x", path: "../escaped.txt", content: "x" }, workspaceForBridge),
    /超出工作区/,
  );
  const listed = await handleBridgeRpc("bridge.listDir", { bridgeId: "x", path: "." }, workspaceForBridge);
  assert.match(listed.text, /空目录/);
  const shell = await handleBridgeRpc(
    "bridge.shell",
    { bridgeId: "x", command: 'node -e "console.log(process.cwd())"', timeoutMs: 10000 },
    workspaceForBridge,
  );
  assert.match(shell.text, /exit: 0/);
  const resolvedWorkspace = realpathSync.native ? realpathSync.native(workspace) : realpathSync(workspace);
  const expected = process.platform === "win32" ? resolvedWorkspace.toLowerCase() : resolvedWorkspace;
  const actual = process.platform === "win32" ? shell.text.toLowerCase() : shell.text;
  assert.ok(actual.includes(expected), `shell ran in the workspace: ${shell.text}`);
});
