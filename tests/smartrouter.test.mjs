import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FakeAcpClient, startFakeSmartRouter } from "./smartrouter-fake.mjs";
import { Controller } from "../electron/lib/controller.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");

/**
 * The SmartRouter plugin source lives in the independent acp-remote-extensions
 * repository. Tests resolve it from ACP_REMOTE_SMARTROUTER_PLUGIN_DIR or a
 * sibling checkout (development) and skip when it is not available.
 */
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

function resolveMarketDir() {
  const candidates = [
    process.env.ACP_REMOTE_SMARTROUTER_MARKET_DIR,
    join(repoRoot, "..", "acp-remote-extensions-smartrouter", "public"),
    join(repoRoot, "..", "acp-remote-extensions", "public"),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, "index.json"))) return resolve(dir);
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
const { makeTicket, parseTicket } = pluginModules?.client ?? {};
const { buildConfigOptions, gatewayPermissionMode } = pluginModules?.adapter ?? {};

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

test("SmartRouter cf2 ticket parsing and ACP config options", (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const secret = "A".repeat(43);
  const ticket = parseTicket(makeTicket("https://203.0.113.10", secret, "vps"));
  assert.equal(ticket.origin, "https://203.0.113.10");
  assert.equal(ticket.secret, secret);
  assert.equal(ticket.name, "vps");
  assert.equal(ticket.id.length, 16);
  assert.throws(() => parseTicket("cf1.old"), /旧版/);
  assert.throws(() => parseTicket("not-a-key"), /cf2\./);
  assert.throws(() => parseTicket("cf2." + Buffer.from(JSON.stringify({ u: "https://example.com", k: secret, n: "" })).toString("base64url")), /网关地址/);
  assert.throws(() => parseTicket(makeTicket("https://203.0.113.10", "short", "x")), /秘密无效/);
  assert.equal(parseTicket("cf2." + Buffer.from(JSON.stringify({ u: "http://127.0.0.1:1", k: secret, n: "" })).toString("base64url"), { allowInsecure: true }).origin, "http://127.0.0.1:1");
  assert.throws(() => parseTicket("cf2." + Buffer.from(JSON.stringify({ u: "http://127.0.0.1:1", k: secret, n: "" })).toString("base64url")), /网关地址/);

  const models = [
    { value: "opus", label: "Opus", effort: { default: "high", values: [{ value: "low" }, { value: "high" }] } },
    { value: "sonnet", label: "Sonnet" },
  ];
  const first = buildConfigOptions("claude", models, {});
  assert.equal(first.selected.model, "opus");
  assert.equal(first.selected.effort, "high");
  assert.equal(first.selected.permissionMode, "default");
  assert.deepEqual(first.configOptions.find((o) => o.id === "permission_mode").options.map((o) => o.value), ["default", "acceptEdits", "plan", "bypassPermissions"]);
  assert.equal(
    first.configOptions.find((o) => o.id === "permission_mode").options.find((o) => o.value === "bypassPermissions").name,
    "跳过审批",
  );
  if (process.platform === "linux") {
    const unbound = buildConfigOptions("claude", models, {}, ticket, "/unbound");
    const local = unbound.configOptions.find(o => o.id === "isolation_mode");
    assert.deepEqual(local.options.map(o => o.value), ["isolated"]);
    for (const provider of ["codex", "agy", "claude"]) {
      for (const isolationMode of ["full-access", "full-access-network"]) {
        const active = buildConfigOptions(provider, models, { isolationMode, permissionMode: "plan" });
        assert.equal(active.configOptions.some(o => o.id === "permission_mode"), provider === "claude");
        const remote = buildConfigOptions(provider, models, { ...active.selected, isolationMode: "isolated" });
        assert.equal(remote.configOptions.find(o => o.id === "permission_mode").currentValue, "plan");
      }
    }
  }
  const second = buildConfigOptions("claude", models, { model: "sonnet" });
  assert.equal(second.selected.effort, undefined, "sonnet has no effort options");
  assert.ok(!second.configOptions.some((o) => o.id === "effort"));

  // SmartRouter runs Codex in a workspace-write sandbox that blocks network
  // and the local SSH client. An explicitly enabled local workspace must not
  // become unreachable just because the permission selector is on "default".
  if (process.platform === "linux") {
    assert.equal(
      gatewayPermissionMode("codex", { permissionMode: "default", isolationMode: "full-access" }),
      "bypassPermissions",
    );
    assert.equal(
      gatewayPermissionMode("codex", { permissionMode: "default", isolationMode: "full-access-network" }),
      "bypassPermissions",
    );
    assert.equal(
      gatewayPermissionMode("codex", { permissionMode: "acceptEdits", isolationMode: "full-access" }),
      "bypassPermissions",
    );
    assert.equal(
      gatewayPermissionMode("codex", { permissionMode: "default", isolationMode: "isolated" }),
      "default",
    );
    assert.equal(
      gatewayPermissionMode("claude", { permissionMode: "default", isolationMode: "full-access" }),
      "default",
    );
  }
});

function workspaceAction(result, action) {
  const options = result.configOptions.find(o => o.id === "isolation_mode").options;
  return options.find(o => o.value.startsWith(action + ":")).value;
}

function bindProject(home, gateway, path) {
  const { id, origin } = parseTicket(gateway.ticket, { allowInsecure: true });
  const dir = join(home, ".config", "SmartRouter Client");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "linux-folders.json"), JSON.stringify({ [id]: { [path]: home } }));
  return { id, origin };
}

test("SmartRouter adapter persists project access across restarts", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  if (process.platform !== "linux") return t.skip("Linux isolation option is only exposed on Linux");
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const home = mkdtempSync(join(tmpdir(), "acp-remote-sr-isolation-"));
  const env = {
    ACP_SMARTROUTER_TICKET: gateway.ticket,
    HOME: home,
    USERPROFILE: home,
    ACP_SMARTROUTER_ACCESS_DIR: join(home, "access"),
  };
  t.after(() => rmSync(home, { recursive: true, force: true }));
  env.XDG_CONFIG_HOME = join(home, ".config");
  gateway.projects.unshift({ projectId: "p", path: "/demo", displayName: "Demo", sessions: [] });
  bindProject(home, gateway, "/demo");
  let client = new FakeAcpClient(process.execPath, [adapterPath], { env });
  await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  const created = await client.request("session/new", { cwd: "/home/user/IsolationProject", mcpServers: [] });
  const option = created.configOptions.find((item) => item.id === "isolation_mode");
  assert.ok(option, "the isolation option is exposed with the other per-session config");
  assert.equal(option.currentValue, "isolated");
  assert.deepEqual(
    option.options.map((item) => item.value.split(":")[0]),
    ["isolated", "full-access"],
  );
  const changed = await client.request("session/set_config_option", {
    sessionId: created.sessionId,
    configId: "isolation_mode",
    value: workspaceAction(created, "full-access"),
  });
  assert.equal(changed.configOptions.find((item) => item.id === "isolation_mode").currentValue, "full-access");
  assert.deepEqual(changed.configOptions.find(o => o.id === "isolation_mode").options.map(o => o.value.split(":")[0]),
    ["full-access", "retry", "full-access-network", "isolated"]);
  await client.close();

  client = new FakeAcpClient(process.execPath, [adapterPath], { env });
  t.after(() => client.close());
  await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  const resumed = await client.request("session/resume", {
    sessionId: created.sessionId,
    cwd: "/home/user/IsolationProject",
    mcpServers: [],
  });
  assert.equal(
    resumed.configOptions.find((item) => item.id === "isolation_mode").currentValue,
    "full-access",
    "the adapter restores the persisted project selection",
  );
  const networked = await client.request("session/set_config_option", {
    sessionId: created.sessionId,
    configId: "isolation_mode",
    value: workspaceAction(resumed, "full-access-network"),
  });
  assert.equal(
    networked.configOptions.find((item) => item.id === "isolation_mode").currentValue,
    "full-access-network",
    "the network-capable workspace mode is selectable separately",
  );
});

