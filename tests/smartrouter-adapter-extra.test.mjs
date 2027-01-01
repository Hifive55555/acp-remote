// Extra adapter coverage for the SmartRouter ACP capabilities that are not
// exercised by tests/smartrouter.test.mjs: available commands, form
// elicitation/AskUserQuestion, plan approval, plan updates, usage updates,
// attachment uploads and the richer history conversion.

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FakeAcpClient, startFakeSmartRouter } from "./smartrouter-fake.mjs";
import { buildPromptBlocks } from "../host/host.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function resolvePluginDir() {
  const candidates = [
    process.env.ACP_REMOTE_SMARTROUTER_PLUGIN_DIR,
    join(repoRoot, "..", "acp-remote-extensions-smartrouter", "plugins", "official-smartrouter"),
    join(repoRoot, "..", "acp-remote-extensions", "plugins", "official-smartrouter"),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, "plugin.json")) && existsSync(join(dir, "adapter.mjs"))) return dir;
  }
  return null;
}

const pluginDir = resolvePluginDir();
const adapterPath = pluginDir ? join(pluginDir, "adapter.mjs") : "";
const pluginModules = pluginDir
  ? {
      client: await import(pathToFileURL(join(pluginDir, "client.mjs")).href),
      adapter: await import(pathToFileURL(join(pluginDir, "adapter.mjs")).href),
    }
  : null;
const { SmartRouterClient, makeTicket, parseTicket } = pluginModules?.client ?? {};
const { historyUpdate, readTokenUsage, buildQuestionSchema, availableCommandsFor } = pluginModules?.adapter ?? {};

const COMPACT_COMMAND = { name: "compact", description: "压缩当前会话上下文", input: { hint: "[保留重点]" } };
const PLAN_TEXT = "1. 检查现有实现\n2. 补齐适配器能力\n3. 运行测试";
const PLAN_INPUT = { plan: PLAN_TEXT };

const SINGLE_QUESTION = {
  question: "用哪个方案？",
  header: "方案",
  multiSelect: false,
  options: [
    { label: "方案 A", description: "稳定" },
    { label: "方案 B" },
  ],
};

const MULTI_QUESTION = {
  question: "要哪些功能？",
  header: "功能",
  multiSelect: true,
  options: [{ label: "导出" }, { label: "通知", description: "完成后提醒" }],
};

const ASK_QUESTIONS = [SINGLE_QUESTION, MULTI_QUESTION];
const EXPECTED_ASK_SCHEMA = {
  type: "object",
  properties: {
    q0: {
      type: "string",
      title: "用哪个方案？",
      description: "方案",
      oneOf: [
        { const: "方案 A", title: "方案 A", description: "稳定" },
        { const: "方案 B", title: "方案 B" },
      ],
    },
    q1: {
      type: "array",
      title: "要哪些功能？",
      description: "功能",
      items: {
        anyOf: [
          { const: "导出", title: "导出" },
          { const: "通知", title: "通知", description: "完成后提醒" },
        ],
      },
    },
  },
  required: ["q0", "q1"],
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error("waitFor timed out");
}

/** Wait for an inbound WS frame received after `startIndex`. */
async function waitForInboundAfter(gateway, startIndex, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = gateway.frames.slice(startIndex).find((frame) => frame.inbound && predicate(frame));
    if (found) return found;
    await sleep(20);
  }
  throw new Error("waitForInboundAfter timed out");
}

async function startStack(t, { capabilities = {}, behavior, ticketReuse = false } = {}) {
  const gateway = await startFakeSmartRouter({ behavior });
  t.after(() => gateway.close());
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: gateway.ticket },
  });
  t.after(() => client.close());
  const init = await client.request("initialize", { protocolVersion: 1, clientCapabilities: capabilities });
  return { gateway, client, init };
}

function inboundResponses(gateway, requestId) {
  return gateway.frames.filter(
    (frame) => frame.inbound && frame.type === "chat.permission-response" && frame.requestId === requestId,
  );
}

test("SmartRouter adapter advertises prompt capabilities and available commands without notifications", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const { gateway, client, init } = await startStack(t, { capabilities: { elicitation: { form: {} } } });

  assert.equal(init.agentInfo.name, "smartrouter-acp");
  assert.deepEqual(init.agentCapabilities.promptCapabilities, {
    image: true,
    audio: true,
    embeddedContext: true,
  });
  assert.ok(init.agentCapabilities.sessionCapabilities.resume);
  assert.ok(init.agentCapabilities.sessionCapabilities.close);
  assert.ok(init.agentCapabilities.loadSession);

  const created = await client.request("session/new", { cwd: "/tmp/sr-extra-caps", mcpServers: [] });
  assert.deepEqual(created.availableCommands, [COMPACT_COMMAND]);
  assert.equal(
    client.notifications.length,
    0,
    "session/new must not publish available_commands_update as a notification",
  );

  // A resumed Claude session returns the same commands and stays notification-free.
  const resumed = await client.request("session/resume", { sessionId: created.sessionId, cwd: "/tmp/sr-extra-caps", mcpServers: [] });
  assert.deepEqual(resumed.availableCommands, [COMPACT_COMMAND]);
  assert.equal(client.notifications.length, 0, "session/resume must not emit notifications");

  const project = gateway.projects[0];
  gateway.makeSession(project, "codex", "sess-codex-1", "Codex", []);
  gateway.makeSession(project, "agy", "sess-agy-1", "Antigravity", []);

  const resumedCodex = await client.request("session/resume", { sessionId: "sess-codex-1", cwd: "/tmp/sr-extra-caps", mcpServers: [] });
  assert.deepEqual(resumedCodex.availableCommands, [], "Codex has no native slash commands");
  const resumedAgy = await client.request("session/resume", { sessionId: "sess-agy-1", cwd: "/tmp/sr-extra-caps", mcpServers: [] });
  assert.deepEqual(resumedAgy.availableCommands, [COMPACT_COMMAND], "Antigravity supports /compact");
  assert.equal(client.notifications.length, 0);

  // session/load replays history but still carries the command list in its result.
  gateway.sessions.get("sess-codex-1").messages = [{ id: "cx1", kind: "text", role: "assistant", content: "codex hi" }];
  const loaded = await client.request("session/load", { sessionId: "sess-codex-1", cwd: "/tmp/sr-extra-caps", mcpServers: [] });
  assert.deepEqual(loaded.availableCommands, []);
  assert.equal(client.notifications.length, 1);
  assert.equal(client.notifications[0].update.sessionUpdate, "agent_message_chunk");
  assert.equal(client.notifications[0].update.content.text, "codex hi");
  assert.ok(
    client.notifications.every((p) => p.update.sessionUpdate !== "available_commands_update"),
    "commands travel in the session/new|resume|load result, never as notifications",
  );

  assert.deepEqual(availableCommandsFor("claude"), [COMPACT_COMMAND]);
  assert.deepEqual(availableCommandsFor("agy"), [COMPACT_COMMAND]);
  assert.deepEqual(availableCommandsFor("codex"), []);
});

