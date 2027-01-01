import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import {
  PluginManager,
  compareSemver,
  parseSemver,
  satisfiesVersion,
  validatePluginManifest,
} from "../electron/lib/plugins.mjs";
import { downloadPluginPackage } from "../electron/lib/plugin-market.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import {
  validatePluginActionPayload,
  validatePluginViewPayload,
} from "../electron/lib/ipc-input.mjs";
import { cleanupDir, waitForChildExit } from "./helpers.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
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

function writeOctal(buffer, offset, length, value) {
  buffer.write(value.toString(8).padStart(length - 1, "0").slice(-(length - 1)), offset, length - 1, "ascii");
  buffer[offset + length - 1] = 0;
}

function tarHeader(name, size) {
  const header = Buffer.alloc(512);
  Buffer.from(name, "utf8").copy(header, 0);
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  header.write("ustar", 257, 5, "ascii");
  header[262] = 0;
  header.write("00", 263, 2, "ascii");
  header.write("root", 265, 4, "ascii");
  header.write("root", 297, 4, "ascii");
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

function tarGz(files) {
  const chunks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    chunks.push(tarHeader(name, data.length), data);
    const padding = (512 - (data.length % 512)) % 512;
    if (padding) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks));
}

function writeMarketPackage(marketDir, manifest, source) {
  const files = {
    "plugin.json": JSON.stringify({ ...manifest, main: "index.mjs" }, null, 2),
    "index.mjs": source,
  };
  const data = tarGz(files);
  const packagesDir = join(marketDir, "packages");
  mkdirSync(packagesDir, { recursive: true });
  const fileName = `${manifest.id}-${manifest.version}.tar.gz`;
  writeFileSync(join(packagesDir, fileName), data);
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description || "",
    apiVersion: manifest.apiVersion,
    engines: manifest.engines || { acpRemote: ">=0.1.0-beta.1" },
    main: "index.mjs",
    permissions: manifest.permissions || [],
    publisher: { id: "test", name: "Test Publisher" },
    download: {
      url: `packages/${fileName}`,
      sha256: createHash("sha256").update(data).digest("hex"),
      size: data.length,
    },
  };
}

function writeMarketIndex(marketDir, entries) {
  writeFileSync(
    join(marketDir, "index.json"),
    JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), plugins: entries }, null, 2),
  );
}

