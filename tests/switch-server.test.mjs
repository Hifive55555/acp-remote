import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startSshd, writeMockHarness } from "./helpers.mjs";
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

function renameMockHarness(home, name) {
  const file = join(home, ".acp-remote", "harnesses.json");
  const list = JSON.parse(readFileSync(file, "utf8"));
  list[0].name = name;
  writeFileSync(file, JSON.stringify(list, null, 2));
}

function writeOtherHarness(home) {
  const agent = fileURLToPath(new URL("./mock-acp-agent.mjs", import.meta.url));
  const list = [
    {
      id: "other",
      kind: "other",
      name: "Other Agent",
      command: process.execPath,
      args: [agent, "--scenario", "basic"],
      versionArgs: [agent, "--version"],
    },
  ];
  writeFileSync(join(home, ".acp-remote", "harnesses.json"), JSON.stringify(list, null, 2));
}

function makeController(stateDir) {
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
  });
  controller.load();
  return controller;
}

function assistantReplies(controller, id) {
  const c = controller.findConversation(id);
  return (c?.messages || []).filter(
    (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"),
  );
}

test("switching servers blocks a conversation when the new server lacks the harness type", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd1 = await startSshd();
  const sshd2 = await startSshd();
  t.after(() => {
    sshd1.stop();
    sshd2.stop();
  });
  writeMockHarness(sshd1.home, { scenario: "basic", supportsOnlyA: true });
  writeMockHarness(sshd2.home, { scenario: "basic", supportsOnlyA: true });
  // The second server does not have the "mock" harness type the conversation used.
  writeOtherHarness(sshd2.home);

  const controller = makeController(mkdtempSync(join(tmpdir(), "acp-remote-state-switch-")));
  t.after(() => controller.dispose());

  const connected1 = await controller.connectProfile({ ...sshd1.profile, name: "server one" });
  assert.equal(connected1.ok, true, connected1.error);
  const firstProfile = controller
    .getSnapshot()
    .profiles.find((p) => p.id === controller.getSnapshot().activeProfileId);
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-ws-switch-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "switch chat",
  });
  assert.equal(created.ok, true, created.error);

  const connected2 = await controller.connectProfile({ ...sshd2.profile, name: "server two" });
  assert.equal(connected2.ok, true, connected2.error);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.profileId !== firstProfile.id, true);
  const conv = snapshot.conversations.find((c) => c.id === created.id);
  assert.equal(conv.profileId, firstProfile.id, "the conversation stays on its original server");
  assert.match(conv.blockedReason || "", /相同类型/);
  assert.match(conv.blockedReason || "", /server two/);
  assert.match(conv.blockedReason || "", /Harness/);

  const blocked = await controller.sendPrompt(created.id, "hello on the new server");
  assert.equal(blocked.ok, false);
  assert.match(blocked.error || "", /相同类型/);
  assert.equal(controller.findConversation(created.id).messages.length, 0, "nothing was sent");

  // Switching back to the original server makes the conversation usable again.
  const reconnected = await controller.connectProfile(firstProfile);
  assert.equal(reconnected.ok, true, reconnected.error);
  assert.equal(
    controller.getSnapshot().conversations.find((c) => c.id === created.id).blockedReason,
    null,
  );
  const sent = await controller.sendPrompt(created.id, "hello again");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 1 ? c : null;
  });
});

