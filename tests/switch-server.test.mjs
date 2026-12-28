import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { connectionHarnessRoot, MOCK_HARNESS_PLUGIN_ID, startSshd, writeMockHarnessPlugin } from "./helpers.mjs";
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

function makeController(stateDir, officialPluginsDir = undefined) {
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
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

test("multiple Hosts stay connected and new conversations choose their Host", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd1 = await startSshd();
  const sshd2 = await startSshd();
  t.after(() => {
    sshd1.stop();
    sshd2.stop();
  });
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: true });

  const controller = makeController(
    mkdtempSync(join(tmpdir(), "acp-remote-state-multi-")),
    officialPluginsDir,
  );
  t.after(() => controller.dispose());

  const connected1 = await controller.connectProfile({ ...sshd1.profile, name: "server one" });
  assert.equal(connected1.ok, true, connected1.error);
  const snapshot1 = controller.getSnapshot();
  const firstProfile = snapshot1.profiles.find((p) => p.id === snapshot1.activeProfileId);
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-ws-multi-"));
  const onFirst = await controller.createConversation({
    harnessId: "mock",
    profileId: firstProfile.id,
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "chat on first",
  });
  assert.equal(onFirst.ok, true, onFirst.error);

  const connected2 = await controller.connectProfile({ ...sshd2.profile, name: "server two" });
  assert.equal(connected2.ok, true, connected2.error);
  const snapshot2 = controller.getSnapshot();
  const secondProfile = snapshot2.profiles.find((p) => p.id === snapshot2.activeProfileId);
  assert.notEqual(firstProfile.id, secondProfile.id);
  assert.equal(
    snapshot2.connections.find((c) => c.profileId === firstProfile.id)?.status,
    "online",
    "connecting the second Host must not disconnect the first",
  );
  assert.equal(snapshot2.connections.find((c) => c.profileId === secondProfile.id)?.status, "online");

  const convOnFirst = snapshot2.conversations.find((c) => c.id === onFirst.id);
  assert.equal(convOnFirst.profileId, firstProfile.id, "the first conversation stays on its server");
  assert.equal(convOnFirst.blockedReason, null, "the first conversation stays usable while the second Host is active");

  // Creating a conversation explicitly targets the chosen Host even when another
  // Host is the active/default one.
  const anotherOnFirst = await controller.createConversation({
    harnessId: "mock",
    profileId: firstProfile.id,
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "second chat on first",
  });
  assert.equal(anotherOnFirst.ok, true, anotherOnFirst.error);
  assert.equal(controller.findConversation(anotherOnFirst.id).profileId, firstProfile.id);

  const onSecond = await controller.createConversation({
    harnessId: "mock",
    profileId: secondProfile.id,
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "chat on second",
  });
  assert.equal(onSecond.ok, true, onSecond.error);
  assert.equal(controller.findConversation(onSecond.id).profileId, secondProfile.id);

  // Sending to the first Host's conversation works without changing the active Host.
  const sent1 = await controller.sendPrompt(onFirst.id, "hello on first");
  assert.equal(sent1.ok, true, sent1.error);
  await waitFor(() => {
    const c = controller.findConversation(onFirst.id);
    return c && c.status === "idle" && assistantReplies(controller, onFirst.id).length === 1 ? c : null;
  });
  const sent2 = await controller.sendPrompt(onSecond.id, "hello on second");
  assert.equal(sent2.ok, true, sent2.error);
  await waitFor(() => {
    const c = controller.findConversation(onSecond.id);
    return c && c.status === "idle" && assistantReplies(controller, onSecond.id).length === 1 ? c : null;
  });
  assert.equal(controller.findConversation(onFirst.id).profileId, firstProfile.id);
  assert.equal(controller.findConversation(onSecond.id).profileId, secondProfile.id);
});

