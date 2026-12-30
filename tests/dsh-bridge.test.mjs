// End-to-end smoke test for the bundled DeepSeek Harness ACP bridge adapter.
//
// It runs the official.harness-dsh adapter script against the real @deepseek-ai/dsh
// CLI (when installed on PATH) with an isolated HOME and a deterministic local
// OpenAI-compatible mock provider. It asserts the three capabilities that the
// upstream automation-only dsh-acp profile omits: slash commands, the permission
// config option, and subagent progress folded into the parent tool card.
// The test skips cleanly when dsh is not installed.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveCommandOnPath } from "../host/host.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const pluginDir = resolve(
  process.env.ACP_REMOTE_DSH_PLUGIN_DIR ||
    join(repoRoot, "..", "acp-remote-extensions", "plugins", "official-harness-dsh"),
);
const adapterPath = join(pluginDir, "adapter.mjs");

function findDsh() {
  return resolveCommandOnPath("dsh", {
    envPath: process.env.PATH || "",
    platform: process.platform,
    env: process.env,
    cwd: process.cwd(),
  });
}

function mockChunk(delta, finish = null) {
  return {
    id: "chatcmpl-mock",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "mock-model",
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
}

function startMockModelServer({ failFirst = false, hangFirst = false, simple = false } = {}) {
  const requests = [];
  let failedOnce = false;
  let hungOnce = false;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      if (req.url?.endsWith("/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "mock-model", object: "model" }] }));
        return;
      }
      let parsed = {};
      try {
        parsed = JSON.parse(body || "{}");
      } catch {
        /* keep empty */
      }
      if (failFirst && !failedOnce) {
        failedOnce = true;
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "mock model temporarily unavailable" } }));
        return;
      }
      if (hangFirst && !hungOnce) {
        hungOnce = true;
        requests.push(parsed);
        // Hold the response open to simulate a connection lost mid-turn.
        return;
      }
      requests.push(parsed);
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      const serialized = JSON.stringify(messages);
      const isCompactionSummary = serialized.includes("CONTEXT CHECKPOINT COMPACTION");
      const hasToolResult = messages.some((message) => message.role === "tool");
      const isChild =
        !hasToolResult &&
        !messages.some((message) => message.tool_calls) &&
        serialized.includes("Do child task");
      const sendSse = (chunks) => {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      };
      if (isCompactionSummary) {
        sendSse([
          mockChunk({ role: "assistant", content: "" }),
          mockChunk({ content: "Mock checkpoint summary of earlier work." }),
          mockChunk({}, "stop"),
        ]);
        return;
      }
      if (simple && !hasToolResult) {
        sendSse([
          mockChunk({ role: "assistant", content: "" }),
          mockChunk({ content: "Simple reply" }),
          mockChunk({}, "stop"),
        ]);
        return;
      }
      if (isChild) {
        sendSse([
          mockChunk({ role: "assistant", content: "" }),
          mockChunk({ content: "Child finished work" }),
          mockChunk({}, "stop"),
        ]);
        return;
      }
      if (!hasToolResult) {
        const args = JSON.stringify({
          description: "Check child",
          name: "worker",
          prompt: "Do child task",
        });
        sendSse([
          mockChunk({
            role: "assistant",
            content: null,
            tool_calls: [
              {
                index: 0,
                id: "call_sub_1",
                type: "function",
                function: { name: "subagent", arguments: args },
              },
            ],
          }),
          mockChunk({}, "tool_calls"),
        ]);
        return;
      }
      sendSse([
        mockChunk({ role: "assistant", content: "" }),
        mockChunk({ content: "Parent done" }),
        mockChunk({}, "stop"),
      ]);
    });
  });
  return new Promise((resolveListen) => {
    server.listen(0, "127.0.0.1", () => {
      resolveListen({
        server,
        port: server.address().port,
        requests,
        close: () => new Promise((resolveClose) => server.close(resolveClose)),
      });
    });
  });
}