test("switching servers moves a conversation when the harness type and storage model match", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd1 = await startSshd();
  const sshd2 = await startSshd();
  t.after(() => {
    sshd1.stop();
    sshd2.stop();
  });
  writeMockHarness(sshd1.home, { scenario: "basic", supportsOnlyA: true });
  writeMockHarness(sshd2.home, { scenario: "basic", supportsOnlyA: true });
  renameMockHarness(sshd2.home, "Mock Two");

  const controller = makeController(mkdtempSync(join(tmpdir(), "acp-remote-state-move-")));
  t.after(() => controller.dispose());
  const connected1 = await controller.connectProfile({ ...sshd1.profile, name: "server one" });
  assert.equal(connected1.ok, true, connected1.error);
  const firstProfile = controller
    .getSnapshot()
    .profiles.find((p) => p.id === controller.getSnapshot().activeProfileId);
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-ws-move-"));
  writeFileSync(join(localDir, "hello.txt"), "hello\n");
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "move chat",
  });
  assert.equal(created.ok, true, created.error);
  const sent1 = await controller.sendPrompt(created.id, "first");
  assert.equal(sent1.ok, true, sent1.error);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 1 ? c : null;
  });
  assert.ok(controller.findConversation(created.id).nativeSessionId);

  const connected2 = await controller.connectProfile({ ...sshd2.profile, name: "server two" });
  assert.equal(connected2.ok, true, connected2.error);
  const secondProfile = controller
    .getSnapshot()
    .profiles.find((p) => p.id === controller.getSnapshot().activeProfileId);
  let conv = controller.findConversation(created.id);
  assert.notEqual(secondProfile.id, firstProfile.id);
  assert.equal(conv.profileId, firstProfile.id, "switching the active server does not eagerly move the conversation");
  assert.ok(conv.nativeSessionId, "the old native session id stays with the old server");
  assert.equal(
    controller.getSnapshot().conversations.find((c) => c.id === created.id).blockedReason,
    null,
    "the conversation is still sendable: it will move lazily on send",
  );
  assert.equal(
    conv.messages.some((m) => m.role === "system" && /切换到/.test(m.text || "")),
    false,
    "no switch notice before a message is sent",
  );

  // Toggling the active server back and forth without sending anything must
  // leave the conversation and its transcript untouched.
  const back1 = await controller.connectProfile(firstProfile);
  assert.equal(back1.ok, true, back1.error);
  const forward2 = await controller.connectProfile(secondProfile);
  assert.equal(forward2.ok, true, forward2.error);
  const refreshed = await controller.refreshHarnesses();
  assert.equal(refreshed.ok, true, refreshed.error);
  conv = controller.findConversation(created.id);
  assert.equal(conv.profileId, firstProfile.id, "repeated server switches still do not move the conversation");
  assert.equal(
    conv.messages.some((m) => m.role === "system" && /切换到/.test(m.text || "")),
    false,
    "repeated server switches without sending add no switch notices",
  );

  const sent2 = await controller.sendPrompt(created.id, "second");
  assert.equal(sent2.ok, true, sent2.error);
  conv = controller.findConversation(created.id);
  assert.equal(conv.profileId, secondProfile.id, "sending the next message switches the host lazily");
  assert.equal(conv.local, false);
  assert.equal(conv.filesSide, "A", "storage model stays: workspace files on computer A");
  assert.equal(conv.envAllow, "A", "environment mode stays: only A");
  assert.equal(conv.workspaceLocal, localDir);
  assert.equal(conv.workspaceRemote, `${sshd2.home}/.acp-remote/workspaces/${created.id}`);
  assert.match(conv.harnessLabel, /^Mock Two/);
  assert.equal(
    controller.getSnapshot().conversations.find((c) => c.id === created.id).blockedReason,
    null,
  );
  assert.equal(
    conv.messages.filter((m) => m.role === "system" && /切换到/.test(m.text || "")).length,
    1,
    "the switch is announced exactly once, when the message is actually sent",
  );
  assert.ok(
    conv.messages.some((m) => m.role === "system" && /切换到/.test(m.text || "") && /server two/.test(m.text || "")),
    "the switch is announced in the transcript",
  );

  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 2 ? c : null;
  });
});

test("switching servers does not move a conversation whose workspace files live on the old server", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd1 = await startSshd();
  const sshd2 = await startSshd();
  t.after(() => {
    sshd1.stop();
    sshd2.stop();
  });
  writeMockHarness(sshd1.home, { scenario: "basic" });
  writeMockHarness(sshd2.home, { scenario: "basic" });

  const controller = makeController(mkdtempSync(join(tmpdir(), "acp-remote-state-bmove-")));
  t.after(() => controller.dispose());
  const connected1 = await controller.connectProfile({ ...sshd1.profile, name: "server one" });
  assert.equal(connected1.ok, true, connected1.error);
  const firstProfile = controller
    .getSnapshot()
    .profiles.find((p) => p.id === controller.getSnapshot().activeProfileId);
  const remotePath = join(sshd1.home, "files-on-old-server");
  const created = await controller.createConversation({
    harnessId: "mock",
    filesSide: "B",
    envAllow: "B",
    remoteWorkspace: remotePath,
    title: "files on B",
  });
  assert.equal(created.ok, true, created.error);

  const connected2 = await controller.connectProfile({ ...sshd2.profile, name: "server two" });
  assert.equal(connected2.ok, true, connected2.error);
  const conv = controller.getSnapshot().conversations.find((c) => c.id === created.id);
  assert.equal(conv.profileId, firstProfile.id, "server-side files stay bound to their server");
  assert.match(conv.blockedReason || "", /工作区文件保存在服务器/);
  assert.match(conv.blockedReason || "", /server one/);
  const blocked = await controller.sendPrompt(created.id, "hello");
  assert.equal(blocked.ok, false);
  assert.match(blocked.error || "", /工作区文件保存在服务器/);
  assert.equal(controller.findConversation(created.id).messages.length, 0, "nothing was sent");
});

