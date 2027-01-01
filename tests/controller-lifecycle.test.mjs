import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { groupConversationsByWorkspace } from "../src/lib/format.ts";
import {
  defaultCredentialRef,
  defaultProfileId,
  profileRevision,
  profileScopeKey,
} from "../electron/lib/harness-profiles.mjs";

const HOST_SCRIPT = fileURLToPath(new URL("../host/host.mjs", import.meta.url));

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

function makeController(stateDir, hostScriptPath = HOST_SCRIPT, officialPluginsDir = undefined) {
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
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

async function connectedLocal(t, { statePrefix = "acp-remote-life-state-", homePrefix = "acp-remote-life-home-" } = {}) {
  isolateHome(t, homePrefix);
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: true });
  const controller = makeController(mkdtempSync(join(tmpdir(), statePrefix)), HOST_SCRIPT, officialPluginsDir);
  t.after(() => controller.dispose());
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  return controller;
}

test("lifecycle: concurrent sendPrompt calls create only one remote session", { timeout: 60000 }, async (t) => {
  const controller = await connectedLocal(t);
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-life-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "concurrent",
  });
  assert.equal(created.ok, true, created.error);

  // Drop the live session (and the native id, so no resume fallback) so the
  // next prompt must create exactly one remote session.
  const convBefore = controller.findConversation(created.id);
  convBefore.nativeSessionId = null;
  for (const entry of Object.values(convBefore.nativeSessions || {})) entry.nativeSessionId = null;
  controller.runtime.delete(created.id);
  const agent = controller.connectionFor("localhost").agent;
  const originalRequest = agent.request.bind(agent);
  let createCalls = 0;
  agent.request = async (method, params, timeoutMs) => {
    if (method === "session.create") {
      createCalls += 1;
      await delay(200);
    }
    return originalRequest(method, params, timeoutMs);
  };

  const [first, second] = await Promise.all([
    controller.sendPrompt(created.id, "first"),
    controller.sendPrompt(created.id, "second"),
  ]);
  const results = [first, second];
  assert.equal(results.filter((r) => r.ok).length, 1, "only one prompt may start the session");
  const rejected = results.find((r) => !r.ok);
  assert.match(rejected.error || "", /正在启动/, "the duplicate prompt is rejected while starting");
  assert.equal(createCalls, 1, "the Host receives a single session.create");

  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 1 ? c : null;
  });

  // Persisted-message cache stores compact fingerprints, not full JSON copies.
  const cache = controller.persistedMessages.get(created.id);
  assert.ok(cache && cache.size > 0, "cache is populated");
  for (const value of cache.values()) {
    assert.equal(typeof value, "string");
    assert.ok(value.length <= 32, `cache entry should be a short fingerprint, got ${value.length} chars`);
  }
});


