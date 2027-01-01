import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import {
  validateConfigureNewConversationPayload,
  validateCreateConversation,
  validateDraftWorkspaceListPayload,
  validatePromptPayload,
} from "../electron/lib/ipc-input.mjs";
import {
  createNotificationTracker,
  diffConversationNotifications,
} from "../src/lib/conversation-notifications.ts";

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

async function localController(t, scenario, options = {}) {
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
  const officialPluginsDir = writeMockHarnessPlugin({ scenario, ...options });

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-state-local-"));
  const controller = createLocalController({ stateDir, officialPluginsDir });
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    controller.dispose();
  };
  t.after(dispose);
  return { home, controller, stateDir, officialPluginsDir, dispose };
}

function createLocalController({ stateDir, officialPluginsDir }) {
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  return controller;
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

test("assistant replies can include images", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic", {
    extraArgs: ["--reply-image"],
  });
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: home,
    title: "image reply",
  });
  assert.equal(created.ok, true, created.error);
  const events = [];
  controller.on("conversation-message", (event) => {
    if (event.conversationId === created.id) events.push(event);
  });
  const sent = await controller.sendPrompt(created.id, "show me an image");
  assert.equal(sent.ok, true, sent.error);
  const expectedData =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  await waitFor(() => {
    const conv = controller.findConversation(created.id);
    return (
      conv &&
      conv.status === "idle" &&
      conv.messages.some(
        (message) =>
          message.role === "assistant" &&
          (message.blocks || []).some((block) => block.type === "image"),
      )
    );
  });

  const conv = controller.findConversation(created.id);
  const assistant = conv.messages.find((message) => message.role === "assistant");
  const image = assistant.blocks.find((block) => block.type === "image");
  assert.ok(image, "the assistant message keeps the image block");
  assert.equal(image.mimeType, "image/png");
  assert.ok(image.attachmentId, "the image is stored as an attachment");
  assert.equal("data" in image, false, "the log keeps metadata instead of base64 bytes");
  const log = readFileSync(controller.conversationLogPath(created.id), "utf8");
  assert.ok(log.includes(image.attachmentId), "the persisted log keeps the image reference");
  assert.ok(!log.includes(expectedData), "base64 image bytes are not persisted in the log");
  assert.ok(
    events.every((event) => !JSON.stringify(event).includes(expectedData)),
    "streaming message events do not carry base64 image bytes",
  );

  const preview = await controller.readMessageAttachment(created.id, image.attachmentId);
  assert.equal(preview.ok, true, preview.error);
  assert.equal(preview.file.kind, "image");
  assert.equal(preview.file.mimeType, "image/png");
  assert.equal(preview.file.base64, expectedData);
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
  assert.deepEqual(await send("/compact"), ["/compact"]);
  assert.deepEqual(await send("/goal 保留所有测试"), ["/goal 保留所有测试"]);
  assert.deepEqual(await send("/goal pause"), ["/goal pause"]);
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
  const attachedUser = conv.messages.find(
    (message) => message.role === "user" && message.attachments?.some((item) => item.name === "icon.png"),
  );
  assert.ok(attachedUser, "the user message keeps attachment metadata");
  const imageAttachment = attachedUser.attachments.find((item) => item.name === "icon.png");
  const imagePreview = await controller.readMessageAttachment(created.id, imageAttachment.id);
  assert.equal(imagePreview.ok, true, imagePreview.error);
  assert.equal(imagePreview.file.kind, "image");
  assert.equal(imagePreview.file.mimeType, "image/png");
  assert.equal(imagePreview.file.base64, data);
  const fileAttachment = attachedUser.attachments.find((item) => item.name === "文件.txt");
  const textPreview = await controller.readMessageAttachment(created.id, fileAttachment.id);
  assert.equal(textPreview.ok, true, textPreview.error);
  assert.equal(textPreview.file.kind, "text");
  assert.equal(textPreview.file.text, "secret-text");
  conv.agentInfo = { name: "deepseek-harness-acp" };
  const count = conv.messages.length;
  for (const text of ["/compact", "/goal 测试"]) {
    const result = await controller.sendPrompt(created.id, text);
    assert.equal(result.ok, false);
    assert.match(result.error, /DSH/);
    assert.equal(conv.messages.length, count);
  }
  assert.deepEqual(await send("ordinary text"), ["ordinary text"]);
  await controller.disconnect("localhost");
  assert.equal(snapshot().availableCommands, undefined);
  assert.equal(snapshot().promptCapabilities, undefined);
});