test("a conversation whose harness disappeared from its server is blocked with a clear reason", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  writeMockHarness(sshd.home, { scenario: "basic", supportsOnlyA: true });

  const controller = makeController(mkdtempSync(join(tmpdir(), "acp-remote-state-gone-")));
  t.after(() => controller.dispose());
  const connected = await controller.connectProfile({ ...sshd.profile, name: "loopback test" });
  assert.equal(connected.ok, true, connected.error);
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-ws-gone-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "gone harness",
  });
  assert.equal(created.ok, true, created.error);

  unlinkSync(join(sshd.home, ".acp-remote", "harnesses.json"));
  const refreshed = await controller.refreshHarnesses();
  assert.equal(refreshed.ok, true, refreshed.error);

  const conv = controller.getSnapshot().conversations.find((c) => c.id === created.id);
  assert.match(conv.blockedReason || "", /Harness/);
  const blocked = await controller.sendPrompt(created.id, "hello");
  assert.equal(blocked.ok, false);
  assert.match(blocked.error || "", /Harness/);
  assert.equal(controller.findConversation(created.id).messages.length, 0, "nothing was sent");
});

test("a local-workspace conversation follows between localhost and a remote server", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const localHome = mkdtempSync(join(tmpdir(), "acp-remote-switch-local-home-"));
  const previousHome = process.env.HOME;
  process.env.HOME = localHome;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  });
  writeMockHarness(localHome, { scenario: "basic", supportsOnlyA: true });

  const sshd = await startSshd();
  t.after(() => sshd.stop());
  writeMockHarness(sshd.home, { scenario: "basic", supportsOnlyA: true });
  renameMockHarness(sshd.home, "Mock Remote");

  const controller = makeController(mkdtempSync(join(tmpdir(), "acp-remote-state-local-switch-")));
  t.after(() => controller.dispose());
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-ws-local-switch-"));

  const remoteConnected = await controller.connectProfile({ ...sshd.profile, name: "remote server" });
  assert.equal(remoteConnected.ok, true, remoteConnected.error);
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "local switch",
  });
  assert.equal(created.ok, true, created.error);
  const sent = await controller.sendPrompt(created.id, "on the remote server");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 1 ? c : null;
  });

  // Move to the built-in localhost server: same harness type, files on A.
  const localConnected = await controller.connectProfile({ mode: "local" });
  assert.equal(localConnected.ok, true, localConnected.error);
  let conv = controller.findConversation(created.id);
  assert.notEqual(conv.profileId, "localhost", "switching to localhost does not eagerly move the conversation");
  assert.equal(conv.local, false);
  assert.equal(
    conv.messages.some((m) => m.role === "system" && /切换到/.test(m.text || "")),
    false,
    "no switch notice before sending on localhost",
  );
  const sentLocal = await controller.sendPrompt(created.id, "on localhost");
  assert.equal(sentLocal.ok, true, sentLocal.error);
  conv = controller.findConversation(created.id);
  assert.equal(conv.profileId, "localhost");
  assert.equal(conv.local, true);
  assert.equal(conv.envAllow, "A");
  assert.equal(conv.workspaceLocal, localDir);
  assert.equal(conv.workspaceRemote, localDir);
  assert.match(conv.harnessLabel, /^Mock ACP Agent/);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 2 ? c : null;
  });

  // And back to the remote server.
  const back = await controller.connectProfile({ ...sshd.profile, name: "remote server" });
  assert.equal(back.ok, true, back.error);
  conv = controller.findConversation(created.id);
  assert.equal(conv.profileId, "localhost", "switching back to remote does not eagerly move the conversation");
  const sentBack = await controller.sendPrompt(created.id, "back on remote");
  assert.equal(sentBack.ok, true, sentBack.error);
  conv = controller.findConversation(created.id);
  assert.notEqual(conv.profileId, "localhost");
  assert.equal(conv.local, false);
  assert.equal(conv.envAllow, "A", "only-A environment is preserved for a remote server");
  assert.equal(conv.workspaceRemote, `${sshd.home}/.acp-remote/workspaces/${created.id}`);
  assert.match(conv.harnessLabel, /^Mock Remote/);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 3 ? c : null;
  });
});