test("lifecycle: sidebar recency follows user submissions during concurrent output", { timeout: 60000 }, async (t) => {
  const controller = await connectedLocal(t);
  const create = async (title) => {
    const result = await controller.createConversation({
      harnessId: "mock",
      localWorkspace: mkdtempSync(join(tmpdir(), "acp-remote-sidebar-ws-")),
      filesSide: "A",
      envAllow: "A",
      title,
    });
    assert.equal(result.ok, true, result.error);
    return controller.findConversation(result.id);
  };
  const first = await create("first workspace");
  const second = await create("second workspace");
  assert.equal(first.lastUserMessageAt, undefined);
  assert.equal(second.lastUserMessageAt, undefined);

  const pendingTurns = new Map();
  const agent = controller.connectionFor("localhost").agent;
  const request = agent.request.bind(agent);
  agent.request = (method, params, timeoutMs) => {
    if (method !== "session.prompt") return request(method, params, timeoutMs);
    return new Promise((resolve) => pendingTurns.set(params.turnId, resolve));
  };
  const finish = () => {
    for (const resolve of pendingTurns.values()) resolve({ stopReason: "end_turn" });
    pendingTurns.clear();
  };
  t.after(finish);

  const ensureSession = controller.ensureSession.bind(controller);
  let resumeFirst;
  const holdFirst = new Promise((resolve) => { resumeFirst = resolve; });
  let delayFirst = true;
  controller.ensureSession = async (conv) => {
    if (conv === first && delayFirst) await holdFirst;
    return ensureSession(conv);
  };
  // The earlier submission starts more slowly; that must not bump it ahead.
  const earlier = controller.sendPrompt(first.id, "one");
  assert.equal(first.lastUserMessageAt, undefined, "startup isn't a sent prompt");
  await delay(10);
  const later = await controller.sendPrompt(second.id, "two");
  assert.equal(later.ok, true, later.error);
  delayFirst = false;
  resumeFirst();
  const started = await earlier;
  assert.equal(started.ok, true, started.error);
  const firstAt = first.lastUserMessageAt;
  const secondAt = second.lastUserMessageAt;
  assert.ok(Date.parse(firstAt) < Date.parse(secondAt));

  const order = () => groupConversationsByWorkspace(controller.getRendererSnapshot().conversations)
    .map((group) => group.conversations[0].id);
  assert.deepEqual(order(), [second.id, first.id]);
  for (let index = 0; index < 3; index += 1) {
    for (const [conv, turn] of [[first, started], [second, later]]) {
      await delay(5);
      controller.applyUpdate(conv, turn.turnId, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "chunk " },
      });
      assert.deepEqual(order(), [second.id, first.id]);
    }
  }
  assert.ok(Date.parse(first.updatedAt) > Date.parse(secondAt));
  assert.equal(first.lastUserMessageAt, firstAt);
  assert.equal(second.lastUserMessageAt, secondAt);
  finish();
  await waitFor(() => first.status === "idle" && second.status === "idle");
  assert.deepEqual(order(), [second.id, first.id]);

  const sentAgain = await controller.sendPrompt(first.id, "move this workspace up");
  assert.equal(sentAgain.ok, true, sentAgain.error);
  assert.deepEqual(order(), [first.id, second.id]);
  const disk = JSON.parse(readFileSync(controller.statePath, "utf8"));
  assert.equal(disk.conversations.find((conv) => conv.id === first.id).lastUserMessageAt, first.lastUserMessageAt);
  finish();
  await waitFor(() => first.status === "idle");
});

test("lifecycle: cancelTurn during startup aborts the send and releases the claim", { timeout: 60000 }, async (t) => {
  const controller = await connectedLocal(t, { homePrefix: "acp-remote-life-home-cancel-" });
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-life-ws-cancel-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "cancel starting",
  });
  assert.equal(created.ok, true, created.error);
  controller.runtime.delete(created.id);

  const agent = controller.connectionFor("localhost").agent;
  const originalRequest = agent.request.bind(agent);
  agent.request = async (method, params, timeoutMs) => {
    if (method === "session.create") await delay(300);
    return originalRequest(method, params, timeoutMs);
  };

  const pending = controller.sendPrompt(created.id, "should not be sent");
  await waitFor(() => controller.runtime.get(created.id)?.starting === true, { intervalMs: 5 });
  const cancelled = await controller.cancelTurn(created.id);
  assert.equal(cancelled.ok, true, cancelled.error || "cancel during startup must be accepted");

  const sent = await pending;
  assert.equal(sent.ok, false);
  assert.match(sent.error || "", /已取消启动/);

  const conv = controller.findConversation(created.id);
  assert.equal(conv.status, "idle", "the conversation is not left stuck starting");
  assert.equal(conv.cancelling, false);
  assert.equal(
    conv.messages.filter((m) => m.role === "user" || m.role === "assistant").length,
    0,
    "the cancelled prompt was never appended",
  );
  const entry = controller.runtime.get(created.id);
  assert.ok(entry?.hostSessionId, "the started session is kept for the next message");
  assert.equal(entry.starting, false);
  assert.equal(entry.running, false);

  // A later prompt still works.
  const next = await controller.sendPrompt(created.id, "next");
  assert.equal(next.ok, true, next.error);
  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 1 ? c : null;
  });
});

test("lifecycle: disconnect while connecting cancels the in-flight connect", { timeout: 60000 }, async (t) => {
  isolateHome(t, "acp-remote-life-home-cancelconnect-");
  const controller = makeController(mkdtempSync(join(tmpdir(), "acp-remote-life-state-cancelconnect-")));
  t.after(() => controller.dispose());

  // connectProfile reaches its first await (agent.hello) synchronously in local mode.
  const connecting = controller.connectProfile({ mode: "local" });
  const disconnected = await controller.disconnect("localhost");
  assert.equal(disconnected.ok, true);
  const result = await connecting;
  assert.equal(result.ok, false);
  assert.match(result.error || "", /取消/);
  const rt = controller.connectionFor("localhost");
  assert.notEqual(rt?.status, "online", "a cancelled connect must not resurrect the connection");
  assert.equal(rt?.agent, null);
  assert.equal(controller.getSnapshot().connection.status, "offline");
});

