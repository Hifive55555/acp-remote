import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { PluginManager } from "../electron/lib/plugins.mjs";
import { PluginStorage } from "../electron/lib/plugin-storage.mjs";
import {
  PLUGIN_CONVERSATION_CORE_CALL_TIMEOUT_MS,
  PLUGIN_CORE_CALL_TIMEOUT_MS,
  PLUGIN_MODEL_CORE_CALL_TIMEOUT_MS,
  PLUGIN_STORAGE_MAX_BYTES,
  isJsonValue,
  pluginCoreCallTimeout,
} from "../electron/lib/plugin-protocol.mjs";
import {
  firstMissingRequiredPluginPanelField,
  initialPluginPanelValues,
  normalizePluginFormField,
  normalizePluginPanelFields,
  pluginPanelListActionValues,
} from "../src/lib/plugin-panel.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");
const HOST_SCRIPT = join(repoRoot, "host/host.mjs");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await delay(intervalMs);
  }
  throw new Error("waitFor timed out");
}

/** Isolate HOME/USERPROFILE so the local Host never touches the real home. */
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

function writePlugin(root, dirName, manifest, source) {
  const dir = join(root, dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify({ ...manifest, main: manifest.main || "index.mjs" }, null, 2),
  );
  writeFileSync(join(dir, "index.mjs"), source || "export default function activate() {}\n");
  return dir;
}

function storageFile(stateDir, pluginId) {
  return join(stateDir, "plugin-data", `${pluginId}.json`);
}