function createAcpClient(adapter, env, cwd, logs) {
  const child = spawn(process.execPath, [adapter], {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  const pending = new Map();
  const waiters = [];
  const updates = [];
  const childLog = [];
  const deliver = (message) => {
    if (message.id !== undefined && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) {
        const error = new Error(message.error.message || "ACP error");
        error.code = message.error.code;
        error.data = message.error.data;
        entry.reject(error);
      }
      else entry.resolve(message.result);
      return;
    }
    if (message.method === "session/update") {
      updates.push(message.params);
      for (const waiter of [...waiters]) {
        if (waiter.match(message.params)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(message.params);
        }
      }
    }
  };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      deliver(message);
    }
  });
  child.once("exit", (code, signal) => {
    childLog.push(`exit ${code} ${signal}`);
    for (const entry of pending.values()) entry.reject(new Error(`adapter exited before reply: ${stderr.slice(-400)}`));
    pending.clear();
  });
  const request = (method, params) =>
    new Promise((resolveRequest, rejectRequest) => {
      const id = nextId++;
      pending.set(id, { resolve: resolveRequest, reject: rejectRequest });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const waitForUpdate = (match, timeoutMs = 15000) =>
    new Promise((resolveWait, rejectWait) => {
      const existing = updates.find(match);
      if (existing) {
        resolveWait(existing);
        return;
      }
      const timer = setTimeout(() => {
        const index = waiters.findIndex((waiter) => waiter === entry);
        if (index >= 0) waiters.splice(index, 1);
        rejectWait(new Error(`timed out waiting for update; stderr=${stderr.slice(-1000)}`));
      }, timeoutMs);
      const entry = {
        match,
        resolve: (value) => {
          clearTimeout(timer);
          resolveWait(value);
        },
      };
      waiters.push(entry);
    });
  return {
    child,
    request,
    updates,
    waitForUpdate,
    get stderr() {
      return stderr;
    },
    logs,
    childLog,
    close: async () => {
      try {
        child.stdin.end();
      } catch {
        /* ignore */
      }
      await new Promise((resolveExit) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolveExit();
          return;
        }
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolveExit();
        }, 3000);
        timer.unref?.();
        child.once("exit", () => {
          clearTimeout(timer);
          resolveExit();
        });
      });
    },
  };
}