test("SmartRouter adapter maps AskUserQuestion to ACP form elicitation (accept/decline/cancel/error)", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");

  const dispatch = async ({ frame, send, gateway }) => {
    const branch = frame.content;
    const requestId = `req-${branch}`;
    send({ kind: "cf_dispatched", clientMessageId: frame.clientMessageId });
    if (branch === "ask-accept" || branch === "ask-decline" || branch === "ask-cancel" || branch === "ask-error") {
      send({ kind: "stream_delta", content: "想问你", seq: 1 });
      const mark = gateway.frames.length;
      send({ kind: "permission_request", requestId, toolName: "AskUserQuestion", input: { questions: ASK_QUESTIONS } });
      await waitForInboundAfter(gateway, mark, (f) => f.type === "chat.permission-response" && f.requestId === requestId);
      send({ kind: "permission_resolved", requestId });
      send({ kind: "text", role: "assistant", content: "已处理" });
      send({ kind: "complete" });
      return true;
    }
    return false;
  };

  const { gateway, client } = await startStack(t, {
    capabilities: { elicitation: { form: {} } },
    behavior: { dispatch },
  });

  let reply = null;
  client.onServerRequest = (msg) => {
    if (!reply) return;
    const action = reply(msg);
    if (!action) return;
    if (action.error) {
      client.child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: action.error } }) + "\n",
      );
      return;
    }
    client.respond(msg.id, action.result);
  };

  const created = await client.request("session/new", { cwd: "/tmp/sr-extra-ask", mcpServers: [] });

  // Accept: schema shape and answers keyed by the original question text.
  let captured = null;
  reply = (msg) => {
    assert.equal(msg.method, "elicitation/create");
    assert.equal(msg.params.toolCallId, "req-ask-accept");
    captured = msg;
    return { result: { action: "accept", content: { q0: "方案 A", q1: ["导出", "通知"] } } };
  };
  const accepted = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "ask-accept" }] });
  assert.equal(accepted.stopReason, "end_turn");
  assert.ok(captured, "the adapter asked the client through elicitation/create");
  assert.equal(captured.params.mode, "form");
  assert.equal(captured.params.sessionId, created.sessionId);
  assert.equal(typeof captured.params.message, "string");
  assert.deepEqual(captured.params.requestedSchema, EXPECTED_ASK_SCHEMA);
  assert.deepEqual(buildQuestionSchema(EXPECTED_ASK_SCHEMA.required.map((key) => ASK_QUESTIONS[Number(key.slice(1))])), EXPECTED_ASK_SCHEMA);
  const acceptResponse = inboundResponses(gateway, "req-ask-accept").at(-1);
  assert.equal(acceptResponse.allow, true);
  assert.deepEqual(acceptResponse.updatedInput, { questions: ASK_QUESTIONS, answers: { "用哪个方案？": "方案 A", "要哪些功能？": "导出, 通知" } });
  assert.ok(
    !client.serverRequests.some((r) => r.method === "session/request_permission" && r.params.toolCall.toolCallId === "req-ask-accept"),
    "with form elicitation capability AskUserQuestion never falls back to request_permission",
  );

  // Decline: skip the question.
  reply = (msg) => {
    assert.equal(msg.method, "elicitation/create");
    return { result: { action: "decline" } };
  };
  await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "ask-decline" }] });
  const declineResponse = inboundResponses(gateway, "req-ask-decline").at(-1);
  assert.equal(declineResponse.allow, false);
  assert.equal(declineResponse.message, "用户跳过了这个问题");
  assert.equal(declineResponse.updatedInput, undefined);

  // Cancel: tool-level cancel resolves the SmartRouter request as not allowed.
  reply = (msg) => {
    assert.equal(msg.method, "elicitation/create");
    return { result: { action: "cancel" } };
  };
  await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "ask-cancel" }] });
  const cancelResponse = inboundResponses(gateway, "req-ask-cancel").at(-1);
  assert.equal(cancelResponse.allow, false);
  assert.equal(cancelResponse.message, "用户取消了提问");
  assert.equal(cancelResponse.updatedInput, undefined);

  // Error response: still answers SmartRouter so the turn cannot hang.
  reply = (msg) => {
    assert.equal(msg.method, "elicitation/create");
    return { error: "boom" };
  };
  await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "ask-error" }] });
  const errorResponse = inboundResponses(gateway, "req-ask-error").at(-1);
  assert.equal(errorResponse.allow, false);
  assert.equal(errorResponse.message, "提问请求失败");
});

