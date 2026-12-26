// ACP form elicitation (question cards): Host <-> harness round trip, the
// controller reply path, and the capability gate for older clients.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarness, writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { normalizeElicitationContent, supportsFormElicitation } from "../host/host.mjs";

const hostScript = fileURLToPath(new URL("../host/host.mjs", import.meta.url));

test("questions: host capability and content helpers validate elicitation payloads", () => {
  assert.equal(supportsFormElicitation(undefined), false);
  assert.equal(supportsFormElicitation({ platform: "linux" }), false);
  assert.equal(supportsFormElicitation({ elicitation: { form: false } }), false);
  assert.equal(supportsFormElicitation({ elicitation: { form: null } }), false);
  assert.equal(supportsFormElicitation({ elicitation: { form: true } }), true);
  assert.equal(supportsFormElicitation({ elicitation: { form: {} } }), true);

  assert.deepEqual(normalizeElicitationContent(undefined), {});
  assert.deepEqual(normalizeElicitationContent({ a: "x", b: 1, c: false, d: ["y"], e: null, f: undefined }), {
    a: "x",
    b: 1,
    c: false,
    d: ["y"],
  });
  assert.throws(() => normalizeElicitationContent({ a: { nested: true } }), /回答内容/);
  assert.throws(() => normalizeElicitationContent({ a: [1] }), /回答内容/);
  assert.throws(() => normalizeElicitationContent({ a: Number.NaN }), /回答内容/);
  assert.throws(() => normalizeElicitationContent(["not", "an", "object"]), /回答内容/);
});

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

/** Isolated HOME so the local host state stays temporary. */
function isolateHome(t, prefix = "acp-remote-question-home-") {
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

function makeController(t, officialPluginsDir) {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-question-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: hostScript,
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  return controller;
}

async function connectLocal(controller) {
  const result = await controller.connectProfile({ mode: "local" });
  assert.equal(result.ok, true, result.error);
}

function assistantText(conv) {
  return conv.messages
    .filter((message) => message.role === "assistant")
    .flatMap((message) => (message.blocks || []).filter((block) => block.type === "text").map((block) => block.text))
    .join("\n");
}

test("questions: form question is forwarded, validated, and answered", { timeout: 120000 }, async (t) => {
  isolateHome(t, "acp-remote-question-home-");
  const controller = makeController(t, writeMockHarnessPlugin({ scenario: "question" }));
  await connectLocal(controller);

  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-question-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: workspace,
    title: "question chat",
  });
  assert.equal(created.ok, true, created.error);
  const convId = created.id;

  const first = await controller.sendPrompt(convId, "ask me");
  assert.equal(first.ok, true, first.error);

  const pending = await waitFor(() => {
    const conv = controller.findConversation(convId);
    return conv?.pendingQuestions?.[0] ? { conv, question: conv.pendingQuestions[0] } : null;
  });
  const question = pending.question;
  assert.equal(question.mode, "form");
  assert.equal(question.message, "Mock question");
  assert.equal(question.toolCallId, "mock-tool-1");
  assert.ok(question.turnId, "question carries the active turn id");
  assert.equal(pending.conv.status, "running");
  const schema = question.requestedSchema;
  assert.deepEqual(schema.required, ["choice"]);
  assert.equal(schema.properties.choice.oneOf.length, 2);
  assert.equal(schema.properties.targets.type, "array");

  // Bad action never reaches the harness.
  const badAction = await controller.replyQuestion(convId, question.requestId, "bogus");
  assert.equal(badAction.ok, false);

  // Unsupported content shape is rejected by the Host and the card stays open.
  const badContent = await controller.replyQuestion(convId, question.requestId, "accept", {
    choice: { nested: true },
  });
  assert.equal(badContent.ok, false);
  assert.match(String(badContent.error), /回答内容/);
  assert.equal(controller.findConversation(convId).pendingQuestions.length, 1);

  const replied = await controller.replyQuestion(convId, question.requestId, "accept", {
    choice: "Option B",
    notes: "hello",
    targets: ["alpha", "beta"],
    confirm: true,
  });
  assert.equal(replied.ok, true, replied.error);

  const idle = await waitFor(() => {
    const conv = controller.findConversation(convId);
    return conv && conv.status === "idle" && (conv.pendingQuestions || []).length === 0 ? conv : null;
  });
  const text = assistantText(idle);
  assert.match(text, /Question answered/);
  assert.match(text, /Option B/);
  assert.match(text, /hello/);
  assert.match(text, /alpha/);
  assert.match(text, /beta/);
  assert.match(text, /true/);

  // Decline: the harness records a decline and the card clears.
  const second = await controller.sendPrompt(convId, "ask again");
  assert.equal(second.ok, true, second.error);
  const secondQuestion = await waitFor(() => {
    const conv = controller.findConversation(convId);
    return conv?.pendingQuestions?.[0] ?? null;
  });
  const declined = await controller.replyQuestion(convId, secondQuestion.requestId, "decline");
  assert.equal(declined.ok, true, declined.error);
  const afterDecline = await waitFor(() => {
    const conv = controller.findConversation(convId);
    return conv && conv.status === "idle" && (conv.pendingQuestions || []).length === 0 ? conv : null;
  });
  assert.match(assistantText(afterDecline), /Question declined\./);

  // Cancel: the request resolves as cancelled and the card clears.
  const third = await controller.sendPrompt(convId, "and again");
  assert.equal(third.ok, true, third.error);
  const thirdQuestion = await waitFor(() => {
    const conv = controller.findConversation(convId);
    return conv?.pendingQuestions?.[0] ?? null;
  });
  const cancelled = await controller.replyQuestion(convId, thirdQuestion.requestId, "cancel");
  assert.equal(cancelled.ok, true, cancelled.error);
  const afterCancel = await waitFor(() => {
    const conv = controller.findConversation(convId);
    return conv && conv.status === "idle" && (conv.pendingQuestions || []).length === 0 ? conv : null;
  });
  assert.match(assistantText(afterCancel), /Question cancelled\./);

  // A second reply to an already-settled request is rejected.
  const late = await controller.replyQuestion(convId, thirdQuestion.requestId, "accept", { choice: "Option A" });
  assert.equal(late.ok, false);
  assert.match(String(late.error), /不存在|已结束/);
});