test("SmartRouter Codex local workspace access ignores a restrictive permission mode", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  if (process.platform !== "linux") return t.skip("Linux isolation option is only exposed on Linux");
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const home = mkdtempSync(join(tmpdir(), "acp-remote-sr-codex-access-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = { projectId: "p-codex", path: "/srv/projects/codex", displayName: "codex", sessions: [] };
  gateway.projects.push(project);
  gateway.makeSession(project, "codex", "sess-codex-access", "Codex 工作区", []);
  const { id, origin } = bindProject(home, gateway, project.path);
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: {
      ACP_SMARTROUTER_TICKET: gateway.ticket,
      HOME: home,
      USERPROFILE: home,
      ACP_SMARTROUTER_ACCESS_DIR: join(home, "access"),
      XDG_CONFIG_HOME: join(home, ".config"),
    },
  });
  t.after(() => client.close());
  await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });

  const resumed = await client.request("session/resume", {
    sessionId: "sess-codex-access",
    cwd: "/home/user/CodexProject",
    mcpServers: [],
  });
  assert.equal(resumed.configOptions.find((item) => item.id === "permission_mode").currentValue, "default");
  const changed = await client.request("session/set_config_option", {
    sessionId: "sess-codex-access",
    configId: "isolation_mode",
    value: workspaceAction(resumed, "full-access"),
  });
  assert.equal(changed.configOptions.find((item) => item.id === "isolation_mode").currentValue, "full-access");

  await assert.rejects(client.request("session/prompt", {
    sessionId: "sess-codex-access", prompt: [{ type: "text", text: "通道未建立" }],
  }), /消息未发送/);
  assert.ok(!gateway.frames.some(f => f.type === "chat.send"));
  const grant = JSON.parse(readFileSync(join(home, "access", "projects", id + ".json")));
  const dir = join(home, ".acp-remote", "smartrouter");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, id + ".route.json"), JSON.stringify({
    ...grant, origin, owner: "01234567-89ab-cdef-0123-456789abcdef", expires: Date.now() + 30000,
  }));
  await client.request("session/prompt", {
    sessionId: "sess-codex-access",
    prompt: [{ type: "text", text: "检查本机工作区" }],
  });
  const withWorkspace = gateway.frames.filter((frame) => frame.inbound && frame.type === "chat.send").at(-1);
  assert.equal(
    withWorkspace.options.permissionMode,
    "bypassPermissions",
    "Codex must not be sandboxed out of the local SSH channel by the default permission mode",
  );

  await client.request("session/set_config_option", {
    sessionId: "sess-codex-access",
    configId: "isolation_mode",
    value: workspaceAction(changed, "isolated"),
  });
  await client.request("session/prompt", {
    sessionId: "sess-codex-access",
    prompt: [{ type: "text", text: "只在服务器运行" }],
  });
  const isolated = gateway.frames.filter((frame) => frame.inbound && frame.type === "chat.send").at(-1);
  assert.equal(isolated.options.permissionMode, "default", "isolated Codex sessions keep the selected permission mode");
});

test("SmartRouter client surfaces transport causes and retries only safe reads", async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const { SmartRouterClient } = pluginModules.client;
  const ticket = parseTicket(makeTicket("https://203.0.113.10", "B".repeat(43), "retry"));
  let calls = 0;
  const failing = async () => {
    calls += 1;
    const error = new TypeError("fetch failed");
    error.cause = { code: "ECONNRESET", message: "read ECONNRESET" };
    throw error;
  };
  const client = new SmartRouterClient(ticket, { fetchImpl: failing });
  await assert.rejects(client.projects(), /ECONNRESET/);
  assert.equal(calls, 2, "GET /v1/projects is retried once");
  calls = 0;
  await assert.rejects(client.request("POST", "/v1/projects", { name: "x" }), /ECONNRESET/);
  assert.equal(calls, 1, "POST writes are never retried");
  calls = 0;
  const timeout = async () => {
    calls += 1;
    const error = new TypeError("fetch failed");
    error.name = "TimeoutError";
    throw error;
  };
  const timedOut = new SmartRouterClient(ticket, { fetchImpl: timeout });
  await assert.rejects(timedOut.projects(), /请求超时/);
  assert.equal(calls, 1, "timeouts are not retried");
});

test("SmartRouter ACP adapter bridges session/new, prompt streaming, tool calls and cancel", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: gateway.ticket },
  });
  t.after(() => client.close());

  const init = await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  assert.equal(init.agentInfo.name, "smartrouter-acp");
  assert.ok(init.agentCapabilities.sessionCapabilities.resume);

  const created = await client.request("session/new", { cwd: "/home/user/MyProject", mcpServers: [] });
  assert.match(created.sessionId, /^sess-/);
  assert.equal(created.configOptions.find((o) => o.id === "model").currentValue, "opus");
  assert.equal(created.configOptions.find((o) => o.id === "permission_mode").currentValue, "default");
  const projectCreate = gateway.requests.find((r) => r.method === "POST" && r.path === "/v1/projects");
  assert.equal(projectCreate.body.name, "SmartRouter");
  const sessionCreate = gateway.requests.find((r) => r.method === "POST" && r.path === "/v1/sessions");
  assert.equal(sessionCreate.body.projectId, gateway.projects[0].projectId);
  assert.equal(sessionCreate.body.provider ?? "claude", "claude");

  const prompt = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "hello" }] });
  assert.equal(prompt.stopReason, "end_turn");
  const chunks = client.notifications
    .filter((p) => p.update.sessionUpdate === "agent_message_chunk")
    .map((p) => p.update.content.text)
    .join("");
  assert.equal(chunks, "Hello world", "stream deltas and the final text are not duplicated");
  const thought = client.notifications.find((p) => p.update.sessionUpdate === "agent_thought_chunk");
  assert.equal(thought.update.content.text, "思考中");
  const toolCall = client.notifications.find((p) => p.update.sessionUpdate === "tool_call");
  assert.equal(toolCall.update.toolCallId, "tool-1");
  assert.equal(toolCall.update.title, "Read");
  assert.equal(toolCall.update.kind, "read");
  assert.equal(toolCall.update.status, "in_progress");
  const toolUpdate = client.notifications.find((p) => p.update.sessionUpdate === "tool_call_update" && p.update.toolCallId === "tool-1");
  assert.equal(toolUpdate.update.status, "completed");
  assert.equal(toolUpdate.update.content[0].content.text, "file contents");

  const sent = gateway.frames.filter((f) => f.inbound && f.type === "chat.send");
  assert.equal(sent.at(-1).content, "hello");
  assert.equal(sent.at(-1).options.model, "opus");
  assert.equal(sent.at(-1).options.effort, "high");
  assert.equal(sent.at(-1).options.permissionMode, "default");
  const subscribeIndex = gateway.frames.findIndex((f) => f.inbound && f.type === "chat.subscribe");
  const sendIndex = gateway.frames.findIndex((f) => f.inbound && f.type === "chat.send");
  assert.ok(subscribeIndex >= 0 && subscribeIndex < sendIndex, "the adapter subscribes before sending");

  const changed = await client.request("session/set_config_option", { sessionId: created.sessionId, configId: "model", value: "sonnet" });
  assert.equal(changed.configOptions.find((o) => o.id === "model").currentValue, "sonnet");
  assert.equal(changed.configOptions.find((o) => o.id === "effort").currentValue, "medium");
  const mode = await client.request("session/set_config_option", { sessionId: created.sessionId, configId: "permission_mode", value: "acceptEdits" });
  assert.equal(mode.configOptions.find((o) => o.id === "permission_mode").currentValue, "acceptEdits");
  const second = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "next" }] });
  assert.equal(second.stopReason, "end_turn");
  const sent2 = gateway.frames.filter((f) => f.inbound && f.type === "chat.send").at(-1);
  assert.equal(sent2.options.model, "sonnet");
  assert.equal(sent2.options.effort, "medium");
  assert.equal(sent2.options.permissionMode, "acceptEdits");

  const pending = client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "please cancel" }] }, 15000);
  await waitFor(() => gateway.frames.some((f) => f.inbound && f.type === "chat.send" && f.content.includes("cancel")));
  client.notify("session/cancel", { sessionId: created.sessionId });
  const cancelled = await pending;
  assert.equal(cancelled.stopReason, "cancelled");
  assert.ok(gateway.frames.some((f) => f.inbound && f.type === "chat.abort" && f.sessionId === created.sessionId));

  const closed = await client.request("session/close", { sessionId: created.sessionId });
  assert.deepEqual(closed, {});
});

