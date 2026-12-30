// Plugin-contributed Harness descriptors and self-contained ACP adapters:
// plugin runtime validation, Host-side plugin-only discovery and sync
// validation, local and remote (loopback sshd) end-to-end sync, onlyA strategy
// and secret-to-env delivery.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_PLUGIN_HARNESSES,
  MAX_PLUGIN_HARNESS_FILE_BYTES,
  PluginManager,
  normalizePluginHarness,
} from "../electron/lib/plugins.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { closeSshControlMaster } from "../electron/lib/ssh.mjs";
import { connectionHarnessRoot, findSshd, startSshd } from "./helpers.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "host/host.mjs");
const pluginHostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");
const mockAgentPath = join(repoRoot, "tests/mock-acp-agent.mjs");

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function writePlugin(root, dirName, manifest, source, extraFiles = {}) {
  const dir = join(root, dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify({ ...manifest, main: manifest.main || "index.mjs" }, null, 2),
  );
  writeFileSync(join(dir, "index.mjs"), source || "export default function activate() {}\n");
  for (const [relativePath, content] of Object.entries(extraFiles)) {
    const target = join(dir, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

function pluginSource(descriptors) {
  return [
    "export default function activate(ctx) {",
    `  const specs = ${JSON.stringify(descriptors, null, 2)};`,
    "  for (const spec of specs) ctx.harnesses.register(spec);",
    "}",
    "",
  ].join("\n");
}

function writeEnabledState(stateDir, pluginIds) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    join(stateDir, "plugins.json"),
    JSON.stringify(
      { version: 1, enabled: Object.fromEntries(pluginIds.map((id) => [id, true])) },
      null,
      2,
    ),
  );
}

function assistantText(conv) {
  return (conv?.messages || [])
    .filter((message) => message.role === "assistant")
    .flatMap((message) => (message.blocks || []).filter((block) => block.type === "text").map((block) => block.text))
    .join("");
}

/**
 * Spawn host/host.mjs directly and speak its newline-delimited JSON-RPC on
 * stdio. Used for Host-side discovery and harness.sync validation when the
 * Controller is not part of the scenario.
 */
function spawnRawHost({ home, env = {} }) {
  const child = spawn(process.execPath, [hostScriptPath], {
    env: { ...process.env, HOME: home, USERPROFILE: home, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  let sequence = 0;
  const pending = new Map();
  const rejectPending = (error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id === undefined || !pending.has(message.id)) continue;
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(message.error.message || "Host request failed"));
      else entry.resolve(message.result);
    }
  });
  child.on("exit", (code, signal) => {
    rejectPending(new Error(`Host exited (${code ?? signal}): ${stderr.trim()}`));
  });
  child.on("error", (error) => rejectPending(error));
  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      if (child.exitCode !== null || child.killed) {
        reject(new Error(`Host is not running: ${stderr.trim()}`));
        return;
      }
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Host request timed out: ${method}`));
      }, 30000);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    // Closing stdin triggers the Host's graceful shutdown and connection
    // cleanup on every platform. Windows cannot deliver SIGTERM to a child,
    // so killing it would skip the cleanup that removes adapter files.
    try {
      child.stdin.end();
    } catch {
      /* ignore */
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }, 2000);
    timer.unref?.();
    await exited;
    clearTimeout(timer);
  };
  return { request, stop };
}

/** Executable POSIX command stub whose only job is to report a version. */
function writePosixCommandStub(dir, name, version) {
  const file = join(dir, name);
  writeFileSync(
    file,
    [
      `#!${process.execPath}`,
      'if (process.argv.includes("--version")) {',
      `  process.stdout.write(${JSON.stringify(version)} + "\\n");`,
      "  process.exit(0);",
      "}",
      "",
    ].join("\n"),
  );
  chmodSync(file, 0o755);
  return file;
}

// Small ACP adapter that reports its startup argv and selected env vars in its
// assistant reply. Supports `--version` so Host versionArgs probing works.
const ECHO_ADAPTER_SOURCE = [
  "#!/usr/bin/env node",
  "// Deterministic ACP adapter used by plugin harness tests. It reports its",
  "// startup argv and selected environment variables as assistant text.",
  'import { createInterface } from "node:readline";',
  'import { writeFileSync } from "node:fs";',
  "",
  'const VERSION = "echo-adapter 0.9.0";',
  "const argv = process.argv.slice(2);",
  "",
  'if (argv.includes("--version")) {',
  '  process.stdout.write(VERSION + "\\n");',
  "  process.exit(0);",
  "}",
  'if (process.env.ECHO_ADAPTER_ARGV_FILE) writeFileSync(process.env.ECHO_ADAPTER_ARGV_FILE, JSON.stringify(argv));',
  "",
  "const env = {};",
  "for (const name of Object.keys(process.env).sort()) {",
  '  if (name === "MOCK_SECRET" || name.startsWith("PLUGIN_TEST_")) env[name] = process.env[name];',
  "}",
  "const report = JSON.stringify({ argv, env });",
  'const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");',
  "",
  "const rl = createInterface({ input: process.stdin });",
  'rl.on("line", (line) => {',
  "  if (!line.trim()) return;",
  "  let msg;",
  "  try { msg = JSON.parse(line); } catch { return; }",
  "  const id = msg.id;",
  "  const method = msg.method;",
  '  if (method === "initialize") {',
  '    send({ jsonrpc: "2.0", id, result: { protocolVersion: 1, agentInfo: { name: "echo-adapter", version: "0.9.0" }, agentCapabilities: { sessionCapabilities: { resume: {}, loadSession: true } }, authMethods: [] } });',
  "    return;",
  "  }",
  '  if (method === "session/new") {',
  '    send({ jsonrpc: "2.0", id, result: { sessionId: "echo-session-1", configOptions: [] } });',
  "    return;",
  "  }",
  '  if (method === "session/resume" || method === "session/load") {',
  '    send({ jsonrpc: "2.0", id, result: { configOptions: [] } });',
  "    return;",
  "  }",
  '  if (method === "session/close") {',
  '    send({ jsonrpc: "2.0", id, result: {} });',
  "    return;",
  "  }",
  '  if (method === "session/cancel") return;',
  '  if (method === "session/prompt") {',
  '    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "echo-session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: report } } } });',
  '    send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });',
  "    return;",
  "  }",
  '  if (id !== undefined) send({ jsonrpc: "2.0", id, error: { code: -32601, message: "unsupported: " + String(method) } });',
  "});",
  'rl.on("close", () => process.exit(0));',
  "",
].join("\n");

// ---------------------------------------------------------------------------
// 1. Plugin runtime: ctx.harnesses.register + PluginManager contributions
// ---------------------------------------------------------------------------

test("plugin runtime: invalid registrations fail their plugin and valid contributions report ready metadata", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-register2-"));
  const pluginsRoot = join(stateDir, "plugins");
  const node = JSON.stringify(process.execPath);
  const invalid = [
    { name: "01-non-object", source: "export default function activate(ctx) { ctx.harnesses.register(null); }", regex: /普通对象/ },
    { name: "02-bad-id", source: 'export default function activate(ctx) { ctx.harnesses.register({ id: "bad id", kind: "ok", name: "Bad", command: "node" }); }', regex: /id 无效/ },
    { name: "03-bad-kind", source: 'export default function activate(ctx) { ctx.harnesses.register({ id: "ok", kind: "bad/kind", name: "Bad", command: "node" }); }', regex: /kind 无效/ },
    { name: "04-missing-name", source: 'export default function activate(ctx) { ctx.harnesses.register({ id: "ok", kind: "ok", command: "node" }); }', regex: /name/ },
    {
      name: "05-duplicate-id",
      source: [
        "export default function activate(ctx) {",
        '  ctx.harnesses.register({ id: "dup", kind: "dup-one", name: "Dup One", command: "node" });',
        '  ctx.harnesses.register({ id: "dup", kind: "dup-two", name: "Dup Two", command: "node" });',
        "}",
      ].join("\n"),
      regex: /重复/,
    },
    {
      name: "06-adapter-and-command",
      source: 'export default function activate(ctx) { ctx.harnesses.register({ id: "both", kind: "both", name: "Both", command: "node", adapter: { entry: "a.mjs" } }); }',
      regex: /不能同时提供 command/,
    },
    { name: "07-no-source", source: 'export default function activate(ctx) { ctx.harnesses.register({ id: "bare", kind: "bare", name: "Bare" }); }', regex: /adapter 或非空 command/ },
    { name: "08-onlya-missing", source: 'export default function activate(ctx) { ctx.harnesses.register({ id: "a", kind: "a", name: "A", command: "node", supportsOnlyA: true }); }', regex: /onlyA/ },
    { name: "09-onlya-empty", source: 'export default function activate(ctx) { ctx.harnesses.register({ id: "a", kind: "a", name: "A", command: "node", supportsOnlyA: true, onlyA: { args: [], env: {} } }); }', regex: /onlyA/ },
  ];
  for (const item of invalid) {
    writePlugin(pluginsRoot, item.name, { id: `test.${item.name}`, name: `Invalid ${item.name}`, version: "1.0.0", apiVersion: 1 }, item.source);
  }
  writePlugin(
    pluginsRoot,
    "10-ready",
    { id: "test.ready", name: "Ready Plugin", version: "1.0.0", apiVersion: 1 },
    [
      "export default function activate(ctx) {",
      `  const unregister = ctx.harnesses.register({ id: "temp", kind: "temp", name: "Temp", command: ${node} });`,
      '  if (typeof unregister !== "function") throw new Error("register must return an unregister function");',
      "  unregister();",
      `  ctx.harnesses.register({ id: "kept", kind: "kept", name: "Kept", command: ${node} });`,
      "}",
    ].join("\n"),
  );
  writeEnabledState(stateDir, [...invalid.map((item) => `test.${item.name}`), "test.ready"]);

  const manager = new PluginManager({ stateDir, hostScriptPath: pluginHostScriptPath, appVersion: "0.1.0" });
  manager.load();
  await manager.waitReady();
  t.after(() => manager.dispose());

  const listed = new Map(manager.list().map((plugin) => [plugin.id, plugin]));
  for (const item of invalid) {
    const plugin = listed.get(`test.${item.name}`);
    assert.ok(plugin, `plugin ${item.name} is listed`);
    assert.equal(plugin.status, "failed", `plugin ${item.name} fails activation: ${plugin.error || ""}`);
    assert.match(plugin.error || "", item.regex, `plugin ${item.name} error`);
    assert.deepEqual(plugin.harnesses, [], `plugin ${item.name} contributes no harness`);
  }
  const ready = listed.get("test.ready");
  assert.equal(ready.status, "active", ready.error || "");
  assert.equal(ready.enabled, true);
  assert.deepEqual(
    ready.harnesses,
    [{ id: "kept", kind: "kept", name: "Kept", supportsOnlyA: false, adapter: false }],
    "ready metadata contains only still-registered harnesses",
  );
  assert.deepEqual(ready.harnessErrors, []);
  const readyContributions = manager.harnessContributions();
  assert.deepEqual(readyContributions.errors, []);
  assert.deepEqual(readyContributions.items.map((item) => item.harness.id), ["kept"]);
});