test("disconnecting one Host only pauses its conversations; switching Host is explicit", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd1 = await startSshd();
  const sshd2 = await startSshd();
  t.after(() => {
    sshd1.stop();
    sshd2.stop();
  });
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: true });

  const controller = makeController(
    mkdtempSync(join(tmpdir(), "acp-remote-state-offline-")),
    officialPluginsDir,
  );
  t.after(() => controller.dispose());
  const connected1 = await controller.connectProfile({ ...sshd1.profile, name: "server one" });
  assert.equal(connected1.ok, true, connected1.error);
  const firstProfile = controller
    .getSnapshot()
    .profiles.find((p) => p.id === controller.getSnapshot().activeProfileId);
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-ws-offline-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    profileId: firstProfile.id,
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "offline chat",
  });
  assert.equal(created.ok, true, created.error);

  const connected2 = await controller.connectProfile({ ...sshd2.profile, name: "server two" });
  assert.equal(connected2.ok, true, connected2.error);
  const secondProfile = controller
    .getSnapshot()
    .profiles.find((p) => p.id === controller.getSnapshot().activeProfileId);
  const other = await controller.createConversation({
    harnessId: "mock",
    profileId: secondProfile.id,
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "other chat",
  });
  assert.equal(other.ok, true, other.error);

  const disconnected = await controller.disconnect(firstProfile.id);
  assert.equal(disconnected.ok, true);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connections.find((c) => c.profileId === firstProfile.id)?.status, "offline");
  assert.equal(snapshot.connections.find((c) => c.profileId === secondProfile.id)?.status, "online");

  const conv = snapshot.conversations.find((c) => c.id === created.id);
  assert.equal(conv.profileId, firstProfile.id, "disconnecting does not move the conversation");
  assert.match(conv.blockedReason || "", /server one/);
  assert.match(conv.blockedReason || "", /未连接/);
  const blocked = await controller.sendPrompt(created.id, "hello");
  assert.equal(blocked.ok, false);
  assert.match(blocked.error || "", /未连接/);
  assert.equal(controller.findConversation(created.id).messages.length, 0, "nothing was sent");

  // The other Host's conversation is unaffected by the first Host disconnecting.
  const sentOther = await controller.sendPrompt(other.id, "still works");
  assert.equal(sentOther.ok, true, sentOther.error);
  await waitFor(() => {
    const c = controller.findConversation(other.id);
    return c && c.status === "idle" && assistantReplies(controller, other.id).length === 1 ? c : null;
  });

  // Switching to an offline Host is refused.
  const badSwitch = await controller.switchConversationHost(created.id, secondProfile.id);
  assert.equal(badSwitch.ok, true, badSwitch.error);
  const convAfter = controller.findConversation(created.id);
  assert.equal(convAfter.profileId, secondProfile.id);
  assert.equal(convAfter.workspaceRemote, `${sshd2.home}/.acp-remote/workspaces/${created.id}`);
  assert.ok(
    convAfter.messages.some((m) => m.role === "system" && /切换到/.test(m.text || "")),
    "switching Host is announced in the transcript",
  );
  const backToOffline = await controller.switchConversationHost(created.id, firstProfile.id);
  assert.equal(backToOffline.ok, false);
  assert.match(backToOffline.error || "", /未连接/);

  const sentMoved = await controller.sendPrompt(created.id, "now on second");
  assert.equal(sentMoved.ok, true, sentMoved.error);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 1 ? c : null;
  });
});

