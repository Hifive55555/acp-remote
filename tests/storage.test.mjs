import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller, readConversationLog } from "../electron/lib/controller.mjs";

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

function logLines(stateDir, id) {
  const file = join(stateDir, "conversations", `${id}.jsonl`);
  return readFileSync(file, "utf8").trimEnd().split("\n");
}

test("storage: v2 state.json messages migrate to a per-conversation JSONL log", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-migrate-"));
  const statePath = join(stateDir, "state.json");
  const now = new Date().toISOString();
  const legacy = {
    version: 2,
    profiles: [{ id: "localhost", name: "本机 (localhost)", mode: "local" }],
    activeProfileId: "localhost",
    conversations: [
      {
        id: "conv-migrate",
        title: "legacy",
        createdAt: now,
        updatedAt: now,
        profileId: "localhost",
        harnessLabel: "Mock",
        local: true,
        filesSide: "A",
        envAllow: "A",
        workspaceLocal: "/tmp/ws",
        workspaceRemote: "/tmp/ws",
        status: "idle",
        messages: [
          { id: "m1", role: "user", text: "hello", at: now },
          { id: "m2", role: "assistant", blocks: [{ type: "text", text: "hi" }], at: now },
        ],
      },
    ],
  };
  writeFileSync(statePath, JSON.stringify(legacy, null, 2));

  const controller = new Controller({
    statePath,
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
  });
  controller.load();
  controller.flush();

  const metadata = JSON.parse(readFileSync(statePath, "utf8"));
  assert.equal(metadata.version, 3);
  assert.equal(metadata.conversations[0].messages, undefined, "state.json no longer contains messages");
  const lines = logLines(stateDir, "conv-migrate");
  assert.equal(JSON.parse(lines[0]).type, "header");
  assert.equal(JSON.parse(lines[1]).message.id, "m1");
  assert.equal(JSON.parse(lines[2]).message.id, "m2");
  assert.equal(controller.findConversation("conv-migrate").messages.length, 2);

  // Renaming updates metadata (and the persisted state), without touching the log.
  const renamed = await controller.renameConversation("conv-migrate", "  新标题  ");
  assert.equal(renamed.ok, true);
  assert.equal(controller.findConversation("conv-migrate").title, "新标题");
  const emptyRename = await controller.renameConversation("conv-migrate", "   ");
  assert.equal(emptyRename.ok, false);
  controller.flush();
  assert.equal(JSON.parse(readFileSync(statePath, "utf8")).conversations[0].title, "新标题");

  // A fresh controller reads the same messages back from the log.
  const reloaded = new Controller({
    statePath,
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
  });
  reloaded.load();
  const conv = reloaded.findConversation("conv-migrate");
  assert.deepEqual(
    conv.messages.map((m) => m.id),
    ["m1", "m2"],
  );
  assert.equal(conv.messages[1].blocks[0].text, "hi");
  assert.equal(conv.title, "新标题");
});

test("storage: messages are appended to JSONL, not rewritten into state.json", { timeout: 120000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-jsonl-home-"));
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

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-jsonl-"));
  const statePath = join(stateDir, "state.json");
  const controller = new Controller({
    statePath,
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);

  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-jsonl-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    title: "jsonl chat",
  });
  assert.equal(created.ok, true, created.error);
  const sent = await controller.sendPrompt(created.id, "hello jsonl");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c &&
      c.status === "idle" &&
      c.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"))
      ? c
      : null;
  });

  const lines = logLines(stateDir, created.id);
  assert.equal(lines.length, 3, "header + user message + completed assistant message");
  assert.equal(JSON.parse(lines[1]).message.role, "user");
  const assistant = JSON.parse(lines[2]).message;
  assert.equal(assistant.role, "assistant");
  assert.ok(assistant.blocks.some((b) => b.type === "text"));

  const metadataText = readFileSync(statePath, "utf8");
  assert.ok(!metadataText.includes("hello jsonl"), "state.json keeps metadata only");
  assert.equal(JSON.parse(metadataText).conversations[0].messages, undefined);

  // Repeated saves do not append unchanged messages again.
  controller.saveNow();
  controller.saveNow();
  assert.equal(logLines(stateDir, created.id).length, lines.length);

  // A torn trailing line is ignored on load; complete records survive.
  appendFileSync(join(stateDir, "conversations", `${created.id}.jsonl`), '{"type":"message","message":{"id":"broken');
  assert.equal(readConversationLog(join(stateDir, "conversations", `${created.id}.jsonl`)).length, 2);

  // Deleting the conversation removes its log file.
  const deleted = await controller.deleteConversation(created.id);
  assert.equal(deleted.ok, true, deleted.error);
  assert.equal(existsSync(join(stateDir, "conversations", `${created.id}.jsonl`)), false);
});