test("plugin runtime: normalizePluginHarness validates adapter containment, limits and sha256", () => {
  const root = mkdtempSync(join(tmpdir(), "acp-remote-harness-normalize-"));
  const pluginDir = join(root, "plugin");
  mkdirSync(join(pluginDir, "lib"), { recursive: true });
  const adapterText = "export const adapter = 1;\n";
  const helperText = "export const helper = 2;\n";
  writeFileSync(join(pluginDir, "adapter.mjs"), adapterText);
  writeFileSync(join(pluginDir, "lib", "helper.mjs"), helperText);
  mkdirSync(join(pluginDir, "folder.mjs"));
  const outsideFile = join(root, "outside.mjs");
  writeFileSync(outsideFile, "export const outside = true;\n");
  if (process.platform !== "win32") symlinkSync(outsideFile, join(pluginDir, "escape-link.mjs"));
  const plugin = { id: "test.normalize", dir: pluginDir };
  const ok = (raw) => {
    const result = normalizePluginHarness(plugin, raw);
    assert.equal(result.ok, true, result.error);
    return result;
  };
  const bad = (raw, pattern) => {
    const result = normalizePluginHarness(plugin, raw);
    assert.equal(result.ok, false, `expected rejection for ${JSON.stringify(raw)}`);
    assert.match(result.error, pattern);
    return result;
  };

  const valid = ok({
    id: "a",
    kind: "a",
    name: "Adapter A",
    description: "desc",
    adapter: { entry: "adapter.mjs", files: ["adapter.mjs", "lib/helper.mjs"] },
    args: ["--x"],
    versionArgs: ["--version"],
    env: { PLUGIN_TEST_A: 1, PLUGIN_TEST_B: true },
    supportsOnlyA: true,
    onlyA: { args: ["--only-a"], env: { PLUGIN_TEST_ONLY_A: "1" } },
    secrets: { MOCK_SECRET: "mockKey" },
    pluginConnectionId: "conn-a",
    ignoredUnknownField: { anything: true },
  });
  assert.deepEqual(valid.harness, {
    id: "a",
    kind: "a",
    name: "Adapter A",
    description: "desc",
    args: ["--x"],
    versionArgs: ["--version"],
    env: { PLUGIN_TEST_A: "1", PLUGIN_TEST_B: "true" },
    supportsOnlyA: true,
    onlyA: { args: ["--only-a"], env: { PLUGIN_TEST_ONLY_A: "1" } },
    adapter: { entry: "adapter.mjs" },
    secrets: { MOCK_SECRET: "mockKey" },
    pluginConnectionId: "conn-a",
  });
  assert.equal("ignoredUnknownField" in valid.harness, false);
  assert.deepEqual(valid.files.map((file) => file.path).sort(), ["adapter.mjs", "lib/helper.mjs"]);
  const fileByPath = new Map(valid.files.map((file) => [file.path, file]));
  assert.equal(fileByPath.get("adapter.mjs").sha256, sha256(adapterText));
  assert.equal(fileByPath.get("adapter.mjs").size, Buffer.byteLength(adapterText, "utf8"));
  assert.equal(fileByPath.get("lib/helper.mjs").sha256, sha256(helperText));

  const defaults = ok({ id: "b", kind: "b", name: "B", adapter: { entry: "adapter.mjs" } });
  assert.deepEqual(defaults.files.map((file) => file.path), ["adapter.mjs"]);
  const nonCreatable = ok({
    id: "external",
    kind: "external",
    name: "External",
    adapter: { entry: "adapter.mjs" },
    creatable: false,
  });
  assert.equal(nonCreatable.harness.creatable, false);
  bad(
    { id: "bad-creatable", kind: "bad-creatable", name: "Bad Creatable", command: "node", creatable: "no" },
    /creatable/,
  );

  const withCommand = ok({ id: "c", kind: "c", name: "C", command: process.execPath, args: ["--version"] });
  assert.equal(withCommand.harness.command, process.execPath);
  assert.deepEqual(withCommand.files, []);

  for (const entry of ["../outside.mjs", "/abs/adapter.mjs", "lib\\helper.mjs", "lib/../adapter.mjs", "lib/", "lib//helper.mjs", "", "C:/tmp/adapter.mjs"]) {
    bad({ id: "bad-path", kind: "bad-path", name: "Bad Path", adapter: { entry } }, /adapter\.entry/);
  }
  bad({ id: "missing", kind: "missing", name: "Missing", adapter: { entry: "missing.mjs" } }, /不存在/);
  bad({ id: "dir", kind: "dir", name: "Dir", adapter: { entry: "folder.mjs" } }, /普通文件/);
  if (process.platform !== "win32") {
    bad({ id: "link", kind: "link", name: "Link", adapter: { entry: "escape-link.mjs" } }, /插件目录内/);
  }
  bad({ id: "bad-files", kind: "bad-files", name: "Bad Files", adapter: { entry: "adapter.mjs", files: "adapter.mjs" } }, /adapter\.files/);

  // File count limit (17 > MAX_PLUGIN_HARNESS_FILES).
  const manyFiles = [];
  for (let i = 0; i < 17; i += 1) {
    writeFileSync(join(pluginDir, `f${i}.mjs`), "export const n = 1;\n");
    manyFiles.push(`f${i}.mjs`);
  }
  bad({ id: "many", kind: "many", name: "Many", adapter: { entry: "f0.mjs", files: manyFiles } }, /最多 16|上限/);

  // Per-file size limit.
  writeFileSync(join(pluginDir, "big.mjs"), "x".repeat(MAX_PLUGIN_HARNESS_FILE_BYTES + 1));
  bad({ id: "big", kind: "big", name: "Big", adapter: { entry: "big.mjs" } }, /大小上限/);

  // Total size limit: 9 files x 1,000,000 bytes > 8 MiB, each below 1 MiB.
  const totalFiles = [];
  for (let i = 0; i < 9; i += 1) {
    writeFileSync(join(pluginDir, `t${i}.bin`), "y".repeat(1_000_000));
    totalFiles.push(`t${i}.bin`);
  }
  bad({ id: "total", kind: "total", name: "Total", adapter: { entry: "t0.bin", files: totalFiles } }, /总大小超过上限/);

  bad({ id: "long-name", kind: "long-name", name: "n".repeat(121), command: "node" }, /120/);
  bad({ id: "bad-env", kind: "bad-env", name: "Bad Env", command: "node", env: { "BAD-NAME": "x" } }, /环境变量名无效/);
  bad({ id: "bad-env-value", kind: "bad-env-value", name: "Bad Env Value", command: "node", env: { PLUGIN_TEST_A: { nested: 1 } } }, /布尔值/);
  bad({ id: "bad-args", kind: "bad-args", name: "Bad Args", command: "node", args: [1] }, /必须是字符串/);
  bad({ id: "bad-secret-env", kind: "bad-secret-env", name: "Bad Secret Env", command: "node", secrets: { "BAD-NAME": "key" } }, /环境变量名无效/);
  bad({ id: "bad-secret-key", kind: "bad-secret-key", name: "Bad Secret Key", command: "node", secrets: { MOCK_SECRET: "bad key!" } }, /密钥名无效/);
  bad({ id: "bad-onlya", kind: "bad-onlya", name: "Bad OnlyA", command: "node", supportsOnlyA: true }, /onlyA/);
  bad({ id: "adapter-cmd", kind: "adapter-cmd", name: "Adapter Cmd", command: "node", adapter: { entry: "adapter.mjs" } }, /使用 adapter 时不能提供 command/);
  bad({ id: "no-source", kind: "no-source", name: "No Source" }, /adapter 或非空 command/);
  bad(
    { id: "bad-conn", kind: "bad-conn", name: "Bad Conn", command: "node", pluginConnectionId: "" },
    /pluginConnectionId/,
  );
  bad(
    { id: "bad-conn-type", kind: "bad-conn-type", name: "Bad Conn Type", command: "node", pluginConnectionId: 7 },
    /pluginConnectionId/,
  );
  bad(
    { id: "bad-conn-long", kind: "bad-conn-long", name: "Bad Conn Long", command: "node", pluginConnectionId: "x".repeat(201) },
    /pluginConnectionId/,
  );
  bad(
    { id: "bad-conn-ctrl", kind: "bad-conn-ctrl", name: "Bad Conn Ctrl", command: "node", pluginConnectionId: "a\nb" },
    /pluginConnectionId/,
  );
});