test("SmartRouter ACP adapter relays permission requests both ways", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: gateway.ticket },
  });
  t.after(() => client.close());
  let answer = "allow";
  client.onServerRequest = (msg) => {
    if (msg.method !== "session/request_permission") return;
    assert.equal(msg.params.options.length, 2);
    client.respond(msg.id, { outcome: { outcome: "selected", optionId: answer } });
  };
  const init = await client.request("initialize", { protocolVersion: 1 });
  assert.equal(init.agentInfo.name, "smartrouter-acp");
  const created = await client.request("session/new", { cwd: "/tmp/permission-ws", mcpServers: [] });

  const first = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "need permission" }] });
  assert.equal(first.stopReason, "end_turn");
  assert.ok(client.serverRequests.some((r) => r.method === "session/request_permission" && r.params.toolCall.title === "Bash"));
  let response = gateway.frames.find((f) => f.inbound && f.type === "chat.permission-response");
  assert.equal(response.requestId, "req-1");
  assert.equal(response.allow, true);
  assert.equal(
    client.notifications.filter((p) => p.update.sessionUpdate === "agent_message_chunk").map((p) => p.update.content.text).join(""),
    "需要确认已允许",
  );

  answer = "reject";
  const second = await client.request("session/prompt", { sessionId: created.sessionId, prompt: [{ type: "text", text: "need permission again" }] });
  assert.equal(second.stopReason, "end_turn");
  response = gateway.frames.filter((f) => f.inbound && f.type === "chat.permission-response").at(-1);
  assert.equal(response.allow, false);
  assert.ok(client.notifications.some((p) => p.update.content?.text === "已拒绝"));
});

test("SmartRouter ACP adapter resumes and loads history of an existing session", { timeout: 60000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const project = { projectId: "p-existing", path: "/srv/projects/demo", displayName: "demo", sessions: [], localFolder: null };
  gateway.projects.push(project);
  gateway.makeSession(project, "claude", "sess-existing-1", "已有会话", [
    { id: "m1", kind: "text", role: "user", content: "旧问题" },
    { id: "m2", kind: "tool_use", toolId: "t-old", toolName: "Bash", toolInput: { command: "pwd" }, toolResult: { content: "/srv/projects/demo", isError: false } },
    { id: "m3", kind: "text", role: "assistant", content: "旧回答" },
  ]);
  const client = new FakeAcpClient(process.execPath, [adapterPath], {
    env: { ACP_SMARTROUTER_TICKET: gateway.ticket },
  });
  t.after(() => client.close());
  await client.request("initialize", { protocolVersion: 1 });

  const before = client.notifications.length;
  const loaded = await client.request("session/load", { sessionId: "sess-existing-1", cwd: "/tmp/other-workspace", mcpServers: [] });
  assert.ok(loaded.configOptions.length >= 1);
  const replayed = client.notifications.slice(before).map((p) => p.update);
  assert.equal(replayed[0].sessionUpdate, "user_message_chunk");
  assert.equal(replayed[0].content.text, "旧问题");
  assert.equal(replayed[1].sessionUpdate, "tool_call");
  assert.equal(replayed[1].status, "completed");
  assert.equal(replayed[2].sessionUpdate, "agent_message_chunk");
  assert.equal(replayed[2].content.text, "旧回答");

  const beforeResume = client.notifications.length;
  const resumed = await client.request("session/resume", { sessionId: "sess-existing-1", cwd: "/tmp/other-workspace", mcpServers: [] });
  assert.ok(resumed.configOptions.length >= 1);
  assert.equal(client.notifications.length, beforeResume, "session/resume does not replay history");

  const prompt = await client.request("session/prompt", { sessionId: "sess-existing-1", prompt: [{ type: "text", text: "继续" }] });
  assert.equal(prompt.stopReason, "end_turn");
  const sent = gateway.frames.filter((f) => f.inbound && f.type === "chat.send").at(-1);
  assert.equal(sent.sessionId, "sess-existing-1");
  assert.equal(sent.content, "继续");
});