test("SmartRouter adapter cleans up pending questions on resolved/turn-end and handles reconnect payloads", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");

  const seen = [];
  let activeClient = null;
  const countFor = (requestId) => seen.filter((entry) => entry.requestId === requestId).length;

  const dispatch = async ({ frame, send, gateway }) => {
    const branch = frame.content;
    send({ kind: "cf_dispatched", clientMessageId: frame.clientMessageId });
    if (branch === "ask-resolved") {
      send({ kind: "permission_request", requestId: "req-resolved", _toolName: "AskUserQuestion", _input: { questions: [SINGLE_QUESTION] } });
      await waitFor(() => countFor("req-resolved") >= 1);
      const first = seen.find((entry) => entry.requestId === "req-resolved");
      send({ kind: "permission_resolved", requestId: "req-resolved" });
      await waitFor(() => activeClient.notificationLog.some((m) => m.method === "$/cancel_request" && m.params?.requestId === first.id));
      const mark2 = gateway.frames.length;
      send({ kind: "permission_request", requestId: "req-resolved", toolName: "AskUserQuestion", input: { questions: [SINGLE_QUESTION] } });
      await waitForInboundAfter(gateway, mark2, (f) => f.type === "chat.permission-response" && f.requestId === "req-resolved");
      send({ kind: "permission_resolved", requestId: "req-resolved" });
      send({ kind: "complete" });
      return true;
    }
    if (branch === "ask-reconnect") {
      const mark = gateway.frames.length;
      send({
        kind: "chat_subscribed",
        isProcessing: true,
        pendingPermissions: [{ requestId: "req-reconnect", _toolName: "AskUserQuestion", _input: { questions: [SINGLE_QUESTION] } }],
      });
      await waitForInboundAfter(gateway, mark, (f) => f.type === "chat.permission-response" && f.requestId === "req-reconnect");
      send({ kind: "complete" });
      return true;
    }
    if (branch === "ask-turnend") {
      send({ kind: "permission_request", requestId: "req-turn", toolName: "AskUserQuestion", input: { questions: [SINGLE_QUESTION] } });
      send({ kind: "complete" });
      return true;
    }
    if (branch === "ask-turnend-reuse") {
      const mark = gateway.frames.length;
      send({ kind: "permission_request", requestId: "req-turn", toolName: "AskUserQuestion", input: { questions: [SINGLE_QUESTION] } });
      await waitForInboundAfter(gateway, mark, (f) => f.type === "chat.permission-response" && f.requestId === "req-turn");
      send({ kind: "complete" });
      return true;
    }
    if (branch === "ask-cancelled-frame") {
      send({ kind: "permission_request", requestId: "req-cancel-frame", toolName: "AskUserQuestion", input: { questions: [SINGLE_QUESTION] } });
      await waitFor(() => seen.some((entry) => entry.requestId === "req-cancel-frame"));
      const first = seen.find((entry) => entry.requestId === "req-cancel-frame");
      send({ kind: "permission_cancelled", requestId: "req-cancel-frame" });
      await waitFor(() =>
        activeClient.notificationLog.some((m) => m.method === "$/cancel_request" && m.params?.requestId === first.id),
      );
      // A later request with the same requestId must be accepted again.
      const mark = gateway.frames.length;
      send({ kind: "permission_request", requestId: "req-cancel-frame", toolName: "AskUserQuestion", input: { questions: [SINGLE_QUESTION] } });
      await waitForInboundAfter(gateway, mark, (f) => f.type === "chat.permission-response" && f.requestId === "req-cancel-frame");
      send({ kind: "complete" });
      return true;
    }
    if (branch === "ask-abort") {
      const mark = gateway.frames.length;
      send({ kind: "permission_request", requestId: "req-abort", toolName: "AskUserQuestion", input: { questions: [SINGLE_QUESTION] } });
      await waitFor(() => gateway.frames.slice(mark).some((f) => f.inbound && f.type === "chat.abort" && f.sessionId === frame.sessionId));
      send({ kind: "complete", aborted: true });
      return true;
    }
    return false;
  };

  const { gateway, client } = await startStack(t, {
    capabilities: { elicitation: { form: {} } },
    behavior: { dispatch },
  });
  activeClient = client;
  client.onServerRequest = (msg) => {
    if (msg.method !== "elicitation/create") return;
    const requestId = msg.params.toolCallId;
    seen.push({ requestId, id: msg.id, params: msg.params });
    if (requestId === "req-resolved") {
      // First request is withdrawn by SmartRouter (permission_resolved); the
      // second one after the retry must be the one that gets answered.
      if (countFor("req-resolved") >= 2) client.respond(msg.id, { action: "accept", content: { q0: "方案 A" } });
      return;
    }
    if (requestId === "req-reconnect") {
      client.respond(msg.id, { action: "accept", content: { q0: "方案 B" } });
      return;
    }
    if (requestId === "req-turn") {
      // First turn ends while the question is still pending; only answer the
      // question from the reused requestId on the second turn.
      if (countFor("req-turn") >= 2) client.respond(msg.id, { action: "accept", content: { q0: "方案 B" } });
      return;
    }
    if (requestId === "req-cancel-frame") {
      // First request is cancelled on the SmartRouter side; answer the second.
      if (countFor("req-cancel-frame") >= 2) client.respond(msg.id, { action: "accept", content: { q0: "方案 A" } });
      return;
    }
    if (requestId === "req-abort") return;
  };

  const created = await client.request("session/new", { cwd: "/tmp/sr-extra-cleanup", mcpServers: [] });

  // permission_resolved removes the pending entry and withdraws the ACP card.
  const resolved = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "ask-resolved" }] });
  assert.equal(resolved.stopReason, "end_turn");
  const resolvedRequests = seen.filter((entry) => entry.requestId === "req-resolved");
  assert.equal(resolvedRequests.length, 2, "the same requestId can be asked again after resolution");
  assert.ok(
    client.notificationLog.some((m) => m.method === "$/cancel_request" && m.params?.requestId === resolvedRequests[0].id),
    "resolving the SmartRouter request withdraws the stale ACP elicitation",
  );
  const resolvedAnswer = inboundResponses(gateway, "req-resolved").at(-1);
  assert.equal(resolvedAnswer.allow, true);
  assert.deepEqual(resolvedAnswer.updatedInput.answers, { "用哪个方案？": "方案 A" });

  // chat_subscribed pendingPermissions uses the desktop client's _toolName/_input names.
  const reconnectPrompt = client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "ask-reconnect" }] });
  await reconnectPrompt;
  const reconnectRequest = seen.find((entry) => entry.requestId === "req-reconnect");
  assert.ok(reconnectRequest, "_toolName/_input pendingPermissions are recognized as AskUserQuestion");
  assert.equal(reconnectRequest.params.requestedSchema.properties.q0.oneOf.length, 2);
  const reconnectAnswer = inboundResponses(gateway, "req-reconnect").at(-1);
  assert.equal(reconnectAnswer.allow, true);
  assert.deepEqual(reconnectAnswer.updatedInput, { questions: [SINGLE_QUESTION], answers: { "用哪个方案？": "方案 B" } });

  // Finishing a turn withdraws questions that were still pending.
  const ended = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "ask-turnend" }] });
  assert.equal(ended.stopReason, "end_turn");
  const firstTurnRequest = seen.find((entry) => entry.requestId === "req-turn");
  assert.ok(firstTurnRequest);
  await waitFor(() =>
    client.notificationLog.some((m) => m.method === "$/cancel_request" && m.params?.requestId === firstTurnRequest.id),
  );
  assert.equal(countFor("req-turn"), 1);

  // Reusing the requestId on the next turn proves the pending entry was cleaned.
  const reused = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "ask-turnend-reuse" }] });
  assert.equal(reused.stopReason, "end_turn");
  assert.equal(countFor("req-turn"), 2);
  const reusedAnswer = inboundResponses(gateway, "req-turn").at(-1);
  assert.equal(reusedAnswer.allow, true);
  assert.deepEqual(reusedAnswer.updatedInput.answers, { "用哪个方案？": "方案 B" });

  // permission_cancelled cleans the pending entry too and withdraws the card.
  const cancelledFrame = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "ask-cancelled-frame" }] });
  assert.equal(cancelledFrame.stopReason, "end_turn");
  const cancelledRequests = seen.filter((entry) => entry.requestId === "req-cancel-frame");
  assert.equal(cancelledRequests.length, 2, "a cancelled permission request can be asked again");
  assert.ok(
    client.notificationLog.some((m) => m.method === "$/cancel_request" && m.params?.requestId === cancelledRequests[0].id),
    "permission_cancelled withdraws the stale ACP elicitation",
  );
  const cancelledFrameAnswer = inboundResponses(gateway, "req-cancel-frame").at(-1);
  assert.equal(cancelledFrameAnswer.allow, true);
  assert.deepEqual(cancelledFrameAnswer.updatedInput.answers, { "用哪个方案？": "方案 A" });

  // Aborting the turn while a question is still pending withdraws the card and
  // answers the prompt with stopReason "cancelled".
  const abortPending = client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "ask-abort" }] }, 15000);
  await waitFor(() => seen.some((entry) => entry.requestId === "req-abort"));
  const aborted = seen.find((entry) => entry.requestId === "req-abort");
  client.notify("session/cancel", { sessionId: created.sessionId });
  const abortedResult = await abortPending;
  assert.equal(abortedResult.stopReason, "cancelled");
  await waitFor(() =>
    client.notificationLog.some((m) => m.method === "$/cancel_request" && m.params?.requestId === aborted.id),
  );
  assert.equal(countFor("req-abort"), 1);
});