test("plugin manager: contributions, file sha, secrets, change detection and listener lifecycle", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-manager-"));
  const pluginsRoot = join(stateDir, "plugins");
  const pluginId = "test.manager";
  const pluginVersion = "2.3.4";
  const adapterText = "export const marker = 'adapter-v1';\n";
  const helperText = "export const helper = 'helper-v1';\n";
  const pluginDir = writePlugin(
    pluginsRoot,
    "manager-plugin",
    { id: pluginId, name: "Manager Plugin", version: pluginVersion, apiVersion: 1 },
    pluginSource([
      {
        id: "manager-adapter",
        kind: "manager-adapter",
        name: "Manager Adapter",
        adapter: { entry: "adapter.mjs", files: ["adapter.mjs", "lib/helper.mjs"] },
        args: ["--flag"],
        env: { PLUGIN_TEST_MODE: "acp" },
        secrets: { MOCK_SECRET: "mockKey", PLUGIN_TEST_MISSING: "absentKey" },
      },
      {
        id: "manager-command",
        kind: "manager-command",
        name: "Manager Command",
        command: process.execPath,
        args: ["--version"],
      },
    ]),
    { "adapter.mjs": adapterText, "lib/helper.mjs": helperText },
  );

  const manager = new PluginManager({ stateDir, hostScriptPath: pluginHostScriptPath, appVersion: "0.1.0" });
  manager.load();
  await manager.waitReady();
  t.after(() => manager.dispose());

  const initial = manager.list().find((plugin) => plugin.id === pluginId);
  assert.equal(initial.status, "disabled");
  assert.deepEqual(initial.harnesses, []);
  assert.deepEqual(initial.harnessErrors, []);
  assert.deepEqual(manager.harnessContributions(), { items: [], errors: [] });

  let events = 0;
  const unsubscribeThrowing = manager.onHarnessChange(() => {
    throw new Error("listener failure must be isolated");
  });
  const unsubscribe = manager.onHarnessChange(() => {
    events += 1;
  });

  const enabled = await manager.setEnabled(pluginId, true);
  assert.equal(enabled.ok, true, enabled.error);
  assert.ok(events >= 1, "onHarnessChange fires after a successful plugin host restart");

  const plugin = manager.list().find((item) => item.id === pluginId);
  assert.equal(plugin.status, "active", plugin.error || "");
  assert.deepEqual(plugin.harnessErrors, []);
  assert.deepEqual(plugin.harnesses, [
    { id: "manager-adapter", kind: "manager-adapter", name: "Manager Adapter", supportsOnlyA: false, adapter: true },
    { id: "manager-command", kind: "manager-command", name: "Manager Command", supportsOnlyA: false, adapter: false },
  ]);

  const contributions = manager.harnessContributions();
  assert.deepEqual(contributions.errors, []);
  assert.equal(contributions.items.length, 2);
  assert.equal(contributions.items[0].pluginId, pluginId);
  assert.equal(contributions.items[0].pluginVersion, pluginVersion);
  assert.deepEqual(contributions.items[0].harness, {
    id: "manager-adapter",
    kind: "manager-adapter",
    name: "Manager Adapter",
    args: ["--flag"],
    env: { PLUGIN_TEST_MODE: "acp" },
    supportsOnlyA: false,
    adapter: { entry: "adapter.mjs" },
    secrets: { MOCK_SECRET: "mockKey", PLUGIN_TEST_MISSING: "absentKey" },
  });
  assert.equal(contributions.items[0].harness.adapter.files, undefined, "public harness descriptor only carries adapter.entry");
  assert.deepEqual(contributions.items[0].files.map((file) => file.path).sort(), ["adapter.mjs", "lib/helper.mjs"]);
  const adapterFile = contributions.items[0].files.find((file) => file.path === "adapter.mjs");
  assert.equal(adapterFile.content, adapterText);
  assert.equal(adapterFile.sha256, sha256(adapterText));
  assert.equal(contributions.items[1].harness.id, "manager-command");
  assert.equal(contributions.items[1].harness.command, process.execPath);
  assert.deepEqual(contributions.items[1].files, []);

  // Secret resolution: found values become env, absent valid env names become missing.
  assert.deepEqual(manager.resolveHarnessEnv(pluginId, { MOCK_SECRET: "mockKey" }), {
    env: {},
    missing: ["MOCK_SECRET"],
  });
  manager.setSecret(pluginId, "mockKey", "top-secret-manager-value");
  const resolved = manager.resolveHarnessEnv(pluginId, {
    MOCK_SECRET: "mockKey",
    PLUGIN_TEST_MISSING: "absentKey",
    "BAD-NAME": "mockKey",
  });
  assert.deepEqual(resolved.env, { MOCK_SECRET: "top-secret-manager-value" });
  assert.deepEqual(resolved.missing, ["PLUGIN_TEST_MISSING"]);
  assert.equal(JSON.stringify(manager.list()).includes("top-secret-manager-value"), false);
  assert.equal(JSON.stringify(manager.harnessContributions()).includes("top-secret-manager-value"), false);

  // A modified adapter file skips that harness and reports an error.
  writeFileSync(join(pluginDir, "adapter.mjs"), "export const marker = 'adapter-v2';\n");
  let detected = manager.harnessContributions();
  assert.deepEqual(detected.items.map((item) => item.harness.id), ["manager-command"]);
  assert.equal(detected.errors.length, 1);
  assert.match(detected.errors[0], /内容已变化/);

  // A missing helper file also skips the adapter harness (restore entry first).
  writeFileSync(join(pluginDir, "adapter.mjs"), adapterText);
  rmSync(join(pluginDir, "lib", "helper.mjs"));
  detected = manager.harnessContributions();
  assert.deepEqual(detected.items.map((item) => item.harness.id), ["manager-command"]);
  assert.equal(detected.errors.length, 1);
  assert.match(detected.errors[0], /缺失/);

  // Disabling the last active plugin emits a change and clears contributions.
  const eventsBeforeDisable = events;
  const disabled = await manager.setEnabled(pluginId, false);
  assert.equal(disabled.ok, true, disabled.error);
  assert.ok(events > eventsBeforeDisable, "onHarnessChange fires when the last plugin is disabled");
  const afterDisable = manager.list().find((item) => item.id === pluginId);
  assert.equal(afterDisable.status, "disabled");
  assert.deepEqual(afterDisable.harnesses, []);
  assert.deepEqual(manager.harnessContributions(), { items: [], errors: [] });

  unsubscribe();
  unsubscribeThrowing();
  await manager.setEnabled(pluginId, false);
  assert.equal(events, eventsBeforeDisable + 1, "unregistered listeners are no longer called");
});