test("plugin storage: per-plugin JSON persistence, isolation, validation, corrupt files and limits", () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-storage-unit-"));
  const dir = join(stateDir, "plugin-data");
  const logs = [];
  const storage = new PluginStorage({
    dir,
    log: (level, pluginId, message) => logs.push({ level, pluginId, message }),
  });
  const pluginA = "official.schedule";
  const pluginB = "user.other";

  assert.equal(storage.get(pluginA, "tasks"), null);
  assert.equal(storage.delete(pluginA, "missing"), true);

  const tasks = [
    { id: "t1", title: "每日总结", prompt: "总结今天的进展", schedule: "0 9 * * *", enabled: true },
  ];
  assert.equal(storage.set(pluginA, "tasks", tasks), true);
  assert.deepEqual(storage.get(pluginA, "tasks"), tasks);

  // Every JSON value kind round-trips; a stored null reads back as null like a missing key.
  assert.equal(storage.set(pluginA, "flag", false), true);
  assert.equal(storage.set(pluginA, "count", 0), true);
  assert.equal(storage.set(pluginA, "text", "value"), true);
  assert.equal(storage.set(pluginA, "nothing", null), true);
  assert.equal(storage.get(pluginA, "flag"), false);
  assert.equal(storage.get(pluginA, "count"), 0);
  assert.equal(storage.get(pluginA, "text"), "value");
  assert.equal(storage.get(pluginA, "nothing"), null);

  // Keys allow unicode, punctuation, spaces and slashes; only control chars/length are rejected.
  const maxKey = "a".repeat(120);
  assert.equal(storage.set(pluginA, maxKey, 1), true);
  assert.equal(storage.get(pluginA, maxKey), 1);
  assert.equal(storage.set(pluginA, "中文:键", "值"), true);
  assert.equal(storage.get(pluginA, "中文:键"), "值");
  assert.equal(storage.set(pluginA, "key with spaces", [1, 2]), true);
  assert.deepEqual(storage.get(pluginA, "key with spaces"), [1, 2]);
  // Odd keys such as __proto__ stay plain data keys and cannot pollute prototypes.
  assert.equal(storage.set(pluginA, "__proto__", { polluted: true }), true);
  assert.deepEqual(storage.get(pluginA, "__proto__"), { polluted: true });
  assert.equal({}.polluted, undefined);
  assert.equal(storage.delete(pluginA, "__proto__"), true);

  // Per-plugin isolation: same key name in another plugin has its own file and value.
  assert.equal(storage.set(pluginB, "tasks", [{ id: "other" }]), true);
  assert.deepEqual(storage.get(pluginB, "tasks"), [{ id: "other" }]);
  assert.deepEqual(storage.get(pluginA, "tasks"), tasks);

  const fileA = storageFile(stateDir, pluginA);
  const fileB = storageFile(stateDir, pluginB);
  assert.equal(existsSync(fileA), true);
  assert.equal(existsSync(fileB), true);
  const rawA = JSON.parse(readFileSync(fileA, "utf8"));
  assert.equal(rawA.version, 1);
  assert.deepEqual(rawA.values.tasks, tasks);
  assert.ok(!readFileSync(fileB, "utf8").includes("每日总结"), "plugin files do not share data");
  if (process.platform !== "win32") {
    assert.equal(statSync(fileA).mode & 0o777, 0o600, "storage file is created with 0600 permissions");
  }
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.endsWith(".tmp")),
    [],
    "atomic writes leave no temp files behind",
  );

  // Delete persists immediately; a fresh instance sees the same data.
  assert.equal(storage.delete(pluginA, "flag"), true);
  assert.equal(storage.get(pluginA, "flag"), null);
  assert.equal(JSON.parse(readFileSync(fileA, "utf8")).values.flag, undefined);
  const restarted = new PluginStorage({ dir });
  assert.deepEqual(restarted.get(pluginA, "tasks"), tasks);
  assert.deepEqual(restarted.get(pluginB, "tasks"), [{ id: "other" }]);
  assert.equal(restarted.get(pluginA, "flag"), null);

  // Invalid keys and non-JSON values throw clear errors and never change existing data.
  for (const badKey of ["", "x".repeat(121), "bad\nkey", "nul\0key", 123, null, undefined]) {
    assert.throws(
      () => storage.set(pluginA, badKey, 1),
      /存储 key|storage key|1–120|1-120/,
      `set should reject key ${JSON.stringify(badKey)}`,
    );
    assert.throws(
      () => storage.get(pluginA, badKey),
      /存储 key|storage key|1–120|1-120/,
      `get should reject key ${JSON.stringify(badKey)}`,
    );
  }
  const cycle = {};
  cycle.self = cycle;
  for (const badValue of [
    undefined,
    () => {},
    Symbol("x"),
    10n,
    NaN,
    Infinity,
    new Date(),
    new Map(),
    cycle,
  ]) {
    assert.throws(
      () => storage.set(pluginA, "bad-value", badValue),
      /JSON/,
      `set should reject non-JSON value ${String(badValue)}`,
    );
  }
  assert.deepEqual(storage.get(pluginA, "tasks"), tasks, "rejected writes keep stored data intact");

  // Unit-level JSON check mirrors ctx.storage.set; shared references are valid JSON.
  const shared = { value: 1 };
  assert.equal(isJsonValue({ left: shared, right: shared }), true);
  assert.equal(isJsonValue({ missing: undefined }), false);
  assert.equal(isJsonValue(cycle), false);
  assert.equal(isJsonValue([1, "two", null, true]), true);

  // 1 MiB per-plugin cap; rejected writes leave the previous value in place.
  assert.equal(PLUGIN_STORAGE_MAX_BYTES, 1_048_576);
  const bigPlugin = "user.big";
  const fits = "x".repeat(PLUGIN_STORAGE_MAX_BYTES - 4096);
  assert.equal(storage.set(bigPlugin, "fits", fits), true);
  assert.equal(storage.get(bigPlugin, "fits").length, fits.length);
  assert.throws(
    () => storage.set(bigPlugin, "too-big", "y".repeat(PLUGIN_STORAGE_MAX_BYTES)),
    /1 MiB|超过|exceed/,
  );
  assert.equal(storage.get(bigPlugin, "too-big"), null);
  assert.throws(
    () => storage.set(bigPlugin, "second-big", "z".repeat(4096)),
    /1 MiB|超过|exceed/,
    "the cap covers the plugin's total data, not a single key",
  );
  assert.equal(storage.get(bigPlugin, "fits").length, fits.length, "failed writes do not replace data");

  // Unsafe plugin ids cannot escape plugin-data/.
  assert.throws(() => storage.get("../escape", "k"), /插件 id|plugin id/);
  assert.throws(() => storage.set("a/b", "k", 1), /插件 id|plugin id/);
  assert.equal(existsSync(join(stateDir, "escape.json")), false);

  // Corrupt JSON and wrong shapes degrade to empty and are logged without throwing.
  writeFileSync(storageFile(stateDir, "user.corrupt"), "{not json");
  const corruptLogs = [];
  const corrupting = new PluginStorage({
    dir,
    log: (level, pluginId, message) => corruptLogs.push({ level, pluginId, message }),
  });
  assert.equal(corrupting.get("user.corrupt", "tasks"), null);
  assert.equal(corrupting.delete("user.corrupt", "tasks"), true);
  assert.ok(
    corruptLogs.some(
      (entry) =>
        entry.level === "warn" && entry.pluginId === "user.corrupt" && /存储|storage/i.test(entry.message),
    ),
    "corrupt storage is logged",
  );
  assert.equal(corrupting.set("user.corrupt", "tasks", [1]), true);
  assert.deepEqual(corrupting.get("user.corrupt", "tasks"), [1]);

  writeFileSync(storageFile(stateDir, "user.shape"), JSON.stringify({ version: 1, values: [] }));
  const shapeLogs = [];
  const shaped = new PluginStorage({
    dir,
    log: (level, pluginId, message) => shapeLogs.push({ level, pluginId, message }),
  });
  assert.equal(shaped.get("user.shape", "k"), null);
  assert.ok(shapeLogs.some((entry) => entry.level === "warn"));
});