test("SmartRouter plugin needs only the Key, syncs sessions, opens them, and creates new ones", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const home = mkdtempSync(join(tmpdir(), "acp-remote-sr-home-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousInsecure = process.env.ACP_SMARTROUTER_INSECURE;
  const previousXdgConfigHome = process.env.XDG_CONFIG_HOME;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.ACP_SMARTROUTER_INSECURE = "1";
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    if (previousInsecure === undefined) delete process.env.ACP_SMARTROUTER_INSECURE;
    else process.env.ACP_SMARTROUTER_INSECURE = previousInsecure;
    if (previousXdgConfigHome === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousXdgConfigHome;
  });

  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const workspaceA = mkdtempSync(join(tmpdir(), "acp-remote-sr-ws-a-"));
  const workspaceB = mkdtempSync(join(tmpdir(), "acp-remote-sr-ws-b-"));
  const project = { projectId: "p-demo", path: "/srv/projects/demo", displayName: "demo", sessions: [], localFolder: null };
  const projectB = { projectId: "p-other", path: "/srv/projects/other", displayName: "other", sessions: [], localFolder: null };
  gateway.projects.push(project, projectB);
  gateway.makeSession(project, "claude", "sess-demo-0001", "旧会话", [
    { id: "m1", kind: "text", role: "user", content: "旧问题" },
    { id: "m2", kind: "text", role: "assistant", content: "旧回答" },
  ]);
  gateway.makeSession(projectB, "codex", "sess-other-0001", "另一项目会话", []);
  gateway.makeSession(projectB, "agy", "sess-agy-0001", "Antigravity 项目会话", []);
  // SmartRouter's Linux client keeps project -> local folder bindings locally
  // instead of on the gateway; the plugin must use them as ACP workspaces.
  const keyId = parseTicket(gateway.ticket, { allowInsecure: true }).id;
  const smartRouterClientDir = join(home, ".config", "SmartRouter Client");
  mkdirSync(smartRouterClientDir, { recursive: true });
  writeFileSync(
    join(smartRouterClientDir, "linux-folders.json"),
    JSON.stringify({ [keyId]: { [project.path]: workspaceA, [projectB.path]: workspaceB } }),
  );

  const codec = {
    encrypt: (text) => Buffer.from(text, "utf8").toString("base64"),
    decrypt: (text) => Buffer.from(text, "base64").toString("utf8"),
  };
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-sr-state-"));
  cpSync(pluginDir, join(stateDir, "plugins", "official-smartrouter"), { recursive: true });
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    appVersion: "0.1.0-beta.7",
    pluginSecretCodec: codec,
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const discovered = controller.getSnapshot().plugins.find((item) => item.id === "official.smartrouter");
  assert.ok(discovered, "SmartRouter plugin is discovered");
  assert.equal(discovered.status, "disabled");
  const enabled = await controller.setPluginEnabled("official.smartrouter", true);
  assert.equal(enabled.ok, true, enabled.error);
  const plugin = controller.getSnapshot().plugins.find((item) => item.id === "official.smartrouter");
  assert.equal(plugin.status, "active", plugin.error || "");
  assert.ok(plugin.panels.some((panel) => panel.id === "smartrouter"));
  assert.ok(
    plugin.panels.some(
      (panel) =>
        panel.id === "new-session" && panel.newConversation === true && panel.form === true,
    ),
    "SmartRouter registers a form-mode New Conversation source",
  );
  assert.ok(plugin.settings.some((item) => item.id === "config"), "SmartRouter exposes its Key form in ACP settings");
  assert.ok(plugin.sidebar.some((item) => item.id === "smartrouter"));
  assert.ok(plugin.connections.some((item) => item.id === "smartrouter"));
  const initialSidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(initialSidebar.ok, true, initialSidebar.error);
  assert.equal(initialSidebar.view.title, "SmartRouter");
  assert.ok(JSON.stringify(initialSidebar.view).includes("未配置"));
  assert.deepEqual(
    initialSidebar.view.headerActions?.map((action) => [action.id, action.icon, action.openSettings]),
    [["configure", "settings", true]],
    "configuration lives in the sidebar header even before a Key is saved",
  );
  const initial = await controller.renderPluginPanel("official.smartrouter", "smartrouter", {});
  assert.equal(initial.ok, true, initial.error);
  assert.ok(JSON.stringify(initial.view).includes("设置 → 插件 → SmartRouter"));
  assert.equal(initial.view.controls, undefined, "no provider/Harness selector is shown");
  assert.ok(
    !initial.view.sections.some((section) => section.type === "form" && section.id === "config"),
    "the Key form moved out of the panel",
  );
  const initialSettings = await controller.renderPluginSettings("official.smartrouter", "config", {});
  assert.equal(initialSettings.ok, true, initialSettings.error);
  const initialForm = initialSettings.view.sections.find(
    (section) => section.type === "form" && section.id === "config",
  );
  assert.deepEqual(initialForm.fields.map((field) => field.name), ["ticket"], "only the Key field is required");

  const saved = await controller.pluginSettingsAction(
    "official.smartrouter",
    "config",
    { type: "submit", id: "config", values: { ticket: gateway.ticket } },
    {},
  );
  assert.equal(saved.ok, true, saved.error);

  const secretsRaw = readFileSync(join(stateDir, "plugin-secrets.json"), "utf8");
  assert.ok(!secretsRaw.includes(gateway.ticket), "the Key is encrypted at rest by the plugin secret store");
  const ticketId = parseTicket(gateway.ticket, { allowInsecure: true }).id;
  const harnessContribution = controller
    .getSnapshot()
    .plugins.find((item) => item.id === "official.smartrouter").harnesses.find((item) => item.id === `smartrouter-${ticketId}`);
  assert.ok(harnessContribution, "each SmartRouter connection contributes its own harness");
  assert.ok(String(harnessContribution.kind).startsWith("smartrouter"));
  assert.equal(harnessContribution.creatable, false, "SmartRouter sessions are created by the plugin, not by generic New Conversation");

  const sidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(sidebar.ok, true, sidebar.error);
  const linked = controller.getSnapshot().conversations.find((conv) => conv.nativeSessionId === "sess-demo-0001");
  assert.ok(linked, "SmartRouter sessions are automatically mirrored as ACP Remote conversations");
  assert.ok(String(linked.harnessKind).startsWith("smartrouter"));
  assert.equal(linked.harnessId, `smartrouter-${ticketId}`);
  assert.equal(linked.pluginId, "official.smartrouter");
  assert.equal(linked.pluginConnectionId, ticketId);
  assert.equal(linked.title, "旧会话");
  assert.equal(linked.titleSource, "plugin:official.smartrouter", "real gateway titles stay plugin-owned");
  assert.equal(linked.workspaceLocal, workspaceA, "workspace follows the project's bound local folder");
  assert.equal(linked.workspaceRemote, workspaceA);
  assert.deepEqual(linked.marker, { icon: "claude", badge: "smartrouter" });
  const linkedOther = controller
    .getSnapshot()
    .conversations.find((conv) => conv.nativeSessionId === "sess-other-0001");
  assert.ok(linkedOther, "sessions from another SmartRouter project are synced too");
  assert.deepEqual(linkedOther.marker, { icon: "codex", badge: "smartrouter" });
  const linkedAgy = controller
    .getSnapshot()
    .conversations.find((conv) => conv.nativeSessionId === "sess-agy-0001");
  assert.ok(linkedAgy, "Antigravity sessions are synced too");
  assert.deepEqual(linkedAgy.marker, { icon: "antigravity", badge: "smartrouter" });
  assert.equal(linkedOther.workspaceLocal, workspaceB, "different projects on one connection keep their own workspaces");
  assert.ok(linked.messages.some((message) => message.role === "user" && message.text === "旧问题"));
  assert.ok(JSON.stringify(linked.messages).includes("旧回答"), "session history is imported");
  assert.ok(linked.configOptions.some((option) => option.id === "model"), "linked sessions expose model options");
  assert.ok(linked.configOptions.some((option) => option.id === "effort"), "linked sessions expose reasoning effort");
  assert.ok(linked.configOptions.some((option) => option.id === "permission_mode"), "linked sessions expose permission mode");

  assert.equal(sidebar.view.title, "SmartRouter");
  assert.ok(sidebar.view.subtitle.includes("test-gw"), "sidebar shows the gateway name");
  assert.equal(sidebar.view.metrics, undefined, "sidebar does not show session/run/queue counts");
  assert.equal(sidebar.view.accent, "#c96442", "SmartRouter uses its terracotta sidebar accent");
  assert.deepEqual(
    sidebar.view.actions,
    undefined,
    "the sidebar card no longer shows bottom actions",
  );
  const detailsHeaderAction = sidebar.view.headerActions?.find((action) => action.id === "details");
  assert.deepEqual(
    detailsHeaderAction,
    { id: "details", label: "额度详情", icon: "info", openPanel: "smartrouter" },
    "the quota details link lives in the sidebar header actions",
  );
  const settingsHeaderAction = sidebar.view.headerActions?.find((action) => action.id === "configure");
  assert.deepEqual(
    settingsHeaderAction,
    { id: "configure", label: "配置", icon: "settings", openSettings: true },
    "the configuration gear lives in the sidebar header actions",
  );

  // Messages added on the SmartRouter side are synced when the sidebar refreshes.
  gateway.sessions.get("sess-demo-0001").messages.push({
    id: "m3",
    kind: "text",
    role: "assistant",
    content: "外部新回复",
  });
  gateway.projects[0].sessions[0].lastActivity = new Date(Date.now() + 10000).toISOString();
  const refreshed = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(refreshed.ok, true, refreshed.error);
  assert.ok(
    JSON.stringify(controller.findConversation(linked.id).messages).includes("外部新回复"),
    "refreshing the sidebar refreshes session history from SmartRouter",
  );

  const modelSet = await controller.setOption(linked.id, "model", "sonnet");
  assert.equal(modelSet.ok, true, modelSet.error);
  const effortSet = await controller.setOption(linked.id, "effort", "low");
  assert.equal(effortSet.ok, true, effortSet.error);
  const modeSet = await controller.setOption(linked.id, "permission_mode", "acceptEdits");
  assert.equal(modeSet.ok, true, modeSet.error);
  // A sidebar refresh must keep the selected model/effort and rebuild the
  // effort options for that model (not the default model's options).
  const optionRefresh = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(optionRefresh.ok, true, optionRefresh.error);
  const refreshedOptions = controller.findConversation(linked.id).configOptions;
  assert.equal(refreshedOptions.find((option) => option.id === "model")?.currentValue, "sonnet");
  assert.equal(refreshedOptions.find((option) => option.id === "effort")?.currentValue, "low");
  assert.deepEqual(
    refreshedOptions.find((option) => option.id === "effort")?.choices.map((option) => option.value),
    ["low", "medium"],
    "effort choices follow the selected model",
  );
  assert.equal(
    refreshedOptions.find((option) => option.id === "permission_mode")?.currentValue,
    "acceptEdits",
  );
  const sentOld = await controller.sendPrompt(linked.id, "继续旧会话");
  assert.equal(sentOld.ok, true, sentOld.error);
  await waitFor(() => {
    const conv = controller.findConversation(linked.id);
    return conv && conv.status === "idle" && JSON.stringify(conv.messages).includes("Hello world");
  });
  const oldSend = gateway.frames.filter((frame) => frame.inbound && frame.type === "chat.send").at(-1);
  assert.equal(oldSend.options.model, "sonnet");
  assert.equal(oldSend.options.effort, "low");
  assert.equal(oldSend.options.permissionMode, "acceptEdits");

  const newSessionForm = await controller.renderPluginPanel("official.smartrouter", "new-session", {
    values: { connection: ticketId, provider: "claude", project: "p-demo" },
  });
  assert.equal(newSessionForm.ok, true, newSessionForm.error);
  assert.ok(
    newSessionForm.view.fields.some((field) => field.type === "radio" && field.name === "project"),
    "the SmartRouter form offers project selection instead of one-click creation",
  );
  assert.equal(newSessionForm.view.submit?.id, "create");
  const created = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    {
      type: "submit",
      id: "create",
      values: { connection: ticketId, provider: "claude", project: "p-demo" },
    },
    { values: { connection: ticketId, provider: "claude", project: "p-demo" } },
  );
  assert.equal(created.ok, true, created.error);
  assert.match(created.sessionId, /^sess-/);
  const createdConversation = controller.findConversation(created.conversationId);
  assert.ok(createdConversation, "new SmartRouter session is linked to a client conversation");
  assert.equal(createdConversation.nativeSessionId, created.sessionId);
  assert.ok(String(createdConversation.harnessKind).startsWith("smartrouter"));
  assert.equal(
    createdConversation.titleSource,
    "default",
    "new SmartRouter sessions stay eligible for automatic titling",
  );
  assert.equal(createdConversation.status, "idle");
  assert.equal(createdConversation.workspaceLocal, workspaceA, "new sessions use their project's bound local workspace");
  const publicCreated = controller.getSnapshot().conversations.find((conv) => conv.id === created.conversationId);
  assert.equal(publicCreated.hostSessionActive, false, "linked conversations start the harness on demand");
  assert.equal(gateway.requests.filter((request) => request.method === "POST" && request.path === "/v1/sessions").length, 1, "new session action creates a SmartRouter session");

  const sent = await controller.sendPrompt(created.conversationId, "hello from ACP Remote");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const conv = controller.findConversation(created.conversationId);
    return conv && conv.status === "idle" && conv.messages.some((m) => m.role === "assistant" && JSON.stringify(m).includes("Hello world"));
  });
  const finalConv = controller.findConversation(created.conversationId);
  assert.equal(finalConv.nativeSessionId, created.sessionId);

  await controller.pluginPanelAction(
    "official.smartrouter",
    "smartrouter",
    { type: "submit", id: "quota", values: {} },
    {},
  );
  assert.equal(gateway.quotaRefreshCount(), 1, "the quota refresh form calls the gateway");
  // Older checkouts do not advertise the optional cross-device API.
  const ws = controller.peerWorkspaces().find(w => w.path === workspaceA);
  if (ws.forms.length || process.env.ACP_TEST_PEER_FORMS) {
    const ctx = { peerId: "peer-test" };
    controller.peerStore.addPeer({ id: ctx.peerId, name: "test" });
    controller.peerStore.setSettings({ shareMode: "continue" });
    const entry = ws.forms.find(f => f.title === "SmartRouter");
    assert.ok(entry);
    const input = { workspaceId: ws.id, key: entry.key, conversationId: entry.conversationId };
    const invoke = params => controller.runPeerContribution({ ...input, ...params }, ctx);
    const { form } = await invoke({});
    assert.equal(form.fields[0].name, "provider");
    assert.ok(!JSON.stringify(form).includes(gateway.ticket));
    const submit = { values: { provider: "claude" }, revision: form.revision };
    await assert.rejects(invoke({ ...submit, values: { provider: "claude", project: projectB.projectId } }));
    await assert.rejects(invoke({ ...submit, workspaceId: "other" }));
    await assert.rejects(invoke({ ...submit, revision: "old" }));
    await assert.rejects(invoke({ ...submit, values: { provider: "unknown" } }));
    const opened = await invoke(submit);
    assert.equal(controller.findConversation(opened.conversationId).workspaceLocal, workspaceA);
    controller.peerStore.setSettings({ shareMode: "read" });
    await assert.rejects(invoke(submit), { code: "EPERM" });
  }
  const quotaPanel = await controller.renderPluginPanel("official.smartrouter", "smartrouter", {});
  assert.equal(quotaPanel.ok, true, quotaPanel.error);
  const quotaText = JSON.stringify(quotaPanel.view);
  assert.ok(quotaPanel.view.sections.some((section) => section.type === "bars"), "quota panel shows quota bars");
  assert.ok(!quotaText.includes("sess-demo-0001"), "quota panel does not list sessions");
  assert.ok(!quotaText.includes("运行") && !quotaText.includes("排队"), "quota panel does not show run/queue counts");
  assert.equal(quotaPanel.view.accent, undefined, "quota panel titles keep the neutral theme color");
  const refreshedSidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(refreshedSidebar.ok, true, refreshedSidebar.error);
  assert.ok(Array.isArray(refreshedSidebar.view.bars) && refreshedSidebar.view.bars.length >= 1, "sidebar shows quota bars");
});