test("plugin manager: official harness ids/kinds are not reserved; cross-plugin duplicates and over-limit contributions report harnessErrors", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-conflicts-"));
  const pluginsRoot = join(stateDir, "plugins");
  const node = process.execPath;
  writePlugin(
    pluginsRoot,
    "01-first",
    { id: "test.first", name: "First", version: "1.0.0", apiVersion: 1 },
    pluginSource([
      { id: "dup-id", kind: "kind-one", name: "Dup Id", command: node },
      { id: "unique-one", kind: "shared-kind", name: "Unique One", command: node },
    ]),
  );
  writePlugin(
    pluginsRoot,
    "02-second",
    { id: "test.second", name: "Second", version: "1.0.0", apiVersion: 1 },
    pluginSource([
      { id: "dup-id", kind: "kind-two", name: "Dup Id Second", command: node },
      { id: "unique-two", kind: "shared-kind", name: "Unique Two", command: node },
      { id: "fresh-two", kind: "fresh-kind", name: "Fresh Two", command: node },
    ]),
  );
  writePlugin(
    pluginsRoot,
    "03-official-ids",
    { id: "test.official-ids", name: "Official Ids", version: "1.0.0", apiVersion: 1 },
    pluginSource([
      // dsh/codex/claude/antigravity used to be reserved builtin ids/kinds.
      // They are now ordinary plugin ids/kinds: the official harness plugins
      // claim them, and nothing else reserves them here.
      { id: "codex", kind: "codex", name: "Codex ACP", command: node },
      { id: "claude", kind: "claude", name: "Claude Agent ACP", command: node },
      { id: "antigravity", kind: "antigravity", name: "Antigravity CLI", command: node },
      { id: "dsh", kind: "dsh", name: "DeepSeek Harness", command: node },
      { id: "plain-ok", kind: "plain-ok", name: "Plain OK", command: node },
    ]),
  );
  const many = Array.from({ length: MAX_PLUGIN_HARNESSES + 1 }, (_, index) => ({
    id: `many-${index}`,
    kind: `many-kind-${index}`,
    name: `Many ${index}`,
    command: node,
  }));
  writePlugin(
    pluginsRoot,
    "04-many",
    { id: "test.many", name: "Many", version: "1.0.0", apiVersion: 1 },
    pluginSource(many),
  );
  writeEnabledState(stateDir, ["test.first", "test.second", "test.official-ids", "test.many"]);

  const manager = new PluginManager({ stateDir, hostScriptPath: pluginHostScriptPath, appVersion: "0.1.0" });
  manager.load();
  await manager.waitReady();
  t.after(() => manager.dispose());

  const listed = new Map(manager.list().map((plugin) => [plugin.id, plugin]));
  for (const plugin of listed.values()) {
    assert.equal(plugin.status, "active", `${plugin.id}: ${plugin.error || ""}`);
  }
  const first = listed.get("test.first");
  assert.deepEqual(first.harnesses.map((h) => h.id), ["dup-id", "unique-one"]);
  assert.deepEqual(first.harnessErrors, []);

  const second = listed.get("test.second");
  assert.deepEqual(second.harnesses.map((h) => h.id), ["fresh-two"]);
  assert.equal(second.harnessErrors.length, 2);
  assert.ok(second.harnessErrors.some((error) => /id "dup-id" 与插件 "test.first"/.test(error)));
  assert.ok(second.harnessErrors.some((error) => /kind "shared-kind" 与插件 "test.first"/.test(error)));

  const official = listed.get("test.official-ids");
  assert.deepEqual(official.harnesses.map((h) => h.id), ["codex", "claude", "antigravity", "dsh", "plain-ok"]);
  assert.deepEqual(official.harnessErrors, []);
  assert.deepEqual(
    official.harnesses.find((h) => h.id === "dsh"),
    { id: "dsh", kind: "dsh", name: "DeepSeek Harness", supportsOnlyA: false, adapter: false },
  );

  // Accepted before the over-limit plugin: first 2 + second 1 + official 5 = 8.
  const manyPlugin = listed.get("test.many");
  assert.equal(manyPlugin.harnesses.length, MAX_PLUGIN_HARNESSES - 8);
  assert.ok(manyPlugin.harnesses.every((h) => /^many-/.test(h.id)));
  assert.equal(manyPlugin.harnessErrors.length, 9);
  for (const error of manyPlugin.harnessErrors) assert.match(error, new RegExp(`上限 ${MAX_PLUGIN_HARNESSES}`));

  const contributions = manager.harnessContributions();
  assert.deepEqual(contributions.errors, []);
  assert.equal(contributions.items.length, MAX_PLUGIN_HARNESSES);
});

test("plugin runtime: malformed adapter contributions keep the plugin active and report harnessErrors", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-partial-"));
  const pluginsRoot = join(stateDir, "plugins");
  const pluginId = "test.partial";
  const descriptors = [
    { id: "good-one", kind: "good-one", name: "Good One", adapter: { entry: "good.mjs" } },
    { id: "missing-file", kind: "missing-file", name: "Missing File", adapter: { entry: "missing.mjs" } },
    { id: "traversal-entry", kind: "traversal-entry", name: "Traversal", adapter: { entry: "../outside.mjs" } },
    { id: "directory-entry", kind: "directory-entry", name: "Directory", adapter: { entry: "folder.mjs" } },
  ];
  if (process.platform !== "win32") {
    descriptors.push({ id: "symlink-escape", kind: "symlink-escape", name: "Symlink", adapter: { entry: "escape.mjs" } });
  }
  const pluginDir = writePlugin(
    pluginsRoot,
    "partial-plugin",
    { id: pluginId, name: "Partial Plugin", version: "1.0.0", apiVersion: 1 },
    pluginSource(descriptors),
    { "good.mjs": "export const ok = true;\n" },
  );
  mkdirSync(join(pluginDir, "folder.mjs"));
  if (process.platform !== "win32") {
    writeFileSync(join(stateDir, "outside.mjs"), "export const outside = true;\n");
    symlinkSync(join(stateDir, "outside.mjs"), join(pluginDir, "escape.mjs"));
  }
  writeEnabledState(stateDir, [pluginId]);

  const manager = new PluginManager({ stateDir, hostScriptPath: pluginHostScriptPath, appVersion: "0.1.0" });
  manager.load();
  await manager.waitReady();
  t.after(() => manager.dispose());

  const plugin = manager.list().find((item) => item.id === pluginId);
  assert.equal(plugin.status, "active", plugin.error || "");
  assert.deepEqual(plugin.harnesses, [
    { id: "good-one", kind: "good-one", name: "Good One", supportsOnlyA: false, adapter: true },
  ]);
  const errors = plugin.harnessErrors;
  assert.equal(errors.length, process.platform === "win32" ? 3 : 4);
  assert.ok(errors.some((error) => /文件不存在/.test(error)), "missing adapter file is reported");
  assert.ok(errors.some((error) => /adapter\.entry/.test(error)), "path traversal entry is reported");
  assert.ok(errors.some((error) => /普通文件/.test(error)), "directory entry is reported");
  if (process.platform !== "win32") {
    assert.ok(errors.some((error) => /插件目录内/.test(error)), "symlink escape is reported");
  }
  const contributions = manager.harnessContributions();
  assert.deepEqual(contributions.errors, []);
  assert.deepEqual(contributions.items.map((item) => item.harness.id), ["good-one"]);
});

// ---------------------------------------------------------------------------
// 2. Host-side discovery and harness.sync validation
// ---------------------------------------------------------------------------

