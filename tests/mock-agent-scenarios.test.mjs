// Integration coverage for mock ACP agent scenarios that were previously
// unused by the test suite:
//   - minimal (no configOptions / limited session capabilities)
//   - auth-required (error classification and persistence)
//   - crash-on-prompt (process exit, runtime cleanup, failed turn)
//   - disconnect-on-prompt (partial update flushed, then process exit)
//   - error-on-prompt (JSON-RPC prompt failure, session reuse, watermark)
//
// Already covered elsewhere:
//   - composer and basic flows: tests/local.test.mjs
//   - auth-token-revoked: tests/new-conversation-profile.test.mjs
// Deliberately omitted:
//   - hang-on-prompt: the mock never answers session/prompt and ignores
//     session/cancel in that scenario. The Controller's prompt idle timeout is
//     31 minutes (HOST_PROMPT_IDLE_TIMEOUT_MS + 60s) and is not injectable via
//     the public API, so a test would hang or have to wait that long.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin, cleanupDir, waitForChildExit } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { t as tr } from "../electron/lib/i18n.mjs";

const HOST_SCRIPT = fileURLToPath(new URL("../host/host.mjs", import.meta.url));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeoutMs = 12000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error("Timed out waiting for condition");
    await delay(intervalMs);
  }
}

async function setupScenario(t, scenario) {
  const base = mkdtempSync(join(tmpdir(), "acp-remote-mock-scenarios-"));
  const home = join(base, "home");
  const stateDir = join(base, "state");
  const workspace = join(base, "workspace");
  mkdirSync(home, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(workspace, { recursive: true });

  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  const officialPluginsDir = writeMockHarnessPlugin({
    scenario,
    root: join(base, "official-plugins"),
  });
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: HOST_SCRIPT,
    officialPluginsDir,
  });
  controller.load();

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    controller.dispose();
  };
  t.after(async () => {
    try {
      const hostExit = waitForChildExit(controller.pluginManager.child);
      dispose();
      await hostExit;
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      if (previousUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = previousUserProfile;
      await cleanupDir(base);
    }
  });

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  return { base, home, stateDir, workspace, officialPluginsDir, controller, dispose };
}

function readPersistedConversation(controller, conversationId) {
  const disk = JSON.parse(readFileSync(controller.statePath, "utf8"));
  return disk.conversations.find((conv) => conv.id === conversationId);
}

test(
  "mock scenario minimal: runs a conversation without config options or optional capabilities",
  { timeout: 30000 },
  async (t) => {
    const { controller, workspace } = await setupScenario(t, "minimal");
    const target = {
      harnessId: "mock",
      profileId: "localhost",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
    };

    const draft = await controller.configureNewConversation(target);
    assert.equal(draft.ok, true, draft.error);
    assert.deepEqual(draft.configOptions, []);
    assert.deepEqual(draft.promptCapabilities, {
      attachments: true,
      image: false,
      audio: false,
      embeddedContext: false,
    });
    assert.equal(controller.state.conversations.length, 0, "the draft probe records no conversation");

    const created = await controller.createConversation({ ...target, title: "minimal" });
    assert.equal(created.ok, true, created.error);
    let conv = controller.findConversation(created.id);
    assert.ok(conv);
    assert.equal(conv.status, "idle");
    assert.equal(conv.error, null);
    assert.deepEqual(conv.configOptions, []);
    assert.equal(conv.agentInfo?.name, "qc-mock-acp-agent");

    const sent = await controller.sendPrompt(created.id, "hello minimal");
    assert.equal(sent.ok, true, sent.error);
    await waitFor(() => {
      const current = controller.findConversation(created.id);
      return current?.status === "idle" &&
        current.messages.some(
          (message) =>
            message.role === "assistant" &&
            (message.blocks || []).some(
              (block) => block.type === "text" && block.text.includes("Hello from mock ACP agent."),
            ),
        )
        ? current
        : null;
    });

    conv = controller.findConversation(created.id);
    assert.deepEqual(conv.configOptions, []);
    assert.equal(conv.error, null);
    const assistant = conv.messages.find((message) => message.role === "assistant");
    assert.ok(assistant);
    assert.ok(
      assistant.blocks.some(
        (block) => block.type === "tool" && block.toolCallId === "mock-tool-1" && block.status === "completed",
      ),
    );
    assert.ok(assistant.blocks.some((block) => block.type === "text" && block.text === "Done."));
  },
);