test("a conversation whose files live on the old server cannot switch Host", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd1 = await startSshd();
  const sshd2 = await startSshd();
  t.after(() => {
    sshd1.stop();
    sshd2.stop();
  });
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic" });

  const controller = makeController(
    mkdtempSync(join(tmpdir(), "acp-remote-state-bmove-")),
    officialPluginsDir,
  );
  t.after(() => controller.dispose());
  const connected1 = await controller.connectProfile({ ...sshd1.profile, name: "server one" });
  assert.equal(connected1.ok, true, connected1.error);
  const firstProfile = controller
    .getSnapshot()
    .profiles.find((p) => p.id === controller.getSnapshot().activeProfileId);
  const remotePath = join(sshd1.home, "files-on-old-server");
  const created = await controller.createConversation({
    harnessId: "mock",
    profileId: firstProfile.id,
    filesSide: "B",
    envAllow: "B",
    remoteWorkspace: remotePath,
    title: "files on B",
  });
  assert.equal(created.ok, true, created.error);

  const connected2 = await controller.connectProfile({ ...sshd2.profile, name: "server two" });
  assert.equal(connected2.ok, true, connected2.error);
  const secondProfile = controller
    .getSnapshot()
    .profiles.find((p) => p.id === controller.getSnapshot().activeProfileId);
  assert.equal(controller.findConversation(created.id).profileId, firstProfile.id);

  const disconnected = await controller.disconnect(firstProfile.id);
  assert.equal(disconnected.ok, true);
  const conv = controller.getSnapshot().conversations.find((c) => c.id === created.id);
  assert.match(conv.blockedReason || "", /未连接/);
  const switched = await controller.switchConversationHost(created.id, secondProfile.id);
  assert.equal(switched.ok, false);
  assert.match(switched.error || "", /工作区文件保存在服务器/);
  assert.equal(controller.findConversation(created.id).profileId, firstProfile.id);
});

test("a conversation whose harness disappeared from its server is blocked with a clear reason", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: true });

  const controller = makeController(
    mkdtempSync(join(tmpdir(), "acp-remote-state-gone-")),
    officialPluginsDir,
  );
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

  // Accidental deletion is repaired, but explicit removal must still block.
  unlinkSync(join(connectionHarnessRoot(sshd.home), "plugin-harnesses.json"));
  const refreshed = await controller.refreshHarnesses();
  assert.equal(refreshed.ok, true, refreshed.error);
  assert.ok(controller.getSnapshot().connection.info.harnesses.some(h => h.id === "mock"));
  const disabled = await controller.setPluginEnabled(MOCK_HARNESS_PLUGIN_ID, false);
  assert.equal(disabled.ok, true, disabled.error);

  const conv = controller.getSnapshot().conversations.find((c) => c.id === created.id);
  assert.match(conv.blockedReason || "", /Harness/);
  const blocked = await controller.sendPrompt(created.id, "hello");
  assert.equal(blocked.ok, false);
  assert.match(blocked.error || "", /Harness/);
  assert.equal(controller.findConversation(created.id).messages.length, 0, "nothing was sent");
});

test("a local-workspace conversation switches between localhost and a remote Host only when asked", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const localHome = mkdtempSync(join(tmpdir(), "acp-remote-switch-local-home-"));
  const previousHome = process.env.HOME;
  process.env.HOME = localHome;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  });
  // One plugin root is synced to both Hosts, so the mock Harness keeps the
  // same name on localhost and on the remote server.
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: true });

  const sshd = await startSshd();
  t.after(() => sshd.stop());

  const controller = makeController(
    mkdtempSync(join(tmpdir(), "acp-remote-state-local-switch-")),
    officialPluginsDir,
  );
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
  const remoteProfileId = controller.findConversation(created.id).profileId;

  // Connecting localhost keeps the remote Host connected and does not move the conversation.
  const localConnected = await controller.connectProfile({ mode: "local" });
  assert.equal(localConnected.ok, true, localConnected.error);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connections.find((c) => c.profileId === remoteProfileId)?.status, "online");
  let conv = controller.findConversation(created.id);
  assert.equal(conv.profileId, remoteProfileId, "connecting another Host does not move the conversation");
  assert.equal(
    conv.messages.some((m) => m.role === "system" && /切换到/.test(m.text || "")),
    false,
    "no switch notice before an explicit switch",
  );

  // Only an explicit Host switch moves it to localhost.
  const toLocal = await controller.switchConversationHost(created.id, "localhost");
  assert.equal(toLocal.ok, true, toLocal.error);
  conv = controller.findConversation(created.id);
  assert.equal(conv.profileId, "localhost");
  assert.equal(conv.local, true);
  assert.equal(conv.envAllow, "A");
  assert.equal(conv.workspaceLocal, localDir);
  assert.equal(conv.workspaceRemote, localDir);
  assert.match(conv.harnessLabel, /^Mock ACP Agent/);
  assert.equal(conv.harnessKind, "mock", "the mock harness kind travels to localhost");
  const sentLocal = await controller.sendPrompt(created.id, "on localhost");
  assert.equal(sentLocal.ok, true, sentLocal.error);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 2 ? c : null;
  });

  // And explicitly back to the remote Host (still connected the whole time).
  const back = await controller.switchConversationHost(created.id, remoteProfileId);
  assert.equal(back.ok, true, back.error);
  conv = controller.findConversation(created.id);
  assert.equal(conv.profileId, remoteProfileId);
  assert.equal(conv.local, false);
  assert.equal(conv.envAllow, "A", "only-A environment is preserved for a remote server");
  assert.equal(conv.workspaceRemote, `${sshd.home}/.acp-remote/workspaces/${created.id}`);
  assert.match(conv.harnessLabel, /^Mock ACP Agent/);
  assert.equal(conv.harnessKind, "mock", "the mock harness kind travels back to the remote Host");
  const sentBack = await controller.sendPrompt(created.id, "back on remote");
  assert.equal(sentBack.ok, true, sentBack.error);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 3 ? c : null;
  });
});