test("SmartRouter adopts conversations created from ACP Remote and keeps deleted sessions deleted", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const home = mkdtempSync(join(tmpdir(), "acp-remote-sr-adopt-home-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousInsecure = process.env.ACP_SMARTROUTER_INSECURE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.ACP_SMARTROUTER_INSECURE = "1";
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    if (previousInsecure === undefined) delete process.env.ACP_SMARTROUTER_INSECURE;
    else process.env.ACP_SMARTROUTER_INSECURE = previousInsecure;
  });

  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const workspaceA = mkdtempSync(join(tmpdir(), "acp-remote-sr-adopt-bound-"));
  const workspaceB = mkdtempSync(join(tmpdir(), "acp-remote-sr-adopt-new-"));
  const project = { projectId: "p-demo", path: "/srv/projects/demo", displayName: "demo", sessions: [], localFolder: workspaceA };
  gateway.projects.push(project);
  gateway.makeSession(project, "claude", "sess-old-0001", "旧镜像", []);

  const codec = {
    encrypt: (text) => Buffer.from(text, "utf8").toString("base64"),
    decrypt: (text) => Buffer.from(text, "base64").toString("utf8"),
  };
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-sr-adopt-state-"));
  cpSync(pluginDir, join(stateDir, "plugins", "official-smartrouter"), { recursive: true });
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    appVersion: "0.1.0-beta.7",
    pluginSecretCodec: codec,
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());
  await controller.setPluginEnabled("official.smartrouter", true);

  const saved = await controller.pluginSettingsAction(
    "official.smartrouter",
    "config",
    { type: "submit", id: "config", values: { ticket: gateway.ticket } },
    {},
  );
  assert.equal(saved.ok, true, saved.error);
  const sidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(sidebar.ok, true, sidebar.error);
  const ticketId = parseTicket(gateway.ticket, { allowInsecure: true }).id;
  const harnessId = `smartrouter-${ticketId}`;
  const oldMirror = controller
    .getSnapshot()
    .conversations.find((conv) => conv.nativeSessionId === "sess-old-0001");
  assert.ok(oldMirror, "registered SmartRouter session is mirrored");
  assert.equal(oldMirror.pluginConnectionId, ticketId);
  assert.equal(oldMirror.workspaceLocal, workspaceA);

  const smartrouterHarness = (controller.connectionFor("localhost")?.info?.harnesses || []).find(
    (item) => item.id === harnessId,
  );
  assert.equal(smartrouterHarness?.pluginId, "official.smartrouter");
  assert.equal(
    smartrouterHarness?.pluginConnectionId,
    ticketId,
    "the SmartRouter harness carries its plugin connection scope to the Host",
  );
  assert.equal(
    smartrouterHarness?.creatable,
    false,
    "the Host exposes SmartRouter as a non-creatable harness",
  );

  // The generic New Conversation path must refuse the plugin-managed harness.
  const rejected = await controller.createConversation({
    harnessId,
    profileId: "localhost",
    localWorkspace: workspaceB,
    filesSide: "A",
    envAllow: "A",
    title: "我的新会话",
  });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /只能通过插件创建会话|only creates conversations through its plugin/);

  // Simulate a conversation created by an older core before this change (no
  // plugin scope fields) plus an older plugin-created mirror for the same
  // native session.
  const newNativeId = "sess-manual-0001";
  const gatewayCreatedSession = gateway.makeSession(project, "claude", newNativeId, "我的新会话", []);
  assert.equal(gatewayCreatedSession.id, newNativeId);
  const createdId = "55555555-5555-4555-8555-555555555555";
  const createdConv = {
    id: createdId,
    title: "我的新会话",
    titleSource: "manual",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    profileId: "localhost",
    hostName: "本机",
    local: true,
    harnessId,
    harnessKind: `smartrouter-${ticketId}`,
    harnessLabel: "SmartRouter · 0.10.2",
    filesSide: "A",
    envAllow: "A",
    workspaceLocal: workspaceB,
    workspaceRemote: workspaceB,
    nativeSessionId: newNativeId,
    nativeSessions: {
      localhost: { nativeSessionId: newNativeId, watermark: 0, harnessKind: `smartrouter-${ticketId}` },
    },
    agentInfo: null,
    configOptions: [],
    usage: null,
    currentModeId: null,
    pendingPermission: null,
    pendingQuestions: [],
    status: "idle",
    statusText: null,
    error: null,
    errorCode: null,
    errorInfo: null,
    lastSyncedAt: null,
    messageCount: 0,
  };
  controller.state.conversations.unshift(createdConv);
  controller.attachConversationHistory(createdConv, []);
  const mirror = {
    ...createdConv,
    id: "99999999-9999-4999-8999-999999999999",
    title: "Untitled Session",
    titleSource: "plugin:official.smartrouter",
    pluginId: "official.smartrouter",
    pluginConnectionId: ticketId,
    workspaceLocal: workspaceA,
    workspaceRemote: workspaceA,
    nativeSessionId: newNativeId,
    nativeSessions: {
      localhost: { nativeSessionId: newNativeId, watermark: 0, harnessKind: `smartrouter-${ticketId}` },
    },
  };
  controller.state.conversations.unshift(mirror);
  controller.attachConversationHistory(mirror, []);

  // SmartRouter still reports "Untitled Session" for the freshly created
  // session; the user's title and chosen workspace must win.
  const gatewaySession = gateway.sessions.get(newNativeId);
  assert.ok(gatewaySession, "the native session is recorded on the gateway");
  gatewaySession.title = "Untitled Session";
  const listedSession = project.sessions.find((entry) => entry.id === newNativeId);
  if (listedSession) listedSession.summary = "Untitled Session";

  const refreshed = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(refreshed.ok, true, refreshed.error);
  const adopted = controller.findConversation(createdId);
  assert.ok(adopted, "the user-created conversation is kept");
  assert.equal(adopted.pluginId, "official.smartrouter");
  assert.equal(adopted.pluginConnectionId, ticketId);
  assert.equal(adopted.pluginWorkspacePinned, true);
  assert.equal(adopted.workspaceLocal, workspaceB, "the user's workspace is not rewritten");
  assert.equal(adopted.title, "我的新会话", "the user's title is not replaced by Untitled Session");
  assert.equal(controller.findConversation(mirror.id), null, "the redundant plugin mirror is removed");
  const sameNative = controller
    .getSnapshot()
    .conversations.filter((conv) => conv.nativeSessionId === newNativeId);
  assert.equal(sameNative.length, 1);
  assert.equal(
    gateway.requests.some(
      (request) => request.method === "DELETE" && request.path === `/v1/sessions/${newNativeId}`,
    ),
    false,
    "removing a redundant mirror must not archive the SmartRouter session",
  );
  const protectedRemove = await controller.handlePluginCall(
    "official.smartrouter",
    "conversations.remove",
    { conversationId: createdId },
  );
  assert.equal(protectedRemove.ok, false, "a plugin cannot remove a user-created conversation");
  assert.match(protectedRemove.error, /user|用户/);

  // A conversation created with the SmartRouter harness on another connected
  // Host (server B) is adopted too: it keeps its Host/workspace and gets the
  // SmartRouter scope instead of creating a localhost mirror.
  gateway.makeSession(project, "claude", "sess-remote-0002", "Untitled Session", []);
  const remoteConvId = "88888888-8888-4888-8888-888888888888";
  const remoteConv = {
    ...createdConv,
    id: remoteConvId,
    title: "远端新会话",
    titleSource: "manual",
    profileId: "server-b",
    hostName: "服务器 B",
    local: false,
    harnessId,
    harnessKind: `smartrouter-${ticketId}`,
    harnessLabel: "SmartRouter · 0.3.6",
    filesSide: "A",
    envAllow: "AB",
    workspaceLocal: workspaceB,
    workspaceRemote: "/root/.acp-remote/workspaces/remote-conv",
    nativeSessionId: "sess-remote-0002",
    nativeSessions: {},
    pluginId: undefined,
    pluginConnectionId: undefined,
    pluginWorkspacePinned: undefined,
    status: "idle",
    error: null,
  };
  controller.state.conversations.push(remoteConv);
  controller.attachConversationHistory(remoteConv, []);
  const remoteSync = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(remoteSync.ok, true, remoteSync.error);
  const adoptedRemote = controller.findConversation(remoteConvId);
  assert.ok(adoptedRemote, "remote conversation is kept");
  assert.equal(adoptedRemote.profileId, "server-b", "the Host chosen by the user is preserved");
  assert.equal(adoptedRemote.pluginId, "official.smartrouter");
  assert.equal(adoptedRemote.pluginConnectionId, ticketId);
  assert.equal(adoptedRemote.pluginWorkspacePinned, true);
  assert.equal(adoptedRemote.workspaceLocal, workspaceB, "remote conversation workspace is untouched");
  assert.equal(adoptedRemote.workspaceRemote, "/root/.acp-remote/workspaces/remote-conv");
  assert.equal(
    controller.getSnapshot().conversations.some(
      (conv) => conv.nativeSessionId === "sess-remote-0002" && conv.profileId === "localhost",
    ),
    false,
    "no localhost mirror is created for a remote SmartRouter conversation",
  );

  // Deleting the conversation archives the SmartRouter session so the next
  // sidebar refresh cannot bring it back.
  const deleted = await controller.deleteConversation(createdId);
  assert.equal(deleted.ok, true, deleted.error);
  await waitFor(() =>
    gateway.requests.some(
      (request) => request.method === "DELETE" && request.path === `/v1/sessions/${newNativeId}`,
    ),
  );
  const afterDelete = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(afterDelete.ok, true, afterDelete.error);
  assert.equal(
    controller.findConversation(createdId),
    null,
    "a deleted SmartRouter conversation is not recreated by the next sync",
  );
  assert.equal(
    controller.getSnapshot().conversations.some((conv) => conv.nativeSessionId === newNativeId),
    false,
  );
  assert.ok(controller.findConversation(oldMirror.id), "unrelated SmartRouter sessions remain");

  // Deleting the mirrored conversation also archives it on the gateway.
  const deletedMirror = await controller.deleteConversation(oldMirror.id);
  assert.equal(deletedMirror.ok, true, deletedMirror.error);
  await waitFor(() =>
    gateway.requests.some(
      (request) => request.method === "DELETE" && request.path === "/v1/sessions/sess-old-0001",
    ),
  );
  const afterMirrorDelete = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(afterMirrorDelete.ok, true, afterMirrorDelete.error);
  assert.equal(controller.findConversation(oldMirror.id), null);
  assert.equal(
    controller.getSnapshot().conversations.some((conv) => conv.nativeSessionId === "sess-old-0001"),
    false,
  );

  // Deleting a user-created conversation before any sync adopts it also removes
  // a stale plugin mirror for the same native session (cascade) and archives
  // the SmartRouter session, so a later refresh cannot resurrect it.
  const secondNative = "sess-manual-0002";
  gateway.makeSession(project, "claude", secondNative, "删除前先镜像", []);
  const secondId = "66666666-6666-4666-8666-666666666666";
  const secondConv = {
    ...createdConv,
    id: secondId,
    title: "删除前先镜像",
    nativeSessionId: secondNative,
    nativeSessions: {
      localhost: { nativeSessionId: secondNative, watermark: 0, harnessKind: `smartrouter-${ticketId}` },
    },
  };
  controller.state.conversations.unshift(secondConv);
  controller.attachConversationHistory(secondConv, []);
  const staleMirror = {
    ...secondConv,
    id: "77777777-7777-4777-8777-777777777777",
    title: "Untitled Session",
    titleSource: "plugin:official.smartrouter",
    pluginId: "official.smartrouter",
    pluginConnectionId: ticketId,
    pluginWorkspacePinned: false,
    workspaceLocal: workspaceA,
    workspaceRemote: workspaceA,
  };
  controller.state.conversations.unshift(staleMirror);
  controller.attachConversationHistory(staleMirror, []);
  const deletedSecond = await controller.deleteConversation(secondId);
  assert.equal(deletedSecond.ok, true, deletedSecond.error);
  assert.equal(
    controller.findConversation(staleMirror.id),
    null,
    "the stale plugin mirror is removed together with the deleted conversation",
  );
  await waitFor(() =>
    gateway.requests.some(
      (request) => request.method === "DELETE" && request.path === `/v1/sessions/${secondNative}`,
    ),
  );
  const afterSecondDelete = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(afterSecondDelete.ok, true, afterSecondDelete.error);
  assert.equal(
    controller.getSnapshot().conversations.some((conv) => conv.nativeSessionId === secondNative),
    false,
    "the deleted conversation is not resurrected as a plugin mirror",
  );
});