test("composer: connect discovers lazy session commands and options without sending a prompt", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "composer");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const { id } = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  const conv = controller.findConversation(id);
  const snapshot = () => controller.getRendererSnapshot().conversations.find((c) => c.id === id);
  const expectedOptions = snapshot().configOptions;
  assert.ok(expectedOptions.length);
  await controller.disconnect("localhost");
  assert.match((await controller.connectSession(id)).error, /未连接/);
  assert.match((await controller.connectSession("peer:other:chat")).error, /共享会话/);
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  assert.equal(snapshot().availableCommands, undefined);
  conv.configOptions = [];
  // No saved native session on the target Host, as after switching Hosts.
  conv.nativeSessions.localhost.nativeSessionId = conv.nativeSessionId = null;
  const agent = controller.connectionFor("localhost").agent;
  const request = agent.request.bind(agent);
  const calls = [];
  agent.request = (method, ...args) => {
    if (method.startsWith("session.")) calls.push(method);
    return request(method, ...args);
  };

  const pending = controller.connectSession(id);
  assert.match((await controller.connectSession(id)).error, /正在启动/);
  assert.match((await controller.sendPrompt(id, "blocked")).error, /正在启动/);
  assert.match((await controller.setOption(id, "mode", "plan")).error, /正在启动/);
  const result = await pending;
  assert.ok(result.ok, result.error);
  assert.ok((await controller.connectSession(id)).ok, "repeated connect reuses the live session");
  assert.deepEqual(calls, ["session.create"]);
  assert.equal(snapshot().availableCommands[0].name, "review");
  assert.deepEqual(snapshot().configOptions, expectedOptions);
  assert.equal(snapshot().status, "idle");
  assert.equal(conv.messages.length, 0);
  assert.ok((await controller.sendPrompt(id, "/review")).ok);
  assert.match((await controller.connectSession(id)).error, /仍在运行/);
  await waitFor(() => conv.status !== "running");
});

test("composer: deleting a conversation during native resume closes the late session", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "composer");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const { id } = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  const nativeId = controller.findConversation(id).nativeSessionId;
  controller.runtime.delete(id);
  const agent = controller.connectionFor("localhost").agent;
  const calls = [];
  const resume = Promise.withResolvers();
  agent.request = async (method, params) => {
    calls.push([method, params.sessionId || params.resumeNativeId]);
    if (method === "session.create") return resume.promise;
    return {};
  };
  const pending = controller.connectSession(id);
  await waitFor(() => calls.length);
  assert.ok((await controller.deleteConversation(id)).ok);
  resume.resolve({ sessionId: "late", nativeSessionId: nativeId });
  assert.match((await pending).error, /已删除/);
  assert.deepEqual(calls, [["session.create", nativeId], ["session.close", "late"]]);
  assert.equal(controller.runtime.has(id), false);
  assert.equal(controller.findConversation(id), null);
});

test("composer: setting an option lazily connects without starting a turn", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "composer");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const { id } = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  const conv = controller.findConversation(id);
  const snapshot = () => controller.getRendererSnapshot().conversations.find((c) => c.id === id);
  assert.ok(snapshot().configOptions.length);

  await controller.disconnect("localhost");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  assert.equal(snapshot().hostSessionActive, false);
  conv.nativeSessions.localhost.nativeSessionId = conv.nativeSessionId = null;
  const agent = controller.connectionFor("localhost").agent;
  const request = agent.request.bind(agent);
  const calls = [];
  agent.request = (method, ...args) => {
    if (method.startsWith("session.")) calls.push(method);
    return request(method, ...args);
  };

  const result = await controller.setOption(id, "reasoning_effort", "high");
  assert.ok(result.ok, result.error);
  assert.deepEqual(calls, ["session.create", "session.setOption"]);
  assert.equal(snapshot().hostSessionActive, true);
  assert.equal(snapshot().availableCommands[0].name, "review");
  assert.equal(snapshot().configOptions.find((option) => option.id === "reasoning_effort").currentValue, "high");
  assert.equal(snapshot().status, "idle");
  assert.equal(conv.messages.length, 0, "connecting for an option change must not add a prompt");
});

test("composer: model and reasoning options can change while a turn is running", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic", {
    extraArgs: ["--prompt-delay-ms", "300"],
  });
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const conv = controller.findConversation(created.id);
  const snapshot = () => controller.getRendererSnapshot().conversations.find((item) => item.id === created.id);
  const valueOf = (id) => snapshot().configOptions.find((option) => option.id === id)?.currentValue;

  const sent = await controller.sendPrompt(created.id, "keep the turn running");
  assert.ok(sent.ok, sent.error);
  assert.equal(conv.status, "running");

  const [model, reasoning] = await Promise.all([
    controller.setOption(created.id, "model", "mock-model-pro"),
    controller.setOption(created.id, "reasoning_effort", "high"),
  ]);
  assert.ok(model.ok, model.error);
  assert.ok(reasoning.ok, reasoning.error);
  assert.equal(valueOf("model"), "mock-model-pro");
  assert.equal(valueOf("reasoning_effort"), "high");
  assert.equal(conv.status, "running", "changing options must not interrupt the active turn");

  await waitFor(() => conv.status === "idle");
  assert.deepEqual(valueOf("model"), "mock-model-pro");
  assert.deepEqual(valueOf("reasoning_effort"), "high");
});