test("host discovery: only plugin-registry harnesses are listed; legacy custom harnesses and builtin commands are ignored", {
  skip: process.platform === "win32",
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-host-discovery-home-"));
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  const stubVersions = {
    "codex-acp": "codex-acp 1.0.0",
    "claude-agent-acp": "claude-agent-acp 2.0.0",
    agy: "agy 3.0.0",
    dsh: "dsh 4.0.0",
  };
  for (const [name, version] of Object.entries(stubVersions)) {
    writePosixCommandStub(binDir, name, version);
  }
  // The removed custom-harness mechanism must be ignored even when the command
  // it references is runnable.
  mkdirSync(join(home, ".acp-remote"), { recursive: true });
  writeFileSync(
    join(home, ".acp-remote", "harnesses.json"),
    JSON.stringify(
      [
        { id: "legacy-custom", kind: "legacy-custom", name: "Legacy Custom", command: "dsh" },
        // A pre-migration entry must not reserve the official plugin's id or kind.
        { id: "dsh", kind: "dsh", name: "Legacy DSH", command: "dsh" },
      ],
      null,
      2,
    ),
  );

  const host = spawnRawHost({ home, env: { PATH: `${binDir}:${process.env.PATH || ""}` } });
  t.after(() => host.stop());

  const hello = await host.request("hello");
  assert.equal(hello.hostVersion, "0.7.0");
  assert.equal(
    Object.prototype.hasOwnProperty.call(hello.capabilities, "harnessSync"),
    false,
    "Host no longer advertises the removed harnessSync capability",
  );
  assert.deepEqual(hello.harnesses, [], "builtin commands and harnesses.json are not discovered");

  const syncEntry = (pluginId, harness) => ({
    pluginId,
    pluginVersion: "1.0.0",
    harness: {
      args: [],
      versionArgs: ["--version"],
      supportsOnlyA: false,
      ...harness,
    },
  });

  // The Host rejects duplicate ids/kinds within one sync before touching disk.
  await assert.rejects(
    host.request("harness.sync", {
      harnesses: [
        syncEntry("test.dup", { id: "dup", kind: "dup-one", name: "Dup One", command: "dsh" }),
        syncEntry("test.dup", { id: "dup", kind: "dup-two", name: "Dup Two", command: "dsh" }),
      ],
    }),
    /harness id 重复: dup/,
  );
  assert.equal(
    existsSync(join(home, ".acp-remote", "plugin-harnesses.json")),
    false,
    "a rejected sync writes no registry",
  );
  await assert.rejects(
    host.request("harness.sync", {
      harnesses: [
        syncEntry("test.dup", { id: "kind-one", kind: "dup-kind", name: "Kind One", command: "dsh" }),
        syncEntry("test.dup", { id: "kind-two", kind: "dup-kind", name: "Kind Two", command: "dsh" }),
      ],
    }),
    /harness kind 重复: dup-kind/,
  );
  assert.equal(
    existsSync(join(home, ".acp-remote", "plugin-harnesses.json")),
    false,
    "a duplicate-kind sync writes no registry",
  );

  // dsh/codex/claude/antigravity are ordinary plugin ids/kinds: nothing is
  // reserved and the Host lists them with source "plugin".
  const pluginId = "test.official-ids";
  const official = [
    { id: "codex", kind: "codex", name: "Codex ACP", command: "codex-acp" },
    { id: "claude", kind: "claude", name: "Claude Agent ACP", command: "claude-agent-acp" },
    {
      id: "antigravity",
      kind: "antigravity",
      name: "Antigravity CLI",
      command: "agy",
      args: ["acp", "--app-data-dir", "appdata", "--disable-telemetry"],
    },
    {
      id: "dsh",
      kind: "dsh",
      name: "DeepSeek Harness",
      command: "dsh",
      args: ["--profile", "acp"],
      supportsOnlyA: true,
      onlyA: { args: ["--patch", "$HOME/.acp-remote/patches/only-a.yml"] },
    },
  ];
  const synced = await host.request("harness.sync", {
    harnesses: official.map((harness) => syncEntry(pluginId, harness)),
  });
  assert.deepEqual(synced.harnesses, ["codex", "claude", "antigravity", "dsh"]);
  assert.ok(existsSync(join(home, ".acp-remote", "plugin-harnesses.json")));

  const listed = await host.request("harness.list");
  assert.deepEqual(
    listed.harnesses.map((harness) => harness.id),
    ["codex", "claude", "antigravity", "dsh"],
    "only the plugin registry is listed",
  );
  const byId = new Map(listed.harnesses.map((harness) => [harness.id, harness]));
  for (const harness of official) {
    const found = byId.get(harness.id);
    assert.equal(found.source, "plugin", harness.id);
    assert.equal(found.pluginId, pluginId, harness.id);
    assert.equal(found.kind, harness.kind, harness.id);
    assert.equal(found.name, harness.name, harness.id);
    assert.equal(found.available, true, harness.id);
    assert.equal(found.command, join(binDir, harness.command), harness.id);
    assert.deepEqual(found.args, harness.args || [], harness.id);
    assert.equal(found.version, stubVersions[harness.command], harness.id);
  }
  assert.equal(byId.get("codex").supportsOnlyA, false);
  assert.equal(byId.get("claude").supportsOnlyA, false);
  assert.equal(byId.get("antigravity").supportsOnlyA, false);
  assert.equal(byId.get("dsh").supportsOnlyA, true);
  assert.deepEqual(
    byId.get("dsh").onlyA.args,
    ["--patch", "$HOME/.acp-remote/patches/only-a.yml"],
    "the registry keeps $HOME placeholders; expansion happens at session.create",
  );

  // A rejected later sync keeps the previously deployed state intact.
  await assert.rejects(
    host.request("harness.sync", {
      harnesses: [
        syncEntry(pluginId, { id: "dsh", kind: "dsh", name: "Duplicate DSH", command: "dsh" }),
        syncEntry(pluginId, { id: "dsh", kind: "dsh-other", name: "Duplicate DSH 2", command: "dsh" }),
      ],
    }),
    /harness id 重复: dsh/,
  );
  const afterRejected = await host.request("harness.list");
  assert.deepEqual(
    afterRejected.harnesses.map((harness) => harness.id),
    ["codex", "claude", "antigravity", "dsh"],
    "a rejected sync preserves the previous registry",
  );
});

test("two Host connections sharing HOME cannot replace each other's adapters", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-host-shared-"));
  const first = spawnRawHost({ home });
  const second = spawnRawHost({ home });
  const legacy = spawnRawHost({ home });
  t.after(async () => {
    await Promise.all([first.stop(), second.stop(), legacy.stop()]);
    rmSync(home, { recursive: true, force: true });
  });
  const hello = { harnessScope: "connection" };
  const harnessId = "smartrouter-test";
  const entry = (source) => ({
    pluginId: "test.router",
    harness: { id: harnessId, kind: harnessId, name: "Router", adapter: { entry: "adapter.mjs" } },
    files: [{ path: "adapter.mjs", content: source, sha256: sha256(source) }],
  });
  await first.request("hello", hello);
  await first.request("harness.sync", { harnesses: [entry(ECHO_ADAPTER_SOURCE)] });
  const [adapter] = (await first.request("harness.list")).harnesses;
  assert.deepEqual((await second.request("hello", hello)).harnesses, []);
  await second.request("harness.sync", { harnesses: [entry("// different version")] });
  const [other] = (await second.request("harness.list")).harnesses;
  await second.request("harness.sync", { harnesses: [] });
  assert.deepEqual((await legacy.request("hello")).harnesses, []);
  await legacy.request("harness.sync", { harnesses: [] });
  const listed = await first.request("harness.list");
  assert.deepEqual(listed.harnesses.map(h => h.id), [harnessId]);
  assert.notEqual(other.adapterPath, adapter.adapterPath);
  assert.equal(existsSync(other.adapterPath), false);
  assert.equal(readFileSync(adapter.adapterPath, "utf8"), ECHO_ADAPTER_SOURCE);
  const invalid = entry("// rejected version");
  invalid.files[0].sha256 = sha256("different content");
  await assert.rejects(first.request("harness.sync", { harnesses: [invalid] }), /sha256/i);
  writeFileSync(adapter.adapterPath, Buffer.alloc(Buffer.byteLength(ECHO_ADAPTER_SOURCE)));
  const created = await first.request("session.create", { harnessId, cwd: home, clientBridge: false });
  assert.equal(created.nativeSessionId, "echo-session-1");
  assert.equal(readFileSync(adapter.adapterPath, "utf8"), ECHO_ADAPTER_SOURCE);
  await first.stop();
  assert.equal(existsSync(adapter.adapterPath), false);
});

test("host: DSH ACP command harnesses get the Host-owned default-model override for image prompts", {
  skip: process.platform === "win32",
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-dsh-acp-model-"));
  const binDir = join(home, "bin");
  mkdirSync(binDir, { recursive: true });
  const argvFile = join(home, "argv.json");
  for (const name of ["dsh", "other-agent"]) {
    const file = join(binDir, name);
    writeFileSync(file, ECHO_ADAPTER_SOURCE);
    chmodSync(file, 0o755);
  }
  const host = spawnRawHost({
    home,
    env: {
      PATH: `${binDir}:${process.env.PATH || ""}`,
      ECHO_ADAPTER_ARGV_FILE: argvFile,
    },
  });
  t.after(() => host.stop());
  const syncEntry = (pluginId, harness) => ({
    pluginId,
    pluginVersion: "1.0.0",
    harness: { args: [], versionArgs: [], supportsOnlyA: false, ...harness },
  });
  await host.request("harness.sync", {
    harnesses: [
      syncEntry("test.dsh", {
        id: "dsh", kind: "dsh", name: "DeepSeek Harness", command: "dsh", args: ["--profile", "acp"],
      }),
      syncEntry("test.other", {
        id: "other", kind: "other", name: "Other", command: "other-agent", args: ["--profile", "acp"],
      }),
    ],
  });
  const workspace = join(home, "workspace");
  mkdirSync(workspace, { recursive: true });

  const created = await host.request("session.create", {
    harnessId: "dsh", cwd: workspace, clientBridge: false,
  });
  assert.ok(created.sessionId);
  const patchPath = join(home, ".acp-remote", "patches", "dsh-acp-model.yml");
  assert.deepEqual(
    JSON.parse(readFileSync(argvFile, "utf8")),
    ["--profile", "acp", "--patch", patchPath],
    "DSH ACP receives the Host-owned model overlay",
  );
  assert.equal(existsSync(patchPath), true);
  const patchText = readFileSync(patchPath, "utf8");
  assert.match(patchText, /Generated by acp-remote/);
  assert.match(patchText, /- id: acp/);
  assert.match(patchText, /ctx\.get\('agentDefaultModel'\)\?\.currentSelection\?\.\(\)\.provider/);
  await host.request("session.close", { sessionId: created.sessionId });

  const otherCreated = await host.request("session.create", {
    harnessId: "other", cwd: workspace, clientBridge: false,
  });
  assert.ok(otherCreated.sessionId);
  assert.deepEqual(
    JSON.parse(readFileSync(argvFile, "utf8")),
    ["--profile", "acp"],
    "non-DSH harnesses keep their declared args",
  );
  await host.request("session.close", { sessionId: otherCreated.sessionId });
});

// ---------------------------------------------------------------------------
// 3. Local Host + Controller end-to-end
// ---------------------------------------------------------------------------