test("autoConnect reconnects every remembered Host and keeps the active selection", { timeout: 120000, skip: process.platform === "win32" }, async (t) => {
  const sshd1 = await startSshd();
  const sshd2 = await startSshd();
  t.after(() => {
    sshd1.stop();
    sshd2.stop();
  });
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic" });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-autoconnect-"));
  const statePath = join(stateDir, "state.json");

  const first = makeController(stateDir, officialPluginsDir);
  const c1 = await first.connectProfile({ ...sshd1.profile, name: "server one" });
  assert.equal(c1.ok, true, c1.error);
  const p1 = first.getSnapshot().activeProfileId;
  const c2 = await first.connectProfile({ ...sshd2.profile, name: "server two" });
  assert.equal(c2.ok, true, c2.error);
  const p2 = first.getSnapshot().activeProfileId;
  assert.notEqual(p1, p2);
  // Pretend server one was the last selected Host before quitting.
  first.state.activeProfileId = p1;
  // Remember exactly these two connected Hosts (leave localhost disconnected).
  first.state.connectedProfileIds = [p1, p2];
  first.flush();
  first.dispose();

  const second = new Controller({
    statePath,
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  second.load();
  t.after(() => second.dispose());
  assert.ok(second.state.connectedProfileIds.includes(p1));
  assert.ok(second.state.connectedProfileIds.includes(p2));
  const auto = await second.autoConnect();
  assert.equal(auto.ok, true, auto.error);
  const snapshot = second.getSnapshot();
  assert.equal(snapshot.activeProfileId, p1, "autoConnect keeps the saved active Host");
  assert.equal(snapshot.connections.find((c) => c.profileId === p1)?.status, "online");
  assert.equal(snapshot.connections.find((c) => c.profileId === p2)?.status, "online");
});

test("legacy state without connectedProfileIds remembers the active Host on load", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-legacy-list-"));
  const statePath = join(stateDir, "state.json");
  writeFileSync(
    statePath,
    JSON.stringify({
      version: 3,
      profiles: [
        { id: "localhost", name: "本机 (localhost)", mode: "local" },
        {
          id: "p1",
          name: "server",
          mode: "manual",
          alias: "",
          host: "10.0.0.5",
          port: 22,
          user: "root",
          identityFile: "",
        },
      ],
      activeProfileId: "p1",
      conversations: [],
    }),
  );
  const controller = makeController(stateDir);
  try {
    assert.deepEqual(controller.state.connectedProfileIds, ["p1"]);
  } finally {
    controller.dispose();
  }
});
