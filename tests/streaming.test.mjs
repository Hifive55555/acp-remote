// Streaming/renderer-state contract: the renderer snapshot omits message
// bodies, per-conversation messages are fetched on demand, and message
// changes are delivered as small incremental events.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { listSshAliases } from "../electron/lib/ssh.mjs";

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

test("renderer snapshot omits message bodies while getSnapshot keeps them", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-stream-home-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
  });
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic" });

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-stream-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: mkdtempSync(join(tmpdir(), "acp-remote-stream-ws-")),
    title: "streaming",
  });
  assert.equal(created.ok, true, created.error);

  const events = [];
  controller.on("conversation-message", (event) => events.push(event));
  const stateSnapshots = [];
  controller.on("state", (snapshot) => stateSnapshots.push(snapshot));

  const sent = await controller.sendPrompt(created.id, "hello");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const conv = controller.findConversation(created.id);
    return (
      conv &&
      conv.status === "idle" &&
      conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"))
    );
  });

  const full = controller.getSnapshot();
  const fullConv = full.conversations.find((c) => c.id === created.id);
  assert.ok(fullConv.messages.length >= 2, "getSnapshot keeps the full message contract");

  const renderer = controller.getRendererSnapshot();
  const rendererConv = renderer.conversations.find((c) => c.id === created.id);
  assert.equal("messages" in rendererConv, false, "renderer snapshot omits message bodies");
  assert.equal(rendererConv.messageCount, fullConv.messages.length);
  assert.equal(
    stateSnapshots.some((snapshot) =>
      snapshot.conversations.some((c) => Array.isArray(c.messages) && c.messages.length > 0),
    ),
    false,
    "state events never carry message histories",
  );

  const fetched = controller.getConversationMessages(created.id);
  assert.equal(fetched.ok, true);
  assert.equal(fetched.messages.length, fullConv.messages.length);
  const missing = controller.getConversationMessages("does-not-exist");
  assert.equal(missing.ok, false);

  assert.ok(events.length > 0, "message events were emitted");
  assert.ok(
    events.some((event) => event.conversationId === created.id && event.message?.role === "user"),
    "the user message was emitted",
  );
  assert.ok(
    events.some(
      (event) =>
        event.conversationId === created.id &&
        event.message?.role === "assistant" &&
        (event.message.blocks || []).some((b) => b.type === "text"),
    ),
    "the streaming assistant message was emitted",
  );
  assert.ok(
    events.some((event) => event.message?.id === fullConv.messages.at(-1).id),
    "the final assistant snapshot was emitted",
  );
});

test("listSshAliases refreshes its cache when the ssh config changes", () => {
  const file = join(mkdtempSync(join(tmpdir(), "acp-remote-alias-cache-")), "config");
  writeFileSync(file, "Host first\n  HostName 10.0.0.1\n");
  const initial = listSshAliases(file);
  assert.equal(initial.length, 1);
  assert.equal(initial[0].alias, "first");

  writeFileSync(file, "Host first\n  HostName 10.0.0.1\n\nHost second\n  HostName 10.0.0.22\n  User ops\n");
  const updated = listSshAliases(file);
  assert.equal(updated.length, 2);
  assert.equal(updated[1].alias, "second");
  assert.equal(updated[1].hostname, "10.0.0.22");
  assert.equal(updated[1].user, "ops");
});