test("composer: new-conversation draft probe loads commands and lists workspace files", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "composer");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-draft-files-"));
  writeFileSync(join(workspace, "my-test-file.ts"), "export {};\n");
  writeFileSync(join(workspace, "README.md"), "# Draft\n");

  const probe = await controller.configureNewConversation({
    harnessId: "mock",
    profileId: "localhost",
    localWorkspace: workspace,
    filesSide: "A",
    envAllow: "A",
  });
  assert.ok(probe.ok, probe.error);
  assert.ok(Array.isArray(probe.availableCommands), "draft probe returns commands");
  assert.deepEqual(
    probe.availableCommands.map((command) => command.name),
    ["review"],
  );
  assert.equal(probe.agentInfo?.name, "qc-mock-acp-agent");
  assert.equal(probe.promptCapabilities?.attachments, true);
  assert.equal(controller.state.conversations.length, 0, "draft probe must not create a conversation");

  const listing = await controller.listDraftWorkspaceFiles(
    { profileId: "localhost", workspacePath: workspace, filesSide: "A", local: true },
    "",
  );
  assert.equal(listing.ok, true, listing.error);
  assert.deepEqual(
    listing.entries.map((entry) => entry.name),
    ["my-test-file.ts", "README.md"],
  );
  const missing = await controller.listDraftWorkspaceFiles({ profileId: "localhost", workspacePath: workspace }, "missing");
  assert.equal(missing.ok, false);
  const unset = await controller.listDraftWorkspaceFiles({ profileId: "localhost", workspacePath: "", filesSide: "B" }, "");
  assert.deepEqual(unset, { ok: true, path: "", entries: [] });

  assert.deepEqual(
    validateDraftWorkspaceListPayload({
      scope: { project: "ignored", peerId: "peer-1", workspaceId: "ws-1", filesSide: "B", local: true },
      path: "src",
    }),
    {
      scope: { peerId: "peer-1", workspaceId: "ws-1" },
      path: "src",
    },
  );
  assert.throws(() => validateDraftWorkspaceListPayload({ scope: { peerId: "peer-1" } }));
});

test("composer: draft options load without recording a conversation and apply before the first prompt", { timeout: 120000 }, async (t) => {
  const { controller, home, stateDir } = await localController(t, "basic");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const agent = controller.connectionFor("localhost").agent;
  const request = agent.request.bind(agent);
  const calls = [];
  const openProbes = new Set();
  agent.request = async (method, params, ...rest) => {
    if (method.startsWith("session.")) calls.push([method, params]);
    const result = await request(method, params, ...rest);
    if (method === "session.create") openProbes.add(result.sessionId);
    if (method === "session.close") assert.ok(openProbes.delete(params.sessionId));
    return result;
  };

  const target = { profileId: "localhost", harnessId: "mock", localWorkspace: home };
  const values = (result) => Object.fromEntries(result.configOptions.map(({ id, currentValue }) => [id, currentValue]));
  const model = { id: "model", currentValue: "mock-model-pro" };
  const effort = { id: "reasoning_effort", currentValue: "high" };
  const loaded = await controller.configureNewConversation(target);
  assert.ok(loaded.ok, loaded.error);
  assert.deepEqual(values(loaded), { model: "mock-model", reasoning_effort: "medium" });
  assert.deepEqual(calls.map(([method]) => method), ["session.create", "session.close"]);
  assert.notEqual(calls[0][1].cwd, target.localWorkspace);
  assert.equal(calls[0][1].clientBridge, false);

  const selectedModel = await controller.configureNewConversation(target, [], model);
  assert.ok(selectedModel.ok, selectedModel.error);
  const selectedEffort = await controller.configureNewConversation(target, [model], effort);
  assert.ok(selectedEffort.ok, selectedEffort.error);
  assert.deepEqual(values(selectedEffort), { model: "mock-model-pro", reasoning_effort: "high" });
  assert.deepEqual(controller.state.conversations, []);
  assert.equal(openProbes.size, 0, "every probe is closed before returning");
  assert.equal(calls.some(([method]) => method === "session.prompt"), false);
  const stored = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  assert.deepEqual(stored.conversations, []);
  assert.deepEqual(stored.newConversationDefaults[JSON.stringify(["localhost", "mock"])], [model, effort]);
  assert.deepEqual(values(await controller.configureNewConversation(target)), values(selectedEffort));

  // A second draft can change the defaults while this draft remains open.
  assert.ok((await controller.configureNewConversation(target, [], { ...model, currentValue: "mock-model" })).ok);
  assert.ok((await controller.configureNewConversation(target, [], { ...effort, currentValue: "low" })).ok);
  calls.length = 0;
  const created = await controller.createConversation({ ...target, initialOptions: [effort, model] });
  assert.ok(created.ok, created.error);
  const sent = await controller.sendPrompt(created.id, "first message");
  assert.ok(sent.ok, sent.error);
  await waitFor(() => controller.findConversation(created.id).status === "idle");
  assert.deepEqual(values(controller.findConversation(created.id)), values(selectedEffort));
  assert.deepEqual(calls.slice(-3).map(([method, params]) => [method, params.value]), [
    ["session.setOption", "mock-model-pro"], ["session.setOption", "high"], ["session.prompt", undefined],
  ]);
  assert.equal(controller.state.conversations.length, 1);
});