test("SmartRouter adapter falls back to request_permission for AskUserQuestion without form capability", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const input = { questions: [SINGLE_QUESTION] };
  const dispatch = async ({ frame, send, gateway }) => {
    send({ kind: "cf_dispatched", clientMessageId: frame.clientMessageId });
    const mark = gateway.frames.length;
    send({ kind: "permission_request", requestId: "req-fallback", toolName: "AskUserQuestion", _input: input });
    await waitForInboundAfter(gateway, mark, (f) => f.type === "chat.permission-response" && f.requestId === "req-fallback");
    send({ kind: "permission_resolved", requestId: "req-fallback" });
    send({ kind: "complete" });
    return true;
  };
  const { gateway, client } = await startStack(t, { capabilities: {}, behavior: { dispatch } });
  let permissionRequest = null;
  client.onServerRequest = (msg) => {
    if (msg.method === "session/request_permission") {
      permissionRequest = msg;
      client.respond(msg.id, { outcome: { outcome: "selected", optionId: "allow" } });
    }
  };
  const created = await client.request("session/new", { cwd: "/tmp/sr-extra-fallback", mcpServers: [] });
  const result = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "ask" }] });
  assert.equal(result.stopReason, "end_turn");
  assert.ok(permissionRequest, "without elicitation.form the adapter asks for permission instead");
  assert.equal(permissionRequest.params.toolCall.title, "AskUserQuestion");
  assert.deepEqual(permissionRequest.params.toolCall.rawInput, input);
  assert.deepEqual(permissionRequest.params.options, [
    { optionId: "allow", name: "允许", kind: "allow_once" },
    { optionId: "reject", name: "拒绝", kind: "reject_once" },
  ]);
  assert.ok(!client.serverRequests.some((r) => r.method === "elicitation/create"));
  const answer = inboundResponses(gateway, "req-fallback").at(-1);
  assert.equal(answer.allow, true);
  assert.deepEqual(answer.updatedInput, input);
});

test("SmartRouter adapter renders ExitPlanMode and forwards updatedInput for normal permissions", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");

  const dispatch = async ({ frame, send, gateway }) => {
    const branch = frame.content;
    send({ kind: "cf_dispatched", clientMessageId: frame.clientMessageId });
    if (branch === "plan-reject" || branch === "plan-approve" || branch === "perm-normal") {
      const requestId = branch === "plan-reject" ? "req-plan-1" : branch === "plan-approve" ? "req-plan-2" : "req-perm-1";
      const mark = gateway.frames.length;
      if (branch === "perm-normal") {
        send({ kind: "permission_request", requestId, toolName: "Bash", input: { command: "ls -la" } });
      } else {
        send({ kind: "permission_request", requestId, toolName: "ExitPlanMode", input: PLAN_INPUT });
      }
      await waitForInboundAfter(gateway, mark, (f) => f.type === "chat.permission-response" && f.requestId === requestId);
      send({ kind: "permission_resolved", requestId });
      send({ kind: "complete" });
      return true;
    }
    if (branch === "plan-reconnect" || branch === "perm-reconnect") {
      const requestId = branch === "plan-reconnect" ? "req-plan-3" : "req-perm-2";
      const pending =
        branch === "plan-reconnect"
          ? { requestId, _toolName: "ExitPlanMode", _input: PLAN_INPUT }
          : { requestId, _toolName: "Bash", _input: { command: "pwd" } };
      const mark = gateway.frames.length;
      send({ kind: "chat_subscribed", isProcessing: true, pendingPermissions: [pending] });
      await waitForInboundAfter(gateway, mark, (f) => f.type === "chat.permission-response" && f.requestId === requestId);
      send({ kind: "complete" });
      return true;
    }
    return false;
  };

  const { gateway, client } = await startStack(t, { behavior: { dispatch } });
  let optionId = "allow";
  client.onServerRequest = (msg) => {
    if (msg.method === "session/request_permission") {
      client.respond(msg.id, { outcome: { outcome: "selected", optionId } });
    }
  };
  const created = await client.request("session/new", { cwd: "/tmp/sr-extra-plan", mcpServers: [] });
  const run = async (text) => {
    const before = client.serverRequests.length;
    const result = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text }] });
    assert.equal(result.stopReason, "end_turn");
    return client.serverRequests[before];
  };

  // Reject a plan: dedicated card title, rawInput plan and reject wording.
  optionId = "reject";
  const rejected = await run("plan-reject");
  assert.equal(rejected.method, "session/request_permission");
  assert.equal(rejected.params.toolCall.title, "计划，等你确认");
  assert.equal(rejected.params.toolCall.rawInput, PLAN_TEXT);
  assert.deepEqual(rejected.params.options, [
    { optionId: "allow", name: "批准并执行", kind: "allow_once" },
    { optionId: "reject", name: "继续修改计划", kind: "reject_once" },
  ]);
  const rejectedAnswer = inboundResponses(gateway, "req-plan-1").at(-1);
  assert.equal(rejectedAnswer.allow, false);
  assert.equal(rejectedAnswer.message, "用户没有批准这个计划，请继续规划");
  assert.equal(rejectedAnswer.updatedInput, undefined);

  // Approve a plan: updatedInput keeps the original plan input.
  optionId = "allow";
  const approved = await run("plan-approve");
  assert.equal(approved.params.toolCall.title, "计划，等你确认");
  const approvedAnswer = inboundResponses(gateway, "req-plan-2").at(-1);
  assert.equal(approvedAnswer.allow, true);
  assert.deepEqual(approvedAnswer.updatedInput, PLAN_INPUT);

  // Reconnect pendingPermissions using _toolName/_input for ExitPlanMode.
  optionId = "reject";
  const reconnectedPlan = await run("plan-reconnect");
  assert.equal(reconnectedPlan.params.toolCall.title, "计划，等你确认");
  assert.equal(reconnectedPlan.params.toolCall.rawInput, PLAN_TEXT);
  assert.equal(inboundResponses(gateway, "req-plan-3").at(-1).message, "用户没有批准这个计划，请继续规划");

  // Normal permission: allow carries updatedInput from frame.input.
  optionId = "allow";
  const normal = await run("perm-normal");
  assert.equal(normal.params.toolCall.title, "Bash");
  assert.deepEqual(normal.params.toolCall.rawInput, { command: "ls -la" });
  assert.deepEqual(normal.params.options.map((o) => o.name), ["允许", "拒绝"]);
  const normalAnswer = inboundResponses(gateway, "req-perm-1").at(-1);
  assert.equal(normalAnswer.allow, true);
  assert.deepEqual(normalAnswer.updatedInput, { command: "ls -la" });

  // Normal permission via reconnect pendingPermissions with _toolName/_input.
  optionId = "allow";
  const reconnected = await run("perm-reconnect");
  assert.equal(reconnected.params.toolCall.title, "Bash");
  assert.deepEqual(reconnected.params.toolCall.rawInput, { command: "pwd" });
  const reconnectedAnswer = inboundResponses(gateway, "req-perm-2").at(-1);
  assert.equal(reconnectedAnswer.allow, true);
  assert.deepEqual(reconnectedAnswer.updatedInput, { command: "pwd" });
});