test("SmartRouter supports multiple saved servers with one active connection and terracotta icons", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const home = mkdtempSync(join(tmpdir(), "acp-remote-sr-multi-home-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousInsecure = process.env.ACP_SMARTROUTER_INSECURE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.ACP_SMARTROUTER_INSECURE = "1";
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    if (previousInsecure === undefined) delete process.env.ACP_SMARTROUTER_INSECURE;
    else process.env.ACP_SMARTROUTER_INSECURE = previousInsecure;
  });

  const first = await startFakeSmartRouter({ keyName: "first-gw", secret: "A".repeat(43) });
  const second = await startFakeSmartRouter({ keyName: "second-gw", secret: "B".repeat(43) });
  t.after(() => first.close());
  t.after(() => second.close());
  const workspaceA = mkdtempSync(join(tmpdir(), "acp-remote-sr-bound-"));
  const missingWorkspace = join(home, "missing-beta-folder");
  const projectA = { projectId: "p-a", path: "/srv/a", displayName: "alpha", sessions: [], localFolder: workspaceA };
  first.projects.push(projectA);
  first.makeSession(projectA, "claude", "sess-main-a1", "服务器一会话", []);
  const projectB = { projectId: "p-b", path: "/srv/b", displayName: "beta", sessions: [], localFolder: missingWorkspace };
  second.projects.push(projectB);
  second.makeSession(projectB, "claude", "sess-main-b1", "服务器二会话", []);

  const codec = {
    encrypt: (text) => Buffer.from(text, "utf8").toString("base64"),
    decrypt: (text) => Buffer.from(text, "base64").toString("utf8"),
  };
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-sr-multi-state-"));
  cpSync(pluginDir, join(stateDir, "plugins", "official-smartrouter"), { recursive: true });
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    appVersion: "0.1.0-beta.7",
    pluginSecretCodec: codec,
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());
  await controller.setPluginEnabled("official.smartrouter", true);

  const save = async (ticket) =>
    controller.pluginSettingsAction(
      "official.smartrouter",
      "config",
      { type: "submit", id: "config", values: { ticket } },
      {},
    );
  assert.equal((await save(first.ticket)).ok, true);
  assert.equal((await save(second.ticket)).ok, true);

  const bar = await controller.renderPluginConnections("official.smartrouter", "smartrouter", {});
  assert.equal(bar.ok, true, bar.error);
  assert.equal(bar.view.items.length, 2, "both SmartRouter servers appear in the connection bar");
  assert.equal(bar.view.accent, undefined, "the connection bar itself stays neutral");
  const firstId = parseTicket(first.ticket, { allowInsecure: true }).id;
  const secondId = parseTicket(second.ticket, { allowInsecure: true }).id;
  assert.equal(bar.view.items.find((item) => item.id === secondId)?.active, true, "last added connection is active");
  assert.equal(bar.view.items.find((item) => item.id === firstId)?.active, false);
  assert.ok(bar.view.items.every((item) => item.status === "online"));
  assert.ok(bar.view.items.every((item) => item.accent === "#c96442"));

  const conversations = controller.getSnapshot().conversations;
  const convA = conversations.find((conv) => conv.nativeSessionId === "sess-main-a1");
  const convB = conversations.find((conv) => conv.nativeSessionId === "sess-main-b1");
  assert.ok(convA && convB, "each connection syncs its own sessions");
  assert.equal(convA.pluginConnectionId, firstId);
  assert.equal(convB.pluginConnectionId, secondId);
  assert.equal(convA.workspaceLocal, workspaceA, "gateway-bound project.localFolder becomes the ACP workspace");
  assert.equal(
    convB.workspaceLocal,
    join(home, ".acp-remote", "workspaces", "SmartRouter", "second-gw", "beta"),
    "projects without a usable bound local folder fall back to a per-project workspace",
  );

  const selected = await controller.pluginConnectionAction(
    "official.smartrouter",
    "smartrouter",
    { type: "select", id: firstId },
    {},
  );
  assert.equal(selected.ok, true, selected.error);
  const activeBar = await controller.renderPluginConnections("official.smartrouter", "smartrouter", {});
  assert.equal(activeBar.view.items.find((item) => item.id === firstId)?.active, true);
  assert.equal(activeBar.view.items.find((item) => item.id === secondId)?.active, false);

  const sidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(sidebar.ok, true, sidebar.error);
  assert.ok(sidebar.view.subtitle.includes("first-gw"), "sidebar shows the active connection");
  assert.equal(sidebar.view.accent, "#c96442");
  const quota = await controller.renderPluginPanel("official.smartrouter", "smartrouter", {});
  assert.equal(quota.ok, true, quota.error);
  assert.ok(quota.view.description.includes(first.origin), "quota panel follows the active connection");
  const config = await controller.renderPluginSettings("official.smartrouter", "config", {});
  const list = config.view.sections.find((section) => section.type === "list");
  assert.equal(list.items.length, 2);
  assert.equal(list.items.find((item) => item.id === firstId)?.meta, "当前");
});