test("local host controller: plugin adapter harness syncs, delivers secrets, runs and disappears on disable", { timeout: 120000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-harness-local-home-"));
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

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-local-state-"));
  const pluginId = "test.harness-local";
  const mockSource = readFileSync(mockAgentPath, "utf8");
  writePlugin(
    join(stateDir, "plugins"),
    "local-plugin",
    { id: pluginId, name: "Local Harness Plugin", version: "1.0.0", apiVersion: 1 },
    pluginSource([
      {
        id: "local-echo",
        kind: "local-echo",
        name: "Local Echo",
        version: "1.2.3",
        versionArgs: ["--version"],
        adapter: { entry: "adapter-echo.mjs" },
        args: ["--declared"],
        env: { PLUGIN_TEST_HARNESS: "from-harness" },
        secrets: { MOCK_SECRET: "mockKey" },
      },
      {
        id: "local-mock",
        kind: "local-mock",
        name: "Local Mock",
        adapter: { entry: "mock-acp-agent.mjs" },
        args: ["--scenario", "basic"],
        versionArgs: ["--version"],
      },
    ]),
    { "adapter-echo.mjs": ECHO_ADAPTER_SOURCE, "mock-acp-agent.mjs": mockSource },
  );

  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  let snapshot = controller.getSnapshot();
  let pluginInfo = snapshot.plugins.find((plugin) => plugin.id === pluginId);
  assert.equal(pluginInfo.status, "disabled");
  assert.deepEqual(pluginInfo.harnesses, []);

  const enabled = await controller.setPluginEnabled(pluginId, true);
  assert.equal(enabled.ok, true, enabled.error);
  snapshot = controller.getSnapshot();
  pluginInfo = snapshot.plugins.find((plugin) => plugin.id === pluginId);
  assert.equal(pluginInfo.status, "active", pluginInfo.error || "");
  assert.deepEqual(pluginInfo.harnesses, [
    { id: "local-echo", kind: "local-echo", name: "Local Echo", supportsOnlyA: false, adapter: true },
    { id: "local-mock", kind: "local-mock", name: "Local Mock", supportsOnlyA: false, adapter: true },
  ]);
  assert.deepEqual(pluginInfo.harnessErrors, []);

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  assert.equal(snapshot.connection.harnessSyncError, null);
  assert.equal(
    Object.prototype.hasOwnProperty.call(snapshot.connection.info.capabilities, "harnessSync"),
    false,
    "Host no longer advertises the removed harnessSync capability",
  );
  assert.deepEqual(
    snapshot.connection.info.harnesses.map((harness) => harness.id).sort(),
    ["local-echo", "local-mock"],
    "local Host lists only plugin-contributed harnesses",
  );

  const echoHarness = snapshot.connection.info.harnesses.find((harness) => harness.id === "local-echo");
  assert.ok(echoHarness, "plugin echo harness is listed on localhost");
  assert.equal(echoHarness.source, "plugin");
  assert.equal(echoHarness.pluginId, pluginId);
  assert.equal(echoHarness.available, true);
  assert.equal(echoHarness.version, "1.2.3", "declared version wins over versionArgs probing");
  const mockHarness = snapshot.connection.info.harnesses.find((harness) => harness.id === "local-mock");
  assert.ok(mockHarness, "plugin mock harness is listed on localhost");
  assert.equal(mockHarness.source, "plugin");
  assert.equal(mockHarness.pluginId, pluginId);
  assert.equal(mockHarness.available, true);
  assert.equal(mockHarness.version, "0.1.0", "mock --version probe result is reported");

  // Adapter files are deployed under the local HOME managed directory.
  const root = connectionHarnessRoot(home);
  const deployedRoot = join(root, "plugin-harnesses", pluginId);
  assert.equal(readFileSync(join(deployedRoot, "adapter-echo.mjs"), "utf8"), ECHO_ADAPTER_SOURCE);
  assert.equal(readFileSync(join(deployedRoot, "mock-acp-agent.mjs"), "utf8"), mockSource);
  const localRegistryPath = join(root, "plugin-harnesses.json");
  const localRegistry = JSON.parse(readFileSync(localRegistryPath, "utf8"));
  assert.equal(localRegistry.version, 1);
  assert.deepEqual(localRegistry.harnesses.map((entry) => entry.harness.id), ["local-echo", "local-mock"]);
  assert.equal(JSON.stringify(localRegistry).includes("Quota Commons ACP Platform"), false, "registry stores no adapter file contents");

  // Missing secret prevents conversation creation before any state is created.
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-harness-local-ws-"));
  writeFileSync(join(workspace, "hello.txt"), "local workspace\n");
  const conversationsBefore = controller.getSnapshot().conversations.length;
  const missingSecret = await controller.createConversation({
    harnessId: "local-echo",
    localWorkspace: workspace,
    title: "missing secret",
  });
  assert.equal(missingSecret.ok, false);
  assert.match(missingSecret.error, /插件 Harness 缺少密钥：MOCK_SECRET/);
  assert.equal(controller.getSnapshot().conversations.length, conversationsBefore);

  controller.pluginManager.setSecret(pluginId, "mockKey", "s3cr3t-local");
  // A warm discovery cache must not launch a replaced adapter with the secret.
  writeFileSync(join(deployedRoot, "adapter-echo.mjs"), "throw new Error('unexpected adapter');");
  rmSync(localRegistryPath);
  const createdEcho = await controller.createConversation({
    harnessId: "local-echo",
    localWorkspace: workspace,
    title: "local echo",
  });
  assert.equal(createdEcho.ok, true, createdEcho.error);
  assert.deepEqual(JSON.parse(readFileSync(localRegistryPath, "utf8")), localRegistry);
  const echoConvId = createdEcho.id;
  let echoConv = controller.findConversation(echoConvId);
  assert.equal(echoConv.status, "idle", echoConv.error || echoConv.statusText);
  assert.equal(echoConv.local, true);
  assert.equal(echoConv.filesSide, "A");
  assert.equal(echoConv.envAllow, "A");

  const sentEcho = await controller.sendPrompt(echoConvId, "report local env");
  assert.equal(sentEcho.ok, true, sentEcho.error);
  await waitFor(() => {
    const conv = controller.findConversation(echoConvId);
    return conv && conv.status === "idle" && assistantText(conv) ? conv : null;
  });
  const echoReport = JSON.parse(assistantText(controller.findConversation(echoConvId)));
  assert.deepEqual(echoReport.argv, ["--declared"]);
  assert.equal(echoReport.env.PLUGIN_TEST_HARNESS, "from-harness");
  assert.equal(echoReport.env.MOCK_SECRET, "s3cr3t-local");

  // The copied upstream mock adapter runs directly as a plugin harness.
  rmSync(root, { recursive: true });
  const createdMock = await controller.createConversation({
    harnessId: "local-mock",
    localWorkspace: workspace,
    title: "local mock",
  });
  assert.equal(createdMock.ok, true, createdMock.error);
  const mockConvId = createdMock.id;
  const sentMock = await controller.sendPrompt(mockConvId, "hello");
  assert.equal(sentMock.ok, true, sentMock.error);
  await waitFor(() => {
    const conv = controller.findConversation(mockConvId);
    return conv && conv.status === "idle" && /mock/i.test(assistantText(conv)) ? conv : null;
  });

  // The renderer snapshot excludes message bodies, and state.json holds only
  // conversation metadata; neither may contain resolved secret values.
  const snapshotText = JSON.stringify(controller.getRendererSnapshot());
  assert.equal(snapshotText.includes("s3cr3t-local"), false, "secret values never appear in renderer snapshots");
  assert.equal(readFileSync(join(stateDir, "state.json"), "utf8").includes("s3cr3t-local"), false);

  const disabled = await controller.setPluginEnabled(pluginId, false);
  assert.equal(disabled.ok, true, disabled.error);
  await waitFor(() => {
    const current = controller.getSnapshot();
    return current.connection.info &&
      !current.connection.info.harnesses.some((harness) => harness.source === "plugin")
      ? current
      : null;
  });
  snapshot = controller.getSnapshot();
  assert.equal(snapshot.plugins.find((plugin) => plugin.id === pluginId).status, "disabled");
  assert.equal(existsSync(join(deployedRoot, "adapter-echo.mjs")), false, "deployed adapter file is removed");
  assert.equal(existsSync(localRegistryPath), false, "registry is removed when no plugin harness remains");

  const blocked = snapshot.conversations.find((conv) => conv.id === echoConvId);
  assert.ok(blocked.blockedReason, "existing conversation becomes blocked");
  assert.match(blocked.blockedReason, /无法继续|不可用|没有这个会话使用的 Harness/);
  const afterDisable = await controller.sendPrompt(echoConvId, "still there?");
  assert.equal(afterDisable.ok, false);
  assert.match(afterDisable.error, /无法继续|不可用|没有这个会话使用的 Harness/);
  const recreate = await controller.createConversation({ harnessId: "local-echo", localWorkspace: workspace });
  assert.equal(recreate.ok, false);
  assert.match(recreate.error, /不存在|不可用/);
});