test("SmartRouter adapter turns live TodoWrite updates into ACP plan updates", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const dispatch = async ({ frame, send }) => {
    send({ kind: "cf_dispatched", clientMessageId: frame.clientMessageId });
    send({ kind: "stream_delta", content: "开始", seq: 1 });
    send({
      kind: "tool_use",
      toolId: "todo-live-1",
      toolName: "TodoWrite",
      toolInput: {
        todos: [
          { content: "写测试", activeForm: "正在写测试", status: "in_progress" },
          { content: "完成", status: "completed", priority: "high" },
          { content: "收尾", status: "pending", priority: "low" },
        ],
      },
    });
    send({ kind: "tool_result", toolId: "todo-live-1", toolResult: { content: "Todos modified", isError: false } });
    send({ kind: "tool_use", toolId: "read-live-1", toolName: "Read", toolInput: { path: "a.txt" } });
    send({ kind: "tool_result", toolId: "read-live-1", toolResult: { content: "内容", isError: false } });
    send({ kind: "complete" });
    return true;
  };
  const { client } = await startStack(t, { behavior: { dispatch } });
  const created = await client.request("session/new", { cwd: "/tmp/sr-extra-todo", mcpServers: [] });
  const result = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "todo" }] });
  assert.equal(result.stopReason, "end_turn");

  const plans = client.notifications.filter((p) => p.update.sessionUpdate === "plan");
  assert.equal(plans.length, 1);
  assert.deepEqual(plans[0].update.entries, [
    { content: "写测试", priority: "medium", status: "in_progress" },
    { content: "完成", priority: "high", status: "completed" },
    { content: "收尾", priority: "low", status: "pending" },
  ]);
  assert.ok(
    !client.notifications.some((p) => ["tool_call", "tool_call_update"].includes(p.update.sessionUpdate) && p.update.toolCallId === "todo-live-1"),
    "TodoWrite never shows a generic tool_call/tool_result",
  );
  assert.ok(client.notifications.some((p) => p.update.sessionUpdate === "tool_call" && p.update.toolCallId === "read-live-1"));
  assert.ok(client.notifications.some((p) => p.update.sessionUpdate === "tool_call_update" && p.update.toolCallId === "read-live-1"));
});