test("questions: agent withdrawal with $/cancel_request clears the card", { timeout: 120000 }, async (t) => {
  isolateHome(t, "acp-remote-question-home-");
  const controller = makeController(
    t,
    writeMockHarnessPlugin({ scenario: "question-cancel", extraArgs: ["--question-cancel-ms", "600"] }),
  );
  await connectLocal(controller);

  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-question-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: workspace,
    title: "question withdrawal",
  });
  assert.equal(created.ok, true, created.error);
  const convId = created.id;

  const sent = await controller.sendPrompt(convId, "ask then withdraw");
  assert.equal(sent.ok, true, sent.error);

  const shown = await waitFor(() => {
    const conv = controller.findConversation(convId);
    return conv?.pendingQuestions?.[0] ?? null;
  });
  assert.equal(shown.mode, "form");

  const closed = await waitFor(() => {
    const conv = controller.findConversation(convId);
    return conv && conv.status === "idle" && (conv.pendingQuestions || []).length === 0 ? conv : null;
  });
  assert.match(assistantText(closed), /Question cancelled by agent\./);
});

test("questions: host does not advertise form elicitation to a client without the capability", { timeout: 60000 }, async (t) => {
  const home = isolateHome(t, "acp-remote-question-home-");
  writeMockHarness(home, { scenario: "question" });
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-question-ws-"));
  const proc = spawn(process.execPath, [hostScript], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  });
  const pending = new Map();
  const notifications = [];
  let agentText = "";
  let nextId = 1;
  const send = (msg) => proc.stdin.write(JSON.stringify(msg) + "\n");
  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  const rl = createInterface({ input: proc.stdout });
  rl.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(msg.error.message));
      else entry.resolve(msg.result);
      return;
    }
    if (typeof msg.method !== "string") return;
    notifications.push(msg);
    if (msg.method === "session.event" && msg.params?.update?.sessionUpdate === "agent_message_chunk") {
      agentText += msg.params.update.content?.text || "";
    }
  });
  proc.stderr.on("data", () => {});

  // Old client capabilities: no `elicitation.form`.
  const hello = await request("hello", {
    clientCapabilities: { platform: "linux", localExec: { shell: "bash" }, mount: false, fileService: false },
  });
  assert.equal(hello.protocol, 2);
  const created = await request("session.create", {
    harnessId: "mock",
    cwd: workspace,
    envAllow: "AB",
    clientBridge: false,
  });
  const turn = await request("session.prompt", {
    sessionId: created.sessionId,
    text: "ask without capability",
    turnId: "turn-1",
  });
  assert.equal(turn.stopReason, "end_turn");
  assert.equal(
    notifications.some((msg) => msg.method === "session.question"),
    false,
    "no question card is sent to a client that did not advertise form elicitation",
  );
  assert.match(agentText, /Question skipped: no elicitation support/);
});