test("lifecycle: a failed connect is removed from connectedProfileIds", { timeout: 60000 }, async (t) => {
  isolateHome(t, "acp-remote-life-home-failed-");
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-life-state-failed-"));
  // Point at a missing host script so the local Host cannot start.
  const controller = makeController(stateDir, join(stateDir, "missing-host.mjs"));
  t.after(() => controller.dispose());

  const result = await controller.connectProfile({ mode: "local" });
  assert.equal(result.ok, false);
  assert.ok(!controller.state.connectedProfileIds.includes("localhost"), "failed Host is not re-queued");
  assert.ok(
    controller.state.profiles.some((p) => p.id === "localhost"),
    "the profile itself is kept so the user can retry",
  );
});

test("lifecycle: autoConnect connects profiles in parallel and isolates failures", { timeout: 60000 }, async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-life-state-auto-"));
  const statePath = join(stateDir, "state.json");
  writeFileSync(
    statePath,
    JSON.stringify({
      version: 3,
      profiles: [
        { id: "localhost", name: "本机", mode: "local" },
        { id: "p1", name: "one", mode: "manual", alias: "", host: "10.0.0.1", port: 22, user: "u", identityFile: "" },
        { id: "p2", name: "two", mode: "manual", alias: "", host: "10.0.0.2", port: 22, user: "u", identityFile: "" },
        { id: "p3", name: "three", mode: "manual", alias: "", host: "10.0.0.3", port: 22, user: "u", identityFile: "" },
      ],
      activeProfileId: "p1",
      connectedProfileIds: ["p1", "p2", "p3"],
      conversations: [],
    }),
  );
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());

  let active = 0;
  let maxActive = 0;
  const connectedIds = [];
  controller.connectProfile = async (profile) => {
    if (profile.id === "p2") return { ok: false, error: "boom" };
    active += 1;
    maxActive = Math.max(maxActive, active);
    await delay(80);
    active -= 1;
    connectedIds.push(profile.id);
    return { ok: true };
  };

  const result = await controller.autoConnect();
  assert.equal(result.ok, true, "one success is enough");
  assert.deepEqual(connectedIds.sort(), ["p1", "p3"], "the failing Host does not block the others");
  assert.equal(maxActive, 2, "autoConnect runs profile connections concurrently");
  assert.equal(controller.state.activeProfileId, "p1", "the saved active Host is preserved");
});

function fakeHost(profile, { agent, harnesses, home = "/home/tester", capabilities = null } = {}) {
  return {
    status: "online",
    error: null,
    agent,
    info: {
      hostname: profile.name || profile.id,
      home,
      harnesses: harnesses || [
        {
          id: "mock",
          kind: "mock",
          name: "Mock ACP Agent",
          available: true,
          supportsOnlyA: true,
        },
      ],
      capabilities,
    },
    probe: null,
    profile,
  };
}

function fakeAgent() {
  const calls = [];
  return {
    calls,
    request: async (method, params) => {
      calls.push({ method, params });
      return { ok: true };
    },
  };
}

function addProfile(controller, profile) {
  controller.state.profiles.push(profile);
  return profile;
}

function addFakeConversation(controller, conv) {
  controller.state.conversations.push({
    id: conv.id,
    title: conv.title || conv.id,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    profileId: conv.profileId,
    hostName: "fake",
    harnessId: "mock",
    harnessKind: "mock",
    harnessLabel: "Mock ACP Agent",
    filesSide: "A",
    envAllow: conv.envAllow || "A",
    workspaceLocal: conv.workspaceLocal,
    workspaceRemote: conv.workspaceRemote || "/home/tester/.acp-remote/workspaces/" + conv.id,
    nativeSessionId: conv.nativeSessionId ?? "native-old",
    nativeSessions: { [conv.profileId]: { nativeSessionId: conv.nativeSessionId ?? "native-old", watermark: 2, harnessKind: "mock" } },
    agentInfo: null,
    configOptions: [],
    usage: null,
    currentModeId: null,
    pendingPermission: null,
    status: conv.status || "idle",
    statusText: null,
    error: null,
    lastSyncedAt: null,
    messages: conv.messages || [],
  });
}

