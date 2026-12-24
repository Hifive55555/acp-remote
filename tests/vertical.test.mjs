import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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

test("vertical: connect over SSH, run a remote mock harness, stream reply, write back", { timeout: 120000 }, async (t) => {
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  writeMockHarness(sshd.home, { scenario: "basic" });

  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-ws-"));
  writeFileSync(join(localDir, "hello.txt"), "hello from local\n");
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: new URL("../host/host.mjs", import.meta.url).pathname,
  });
  controller.load();
  t.after(() => controller.dispose());

  const connected = await controller.connectProfile({ ...sshd.profile, name: "loopback test" });
  assert.equal(connected.ok, true, connected.error);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  const mock = snapshot.connection.info.harnesses.find((h) => h.id === "mock");
  assert.ok(mock, "custom mock harness is listed");
  assert.equal(mock.available, true);
  assert.equal(mock.version, "0.1.0");

  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    title: "test chat",
  });
  assert.equal(created.ok, true, created.error);
  const convId = created.id;

  const remoteFile = join(sshd.home, ".acp-remote", "workspaces", convId, "hello.txt");
  assert.ok(existsSync(remoteFile), "workspace was pushed to the server");
  assert.equal(readFileSync(remoteFile, "utf8"), "hello from local\n");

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

  // A change made on the server is written back to the local workspace.
  writeFileSync(remoteFile, "changed on remote\n");
  const synced = await controller.syncBack(convId);
  assert.equal(synced.ok, true, synced.error);
  assert.equal(readFileSync(join(localDir, "hello.txt"), "utf8"), "changed on remote\n");

  // Closing the conversation removes the live session but keeps history.
  const deleted = await controller.deleteConversation(convId);
  assert.equal(deleted.ok, true);
  assert.equal(controller.getSnapshot().conversations.length, 0);
});