test("dsh bridge adapter: commands, permission preset and subagent progress over the stock acp profile", {
  timeout: 90000,
  skip:
    process.platform === "win32" ||
    !existsSync(adapterPath) ||
    !findDsh(),
}, async (t) => {
  const mock = await startMockModelServer();
  t.after(() => mock.close());
  const home = mkdtempSync(join(tmpdir(), "acp-remote-dsh-bridge-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-dsh-bridge-ws-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const dshHome = join(home, ".dsh");
  const profileDir = join(dshHome, "profiles", "acp");
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(
    join(profileDir, "cordis.patch.yml"),
    [
      "- id: llm-pi-ai",
      "  config:",
      "    providers:",
      "      mock:",
      "        apiKeyEnv: MOCK_API_KEY",
      "        api: openai-completions",
      `        baseURL: http://127.0.0.1:${mock.port}/v1`,
      "        models:",
      "          - id: mock-model",
      "            name: mock-model",
      "- id: agent-default-model",
      "  config:",
      "    provider: mock",
      "    model: mock-model",
      "",
    ].join("\n"),
  );
  // Avoid routing localhost mock requests through a workstation proxy.
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    DSH_HOME: dshHome,
    MOCK_API_KEY: "mock-key",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  };
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"]) {
    delete env[key];
  }

  const client = createAcpClient(adapterPath, env, workspace, []);
  t.after(() => client.close());

  const init = await client.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      session: { configOptions: { boolean: {} } },
      elicitation: { form: {} },
    },
    clientInfo: { name: "acp-remote", version: "test" },
  });
  assert.equal(init.protocolVersion, 1);
  assert.equal(init.agentInfo?.name, "deepseek-harness-acp");

  const created = await client.request("session/new", {
    cwd: workspace,
    mcpServers: [],
  });
  assert.equal(typeof created.sessionId, "string");
  const permission = created.configOptions?.find((option) => option.id === "permission");
  assert.ok(permission, "permission config option is advertised");
  assert.deepEqual(
    permission.options.map((option) => option.value),
    ["read-only", "workspace-write", "danger-full-access"],
  );
  assert.equal(permission.currentValue, "workspace-write");
  assert.ok(created.configOptions.some((option) => option.id === "model"));

  const commands = await client.waitForUpdate(
    (params) => params.update?.sessionUpdate === "available_commands_update",
  );
  const names = commands.update.availableCommands.map((command) => command.name);
  for (const name of ["compact", "goal", "permission", "plan"]) {
    assert.ok(names.includes(name), `slash command /${name} is advertised`);
  }

  const changed = await client.request("session/set_config_option", {
    sessionId: created.sessionId,
    configId: "permission",
    value: "read-only",
  });
  assert.equal(
    changed.configOptions.find((option) => option.id === "permission")?.currentValue,
    "read-only",
    "permission preset switches through session/set_config_option",
  );

  // Direct commands execute without a model request.
  const requestsBefore = mock.requests.length;
  const permissionResult = await client.request("session/prompt", {
    sessionId: created.sessionId,
    prompt: [{ type: "text", text: "/permission" }],
  });
  assert.equal(permissionResult.stopReason, "end_turn");
  assert.equal(mock.requests.length, requestsBefore, "slash commands do not reach the model");
  const commandText = client.updates
    .filter((params) => params.sessionId === created.sessionId && params.update?.sessionUpdate === "agent_message_chunk")
    .map((params) => params.update.content?.text || "")
    .join("");
  assert.match(commandText, /current preset read-only/);

  // Subagent progress: the parent tool card stays open and receives the child
  // transcript, then settles with the final child output.
  const delegated = await client.request("session/prompt", {
    sessionId: created.sessionId,
    prompt: [{ type: "text", text: "please delegate" }],
  });
  assert.equal(delegated.stopReason, "end_turn");
  assert.ok(mock.requests.length > requestsBefore, "the prompt reached the mock model");
  const parentUpdates = client.updates.filter((params) => params.sessionId === created.sessionId);
  const toolStart = parentUpdates.find(
    (params) => params.update?.sessionUpdate === "tool_call" && params.update.toolCallId === "call_sub_1",
  );
  assert.ok(toolStart, "the subagent delegation opens a parent tool card");
  const transcriptUpdate = parentUpdates.find(
    (params) =>
      params.update?.sessionUpdate === "tool_call_update" &&
      params.update.toolCallId === "call_sub_1" &&
      String(params.update.content?.[0]?.content?.text || "").includes("Child finished work"),
  );
  assert.ok(transcriptUpdate, "child output is folded into the parent tool card while it runs");
  assert.equal(
    transcriptUpdate.update.status,
    undefined,
    "the transcript update keeps the running card in progress until settlement",
  );
  const finalUpdate = [...parentUpdates]
    .reverse()
    .find(
      (params) =>
        params.update?.sessionUpdate === "tool_call_update" &&
        params.update.toolCallId === "call_sub_1" &&
        params.update.status === "completed",
    );
  assert.ok(finalUpdate, "the subagent card settles as completed");
  const finalText = String(finalUpdate.update.content?.[0]?.content?.text || "");
  assert.match(finalText, /Subagent `spawn`/);
  assert.match(finalText, /Child finished work/);
  assert.match(finalText, /Subagent completed/);
  assert.ok(
    finalUpdate.update.content.some((block) => block.content?.text === "Child finished work"),
    "the child's final output remains part of the settled card",
  );
  const parentText = parentUpdates
    .filter((params) => params.update?.sessionUpdate === "agent_message_chunk")
    .map((params) => params.update.content?.text || "")
    .join("");
  assert.match(parentText, /Parent done/);
});