test("composer: refreshConversationOptions reloads the Harness catalog without losing the selection", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const conv = controller.findConversation(created.id);
  const nativeSessionId = conv.nativeSessionId;
  assert.equal(typeof nativeSessionId, "string");
  const before = conv.configOptions.find((option) => option.id === "model");
  assert.equal(before.choices.length, 2);
  const selected = await controller.setOption(created.id, "model", "mock-model-pro");
  assert.ok(selected.ok, selected.error);

  const agent = controller.connectionFor("localhost").agent;
  const originalRequest = agent.request.bind(agent);
  const calls = [];
  let addChoice = false;
  agent.request = async (method, params, ...rest) => {
    calls.push([method, params]);
    const result = await originalRequest(method, params, ...rest);
    if ((method === "session.create" || method === "session.setOption") && addChoice) {
      const model = result.configOptions?.find((option) => option.id === "model");
      if (model && !model.choices.some((choice) => choice.value === "mock-model-new")) {
        model.choices.push({ value: "mock-model-new", name: "Mock Model New" });
      }
    }
    return result;
  };

  addChoice = true;
  const tracker = createNotificationTracker();
  const notices = [];
  let seeded = false;
  const consume = (snapshot) => {
    const conversations = [
      ...(snapshot.conversations || []),
      ...(snapshot.sharedConversations || []),
    ];
    notices.push(
      ...diffConversationNotifications(tracker, conversations, { seed: !seeded }),
    );
    seeded = true;
  };
  controller.on("state", consume);
  consume(controller.getRendererSnapshot());
  const refreshed = await controller.refreshConversationOptions(created.id);
  assert.ok(refreshed.ok, refreshed.error);
  const after = controller.findConversation(created.id);
  const model = after.configOptions.find((option) => option.id === "model");
  assert.ok(model.choices.some((choice) => choice.value === "mock-model-new"));
  assert.equal(model.currentValue, "mock-model-pro");
  assert.equal(after.nativeSessionId, nativeSessionId);
  assert.ok(calls.some(([method]) => method === "session.close"));
  assert.ok(calls.some(([method, params]) =>
    method === "session.create" && params.resumeNativeId === nativeSessionId));
  assert.deepEqual(
    notices.filter((notice) => notice.kind === "completed" && notice.conversationId === created.id),
    [],
    "reconnecting for a model-list refresh must not report turn completion",
  );

  const live = controller.runtime.get(created.id).hostSessionId;
  calls.length = 0;
  const unchanged = await controller.refreshConversationOptions(created.id);
  assert.ok(unchanged.ok, unchanged.error);
  assert.equal(calls.some(([method, params]) =>
    method === "session.close" && params.sessionId === live), false,
  "an unchanged probe keeps the live session");
  assert.equal(calls.some(([method, params]) =>
    method === "session.create" && params.resumeNativeId === nativeSessionId), false,
  "an unchanged probe does not resume the live session again");
});

test("composer: draft option IPC validates and bounds the selections", () => {
  const options = { harnessId: "mock", localWorkspace: "/tmp/workspace" };
  const change = { id: "model", currentValue: "mock-model-pro" };
  assert.deepEqual(validateConfigureNewConversationPayload({ options, change }), { options, selections: [], change });
  assert.deepEqual(validateCreateConversation({ ...options, initialOptions: [
    { ...change, currentValue: "mock-model" }, change,
  ] }), { ...options, initialOptions: [change] });
  assert.throws(() => validateConfigureNewConversationPayload({ options, change: { id: "model", currentValue: {} } }));
  assert.throws(() => validateCreateConversation({ ...options, initialOptions: Array(17).fill(change) }));
});

test("composer: selections persist for reconnect and become defaults for new conversations", { timeout: 120000 }, async (t) => {
  const first = await localController(t, "basic");
  assert.ok((await first.controller.connectProfile({ mode: "local" })).ok);
  const created = await first.controller.createConversation({
    harnessId: "mock",
    localWorkspace: first.home,
    title: "options persistence",
  });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const savedSnapshot = () =>
    JSON.parse(readFileSync(join(first.stateDir, "state.json"), "utf8"))
      .conversations.find((conv) => conv.id === id);

  assert.ok((await first.controller.setOption(id, "model", "mock-model-pro")).ok);
  assert.ok((await first.controller.setOption(id, "reasoning_effort", "high")).ok);
  // setOption commits state immediately; no shutdown/other action is needed.
  const persisted = savedSnapshot();
  assert.equal(persisted.configOptions.find((option) => option.id === "model").currentValue, "mock-model-pro");
  assert.equal(
    persisted.configOptions.find((option) => option.id === "reasoning_effort").currentValue,
    "high",
  );

  first.dispose();
  const controller = createLocalController({
    stateDir: first.stateDir,
    officialPluginsDir: first.officialPluginsDir,
  });
  let disposed = false;
  t.after(() => {
    if (disposed) return;
    disposed = true;
    controller.dispose();
  });
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const resumed = await controller.connectSession(id);
  assert.ok(resumed.ok, resumed.error);
  const restored = controller.findConversation(id);
  assert.equal(restored.status, "idle", restored.error);
  assert.equal(
    restored.configOptions.find((option) => option.id === "model").currentValue,
    "mock-model-pro",
    "the saved model is re-applied after native resume/recreate",
  );
  assert.equal(
    restored.configOptions.find((option) => option.id === "reasoning_effort").currentValue,
    "high",
    "the saved reasoning effort is re-applied after native resume/recreate",
  );
  const agent = controller.connectionFor("localhost").agent;
  const request = agent.request.bind(agent);
  const selected = [];
  agent.request = (method, params, ...rest) => {
    if (method === "session.setOption") selected.push([params.configId, params.value]);
    return request(method, params, ...rest);
  };
  const createdNew = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: mkdtempSync(join(tmpdir(), "acp-remote-local-ws-")),
  });
  assert.ok(createdNew.ok, createdNew.error);
  const newConversation = controller.findConversation(createdNew.id);
  assert.deepEqual(selected, [["model", "mock-model-pro"], ["reasoning_effort", "high"]]);
  assert.equal(newConversation.configOptions.find((option) => option.id === "model").currentValue, "mock-model-pro");
  assert.equal(newConversation.configOptions.find((option) => option.id === "reasoning_effort").currentValue, "high");
  assert.equal(newConversation.messages.length, 0);
});