test("SmartRouter is installable from the built acp-remote-extensions market", { timeout: 120000 }, async (t) => {
  const marketDir = resolveMarketDir();
  if (!marketDir) return t.skip("acp-remote-extensions market output not found");
  // Isolate HOME so plugin activation/state never touches the developer's
  // real ~/.acp-remote or the plugin secrets/state directories.
  const home = mkdtempSync(join(tmpdir(), "acp-remote-sr-market-home-"));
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
  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const target = join(marketDir, decodeURIComponent(url.pathname).replace(/^\/+/, ""));
    if (!target.startsWith(marketDir) || !existsSync(target) || !statSync(target).isFile()) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "Content-Type": target.endsWith(".json") ? "application/json" : "application/octet-stream",
    });
    res.end(readFileSync(target));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  const marketUrl = `http://127.0.0.1:${address.port}/index.json`;

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-sr-market-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    pluginMarketUrl: marketUrl,
    appVersion: "0.1.0-beta.7",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const listed = await controller.listPluginMarket();
  assert.equal(listed.ok, true, listed.error);
  const entry = listed.plugins.find((item) => item.id === "official.smartrouter");
  assert.ok(entry, "market index includes official.smartrouter");
  assert.match(entry.version, /^0\.10\.\d+$/);
  assert.equal(entry.installed, false);
  assert.equal(entry.compatible, true);

  const installed = await controller.installPluginFromMarket("official.smartrouter", { confirm: () => true });
  assert.equal(installed.ok, true, installed.error);
  assert.equal(installed.version, entry.version);
  const plugin = controller.getSnapshot().plugins.find((item) => item.id === "official.smartrouter");
  assert.equal(plugin.version, entry.version);
  assert.equal(plugin.status, "active", plugin.error || "");
  assert.equal(plugin.enabled, true);
  assert.ok(plugin.panels.some((panel) => panel.id === "smartrouter"));
  assert.ok(plugin.settings.some((item) => item.id === "config"));
  assert.ok(plugin.sidebar.some((item) => item.id === "smartrouter"));

  // SmartRouter 0.7.x uses the form-mode New Conversation API and the inline
  // list directory-picker action added in ACP Remote 0.1.0-beta.7, so older
  // cores must treat the market entry as incompatible and refuse to install it.
  for (const oldVersion of ["0.1.0-beta.1", "0.1.0-beta.2", "0.1.0-beta.3", "0.1.0-beta.4", "0.1.0-beta.6"]) {
    const oldStateDir = mkdtempSync(join(tmpdir(), "acp-remote-sr-old-market-state-"));
    const oldController = new Controller({
      statePath: join(oldStateDir, "state.json"),
      hostScriptPath: join(repoRoot, "host/host.mjs"),
      pluginHostScriptPath: hostScriptPath,
      pluginMarketUrl: marketUrl,
      appVersion: oldVersion,
    });
    oldController.load();
    await oldController.pluginManager.waitReady();
    t.after(() => oldController.dispose());
    const oldListed = await oldController.listPluginMarket();
    assert.equal(oldListed.ok, true, oldListed.error);
    const oldEntry = oldListed.plugins.find((item) => item.id === "official.smartrouter");
    assert.ok(oldEntry, "market index includes official.smartrouter");
    assert.equal(oldEntry.compatible, false, `${oldVersion} must reject SmartRouter 0.10.2`);
    assert.ok(
      String(oldEntry.incompatibleReason).includes(">=0.1.0-beta.7"),
      "the incompatibility reason names the required kernel version",
    );
    const rejected = await oldController.installPluginFromMarket("official.smartrouter");
    assert.equal(rejected.ok, false, `${oldVersion} must not install SmartRouter 0.10.2`);
    assert.ok(String(rejected.error).includes(">=0.1.0-beta.7"));
  }
});

