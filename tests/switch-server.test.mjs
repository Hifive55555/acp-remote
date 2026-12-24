import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function writeOtherHarness(home) {
  const agent = new URL("./mock-acp-agent.mjs", import.meta.url).pathname;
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
    hostScriptPath: new URL("../host/host.mjs", import.meta.url).pathname,
  });
  controller.load();
  return controller;
}

test("switching servers keeps a conversation bound to its original server and harness", { timeout: 120000 }, async (t) => {
  const sshd1 = await startSshd();
  const sshd2 = await startSshd();
  t.after(() => {
    sshd1.stop();
    sshd2.stop();
  });
  writeMockHarness(sshd1.home, { scenario: "basic", supportsOnlyA: true });
  writeMockHarness(sshd2.home, { scenario: "basic", supportsOnlyA: true });
  // The second server does not have the "mock" harness the conversation used.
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
  assert.equal(conv.profileId, firstProfile.id, "the conversation still belongs to its original server");
  assert.match(conv.blockedReason || "", /属于服务器/);
  assert.match(conv.blockedReason || "", /server one/);
  assert.match(conv.blockedReason || "", /Harness/);

  const blocked = await controller.sendPrompt(created.id, "hello on the new server");
  assert.equal(blocked.ok, false);
  assert.match(blocked.error || "", /属于服务器/);
  assert.ok(!blocked.error.includes("Host 未连接"), "the error explains the server mismatch, not a generic disconnect");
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
    return c &&
      c.status === "idle" &&
      c.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"))
      ? c
      : null;
  });
});

test("a conversation whose harness disappeared from its server is blocked with a clear reason", { timeout: 120000 }, async (t) => {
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