test("lifecycle: switching Host closes the old session and mount, and restores per-profile state", { timeout: 30000 }, async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-life-state-switch-"));
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());
  const p1 = addProfile(controller, { id: "p1", name: "one", mode: "manual", alias: "", host: "10.0.0.1", port: 22, user: "u", identityFile: "" });
  const p2 = addProfile(controller, { id: "p2", name: "two", mode: "manual", alias: "", host: "10.0.0.2", port: 22, user: "u", identityFile: "" });
  const oldAgent = fakeAgent();
  const newAgent = fakeAgent();
  controller.connections.set(p1.id, fakeHost(p1, { agent: oldAgent }));
  controller.connections.set(p2.id, fakeHost(p2, { agent: newAgent }));

  const workspaceLocal = mkdtempSync(join(tmpdir(), "acp-remote-life-switch-ws-"));
  const convId = "conv-switch";
  addFakeConversation(controller, {
    id: convId,
    profileId: p1.id,
    workspaceLocal,
    workspaceRemote: "/home/tester/.acp-remote/workspaces/conv-switch",
  });
  controller.runtime.set(convId, { hostSessionId: "s-old", turnId: null, running: false, profileId: p1.id });

  const switched = await controller.switchConversationHost(convId, p2.id);
  assert.equal(switched.ok, true, switched.error);
  assert.ok(
    oldAgent.calls.some((c) => c.method === "session.close" && c.params.sessionId === "s-old"),
    "the old Host is told to close the session",
  );
  assert.equal(controller.runtime.get(convId), undefined, "old runtime state is dropped");
  const conv = controller.findConversation(convId);
  assert.equal(conv.profileId, p2.id);
  assert.equal(conv.workspaceRemote, "/home/tester/.acp-remote/workspaces/conv-switch");
  assert.equal(conv.nativeSessions[p1.id].nativeSessionId, "native-old", "old profile keeps its native session id");
  assert.equal(conv.nativeSessionId, null, "target has no native session yet");
  assert.equal(newAgent.calls.length, 0, "switching does not touch the target Host");
});

test("lifecycle: switching Host from a shared mount removes the old mount", { timeout: 30000, skip: process.platform === "win32" }, async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-life-state-switch-mount-"));
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());
  const p1 = addProfile(controller, { id: "p1", name: "one", mode: "manual", alias: "", host: "10.0.0.1", port: 22, user: "u", identityFile: "" });
  const p2 = addProfile(controller, { id: "p2", name: "two", mode: "manual", alias: "", host: "10.0.0.2", port: 22, user: "u", identityFile: "" });
  const oldAgent = fakeAgent();
  controller.connections.set(p1.id, fakeHost(p1, { agent: oldAgent, capabilities: { mount: true } }));
  controller.connections.set(p2.id, fakeHost(p2, { agent: fakeAgent(), capabilities: { mount: true } }));

  const workspaceLocal = mkdtempSync(join(tmpdir(), "acp-remote-life-switch-ws-mount-"));
  const convId = "conv-switch-mount";
  addFakeConversation(controller, {
    id: convId,
    profileId: p1.id,
    workspaceLocal,
    workspaceRemote: "/home/tester/.acp-remote/workspaces/conv-switch-mount",
    envAllow: "AB",
  });
  controller.runtime.set(convId, { hostSessionId: "s-old", turnId: null, running: false, profileId: p1.id });

  const switched = await controller.switchConversationHost(convId, p2.id);
  assert.equal(switched.ok, true, switched.error);
  assert.ok(
    oldAgent.calls.some(
      (c) =>
        c.method === "mount.remove" &&
        c.params.mountPoint === "/home/tester/.acp-remote/workspaces/conv-switch-mount",
    ),
    "the old mount is removed before the conversation moves",
  );
});