async function startMarketServer(marketDir) {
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
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}/index.json`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("plugin semver helpers and manifest validation", () => {
  assert.equal(compareSemver(parseSemver("1.2.3"), parseSemver("1.2.4")), -1);
  assert.equal(compareSemver(parseSemver("1.2.3-beta.1"), parseSemver("1.2.3")), -1);
  assert.equal(satisfiesVersion("0.1.0-beta.1", ">=0.1.0-beta.1"), true);
  assert.equal(satisfiesVersion("0.1.0-beta.1", ">=0.2.0"), false);
  assert.equal(satisfiesVersion("1.4.2", ">=1.0.0 <2.0.0"), true);
  assert.equal(satisfiesVersion("1.4.2", "^1.2.0"), true);
  assert.equal(satisfiesVersion("2.0.0", "^1.2.0"), false);

  const dir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-manifest-"));
  writePlugin(dir, "ok", { id: "test.ok", name: "OK", version: "1.0.0", apiVersion: 1 });
  const valid = validatePluginManifest(
    JSON.parse(readFileSync(join(dir, "ok/plugin.json"), "utf8")),
    { dir: join(dir, "ok"), appVersion: "0.1.0" },
  );
  assert.deepEqual(valid.errors, []);

  const invalid = validatePluginManifest(
    { id: "bad id", apiVersion: 99, main: "../outside.mjs" },
    { dir: join(dir, "ok"), appVersion: "0.1.0" },
  );
  assert.ok(invalid.errors.some((e) => e.includes("id")));
  assert.ok(invalid.errors.some((e) => e.includes("API 版本")));
  assert.ok(invalid.errors.some((e) => e.includes("插件目录内")));
});

test("plugin manager discovers user plugins, exposes sidebar/panel slots, and persists enablement", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugins-state-"));
  const userDir = join(stateDir, "plugins");
  writePlugin(
    userDir,
    "hello",
    { id: "user.hello", name: "Hello", version: "0.1.0", apiVersion: 1 },
    `
      export default function activate(ctx) {
        ctx.panels.register({
          id: "main",
          title: "主面板",
          render: () => ({ sections: [{ type: "notice", text: "panel view" }] }),
        });
        ctx.newConversations.register({
          id: "external",
          title: "外部来源",
          description: "从外部服务新建会话",
          render: () => ({ sections: [{ type: "notice", text: "source view" }] }),
          action: async () => ({ ok: true }),
        });
        ctx.newConversations.registerForm({
          id: "external-form",
          title: "表单来源",
          description: "表单模式的外部来源",
          renderForm: (input) => ({
            description: "表单模式",
            fields: [
              { type: "text", name: "project", label: "项目", value: "demo", required: true },
              { type: "directory", name: "folder", label: "本机文件夹" },
            ],
            submit: { id: "create", label: "开始" },
          }),
          action: async (action) => ({ ok: true, conversationId: action?.values?.project || "" }),
        });
        ctx.sidebar.register({
          id: "side",
          title: "侧栏卡片",
          render: () => ({
            title: "侧栏卡片",
            metrics: [{ label: "数量", value: "42" }],
            action: { id: "open", label: "打开", openPanel: "main" },
          }),
        });
        ctx.settings.register({
          id: "config",
          title: "插件设置",
          render: () => ({
            title: "插件设置",
            sections: [
              {
                type: "form",
                id: "config",
                fields: [{ name: "token", label: "Token" }],
              },
            ],
          }),
          action: async (action) => ({ ok: true, token: action?.values?.token || "" }),
        });
        ctx.themes.register({
          id: "new-year",
          name: "New Year",
          themes: [
            { id: "light", name: "Light", mode: "light", colors: { background: "#fff8f0", primary: "#c62828" } },
            { id: "dark", name: "Dark", mode: "dark", colors: { background: "#1b1211", primary: "#d93a3f" } },
          ],
        });
      }
    `,
  );
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0",
  });
  manager.load();
  await manager.waitReady();
  const initial = manager.list().find((item) => item.id === "user.hello");
  assert.equal(initial.enabled, false);
  assert.equal(initial.status, "disabled");

  const enabled = await manager.setEnabled("user.hello", true);
  assert.equal(enabled.ok, true, enabled.error);
  const plugin = manager.list().find((item) => item.id === "user.hello");
  assert.equal(plugin.status, "active");
  assert.ok(plugin.panels.some((panel) => panel.id === "main"));
  assert.ok(
    plugin.panels.some(
      (panel) =>
        panel.id === "external" &&
        panel.title === "外部来源" &&
        panel.newConversation === true,
    ),
    "ctx.newConversations.register contributes a New Conversation source",
  );
  assert.ok(
    plugin.panels.some(
      (panel) =>
        panel.id === "external-form" &&
        panel.newConversation === true &&
        panel.form === true,
    ),
    "ctx.newConversations.registerForm contributes a form-mode New Conversation source",
  );
  assert.ok(plugin.sidebar.some((item) => item.id === "side"));
  assert.ok(plugin.settings.some((item) => item.id === "config"));
  assert.equal(plugin.themes.length, 1);
  assert.equal(plugin.themes[0].id, "new-year");
  assert.equal(plugin.themes[0].name, "New Year");
  assert.deepEqual(
    plugin.themes[0].themes.map((theme) => theme.mode),
    ["light", "dark"],
  );
  assert.equal(plugin.themes[0].themes[0].colors.background, "#fff8f0");

  const sidebar = await manager.renderSidebar("user.hello", "side", {});
  assert.equal(sidebar.ok, true, sidebar.error);
  assert.equal(sidebar.view.metrics[0].value, "42");
  const panel = await manager.renderPanel("user.hello", "main", {});
  assert.equal(panel.ok, true, panel.error);
  assert.ok(JSON.stringify(panel.view).includes("panel view"));
  const source = await manager.renderPanel("user.hello", "external", {});
  assert.equal(source.ok, true, source.error);
  assert.ok(JSON.stringify(source.view).includes("source view"));
  const formSource = await manager.renderPanel("user.hello", "external-form", { values: {} });
  assert.equal(formSource.ok, true, formSource.error);
  assert.deepEqual(formSource.view.fields.map((field) => field.name), ["project", "folder"]);
  assert.equal(formSource.view.fields[1].type, "directory");
  assert.deepEqual(formSource.view.submit, { id: "create", label: "开始" });
  const formSourceAction = await manager.panelAction(
    "user.hello",
    "external-form",
    { type: "submit", id: "create", values: { project: "p1" } },
    { values: { project: "p1" } },
  );
  assert.equal(formSourceAction.ok, true, formSourceAction.error);
  assert.equal(formSourceAction.conversationId, "p1");
  const settings = await manager.renderSettings("user.hello", "config", {});
  assert.equal(settings.ok, true, settings.error);
  assert.ok(JSON.stringify(settings.view).includes("插件设置"));
  const settingsResult = await manager.settingsAction(
    "user.hello",
    "config",
    { type: "submit", id: "config", values: { token: "secret" } },
    {},
  );
  assert.equal(settingsResult.ok, true, settingsResult.error);
  assert.equal(settingsResult.token, "secret");

  const persisted = JSON.parse(readFileSync(join(stateDir, "plugins.json"), "utf8"));
  assert.equal(persisted.enabled["user.hello"], true);
  manager.dispose();

  const again = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0",
  });
  again.load();
  await again.waitReady();
  assert.equal(again.list().find((item) => item.id === "user.hello").enabled, true);
  again.dispose();
});

test("plugin activation failure is isolated and reported", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugins-fail-"));
  const userDir = join(stateDir, "plugins");
  writePlugin(
    userDir,
    "broken",
    { id: "user.broken", name: "Broken", version: "0.1.0", apiVersion: 1 },
    "export default function activate() { throw new Error('boom'); }\n",
  );
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0",
  });
  manager.load();
  await manager.waitReady();
  assert.equal(manager.list()[0].enabled, false, "user plugins are disabled by default");
  const result = await manager.setEnabled("user.broken", true);
  assert.equal(result.ok, true);
  const plugin = manager.list().find((p) => p.id === "user.broken");
  assert.equal(plugin.status, "failed");
  assert.match(plugin.error, /boom/);
  manager.dispose();
});

test("invalid theme contributions fail activation with a clear error", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugins-theme-fail-"));
  const userDir = join(stateDir, "plugins");
  writePlugin(
    userDir,
    "bad-theme",
    { id: "user.bad-theme", name: "Bad Theme", version: "0.1.0", apiVersion: 1 },
    `
      export default function activate(ctx) {
        ctx.themes.register({
          id: "bad",
          name: "Bad",
          themes: [
            { id: "light", mode: "light", colors: { "not-a-token": "#fff" } },
          ],
        });
      }
    `,
  );
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0",
  });
  manager.load();
  await manager.waitReady();
  await manager.setEnabled("user.bad-theme", true);
  const plugin = manager.list().find((p) => p.id === "user.bad-theme");
  assert.equal(plugin.status, "failed");
  assert.match(plugin.error, /not-a-token/);
  assert.match(plugin.error, /token/);
  assert.deepEqual(plugin.themes, []);
  manager.dispose();
});

test("development folders reload in the host, preserve identity, and detach without writing to source", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "acp-dev-"));
  const manager = new PluginManager({ stateDir: join(root, "state"), hostScriptPath });
  t.after(async () => {
    const hostExit = waitForChildExit(manager.child);
    manager.dispose();
    await hostExit;
    await cleanupDir(root);
  });
  manager.load();
  await manager.waitReady();
  const id = "dev.hello";
  const manifest = { id, version: "1.0.0", apiVersion: 1 };
  const code = (label) => `export default function activate(ctx) {
    ctx.logger.info("${label}");
    ctx.sidebar.register({ id: "demo", title: "${label}", render: () => ({ title: "${label}" }) });
  }`;
  const path = writePlugin(root, "checkout", manifest, code("first"));
  assert.equal((await manager.importLocalPlugin(path)).ok, false);
  assert.equal((await manager.importLocalPlugin(path, { confirm: () => false })).cancelled, true);
  assert.equal(manager.list().length, 0);
  const result = await manager.importLocalPlugin(path, {
    watch: true,
    confirm: (info) => info.kind === "folder" && info.id === id && info.watch,
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(manager.list()[0].development.watch, true);
  assert.equal(manager.list()[0].sidebar[0].title, "first");
  assert.equal((await manager.importLocalPlugin(path, { confirm: () => true })).ok, false);
  const removeDevelopment = await manager.removePlugin(id, { confirm: () => true });
  assert.equal(removeDevelopment.ok, false);
  assert.ok(existsSync(path), "removing a development folder must never delete its source");
  assert.equal(manager.list().some((plugin) => plugin.id === id), true);
  const currentTitle = () => manager.list()[0].sidebar[0]?.title;
  writeFileSync(join(path, "index.mjs"), code("next"));
  await waitFor(() => currentTitle() === "next", { timeoutMs: 5000 });
  assert.ok(manager.getPluginLogs(id).logs.some((log) => log.message.includes("next")));
  writePlugin(root, "checkout", { ...manifest, id: "other.id" }, code("wrong"));
  await waitFor(() => manager.list()[0].status === "invalid", { timeoutMs: 5000 });
  assert.equal(manager.list()[0].id, id);
  writePlugin(root, "checkout", manifest, code("fixed"));
  await waitFor(() => currentTitle() === "fixed", { timeoutMs: 5000 });
  await manager.setPluginWatch(id, false);
  writeFileSync(join(path, "index.mjs"), code("stopped"));
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(currentTitle(), "fixed");
  await manager.setEnabled(id, false);
  await manager.detachLocalPlugin(id);
  assert.deepEqual(manager.list(), []);
  assert.equal(readFileSync(join(path, "index.mjs"), "utf8"), code("stopped"));
  assert.equal(existsSync(manager.statePath), false);
});

test("local archives require trust, reject unsafe paths, persist and never replace an installation", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "acp-archive-"));
  const manager = new PluginManager({ stateDir: root, hostScriptPath });
  const waitForExit = (child) =>
    child && child.exitCode === null && child.signalCode === null
      ? new Promise((resolve) => child.once("close", resolve))
      : Promise.resolve();
  let previousHostExit;
  t.after(async () => {
    const activeHostExit = waitForExit(manager.child);
    manager.dispose();
    // Windows locks the temporary working directory until the hosts exit.
    await Promise.all([previousHostExit, activeHostExit]);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  manager.load();
  await manager.waitReady();
  const id = "dev.archive";
  const file = join(root, "local.tar.gz");
  const files = {
    "plugin.json": JSON.stringify({ id, version: "1.0.0", apiVersion: 1, main: "index.mjs" }),
    "index.mjs": "export default function activate() {}",
  };
  const options = { confirm: (info) => info.kind === "archive" && info.id === id };
  writeFileSync(file, tarGz({ ...files, "../escape": "rejected" }));
  assert.equal((await manager.importLocalPlugin(file, options)).ok, false);
  writeFileSync(file, tarGz(files));
  assert.equal((await manager.importLocalPlugin(file, { confirm: () => false })).cancelled, true);
  assert.equal(manager.list().length, 0);
  const result = await manager.importLocalPlugin(file, options);
  assert.equal(result.ok, true, result.error);
  assert.equal(manager.list()[0].origin, "package");
  assert.equal(manager.list()[0].publisher, null);
  assert.equal(manager.list()[0].market, null);
  assert.equal((await manager.importLocalPlugin(file, options)).ok, false);
  previousHostExit = waitForExit(manager.child);
  await manager.reload();
  assert.equal(manager.list()[0].status, "active");
  assert.equal(manager.list()[0].development, undefined);
  assert.equal((await manager.detachLocalPlugin(id)).ok, false);
  assert.equal(existsSync(file), true);
});

test("plugin installation provenance tolerates legacy state and malformed entries", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "acp-remote-plugin-provenance-"));
  writePlugin(join(root, "plugins"), "legacy", {
    id: "user.legacy",
    name: "Legacy",
    version: "1.0.0",
    apiVersion: 1,
  });
  writePlugin(join(root, "plugins"), "marketish", {
    id: "user.marketish",
    name: "Marketish",
    version: "1.0.0",
    apiVersion: 1,
  });
  writeFileSync(
    join(root, "plugins.json"),
    JSON.stringify({
      version: 1,
      enabled: {},
      installInfo: {
        "user.legacy": { origin: "unknown" },
        "user.marketish": {
          origin: "market",
          marketUrl: "https://extension.hi55555.cn/index.json",
          official: true,
          publisher: { id: "acp-remote", name: "ACP Remote", url: null },
        },
      },
    }),
  );
  const manager = new PluginManager({ stateDir: root, hostScriptPath });
  t.after(() => manager.dispose());
  manager.load();
  await manager.waitReady();
  const byId = new Map(manager.list().map((plugin) => [plugin.id, plugin]));
  const legacy = byId.get("user.legacy");
  assert.equal(legacy.origin, "local");
  assert.equal(legacy.publisher, null);
  assert.equal(legacy.market, null);
  const market = byId.get("user.marketish");
  assert.equal(market.origin, "market");
  assert.deepEqual(market.publisher, { id: "acp-remote", name: "ACP Remote", url: null });
  assert.deepEqual(market.market, {
    url: "https://extension.hi55555.cn/index.json",
    official: true,
  });
});

test("legacy installed plugins without installInfo resolve market provenance from catalog or official namespace", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "acp-remote-legacy-market-provenance-"));
  const marketDir = mkdtempSync(join(tmpdir(), "acp-remote-legacy-market-catalog-"));
  writePlugin(join(root, "plugins"), "legacy-theme", {
    id: "official.theme-dsh",
    name: "DSH Default Theme",
    version: "0.1.2",
    apiVersion: 1,
  });
  writePlugin(join(root, "plugins"), "legacy-third-party", {
    id: "third.party-demo",
    name: "Third Party Demo",
    version: "1.0.0",
    apiVersion: 1,
  });
  writePlugin(join(root, "plugins"), "local-only", {
    id: "user.local-only",
    name: "Local Only",
    version: "1.0.0",
    apiVersion: 1,
  });
  // Old version state: enabled only, without installInfo provenance.
  writeFileSync(
    join(root, "plugins.json"),
    JSON.stringify({ version: 1, enabled: { "official.theme-dsh": true } }),
  );
  const marketUrl = "http://127.0.0.1:45527/index.json";
  const officialEntry = {
    ...writeMarketPackage(
      marketDir,
      {
        id: "official.theme-dsh",
        name: "DeepSeek Themes",
        version: "0.1.2",
        description: "DeepSeek theme",
        apiVersion: 1,
        engines: { acpRemote: ">=0.1.0-beta.1" },
        permissions: [],
      },
      "export default function activate() {}\n",
    ),
    publisher: { id: "acp-remote", name: "ACP Remote", url: null },
  };
  const thirdPartyEntry = {
    ...writeMarketPackage(
      marketDir,
      {
        id: "third.party-demo",
        name: "Third Party Demo",
        version: "1.0.0",
        description: "Third party catalog plugin",
        apiVersion: 1,
        engines: { acpRemote: ">=0.1.0-beta.1" },
        permissions: [],
      },
      "export default function activate() {}\n",
    ),
    publisher: { id: "quanta", name: "Quanta", url: null },
  };
  const marketDocument = {
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    plugins: [officialEntry, thirdPartyEntry],
  };
  const manager = new PluginManager({
    stateDir: root,
    hostScriptPath,
    appVersion: "0.1.0-beta.13",
    marketUrl,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => marketDocument,
      headers: { get: () => null },
    }),
  });
  t.after(() => manager.dispose());
  manager.load();
  await manager.waitReady();

  let byId = new Map(manager.list().map((plugin) => [plugin.id, plugin]));
  for (const id of ["official.theme-dsh", "third.party-demo", "user.local-only"]) {
    assert.equal(Object.hasOwn(manager.installInfo, id), false, `${id} has no installInfo`);
  }
  // Before any catalog fetch, the official.* namespace is already recognized
  // as a market install; non-official legacy plugins stay local for now.
  assert.equal(byId.get("official.theme-dsh").origin, "market");
  assert.equal(byId.get("official.theme-dsh").publisher, null);
  assert.deepEqual(byId.get("official.theme-dsh").market, {
    url: marketUrl,
    official: false,
  });
  assert.equal(byId.get("third.party-demo").origin, "local");
  assert.equal(byId.get("third.party-demo").publisher, null);
  assert.equal(byId.get("third.party-demo").market, null);
  assert.equal(byId.get("user.local-only").origin, "local");

  // Fetching the catalog identifies legacy market plugins by matching id and
  // attaches their publisher/market metadata without touching local plugins.
  const market = await manager.listPluginMarket();
  assert.equal(market.ok, true, market.error);
  byId = new Map(manager.list().map((plugin) => [plugin.id, plugin]));
  assert.equal(byId.get("official.theme-dsh").origin, "market");
  assert.deepEqual(byId.get("official.theme-dsh").publisher, {
    id: "acp-remote",
    name: "ACP Remote",
    url: null,
  });
  assert.deepEqual(byId.get("official.theme-dsh").market, {
    url: marketUrl,
    official: false,
  });
  assert.equal(byId.get("third.party-demo").origin, "market");
  assert.deepEqual(byId.get("third.party-demo").publisher, {
    id: "quanta",
    name: "Quanta",
    url: null,
  });
  assert.deepEqual(byId.get("third.party-demo").market, {
    url: marketUrl,
    official: false,
  });
  assert.equal(byId.get("user.local-only").origin, "local");
  assert.equal(byId.get("user.local-only").publisher, null);
  assert.equal(byId.get("user.local-only").market, null);
});

test("plugin market installs, enables, and updates a plugin from a catalog", async (t) => {
  const marketDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-market-"));
  const manifest = {
    id: "test.market-plugin",
    name: "Market Plugin",
    version: "0.1.0",
    description: "market test",
    apiVersion: 1,
    engines: { acpRemote: ">=0.1.0-beta.1" },
    permissions: ["network"],
  };
  const v1Entry = writeMarketPackage(
    marketDir,
    manifest,
    "export default function activate(ctx) { ctx.sidebar.register({ id: 's', title: 'S', render: () => ({ title: 'v1' }) }); }\n",
  );
  writeMarketIndex(marketDir, [{
    ...v1Entry, detection: { commands: ["testcli"], autoInstall: true },
  }]);
  const server = await startMarketServer(marketDir);
  t.after(() => server.close());

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-market-state-"));
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0-beta.1",
    marketUrl: server.url,
  });
  manager.load();
  await manager.waitReady();

  const initialMarket = await manager.listPluginMarket();
  assert.equal(initialMarket.ok, true, initialMarket.error);
  assert.equal(initialMarket.plugins.length, 1);
  assert.equal(initialMarket.plugins[0].installed, false);
  assert.equal(initialMarket.plugins[0].compatible, true);
  assert.equal(initialMarket.plugins[0].detection, null);
  assert.equal(manager.isOfficialMarketPlugin("official.spoofed"), false);

  const blocked = await manager.installMarketPlugin(manifest.id);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.error);
  const cancelled = await manager.installMarketPlugin(manifest.id, { confirm: () => false });
  assert.deepEqual(cancelled, { ok: false, cancelled: true });
  for (const mismatch of [{ id: "test.different" }, { version: "0.1.1" }]) {
    const invalid = { ...v1Entry, ...mismatch };
    writeMarketIndex(marketDir, [invalid]);
    const rejected = await manager.installMarketPlugin(invalid.id, { confirm: () => true });
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /不一致|does not match/);
  }
  writeMarketIndex(marketDir, [v1Entry]);
  assert.equal(manager.list().some((item) => item.id === manifest.id), false);
  const approvals = [];
  const confirm = (info) => {
    approvals.push(info);
    return true;
  };
  const installed = await manager.installMarketPlugin(manifest.id, { confirm });
  assert.deepEqual(approvals, [{
    id: manifest.id, publisher: "test", origin: new URL(server.url).origin,
    version: "0.1.0", installedVersion: undefined,
  }]);
  assert.equal(installed.ok, true, installed.error);
  assert.equal(installed.installed, true);
  assert.equal(installed.version, "0.1.0");
  let plugin = manager.list().find((item) => item.id === "test.market-plugin");
  assert.ok(plugin, "plugin is discovered after market install");
  assert.equal(plugin.enabled, true, "fresh market installs are enabled");
  assert.equal(plugin.status, "active");
  assert.equal(plugin.origin, "market");
  assert.deepEqual(plugin.publisher, { id: "test", name: "Test Publisher", url: null });
  assert.deepEqual(plugin.market, { url: server.url, official: false });
  assert.ok(plugin.sidebar.some((item) => item.id === "s"));
  const persistedInstall = JSON.parse(readFileSync(join(stateDir, "plugins.json"), "utf8"));
  assert.equal(persistedInstall.installInfo[manifest.id].origin, "market");
  assert.equal(persistedInstall.installInfo[manifest.id].publisher.name, "Test Publisher");
  const sidebarV1 = await manager.renderSidebar("test.market-plugin", "s", {});
  assert.equal(sidebarV1.ok, true, sidebarV1.error);
  assert.equal(sidebarV1.view.title, "v1");

  // Update the catalog to 0.2.0 and verify the installed plugin updates in place.
  const v2Manifest = { ...manifest, version: "0.2.0" };
  const v2Entry = writeMarketPackage(
    marketDir,
    v2Manifest,
    "export default function activate(ctx) { ctx.sidebar.register({ id: 's', title: 'S', render: () => ({ title: 'v2' }) }); }\n",
  );
  writeMarketIndex(marketDir, [v2Entry]);
  const listed = await manager.listPluginMarket();
  assert.equal(listed.ok, true, listed.error);
  assert.equal(listed.plugins[0].updateAvailable, true);
  assert.equal(listed.plugins[0].installedVersion, "0.1.0");
  assert.equal(listed.plugins[0].version, "0.2.0");

  assert.equal((await manager.updateMarketPlugin(manifest.id)).ok, false);
  assert.equal(manager.list().find((item) => item.id === manifest.id).version, "0.1.0");
  const updated = await manager.updateMarketPlugin(manifest.id, { confirm });
  assert.equal(approvals.length, 2);
  assert.equal(approvals[1].installedVersion, "0.1.0");
  assert.equal(approvals[1].version, "0.2.0");
  assert.equal(updated.ok, true, updated.error);
  assert.equal(updated.updated, true);
  assert.equal(updated.version, "0.2.0");
  plugin = manager.list().find((item) => item.id === "test.market-plugin");
  assert.equal(plugin.version, "0.2.0");
  assert.equal(plugin.enabled, true, "updates preserve enablement");
  assert.equal(plugin.origin, "market");
  assert.equal(plugin.publisher.name, "Test Publisher");
  const sidebarV2 = await manager.renderSidebar("test.market-plugin", "s", {});
  assert.equal(sidebarV2.ok, true, sidebarV2.error);
  assert.equal(sidebarV2.view.title, "v2");

  const latest = await manager.updateMarketPlugin("test.market-plugin");
  assert.equal(latest.ok, true, latest.error);
  assert.equal(latest.updated, false);
  manager.dispose();
});

test("plugin market download reports streamed byte progress before verification", async (t) => {
  const chunks = [Buffer.alloc(256, 1), Buffer.alloc(1024, 2), Buffer.alloc(768, 3)];
  const payload = Buffer.concat(chunks);
  const sha256 = createHash("sha256").update(payload).digest("hex");
  const entry = {
    id: "test.progress",
    download: {
      url: "https://market.invalid/test.progress.tar.gz",
      sha256,
      size: payload.length,
    },
  };
  const fetchImpl = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
      { status: 200, headers: { "content-length": String(payload.length) } },
    );
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-market-progress-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const progress = [];
  const downloaded = await downloadPluginPackage(entry, join(dir, "pkg.tar.gz"), {
    fetchImpl,
    onProgress: (update) => progress.push(update),
  });
  assert.equal(downloaded.sha256, sha256);
  assert.equal(downloaded.bytes, payload.length);
  assert.equal(existsSync(join(dir, "pkg.tar.gz")), true);
  const downloading = progress.filter((item) => item.phase === "downloading");
  assert.ok(downloading.length >= 4, `expected streamed chunks, got ${JSON.stringify(progress)}`);
  assert.deepEqual(
    downloading.map((item) => [item.bytes, item.totalBytes, item.percent]),
    [
      [0, payload.length, 0],
      [256, payload.length, 13],
      [1280, payload.length, 63],
      [2048, payload.length, 100],
    ],
  );
  const verifying = progress.filter((item) => item.phase === "verifying");
  assert.equal(verifying.length, 1);
  assert.deepEqual(
    { bytes: verifying[0].bytes, totalBytes: verifying[0].totalBytes, percent: verifying[0].percent },
    { bytes: payload.length, totalBytes: payload.length, percent: 100 },
  );
});

test("plugin market installs different plugins concurrently and serializes host commits", async (t) => {
  const marketDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-concurrent-"));
  const manifestFor = (id, name) => ({
    id,
    name,
    version: "1.0.0",
    description: `${name} concurrent install`,
    apiVersion: 1,
    engines: { acpRemote: ">=0.1.0-beta.1" },
  });
  const alpha = writeMarketPackage(
    marketDir,
    manifestFor("test.concurrent-alpha", "Alpha"),
    "export default function activate() {}\n",
  );
  const beta = writeMarketPackage(
    marketDir,
    manifestFor("test.concurrent-beta", "Beta"),
    "export default function activate() {}\n",
  );
  writeMarketIndex(marketDir, [alpha, beta]);
  const server = await startMarketServer(marketDir);
  t.after(() => server.close());

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-concurrent-state-"));
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0-beta.1",
    marketUrl: server.url,
    fetchImpl: async (url, options) => {
      if (String(url).endsWith(".tar.gz")) {
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      return fetch(url, options);
    },
  });
  t.after(() => manager.dispose());
  manager.load();
  await manager.waitReady();

  let activeRestarts = 0;
  let maxActiveRestarts = 0;
  const originalRestart = manager.restart.bind(manager);
  manager.restart = async () => {
    activeRestarts += 1;
    maxActiveRestarts = Math.max(maxActiveRestarts, activeRestarts);
    await new Promise((resolve) => setTimeout(resolve, 40));
    try {
      return await originalRestart();
    } finally {
      activeRestarts -= 1;
    }
  };

  const progressAlpha = [];
  const progressBeta = [];
  const [installedAlpha, installedBeta] = await Promise.all([
    manager.installMarketPlugin("test.concurrent-alpha", {
      confirm: () => true,
      onProgress: (update) => progressAlpha.push(update),
    }),
    manager.installMarketPlugin("test.concurrent-beta", {
      confirm: () => true,
      onProgress: (update) => progressBeta.push(update),
    }),
  ]);
  assert.equal(installedAlpha.ok, true, installedAlpha.error);
  assert.equal(installedBeta.ok, true, installedBeta.error);
  assert.equal(maxActiveRestarts, 1, "activation commits must not overlap");
  for (const [id, name, progress] of [
    ["test.concurrent-alpha", "Alpha", progressAlpha],
    ["test.concurrent-beta", "Beta", progressBeta],
  ]) {
    assert.ok(progress.every((item) => item.pluginId === id && item.name === name));
    const phases = new Set(progress.map((item) => item.phase));
    for (const phase of ["confirming", "downloading", "verifying", "extracting", "activating"]) {
      assert.ok(phases.has(phase), `${id} reports ${phase} phase: ${[...phases].join(", ")}`);
    }
    const plugin = manager.list().find((item) => item.id === id);
    assert.equal(plugin?.version, "1.0.0");
    assert.equal(plugin?.status, "active");
  }
});

test("controller keeps persistent plugin market operations for concurrent installs and failures", async (t) => {
  const marketDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-ops-market-"));
  const manifestFor = (id, name) => ({
    id,
    name,
    version: "1.0.0",
    description: `${name} operation tracking`,
    apiVersion: 1,
    engines: { acpRemote: ">=0.1.0-beta.1" },
  });
  const alphaEntry = writeMarketPackage(
    marketDir,
    manifestFor("test.ops-alpha", "Ops Alpha"),
    "export default function activate() {}\n",
  );
  const betaEntry = writeMarketPackage(
    marketDir,
    manifestFor("test.ops-beta", "Ops Beta"),
    "export default function activate() {}\n",
  );
  const brokenEntry = writeMarketPackage(
    marketDir,
    manifestFor("test.ops-broken", "Ops Broken"),
    "export default function activate() {}\n",
  );
  brokenEntry.download.sha256 = "0".repeat(64);
  writeMarketIndex(marketDir, [alphaEntry, betaEntry, brokenEntry]);
  const server = await startMarketServer(marketDir);
  t.after(() => server.close());

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-ops-state-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    pluginMarketUrl: server.url,
    appVersion: "0.1.0-beta.13",
  });
  controller.pluginManager.fetchImpl = async (url, options) => {
    const response = await fetch(url, options);
    if (!String(url).endsWith(".tar.gz")) return response;
    const bytes = Buffer.from(await response.arrayBuffer());
    const half = Math.max(1, Math.floor(bytes.length / 2));
    return new Response(
      new ReadableStream({
        async start(stream) {
          stream.enqueue(bytes.subarray(0, half));
          await new Promise((resolve) => setTimeout(resolve, 120));
          stream.enqueue(bytes.subarray(half));
          stream.close();
        },
      }),
      { status: response.status, headers: response.headers },
    );
  };
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const installAlpha = controller.installPluginFromMarket("test.ops-alpha", { confirm: () => true });
  const installBeta = controller.installPluginFromMarket("test.ops-beta", { confirm: () => true });
  const duplicate = await controller.installPluginFromMarket("test.ops-alpha", {
    confirm: () => true,
  });
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /already being installed or updated|正在安装或更新/);

  await waitFor(() => {
    const operations = controller.getRendererSnapshot().pluginOperations || [];
    return ["test.ops-alpha", "test.ops-beta"].every((pluginId) => {
      const operation = operations.find((entry) => entry.pluginId === pluginId);
      return (
        operation?.status === "running" &&
        operation.phase === "downloading" &&
        typeof operation.percent === "number" &&
        operation.percent > 0
      );
    });
  });
  const running = controller.getRendererSnapshot().pluginOperations;
  const alphaOperation = running.find((entry) => entry.pluginId === "test.ops-alpha");
  assert.equal(alphaOperation.name, "Ops Alpha");
  assert.equal(alphaOperation.kind, "install");
  assert.equal(alphaOperation.totalBytes, alphaEntry.download.size);
  assert.ok(alphaOperation.bytes > 0 && alphaOperation.bytes < alphaEntry.download.size);
  assert.ok(alphaOperation.percent > 0 && alphaOperation.percent < 100);
  const betaOperation = running.find((entry) => entry.pluginId === "test.ops-beta");
  assert.equal(betaOperation.status, "running");

  const [installedAlpha, installedBeta] = await Promise.all([installAlpha, installBeta]);
  assert.equal(installedAlpha.ok, true, installedAlpha.error);
  assert.equal(installedBeta.ok, true, installedBeta.error);
  const afterInstall = controller.getRendererSnapshot().pluginOperations;
  assert.ok(
    afterInstall.some(
      (entry) => entry.pluginId === "test.ops-alpha" && entry.status === "succeeded",
    ),
  );

  const failed = await controller.installPluginFromMarket("test.ops-broken", { confirm: () => true });
  assert.equal(failed.ok, false);
  const failedOperation = controller
    .getRendererSnapshot()
    .pluginOperations.find((entry) => entry.pluginId === "test.ops-broken");
  assert.equal(failedOperation.status, "failed");
  assert.equal(failedOperation.phase, "failed");
  assert.match(failedOperation.error, /SHA-256|校验/);
  // Failed operations stay in full snapshots so reopening settings still shows them.
  assert.ok(
    controller
      .getSnapshot()
      .pluginOperations.some(
        (entry) => entry.pluginId === "test.ops-broken" && entry.status === "failed",
      ),
  );
  assert.deepEqual(controller.dismissPluginOperation("test.ops-broken"), { ok: true });
  assert.equal(
    controller
      .getRendererSnapshot()
      .pluginOperations.some((entry) => entry.pluginId === "test.ops-broken"),
    false,
  );
});

test("plugin market batch update restarts once, skips cancelled plugins, and rolls back activation failures", async (t) => {
  const marketDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-batch-"));
  const ids = ["test.batch-one", "test.batch-two"];
  const manifestFor = (id, version) => ({
    id,
    name: id,
    version,
    description: "batch update test",
    apiVersion: 1,
    engines: { acpRemote: ">=0.1.0-beta.1" },
  });
  const writeBatch = (version, sources = {}) => {
    writeMarketIndex(
      marketDir,
      ids.map((id) =>
        writeMarketPackage(
          marketDir,
          manifestFor(id, version),
          sources[id] || "export default function activate() {}\n",
        ),
      ),
    );
  };
  writeBatch("1.0.0");
  const server = await startMarketServer(marketDir);
  t.after(() => server.close());

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-batch-state-"));
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0-beta.1",
    marketUrl: server.url,
  });
  t.after(() => manager.dispose());
  manager.load();
  await manager.waitReady();
  for (const id of ids) {
    const installed = await manager.installMarketPlugin(id, { confirm: () => true });
    assert.equal(installed.ok, true, installed.error);
  }
  const originalRestart = manager.restart.bind(manager);
  let restarts = 0;
  manager.restart = async () => {
    restarts += 1;
    return originalRestart();
  };

  writeBatch("1.1.0");
  const progress = [];
  const batch = await manager.updateMarketPlugins(ids, {
    confirm: () => true,
    onProgress: (item) => progress.push(item),
  });
  assert.equal(batch.ok, true, batch.error);
  assert.equal(restarts, 1, "the whole batch restarts the plugin host once");
  assert.deepEqual(
    batch.results.map((item) => [item.id, item.ok, item.updated, item.version]),
    [
      ["test.batch-one", true, true, "1.1.0"],
      ["test.batch-two", true, true, "1.1.0"],
    ],
  );
  assert.deepEqual(
    progress.map((item) => [item.current, item.total, item.pluginId]),
    [
      [1, 2, "test.batch-one"],
      [2, 2, "test.batch-two"],
    ],
  );
  for (const id of ids) {
    const plugin = manager.list().find((item) => item.id === id);
    assert.equal(plugin.version, "1.1.0");
    assert.equal(plugin.status, "active");
  }

  // Cancelling an update skips that plugin without an extra host restart.
  writeBatch("1.2.0");
  restarts = 0;
  const cancelled = await manager.updateMarketPlugins(ids, {
    confirm: (info) => info.id === "test.batch-one",
  });
  assert.equal(cancelled.ok, true, cancelled.error);
  assert.equal(restarts, 1);
  assert.equal(cancelled.results[0].ok, true);
  assert.equal(cancelled.results[0].version, "1.2.0");
  assert.equal(cancelled.results[1].ok, false);
  assert.equal(cancelled.results[1].cancelled, true);
  assert.equal(manager.list().find((item) => item.id === "test.batch-one").version, "1.2.0");
  assert.equal(manager.list().find((item) => item.id === "test.batch-two").version, "1.1.0");

  // A plugin that fails activation in the batch is rolled back; the rest stay
  // updated, and one rollback restart commits the restored version.
  writeBatch("1.3.0", {
    "test.batch-two": "export default function activate() { throw new Error('boom'); }\n",
  });
  restarts = 0;
  const rolledBack = await manager.updateMarketPlugins(ids, { confirm: () => true });
  assert.equal(rolledBack.ok, true, rolledBack.error);
  assert.equal(restarts, 2, "one activation restart plus one rollback restart");
  assert.equal(rolledBack.results[0].ok, true);
  assert.equal(rolledBack.results[0].version, "1.3.0");
  assert.equal(rolledBack.results[1].ok, false);
  assert.match(rolledBack.results[1].error || "", /restored|恢复/i);
  assert.equal(manager.list().find((item) => item.id === "test.batch-one").version, "1.3.0");
  const restored = manager.list().find((item) => item.id === "test.batch-two");
  assert.equal(restored.version, "1.1.0");
  assert.equal(restored.status, "active");
});

test("removing an installed plugin deletes its files but keeps plugin data", async (t) => {
  const marketDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-remove-market-"));
  const manifest = {
    id: "test.remove-plugin",
    name: "Remove Plugin",
    version: "1.0.0",
    description: "removal test",
    apiVersion: 1,
    engines: { acpRemote: ">=0.1.0-beta.1" },
  };
  const entry = writeMarketPackage(marketDir, manifest, "export default function activate() {}\n");
  writeMarketIndex(marketDir, [entry]);
  const server = await startMarketServer(marketDir);
  t.after(() => server.close());

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-remove-state-"));
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0-beta.1",
    marketUrl: server.url,
  });
  t.after(async () => {
    const hostExit = waitForChildExit(manager.child);
    manager.dispose();
    await hostExit;
    await cleanupDir(stateDir);
  });
  manager.load();
  await manager.waitReady();

  const installed = await manager.installMarketPlugin(manifest.id, { confirm: () => true });
  assert.equal(installed.ok, true, installed.error);
  const pluginDir = join(manager.userPluginsDir, manifest.id);
  assert.ok(existsSync(pluginDir));
  manager.setStorage(manifest.id, "prefs", { theme: "dark" });
  manager.setSecret(manifest.id, "token", "kept-secret");

  const missingConfirm = await manager.removePlugin(manifest.id);
  assert.equal(missingConfirm.ok, false);
  const cancelled = await manager.removePlugin(manifest.id, { confirm: () => false });
  assert.deepEqual(cancelled, { ok: false, cancelled: true });
  assert.ok(existsSync(pluginDir), "cancelling removal must keep the installed files");

  const confirmations = [];
  const removed = await manager.removePlugin(manifest.id, {
    confirm: (info) => {
      confirmations.push(info);
      return true;
    },
  });
  assert.equal(removed.ok, true, removed.error);
  assert.equal(removed.removed, true);
  assert.equal(removed.pluginId, manifest.id);
  assert.deepEqual(confirmations, [{
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    dir: pluginDir,
  }]);
  assert.equal(existsSync(pluginDir), false);
  assert.equal(manager.list().some((plugin) => plugin.id === manifest.id), false);
  const persisted = JSON.parse(readFileSync(join(stateDir, "plugins.json"), "utf8"));
  assert.equal(Object.hasOwn(persisted.enabled, manifest.id), false);
  assert.equal(Object.hasOwn(persisted.installInfo || {}, manifest.id), false);
  assert.deepEqual(manager.getStorage(manifest.id, "prefs"), { theme: "dark" });
  assert.equal(manager.getSecret(manifest.id, "token"), "kept-secret");

  await manager.reload();
  assert.equal(manager.list().some((plugin) => plugin.id === manifest.id), false);
  const again = await manager.removePlugin(manifest.id, { confirm: () => true });
  assert.equal(again.ok, false);
});

test("session-title plugin renames default conversations but never user-renamed ones", { timeout: 120000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-plugin-home-"));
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
  const { writeMockHarnessPlugin } = await import("./helpers.mjs");
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic" });

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-controller-"));
  writePlugin(
    join(stateDir, "plugins"),
    "test-session-title",
    {
      id: "test.session-title",
      name: "Test Session Title",
      version: "0.1.0",
      apiVersion: 1,
    },
    `
      export default function activate(ctx) {
        ctx.on("message.completed", async (event) => {
          if (!event?.message || event.message.role !== "user") return;
          if (event.conversation?.titleSource !== "default") return;
          const title = String(event.message.text || "").split(/\\r?\\n/)[0].trim().slice(0, 40);
          if (!title) return;
          await ctx.conversations.rename(event.conversation.id, title);
        });
      }
    `,
  );
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    officialPluginsDir,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());
  const enabled = await controller.setPluginEnabled("test.session-title", true);
  assert.equal(enabled.ok, true, enabled.error);

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-plugin-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: workspace,
  });
  assert.equal(created.ok, true, created.error);
  const before = controller.findConversation(created.id);
  assert.equal(before.titleSource, "default");

  const sent = await controller.sendPrompt(created.id, "重构登录流程\n详细说明");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const conv = controller.findConversation(created.id);
    return conv && conv.status === "idle" && conv.title === "重构登录流程" ? conv : null;
  });
  const renamed = controller.findConversation(created.id);
  assert.equal(renamed.titleSource, "plugin:test.session-title");

  // A manual rename becomes user-owned; a later plugin rename is rejected.
  const manual = await controller.renameConversation(created.id, "我的标题");
  assert.equal(manual.ok, true, manual.error);
  assert.equal(controller.findConversation(created.id).titleSource, "manual");
  const blocked = await controller.renameConversationByPlugin("test.session-title", created.id, "插件标题");
  assert.equal(blocked.ok, false);
  assert.equal(controller.findConversation(created.id).title, "我的标题");
});

test("plugin user message events identify only the first user turn", { timeout: 120000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-first-turn-home-"));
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
  const { writeMockHarnessPlugin } = await import("./helpers.mjs");
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic" });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-first-turn-controller-"));
  writePlugin(
    join(stateDir, "plugins"),
    "first-turn",
    {
      id: "test.first-turn",
      name: "Test First Turn",
      version: "0.1.0",
      apiVersion: 1,
    },
    `
      export default function activate(ctx) {
        ctx.on("message.completed", async (event) => {
          if (!event?.message || event.message.role !== "user") return;
          const turns = (await ctx.storage.get("turns")) || [];
          turns.push({ text: event.message.text, firstUserTurn: event.firstUserTurn });
          await ctx.storage.set("turns", turns);
        });
      }
    `,
  );
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    officialPluginsDir,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());
  assert.equal((await controller.setPluginEnabled("test.first-turn", true)).ok, true);
  assert.equal((await controller.connectProfile({ mode: "local" })).ok, true);
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-first-turn-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: workspace,
  });
  assert.equal(created.ok, true, created.error);
  const first = await controller.sendPrompt(created.id, "first message");
  assert.equal(first.ok, true, first.error);
  await waitFor(() => controller.findConversation(created.id).status === "idle");
  const second = await controller.sendPrompt(created.id, "second message");
  assert.equal(second.ok, true, second.error);
  await waitFor(() => controller.findConversation(created.id).status === "idle");
  const turns = await waitFor(async () => {
    const stored = await controller.pluginManager.getStorage("test.first-turn", "turns");
    return Array.isArray(stored) && stored.length === 2 ? stored : null;
  });
  assert.deepEqual(turns, [
    { text: "first message", firstUserTurn: true },
    { text: "second message", firstUserTurn: false },
  ]);
});

test("plugin conversation sync can mark placeholder titles as default for auto-titling", { timeout: 120000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-sync-title-home-"));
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
  const { writeMockHarnessPlugin } = await import("./helpers.mjs");
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic" });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-sync-title-controller-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    officialPluginsDir,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-sync-title-ws-"));
  const sync = (sessions) =>
    controller.handlePluginCall("test.sync", "conversations.sync", {
      harnessId: "mock",
      profileId: "localhost",
      workspace,
      connectionId: "conn",
      sessions,
    });

  const synced = await sync([
    { nativeSessionId: "native-default", title: "项目 · 新会话", titleSource: "default" },
    { nativeSessionId: "native-real", title: "真实标题" },
    { nativeSessionId: "native-placeholder", title: "占位标题" },
  ]);
  assert.equal(synced.ok, true, synced.error);
  const byNative = (id) =>
    controller.state.conversations.find((conv) => conv.nativeSessionId === id);
  assert.equal(byNative("native-default").titleSource, "default");
  assert.equal(byNative("native-real").titleSource, "plugin:test.sync");
  assert.equal(byNative("native-placeholder").titleSource, "plugin:test.sync");

  // An existing plugin placeholder can opt in to default titles, and auto-title
  // plugins can then claim it just like a regular conversation.
  const upgraded = await sync([
    { nativeSessionId: "native-placeholder", title: "占位标题", titleSource: "default" },
  ]);
  assert.equal(upgraded.ok, true, upgraded.error);
  const placeholder = byNative("native-placeholder");
  assert.equal(placeholder.titleSource, "default");
  const claimed = await controller.renameConversationByPlugin(
    "official.session-title",
    placeholder.id,
    "模型生成的标题",
  );
  assert.equal(claimed.ok, true, claimed.error);
  assert.equal(placeholder.titleSource, "plugin:official.session-title");
  assert.equal(placeholder.title, "模型生成的标题");

  // Manual titles stay authoritative even if the plugin keeps sending default.
  const manual = await controller.renameConversation(placeholder.id, "我的标题");
  assert.equal(manual.ok, true, manual.error);
  const again = await sync([
    { nativeSessionId: "native-placeholder", title: "我的标题", titleSource: "default" },
  ]);
  assert.equal(again.ok, true, again.error);
  assert.equal(placeholder.titleSource, "manual");
  assert.equal(placeholder.title, "我的标题");
});

test("plugin model calls use a temporary Harness session and support a model override", { timeout: 120000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-model-home-"));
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
  const { writeMockHarnessPlugin } = await import("./helpers.mjs");
  const officialPluginsDir = writeMockHarnessPlugin({
    scenario: "basic",
    extraArgs: ["--reply-text", "模型标题:{model}"],
  });
  writeMockHarnessPlugin({
    root: officialPluginsDir,
    dirName: "mock-harness-two",
    pluginId: "official.mock-harness-two",
    pluginVersion: "0.0.1",
    pluginName: "Mock Harness Plugin Two",
    id: "mock-two",
    kind: "mock-two",
    name: "Mock ACP Agent Two",
    scenario: "basic",
    extraArgs: ["--reply-text", "二号标题:{model}"],
  });

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-model-controller-"));
  writePlugin(
    join(stateDir, "plugins"),
    "model-title",
    {
      id: "test.model-title",
      name: "Test Model Title",
      version: "0.1.0",
      apiVersion: 1,
    },
    `
      export default function activate(ctx) {
        ctx.on("message.completed", async (event) => {
          if (!event?.message || event.message.role !== "user") return;
          if (event.conversation?.titleSource !== "default") return;
          const result = await ctx.models.complete({
            conversationId: event.conversation.id,
            prompt: "给这条消息生成标题",
          });
          await ctx.storage.set("last", { result });
          if (result?.ok) await ctx.conversations.rename(event.conversation.id, result.text);
        });
      }
    `,
  );
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    officialPluginsDir,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());
  const enabled = await controller.setPluginEnabled("test.model-title", true);
  assert.equal(enabled.ok, true, enabled.error);

  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-model-ws-"));
  const created = await controller.createConversation({
    harnessId: "mock",
    localWorkspace: workspace,
  });
  assert.equal(created.ok, true, created.error);

  const sent = await controller.sendPrompt(created.id, "请帮我检查标题生成");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const conv = controller.findConversation(created.id);
    return conv && conv.status === "idle" && conv.title === "模型标题:mock-model" ? conv : null;
  });
  const titled = controller.findConversation(created.id);
  assert.equal(titled.titleSource, "plugin:test.model-title");
  assert.equal(controller.state.conversations.length, 1, "the temporary model session is not a conversation");
  assert.equal(titled.messages.length, 2, "the model call does not append messages to the conversation");
  const last = await controller.pluginManager.getStorage("test.model-title", "last");
  assert.equal(last.result.ok, true);
  assert.equal(last.result.model.value, "mock-model");
  assert.equal(last.result.warning, undefined);

  const overridden = await controller.handlePluginCall("test.model-title", "models.complete", {
    conversationId: created.id,
    prompt: "给这条消息生成标题",
    model: "mock-model-pro",
  });
  assert.equal(overridden.ok, true, overridden.error);
  assert.equal(overridden.text, "模型标题:mock-model-pro");
  assert.equal(overridden.model.value, "mock-model-pro");
  assert.equal(overridden.model.name, "Mock Model Pro");
  assert.equal(controller.state.conversations.length, 1);

  const unsupported = await controller.handlePluginCall("test.model-title", "models.complete", {
    conversationId: created.id,
    prompt: "给这条消息生成标题",
    model: "other-harness:custom-model",
  });
  assert.equal(unsupported.ok, true, unsupported.error);
  assert.equal(unsupported.text, "模型标题:mock-model");
  assert.equal(unsupported.model.value, "mock-model");
  assert.match(unsupported.warning || "", /不支持模型|does not support model/);
  assert.equal(controller.state.conversations.length, 1);

  const otherHarness = await controller.handlePluginCall("test.model-title", "models.complete", {
    conversationId: created.id,
    prompt: "用另一个 Harness 生成标题",
    harnessId: "mock-two",
    model: "mock-model",
  });
  assert.equal(otherHarness.ok, true, otherHarness.error);
  assert.equal(otherHarness.text, "二号标题:mock-model");
  assert.equal(otherHarness.harnessId, "mock-two");
  assert.equal(otherHarness.harnessKind, "mock-two");
  assert.equal(otherHarness.model.value, "mock-model");
  assert.equal(controller.state.conversations.length, 1);

  const missingHarness = await controller.handlePluginCall(
    "test.model-title",
    "models.complete",
    {
      conversationId: created.id,
      prompt: "不存在的 Harness",
      harnessId: "missing-harness",
    },
  );
  assert.equal(missingHarness.ok, false);
  assert.match(missingHarness.error, /Harness/);
});

test("official session-title plugin generates model titles and exposes model settings", { timeout: 120000 }, async (t) => {
  const pluginSource =
    [
      process.env.ACP_REMOTE_SESSION_TITLE_PLUGIN_DIR,
      join(repoRoot, "..", "acp-remote-extensions", "plugins", "official-session-title"),
    ].find((dir) => dir && existsSync(join(dir, "plugin.json"))) || "";
  if (!existsSync(join(pluginSource, "plugin.json"))) {
    return t.skip("acp-remote-extensions session-title plugin checkout not found");
  }
  const home = mkdtempSync(join(tmpdir(), "acp-remote-official-title-home-"));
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
  const { writeMockHarnessPlugin } = await import("./helpers.mjs");
  const officialPluginsDir = writeMockHarnessPlugin({
    scenario: "basic",
    extraArgs: ["--reply-text", "模型标题:{model}"],
  });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-official-title-controller-"));
  const pluginDir = join(stateDir, "plugins", "official.session-title");
  mkdirSync(pluginDir, { recursive: true });
  cpSync(join(pluginSource, "plugin.json"), join(pluginDir, "plugin.json"));
  cpSync(join(pluginSource, "index.mjs"), join(pluginDir, "index.mjs"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    officialPluginsDir,
    appVersion: "0.1.0-beta.7",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());
  const enabled = await controller.setPluginEnabled("official.session-title", true);
  assert.equal(enabled.ok, true, enabled.error);
  const connected = await controller.connectProfile({ mode: "local" });
  assert.equal(connected.ok, true, connected.error);
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-official-title-ws-"));
  const first = await controller.createConversation({ harnessId: "mock", localWorkspace: workspace });
  assert.equal(first.ok, true, first.error);
  const sent = await controller.sendPrompt(first.id, "请帮我检查标题生成");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const conv = controller.findConversation(first.id);
    return conv && conv.status === "idle" && conv.title === "模型标题:mock-model" ? conv : null;
  });
  assert.equal(controller.findConversation(first.id).titleSource, "plugin:official.session-title");

  const rendered = await controller.renderPluginSettings("official.session-title", "model", {});
  assert.equal(rendered.ok, true, rendered.error);
  const form = rendered.view.sections.find((section) => section.type === "form");
  assert.ok(form, "the plugin exposes a model settings form");
  const harnessSelect = form.fields.find((field) => field.name === "harness");
  assert.ok(harnessSelect, "the plugin exposes a Harness selector");
  assert.ok(harnessSelect.options.some((option) => option.value === "mock"));
  const select = form.fields.find((field) => field.name === "model");
  assert.ok(select.options.some((option) => option.value === "" && option.label.includes("所选 Harness")));
  assert.ok(select.options.some((option) => option.value === "mock-model"));

  const saved = await controller.pluginSettingsAction(
    "official.session-title",
    "model",
    {
      type: "submit",
      id: "save-model",
      values: { harness: "mock", model: "__custom__", customModel: "mock-model-pro" },
    },
    {},
  );
  assert.equal(saved.ok, true, saved.error);
  const second = await controller.createConversation({ harnessId: "mock", localWorkspace: workspace });
  assert.equal(second.ok, true, second.error);
  const sentSecond = await controller.sendPrompt(second.id, "第二条会话");
  assert.equal(sentSecond.ok, true, sentSecond.error);
  await waitFor(() => {
    const conv = controller.findConversation(second.id);
    return conv && conv.status === "idle" && conv.title === "模型标题:mock-model-pro" ? conv : null;
  });
});

test("plugin manager exposes desktop pets and forwards render/action", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugins-pets-"));
  const userDir = join(stateDir, "plugins");
  writePlugin(
    userDir,
    "pets",
    { id: "user.pets", name: "Pets", version: "0.1.0", apiVersion: 1 },
    `
      export default function activate(ctx) {
        ctx.pets.register({
          id: "mochi",
          title: "Mochi",
          description: "测试桌宠",
          render: (input) => ({
            title: "Mochi",
            emoji: "🐱",
            speech: "render:" + JSON.stringify(input),
            actions: [{ id: "pat", label: "摸摸" }, { id: "feed", label: "喂食" }],
          }),
          action: async (action, input) => ({ ok: true, echo: { action, input } }),
        });
        ctx.pets.register({
          id: "silent",
          render: () => ({ hidden: false }),
          action: async () => {},
        });
        ctx.pets.register({
          id: "ghost",
          render: () => ({ hidden: true }),
        });
        const off = ctx.pets.register({ id: "temp", render: () => ({}) });
        off();
      }
    `,
  );
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0",
  });
  manager.load();
  await manager.waitReady();
  assert.deepEqual(
    manager.list().find((item) => item.id === "user.pets").pets,
    [],
    "disabled plugins have no pet metadata",
  );

  const enabled = await manager.setEnabled("user.pets", true);
  assert.equal(enabled.ok, true, enabled.error);
  const plugin = manager.list().find((item) => item.id === "user.pets");
  assert.equal(plugin.status, "active");
  assert.deepEqual(
    plugin.pets,
    [
      { id: "mochi", title: "Mochi", description: "测试桌宠" },
      { id: "silent", title: "silent", description: "" },
      { id: "ghost", title: "ghost", description: "" },
    ],
    "registered pets appear in plugin metadata; unregistered and duplicate entries do not",
  );

  const view = await manager.renderPet("user.pets", "mochi", {});
  assert.equal(view.ok, true, view.error);
  assert.equal(view.view.title, "Mochi");
  assert.equal(view.view.emoji, "🐱");
  assert.equal(view.view.speech, "render:{}");
  assert.deepEqual(view.view.actions, [
    { id: "pat", label: "摸摸" },
    { id: "feed", label: "喂食" },
  ]);

  const viewWithInput = await manager.renderPet("user.pets", "mochi", { foo: "bar" });
  assert.equal(viewWithInput.ok, true, viewWithInput.error);
  assert.equal(viewWithInput.view.speech, 'render:{"foo":"bar"}');

  const ghostView = await manager.renderPet("user.pets", "ghost", {});
  assert.equal(ghostView.ok, true, ghostView.error);
  assert.deepEqual(ghostView.view, { hidden: true });

  const buttonAction = await manager.petAction(
    "user.pets",
    "mochi",
    { type: "action", id: "pat" },
    {},
  );
  assert.equal(buttonAction.ok, true, buttonAction.error);
  assert.deepEqual(buttonAction.echo, {
    action: { type: "action", id: "pat" },
    input: {},
  });

  const petClick = await manager.petAction(
    "user.pets",
    "mochi",
    { type: "pet", id: "pet" },
    {},
  );
  assert.equal(petClick.ok, true, petClick.error);
  assert.deepEqual(petClick.echo, {
    action: { type: "pet", id: "pet" },
    input: {},
  });

  // Optional actions that return nothing are tolerated.
  const silentAction = await manager.petAction(
    "user.pets",
    "silent",
    { type: "pet", id: "pet" },
    {},
  );
  assert.deepEqual(silentAction, { ok: true });

  const unsupported = await manager.petAction(
    "user.pets",
    "ghost",
    { type: "pet", id: "pet" },
    {},
  );
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.error, /桌宠/);

  const missingPet = await manager.renderPet("user.pets", "nope", {});
  assert.equal(missingPet.ok, false);
  assert.match(missingPet.error, /桌宠不存在/);

  const missingPlugin = await manager.renderPet("user.unknown", "mochi", {});
  assert.equal(missingPlugin.ok, false);
  assert.match(missingPlugin.error, /插件不存在/);

  const disabled = await manager.setEnabled("user.pets", false);
  assert.equal(disabled.ok, true, disabled.error);
  const afterDisable = manager.list().find((item) => item.id === "user.pets");
  assert.deepEqual(afterDisable.pets, [], "disabling a plugin clears its pet metadata");
  const afterDisableRender = await manager.renderPet("user.pets", "mochi", {});
  assert.equal(afterDisableRender.ok, false);
  assert.match(afterDisableRender.error, /未启用/);
  manager.dispose();
});

test("invalid desktop pet contributions fail activation and the per-plugin cap holds", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugins-pets-invalid-"));
  const userDir = join(stateDir, "plugins");
  writePlugin(
    userDir,
    "dup-pet",
    { id: "user.dup-pet", name: "Duplicate pet", version: "0.1.0", apiVersion: 1 },
    `
      export default function activate(ctx) {
        ctx.pets.register({ id: "same", render: () => ({ emoji: "🐱" }) });
        ctx.pets.register({ id: "same", render: () => ({ emoji: "🐶" }) });
      }
    `,
  );
  writePlugin(
    userDir,
    "nine-pets",
    { id: "user.nine-pets", name: "Too many pets", version: "0.1.0", apiVersion: 1 },
    `
      export default function activate(ctx) {
        for (let index = 0; index < 9; index += 1) {
          ctx.pets.register({ id: "pet-" + index, render: () => ({}) });
        }
      }
    `,
  );
  writePlugin(
    userDir,
    "eight-pets",
    { id: "user.eight-pets", name: "Max pets", version: "0.1.0", apiVersion: 1 },
    `
      export default function activate(ctx) {
        for (let index = 0; index < 8; index += 1) {
          ctx.pets.register({ id: "pet-" + index, render: () => ({}) });
        }
      }
    `,
  );
  writePlugin(
    userDir,
    "no-render-pet",
    { id: "user.no-render-pet", name: "No render", version: "0.1.0", apiVersion: 1 },
    `
      export default function activate(ctx) {
        ctx.pets.register({ id: "broken" });
      }
    `,
  );
  const manager = new PluginManager({
    stateDir,
    hostScriptPath,
    appVersion: "0.1.0",
  });
  manager.load();
  await manager.waitReady();

  const eight = await manager.setEnabled("user.eight-pets", true);
  assert.equal(eight.ok, true, eight.error);
  const eightPlugin = manager.list().find((item) => item.id === "user.eight-pets");
  assert.equal(eightPlugin.status, "active");
  assert.equal(eightPlugin.pets.length, 8);
  assert.deepEqual(
    eightPlugin.pets.map((pet) => pet.id),
    ["pet-0", "pet-1", "pet-2", "pet-3", "pet-4", "pet-5", "pet-6", "pet-7"],
  );

  const nine = await manager.setEnabled("user.nine-pets", true);
  assert.equal(nine.ok, true, nine.error);
  const ninePlugin = manager.list().find((item) => item.id === "user.nine-pets");
  assert.equal(ninePlugin.status, "failed");
  assert.match(ninePlugin.error, /桌宠/);
  assert.deepEqual(ninePlugin.pets, []);

  const dup = await manager.setEnabled("user.dup-pet", true);
  assert.equal(dup.ok, true, dup.error);
  const dupPlugin = manager.list().find((item) => item.id === "user.dup-pet");
  assert.equal(dupPlugin.status, "failed");
  assert.match(dupPlugin.error, /桌宠 id 重复/);
  assert.deepEqual(dupPlugin.pets, []);

  const noRender = await manager.setEnabled("user.no-render-pet", true);
  assert.equal(noRender.ok, true, noRender.error);
  const noRenderPlugin = manager.list().find((item) => item.id === "user.no-render-pet");
  assert.equal(noRenderPlugin.status, "failed");
  assert.match(noRenderPlugin.error, /render/);
  assert.deepEqual(noRenderPlugin.pets, []);
  manager.dispose();
});

test("controller proxies desktop pet render/action and exposes pets in snapshots", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-controller-pets-"));
  writePlugin(
    join(stateDir, "plugins"),
    "controller-pets",
    { id: "user.pet-controller", name: "Controller pet", version: "0.1.0", apiVersion: 1 },
    `
      export default function activate(ctx) {
        ctx.pets.register({
          id: "mochi",
          title: "Mochi",
          description: "控制器代理测试",
          render: () => ({ title: "Mochi", emoji: "🐱", speech: "hi" }),
          action: async (action) => ({ ok: true, seen: action }),
        });
      }
    `,
  );
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const enabled = await controller.setPluginEnabled("user.pet-controller", true);
  assert.equal(enabled.ok, true, enabled.error);

  const rendererSnapshot = controller.getRendererSnapshot();
  const rendererPlugin = rendererSnapshot.plugins.find((item) => item.id === "user.pet-controller");
  assert.deepEqual(rendererPlugin.pets, [
    { id: "mochi", title: "Mochi", description: "控制器代理测试" },
  ]);
  const fullSnapshot = controller.getSnapshot();
  assert.deepEqual(
    fullSnapshot.plugins.find((item) => item.id === "user.pet-controller").pets,
    rendererPlugin.pets,
  );

  const view = await controller.renderPluginPet("user.pet-controller", "mochi", {});
  assert.equal(view.ok, true, view.error);
  assert.equal(view.view.emoji, "🐱");
  assert.equal(view.view.speech, "hi");

  const action = await controller.pluginPetAction(
    "user.pet-controller",
    "mochi",
    { type: "action", id: "pat" },
    {},
  );
  assert.deepEqual(action, { ok: true, seen: { type: "action", id: "pat" } });
  // Controller also exposes the PluginManager-style names.
  const aliasView = await controller.renderPet("user.pet-controller", "mochi", {});
  assert.equal(aliasView.ok, true, aliasView.error);
  assert.equal(aliasView.view.speech, "hi");
  const aliasAction = await controller.petAction(
    "user.pet-controller",
    "mochi",
    { type: "pet", id: "pet" },
    {},
  );
  assert.deepEqual(aliasAction, { ok: true, seen: { type: "pet", id: "pet" } });

  const disabled = await controller.setPluginEnabled("user.pet-controller", false);
  assert.equal(disabled.ok, true, disabled.error);
  assert.deepEqual(
    controller.getRendererSnapshot().plugins.find((item) => item.id === "user.pet-controller").pets,
    [],
  );
});

test("pet IPC payloads validate petId, action and bounded input", () => {
  assert.deepEqual(
    validatePluginViewPayload({ pluginId: "user.pets", petId: "mochi", input: { a: 1 } }, "pet"),
    { pluginId: "user.pets", petId: "mochi", input: { a: 1 } },
  );
  assert.deepEqual(validatePluginViewPayload({ pluginId: "user.pets", petId: "mochi" }, "pet"), {
    pluginId: "user.pets",
    petId: "mochi",
    input: undefined,
  });
  assert.deepEqual(
    validatePluginActionPayload(
      { pluginId: "user.pets", petId: "mochi", action: { type: "pet", id: "pet" }, input: {} },
      { kind: "pet" },
    ),
    {
      pluginId: "user.pets",
      petId: "mochi",
      action: { type: "pet", id: "pet" },
      input: {},
    },
  );

  // A panel id alone is not a pet id.
  assert.throws(
    () => validatePluginViewPayload({ pluginId: "user.pets", panelId: "mochi" }, "pet"),
    /桌宠 ID/,
  );
  assert.throws(
    () => validatePluginViewPayload({ pluginId: "user.pets", petId: "" }, "pet"),
    /不能为空/,
  );
  assert.throws(
    () => validatePluginViewPayload({ petId: "mochi" }, "pet"),
    /插件 ID/,
  );
  assert.throws(
    () =>
      validatePluginActionPayload(
        { pluginId: "user.pets", petId: "mochi", action: "pat" },
        { kind: "pet" },
      ),
    /无效的参数：action/,
  );
  assert.throws(
    () =>
      validatePluginViewPayload(
        { pluginId: "user.pets", petId: "mochi", input: "nope" },
        "pet",
      ),
    /无效的参数：input/,
  );
  assert.throws(
    () =>
      validatePluginViewPayload(
        { pluginId: "user.pets", petId: "mochi", input: { blob: "x".repeat(300_000) } },
        "pet",
      ),
    /参数过大：input/,
  );
  assert.throws(
    () => validatePluginViewPayload({ pluginId: "user.pets", petId: "mochi" }, "bogus"),
    /未知的插件页面类型/,
  );
});