test("dsh bridge adapter: reports a successful /compact as structured compaction metadata", {
  timeout: 90000,
  skip:
    process.platform === "win32" ||
    !existsSync(adapterPath) ||
    !findDsh(),
}, async (t) => {
  const mock = await startMockModelServer({ simple: true });
  t.after(() => mock.close());
  const home = mkdtempSync(join(tmpdir(), "acp-remote-dsh-compact-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-dsh-compact-ws-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const dshHome = join(home, ".dsh");
  const profileDir = join(dshHome, "profiles", "acp");
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(
    join(profileDir, "cordis.patch.yml"),
    [
      "- id: llm-pi-ai",
      "  config:",
      "    providers:",
      "      mock:",
      "        apiKeyEnv: MOCK_API_KEY",
      "        api: openai-completions",
      `        baseURL: http://127.0.0.1:${mock.port}/v1`,
      "        models:",
      "          - id: mock-model",
      "            name: mock-model",
      "- id: agent-default-model",
      "  config:",
      "    provider: mock",
      "    model: mock-model",
      "",
    ].join("\n"),
  );
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    DSH_HOME: dshHome,
    MOCK_API_KEY: "mock-key",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  };
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"]) {
    delete env[key];
  }
  const client = createAcpClient(adapterPath, env, workspace, []);
  t.after(() => client.close());
  await client.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      session: { configOptions: { boolean: {} } },
      elicitation: { form: {} },
    },
    clientInfo: { name: "acp-remote", version: "test" },
  });
  const created = await client.request("session/new", { cwd: workspace, mcpServers: [] });
  const sessionId = created.sessionId;
  await client.waitForUpdate(
    (params) => params.update?.sessionUpdate === "available_commands_update",
  );
  for (const text of ["first task", "second task", "third task"]) {
    const result = await client.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text }],
    });
    assert.equal(result.stopReason, "end_turn");
  }
  const compacted = await client.request("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "/compact" }],
  });
  assert.equal(compacted.stopReason, "end_turn");
  const compactionUpdates = client.updates.filter(
    (params) =>
      params.sessionId === sessionId &&
      params.update?.sessionUpdate === "agent_message_chunk" &&
      params.update?._meta?.["acp-remote.compaction"] !== undefined,
  );
  assert.equal(compactionUpdates.length, 1, "the compaction notice is emitted once");
  const update = compactionUpdates[0].update;
  const meta = update._meta["acp-remote.compaction"];
  assert.equal(meta.status, "done");
  assert.equal(meta.trigger, "manual");
  assert.ok(Number.isInteger(meta.items) && meta.items > 0, `compaction reports items: ${JSON.stringify(meta)}`);
  assert.ok(Number.isFinite(meta.tokens) && meta.tokens >= 0);
  assert.match(meta.summary || "", /Mock checkpoint summary/);
  assert.match(update.content?.text || "", /^Compacted \d+ history items/);
  const compactedTexts = client.updates.filter(
    (params) =>
      params.sessionId === sessionId &&
      params.update?.sessionUpdate === "agent_message_chunk" &&
      /Compacted \d+ history items/.test(params.update?.content?.text || ""),
  );
  assert.equal(compactedTexts.length, 1, "the legacy command text is not also emitted");
});

test("dsh bridge adapter: retries a failed model request upstream with an empty continuation prompt", {
  timeout: 90000,
  skip:
    process.platform === "win32" ||
    !existsSync(adapterPath) ||
    !findDsh(),
}, async (t) => {
  const mock = await startMockModelServer({ failFirst: true });
  t.after(() => mock.close());
  const home = mkdtempSync(join(tmpdir(), "acp-remote-dsh-continuation-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-dsh-continuation-ws-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const dshHome = join(home, ".dsh");
  const profileDir = join(dshHome, "profiles", "acp");
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(
    join(profileDir, "cordis.patch.yml"),
    [
      "- id: llm-pi-ai",
      "  config:",
      "    providers:",
      "      mock:",
      "        apiKeyEnv: MOCK_API_KEY",
      "        api: openai-completions",
      `        baseURL: http://127.0.0.1:${mock.port}/v1`,
      "        models:",
      "          - id: mock-model",
      "            name: mock-model",
      "- id: agent-default-model",
      "  config:",
      "    provider: mock",
      "    model: mock-model",
      "- id: llm-retry",
      "  disabled: true",
      "",
    ].join("\n"),
  );
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    DSH_HOME: dshHome,
    MOCK_API_KEY: "mock-key",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  };
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"]) {
    delete env[key];
  }

  const client = createAcpClient(adapterPath, env, workspace, []);
  t.after(() => client.close());

  const init = await client.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      session: { configOptions: { boolean: {} } },
      elicitation: { form: {} },
    },
    clientInfo: { name: "acp-remote", version: "test" },
  });
  assert.equal(init.agentCapabilities?._meta?.["acp-remote.continuation"], true);

  const created = await client.request("session/new", { cwd: workspace, mcpServers: [] });
  const sessionId = created.sessionId;
  // Nothing failed yet, so an empty continuation prompt is refused up front.
  await assert.rejects(
    () => client.request("session/prompt", { sessionId, prompt: [] }),
    (error) => error.code === -32010,
  );

  // The first model request fails with HTTP 503 (a retryable SERVER error).
  await assert.rejects(
    () =>
      client.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: "please recover" }],
      }),
    /turn failed/i,
  );
  assert.equal(mock.requests.length, 0, "the failed model request produced no recorded request body");

  // An empty prompt asks DSH to re-request upstream without a new user message.
  const continued = await client.request("session/prompt", { sessionId, prompt: [] });
  assert.equal(continued.stopReason, "end_turn");
  assert.ok(mock.requests.length > 0, "the continued turn reached the mock model");
  const retriedRequest = mock.requests.at(-1);
  const userTexts = retriedRequest.messages
    .filter((message) => message.role === "user")
    .map((message) => message.content);
  assert.ok(userTexts.some((content) => JSON.stringify(content).includes("please recover")));
  assert.equal(
    userTexts.some((content) => JSON.stringify(content).includes("继续")),
    false,
    "continuation injects no user message",
  );
  const continuedText = client.updates
    .filter((params) => params.sessionId === sessionId && params.update?.sessionUpdate === "agent_message_chunk")
    .map((params) => params.update.content?.text || "")
    .join("");
  assert.match(continuedText, /Parent done/);

  // The successful retry clears the failed-turn eligibility again.
  await assert.rejects(
    () => client.request("session/prompt", { sessionId, prompt: [] }),
    (error) => error.code === -32010,
  );
});