test("lifecycle: session.exited cleans runtime and delete still closes the ended host session", { timeout: 30000 }, async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-life-state-exit-"));
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());
  const p1 = addProfile(controller, { id: "p1", name: "one", mode: "manual", alias: "", host: "10.0.0.1", port: 22, user: "u", identityFile: "" });
  const agent = fakeAgent();
  controller.connections.set(p1.id, fakeHost(p1, { agent }));

  const convId = "conv-exit";
  addFakeConversation(controller, { id: convId, profileId: p1.id, status: "running" });
  const conv = controller.findConversation(convId);
  conv.pendingPermission = { requestId: "r1", turnId: "t1", toolCall: {}, options: [] };
  conv.cancelling = true;
  controller.runtime.set(convId, { hostSessionId: "s-old", turnId: "t1", running: true, profileId: p1.id });

  controller.onHostNotification(p1.id, {
    method: "session.exited",
    params: { sessionId: "s-old", code: 1, signal: null },
  });

  assert.equal(controller.runtime.get(convId), undefined);
  assert.equal(conv.status, "error");
  assert.match(conv.error || "", /Harness 进程已退出/);
  assert.equal(conv.pendingPermission, null);
  assert.equal(conv.cancelling, false);
  assert.equal(conv.statusText, null);

  const deleted = await controller.deleteConversation(convId);
  assert.equal(deleted.ok, true, deleted.error);
  assert.ok(
    agent.calls.some((c) => c.method === "session.close" && c.params.sessionId === "s-old"),
    "delete tells the Host to drop the already-exited session",
  );
  assert.equal(controller.persistedMessages.has(convId), false);
  assert.equal(controller.findConversation(convId), null);

  // The conversation is gone; no further attempts to close it.
  const before = agent.calls.length;
  const again = await controller.deleteConversation(convId);
  assert.equal(again.ok, false);
  assert.equal(agent.calls.length, before);
});

test("lifecycle: Authentication required is classified consistently for drafts and conversations", { timeout: 30000 }, async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-life-state-auth-"));
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());
  const p1 = addProfile(controller, {
    id: "p1",
    name: "one",
    mode: "manual",
    alias: "",
    host: "10.0.0.1",
    port: 22,
    user: "u",
    identityFile: "",
  });
  const calls = [];
  const agent = {
    async request(method, params) {
      calls.push({ method, params });
      if (method === "session.create" || method === "session.prompt") {
        throw Object.assign(new Error("Authentication required"), { code: "EACP_RPC" });
      }
      if (method === "session.close") return { ok: true };
      throw new Error(`Unexpected Host method: ${method}`);
    },
    stop() {},
  };
  controller.connections.set(p1.id, fakeHost(p1, { agent }));

  // Draft probe failure (session.create -> EACP_RPC Authentication required).
  const draft = await controller.configureNewConversation(
    { harnessId: "mock", profileId: p1.id, envAllow: "A" },
    [],
    null,
  );
  assert.equal(draft.ok, false);
  assert.equal(draft.error, "Authentication required");
  assert.equal(draft.errorInfo?.kind, "auth");
  assert.equal(draft.errorInfo?.label, "认证错误");
  assert.equal(draft.errorInfo?.title, "需要认证");
  assert.match(draft.errorInfo?.hint || "", /API Key/);
  assert.match(draft.errorInfo?.hint || "", /Harness 设置/);
  assert.ok(calls.some((call) => call.method === "session.create"));

  // Live conversation turn failure (session.prompt -> EACP_RPC Authentication required).
  const workspaceLocal = mkdtempSync(join(tmpdir(), "acp-remote-life-auth-ws-"));
  const convId = "conv-auth";
  addFakeConversation(controller, { id: convId, profileId: p1.id, workspaceLocal });
  controller.runtime.set(convId, {
    hostSessionId: "s-auth",
    turnId: null,
    running: false,
    profileId: p1.id,
  });
  const sent = await controller.sendPrompt(convId, "hello");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const c = controller.findConversation(convId);
    return c && c.status === "error" && c.errorInfo?.kind === "auth" ? c : null;
  });
  const conv = controller.findConversation(convId);
  assert.equal(conv.error, "Authentication required");
  assert.equal(conv.errorCode, "EACP_RPC");
  assert.equal(conv.errorInfo.kind, "auth");
  assert.equal(conv.errorInfo.title, draft.errorInfo.title);
  assert.equal(conv.errorInfo.hint, draft.errorInfo.hint);
  const snapshotConv = controller
    .getRendererSnapshot()
    .conversations.find((item) => item.id === convId);
  assert.equal(snapshotConv.errorInfo?.kind, "auth");
  assert.equal(snapshotConv.errorInfo?.title, "需要认证");
});