test("composer: stale saved option values fall back to the resumed defaults", { timeout: 120000 }, async (t) => {
  const first = await localController(t, "basic");
  assert.ok((await first.controller.connectProfile({ mode: "local" })).ok);
  const created = await first.controller.createConversation({
    harnessId: "mock",
    localWorkspace: first.home,
    title: "stale options",
  });
  assert.ok(created.ok, created.error);
  const id = created.id;
  assert.ok((await first.controller.setOption(id, "model", "mock-model-pro")).ok);
  assert.ok((await first.controller.setOption(id, "reasoning_effort", "high")).ok);
  first.dispose();

  const statePath = join(first.stateDir, "state.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  const stored = state.conversations.find((conv) => conv.id === id);
  stored.configOptions = stored.configOptions.map((option) =>
    option.id === "reasoning_effort" ? { ...option, currentValue: "retired-effort" } : option,
  );
  const defaults = state.newConversationDefaults[JSON.stringify(["localhost", "mock"])];
  defaults.find((option) => option.id === "reasoning_effort").currentValue = "retired-effort";
  writeFileSync(statePath, JSON.stringify(state, null, 2));

  const controller = createLocalController({
    stateDir: first.stateDir,
    officialPluginsDir: first.officialPluginsDir,
  });
  let disposed = false;
  t.after(() => {
    if (disposed) return;
    disposed = true;
    controller.dispose();
  });
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const resumed = await controller.connectSession(id);
  assert.ok(resumed.ok, resumed.error);
  const restored = controller.findConversation(id);
  assert.equal(
    restored.configOptions.find((option) => option.id === "model").currentValue,
    "mock-model-pro",
    "valid saved choices are still restored",
  );
  assert.equal(
    restored.configOptions.find((option) => option.id === "reasoning_effort").currentValue,
    "medium",
    "an unsupported saved choice falls back to the Harness default",
  );
  const next = await controller.createConversation({ harnessId: "mock", localWorkspace: first.home });
  assert.ok(next.ok, next.error);
  const newConversation = controller.findConversation(next.id);
  assert.equal(newConversation.configOptions.find((option) => option.id === "model").currentValue, "mock-model-pro");
  assert.equal(newConversation.configOptions.find((option) => option.id === "reasoning_effort").currentValue, "medium");
});

test("composer: config_option_update is persisted immediately", { timeout: 120000 }, async (t) => {
  const { controller, home, stateDir } = await localController(t, "basic");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const conv = controller.findConversation(created.id);
  const updated = conv.configOptions.map((option) =>
    option.id === "reasoning_effort" ? { ...option, currentValue: "low" } : option,
  );
  controller.applyUpdate(conv, null, { sessionUpdate: "config_option_update", configOptions: updated });
  const disk = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  assert.equal(
    disk.conversations.find((item) => item.id === created.id).configOptions
      .find((option) => option.id === "reasoning_effort").currentValue,
    "low",
  );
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

test("conversation unread: completed turns show a green dot until viewed", { timeout: 120000 }, async (t) => {
  const { controller, home, stateDir } = await localController(t, "basic");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  assert.equal(Boolean(conv.unread), false);
  const renderer = () => controller.getRendererSnapshot().conversations.find((item) => item.id === id);

  const sent = await controller.sendPrompt(id, "hello");
  assert.ok(sent.ok, sent.error);
  await waitFor(() => conv.status === "idle");
  assert.equal(conv.unread, true, "a finished turn marks the conversation as unread");
  assert.equal(renderer().unread, true);

  const read = await controller.markConversationRead(id);
  assert.ok(read.ok, read.error);
  assert.equal(conv.unread, false);
  assert.equal(renderer().unread, false);
  const disk = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  assert.equal(disk.conversations.find((item) => item.id === id).unread, false);
});

test("conversation pin: pinned state persists and reaches renderer snapshots", { timeout: 120000 }, async (t) => {
  const { controller, home, stateDir } = await localController(t, "basic");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  assert.equal(Boolean(conv.pinned), false);

  const pinned = await controller.setConversationPinned(id, true);
  assert.ok(pinned.ok, pinned.error);
  assert.equal(conv.pinned, true);
  assert.equal(
    controller.getRendererSnapshot().conversations.find((item) => item.id === id).pinned,
    true,
  );
  let disk = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  assert.equal(disk.conversations.find((item) => item.id === id).pinned, true);

  const unpinned = await controller.setConversationPinned(id, false);
  assert.ok(unpinned.ok, unpinned.error);
  assert.equal(conv.pinned, false);
  disk = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  assert.equal(disk.conversations.find((item) => item.id === id).pinned, false);
});

test("conversation continue: reconnects and continues an interrupted turn", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  conv.interrupted = true;
  conv.status = "error";
  conv.error = "interrupted";
  assert.ok((await controller.disconnect("localhost")).ok);

  const result = await controller.continueConversation(id);
  assert.ok(result.ok, result.error);
  await waitFor(() => conv.status === "idle" && conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text")));
  assert.equal(controller.getSnapshot().connection.status, "online");
  assert.equal(conv.interrupted, false);
  assert.equal(
    conv.messages.some((message) => message.role === "user"),
    false,
    "continuation adds no user message",
  );
});

test("conversation continue: continues the interrupted turn natively without adding a user message", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic", {
    extraArgs: ["--continuation"],
  });
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  const sent = await controller.sendPrompt(id, "hello");
  assert.ok(sent.ok, sent.error);
  await waitFor(() => conv.status === "idle");
  const usersBefore = conv.messages.filter((message) => message.role === "user");
  assert.equal(usersBefore.length, 1);

  conv.interrupted = true;
  conv.status = "error";
  conv.error = "interrupted";
  assert.ok((await controller.disconnect("localhost")).ok);

  const result = await controller.continueConversation(id);
  assert.ok(result.ok, result.error);
  await waitFor(
    () => {
      const lastAssistant = [...conv.messages].reverse().find((message) => message.role === "assistant");
      return (
        conv.status === "idle" &&
        Boolean(
          lastAssistant &&
            (lastAssistant.blocks || []).some(
              (block) => block.type === "text" && block.text.includes("Upstream retry reply."),
            ),
        )
      );
    },
  );
  assert.equal(conv.interrupted, false);
  const usersAfter = conv.messages.filter((message) => message.role === "user");
  assert.equal(usersAfter.length, usersBefore.length, "upstream continuation adds no user message");
  assert.equal(
    usersAfter.some((message) => /继续|Continue/.test(message.text || "")),
    false,
  );
});

