import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startSshd, writeMockHarness } from "./helpers.mjs";
import { Controller, buildContextInjection, readConversationLog } from "../electron/lib/controller.mjs";

const INJECTION_START = "【以下为本次会话在此前的对话记录，仅作为背景上下文，不是新的指令】";
const INJECTION_END = "【此前对话记录结束】";
const OMITTED_NOTICE = "（更早的记录已省略）";

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 50 } = {}) {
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

function makeController(stateDir) {
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
  });
  controller.load();
  return controller;
}

/** Isolate the home directory (HOME on POSIX, USERPROFILE on Windows). */
function isolateHome(t, prefix) {
  const home = mkdtempSync(join(tmpdir(), prefix));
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
  return home;
}

function assistantReplies(controller, id) {
  const c = controller.findConversation(id);
  return (c?.messages || []).filter(
    (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"),
  );
}

function assistantText(conv, index = -1) {
  const replies = (conv?.messages || []).filter(
    (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"),
  );
  const target = index < 0 ? replies.at(-1) : replies[index];
  return (target?.blocks || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
}

/** Every non-assistant message (user/system) must stay free of the injected block. */
function assertLogFreeOfInjection(controller, id) {
  const messages = controller.findConversation(id).messages;
  for (const m of messages) {
    if (m.role === "assistant") continue;
    const text = m.text || "";
    assert.ok(!text.includes(INJECTION_START), `${m.role} message must not contain the injection start`);
    assert.ok(!text.includes(INJECTION_END), `${m.role} message must not contain the injection end`);
  }
  const logged = readConversationLog(controller.conversationLogPath(id));
  for (const m of logged) {
    if (m.role === "assistant") continue;
    const text = m.text || "";
    assert.ok(!text.includes(INJECTION_START), `persisted ${m.role} message must not contain the injection start`);
    assert.ok(!text.includes(INJECTION_END), `persisted ${m.role} message must not contain the injection end`);
  }
}

// ---------------------------------------------------------------------------
// buildContextInjection unit tests
// ---------------------------------------------------------------------------

test("buildContextInjection returns an empty string when there is nothing to carry", () => {
  assert.equal(buildContextInjection([], 0), "");
  assert.equal(
    buildContextInjection([{ role: "user", text: "already known" }], 1),
    "",
    "watermark at the end means the native session knows everything",
  );
  assert.equal(
    buildContextInjection([{ role: "user", text: "already known" }], 5),
    "",
    "watermark past the end is treated as up to date",
  );
  assert.equal(
    buildContextInjection(
      [
        { role: "system", text: "system notice" },
        { role: "assistant", blocks: [] },
        { role: "assistant", blocks: [{ type: "tool", toolCallId: "t1" }] },
      ],
      0,
    ),
    "",
    "system messages and assistant placeholders without text carry nothing",
  );
});

test("buildContextInjection includes only user/assistant text after the watermark and uses exact delimiters", () => {
  const messages = [
    { role: "user", text: "OLD-USER-MARKER" },
    { role: "assistant", blocks: [{ type: "text", text: "OLD-ASSISTANT-MARKER" }] },
    { role: "system", text: "SYS-BEFORE-MARKER" },
    { role: "user", text: "NEW-USER-MARKER" },
    {
      role: "assistant",
      blocks: [
        { type: "text", text: "NEW-ASSISTANT-MARKER-A" },
        { type: "tool", toolCallId: "t1", title: "tool-title-marker" },
        { type: "text", text: "NEW-ASSISTANT-MARKER-B" },
      ],
    },
    { role: "system", text: "SYS-AFTER-MARKER" },
  ];

  const injection = buildContextInjection(messages, 2);
  assert.ok(injection.length > 0);
  assert.ok(injection.startsWith(INJECTION_START), "block starts with the exact opening delimiter");
  assert.ok(injection.endsWith(INJECTION_END), "block ends with the exact closing delimiter");
  assert.equal(injection.split("\n")[0], INJECTION_START);
  assert.equal(injection.split("\n").at(-1), INJECTION_END);
  assert.match(injection, /NEW-USER-MARKER/);
  assert.match(injection, /NEW-ASSISTANT-MARKER-A/);
  assert.match(injection, /NEW-ASSISTANT-MARKER-B/);
  assert.doesNotMatch(injection, /OLD-USER-MARKER/, "messages before the watermark are not repeated");
  assert.doesNotMatch(injection, /OLD-ASSISTANT-MARKER/);
  assert.doesNotMatch(injection, /SYS-BEFORE-MARKER/, "system messages are skipped");
  assert.doesNotMatch(injection, /SYS-AFTER-MARKER/);
});

test("buildContextInjection caps long history and keeps the most recent messages", () => {
  const messages = [];
  for (let i = 0; i < 80; i++) {
    const marker = `MARK-${String(i).padStart(3, "0")}`;
    messages.push({
      role: i % 2 === 0 ? "user" : "assistant",
      ...(i % 2 === 0
        ? { text: `${marker}-` + "x".repeat(1500) }
        : { blocks: [{ type: "text", text: `${marker}-` + "y".repeat(1500) }] }),
    });
  }

  const injection = buildContextInjection(messages, 0);
  assert.ok(injection.length <= 65000, `injection should stay near 60000 chars, got ${injection.length}`);
  assert.ok(injection.includes(OMITTED_NOTICE), "omitted-history notice is present");
  assert.ok(injection.startsWith(INJECTION_START));
  assert.ok(injection.endsWith(INJECTION_END));
  assert.match(injection, /MARK-079/, "the newest message is kept");
  assert.doesNotMatch(injection, /MARK-000/, "the oldest message is dropped");
});

// ---------------------------------------------------------------------------
// Functional tests
// ---------------------------------------------------------------------------

test(
  "a conversation carries prior history across server switches (remote -> localhost -> remote)",
  { timeout: 120000, skip: process.platform === "win32" },
  async (t) => {
    const localHome = isolateHome(t, "acp-remote-carry-local-home-");
    writeMockHarness(localHome, {
      scenario: "basic",
      extraArgs: ["--echo-prompt"],
      supportsOnlyA: true,
    });
    renameMockHarness(localHome, "Mock Local");

    const sshd = await startSshd();
    t.after(() => sshd.stop());
    writeMockHarness(sshd.home, {
      scenario: "basic",
      extraArgs: ["--echo-prompt"],
      supportsOnlyA: true,
    });
    renameMockHarness(sshd.home, "Mock Remote");

    const controller = makeController(mkdtempSync(join(tmpdir(), "acp-remote-carry-state-")));
    t.after(() => controller.dispose());
    const localDir = mkdtempSync(join(tmpdir(), "acp-remote-carry-ws-"));

    // Start on the remote server.
    const remoteConnected = await controller.connectProfile({ ...sshd.profile, name: "remote server" });
    assert.equal(remoteConnected.ok, true, remoteConnected.error);
    const remoteProfileId = controller.getSnapshot().activeProfileId;
    assert.notEqual(remoteProfileId, "localhost");

    const created = await controller.createConversation({
      harnessId: "mock",
      localWorkspace: localDir,
      filesSide: "A",
      envAllow: "A",
      title: "carry chat",
    });
    assert.equal(created.ok, true, created.error);

    // Turn 1 on the remote server: nothing to carry yet, prompt is the plain text.
    const sent1 = await controller.sendPrompt(created.id, "ALPHA-MARKER on remote");
    assert.equal(sent1.ok, true, sent1.error);
    await waitFor(() => {
      const c = controller.findConversation(created.id);
      return c && c.status === "idle" && assistantReplies(controller, created.id).length === 1 ? c : null;
    });
    let conv = controller.findConversation(created.id);
    assert.equal(assistantText(conv, 0), "ALPHA-MARKER on remote", "no injection on the first turn");
    let remoteEntry = conv.nativeSessions[remoteProfileId];
    assert.ok(remoteEntry, "remote profile has a native session entry");
    assert.equal(remoteEntry.harnessKind, "mock");
    assert.ok(remoteEntry.nativeSessionId);
    assert.equal(remoteEntry.watermark, conv.messages.length);
    assert.equal(conv.nativeSessionId, remoteEntry.nativeSessionId);
    const remoteSessionIdBefore = remoteEntry.nativeSessionId;
    const turnedCountOnRemote = conv.messages.length;

    // Connect the built-in localhost server (the remote Host stays connected).
    // The conversation does not move until the user explicitly switches Host.
    const localConnected = await controller.connectProfile({ mode: "local" });
    assert.equal(localConnected.ok, true, localConnected.error);
    conv = controller.findConversation(created.id);
    assert.equal(conv.profileId, remoteProfileId, "switching servers does not eagerly move the conversation");
    assert.equal(
      conv.nativeSessions[remoteProfileId].nativeSessionId,
      remoteSessionIdBefore,
      "switching away preserves the old server's native session id",
    );
    assert.equal(
      conv.nativeSessions[remoteProfileId].watermark,
      turnedCountOnRemote,
      "switching away preserves the old server's watermark",
    );
    assert.equal(conv.nativeSessionId, remoteSessionIdBefore, "the old native session id stays with the old server");

    // Explicitly switch to localhost; the new native session gets the remote
    // history injected.
    const toLocal = await controller.switchConversationHost(created.id, "localhost");
    assert.equal(toLocal.ok, true, toLocal.error);
    conv = controller.findConversation(created.id);
    assert.equal(conv.profileId, "localhost", "explicit switch moves the conversation to localhost");
    const sent2 = await controller.sendPrompt(created.id, "BETA-MARKER on localhost");
    assert.equal(sent2.ok, true, sent2.error);
    await waitFor(() => {
      const c = controller.findConversation(created.id);
      return c && c.status === "idle" && assistantReplies(controller, created.id).length === 2 ? c : null;
    });
    conv = controller.findConversation(created.id);
    assert.equal(conv.profileId, "localhost");
    assert.equal(
      conv.nativeSessions[remoteProfileId].nativeSessionId,
      remoteSessionIdBefore,
      "moving away preserves the old server's native session id",
    );
    const reply2 = assistantText(conv, 1);
    assert.ok(reply2.startsWith(INJECTION_START), "prompt to the second server starts with the context block");
    assert.ok(reply2.endsWith("BETA-MARKER on localhost"), "current user text is the final part of the prompt");
    assert.match(reply2, /ALPHA-MARKER on remote/, "history from the first server is injected");
    assert.ok(reply2.includes(INJECTION_END));
    assert.doesNotMatch(reply2, /已从|切换到|新服务器/, "system switch notices are not injected");
    assertLogFreeOfInjection(controller, created.id);

    const loggedUser2 = conv.messages.filter((m) => m.role === "user").at(-1);
    assert.equal(loggedUser2.text, "BETA-MARKER on localhost", "the logged user message is unchanged");

    const localEntry = conv.nativeSessions.localhost;
    assert.ok(localEntry, "localhost profile has a native session entry");
    assert.equal(localEntry.harnessKind, "mock");
    assert.ok(localEntry.nativeSessionId);
    assert.equal(localEntry.watermark, conv.messages.length);
    assert.equal(conv.nativeSessionId, localEntry.nativeSessionId);
    const localSessionIdAfterTurn2 = localEntry.nativeSessionId;
    const localWatermarkAfterTurn2 = localEntry.watermark;

    // Explicitly switch back to the remote Host. The recorded session id and
    // watermark are restored; resuming the old in-memory mock session fails in
    // the new host session, so a new native session gets the full history.
    const back = await controller.switchConversationHost(created.id, remoteProfileId);
    assert.equal(back.ok, true, back.error);
    conv = controller.findConversation(created.id);
    assert.equal(conv.profileId, remoteProfileId, "explicit switch moves the conversation back");
    assert.equal(
      conv.nativeSessions[remoteProfileId].nativeSessionId,
      remoteSessionIdBefore,
      "remote entry is preserved before the next send",
    );
    assert.equal(
      conv.nativeSessions[remoteProfileId].watermark,
      turnedCountOnRemote,
      "remote watermark is preserved across the switch",
    );
    assert.equal(conv.nativeSessionId, remoteSessionIdBefore, "the target server's native session is restored");
    assert.equal(
      conv.nativeSessions.localhost.nativeSessionId,
      localSessionIdAfterTurn2,
      "localhost entry survives switching away",
    );
    assert.equal(
      conv.nativeSessions.localhost.watermark,
      localWatermarkAfterTurn2,
      "localhost watermark survives switching away",
    );

    const sent3 = await controller.sendPrompt(created.id, "GAMMA-MARKER back on remote");
    assert.equal(sent3.ok, true, sent3.error);
    await waitFor(() => {
      const c = controller.findConversation(created.id);
      return c && c.status === "idle" && assistantReplies(controller, created.id).length === 3 ? c : null;
    });
    conv = controller.findConversation(created.id);
    assert.equal(conv.profileId, remoteProfileId, "sending keeps the conversation on the switched Host");
    const reply3 = assistantText(conv, 2);
    assert.ok(reply3.startsWith(INJECTION_START), "prompt on the third leg starts with the context block");
    assert.ok(reply3.endsWith("GAMMA-MARKER back on remote"));
    assert.match(reply3, /ALPHA-MARKER on remote/, "first server's turn is carried back");
    assert.match(reply3, /BETA-MARKER on localhost/, "second server's turn is carried back");
    assert.doesNotMatch(reply3, /已从|切换到|新服务器|旧会话无法恢复/, "system notices are not injected");
    assertLogFreeOfInjection(controller, created.id);

    assert.ok(
      conv.messages.some((m) => m.role === "system" && /无法恢复|新建/.test(m.text || "")),
      "resume failure on the restarted host session announces the new native session",
    );
    const remoteEntryAfter = conv.nativeSessions[remoteProfileId];
    assert.ok(remoteEntryAfter.nativeSessionId);
    assert.equal(remoteEntryAfter.harnessKind, "mock");
    assert.equal(conv.nativeSessionId, remoteEntryAfter.nativeSessionId);
    assert.equal(remoteEntryAfter.watermark, conv.messages.length);
    assert.equal(conv.nativeSessions.localhost.watermark, localWatermarkAfterTurn2);
    assert.equal(conv.nativeSessions.localhost.nativeSessionId, localSessionIdAfterTurn2);
    assert.deepEqual(
      conv.messages.filter((m) => m.role === "user").map((m) => m.text),
      ["ALPHA-MARKER on remote", "BETA-MARKER on localhost", "GAMMA-MARKER back on remote"],
      "logged user messages are exactly the text the user typed",
    );
  },
);

test(
  "only messages after the stored watermark are injected for a live native session",
  { timeout: 60000 },
  async (t) => {
    const localHome = isolateHome(t, "acp-remote-watermark-home-");
    writeMockHarness(localHome, {
      scenario: "basic",
      extraArgs: ["--echo-prompt"],
      supportsOnlyA: true,
    });

    const controller = makeController(mkdtempSync(join(tmpdir(), "acp-remote-watermark-state-")));
    t.after(() => controller.dispose());
    const localDir = mkdtempSync(join(tmpdir(), "acp-remote-watermark-ws-"));
    const connected = await controller.connectProfile({ mode: "local" });
    assert.equal(connected.ok, true, connected.error);
    const created = await controller.createConversation({
      harnessId: "mock",
      localWorkspace: localDir,
      filesSide: "A",
      envAllow: "A",
      title: "watermark chat",
    });
    assert.equal(created.ok, true, created.error);
    const profileId = controller.findConversation(created.id).profileId;

    const sent1 = await controller.sendPrompt(created.id, "ALPHA-KNOWN-MARKER");
    assert.equal(sent1.ok, true, sent1.error);
    await waitFor(() => {
      const c = controller.findConversation(created.id);
      return c && c.status === "idle" && assistantReplies(controller, created.id).length === 1 ? c : null;
    });
    let conv = controller.findConversation(created.id);
    assert.equal(assistantText(conv, 0), "ALPHA-KNOWN-MARKER");
    assert.equal(conv.nativeSessions[profileId].watermark, 2);

    // Simulate a native session that knows the first turn (indices 0,1) but
    // not a message appended afterwards: slice from index 2 must be injected.
    conv.messages.push({
      id: "synthetic-boundary-message",
      role: "assistant",
      blocks: [{ type: "text", text: "SYNTH-BOUNDARY-MARKER" }],
      at: new Date().toISOString(),
    });
    assert.equal(conv.nativeSessions[profileId].watermark, 2);

    const sent2 = await controller.sendPrompt(created.id, "BETA-CURRENT-MARKER");
    assert.equal(sent2.ok, true, sent2.error);
    await waitFor(() => {
      const c = controller.findConversation(created.id);
      // The synthetic boundary message is itself an assistant text message, so
      // after the second turn there are three text-bearing assistant messages.
      return c && c.status === "idle" && assistantReplies(controller, created.id).length === 3 ? c : null;
    });
    conv = controller.findConversation(created.id);
    const reply2 = assistantText(conv, 2);
    assert.ok(reply2.startsWith(INJECTION_START));
    assert.ok(reply2.endsWith("BETA-CURRENT-MARKER"));
    assert.match(reply2, /SYNTH-BOUNDARY-MARKER/, "the message at the watermark index is injected");
    assert.doesNotMatch(reply2, /ALPHA-KNOWN-MARKER/, "messages before the watermark are not injected");
    assert.equal(conv.nativeSessions[profileId].watermark, conv.messages.length);
    assert.equal(
      conv.messages.filter((m) => m.role === "user").at(-1).text,
      "BETA-CURRENT-MARKER",
      "the logged user message is unchanged",
    );
  },
);

test(
  "a failed prompt does not advance the watermark, so the next turn re-injects the missing history",
  { timeout: 60000 },
  async (t) => {
    const localHome = isolateHome(t, "acp-remote-fail-home-");
    writeMockHarness(localHome, {
      scenario: "basic",
      extraArgs: ["--echo-prompt", "--fail-first-prompt"],
      supportsOnlyA: true,
    });

    const controller = makeController(mkdtempSync(join(tmpdir(), "acp-remote-fail-state-")));
    t.after(() => controller.dispose());
    const localDir = mkdtempSync(join(tmpdir(), "acp-remote-fail-ws-"));
    const connected = await controller.connectProfile({ mode: "local" });
    assert.equal(connected.ok, true, connected.error);
    const created = await controller.createConversation({
      harnessId: "mock",
      localWorkspace: localDir,
      filesSide: "A",
      envAllow: "A",
      title: "failure chat",
    });
    assert.equal(created.ok, true, created.error);
    const profileId = controller.findConversation(created.id).profileId;

    // First prompt fails inside the harness: the turn ends with an error.
    const failSent = await controller.sendPrompt(created.id, "FAILED-FIRST-ATTEMPT");
    assert.equal(failSent.ok, true, failSent.error);
    await waitFor(() => {
      const c = controller.findConversation(created.id);
      return c && c.status === "error" && (c.error || "").includes("mock prompt failure") ? c : null;
    });
    let conv = controller.findConversation(created.id);
    assert.equal(conv.errorInfo?.kind, "acp-internal", "harness RPC failure is classified as ACP/harness internal");
    assert.equal(controller.getSnapshot().conversations.find((c) => c.id === created.id).errorInfo?.kind, "acp-internal");
    assert.equal(
      conv.nativeSessions[profileId].watermark,
      0,
      "watermark must not advance when the prompt fails",
    );

    // The next prompt succeeds and must inject the failed turn's user message.
    const sent = await controller.sendPrompt(created.id, "SECOND-ATTEMPT-SUCCESS");
    assert.equal(sent.ok, true, sent.error);
    await waitFor(() => {
      const c = controller.findConversation(created.id);
      return c && c.status === "idle" && assistantReplies(controller, created.id).length === 1 ? c : null;
    });
    conv = controller.findConversation(created.id);
    const reply = assistantText(conv, 0);
    assert.ok(reply.startsWith(INJECTION_START));
    assert.ok(reply.endsWith("SECOND-ATTEMPT-SUCCESS"));
    assert.match(reply, /FAILED-FIRST-ATTEMPT/, "the previously failed user message is injected");
    assert.doesNotMatch(reply, /远程执行失败/, "the system error notice is skipped");
    assert.equal(conv.nativeSessions[profileId].watermark, conv.messages.length);
    assert.deepEqual(
      conv.messages.filter((m) => m.role === "user").map((m) => m.text),
      ["FAILED-FIRST-ATTEMPT", "SECOND-ATTEMPT-SUCCESS"],
    );
    assertLogFreeOfInjection(controller, created.id);
  },
);

test(
  "a cancelled prompt does not advance the watermark, so the next turn re-injects the missing history",
  { timeout: 60000 },
  async (t) => {
    const localHome = isolateHome(t, "acp-remote-cancel-home-");
    writeMockHarness(localHome, {
      scenario: "cancelable",
      extraArgs: ["--echo-prompt", "--prompt-delay-ms", "400"],
      supportsOnlyA: true,
    });

    const controller = makeController(mkdtempSync(join(tmpdir(), "acp-remote-cancel-state-")));
    t.after(() => controller.dispose());
    const localDir = mkdtempSync(join(tmpdir(), "acp-remote-cancel-ws-"));
    const connected = await controller.connectProfile({ mode: "local" });
    assert.equal(connected.ok, true, connected.error);
    const created = await controller.createConversation({
      harnessId: "mock",
      localWorkspace: localDir,
      filesSide: "A",
      envAllow: "A",
      title: "cancel chat",
    });
    assert.equal(created.ok, true, created.error);
    const profileId = controller.findConversation(created.id).profileId;

    const sent1 = await controller.sendPrompt(created.id, "CANCEL-ME-FIRST");
    assert.equal(sent1.ok, true, sent1.error);
    // Wait until the mock has echoed the prompt and is in its delay window,
    // so the cancel lands mid-turn rather than before the prompt starts.
    await waitFor(
      () => {
        const c = controller.findConversation(created.id);
        return c && c.status === "running" && assistantText(c) ? c : null;
      },
      { intervalMs: 10 },
    );
    const cancelled = await controller.cancelTurn(created.id);
    assert.equal(cancelled.ok, true, cancelled.error);
    await waitFor(() => {
      const c = controller.findConversation(created.id);
      return c && c.status === "idle" && c.messages.some((m) => /已停止本轮生成/.test(m.text || "")) ? c : null;
    });
    let conv = controller.findConversation(created.id);
    assert.equal(
      conv.nativeSessions[profileId].watermark,
      0,
      "watermark must not advance when the turn is cancelled",
    );

    const sent2 = await controller.sendPrompt(created.id, "AFTER-CANCEL-SUCCESS");
    assert.equal(sent2.ok, true, sent2.error);
    await waitFor(() => {
      const c = controller.findConversation(created.id);
      return c && c.status === "idle" && assistantReplies(controller, created.id).length === 2 ? c : null;
    });
    conv = controller.findConversation(created.id);
    const reply2 = assistantText(conv, 1);
    assert.ok(reply2.startsWith(INJECTION_START));
    assert.ok(reply2.endsWith("AFTER-CANCEL-SUCCESS"));
    assert.match(reply2, /CANCEL-ME-FIRST/, "the cancelled turn's history is re-injected");
    assert.doesNotMatch(reply2, /已停止本轮生成/, "the cancel system notice is skipped");
    assert.equal(conv.nativeSessions[profileId].watermark, conv.messages.length);
    assertLogFreeOfInjection(controller, created.id);
  },
);
