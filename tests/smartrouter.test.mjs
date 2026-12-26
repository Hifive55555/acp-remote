import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeTicket, parseTicket } from "../plugins/official-smartrouter/client.mjs";
import { buildConfigOptions } from "../plugins/official-smartrouter/adapter.mjs";
import { FakeAcpClient, startFakeSmartRouter } from "./smartrouter-fake.mjs";
import { Controller } from "../electron/lib/controller.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const adapterPath = join(repoRoot, "plugins/official-smartrouter/adapter.mjs");
const officialDir = join(repoRoot, "plugins");
const hostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

function writeAdapterConfig(dir, config) {
  const file = join(dir, "config.json");
  writeFileSync(file, JSON.stringify(config, null, 2));
  return file;
}

test("SmartRouter cf2 ticket parsing and ACP config options", () => {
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
  const second = buildConfigOptions("claude", models, { model: "sonnet" });
  assert.equal(second.selected.effort, undefined, "sonnet has no effort options");
  assert.ok(!second.configOptions.some((o) => o.id === "effort"));
});

test("SmartRouter ACP adapter bridges session/new, prompt streaming, tool calls and cancel", { timeout: 60000 }, async (t) => {
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-sr-adapter-"));
  const configPath = writeAdapterConfig(dir, { ticket: gateway.ticket, projectId: "", provider: "claude", folder: "" });
  const client = new FakeAcpClient(process.execPath, [adapterPath], { env: { ACP_SMARTROUTER_CONFIG: configPath } });
  t.after(() => client.close());

  const init = await client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  assert.equal(init.agentInfo.name, "smartrouter-acp");
  assert.ok(init.agentCapabilities.sessionCapabilities.resume);

  const created = await client.request("session/new", { cwd: "/home/user/MyProject", mcpServers: [] });
  assert.match(created.sessionId, /^sess-/);
  assert.equal(created.configOptions.find((o) => o.id === "model").currentValue, "opus");
  assert.equal(created.configOptions.find((o) => o.id === "permission_mode").currentValue, "default");
  const projectCreate = gateway.requests.find((r) => r.method === "POST" && r.path === "/v1/projects");
  assert.equal(projectCreate.body.name, "MyProject");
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
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-sr-perm-"));
  const configPath = writeAdapterConfig(dir, { ticket: gateway.ticket, projectId: "", provider: "claude" });
  const client = new FakeAcpClient(process.execPath, [adapterPath], { env: { ACP_SMARTROUTER_CONFIG: configPath } });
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

test("SmartRouter ACP adapter resumes, loads history, and attaches an existing session", { timeout: 60000 }, async (t) => {
  const gateway = await startFakeSmartRouter();
  t.after(() => gateway.close());
  const project = { projectId: "p-existing", path: "/srv/projects/demo", displayName: "demo", sessions: [], localFolder: null };
  gateway.projects.push(project);
  gateway.makeSession(project, "claude", "sess-existing-1", "已有会话", [
    { id: "m1", kind: "text", role: "user", content: "旧问题" },
    { id: "m2", kind: "tool_use", toolId: "t-old", toolName: "Bash", toolInput: { command: "pwd" }, toolResult: { content: "/srv/projects/demo", isError: false } },
    { id: "m3", kind: "text", role: "assistant", content: "旧回答" },
  ]);
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-sr-resume-"));
  const configPath = writeAdapterConfig(dir, { ticket: gateway.ticket, projectId: "", attachSessionId: "sess-existing-1" });
  const client = new FakeAcpClient(process.execPath, [adapterPath], { env: { ACP_SMARTROUTER_CONFIG: configPath } });
  t.after(() => client.close());
  await client.request("initialize", { protocolVersion: 1 });

  const attached = await client.request("session/new", { cwd: "/tmp/other-workspace", mcpServers: [] });
  assert.equal(attached.sessionId, "sess-existing-1");
  const configAfter = JSON.parse(readFileSync(configPath, "utf8"));
  assert.equal(configAfter.attachSessionId, undefined, "attachSessionId is one-shot");
  assert.equal(gateway.requests.filter((r) => r.method === "POST" && r.path === "/v1/sessions").length, 0, "attaching does not create a new session");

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

test("official SmartRouter plugin saves the Key, registers the harness, and works end-to-end through Controller", { timeout: 120000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-sr-home-"));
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
  const project = { projectId: "p-demo", path: "/srv/projects/demo", displayName: "demo", sessions: [], localFolder: null };
  gateway.projects.push(project);
  gateway.makeSession(project, "claude", "sess-demo-0001", "旧会话", []);

  const codec = {
    encrypt: (text) => Buffer.from(text, "utf8").toString("base64"),
    decrypt: (text) => Buffer.from(text, "base64").toString("utf8"),
  };
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-sr-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    officialPluginsDir: officialDir,
    pluginHostScriptPath: hostScriptPath,
    appVersion: "0.1.0-beta.1",
    pluginSecretCodec: codec,
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const plugin = controller.getSnapshot().plugins.find((item) => item.id === "official.smartrouter");
  assert.ok(plugin, "SmartRouter plugin is discovered");
  assert.equal(plugin.status, "active", plugin.error || "");
  assert.ok(plugin.panels.some((panel) => panel.id === "smartrouter"));
  const initial = await controller.renderPluginPanel("official.smartrouter", "smartrouter", {});
  assert.equal(initial.ok, true, initial.error);
  assert.ok(JSON.stringify(initial.view).includes("SmartRouter Key"));

  const saved = await controller.pluginPanelAction(
    "official.smartrouter",
    "smartrouter",
    { type: "submit", id: "config", values: { ticket: gateway.ticket, project: "", folder: "" } },
    { provider: "claude" },
  );
  assert.equal(saved.ok, true, saved.error);

  const configPath = join(home, ".acp-remote", "smartrouter", "config.json");
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  assert.equal(config.ticket, gateway.ticket);
  assert.equal(config.provider, "claude");
  if (process.platform !== "win32") assert.equal(statSync(configPath).mode & 0o777, 0o600);
  assert.ok(statSync(join(home, ".acp-remote", "smartrouter", "adapter.mjs")).isFile());
  assert.ok(statSync(join(home, ".acp-remote", "smartrouter", "client.mjs")).isFile());
  const harnessFile = JSON.parse(readFileSync(join(home, ".acp-remote", "harnesses.json"), "utf8"));
  const harnesses = Array.isArray(harnessFile) ? harnessFile : harnessFile.harnesses;
  const entry = harnesses.find((item) => item.id === "smartrouter");
  assert.ok(entry, "smartrouter harness is registered");
  assert.equal(entry.kind, "smartrouter");
  assert.equal(entry.args[0], join(home, ".acp-remote", "smartrouter", "adapter.mjs"));
  assert.equal(entry.env.ACP_SMARTROUTER_CONFIG, configPath);
  assert.equal(entry.supportsOnlyA, false);
  const secretsRaw = readFileSync(join(stateDir, "plugin-secrets.json"), "utf8");
  assert.ok(!secretsRaw.includes(gateway.ticket), "the Key is encrypted at rest by the plugin secret store");

  const rendered = await controller.renderPluginPanel("official.smartrouter", "smartrouter", { provider: "claude" });
  assert.equal(rendered.ok, true, rendered.error);
  const viewText = JSON.stringify(rendered.view);
  assert.ok(viewText.includes("sess-demo-0001"), "recent SmartRouter sessions are listed");
  assert.ok(viewText.includes("demo"), "projects are listed");
  assert.ok(!viewText.includes(gateway.ticket), "the Key itself never appears in the panel");

  const attached = await controller.pluginPanelAction(
    "official.smartrouter",
    "smartrouter",
    { type: "submit", id: "attach", values: { sessionId: "sess-demo-0001" } },
    {},
  );
  assert.equal(attached.ok, true, attached.error);
  assert.equal(JSON.parse(readFileSync(configPath, "utf8")).attachSessionId, "sess-demo-0001");
  // Attach the existing session through the ACP adapter via a fresh harness list.
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const smartrouter = controller.getSnapshot().connection.info.harnesses.find((h) => h.id === "smartrouter");
  assert.ok(smartrouter, "local host discovers the registered SmartRouter harness");
  assert.equal(smartrouter.available, true, smartrouter.error || "");
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-sr-workspace-"));
  const attachedConv = await controller.createConversation({ harnessId: "smartrouter", localWorkspace: workspace });
  assert.equal(attachedConv.ok, true, attachedConv.error);
  const attachedConversation = controller.findConversation(attachedConv.id);
  assert.equal(attachedConversation.nativeSessionId, "sess-demo-0001", "the existing SmartRouter session is attached");
  // New conversation after the one-shot attach creates a SmartRouter project/session.
  const createdConv = await controller.createConversation({ harnessId: "smartrouter", localWorkspace: workspace });
  assert.equal(createdConv.ok, true, createdConv.error);
  const created = controller.findConversation(createdConv.id);
  assert.match(created.nativeSessionId, /^sess-/);
  assert.notEqual(created.nativeSessionId, "sess-demo-0001");

  const sent = await controller.sendPrompt(createdConv.id, "hello from ACP Remote");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const conv = controller.findConversation(createdConv.id);
    return conv && conv.status === "idle" && conv.messages.some((m) => m.role === "assistant" && JSON.stringify(m).includes("Hello world"));
  });
  const finalConv = controller.findConversation(createdConv.id);
  assert.equal(finalConv.nativeSessionId, created.nativeSessionId);

  await controller.pluginPanelAction(
    "official.smartrouter",
    "smartrouter",
    { type: "submit", id: "quota", values: {} },
    {},
  );
  assert.equal(gateway.quotaRefreshCount(), 1, "the quota refresh form calls the gateway");
});