const STORAGE_PLUGIN_SOURCE = `
  export default function activate(ctx) {
    ctx.panels.register({
      id: "probe",
      title: "Storage probe",
      render: () => ({ sections: [] }),
      action: async (action) => {
        const id = action && action.id;
        const values = (action && action.values) || {};
        try {
          if (id === "set") {
            await ctx.storage.set(values.key, JSON.parse(values.value));
            return { ok: true, value: await ctx.storage.get(values.key) };
          }
          if (id === "get") return { ok: true, value: await ctx.storage.get(values.key) };
          if (id === "delete") {
            await ctx.storage.delete(values.key);
            return { ok: true };
          }
          if (id === "bad-key") {
            let error = "";
            try {
              await ctx.storage.get("bad\\nkey");
            } catch (err) {
              error = String((err && err.message) || err);
            }
            return { ok: true, rejected: Boolean(error), error };
          }
          if (id === "bad-value") {
            let error = "";
            try {
              const loop = {};
              loop.self = loop;
              await ctx.storage.set("loop", loop);
            } catch (err) {
              error = String((err && err.message) || err);
            }
            return { ok: true, rejected: Boolean(error), error };
          }
          if (id === "too-big") {
            let error = "";
            try {
              await ctx.storage.set("big", "x".repeat(1024 * 1024 + 10));
            } catch (err) {
              error = String((err && err.message) || err);
            }
            return { ok: true, rejected: Boolean(error), error };
          }
          return { ok: false, error: "unknown action" };
        } catch (error) {
          return { ok: false, error: String((error && error.message) || error) };
        }
      },
    });
  }
`;