test("lifecycle: continuation-unavailable stops the retry loop and guides a new message", { timeout: 30000 }, async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-life-state-cont-unavailable-"));
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());
  const p1 = addProfile(controller, {
    id: "p1",
    name: "one",
    mode: "manual",
    alias: "",
    host: "10.0.0.1",
    port: 22,
    user: "u",
    identityFile: "",
  });
  const calls = [];
  const agent = {
    async request(method, params) {
      calls.push({ method, params });
      if (method === "session.continue") {
        throw Object.assign(
          new Error("Generation continuation is not available for this session"),
          { code: "EACP_UNSUPPORTED" },
        );
      }
      if (method === "session.prompt") return { ok: true, stopReason: "end_turn" };
      if (method === "session.close") return { ok: true };
      throw new Error(`Unexpected Host method: ${method}`);
    },
    stop() {},
  };
  controller.connections.set(p1.id, fakeHost(p1, { agent, capabilities: { sessionContinue: true } }));
  const workspaceLocal = mkdtempSync(join(tmpdir(), "acp-remote-life-cont-ws-"));
  const convId = "conv-cont-unavailable";
  addFakeConversation(controller, {
    id: convId,
    profileId: p1.id,
    workspaceLocal,
    status: "error",
  });
  const conv = controller.findConversation(convId);
  conv.interrupted = true;
  conv.continuationInstructionSent = true;
  conv.error = "interrupted";
  controller.runtime.set(convId, {
    hostSessionId: "s-cont",
    turnId: null,
    running: false,
    profileId: p1.id,
  });
  const continuationCalls = () =>
    calls.filter((call) => call.method === "session.continue").length;
  const errorNotices = () =>
    conv.messages.filter(
      (message) =>
        message.role === "system" &&
        /远程执行失败|Remote execution failed/.test(message.text || ""),
    ).length;

  const first = await controller.continueConversation(convId);
  assert.equal(first.ok, true, first.error);
  await waitFor(() => {
    const current = controller.findConversation(convId);
    return current && current.status === "error" && current.errorInfo?.kind === "continuation-unavailable"
      ? current
      : null;
  });
  assert.equal(conv.error, "Generation continuation is not available for this session");
  assert.equal(conv.errorCode, "EACP_UNSUPPORTED");
  assert.equal(conv.errorInfo.kind, "continuation-unavailable");
  assert.equal(conv.errorInfo.label, "无法继续上次请求");
  assert.match(conv.errorInfo.hint || "", /新消息|新建对话/);
  assert.equal(conv.interrupted, false, "cannot continue after the continuation path is exhausted");
  assert.equal(conv.continuationUnavailable, true);
  assert.equal(continuationCalls(), 1);
  assert.equal(errorNotices(), 1);

  const second = await controller.continueConversation(convId);
  assert.equal(second.ok, false);
  assert.match(second.error || "", /新消息|新建对话/);
  await delay(60);
  assert.equal(continuationCalls(), 1, "no additional Host continuation request");
  assert.equal(errorNotices(), 1, "the transcript does not accumulate duplicate errors");
  assert.equal(conv.continuationUnavailable, true);
  const snapshotConv = controller
    .getRendererSnapshot()
    .conversations.find((item) => item.id === convId);
  assert.equal(snapshotConv.continuationUnavailable, true);
  assert.equal(snapshotConv.errorInfo?.kind, "continuation-unavailable");

  // Sending a new message clears the exhausted state for the next turn.
  const fresh = await controller.sendPrompt(convId, "new instructions");
  assert.equal(fresh.ok, true, fresh.error);
  await waitFor(() => {
    const current = controller.findConversation(convId);
    return current && current.status === "idle" && current.error === null ? current : null;
  });
  assert.equal(conv.continuationUnavailable, false);
  assert.equal(conv.interrupted, false);
});

test("lifecycle: critical state changes are flushed to state.json immediately", { timeout: 60000 }, async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-life-state-durable-"));
  const statePath = join(stateDir, "state.json");
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());
  const readState = () => JSON.parse(readFileSync(statePath, "utf8"));

  const p1 = addProfile(controller, { id: "p1", name: "one", mode: "manual", alias: "", host: "10.0.0.1", port: 22, user: "u", identityFile: "" });
  const p2 = addProfile(controller, { id: "p2", name: "two", mode: "manual", alias: "", host: "10.0.0.2", port: 22, user: "u", identityFile: "" });
  controller.connections.set(p1.id, fakeHost(p1, { agent: fakeAgent() }));
  controller.connections.set(p2.id, fakeHost(p2, { agent: fakeAgent() }));
  const workspaceLocal = mkdtempSync(join(tmpdir(), "acp-remote-life-durable-ws-"));
  const convId = "conv-durable";
  addFakeConversation(controller, { id: convId, profileId: p1.id, workspaceLocal });

  // Host switch is durable before the promise resolves.
  const switched = await controller.switchConversationHost(convId, p2.id);
  assert.equal(switched.ok, true, switched.error);
  assert.equal(readState().conversations.find((c) => c.id === convId)?.profileId, "p2");

  // A fresh controller loading right after sees the moved conversation.
  const reloaded = makeController(stateDir);
  try {
    assert.equal(reloaded.findConversation(convId)?.profileId, "p2");
  } finally {
    reloaded.dispose();
  }

  // Deletion is durable before the promise resolves.
  const deleted = await controller.deleteConversation(convId);
  assert.equal(deleted.ok, true, deleted.error);
  assert.equal(readState().conversations.find((c) => c.id === convId), undefined);
});