test("SmartRouter adapter converts compact/summary/attachment/TodoWrite history and suppresses TodoWrite results", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");

  // Unit checks for historyUpdate.
  assert.deepEqual(historyUpdate({ kind: "text", role: "user", content: "看附件", images: [{ name: "a.png" }, { path: "/srv/x/b.jpg" }], files: [{ name: "doc.pdf" }] }, 0), {
    sessionUpdate: "user_message_chunk",
    content: { type: "text", text: "看附件\n📎 a.png\n📎 b.jpg\n📎 doc.pdf" },
  });
  assert.deepEqual(historyUpdate({ kind: "text", role: "user", content: "", images: [{ name: "only.png" }] }, 1), {
    sessionUpdate: "user_message_chunk",
    content: { type: "text", text: "📎 only.png" },
  });
  const compactDone = historyUpdate(
    { kind: "text", role: "assistant", content: "", compact: { phase: "done", trigger: "manual", preTokens: 1000, postTokens: 300, durationMs: 1200 } },
    2,
  );
  assert.equal(compactDone.sessionUpdate, "agent_message_chunk");
  assert.match(compactDone.content.text, /^\[上下文压缩\]/);
  assert.match(compactDone.content.text, /手动压缩/);
  assert.match(compactDone.content.text, /1000 → 300 tokens/);
  assert.match(compactDone.content.text, /1\.2 秒/);
  assert.ok(!compactDone.content.text.includes("phase") && !compactDone.content.text.includes("{"));
  assert.deepEqual(compactDone._meta["acp-remote.compaction"], {
    status: "done",
    trigger: "manual",
    preTokens: 1000,
    postTokens: 300,
    durationMs: 1200,
  });
  const compactFailed = historyUpdate(
    { kind: "text", role: "assistant", content: "", compact: { phase: "failed", trigger: "auto", error: "超时" } },
    3,
  );
  assert.match(compactFailed.content.text, /\[上下文压缩\]/);
  assert.match(compactFailed.content.text, /自动压缩失败：超时/);
  assert.deepEqual(compactFailed._meta["acp-remote.compaction"], {
    status: "failed",
    trigger: "auto",
    error: "超时",
  });
  const compactRunning = historyUpdate({ kind: "text", role: "assistant", content: "", compact: { phase: "running" } }, 4);
  assert.match(compactRunning.content.text, /进行中/);
  assert.deepEqual(compactRunning._meta["acp-remote.compaction"], { status: "running" });
  assert.deepEqual(
    historyUpdate({ kind: "text", role: "assistant", content: "摘要正文", isCompactSummary: true }, 5),
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "摘要正文" } },
  );

  const suppressed = new Set();
  const todoUse = { kind: "tool_use", toolId: "todo-h1", toolName: "TodoWrite", toolInput: { todos: [{ content: "步骤一", status: "pending", priority: "high" }] } };
  assert.deepEqual(historyUpdate(todoUse, 6, { suppressedToolIds: suppressed }), {
    sessionUpdate: "plan",
    entries: [{ content: "步骤一", priority: "high", status: "pending" }],
  });
  assert.equal(historyUpdate({ kind: "tool_result", toolId: "todo-h1", toolResult: { content: "ok", isError: false } }, 7, { suppressedToolIds: suppressed }), null);
  const bash = historyUpdate({ kind: "tool_use", toolId: "bash-h1", toolName: "Bash", toolInput: { command: "pwd" } }, 8, { suppressedToolIds: suppressed });
  assert.equal(bash.sessionUpdate, "tool_call");
  assert.equal(bash.title, "Bash");
  assert.equal(bash.kind, "execute");
  assert.equal(bash.status, "pending");
  assert.equal(historyUpdate({ kind: "tool_result", toolId: "bash-h1", toolResult: { content: "/tmp", isError: false } }, 9, { suppressedToolIds: suppressed }).status, "completed");
  assert.equal(historyUpdate({ kind: "thinking", content: "思考" }, 10).sessionUpdate, "agent_thought_chunk");
  assert.equal(historyUpdate({ kind: "error", content: "坏了" }, 11).content.text, "\n[错误] 坏了\n");

  // Replay through session/load.
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: gateway.ticket },
  });
  t.after(() => client.close());
  await client.request("initialize", { protocolVersion: 1 });
  const project = { projectId: "p-history", path: "/srv/projects/history", displayName: "history", sessions: [], localFolder: null };
  gateway.projects.push(project);
  gateway.makeSession(project, "claude", "sess-history-1", "历史", [
    { id: "m1", kind: "text", role: "user", content: "看历史", images: [{ name: "a.png" }], files: [{ name: "notes.txt" }] },
    { id: "m2", kind: "tool_use", toolId: "todo-h2", toolName: "TodoWrite", toolInput: { todos: [{ content: "历史步骤", status: "completed" }] } },
    { id: "m3", kind: "tool_result", toolId: "todo-h2", toolResult: { content: "ok", isError: false } },
    { id: "m4", kind: "text", role: "assistant", content: "", compact: { phase: "done", trigger: "auto", preTokens: 2000, postTokens: 500 } },
    { id: "m5", kind: "text", role: "assistant", content: "历史摘要", isCompactSummary: true },
    { id: "m6", kind: "text", role: "assistant", content: "旧回答" },
  ]);

  const loaded = await client.request("session/load", { sessionId: "sess-history-1", cwd: "/tmp/sr-extra-history", mcpServers: [] });
  assert.deepEqual(loaded.availableCommands, [COMPACT_COMMAND]);
  const updates = client.notifications.map((p) => p.update);
  assert.ok(updates.every((u) => u.sessionUpdate !== "available_commands_update"));
  assert.equal(updates[0].sessionUpdate, "user_message_chunk");
  assert.equal(updates[0].content.text, "看历史\n📎 a.png\n📎 notes.txt");
  assert.equal(updates[1].sessionUpdate, "plan");
  assert.deepEqual(updates[1].entries, [{ content: "历史步骤", priority: "medium", status: "completed" }]);
  assert.ok(!updates.some((u) => u.sessionUpdate === "tool_call" && u.toolCallId === "todo-h2"));
  assert.ok(!updates.some((u) => u.sessionUpdate === "tool_call_update" && u.toolCallId === "todo-h2"));
  assert.equal(updates[2].sessionUpdate, "agent_message_chunk");
  assert.match(updates[2].content.text, /\[上下文压缩\]/);
  assert.equal(updates[2]._meta["acp-remote.compaction"].status, "done");
  assert.equal(updates[2]._meta["acp-remote.compaction"].id, "m4");
  assert.equal(updates[2]._meta["acp-remote.compaction"].postTokens, 500);
  assert.equal(updates[3].sessionUpdate, "agent_message_chunk");
  assert.equal(updates[3].content.text, "历史摘要");
  assert.equal(updates[4].sessionUpdate, "agent_message_chunk");
  assert.equal(updates[4].content.text, "旧回答");
  assert.equal(updates.length, 5);
});

test("SmartRouter adapter emits structured live compaction and prefers postTokens usage", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const gateway = await startFakeSmartRouter({
    behavior: {
      dispatch: async ({ frame, send, session }) => {
        send({ kind: "cf_dispatched", clientMessageId: frame.clientMessageId });
        send({ kind: "text", compact: { phase: "running", trigger: "manual" } });
        send({ kind: "text", compact: { phase: "done", trigger: "manual", preTokens: 1200, postTokens: 300, durationMs: 1500 } });
        // The gateway still reports the pre-compaction counters at turn end.
        session.tokenUsage = { used: 1200, total: 4000 };
        send({ kind: "complete" });
        return true;
      },
    },
  });
  t.after(() => gateway.close());
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: gateway.ticket },
  });
  t.after(() => client.close());
  await client.request("initialize", { protocolVersion: 1 });
  const { sessionId } = await client.request("session/new", { cwd: "/tmp/sr-extra-live-compact", mcpServers: [] });
  const result = await client.request("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "/compact" }],
  });
  assert.equal(result.stopReason, "end_turn");

  const compactNotices = client.notifications
    .filter((p) => p.update._meta?.["acp-remote.compaction"])
    .map((p) => p.update);
  assert.equal(compactNotices.length, 2);
  const running = compactNotices[0]._meta["acp-remote.compaction"];
  const done = compactNotices[1]._meta["acp-remote.compaction"];
  assert.equal(running.status, "running");
  assert.equal(done.status, "done");
  assert.ok(running.id && running.id === done.id, "the done update patches the running block by id");
  assert.equal(done.preTokens, 1200);
  assert.equal(done.postTokens, 300);
  assert.equal(done.durationMs, 1500);
  assert.match(compactNotices[1].content.text, /1200 → 300 tokens/);

  const usage = client.notifications.find((p) => p.update.sessionUpdate === "usage_update");
  assert.ok(usage);
  assert.equal(usage.update.used, 300, "post-compaction tokens override the stale gateway counters");
  assert.equal(usage.update.size, 4000);
});