test("plugin host: ctx.storage round-trips through core calls, rejects bad input and survives corrupt files", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-storage-host-"));
  const officialDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-storage-official-"));
  for (const id of ["test.storage-one", "test.storage-two"]) {
    writePlugin(officialDir, id.replace(/\./g, "-"), {
      id,
      name: id,
      version: "0.1.0",
      apiVersion: 1,
    }, STORAGE_PLUGIN_SOURCE);
  }
  const logs = [];
  const makeManager = () => {
    const manager = new PluginManager({
      stateDir,
      officialPluginsDir: officialDir,
      hostScriptPath,
      appVersion: "0.1.0",
      log: (level, pluginId, message) => logs.push({ level, pluginId, message }),
    });
    manager.setCoreCall(async (pluginId, method, params) => {
      if (method === "storage.get") return manager.getStorage(pluginId, params?.key);
      if (method === "storage.set") return manager.setStorage(pluginId, params?.key, params?.value);
      if (method === "storage.delete") return manager.deleteStorage(pluginId, params?.key);
      throw new Error(`unexpected core call: ${method}`);
    });
    return manager;
  };
  const manager = makeManager();
  manager.load();
  await manager.waitReady();
  t.after(() => manager.dispose());
  assert.deepEqual(
    manager.list().filter((plugin) => plugin.status === "active").map((plugin) => plugin.id).sort(),
    ["test.storage-one", "test.storage-two"],
    "both storage probes are active",
  );

  const action = (pluginId, id, values = {}) =>
    manager.panelAction(pluginId, "probe", { type: "submit", id, values }, {});

  const one = await action("test.storage-one", "set", {
    key: "tasks",
    value: JSON.stringify([{ id: "one", prompt: "来自插件一" }]),
  });
  assert.equal(one.ok, true, one.error);
  assert.deepEqual(one.value, [{ id: "one", prompt: "来自插件一" }]);
  const two = await action("test.storage-two", "set", {
    key: "tasks",
    value: JSON.stringify([{ id: "two" }]),
  });
  assert.equal(two.ok, true, two.error);
  assert.deepEqual(two.value, [{ id: "two" }]);
  assert.deepEqual((await action("test.storage-one", "get", { key: "tasks" })).value, [
    { id: "one", prompt: "来自插件一" },
  ]);
  assert.deepEqual((await action("test.storage-two", "get", { key: "tasks" })).value, [
    { id: "two" },
  ]);
  assert.deepEqual((await action("test.storage-one", "get", { key: "missing" })).value, null);
  assert.equal(existsSync(storageFile(stateDir, "test.storage-one")), true);
  assert.equal(existsSync(storageFile(stateDir, "test.storage-two")), true);
  // Manager-facing helpers see the data written by the hosted plugin.
  assert.deepEqual(manager.getStorage("test.storage-one", "tasks"), [
    { id: "one", prompt: "来自插件一" },
  ]);

  const badKey = await action("test.storage-one", "bad-key");
  assert.equal(badKey.ok, true, badKey.error);
  assert.equal(badKey.rejected, true);
  assert.match(badKey.error, /存储 key|storage key|1–120|1-120|控制/);

  const badValue = await action("test.storage-one", "bad-value");
  assert.equal(badValue.ok, true, badValue.error);
  assert.equal(badValue.rejected, true);
  assert.match(badValue.error, /JSON/);

  const tooBig = await action("test.storage-one", "too-big");
  assert.equal(tooBig.ok, true, tooBig.error);
  assert.equal(tooBig.rejected, true);
  assert.match(tooBig.error, /1 MiB|超过|exceed/);
  assert.equal((await action("test.storage-one", "get", { key: "big" })).value, null);

  const removed = await action("test.storage-one", "delete", { key: "tasks" });
  assert.equal(removed.ok, true, removed.error);
  assert.equal((await action("test.storage-one", "get", { key: "tasks" })).value, null);
  assert.deepEqual((await action("test.storage-two", "get", { key: "tasks" })).value, [
    { id: "two" },
  ]);

  // Corrupt one plugin's file: the host still loads both plugins, data degrades to null.
  manager.dispose();
  writeFileSync(storageFile(stateDir, "test.storage-one"), "{corrupt");
  await delay(50);
  const reopened = makeManager();
  reopened.load();
  await reopened.waitReady();
  t.after(() => reopened.dispose());
  const reopenedAction = (pluginId, id, values = {}) =>
    reopened.panelAction(pluginId, "probe", { type: "submit", id, values }, {});
  const statuses = new Map(reopened.list().map((plugin) => [plugin.id, plugin.status]));
  assert.equal(statuses.get("test.storage-one"), "active", "a corrupt storage file does not break the plugin");
  assert.equal(statuses.get("test.storage-two"), "active");
  assert.equal((await reopenedAction("test.storage-one", "get", { key: "tasks" })).value, null);
  assert.deepEqual((await reopenedAction("test.storage-two", "get", { key: "tasks" })).value, [
    { id: "two" },
  ]);
  assert.ok(
    logs.some(
      (entry) =>
        entry.level === "warn" && entry.pluginId === "test.storage-one" && /存储|storage/i.test(entry.message),
    ),
    "corrupt storage is reported through the manager log",
  );
});

test("plugin core-call timeouts: conversations.create/send get 180s, other methods keep 30s", () => {
  assert.equal(PLUGIN_CORE_CALL_TIMEOUT_MS, 30_000);
  assert.equal(PLUGIN_CONVERSATION_CORE_CALL_TIMEOUT_MS, 180_000);
  assert.equal(PLUGIN_MODEL_CORE_CALL_TIMEOUT_MS, 300_000);
  assert.equal(pluginCoreCallTimeout("conversations.create"), 180_000);
  assert.equal(pluginCoreCallTimeout("conversations.send"), 180_000);
  assert.equal(pluginCoreCallTimeout("models.complete"), 300_000);
  for (const method of [
    "conversations.rename",
    "conversations.list",
    "conversations.sync",
    "secrets.get",
    "secrets.set",
    "secrets.delete",
    "storage.get",
    "storage.set",
    "storage.delete",
    "something.else",
  ]) {
    assert.equal(pluginCoreCallTimeout(method), 30_000, `${method} keeps the default timeout`);
  }
});

