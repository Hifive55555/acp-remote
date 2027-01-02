// Manual cross-machine validation (Windows client -> Linux server B).
// Not part of the automated test suite; run from the project root.
// Usage: node scripts/win-remote-e2e.mjs <host> <port> <identityFile> <knownHostsFile>

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Controller } from "../electron/lib/controller.mjs";

const [host, port, identityFile, knownHostsFile] = process.argv.slice(2);
assert.ok(host && port && identityFile, "usage: node scripts/win-remote-e2e.mjs <host> <port> <identityFile> [knownHostsFile]");

async function waitFor(fn, { timeoutMs = 60000, intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

const stateDir = mkdtempSync(join(tmpdir(), "acp-win-remote-state-"));
const controller = new Controller({
  statePath: join(stateDir, "state.json"),
  hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
});
controller.load();
const cleanup = () => controller.dispose();
process.on("exit", cleanup);

const connected = await controller.connectProfile({
  mode: "manual",
  host,
  port: Number(port),
  user: process.env.ACP_REMOTE_SSH_USER || userInfo().username,
  identityFile,
  knownHostsFile: knownHostsFile || undefined,
  name: "remote-linux",
});
assert.equal(connected.ok, true, connected.error);

const snap = controller.getSnapshot();
console.log("clientCapabilities:", JSON.stringify(snap.connection.clientCapabilities));
console.log("host:", JSON.stringify({
  protocol: snap.connection.info.protocol,
  capabilities: snap.connection.info.capabilities,
  platform: snap.connection.info.platform,
  hostVersion: snap.connection.info.hostVersion,
}));
assert.equal(snap.connection.info.protocol, 2);
assert.equal(snap.connection.info.capabilities.localExec.shell, "bash");
assert.equal(snap.connection.clientCapabilities.platform, "win32");
assert.equal(snap.connection.clientCapabilities.mount, false);
console.log("harnesses:", snap.connection.info.harnesses.map((h) => `${h.id}:${h.available}:${h.version}`).join(" "));

// 1) Files on B, env B: plain remote conversation.
const created = await controller.createConversation({
  harnessId: "mock",
  filesSide: "B",
  envAllow: "B",
  title: "files on B",
});
assert.equal(created.ok, true, created.error);
const sent = await controller.sendPrompt(created.id, "hello");
assert.equal(sent.ok, true, sent.error);
const reply = await waitFor(() => {
  const c = controller.findConversation(created.id);
  const assistant = (c?.messages || []).find(
    (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"),
  );
  return assistant && c.status === "idle" ? assistant : null;
});
const replyText = reply.blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
assert.match(replyText, /from mock ACP agent\./);
console.log("files-on-B conversation OK");

// 2) Shared mount must be refused on a Windows client.
const winWorkspace = mkdtempSync(join(tmpdir(), "acp-win-ws-"));
const blocked = await controller.createConversation({
  harnessId: "mock",
  filesSide: "A",
  envAllow: "AB",
  localWorkspace: winWorkspace,
  title: "shared",
});
assert.equal(blocked.ok, false);
assert.match(blocked.error, /Windows 客户端暂不支持/);
console.log("shared mount refusal OK:", blocked.error);

// 3) Only-A with the bridge harness: A tools run on Windows via PowerShell.
const createdA = await controller.createConversation({
  harnessId: "bridge-test",
  filesSide: "A",
  envAllow: "A",
  localWorkspace: winWorkspace,
  title: "only A",
});
assert.equal(createdA.ok, true, createdA.error);
const sentA = await controller.sendPrompt(createdA.id, "run bridge tools");
assert.equal(sentA.ok, true, sentA.error);
const replyA = await waitFor(() => {
  const c = controller.findConversation(createdA.id);
  const assistant = (c?.messages || []).find(
    (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"),
  );
  return assistant && c.status === "idle" ? assistant : null;
});
const textA = replyA.blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
console.log("bridge reply:", textA);
assert.match(textA, /tools:local_shell,local_read_file,local_write_file,local_list_dir/);
assert.match(textA, /from-A:/);
assert.match(textA, new RegExp(winWorkspace.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
assert.match(textA, /escape:.*超出工作区/);
assert.equal(readFileSync(join(winWorkspace, "written-by-agent.txt"), "utf8"), "hello A\n");
assert.equal(existsSync(join(winWorkspace, "..", "written-by-agent.txt")), false);
console.log("only-A bridge conversation OK");

console.log("WINDOWS REMOTE E2E PASSED");
process.exit(0);