test("lifecycle: create/send/complete states reach state.json without waiting for debounce", { timeout: 60000 }, async (t) => {
  isolateHome(t, "acp-remote-life-home-durable-");
  const officialPluginsDir = writeMockHarnessPlugin({
    scenario: "cancelable",
    extraArgs: ["--prompt-delay-ms", "400"],
    supportsOnlyA: true,
  });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-life-state-durable2-"));
  const statePath = join(stateDir, "state.json");
  const controller = makeController(stateDir, HOST_SCRIPT, officialPluginsDir);
  t.after(() => controller.dispose());
  const readState = () => JSON.parse(readFileSync(statePath, "utf8"));
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-life-durable2-ws-"));

  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: localDir,
    title: "durable",
  });
  assert.equal(created.ok, true, created.error);
  // No sleep: createConversation must already have flushed the metadata.
  assert.ok(
    readState().conversations.some((c) => c.id === created.id),
    "createConversation flushes state.json immediately",
  );

  const sent = await controller.sendPrompt(created.id, "hello durable");
  assert.equal(sent.ok, true, sent.error);
  assert.equal(
    readState().conversations.find((c) => c.id === created.id)?.status,
    "running",
    "sendPrompt flushes the running state immediately",
  );

  await waitFor(() => {
    const c = controller.findConversation(created.id);
    return c && c.status === "idle" && assistantReplies(controller, created.id).length === 1 ? c : null;
  });
  const persisted = readState().conversations.find((c) => c.id === created.id);
  assert.equal(persisted?.status, "idle", "runTurn end is flushed immediately");
  assert.ok(persisted?.nativeSessionId, "runTurn end persists the native session id");
});

test("lifecycle: legacy profiles and conversations without credentialRef migrate to the default scope", { timeout: 30000 }, async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-life-state-credential-migrate-"));
  const statePath = join(stateDir, "state.json");
  const scope = { hostId: "p1", pluginId: "core", harnessId: "mock" };
  const expectedCredentialRef = defaultCredentialRef(scope);
  const legacyProfile = {
    schemaVersion: 1,
    id: "profile-legacy-route",
    hostId: scope.hostId,
    pluginId: scope.pluginId,
    harnessId: scope.harnessId,
    name: "Legacy route",
    route: "mock-model-pro",
    provider: null,
    model: "mock-model-pro",
    label: "Mock Model Pro",
    runtimeId: null,
    credentialRef: null,
    selections: [{ id: "model", currentValue: "mock-model-pro" }],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  legacyProfile.revision = profileRevision(legacyProfile);
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-life-credential-migrate-ws-"));
  writeFileSync(
    statePath,
    JSON.stringify({
      version: 3,
      profiles: [
        { id: "p1", name: "one", mode: "manual", alias: "", host: "10.0.0.1", port: 22, user: "u", identityFile: "" },
      ],
      activeProfileId: "p1",
      connectedProfileIds: [],
      conversations: [
        {
          id: "conv-legacy",
          title: "legacy",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          profileId: "p1",
          hostName: "one",
          harnessId: "mock",
          harnessKind: "mock",
          harnessLabel: "Mock ACP Agent",
          harnessProfileId: legacyProfile.id,
          filesSide: "A",
          envAllow: "A",
          workspaceLocal: workspace,
          workspaceRemote: workspace,
          nativeSessionId: "native-old",
          nativeSessions: { p1: { nativeSessionId: "native-old", watermark: 1, harnessKind: "mock" } },
          agentInfo: null,
          configOptions: [],
          status: "idle",
          statusText: null,
          error: null,
          lastSyncedAt: null,
        },
      ],
      harnessProfiles: {
        [profileScopeKey(scope)]: {
          activeProfileId: legacyProfile.id,
          profiles: [legacyProfile],
        },
      },
    }),
  );
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());

  const migratedProfile =
    controller.state.harnessProfiles[profileScopeKey(scope)].profiles[0];
  assert.equal(migratedProfile.credentialRef, expectedCredentialRef);
  assert.equal(migratedProfile.revision, profileRevision(migratedProfile));
  assert.notEqual(migratedProfile.revision, legacyProfile.revision);

  const conv = controller.findConversation("conv-legacy");
  assert.equal(conv.harnessCredentialRef, expectedCredentialRef);

  // Unbound legacy conversations also receive the active/default credential
  // reference when their Profile binding is resolved later.
  const unbound = { id: "conv-unbound", profileId: "p1", harnessId: "mock" };
  controller.ensureConversationProfileBinding(unbound, {
    id: "mock",
    kind: "mock",
    pluginId: "core",
  });
  assert.equal(unbound.harnessProfileId, legacyProfile.id);
  assert.equal(unbound.harnessCredentialRef, expectedCredentialRef);
});