test("conversation continue: continues interrupted work without replaying the original prompt", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic", {
    extraArgs: ["--echo-prompt"],
  });
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  const sent = await controller.sendPrompt(id, "hello world");
  assert.ok(sent.ok, sent.error);
  await waitFor(() => conv.status === "idle");
  const usersBefore = conv.messages.filter((message) => message.role === "user");
  const assistantsBefore = conv.messages.filter((message) => message.role === "assistant");
  assert.equal(usersBefore.length, 1);
  assert.equal(assistantsBefore.length, 1);

  conv.interrupted = true;
  conv.status = "error";
  conv.error = "interrupted";
  assert.ok((await controller.disconnect("localhost")).ok);

  const result = await controller.continueConversation(id);
  assert.ok(result.ok, result.error);
  await waitFor(
    () =>
      conv.status === "idle" &&
      conv.messages.filter((message) => message.role === "assistant").length === 2,
  );
  assert.equal(conv.interrupted, false);
  const usersAfter = conv.messages.filter((message) => message.role === "user");
  assert.equal(usersAfter.length, usersBefore.length, "continuation adds no user message");
  assert.equal(usersAfter[0].text, "hello world");
  const lastAssistant = [...conv.messages].reverse().find((message) => message.role === "assistant");
  const lastText = lastAssistant.blocks.map((block) => block.text || "").join("");
  assert.match(lastText, /(?:^|\n\n)(?:继续|Continue)$/, "the harness receives the short continuation instruction");
  assert.doesNotMatch(lastText, /不要重复已经完成的步骤|Continue the interrupted work/);
  assert.notEqual(lastAssistant.blocks[0].text, "hello world");
});

test("conversation continue: continues without a retry when native continuation is unavailable", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic", {
    extraArgs: ["--continuation", "--continuation-unavailable", "--echo-prompt"],
  });
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  const sent = await controller.sendPrompt(id, "hello");
  assert.ok(sent.ok, sent.error);
  await waitFor(() => conv.status === "idle");
  const userCount = conv.messages.filter((message) => message.role === "user").length;
  const assistantCount = conv.messages.filter((message) => message.role === "assistant").length;

  conv.interrupted = true;
  conv.status = "error";
  conv.error = "interrupted";
  assert.ok((await controller.disconnect("localhost")).ok);

  const result = await controller.continueConversation(id);
  assert.ok(result.ok, result.error);
  await waitFor(
    () =>
      conv.status === "idle" &&
      conv.messages.filter((message) => message.role === "assistant").length === assistantCount + 1,
  );
  assert.equal(conv.interrupted, false);
  assert.equal(conv.messages.filter((message) => message.role === "user").length, userCount);
  const assistant = [...conv.messages].reverse().find((message) => message.role === "assistant");
  assert.match(
    assistant.blocks.map((block) => block.text || "").join(""),
    /(?:^|\n\n)(?:继续|Continue)$/,
  );
  assert.equal(conv.status, "idle");
});