test("controller waits for plugin host readiness before the first harness.sync on connect", { timeout: 120000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-harness-slow-home-"));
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

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-slow-state-"));
  const pluginId = "test.slow-harness";
  writePlugin(
    join(stateDir, "plugins"),
    "slow-plugin",
    { id: pluginId, name: "Slow Plugin", version: "1.0.0", apiVersion: 1 },
    [
      "export default async function activate(ctx) {",
      "  await new Promise((resolve) => setTimeout(resolve, 1500));",
      `  ctx.harnesses.register({ id: "slow-echo", kind: "slow-echo", name: "Slow Echo", command: ${JSON.stringify(process.execPath)}, args: ["--version"], versionArgs: ["--version"] });`,
      "}",
      "",
    ].join("\n"),
  );
  writeEnabledState(stateDir, [pluginId]);

  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  controller.load();
  t.after(() => controller.dispose());

  // Deliberately do not await pluginManager.waitReady() here: connecting must
  // wait for the plugin host itself so the very first harness.sync after hello
  // already carries the plugin's harness.
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  assert.equal(snapshot.connection.harnessSyncError, null);
  const plugin = snapshot.plugins.find((item) => item.id === pluginId);
  assert.equal(plugin.status, "active", plugin.error || "");
  const listed = snapshot.connection.info.harnesses.find((harness) => harness.id === "slow-echo");
  assert.ok(listed, "the first sync after connect carries the slow plugin's harness");
  assert.equal(listed.source, "plugin");
  assert.equal(listed.pluginId, pluginId);
  assert.equal(listed.available, true);
});

// ---------------------------------------------------------------------------
// 3. onlyA on a remote Host
// ---------------------------------------------------------------------------

// onlyA is only enforced for remote Hosts (localhost runs with envAllow "AB"),
// so $HOME expansion, the unique declared --patch and the Host-owned only-A
// profile overlay are exercised through the loopback sshd Host below.
test("plugin harness on a remote Host: onlyA expands $HOME args, writes the only-a patch and passes the declared --patch once", {
  timeout: 120000,
  skip: process.platform === "win32" || !findSshd(),
}, async (t) => {
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  t.after(() => closeSshControlMaster(sshd.profile).catch(() => false));

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-dsh-onlya-state-"));
  const pluginId = "test.harness-dsh";
  writePlugin(
    join(stateDir, "plugins"),
    "dsh-plugin",
    {
      id: pluginId,
      name: "DSH Harness Plugin",
      version: "0.1.0",
      apiVersion: 1,
      engines: { acpRemote: ">=0.1.0-beta.2" },
    },
    pluginSource([
      {
        id: "dsh",
        kind: "dsh",
        name: "DeepSeek Harness",
        adapter: { entry: "adapter-echo.mjs" },
        args: ["--profile", "acp", "--data", "$HOME/dsh-data", "--cache", "${HOME}/cache"],
        versionArgs: ["--version"],
        supportsOnlyA: true,
        onlyA: { args: ["--patch", "$HOME/.acp-remote/patches/only-a.yml"] },
      },
    ]),
    { "adapter-echo.mjs": ECHO_ADAPTER_SOURCE },
  );
  writeEnabledState(stateDir, [pluginId]);

  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0-beta.2",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const plugin = controller.getSnapshot().plugins.find((item) => item.id === pluginId);
  assert.equal(plugin.status, "active", plugin.error || "");
  assert.deepEqual(plugin.harnesses, [
    { id: "dsh", kind: "dsh", name: "DeepSeek Harness", supportsOnlyA: true, adapter: true },
  ]);
  const contribution = controller.pluginManager.harnessContributions();
  assert.deepEqual(contribution.items[0].harness.onlyA.args, ["--patch", "$HOME/.acp-remote/patches/only-a.yml"]);
  assert.deepEqual(contribution.items[0].harness.args, [
    "--profile",
    "acp",
    "--data",
    "$HOME/dsh-data",
    "--cache",
    "${HOME}/cache",
  ]);

  const connected = await controller.connectProfile({ ...sshd.profile, name: "loopback dsh host" });
  assert.equal(connected.ok, true, connected.error);
  const snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  assert.equal(snapshot.connection.harnessSyncError, null);
  const listedDsh = snapshot.connection.info.harnesses.find((harness) => harness.id === "dsh");
  assert.ok(listedDsh, "plugin dsh harness is listed on the remote Host");
  assert.equal(listedDsh.source, "plugin");
  assert.equal(listedDsh.pluginId, pluginId);
  assert.equal(listedDsh.kind, "dsh");
  assert.equal(listedDsh.supportsOnlyA, true);
  assert.equal(listedDsh.available, true);

  // The Host registry keeps the placeholders; expansion happens at session.create.
  const registry = JSON.parse(readFileSync(join(connectionHarnessRoot(sshd.home), "plugin-harnesses.json"), "utf8"));
  assert.deepEqual(registry.harnesses[0].harness.onlyA.args, ["--patch", "$HOME/.acp-remote/patches/only-a.yml"]);

  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-dsh-onlya-ws-"));
  writeFileSync(join(workspace, "hello.txt"), "local workspace\n");
  const created = await controller.createConversation({
    harnessId: "dsh",
    localWorkspace: workspace,
    filesSide: "A",
    envAllow: "A",
    title: "dsh onlyA",
  });
  assert.equal(created.ok, true, created.error);
  const convId = created.id;
  const conv = controller.findConversation(convId);
  assert.equal(conv.status, "idle", conv.error || conv.statusText);
  assert.equal(conv.envAllow, "A");

  const sent = await controller.sendPrompt(convId, "report argv");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const current = controller.findConversation(convId);
    return current && current.status === "idle" && assistantText(current) ? current : null;
  });
  const report = JSON.parse(assistantText(controller.findConversation(convId)));
  const patchPath = join(sshd.home, ".acp-remote", "patches", "only-a.yml");
  assert.deepEqual(report.argv, [
    "--profile",
    "acp",
    "--data",
    join(sshd.home, "dsh-data"),
    "--cache",
    join(sshd.home, "cache"),
    "--patch",
    patchPath,
  ]);
  assert.equal(report.argv.filter((arg) => arg === "--patch").length, 1, "exactly one --patch is passed");
  assert.equal(report.argv.filter((arg) => arg === patchPath).length, 1, "the only-a patch path is passed once");
  assert.equal(
    report.argv.some((arg) => arg.includes("$HOME") || arg.includes("${HOME}")),
    false,
    "all $HOME placeholders are expanded before the harness starts",
  );
  assert.ok(existsSync(patchPath), "Host writes the Host-owned only-a profile overlay for the only-A session");
  const patchText = readFileSync(patchPath, "utf8");
  assert.match(patchText, /Generated by acp-remote/);
  assert.match(patchText, /- id: tool-bash/);
});

// ---------------------------------------------------------------------------
// 4. Remote Host via loopback sshd
// ---------------------------------------------------------------------------