test("SmartRouter adapter emits usage_update before completing turns and tolerates usage read failures", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");

  // The usage timeout is unref'ed. Keep the gateway listening while testing it.
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());

  // Unit checks for the 3s bounded usage read.
  assert.deepEqual(
    await readTokenUsage(
      {
        messages: async (sessionId, options) => {
          assert.equal(sessionId, "s");
          assert.equal(options.limit, 20);
          assert.equal(options.offset, 0);
          assert.equal(options.timeoutMs, 40);
          return { tokenUsage: { used: 5, total: 10 } };
        },
      },
      "s",
      { timeoutMs: 40 },
    ),
    { used: 5, size: 10 },
  );
  assert.equal(await readTokenUsage({ messages: async () => ({ messages: [] }) }, "s", { timeoutMs: 40 }), null);
  assert.equal(await readTokenUsage({ messages: async () => ({ tokenUsage: { used: "bad", total: 1 } }) }, "s", { timeoutMs: 40 }), null);
  await assert.rejects(
    readTokenUsage({ messages: () => new Promise(() => {}) }, "s", { timeoutMs: 40 }),
    /超时/,
  );
  await assert.rejects(readTokenUsage({ messages: async () => { throw new Error("boom"); } }, "s", { timeoutMs: 40 }), /boom/);

  // Success: normal completion.
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: gateway.ticket },
  });
  t.after(() => client.close());
  await client.request("initialize", { protocolVersion: 1 });
  const created = await client.request("session/new", { cwd: "/tmp/sr-extra-usage", mcpServers: [] });
  const session = gateway.sessions.get(created.sessionId);
  session.tokenUsage = { used: 1234, total: 8000 };
  const first = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "hello" }] });
  assert.equal(first.stopReason, "end_turn");
  const firstUsage = client.notifications.find((p) => p.update.sessionUpdate === "usage_update" && p.update.used === 1234);
  assert.ok(firstUsage, "usage_update is already delivered by the time the prompt result resolves");
  assert.equal(firstUsage.sessionId, created.sessionId);
  assert.equal(firstUsage.update.size, 8000);
  assert.ok(gateway.requests.some((r) => r.method === "GET" && r.path === `/v1/sessions/${created.sessionId}/messages`));

  // Aborted turn: complete(aborted) still reports usage before the cancelled result.
  session.tokenUsage = { used: 500, total: 4000 };
  const pending = client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "please cancel" }] }, 15000);
  await waitFor(() => gateway.frames.some((f) => f.inbound && f.type === "chat.send" && f.content === "please cancel"));
  client.notify("session/cancel", { sessionId: created.sessionId });
  const cancelled = await pending;
  assert.equal(cancelled.stopReason, "cancelled");
  const abortedUsage = client.notifications.find((p) => p.update.sessionUpdate === "usage_update" && p.update.used === 500);
  assert.ok(abortedUsage, "aborted complete still emits usage_update before ending the turn");
  assert.equal(abortedUsage.update.size, 4000);

  // Failure: the usage read fails (session disappears), the turn still ends promptly.
  const failGateway = await startFakeSmartRouter({
    behavior: {
      dispatch: async ({ frame, send, gateway: gw }) => {
        send({ kind: "cf_dispatched", clientMessageId: frame.clientMessageId });
        gw.sessions.delete(frame.sessionId);
        send({ kind: "stream_delta", content: "ok", seq: 1 });
        send({ kind: "complete" });
        return true;
      },
    },
  });
  t.after(() => failGateway.close());
  const failClient = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: failGateway.ticket },
  });
  t.after(() => failClient.close());
  await failClient.request("initialize", { protocolVersion: 1 });
  const failSession = await failClient.request("session/new", { cwd: "/tmp/sr-extra-usage-fail", mcpServers: [] });
  const startedAt = Date.now();
  const failed = await failClient.request("session/prompt", { sessionId: failSession.sessionId, prompt: [{ type: "text", text: "any" }] });
  assert.equal(failed.stopReason, "end_turn");
  assert.ok(Date.now() - startedAt < 3000, "usage read failure must not stall the turn");
  assert.ok(!failClient.notifications.some((p) => p.update.sessionUpdate === "usage_update"));
});

test("SmartRouter ignores a late idle subscription snapshot after dispatch", async (t) => {
  if (!pluginDir) return t.skip("SmartRouter plugin checkout not found");
  const gateway = await startFakeSmartRouter({
    behavior: {
      dispatch: async ({ frame, send }) => {
        send({ kind: "cf_dispatched", clientMessageId: frame.clientMessageId });
        send({ kind: "chat_subscribed", isProcessing: false });
        send({ kind: "stream_delta", content: "reply", seq: 1 });
        send({ kind: "complete" });
        return true;
      },
    },
  });
  t.after(() => gateway.close());
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: gateway.ticket },
  });
  t.after(() => client.close());
  await client.request("initialize", { protocolVersion: 1 });
  const { sessionId } = await client.request("session/new", { cwd: "/tmp/sr-first", mcpServers: [] });
  const result = await client.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "hello" }] });
  assert.equal(result.stopReason, "end_turn");
  assert.deepEqual(client.notifications.filter(p => p.update.sessionUpdate === "agent_message_chunk")
    .map(p => p.update.content.text), ["reply"]);
  assert.equal(gateway.frames.filter(f => f.inbound && f.type === "chat.subscribe").length, 1);
});

test("SmartRouter ends a dispatched turn on idle after a real reconnect", async (t) => {
  if (!pluginDir) return t.skip("SmartRouter plugin checkout not found");
  const gateway = await startFakeSmartRouter({
    behavior: {
      dispatch: async ({ frame, send, ws }) => {
        send({ kind: "cf_dispatched", clientMessageId: frame.clientMessageId });
        send({ kind: "stream_delta", content: "reply", seq: 1 });
        ws.socket.end();
        return true;
      },
    },
  });
  t.after(() => gateway.close());
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: gateway.ticket },
  });
  t.after(() => client.close());
  await client.request("initialize", { protocolVersion: 1 });
  const { sessionId } = await client.request("session/new", { cwd: "/tmp/sr-reconnect", mcpServers: [] });
  const result = await client.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "hello" }] }, 5000);
  assert.equal(result.stopReason, "end_turn");
  assert.equal(gateway.frames.filter(f => f.inbound && f.type === "chat.send").length, 1);
  assert.equal(gateway.frames.filter(f => f.inbound && f.type === "chat.subscribe").length, 2);
});