test("conversation continue: continues without replaying the original prompt or attachments", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "composer");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  const data = Buffer.from("secret").toString("base64");
  const sent = await controller.sendPrompt(id, "see file", [
    { name: "a.txt", mimeType: "text/plain", data },
  ]);
  assert.ok(sent.ok, sent.error);
  await waitFor(() => conv.status === "idle");
  const firstAssistant = conv.messages.find((message) => message.role === "assistant");
  const firstSummary = JSON.parse(firstAssistant.blocks[0].text);
  assert.deepEqual(firstSummary, ["see file", ["resource", "text/plain", 6]]);

  conv.interrupted = true;
  conv.status = "error";
  conv.error = "interrupted";
  const result = await controller.continueConversation(id);
  assert.ok(result.ok, result.error);
  await waitFor(
    () =>
      conv.status === "idle" &&
      conv.messages.filter((message) => message.role === "assistant").length === 2,
  );
  assert.equal(conv.messages.filter((message) => message.role === "user").length, 1);
  const secondAssistant = [...conv.messages].reverse().find((message) => message.role === "assistant");
  const secondSummary = JSON.parse(secondAssistant.blocks[0].text);
  assert.equal(secondSummary.length, 1, "no original prompt or attachment blocks are replayed");
  assert.match(secondSummary[0], /^(?:继续|Continue)$/);
  assert.notDeepEqual(secondSummary, firstSummary);
});

test("conversation continue: falls back to a continuation prompt on an old Host without session.continue", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  const sent = await controller.sendPrompt(id, "hello");
  assert.ok(sent.ok, sent.error);
  await waitFor(() => conv.status === "idle");
  const userCount = conv.messages.filter((message) => message.role === "user").length;

  conv.interrupted = true;
  conv.status = "error";
  conv.error = "interrupted";
  const rt = controller.connections.get("localhost");
  assert.ok(rt?.info?.capabilities);
  rt.info = {
    ...rt.info,
    capabilities: { ...rt.info.capabilities, sessionContinue: false },
  };

  const result = await controller.continueConversation(id);
  assert.ok(result.ok, result.error);
  await waitFor(
    () =>
      conv.status === "idle" &&
      conv.messages.filter((message) => message.role === "user").length === userCount + 1,
  );
  const lastUser = [...conv.messages].reverse().find((message) => message.role === "user");
  assert.match(lastUser?.text || "", /继续|Continue/);
});

test("conversation continue: continues after a turn error without adding a user message", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic", {
    extraArgs: ["--fail-first-prompt", "--echo-prompt"],
  });
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  const sent = await controller.sendPrompt(id, "recover me");
  assert.ok(sent.ok, sent.error);
  await waitFor(() => conv.status === "error");
  assert.equal(conv.interrupted, true);
  assert.equal(conv.messages.filter((message) => message.role === "user").length, 1);

  const result = await controller.continueConversation(id);
  assert.ok(result.ok, result.error);
  await waitFor(() => conv.status === "idle" && conv.interrupted === false);
  assert.equal(conv.messages.filter((message) => message.role === "user").length, 1);
  const lastAssistant = [...conv.messages].reverse().find((message) => message.role === "assistant");
  assert.match(lastAssistant.blocks[0].text, /^(?:继续|Continue)$/);
  assert.notEqual(lastAssistant.blocks[0].text, "recover me");
});

test("conversation continue: sends the hidden continuation instruction only once across consecutive interruptions", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic", {
    extraArgs: ["--echo-prompt", "--fail-second-prompt"],
  });
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  const sent = await controller.sendPrompt(id, "do the work");
  assert.ok(sent.ok, sent.error);
  await waitFor(() => conv.status === "idle");
  assert.equal(conv.messages.filter((message) => message.role === "user").length, 1);
  assert.equal(conv.messages.filter((message) => message.role === "assistant").length, 1);

  conv.interrupted = true;
  conv.status = "error";
  conv.error = "interrupted";
  const first = await controller.continueConversation(id);
  assert.ok(first.ok, first.error);
  await waitFor(() => conv.status === "error" && conv.interrupted === true);
  assert.equal(conv.continuationInstructionSent, true);
  assert.equal(conv.messages.filter((message) => message.role === "user").length, 1);
  assert.equal(conv.messages.filter((message) => message.role === "assistant").length, 1);

  const second = await controller.continueConversation(id);
  assert.ok(second.ok, second.error);
  await waitFor(
    () =>
      conv.status === "error" &&
      conv.continuationUnavailable === true &&
      conv.errorInfo?.kind === "continuation-unavailable",
  );
  assert.equal(conv.status, "error", "a non-native Harness receives no second continuation prompt");
  assert.equal(conv.continuationInstructionSent, true);
  assert.equal(conv.errorCode, "EACP_UNSUPPORTED");
  assert.equal(conv.interrupted, false, "automatic continuation is exhausted");
  assert.equal(conv.continuationUnavailable, true);
  assert.match(conv.errorInfo?.hint || "", /新消息|新建对话|new message|new conversation/);
  assert.equal(
    conv.messages.filter((message) => message.role === "assistant").length,
    1,
    "no second continuation instruction is delivered",
  );
  assert.equal(
    conv.messages.some(
      (message) =>
        message.role === "assistant" &&
        (message.blocks || []).some((block) => /^(?:继续|Continue)$/.test(block.text || "")),
    ),
    false,
  );
  const errorNoticesBefore = conv.messages.filter(
    (message) => message.role === "system" && /远程执行失败/.test(message.text || ""),
  ).length;
  const third = await controller.continueConversation(id);
  assert.equal(third.ok, false, "an exhausted continuation is not retried again");
  assert.match(third.error || "", /新消息|新建对话|new message|new conversation/);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(
    conv.messages.filter(
      (message) => message.role === "system" && /远程执行失败/.test(message.text || ""),
    ).length,
    errorNoticesBefore,
    "repeated Continue clicks do not append duplicate error notices",
  );
});