test(
  "mock scenario auth-required: classifies and persists the authentication failure",
  { timeout: 30000 },
  async (t) => {
    const { controller, workspace, stateDir } = await setupScenario(t, "auth-required");
    const target = {
      harnessId: "mock",
      profileId: "localhost",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
    };

    const draft = await controller.configureNewConversation(target);
    assert.equal(draft.ok, false);
    assert.equal(draft.error, "Authentication required");
    assert.equal(draft.errorInfo?.kind, "auth");
    assert.equal(draft.errorInfo?.code, "EACP_RPC");
    assert.equal(draft.errorInfo?.detail, "Authentication required");
    assert.ok(draft.errorInfo?.label);
    assert.ok(draft.errorInfo?.title);
    assert.equal(controller.state.conversations.length, 0, "the draft probe records no conversation");

    const created = await controller.createConversation({ ...target, title: "auth" });
    assert.equal(created.ok, false);
    assert.equal(created.error, "Authentication required");
    assert.equal(typeof created.id, "string");

    const conv = controller.findConversation(created.id);
    assert.ok(conv);
    assert.equal(conv.status, "error");
    assert.equal(conv.error, "Authentication required");
    assert.equal(conv.errorCode, "EACP_RPC");
    assert.equal(conv.errorInfo?.kind, "auth");
    assert.equal(conv.errorInfo?.code, "EACP_RPC");
    assert.equal(conv.nativeSessionId, null);
    assert.equal(controller.runtime.has(created.id), false);
    assert.deepEqual(conv.messages, []);

    const persisted = readPersistedConversation(controller, created.id);
    assert.ok(persisted);
    assert.equal(persisted.status, "error");
    assert.equal(persisted.error, "Authentication required");
    assert.equal(persisted.errorCode, "EACP_RPC");
    assert.equal(persisted.errorInfo?.kind, "auth");
    assert.equal(persisted.errorInfo?.detail, "Authentication required");
    assert.equal(JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8")).conversations.length, 1);
  },
);

test(
  "mock scenario crash-on-prompt: process exit clears runtime and leaves a failed conversation",
  { timeout: 30000 },
  async (t) => {
    const { controller, workspace } = await setupScenario(t, "crash-on-prompt");
    const created = await controller.createConversation({
      harnessId: "mock",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
      title: "crash",
    });
    assert.equal(created.ok, true, created.error);
    assert.ok(controller.runtime.get(created.id)?.hostSessionId);
    assert.equal(
      controller.findConversation(created.id).nativeSessions.localhost.watermark,
      0,
    );

    const sent = await controller.sendPrompt(created.id, "crash now");
    assert.equal(sent.ok, true, sent.error);
    await waitFor(() => {
      const conv = controller.findConversation(created.id);
      return conv?.status === "error" &&
        conv.errorCode === "EACP_DISCONNECTED" &&
        !controller.runtime.has(created.id) &&
        conv.messages.some((message) => message.role === "system")
        ? conv
        : null;
    });

    const conv = controller.findConversation(created.id);
    assert.equal(conv.interrupted, true);
    assert.equal(conv.errorCode, "EACP_DISCONNECTED");
    assert.equal(conv.errorInfo?.kind, "acp-internal");
    assert.equal(conv.errorInfo?.code, "EACP_DISCONNECTED");
    assert.match(conv.error, /code=1/);
    assert.match(conv.error, /signal=null/);
    assert.equal(controller.runtime.has(created.id), false);
    assert.equal(conv.nativeSessions.localhost.watermark, 0);
    assert.equal(conv.nativeSessions.localhost.nativeSessionId, "mock-session-1");

    const assistant = conv.messages.findLast((message) => message.role === "assistant");
    assert.ok(assistant);
    assert.equal(assistant.turnStatus, "error");
    const system = conv.messages.findLast((message) => message.role === "system");
    assert.ok(system);
    assert.equal(system.text, tr("Remote execution failed: {message}", { message: conv.error }));

    const persisted = readPersistedConversation(controller, created.id);
    assert.ok(persisted);
    assert.equal(persisted.status, "error");
    assert.equal(persisted.errorCode, "EACP_DISCONNECTED");
    assert.equal(persisted.interrupted, true);
    assert.match(persisted.error, /code=1/);
    assert.equal(persisted.nativeSessions.localhost.watermark, 0);

    const deleted = await controller.deleteConversation(created.id);
    assert.equal(deleted.ok, true, deleted.error);
    assert.equal(controller.findConversation(created.id), null);
    assert.equal(controller.runtime.has(created.id), false);
    assert.equal(readPersistedConversation(controller, created.id), undefined);
  },
);

test(
  "mock scenario disconnect-on-prompt: keeps partial output and marks the session disconnected",
  { timeout: 30000 },
  async (t) => {
    const { controller, workspace } = await setupScenario(t, "disconnect-on-prompt");
    const created = await controller.createConversation({
      harnessId: "mock",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
      title: "disconnect",
    });
    assert.equal(created.ok, true, created.error);

    const sent = await controller.sendPrompt(created.id, "start then disconnect");
    assert.equal(sent.ok, true, sent.error);
    await waitFor(() => {
      const conv = controller.findConversation(created.id);
      return conv?.status === "error" &&
        conv.errorCode === "EACP_DISCONNECTED" &&
        !controller.runtime.has(created.id) &&
        conv.messages.some((message) => message.role === "system")
        ? conv
        : null;
    });

    const conv = controller.findConversation(created.id);
    assert.equal(conv.interrupted, true);
    assert.equal(conv.errorInfo?.kind, "acp-internal");
    assert.match(conv.error, /code=1/);
    assert.match(conv.error, /signal=null/);
    assert.equal(controller.runtime.has(created.id), false);
    assert.equal(conv.nativeSessions.localhost.watermark, 0);

    const assistant = conv.messages.findLast((message) => message.role === "assistant");
    assert.ok(assistant);
    assert.equal(assistant.turnStatus, "error");
    const text = assistant.blocks
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("");
    assert.equal(text, "Starting work...");
    assert.ok(conv.messages.some((message) => message.role === "user" && message.text === "start then disconnect"));

    const persisted = readPersistedConversation(controller, created.id);
    assert.equal(persisted.status, "error");
    assert.equal(persisted.errorCode, "EACP_DISCONNECTED");
    assert.equal(persisted.interrupted, true);
  },
);

test(
  "mock scenario error-on-prompt: reports prompt errors, keeps the session, and does not advance the watermark",
  { timeout: 30000 },
  async (t) => {
    const { controller, workspace } = await setupScenario(t, "error-on-prompt");
    const created = await controller.createConversation({
      harnessId: "mock",
      localWorkspace: workspace,
      filesSide: "A",
      envAllow: "A",
      title: "prompt error",
    });
    assert.equal(created.ok, true, created.error);
    const before = controller.findConversation(created.id);
    const hostSessionId = controller.runtime.get(created.id)?.hostSessionId;
    assert.ok(hostSessionId);
    assert.equal(before.nativeSessions.localhost.watermark, 0);

    const agent = controller.connectionFor("localhost").agent;
    const originalRequest = agent.request.bind(agent);
    const calls = [];
    agent.request = async (method, params, ...rest) => {
      calls.push({ method, params });
      return originalRequest(method, params, ...rest);
    };

    const sent = await controller.sendPrompt(created.id, "fail once");
    assert.equal(sent.ok, true, sent.error);
    await waitFor(() => {
      const conv = controller.findConversation(created.id);
      return conv?.status === "error" &&
        conv.errorCode === "EACP_RPC" &&
        controller.runtime.get(created.id)?.running === false &&
        conv.messages.some((message) => message.role === "system")
        ? conv
        : null;
    });

    const conv = controller.findConversation(created.id);
    assert.equal(conv.error, "mock prompt failure");
    assert.equal(conv.errorCode, "EACP_RPC");
    assert.equal(conv.errorInfo?.kind, "acp-internal");
    assert.equal(conv.errorInfo?.code, "EACP_RPC");
    assert.equal(conv.interrupted, true);
    assert.equal(conv.nativeSessions.localhost.watermark, 0, "a failed turn does not advance the watermark");
    const assistant = conv.messages.findLast((message) => message.role === "assistant");
    assert.ok(assistant);
    assert.equal(assistant.turnStatus, "error");
    const system = conv.messages.findLast((message) => message.role === "system");
    assert.ok(system);
    assert.equal(system.text, tr("Remote execution failed: {message}", { message: "mock prompt failure" }));

    const runtime = controller.runtime.get(created.id);
    assert.ok(runtime, "the Host session remains alive after a prompt-level JSON-RPC error");
    assert.equal(runtime.running, false);
    assert.equal(runtime.hostSessionId, hostSessionId);

    const persisted = readPersistedConversation(controller, created.id);
    assert.equal(persisted.status, "error");
    assert.equal(persisted.error, "mock prompt failure");
    assert.equal(persisted.errorCode, "EACP_RPC");
    assert.equal(persisted.interrupted, true);
    assert.equal(persisted.nativeSessions.localhost.watermark, 0);

    // A second prompt reuses the existing Host session and still does not
    // advance the watermark: the previous failed user message is re-injected
    // as context while the new message is sent.
    const again = await controller.sendPrompt(created.id, "fail again");
    assert.equal(again.ok, true, again.error);
    await waitFor(() => {
      const current = controller.findConversation(created.id);
      return current?.status === "error" &&
        controller.runtime.get(created.id)?.running === false &&
        current.messages.filter((message) => message.role === "assistant" && message.turnStatus === "error")
          .length === 2
        ? current
        : null;
    });

    const after = controller.findConversation(created.id);
    assert.equal(after.nativeSessions.localhost.watermark, 0);
    assert.equal(after.messages.filter((message) => message.role === "user").length, 2);
    const promptCalls = calls.filter((call) => call.method === "session.prompt");
    assert.equal(promptCalls.length, 2);
    assert.equal(calls.some((call) => call.method === "session.create"), false, "no new session is created");
    assert.equal(promptCalls[0].params.text, "fail once");
    assert.ok(promptCalls[1].params.text.includes("fail once"), "failed history is re-injected");
    assert.ok(promptCalls[1].params.text.includes("fail again"));
  },
);