test("dsh bridge adapter: continues a resumed session whose turn was interrupted by a lost connection", {
  timeout: 90000,
  skip:
    process.platform === "win32" ||
    !existsSync(adapterPath) ||
    !findDsh(),
}, async (t) => {
  const mock = await startMockModelServer({ hangFirst: true });
  t.after(() => mock.close());
  const home = mkdtempSync(join(tmpdir(), "acp-remote-dsh-interrupted-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-dsh-interrupted-ws-"));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const dshHome = join(home, ".dsh");
  const profileDir = join(dshHome, "profiles", "acp");
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(
    join(profileDir, "cordis.patch.yml"),
    [
      "- id: llm-pi-ai",
      "  config:",
      "    providers:",
      "      mock:",
      "        apiKeyEnv: MOCK_API_KEY",
      "        api: openai-completions",
      `        baseURL: http://127.0.0.1:${mock.port}/v1`,
      "        models:",
      "          - id: mock-model",
      "            name: mock-model",
      "- id: agent-default-model",
      "  config:",
      "    provider: mock",
      "    model: mock-model",
      "- id: llm-retry",
      "  disabled: true",
      "",
    ].join("\n"),
  );
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    DSH_HOME: dshHome,
    MOCK_API_KEY: "mock-key",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  };
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"]) {
    delete env[key];
  }
  const clientCapabilities = {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    session: { configOptions: { boolean: {} } },
    elicitation: { form: {} },
  };
  const initialize = (client) =>
    client.request("initialize", {
      protocolVersion: 1,
      clientCapabilities,
      clientInfo: { name: "acp-remote", version: "test" },
    });

  const first = createAcpClient(adapterPath, env, workspace, []);
  t.after(() => first.close());
  await initialize(first);
  const created = await first.request("session/new", { cwd: workspace, mcpServers: [] });
  const sessionId = created.sessionId;
  const firstPrompt = first.request("session/prompt", {
    sessionId,
    prompt: [{ type: "text", text: "please survive a pause" }],
  });
  firstPrompt.catch(() => {});
  const deadline = Date.now() + 15000;
  while (mock.requests.length === 0 && Date.now() < deadline) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  assert.equal(mock.requests.length, 1, "the first turn reached the model before the connection dropped");
  const exited = new Promise((resolveExit) => first.child.once("exit", resolveExit));
  first.child.kill("SIGKILL");
  await exited;
  await first.close();

  const second = createAcpClient(adapterPath, env, workspace, []);
  t.after(() => second.close());
  const init = await initialize(second);
  assert.equal(init.agentCapabilities?._meta?.["acp-remote.continuation"], true);
  await second.request("session/resume", { sessionId, cwd: workspace, mcpServers: [] });
  const continued = await second.request("session/prompt", { sessionId, prompt: [] });
  assert.equal(continued.stopReason, "end_turn");
  assert.ok(mock.requests.length >= 2, "the resumed session re-requested the model");
  const retriedRequest = mock.requests.at(-1);
  const userTexts = retriedRequest.messages
    .filter((message) => message.role === "user")
    .map((message) => message.content);
  assert.ok(userTexts.some((content) => JSON.stringify(content).includes("please survive a pause")));
  assert.equal(
    userTexts.some((content) => JSON.stringify(content).includes("继续")),
    false,
    "resumed continuation keeps the original prompt without injecting a new user message",
  );
});