test("conversation continue: an idle disconnected conversation only reconnects", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic");
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  const sent = await controller.sendPrompt(id, "hello");
  assert.ok(sent.ok, sent.error);
  await waitFor(() => conv.status === "idle");
  const beforeChat = conv.messages.filter((message) => message.role !== "system").length;
  assert.equal(conv.interrupted, false);
  assert.ok((await controller.disconnect("localhost")).ok);
  assert.equal(conv.status, "disconnected");

  const result = await controller.continueConversation(id);
  assert.ok(result.ok, result.error);
  assert.equal(conv.status, "idle");
  assert.equal(
    conv.messages.filter((message) => message.role !== "system").length,
    beforeChat,
    "idle recovery resumes without injecting a prompt",
  );
  assert.equal(controller.getRendererSnapshot().conversations.find((item) => item.id === id).hostSessionActive, true);
});

test("conversation compaction: stores structured compaction metadata as a notice block", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic", {
    extraArgs: ["--compaction"],
  });
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  const sent = await controller.sendPrompt(id, "/compact");
  assert.ok(sent.ok, sent.error);
  await waitFor(() => conv.status === "idle");
  const assistant = conv.messages.find((message) => message.role === "assistant");
  assert.ok(assistant);
  const compaction = assistant.blocks.find((block) => block.type === "compaction");
  assert.ok(compaction, "compaction metadata becomes a structured block");
  assert.equal(compaction.status, "done");
  assert.equal(compaction.trigger, "manual");
  assert.equal(compaction.items, 3);
  assert.equal(compaction.tokens, 120);
  assert.equal(compaction.preTokens, 1200);
  assert.equal(compaction.postTokens, 280);
  assert.equal(compaction.durationMs, 1200);
  assert.equal(compaction.summary, "Earlier work was summarized.");
  assert.equal(conv.usage.contextUsed, 280);
  assert.equal(conv.usage.contextSize, 1000);
  assert.equal(conv.contextUsageUnknown, undefined);
  assert.equal(conv.messages.find((message) => message.role === "user")?.slashCommand, true);
  assert.equal(
    assistant.blocks.some((block) => block.type === "text" && /Compacted/.test(block.text || "")),
    false,
    "fallback text is not duplicated as assistant prose",
  );
  const log = readFileSync(controller.conversationLogPath(id), "utf8");
  assert.ok(log.includes('"type":"compaction"'), "the structured block is persisted");
});

test("conversation compaction: supports ACP compaction_update and summary chunks", { timeout: 120000 }, async (t) => {
  const { controller, home } = await localController(t, "basic", {
    extraArgs: ["--compaction-standard", "--usage-update"],
  });
  assert.ok((await controller.connectProfile({ mode: "local" })).ok);
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: home });
  assert.ok(created.ok, created.error);
  const id = created.id;
  const conv = controller.findConversation(id);
  const sent = await controller.sendPrompt(id, "/compact");
  assert.ok(sent.ok, sent.error);
  await waitFor(() => conv.status === "idle");
  const assistant = conv.messages.find((message) => message.role === "assistant");
  assert.ok(assistant);
  const compactions = assistant.blocks.filter((block) => block.type === "compaction");
  assert.equal(compactions.length, 2);
  assert.equal(compactions[0].id, "std-1");
  assert.equal(compactions[0].status, "done");
  assert.equal(compactions[0].summary, "Earlier work summarized.");
  assert.equal(compactions[1].id, "std-2");
  assert.equal(compactions[1].status, "done");
  assert.equal(compactions[1].summary, "Replacement summary.");
  assert.equal(compactions[1].error, null);
  assert.equal(
    conv.contextUsageUnknown,
    true,
    "a compaction without a usage report marks the context usage unknown instead of keeping stale counters",
  );
  assert.equal(conv.messages.find((message) => message.role === "user")?.slashCommand, true);

  const next = await controller.sendPrompt(id, "hello again");
  assert.ok(next.ok, next.error);
  await waitFor(() => conv.status === "idle" && conv.usage);
  assert.equal(conv.usage.contextUsed, 4096);
  assert.equal(conv.usage.contextSize, 16384);
  assert.equal(conv.contextUsageUnknown, undefined, "a later usage_update clears the unknown flag");
});
