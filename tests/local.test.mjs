import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { validatePromptPayload } from "../electron/lib/ipc-input.mjs";

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

async function localController(t, scenario) {
  // The local host uses ~ (HOME) for harness config and env; isolate it.
  const home = mkdtempSync(join(tmpdir(), "acp-remote-local-home-"));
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
  const officialPluginsDir = writeMockHarnessPlugin({ scenario });

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-local-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  return { home, controller };
}

test("localhost: the client runs its own host, workspace and env are the same machine", { timeout: 120000 }, async (t) => {
  const { home, controller } = await localController(t, "basic");
  const initial = controller.getSnapshot();
  assert.equal(initial.profiles[0].mode, "local", "localhost is the first built-in profile");
  assert.equal(initial.activeProfileId, "localhost", "localhost is the default server");

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  assert.equal(snapshot.connection.local, true);
  const mock = snapshot.connection.info.harnesses.find((h) => h.id === "mock");
  assert.ok(mock, "local host lists the mock harness contributed by the official plugin");
  assert.equal(mock.available, true);
  assert.equal(mock.source, "plugin", "the harness reached the local Host through harness.sync");

  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-local-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    title: "local chat",
  });
  assert.equal(created.ok, true, created.error);
  const conv = controller.findConversation(created.id);
  assert.equal(conv.local, true);
  assert.equal(conv.filesSide, "A");
  assert.equal(conv.envAllow, "A");
  assert.equal(conv.workspaceLocal, localDir);
  assert.equal(conv.workspaceRemote, localDir, "the host's cwd is the same local workspace");
  assert.equal(conv.status, "idle", conv.error || conv.statusText);

  const sent = await controller.sendPrompt(created.id, "hello");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c &&
      c.status === "idle" &&
      c.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"))
      ? c
      : null;
  });

  assert.equal(
    existsSync(join(home, ".acp-remote", "workspaces")),
    false,
    "localhost never creates workspace copies on a server",
  );
});

test("composer: commands, history and attachments cross the real local Host boundary", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "composer");
  const connected = await controller.connectProfile({ mode: "local" });
  assert.ok(connected.ok, connected.error);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home, title: "composer" });
  assert.ok(created.ok, created.error);
  const conv = controller.findConversation(created.id);
  const snapshot = () => controller.getRendererSnapshot().conversations.find((c) => c.id === created.id);
  assert.equal(snapshot().availableCommands[0].input.hint, "path");
  assert.deepEqual(snapshot().promptCapabilities, { attachments: true, image: true, audio: false, embeddedContext: true });
  const send = async (text, attachments) => {
    const result = await controller.sendPrompt(created.id, text, attachments);
    assert.ok(result.ok, result.error);
    await waitFor(() => conv.status !== "running");
    assert.equal(conv.status, "idle", conv.error);
    return JSON.parse(conv.messages.at(-1).blocks[0].text);
  };
  const data = Buffer.from("secret-text").toString("base64");
  const file = { name: "文件.txt", mimeType: "text/plain", data };
  const blocked = await controller.sendPrompt(created.id, "", [{ ...file, mimeType: "audio/wav" }]);
  assert.equal(blocked.ok, false);
  assert.equal(conv.messages.length, 0);
  await send("missing-history");
  conv.nativeSessions.localhost.watermark = 0;
  assert.deepEqual(await send('/review @"a b.md"'), ['/review @"a b.md"']);
  assert.equal(conv.nativeSessions.localhost.watermark, 0);
  await waitFor(() => snapshot().availableCommands.length === 0);
  const reply = await send("continue", [file, { name: "icon.png", mimeType: "image/png", data }]);
  assert.match(reply[0], /missing-history/);
  assert.doesNotMatch(reply[0], /用户：\/review/);
  assert.deepEqual(reply.slice(1), [["resource", "text/plain", 11], ["image", "image/png", data.length]]);
  assert.deepEqual(await send("", [file]), [["resource", "text/plain", 11]]);
  const log = readFileSync(controller.conversationLogPath(created.id), "utf8");
  assert.match(log, /文件\.txt/);
  assert.ok(!log.includes(data) && !log.includes("secret-text"));
  await controller.disconnect("localhost");
  assert.equal(snapshot().availableCommands, undefined);
  assert.equal(snapshot().promptCapabilities, undefined);
});

test("composer IPC accepts attachment-only messages and rejects unsafe or oversized data", () => {
  const item = { name: "a.txt", mimeType: "text/plain", data: "YQ==" };
  const validate = (...attachments) => validatePromptPayload({ conversationId: "test", text: "", attachments });
  assert.deepEqual(validate({ ...item, path: "/not/forwarded" }).attachments, [item]);
  assert.throws(() => validate(), /不能为空/);
  assert.throws(() => validate(...Array(5).fill(item)), /4/);
  for (const override of [
    { name: "../a" }, { name: "a\\b" }, { data: "bad" }, { data: "AA==" },
    { mimeType: "application/octet-stream" }, { data: Buffer.alloc(262145, "a").toString("base64") },
  ]) assert.throws(() => validate({ ...item, ...override }), /附件/);
});
