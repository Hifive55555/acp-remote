import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startSshd, writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

test("vertical: connect over SSH, run a remote mock harness, stream reply", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: true });

  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-ws-"));
  writeFileSync(join(localDir, "hello.txt"), "hello from local\n");
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());

  const connected = await controller.connectProfile({ ...sshd.profile, name: "loopback test" });
  assert.equal(connected.ok, true, connected.error);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  const mock = snapshot.connection.info.harnesses.find((h) => h.id === "mock");
  assert.ok(mock, "plugin-contributed mock harness is listed on the remote Host");
  assert.equal(mock.available, true);
  assert.equal(mock.source, "plugin", "the mock harness was synced from the plugin registry");
  assert.equal(mock.version, "0.1.0");

  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "test chat",
  });
  assert.equal(created.ok, true, created.error);
  const convId = created.id;

  assert.equal(
    existsSync(join(sshd.home, ".acp-remote", "workspaces", convId, "hello.txt")),
    false,
    "only-A sessions do not copy the workspace to B",
  );

  const sent = await controller.sendPrompt(convId, "hello");
  assert.equal(sent.ok, true, sent.error);

  let conv = await waitFor(() => {
    const c = controller.findConversation(convId);
    const hasReply =
      c?.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"));
    return c && c.status === "idle" && hasReply ? c : null;
  });
  conv = controller.findConversation(convId);
  assert.equal(conv.status, "idle", conv.error || conv.statusText);
  const text = conv.messages
    .filter((m) => m.role === "assistant")
    .flatMap((m) => (m.blocks || []).filter((b) => b.type === "text").map((b) => b.text))
    .join("");
  assert.match(text, /mock/i);
  assert.ok(
    conv.messages.some((m) =>
      m.role === "assistant" && (m.blocks || []).some((b) => b.type === "tool" && b.status === "completed"),
    ),
    "completed tool call is rendered",
  );

  // Closing the conversation removes the live session but keeps history.
  const deleted = await controller.deleteConversation(convId);
  assert.equal(deleted.ok, true);
  assert.equal(controller.getSnapshot().conversations.length, 0);
});

test("vertical: files on B with env B needs no sync and has no A bridge", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic" });

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-b-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  const connected = await controller.connectProfile({ ...sshd.profile, name: "loopback test" });
  assert.equal(connected.ok, true, connected.error);

  const remotePath = join(sshd.home, "files-on-b");
  const created = await controller.createConversation({
    harnessId: "mock",
    filesSide: "B",
    envAllow: "B",
    remoteWorkspace: remotePath,
    title: "files on B",
  });
  assert.equal(created.ok, true, created.error);
  const conv = controller.findConversation(created.id);
  assert.equal(conv.filesSide, "B");
  assert.equal(conv.envAllow, "B");
  assert.equal(conv.workspaceRemote, remotePath);
  assert.equal(conv.workspaceLocal, "");
  assert.ok(existsSync(remotePath), "host created the remote workspace directory");
  assert.equal(conv.status, "idle", conv.error || conv.statusText);

  const sent = await controller.sendPrompt(created.id, "hello");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && c.messages.some((m) => m.role === "assistant") ? c : null;
  });
});

test("vertical: env only A is rejected when the harness cannot hide native tools", { timeout: 60000, skip: process.platform === "win32" }, async (t) => {
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic" });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-a-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  const connected = await controller.connectProfile({ ...sshd.profile, name: "loopback test" });
  assert.equal(connected.ok, true, connected.error);
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-ws-a-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "only A",
  });
  assert.equal(created.ok, false);
  assert.match(created.error, /仅 A 环境/);
});

test("vertical: env only A with a capable harness mounts the A bridge and does not sync", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: true });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-a2-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  const connected = await controller.connectProfile({ ...sshd.profile, name: "loopback test" });
  assert.equal(connected.ok, true, connected.error);
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-ws-a2-"));
  writeFileSync(join(localDir, "local-only.txt"), "stays on A\n");
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "only A ok",
  });
  assert.equal(created.ok, true, created.error);
  const conv = controller.findConversation(created.id);
  assert.equal(conv.filesSide, "A");
  assert.equal(conv.envAllow, "A");
  assert.equal(conv.status, "idle", conv.error || conv.statusText);
  assert.equal(
    existsSync(join(sshd.home, ".acp-remote", "workspaces", created.id, "local-only.txt")),
    false,
    "no workspace copy on B when only A env is allowed",
  );
});

test("vertical: reconnect clears paused status and the next message resumes", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: true });
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-ws-reconnect-"));
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-reconnect-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());

  const connected = await controller.connectProfile({ ...sshd.profile, name: "reconnect test" });
  assert.equal(connected.ok, true, connected.error);
  const snapshot = controller.getSnapshot();
  const profile = snapshot.profiles.find((p) => p.id === snapshot.activeProfileId);
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "reconnect chat",
  });
  assert.equal(created.ok, true, created.error);
  const convId = created.id;

  const first = await controller.sendPrompt(convId, "before disconnect");
  assert.equal(first.ok, true, first.error);
  await waitFor(() => {
    const c = controller.findConversation(convId);
    const replies = (c?.messages || []).filter(
      (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"),
    );
    return c && c.status === "idle" && replies.length === 1 ? c : null;
  });
  assert.ok(controller.findConversation(convId).nativeSessionId, "conversation has a native session id");

  // Simulate the SSH/Host connection dropping.
  controller.connectionFor(profile.id).agent.stop();
  assert.equal(controller.getSnapshot().connection.status, "offline");
  assert.equal(controller.findConversation(convId).status, "disconnected");

  // Same profile id: mirrors the UI "重试" (reconnect) button.
  const reconnected = await controller.connectProfile(profile);
  assert.equal(reconnected.ok, true, reconnected.error);
  assert.equal(controller.getSnapshot().connection.status, "online");
  assert.equal(
    controller.findConversation(convId).status,
    "idle",
    "reconnect clears the stale paused/disconnected marker",
  );

  // Sending after reconnect must work; the controller resumes the native
  // session (or transparently creates a new one when resume fails).
  const second = await controller.sendPrompt(convId, "after reconnect");
  assert.equal(second.ok, true, second.error);
  const conv = await waitFor(() => {
    const c = controller.findConversation(convId);
    const replies = (c?.messages || []).filter(
      (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"),
    );
    return c && c.status === "idle" && replies.length === 2 ? c : null;
  });
  assert.equal(conv.status, "idle", conv.error || conv.statusText);
});