test("SmartRouter archives a conversation deleted while a sync is in flight", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const home = mkdtempSync(join(tmpdir(), "acp-remote-sr-race-home-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousInsecure = process.env.ACP_SMARTROUTER_INSECURE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.ACP_SMARTROUTER_INSECURE = "1";
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    if (previousInsecure === undefined) delete process.env.ACP_SMARTROUTER_INSECURE;
    else process.env.ACP_SMARTROUTER_INSECURE = previousInsecure;
  });

  const gateway = await startFakeSmartRouter({ keyName: "race-gw", secret: "R".repeat(43) });
  t.after(() => gateway.close());
  // Delay message history responses so the sync is still in flight when the
  // user clicks delete. Without a fix the sync finishes afterwards and
  // recreates the deleted conversation, and the deletion handler then treats
  // that recreated mirror as a second live conversation.
  const proxy = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    await new Promise((resolve) =>
      setTimeout(resolve, req.method === "GET" && req.url.includes("/messages") ? 250 : 0),
    );
    const upstream = await fetch(gateway.origin + req.url, {
      method: req.method,
      headers: { ...req.headers, host: new URL(gateway.origin).host },
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    const body = Buffer.from(await upstream.arrayBuffer());
    const headers = Object.fromEntries(upstream.headers.entries());
    delete headers["content-encoding"];
    delete headers["content-length"];
    res.writeHead(upstream.status, headers);
    res.end(body);
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => proxy.close(resolve)));
  const ticket = makeTicket(`http://127.0.0.1:${proxy.address().port}`, gateway.secret, "race-gw");

  const codec = {
    encrypt: (text) => Buffer.from(text, "utf8").toString("base64"),
    decrypt: (text) => Buffer.from(text, "base64").toString("utf8"),
  };
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-sr-race-bound-"));
  const project = { projectId: "p-race", path: "/srv/projects/race", displayName: "race", sessions: [], localFolder: workspace };
  gateway.projects.push(project);
  const targetId = "sess-race-target";
  gateway.makeSession(project, "claude", targetId, "目标会话", [
    { id: "m1", kind: "text", role: "user", content: "历史问题" },
  ]);
  for (let i = 0; i < 25; i += 1) {
    gateway.makeSession(project, "claude", `sess-race-${i}`, `并发会话 ${i}`, [
      { id: `m${i}`, kind: "text", role: "user", content: "历史" },
    ]);
  }

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-sr-race-state-"));
  cpSync(pluginDir, join(stateDir, "plugins", "official-smartrouter"), { recursive: true });
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    appVersion: "0.1.0-beta.7",
    pluginSecretCodec: codec,
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());
  assert.equal((await controller.setPluginEnabled("official.smartrouter", true)).ok, true);
  const saved = await controller.pluginSettingsAction(
    "official.smartrouter",
    "config",
    { type: "submit", id: "config", values: { ticket } },
    {},
  );
  assert.equal(saved.ok, true, saved.error);
  const initial = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(initial.ok, true, initial.error);
  const linked = controller.getSnapshot().conversations.find((conv) => conv.nativeSessionId === targetId);
  assert.ok(linked, "target session is mirrored");

  // Make every session look newer than its mirror so the next sidebar render
  // refreshes history for all of them.
  for (const projectSession of project.sessions) {
    projectSession.lastActivity = new Date(Date.now() + 10000).toISOString();
  }
  const render = controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  await new Promise((resolve) => setTimeout(resolve, 150));
  const deleted = await controller.deleteConversation(linked.id);
  assert.equal(deleted.ok, true, deleted.error);
  const rendered = await render;
  assert.equal(rendered.ok, true, rendered.error);
  await waitFor(() =>
    gateway.requests.some(
      (request) => request.method === "DELETE" && request.path === `/v1/sessions/${targetId}`,
    ),
  );
  await waitFor(
    () => !controller.getSnapshot().conversations.some((conv) => conv.nativeSessionId === targetId),
  );
  assert.equal(
    controller.getSnapshot().conversations.some((conv) => conv.nativeSessionId === targetId),
    false,
    "an in-flight sync must not resurrect the deleted conversation",
  );
  const after = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(after.ok, true, after.error);
  assert.equal(
    controller.getSnapshot().conversations.some((conv) => conv.nativeSessionId === targetId),
    false,
    "the deleted conversation stays deleted after another refresh",
  );
});