const SCHEDULE_PLUGIN_SOURCE = `
  export default function activate(ctx) {
    ctx.panels.register({
      id: "schedule",
      title: "Schedule",
      render: () => ({ sections: [] }),
      action: async (action) => {
        const id = action && action.id;
        const values = (action && action.values) || {};
        if (id === "create") {
          return ctx.conversations.create({
            templateConversationId: values.templateConversationId,
            ...(values.title ? { title: values.title } : {}),
          });
        }
        if (id === "send") {
          return ctx.conversations.send(values.conversationId, values.text);
        }
        if (id === "storage-set") {
          await ctx.storage.set("tasks", JSON.parse(values.json));
          return { ok: true, value: await ctx.storage.get("tasks") };
        }
        if (id === "storage-get") {
          return { ok: true, value: await ctx.storage.get(values.key) };
        }
        return { ok: false, error: "unknown action" };
      },
    });
  }
`;

test("plugin conversation API: create copies template settings, send runs a turn, storage stays out of state.json", { timeout: 180000 }, async (t) => {
  isolateHome(t, "acp-remote-plugin-schedule-home-");
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic", supportsOnlyA: true });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-schedule-state-"));
  writePlugin(
    join(stateDir, "plugins"),
    "schedule",
    { id: "test.schedule-api", name: "Schedule API", version: "0.1.0", apiVersion: 1 },
    SCHEDULE_PLUGIN_SOURCE,
  );
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: HOST_SCRIPT,
    pluginHostScriptPath: hostScriptPath,
    officialPluginsDir,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());
  const enabled = await controller.setPluginEnabled("test.schedule-api", true);
  assert.equal(enabled.ok, true, enabled.error);
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);

  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-plugin-schedule-ws-"));
  const templateResult = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: workspace,
    filesSide: "A",
    envAllow: "A",
    title: "模板会话",
  });
  assert.equal(templateResult.ok, true, templateResult.error);
  const template = controller.findConversation(templateResult.id);
  assert.ok(template);

  const panelAction = (id, values = {}) =>
    controller.pluginPanelAction(
      "test.schedule-api",
      "schedule",
      { type: "submit", id, values },
      {},
    );

  // ctx.storage works through the controller core-call branch and stays out of state.json/snapshots.
  const marker = `SCHEDULE-STORAGE-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const stored = await panelAction("storage-set", {
    json: JSON.stringify([{ id: "t1", prompt: marker }]),
  });
  assert.equal(stored.ok, true, stored.error);
  assert.deepEqual(stored.value, [{ id: "t1", prompt: marker }]);
  assert.deepEqual((await panelAction("storage-get", { key: "tasks" })).value, [
    { id: "t1", prompt: marker },
  ]);
  const storagePath = storageFile(stateDir, "test.schedule-api");
  assert.equal(existsSync(storagePath), true, "plugin data is stored under plugin-data/");
  assert.ok(readFileSync(storagePath, "utf8").includes(marker));
  controller.saveNow();
  const stateText = readFileSync(controller.statePath, "utf8");
  assert.ok(!stateText.includes(marker), "plugin storage never enters state.json");
  assert.ok(
    !JSON.stringify(controller.getSnapshot()).includes(marker),
    "plugin storage never enters the public state snapshot",
  );

  // ctx.conversations.create copies the template's host/harness/workspace settings.
  const created = await panelAction("create", {
    templateConversationId: template.id,
    title: "定时任务 · 每日总结",
  });
  assert.equal(created.ok, true, created.error);
  assert.equal(typeof created.conversationId, "string");
  assert.ok(created.conversationId);
  assert.notEqual(created.conversationId, template.id);
  const copy = controller.findConversation(created.conversationId);
  assert.ok(copy, "created conversation exists");
  assert.equal(copy.profileId, template.profileId);
  assert.equal(copy.harnessId, template.harnessId);
  assert.equal(copy.workspaceLocal, template.workspaceLocal);
  assert.equal(copy.workspaceRemote, template.workspaceRemote);
  assert.equal(copy.filesSide, template.filesSide);
  assert.equal(copy.envAllow, template.envAllow);
  assert.equal(copy.title, "定时任务 · 每日总结");
  assert.equal(copy.titleSource, "manual");
  assert.equal(copy.status, "idle", "create starts a fresh session through the normal path");
  assert.equal(controller.findConversation(template.id).title, "模板会话", "template is unchanged");
  assert.equal(controller.findConversation(template.id).workspaceLocal, workspace);

  // Without a title, createConversation's normal default (workspace basename) applies.
  const defaultTitle = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.create",
    { templateConversationId: template.id },
  );
  assert.equal(defaultTitle.ok, true, defaultTitle.error);
  const defaultConv = controller.findConversation(defaultTitle.conversationId);
  assert.equal(defaultConv.title, basename(workspace));
  assert.equal(defaultConv.titleSource, "default");

  // ctx.conversations.send accepts the prompt and reports the running turn.
  const sent = await panelAction("send", {
    conversationId: created.conversationId,
    text: "请总结今天的进展",
  });
  assert.equal(sent.ok, true, sent.error);
  assert.equal(typeof sent.turnId, "string");
  await waitFor(() => {
    const conv = controller.findConversation(created.conversationId);
    return (
      conv &&
      conv.status === "idle" &&
      conv.messages.some(
        (message) =>
          message.role === "assistant" &&
          (message.blocks || []).some((block) => block.type === "text" && block.text),
      )
        ? conv
        : null
    );
  });
  const completed = controller.findConversation(created.conversationId);
  assert.equal(
    completed.messages.find((message) => message.role === "user")?.text,
    "请总结今天的进展",
  );
  assert.equal(
    completed.messages.filter((message) => message.role === "assistant").length,
    1,
    "the turn ran exactly once",
  );

  // Dropping the live session makes the next plugin send go through normal session startup.
  const restartedTarget = controller.findConversation(defaultConv.id);
  restartedTarget.nativeSessionId = null;
  for (const entry of Object.values(restartedTarget.nativeSessions || {})) entry.nativeSessionId = null;
  controller.runtime.delete(restartedTarget.id);
  const restartedSend = await panelAction("send", {
    conversationId: restartedTarget.id,
    text: "重新启动会话后发送",
  });
  assert.equal(restartedSend.ok, true, restartedSend.error);
  await waitFor(() => {
    const conv = controller.findConversation(restartedTarget.id);
    return (
      conv &&
      conv.status === "idle" &&
      conv.messages.some(
        (message) =>
          message.role === "assistant" &&
          (message.blocks || []).some((block) => block.type === "text" && block.text),
      )
        ? conv
        : null
    );
  });

  // A conversation deleted after creation cannot receive a plugin prompt.
  const doomed = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.create",
    { templateConversationId: template.id, title: "待删除" },
  );
  assert.equal(doomed.ok, true, doomed.error);
  const deleted = await controller.deleteConversation(doomed.conversationId);
  assert.equal(deleted.ok, true, deleted.error);
  const sendDeleted = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.send",
    { conversationId: doomed.conversationId, text: "应该失败" },
  );
  assert.equal(sendDeleted.ok, false);
  assert.match(sendDeleted.error || "", /会话不存在|Conversation not found/);

  // Rejections and validation on the core-call boundary.
  const missingTemplate = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.create",
    { templateConversationId: "does-not-exist" },
  );
  assert.equal(missingTemplate.ok, false);
  assert.match(missingTemplate.error || "", /模板会话不存在|Template conversation not found/);
  const missingTemplateId = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.create",
    {},
  );
  assert.equal(missingTemplateId.ok, false);
  assert.match(missingTemplateId.error || "", /模板会话|template conversation/i);
  const peerTemplate = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.create",
    { templateConversationId: "peer:peer-1:conv-1" },
  );
  assert.equal(peerTemplate.ok, false);
  assert.match(peerTemplate.error || "", /共享会话不能用作模板|Shared conversations cannot be used as templates/);
  const longTitle = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.create",
    { templateConversationId: template.id, title: "x".repeat(501) },
  );
  assert.equal(longTitle.ok, false);
  assert.match(longTitle.error || "", /500|标题/);
  const badTitle = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.create",
    { templateConversationId: template.id, title: 42 },
  );
  assert.equal(badTitle.ok, false);
  assert.match(badTitle.error || "", /标题|title/i);

  const missingConversation = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.send",
    { conversationId: "does-not-exist", text: "hi" },
  );
  assert.equal(missingConversation.ok, false);
  assert.match(missingConversation.error || "", /会话不存在|Conversation not found/);
  const missingSendId = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.send",
    { text: "hi" },
  );
  assert.equal(missingSendId.ok, false);
  assert.match(missingSendId.error || "", /缺少会话 ID|Missing conversation ID/);
  const emptyPrompt = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.send",
    { conversationId: created.conversationId, text: "   " },
  );
  assert.equal(emptyPrompt.ok, false);
  assert.match(emptyPrompt.error || "", /消息不能为空|Message cannot be empty/);
  const badPrompt = await controller.handlePluginCall(
    "test.schedule-api",
    "conversations.send",
    { conversationId: created.conversationId, text: 42 },
  );
  assert.equal(badPrompt.ok, false);
  assert.match(badPrompt.error || "", /消息内容|message content/i);
});

test("plugin panel form fields: rich options, radio, directory and required values", () => {
  const fields = normalizePluginPanelFields([
    {
      name: "template",
      label: "模板会话",
      type: "select",
      required: true,
      placeholder: "请选择会话",
      value: "c1",
      hint: "选择要复制的会话",
      options: [
        { value: "c1", label: "会话 1" },
        { value: 2, label: "invalid numeric value" },
        {
          value: "c2",
          label: "会话 2",
          description: "第二段会话",
          meta: "claude",
          hint: "只读会话",
          disabled: true,
          unexpected: "ignored field",
        },
        null,
      ],
    },
    { name: "legacy", label: "旧字段", type: "mystery" },
    { name: "notes", label: "备注", type: "textarea", rows: 4 },
    { name: "secret", label: "密钥", type: "password", required: true },
    {
      name: "mode",
      label: "模式",
      type: "radio",
      value: "fast",
      options: [
        { value: "fast", label: "快速", description: "优先响应" },
        { value: "slow", label: "仔细", meta: "more tokens" },
      ],
    },
    {
      name: "folder",
      label: "本机目录",
      type: "directory",
      value: "/tmp/project",
      required: true,
    },
    {
      name: "count",
      label: "数量",
      type: "number",
      value: 3,
      min: 0,
      max: 10,
      step: 0.5,
    },
    {
      name: "enabled",
      label: "启用",
      type: "checkbox",
      value: false,
      required: true,
    },
    {
      name: "day",
      label: "日期",
      type: "date",
      value: "2026-12-28",
      min: "2026-01-01",
      max: "2027-01-01",
    },
    { name: "at", label: "时间", type: "time", value: "08:30" },
    { name: "when", label: "日期时间", type: "datetime", value: "2026-12-28T08:30" },
    { name: "config", label: "配置文件", type: "file", value: "/tmp/app.json" },
    { name: "", label: "ignored without a name" },
  ]);
  assert.deepEqual(
    fields.map((field) => field.type),
    [
      "select",
      "text",
      "textarea",
      "password",
      "radio",
      "directory",
      "number",
      "checkbox",
      "date",
      "time",
      "datetime",
      "file",
    ],
  );
  assert.deepEqual(fields[0].options, [
    { value: "c1", label: "会话 1" },
    {
      value: "c2",
      label: "会话 2",
      description: "第二段会话",
      meta: "claude",
      hint: "只读会话",
      disabled: true,
    },
  ]);
  assert.equal(fields[0].placeholder, "请选择会话");
  assert.equal(fields[0].hint, "选择要复制的会话");
  assert.equal(fields[1].label, "旧字段");
  assert.equal(fields[2].rows, 4);
  assert.deepEqual(fields[4].options, [
    { value: "fast", label: "快速", description: "优先响应" },
    { value: "slow", label: "仔细", meta: "more tokens" },
  ]);

  const values = initialPluginPanelValues(fields);
  assert.deepEqual(values, {
    template: "c1",
    legacy: "",
    notes: "",
    secret: "",
    mode: "fast",
    folder: "/tmp/project",
    count: "3",
    enabled: "false",
    day: "2026-12-28",
    at: "08:30",
    when: "2026-12-28T08:30",
    config: "/tmp/app.json",
  });
  assert.equal(typeof values.template, "string");
  assert.equal(firstMissingRequiredPluginPanelField(fields, values), "secret");
  const withoutSecret = { ...values, secret: "s3cret" };
  assert.equal(
    firstMissingRequiredPluginPanelField(fields, withoutSecret),
    "enabled",
    "an unchecked required checkbox is missing",
  );
  const filled = { ...withoutSecret, enabled: "true" };
  assert.equal(firstMissingRequiredPluginPanelField(fields, filled), null);
  assert.equal(
    firstMissingRequiredPluginPanelField(fields, { ...filled, secret: "" }),
    "secret",
  );
  assert.equal(
    firstMissingRequiredPluginPanelField(fields, { ...filled, template: "" }),
    "template",
  );
  assert.equal(
    firstMissingRequiredPluginPanelField(fields, { ...filled, template: "   " }),
    "template",
  );
  assert.equal(
    firstMissingRequiredPluginPanelField(fields, { ...filled, folder: "" }),
    "folder",
  );
  // Choosing a select option produces the option's string value, which is what
  // ends up in action.values for the plugin.
  const chosen = { ...filled, template: fields[0].options[1].value };
  assert.equal(typeof chosen.template, "string");
  assert.equal(chosen.template, "c2");

  const bareSelect = normalizePluginPanelFields([
    { name: "kind", label: "类型", type: "select", options: "not-an-array" },
  ]);
  assert.deepEqual(bareSelect[0].options, []);
  assert.equal(initialPluginPanelValues(bareSelect).kind, "");
  assert.equal(
    normalizePluginPanelFields([{ name: "k", label: "K", type: "select", value: 3 }])[0].value,
    undefined,
  );
  assert.equal(fields[6].min, 0);
  assert.equal(fields[6].max, 10);
  assert.equal(fields[6].step, 0.5);
});

test("plugin form fields: strict conversation normalization keeps new field controls", () => {
  const checkbox = normalizePluginFormField(
    {
      name: "enabled",
      label: "启用",
      type: "checkbox",
      value: true,
      required: true,
      reloadOnChange: true,
    },
    { fallbackType: null, requireLabel: true, preserveReloadOnChange: true },
  );
  assert.equal(checkbox?.type, "checkbox");
  assert.equal(checkbox?.value, "true");
  assert.equal(checkbox?.required, true);
  assert.equal(checkbox?.reloadOnChange, true);

  const number = normalizePluginFormField({
    name: "limit",
    label: "数量",
    type: "number",
    value: 2.5,
    min: "0",
    step: 0.5,
  });
  assert.equal(number?.value, "2.5");
  assert.equal(number?.min, "0");
  assert.equal(number?.step, 0.5);

  assert.equal(
    normalizePluginFormField(
      { name: "missing-label", type: "text" },
      { fallbackType: null, requireLabel: true },
    ),
    null,
  );
  assert.equal(
    normalizePluginFormField(
      { name: "future", label: "未来字段", type: "future-control" },
      { fallbackType: null },
    ),
    null,
    "conversation forms reject controls the host cannot render",
  );
  assert.equal(
    normalizePluginFormField({ name: "future", label: "未来字段", type: "future-control" })?.type,
    "text",
    "panel forms keep their fallback for forward compatibility",
  );
});

test("plugin panel list actions: a mounted directory picker supplies the selected folder", () => {
  const picked = pluginPanelListActionValues(
    { values: { projectId: "p-alpha" }, pickDirectory: "folder" },
    "/home/user/project",
  );
  assert.deepEqual(picked, { projectId: "p-alpha", folder: "/home/user/project" });
  assert.equal(
    pluginPanelListActionValues(
      { values: { projectId: "p-alpha" }, pickDirectory: "folder" },
      null,
    ),
    null,
    "cancelling the folder picker skips the action",
  );
  assert.deepEqual(
    pluginPanelListActionValues({ values: { projectId: "p-alpha" } }, null),
    { projectId: "p-alpha" },
    "actions without a picker keep their declared values",
  );
});