test("lifecycle: session.create carries credentialRef and records a Host-returned reference", { timeout: 30000 }, async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-life-state-credential-create-"));
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());
  const p1 = addProfile(controller, {
    id: "p1",
    name: "one",
    mode: "manual",
    alias: "",
    host: "10.0.0.1",
    port: 22,
    user: "u",
    identityFile: "",
  });
  const scope = { hostId: p1.id, pluginId: "core", harnessId: "mock" };
  const defaultRef = defaultCredentialRef(scope);
  const calls = [];
  let sessionCounter = 0;
  const agent = {
    async request(method, params) {
      calls.push({ method, params });
      if (method === "session.create") {
        sessionCounter += 1;
        return {
          sessionId: `session-${sessionCounter}`,
          nativeSessionId: `native-${sessionCounter}`,
          configOptions: [],
          profile: {
            id: params.profileId,
            revision: params.profileRevision || "host-revision",
            credentialRef: `credential-returned-${sessionCounter}`,
          },
        };
      }
      if (method === "session.close" || method === "session.setOption") return { ok: true };
      throw new Error(`Unexpected Host method: ${method}`);
    },
    stop() {},
  };
  controller.connections.set(p1.id, fakeHost(p1, { agent }));

  const workspaceLocal = mkdtempSync(join(tmpdir(), "acp-remote-life-credential-create-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    profileId: p1.id,
    localWorkspace: workspaceLocal,
    filesSide: "A",
    envAllow: "A",
  });
  assert.equal(created.ok, true, created.error);
  const conv = controller.findConversation(created.id);
  const createCall = calls.find((call) => call.method === "session.create");
  assert.ok(createCall);
  assert.equal(createCall.params.profileId, defaultProfileId(scope));
  assert.equal(createCall.params.credentialRef, defaultRef, "the remote branch sends credentialRef");
  assert.equal(
    conv.harnessCredentialRef,
    "credential-returned-1",
    "a Host-returned profile credentialRef is stored on the conversation",
  );

  // Restoring the conversation resumes it with its bound credential reference.
  controller.runtime.delete(conv.id);
  calls.length = 0;
  const resumedSessionId = await controller.ensureSession(conv);
  assert.ok(resumedSessionId);
  const resumeCall = calls.find(
    (call) => call.method === "session.create" && call.params.resumeNativeId,
  );
  assert.ok(resumeCall);
  assert.equal(resumeCall.params.credentialRef, "credential-returned-1");
  assert.equal(conv.harnessCredentialRef, "credential-returned-2");

  // A legacy conversation without a binding falls back to the default scope.
  const legacyId = "conv-legacy-default";
  addFakeConversation(controller, {
    id: legacyId,
    profileId: p1.id,
    workspaceLocal,
    nativeSessionId: "native-legacy",
  });
  const legacy = controller.findConversation(legacyId);
  delete legacy.harnessCredentialRef;
  calls.length = 0;
  const legacySessionId = await controller.ensureSession(legacy);
  assert.ok(legacySessionId);
  const legacyCreate = calls.find((call) => call.method === "session.create");
  assert.ok(legacyCreate);
  assert.equal(legacyCreate.params.credentialRef, defaultRef);
  assert.equal(legacyCreate.params.profileId, defaultProfileId(scope));
  assert.equal(legacy.harnessCredentialRef, "credential-returned-3");
});
