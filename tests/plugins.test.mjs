import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PluginManager,
  compareSemver,
  parseSemver,
  satisfiesVersion,
  validatePluginManifest,
} from "../electron/lib/plugins.mjs";
import { Controller } from "../electron/lib/controller.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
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

function writePlugin(root, dirName, manifest, source) {
  const dir = join(root, dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plugin.json"), JSON.stringify({ ...manifest, main: manifest.main || "index.mjs" }, null, 2));
  writeFileSync(join(dir, "index.mjs"), source || "export default function activate() {}\n");
  return dir;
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

test("plugin manager discovers official and user plugins and persists enablement", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugins-state-"));
  const userDir = join(stateDir, "plugins");
  writePlugin(userDir, "hello", {
    id: "user.hello",
    name: "Hello",
    version: "0.1.0",
    apiVersion: 1,
  });
  const manager = new PluginManager({
    stateDir,
    officialPluginsDir: officialDir,
    hostScriptPath,
    appVersion: "0.1.0",
  });
  manager.load();
  await manager.waitReady();
  const list = manager.list();
  const official = list.find((p) => p.id === "official.session-title");
  const user = list.find((p) => p.id === "user.hello");
  assert.equal(official.enabled, true);
  assert.equal(official.status, "active");
  assert.equal(user.enabled, false);
  assert.equal(user.status, "disabled");

  const enabled = await manager.setEnabled("user.hello", true);
  assert.equal(enabled.ok, true, enabled.error);
  assert.equal(manager.list().find((p) => p.id === "user.hello").status, "active");
  const persisted = JSON.parse(readFileSync(join(stateDir, "plugins.json"), "utf8"));
  assert.equal(persisted.enabled["user.hello"], true);

  manager.dispose();

  const again = new PluginManager({
    stateDir,
    officialPluginsDir: officialDir,
    hostScriptPath,
    appVersion: "0.1.0",
  });
  again.load();
  await again.waitReady();
  assert.equal(again.list().find((p) => p.id === "user.hello").enabled, true);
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
    officialPluginsDir: null,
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
  const { writeMockHarness } = await import("./helpers.mjs");
  writeMockHarness(home, { scenario: "basic" });

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-plugin-controller-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    officialPluginsDir: officialDir,
    pluginHostScriptPath: hostScriptPath,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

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
  assert.equal(renamed.titleSource, "plugin:official.session-title");

  // A manual rename becomes user-owned; a later plugin rename is rejected.
  const manual = await controller.renameConversation(created.id, "我的标题");
  assert.equal(manual.ok, true, manual.error);
  assert.equal(controller.findConversation(created.id).titleSource, "manual");
  const blocked = await controller.renameConversationByPlugin("official.session-title", created.id, "插件标题");
  assert.equal(blocked.ok, false);
  assert.equal(controller.findConversation(created.id).title, "我的标题");
});

test("quota-commons plugin logs in and renders the member quota summary", async (t) => {
  const { createServer } = await import("node:http");
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-quota-state-"));
  const requests = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization || "" });
      const json = (status, payload) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (req.method === "POST" && req.url === "/user/login") {
        const parsed = JSON.parse(body || "{}");
        if (parsed.username === "alice" && parsed.password === "pw123") {
          json(200, {
            session: {
              token: "tok-alice",
              expires_at: new Date(Date.now() + 3600_000).toISOString(),
              user: { username: "alice" },
            },
          });
        } else {
          json(401, { error: "invalid_credentials", message: "invalid credentials" });
        }
        return;
      }
      if (req.method === "GET" && req.url.startsWith("/api/member/summary")) {
        if (req.headers.authorization !== "Bearer tok-alice") {
          json(401, { error: "unauthorized" });
          return;
        }
        json(200, {
          generated_at: new Date().toISOString(),
          range: { key: "today", label: "今日" },
          global: {
            cost: 123.45,
            requests: 678,
            tokens: { total: 9000, input: 6000, output: 3000 },
            active_users: 2,
          },
          own: { cost: 1.5, requests: 3, tokens: { total: 100 }, quota: 1.5 },
          channels: [
            {
              key: "deepseek",
              label: "DeepSeek",
              own: { cost: 1.5 },
              global: { cost: 123.45 },
              limits: {
                blocked: false,
                windows: [
                  {
                    label: "今日",
                    limit_cny: 10,
                    used_cny: 2.5,
                    remaining_cny: 7.5,
                    used_ratio: 0.25,
                    reset_at: "2026-12-27T00:00:00+08:00",
                  },
                ],
              },
              balances: [{ group: "DeepSeek", currency: "CNY", balance: 50, accounts: 1 }],
              subscription: [],
            },
          ],
          models: [
            {
              provider: "DeepSeek",
              name: "deepseek-chat",
              cost: 1.5,
              requests: 3,
              tokens: { total: 100 },
            },
          ],
        });
        return;
      }
      json(404, { error: "not_found" });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const codec = {
    encrypt: (text) => Buffer.from(text, "utf8").toString("base64"),
    decrypt: (text) => Buffer.from(text, "base64").toString("utf8"),
  };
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

  const plugin = controller.getSnapshot().plugins.find((item) => item.id === "official.quota-commons");
  assert.ok(plugin, "quota plugin is discovered");
  assert.equal(plugin.status, "active");
  assert.ok(plugin.panels.some((panel) => panel.id === "quota"), "quota panel is registered");

  const initial = await controller.renderPluginPanel("official.quota-commons", "quota", {});
  assert.equal(initial.ok, true, initial.error);
  assert.ok(
    JSON.stringify(initial.view).includes("登录凭据"),
    "the initial view asks for credentials",
  );

  const saved = await controller.pluginPanelAction(
    "official.quota-commons",
    "quota",
    {
      type: "submit",
      id: "credentials",
      values: { baseUrl, username: "alice", password: "pw123" },
    },
    {},
  );
  assert.equal(saved.ok, true, saved.error);

  const rendered = await controller.renderPluginPanel("official.quota-commons", "quota", { range: "7d" });
  assert.equal(rendered.ok, true, rendered.error);
  const viewText = JSON.stringify(rendered.view);
  assert.ok(viewText.includes("¥123.45"), "global cost is rendered");
  assert.ok(viewText.includes("DeepSeek / deepseek-chat"), "model usage table is rendered");
  assert.ok(viewText.includes("个人限额"), "personal limit bars are rendered");
  assert.ok(viewText.includes("剩余 ¥7.50"), "remaining personal limit is rendered");
  assert.ok(viewText.includes("¥50.00"), "channel balance is rendered");
  assert.ok(
    requests.some((item) => item.url.includes("range=7d")),
    "the selected range is sent to the gateway",
  );
  assert.ok(!viewText.includes("pw123"), "the password never appears in the view model");

  const secretsRaw = readFileSync(join(stateDir, "plugin-secrets.json"), "utf8");
  assert.ok(!secretsRaw.includes("pw123"), "the password is encrypted at rest");
  assert.ok(!secretsRaw.includes("tok-alice"), "session tokens are not persisted");
});