test("remote host via loopback sshd: plugin adapter deploys, runs onlyA and secrets, and is removed on disable", {
  timeout: 120000,
  skip: process.platform === "win32" || !findSshd(),
}, async (t) => {
  const sshd = await startSshd();
  t.after(() => sshd.stop());
  t.after(() => closeSshControlMaster(sshd.profile).catch(() => false));

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-remote-state-"));
  const pluginId = "test.harness-remote";
  writePlugin(
    join(stateDir, "plugins"),
    "remote-plugin",
    { id: pluginId, name: "Remote Harness Plugin", version: "1.1.0", apiVersion: 1 },
    pluginSource([
      {
        id: "remote-echo",
        kind: "remote-echo",
        name: "Remote Echo",
        adapter: { entry: "adapter-echo.mjs" },
        args: ["--declared"],
        versionArgs: ["--version"],
        env: {
          PLUGIN_TEST_HARNESS: "from-harness",
          PLUGIN_TEST_HARNESS_ONLY: "harness-only",
          PLUGIN_TEST_PRECEDENCE: "from-harness",
        },
        supportsOnlyA: true,
        onlyA: {
          args: ["--only-a", "--only-a-mode=bridge"],
          env: {
            PLUGIN_TEST_ONLY_A: "only-a",
            PLUGIN_TEST_ONLY_A_NUM: 42,
            PLUGIN_TEST_PRECEDENCE: "from-only-a",
          },
        },
        secrets: {
          MOCK_SECRET: "mockKey",
          PLUGIN_TEST_OVERRIDE: "overrideKey",
          PLUGIN_TEST_PRECEDENCE: "precedenceKey",
        },
      },
      {
        id: "remote-plain",
        kind: "remote-plain",
        name: "Remote Plain",
        adapter: { entry: "adapter-echo.mjs" },
      },
    ]),
    { "adapter-echo.mjs": ECHO_ADAPTER_SOURCE },
  );
  // Enabled before connecting; the initial connect waits for plugin readiness
  // and then performs the full sync without any capability gate.
  writeEnabledState(stateDir, [pluginId]);

  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const readyPlugin = controller.getSnapshot().plugins.find((plugin) => plugin.id === pluginId);
  assert.equal(readyPlugin.status, "active", readyPlugin.error || "");
  assert.equal(controller.pluginManager.harnessContributions().items.length, 2);
  assert.equal(
    existsSync(join(sshd.home, ".acp-remote", "harness-connections")),
    false,
    "nothing is synced to an offline Host",
  );

  const connected = await controller.connectProfile({ ...sshd.profile, name: "loopback plugin host" });
  assert.equal(connected.ok, true, connected.error);
  let snapshot = controller.getSnapshot();
  assert.equal(snapshot.connection.status, "online");
  assert.equal(snapshot.connection.harnessSyncError, null);
  assert.equal(
    Object.prototype.hasOwnProperty.call(snapshot.connection.info.capabilities, "harnessSync"),
    false,
    "Host no longer advertises the removed harnessSync capability",
  );
  const profileId = snapshot.activeProfileId;

  const echo = snapshot.connection.info.harnesses.find((harness) => harness.id === "remote-echo");
  assert.ok(echo, "plugin harness is listed on the remote Host");
  assert.equal(echo.source, "plugin");
  assert.equal(echo.pluginId, pluginId);
  assert.equal(echo.available, true);
  assert.equal(echo.supportsOnlyA, true);
  assert.equal(echo.version, "echo-adapter 0.9.0", "versionArgs probing runs the deployed adapter");
  assert.equal(echo.secrets, undefined, "public snapshot hides the secret mapping");
  assert.equal(echo.onlyA, undefined, "public snapshot hides the onlyA strategy");
  assert.equal(echo.env, undefined, "public snapshot hides harness env");
  const root = connectionHarnessRoot(sshd.home);
  const deployedAdapter = join(root, "plugin-harnesses", pluginId, "adapter-echo.mjs");
  assert.equal(echo.args[0], deployedAdapter);
  assert.equal(echo.args[1], "--declared");

  const plain = snapshot.connection.info.harnesses.find((harness) => harness.id === "remote-plain");
  assert.ok(plain, "plain plugin harness is listed on the remote Host");
  assert.equal(plain.source, "plugin");
  assert.equal(plain.pluginId, pluginId);
  assert.equal(plain.supportsOnlyA, false);
  assert.equal(plain.version, null, "adapter without version or versionArgs reports null");

  // Remote deployment: files in this connection's directory, registry 0600, no secrets/file contents.
  assert.equal(readFileSync(deployedAdapter, "utf8"), ECHO_ADAPTER_SOURCE);
  const registryPath = join(root, "plugin-harnesses.json");
  const registryText = readFileSync(registryPath, "utf8");
  const registry = JSON.parse(registryText);
  assert.equal(registry.version, 1);
  assert.deepEqual(registry.harnesses.map((entry) => entry.harness.id), ["remote-echo", "remote-plain"]);
  assert.deepEqual(registry.harnesses.map((entry) => entry.pluginId), [pluginId, pluginId]);
  assert.deepEqual(registry.harnesses[0].harness.secrets, {
    MOCK_SECRET: "mockKey",
    PLUGIN_TEST_OVERRIDE: "overrideKey",
    PLUGIN_TEST_PRECEDENCE: "precedenceKey",
  });
  assert.deepEqual(registry.harnesses[0].harness.onlyA.args, ["--only-a", "--only-a-mode=bridge"]);
  assert.equal(registryText.includes("#!/usr/bin/env node"), false, "registry stores no adapter file contents");
  assert.equal(registryText.includes("const argv"), false, "registry stores no adapter file contents");
  assert.equal(statSync(registryPath).mode & 0o777, 0o600, "registry is user-only readable");
  assert.equal(existsSync(join(sshd.home, ".acp-remote", "harnesses.json")), false, "plugin harnesses are not written to harnesses.json");

  // Raw host info retains the secret mapping for Controller resolution.
  const rawEcho = controller.connectionFor(profileId).info.harnesses.find((harness) => harness.id === "remote-echo");
  assert.deepEqual(rawEcho.secrets, {
    MOCK_SECRET: "mockKey",
    PLUGIN_TEST_OVERRIDE: "overrideKey",
    PLUGIN_TEST_PRECEDENCE: "precedenceKey",
  });

  // Missing secrets fail conversation creation with a clear error.
  const localDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-remote-ws-"));
  writeFileSync(join(localDir, "only-a.txt"), "stays on A\n");
  const conversationsBefore = controller.getSnapshot().conversations.length;
  const missingSecret = await controller.createConversation({
    harnessId: "remote-echo",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "missing remote secret",
  });
  assert.equal(missingSecret.ok, false);
  assert.match(missingSecret.error, /缺少密钥/);
  for (const envName of ["MOCK_SECRET", "PLUGIN_TEST_OVERRIDE", "PLUGIN_TEST_PRECEDENCE"]) {
    assert.ok(missingSecret.error.includes(envName), `missing error lists ${envName}: ${missingSecret.error}`);
  }
  assert.equal(controller.getSnapshot().conversations.length, conversationsBefore);

  // A supportsOnlyA=false plugin harness is rejected when envAllow is A.
  const plainRejected = await controller.createConversation({
    harnessId: "remote-plain",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "plain onlyA",
  });
  assert.equal(plainRejected.ok, false);
  assert.match(plainRejected.error, /仅 A 环境/);

  controller.pluginManager.setSecret(pluginId, "mockKey", "s3cr3t-remote");
  controller.pluginManager.setSecret(pluginId, "overrideKey", "from-secret-override");
  controller.pluginManager.setSecret(pluginId, "precedenceKey", "from-secret-precedence");

  const created = await controller.createConversation({
    harnessId: "remote-echo",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
    title: "remote onlyA",
  });
  assert.equal(created.ok, true, created.error);
  const convId = created.id;
  const conv = controller.findConversation(convId);
  assert.equal(conv.status, "idle", conv.error || conv.statusText);
  assert.equal(conv.filesSide, "A");
  assert.equal(conv.envAllow, "A");
  assert.equal(conv.harnessKind, "remote-echo");
  assert.equal(
    existsSync(join(sshd.home, ".acp-remote", "workspaces", convId, "only-a.txt")),
    false,
    "only-A sessions do not copy the workspace to B",
  );

  const sent = await controller.sendPrompt(convId, "report remote env");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const current = controller.findConversation(convId);
    return current && current.status === "idle" && assistantText(current) ? current : null;
  });
  const report = JSON.parse(assistantText(controller.findConversation(convId)));
  assert.deepEqual(report.argv, ["--declared", "--only-a", "--only-a-mode=bridge"]);
  assert.equal(
    report.argv.includes("--patch"),
    false,
    "only-A sessions append only the plugin-declared onlyA args (no kind=dsh special case)",
  );
  const onlyAPatchPath = join(sshd.home, ".acp-remote", "patches", "only-a.yml");
  assert.ok(
    existsSync(onlyAPatchPath),
    "the Host ensures the only-a profile overlay exists for every only-A session",
  );
  const onlyAPatchText = readFileSync(onlyAPatchPath, "utf8");
  assert.match(onlyAPatchText, /Generated by acp-remote/);
  assert.match(onlyAPatchText, /- id: tool-bash/);
  assert.equal(report.env.PLUGIN_TEST_HARNESS, "from-harness");
  assert.equal(report.env.PLUGIN_TEST_HARNESS_ONLY, "harness-only");
  assert.equal(report.env.PLUGIN_TEST_ONLY_A, "only-a");
  assert.equal(report.env.PLUGIN_TEST_ONLY_A_NUM, "42");
  assert.equal(report.env.PLUGIN_TEST_PRECEDENCE, "from-secret-precedence", "session env wins over onlyA env");
  assert.equal(report.env.PLUGIN_TEST_OVERRIDE, "from-secret-override");
  assert.equal(report.env.MOCK_SECRET, "s3cr3t-remote");

  // Secret values never leak into snapshots, state, remote registry or adapter files.
  const snapshotText = JSON.stringify(controller.getRendererSnapshot());
  const stateText = readFileSync(join(stateDir, "state.json"), "utf8");
  const remoteRegistryAfter = readFileSync(registryPath, "utf8");
  const deployedAfter = readFileSync(deployedAdapter, "utf8");
  for (const secret of ["s3cr3t-remote", "from-secret-override", "from-secret-precedence"]) {
    assert.equal(snapshotText.includes(secret), false, `snapshot leaks ${secret}`);
    assert.equal(stateText.includes(secret), false, `state.json leaks ${secret}`);
    assert.equal(remoteRegistryAfter.includes(secret), false, `remote registry leaks ${secret}`);
    assert.equal(deployedAfter.includes(secret), false, `adapter file leaks ${secret}`);
  }

  const disabled = await controller.setPluginEnabled(pluginId, false);
  assert.equal(disabled.ok, true, disabled.error);
  await waitFor(() => {
    const current = controller.getSnapshot();
    return current.connection.info &&
      !current.connection.info.harnesses.some((harness) => harness.id === "remote-echo" || harness.id === "remote-plain")
      ? current
      : null;
  });
  snapshot = controller.getSnapshot();
  assert.equal(snapshot.plugins.find((plugin) => plugin.id === pluginId).status, "disabled");
  assert.equal(existsSync(deployedAdapter), false, "remote adapter file is removed after disable");
  assert.equal(existsSync(registryPath), false, "remote registry is removed after disabling the last plugin");

  const remoteConv = snapshot.conversations.find((item) => item.id === convId);
  assert.ok(remoteConv.blockedReason, "existing remote conversation becomes blocked");
  assert.match(remoteConv.blockedReason, /没有这个会话使用的 Harness|无法继续|不可用/);
  const afterDisable = await controller.sendPrompt(convId, "after disable");
  assert.equal(afterDisable.ok, false);
  const recreate = await controller.createConversation({
    harnessId: "remote-echo",
    localWorkspace: localDir,
    filesSide: "A",
    envAllow: "A",
  });
  assert.equal(recreate.ok, false);
  assert.match(recreate.error, /不存在|不可用/);
});