test("SmartRouter adapter uploads attachments and passes them in chat.send options", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: gateway.ticket },
  });
  t.after(() => client.close());
  const init = await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  const capabilities = init.agentCapabilities.promptCapabilities;
  const created = await client.request("session/new", { cwd: "/tmp/sr-extra-files", mcpServers: [] });

  const attachments = [
    { name: "photo.png", mimeType: "image/png", data: Buffer.from("png-bytes").toString("base64") },
    { name: "voice.mp3", mimeType: "audio/mpeg", data: Buffer.from("mp3-bytes").toString("base64") },
    { name: "notes.txt", mimeType: "text/plain", data: Buffer.from("文本内容", "utf8").toString("base64") },
    { name: "report.pdf", mimeType: "application/pdf", data: Buffer.from("pdf-bytes").toString("base64") },
  ];
  const blocks = buildPromptBlocks({ text: "看看这些", attachments }, capabilities);
  assert.deepEqual(blocks.map((b) => b.type), ["text", "image", "audio", "resource", "resource"]);
  const prompt = await client.request("session/prompt", { sessionId: created.sessionId, prompt: blocks });
  assert.equal(prompt.stopReason, "end_turn");

  const uploads = gateway.requests.filter((r) => r.method === "POST" && r.path === "/v1/assets");
  assert.equal(uploads.length, 4);
  const uploadQueries = uploads.map((r) => new URLSearchParams(r.query.replace(/^\?/, "")));
  assert.deepEqual(uploadQueries.map((q) => q.get("name")), ["图片.png", "音频.mp3", "notes.txt", "report.pdf"]);
  assert.deepEqual(uploadQueries.map((q) => q.get("type")), ["image/png", "audio/mpeg", "text/plain", "application/pdf"]);
  assert.deepEqual(gateway.assets.map((a) => a.kind), ["image", "file", "file", "file"]);
  assert.deepEqual(gateway.assets.map((a) => a.size), [9, 9, 12, 9]);

  const sent = gateway.frames.filter((f) => f.inbound && f.type === "chat.send").at(-1);
  assert.equal(sent.content, "看看这些");
  assert.equal(sent.options.images.length, 1);
  const image = sent.options.images[0];
  assert.deepEqual(Object.keys(image).sort(), ["mimeType", "name", "path", "size"]);
  assert.equal(image.name, "图片.png");
  assert.equal(image.mimeType, "image/png");
  assert.equal(image.size, 9);
  assert.match(image.path, /\/images\//);
  assert.equal(sent.options.files.length, 3);
  for (const file of sent.options.files) {
    assert.deepEqual(Object.keys(file).sort(), ["mimeType", "name", "path", "size"]);
  }
  assert.deepEqual(sent.options.files.map((f) => [f.name, f.mimeType, f.size]), [
    ["音频.mp3", "audio/mpeg", 9],
    ["notes.txt", "text/plain", 12],
    ["report.pdf", "application/pdf", 9],
  ]);
  assert.deepEqual(sent.options.files.map((f) => f.path), [
    gateway.assets[1].path,
    gateway.assets[2].path,
    gateway.assets[3].path,
  ]);
  assert.equal(image.path, gateway.assets[0].path);

  // Attachment-only prompt: content falls back to a readable marker.
  const only = buildPromptBlocks(
    { text: "", attachments: [{ name: "only.png", mimeType: "image/png", data: Buffer.from("only").toString("base64") }] },
    capabilities,
  );
  const second = await client.request("session/prompt", { sessionId: created.sessionId, prompt: only });
  assert.equal(second.stopReason, "end_turn");
  const sentOnly = gateway.frames.filter((f) => f.inbound && f.type === "chat.send").at(-1);
  assert.equal(sentOnly.content, "请查看附件。");
  assert.equal(sentOnly.options.images.length, 1);
  assert.equal(sentOnly.options.files, undefined);
});

test("SmartRouter adapter returns an error when an attachment upload fails", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: gateway.ticket },
  });
  t.after(() => client.close());
  await client.request("initialize", { protocolVersion: 1 });
  const created = await client.request("session/new", { cwd: "/tmp/sr-extra-upload-fail", mcpServers: [] });

  // Take the gateway down after creating the session: the upload cannot reach it.
  await gateway.close();
  await assert.rejects(
    client.request("session/prompt", {
      sessionId: created.sessionId,
      prompt: [
        { type: "text", text: "发图" },
        { type: "image", mimeType: "image/png", data: Buffer.from("png").toString("base64") },
      ],
    }),
    (error) => {
      assert.match(error.message, /附件上传失败/);
      return true;
    },
  );
  assert.equal(gateway.frames.filter((f) => f.inbound && f.type === "chat.send").length, 0);
});

test("SmartRouterClient opts into agy providers and uploads asset bytes", async () => {
  if (!pluginDir) return;
  const secret = "A".repeat(43);
  const ticket = parseTicket(makeTicket("https://203.0.113.10", secret, "gw"));

  const requested = [];
  const client = new SmartRouterClient(ticket, {
    fetchImpl: async (url, init) => {
      requested.push({ url, init });
      return { ok: true, status: 200, text: async () => JSON.stringify({ providers: [{ id: "agy", ready: true }] }) };
    },
  });
  const providers = await client.providers();
  assert.deepEqual(providers, [{ id: "agy", ready: true }]);
  assert.equal(requested[0].url, "https://203.0.113.10/v1/providers?agy=1");
  assert.equal(requested[0].init.headers.Authorization, "Bearer " + secret);

  const uploads = [];
  const uploadClient = new SmartRouterClient(ticket, {
    fetchImpl: async (url, init) => {
      uploads.push({ url, init });
      return {
        ok: true,
        status: 201,
        text: async () =>
          JSON.stringify({ path: "/srv/x.png", name: "a b.png", size: 3, mimeType: "image/png", kind: "image" }),
      };
    },
  });
  const record = await uploadClient.uploadAsset("a b.png", "image/png", Buffer.from([1, 2, 3]));
  assert.deepEqual(record, { path: "/srv/x.png", name: "a b.png", size: 3, mimeType: "image/png", kind: "image" });
  assert.equal(uploads.length, 1);
  const upload = uploads[0];
  assert.equal(upload.init.method, "POST");
  const upstream = new URL(upload.url);
  assert.equal(upstream.origin, "https://203.0.113.10");
  assert.equal(upstream.pathname, "/v1/assets");
  assert.equal(upstream.searchParams.get("name"), "a b.png");
  assert.equal(upstream.searchParams.get("type"), "image/png");
  assert.equal(upload.init.headers.Authorization, "Bearer " + secret);
  assert.equal(upload.init.headers["Content-Type"], "image/png");
  assert.deepEqual([...upload.init.body], [1, 2, 3]);

  const failing = new SmartRouterClient(ticket, {
    fetchImpl: async () => ({
      ok: false,
      status: 413,
      text: async () => JSON.stringify({ error: { code: "TOO_LARGE", message: "单个附件最多 10 MB" } }),
    }),
  });
  await assert.rejects(
    failing.uploadAsset("big.bin", "application/octet-stream", Buffer.alloc(1)),
    (error) => {
      assert.equal(error.name, "SmartRouterError");
      assert.equal(error.status, 413);
      assert.equal(error.code, "TOO_LARGE");
      assert.match(error.message, /10 MB/);
      return true;
    },
  );
});
