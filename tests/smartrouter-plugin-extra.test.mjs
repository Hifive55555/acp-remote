import test from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startFakeSmartRouter, TEST_HOST_PUBLIC_KEY } from "./smartrouter-fake.mjs";
import { Controller } from "../electron/lib/controller.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");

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

const pluginDir = resolvePluginDir();
const pluginModules = pluginDir
  ? { client: await import(pathToFileURL(join(pluginDir, "client.mjs")).href) }
  : null;
const { parseTicket } = pluginModules?.client ?? {};

const codec = {
  encrypt: (text) => Buffer.from(text, "utf8").toString("base64"),
  decrypt: (text) => Buffer.from(text, "base64").toString("utf8"),
};

async function waitFor(fn, { timeoutMs = 30000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

const ENV_KEYS = [
  "HOME",
  "USERPROFILE",
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "ACP_SMARTROUTER_INSECURE",
  "ACP_SMARTROUTER_CLIENT_DIR",
  "ACP_SMARTROUTER_ACCESS_DIR",
  "ACP_SMARTROUTER_WORKSPACE",
  "XDG_CONFIG_HOME",
];

/** Isolate HOME/config so tests never read or write the developer's real files. */
function isolateEnv(t) {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-sr-extra-home-"));
  const previous = {};
  for (const key of ENV_KEYS) previous[key] = process.env[key];
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.ACP_SMARTROUTER_INSECURE = "1";
  process.env.XDG_CONFIG_HOME = join(home, ".config");
  delete process.env.SSH_AUTH_SOCK;
  delete process.env.SSH_AGENT_PID;
  delete process.env.ACP_SMARTROUTER_CLIENT_DIR;
  delete process.env.ACP_SMARTROUTER_ACCESS_DIR;
  delete process.env.ACP_SMARTROUTER_WORKSPACE;
  t.after(() => {
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  return home;
}

function canRunLocalRemoteControl() {
  if (process.platform !== "linux" || !process.getuid()) return false;
  return (
    spawnSync(
      "/bin/sh",
      [
        "-c",
        "PATH=$PATH:/usr/sbin:/sbin; command -v sshd && command -v ssh-keygen && (command -v bwrap || test -x /run/current-system/sw/bin/appimage-run)",
      ],
      { stdio: "ignore" },
    ).status === 0
  );
}

async function startController(t, home, statePrefix = "extra") {
  const stateDir = mkdtempSync(join(tmpdir(), `acp-remote-sr-${statePrefix}-state-`));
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
  const enabled = await controller.setPluginEnabled("official.smartrouter", true);
  assert.equal(enabled.ok, true, enabled.error);
  return { controller, stateDir, home };
}

async function saveTicket(controller, ticket) {
  return controller.pluginSettingsAction(
    "official.smartrouter",
    "config",
    { type: "submit", id: "config", values: { ticket } },
    {},
  );
}

/** Decode the plugin's secret scope so tests can assert stored/deleted keys. */
function pluginSecrets(stateDir) {
  const raw = JSON.parse(readFileSync(join(stateDir, "plugin-secrets.json"), "utf8"));
  const scope = raw?.values?.["official.smartrouter"] || {};
  const out = {};
  for (const [key, entry] of Object.entries(scope)) {
    try {
      out[key] = entry.enc === "safeStorage" ? codec.decrypt(entry.value) : entry.value;
    } catch {
      out[key] = null;
    }
  }
  return out;
}

test("SmartRouter sidebar follows the selected conversation harness and uses the unified creation source", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const home = isolateEnv(t);
  const first = await startFakeSmartRouter({ keyName: "first-gw", secret: "A".repeat(43) });
  const second = await startFakeSmartRouter({ keyName: "second-gw", secret: "B".repeat(43) });
  t.after(() => first.close());
  t.after(() => second.close());
  const workspaceFirst = mkdtempSync(join(tmpdir(), "acp-remote-sr-extra-ws-first-"));
  const workspaceSecond = mkdtempSync(join(tmpdir(), "acp-remote-sr-extra-ws-second-"));
  const projectFirst = { projectId: "p-first", path: "/srv/first", displayName: "alpha", sessions: [], localFolder: workspaceFirst };
  first.projects.push(projectFirst);
  first.makeSession(projectFirst, "claude", "sess-first-1", "服务器一会话", []);
  const projectSecond = { projectId: "p-second", path: "/srv/second", displayName: "beta", sessions: [], localFolder: workspaceSecond };
  second.projects.push(projectSecond);
  second.makeSession(projectSecond, "codex", "sess-second-1", "服务器二会话", []);

  const { controller } = await startController(t, home, "sidebar");
  assert.equal((await saveTicket(controller, first.ticket)).ok, true);
  assert.equal((await saveTicket(controller, second.ticket)).ok, true);
  const firstId = parseTicket(first.ticket, { allowInsecure: true }).id;
  const secondId = parseTicket(second.ticket, { allowInsecure: true }).id;
  const firstHarness = { id: `smartrouter-${firstId}`, kind: `smartrouter-${firstId}`, label: "SmartRouter · 0.10.0" };

  // No selected SmartRouter conversation: the card and quota panel follow the
  // connection bar's active connection (the second one saved).
  const activeSidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(activeSidebar.ok, true, activeSidebar.error);
  assert.ok(activeSidebar.view.subtitle.includes("second-gw"));
  const activeQuota = await controller.renderPluginPanel("official.smartrouter", "smartrouter", {});
  assert.equal(activeQuota.ok, true, activeQuota.error);
  assert.ok(activeQuota.view.description.includes(second.origin));

  // Selecting a conversation from the first connection switches the sidebar
  // card, quota panel and quota refresh to that connection.
  const selectedSidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {
    context: { selectedHarness: firstHarness },
  });
  assert.equal(selectedSidebar.ok, true, selectedSidebar.error);
  assert.ok(selectedSidebar.view.subtitle.includes("first-gw"), "sidebar card follows the selected harness");
  assert.equal(selectedSidebar.view.accent, "#c96442");
  const details = selectedSidebar.view.headerActions?.find((action) => action.id === "details");
  assert.deepEqual(details, { id: "details", label: "额度详情", icon: "info", openPanel: "smartrouter" });
  assert.deepEqual(
    selectedSidebar.view.headerActions?.find((action) => action.id === "configure"),
    { id: "configure", label: "配置", icon: "settings", openSettings: true },
    "configuration is a header gear, not a bottom action",
  );
  assert.equal(selectedSidebar.view.actions, undefined, "the sidebar has no bottom actions");
  const selectedQuota = await controller.renderPluginPanel("official.smartrouter", "smartrouter", {});
  assert.ok(selectedQuota.view.description.includes(first.origin), "quota panel follows the selected connection");
  const refreshedQuota = await controller.pluginPanelAction(
    "official.smartrouter",
    "smartrouter",
    { type: "submit", id: "quota", values: {} },
    {},
  );
  assert.equal(refreshedQuota.ok, true, refreshedQuota.error);
  assert.equal(first.quotaRefreshCount(), 1, "refreshing quota targets the selected connection");
  assert.equal(second.quotaRefreshCount(), 0);
  const barsQuota = await controller.renderPluginPanel("official.smartrouter", "smartrouter", {});
  assert.ok(barsQuota.view.sections.some((section) => section.type === "bars"));
  const selectedNewSession = await controller.renderPluginPanel("official.smartrouter", "new-session", {});
  assert.equal(selectedNewSession.ok, true, selectedNewSession.error);
  assert.ok(
    selectedNewSession.view.description.includes(second.origin),
    "the New Conversation source defaults to the connection bar's active connection",
  );
  const connectionField = selectedNewSession.view.fields.find(
    (field) => field.type === "select" && field.name === "connection",
  );
  assert.equal(
    connectionField?.value,
    secondId,
    "multi-connection users can switch the SmartRouter connection inside the source",
  );
  const selectedProjects = await controller.renderPluginSettings("official.smartrouter", "projects", {});
  assert.equal(selectedProjects.ok, true, selectedProjects.error);
  assert.ok(
    selectedProjects.view.description.includes(first.origin),
    "the projects settings page targets the selected connection",
  );
  const panelCreated = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    {
      type: "submit",
      id: "create",
      values: { connection: secondId, provider: "claude", project: "p-second" },
    },
    { values: { connection: secondId, provider: "claude", project: "p-second" } },
  );
  assert.equal(panelCreated.ok, true, panelCreated.error);
  assert.ok(panelCreated.conversationId);
  assert.equal(
    second.requests.filter((request) => request.method === "POST" && request.path === "/v1/sessions").length,
    1,
    "submitting the selected project creates the session on the chosen connection",
  );
  assert.equal(
    first.requests.some((request) => request.method === "POST" && request.path === "/v1/sessions"),
    false,
  );

  // A selected conversation using another harness falls back to the active connection.
  const otherSidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {
    context: { selectedHarness: { id: "dsh", kind: "dsh", label: "DSH" } },
  });
  assert.equal(otherSidebar.ok, true, otherSidebar.error);
  assert.ok(otherSidebar.view.subtitle.includes("second-gw"), "non-SmartRouter harness falls back to active");
  assert.ok(
    (await controller.renderPluginPanel("official.smartrouter", "smartrouter", {})).view.description.includes(second.origin),
  );

  // The sidebar no longer offers a direct-create action; SmartRouter sessions
  // are created through the unified New Conversation source (the panel below).
  const direct = await controller.pluginSidebarAction(
    "official.smartrouter",
    "smartrouter",
    { type: "action", id: "new-session" },
    {},
  );
  assert.equal(direct.ok, false, "the sidebar does not expose direct session creation");
});

test("SmartRouter new-session form and projects settings create projects and bind folders", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const home = isolateEnv(t);
  const gateway = await startFakeSmartRouter({ keyName: "test-gw", secret: "C".repeat(43) });
  t.after(() => gateway.close());
  const workspaceB = mkdtempSync(join(tmpdir(), "acp-remote-sr-extra-b-"));
  const workspaceC = mkdtempSync(join(tmpdir(), "acp-remote-sr-extra-c-"));
  const gatewayFolder = "D:\\work\\alpha";
  const projectAlpha = { projectId: "p-alpha", path: "/srv/projects/alpha", displayName: "alpha", sessions: [], localFolder: gatewayFolder };
  const projectBeta = { projectId: "p-beta", path: "/srv/projects/beta", displayName: "beta", sessions: [], localFolder: null };
  gateway.projects.push(projectAlpha, projectBeta);
  gateway.makeSession(projectAlpha, "claude", "sess-alpha-1", "alpha 会话", []);

  const { controller, stateDir } = await startController(t, home, "projects");
  const ticketId = parseTicket(gateway.ticket, { allowInsecure: true }).id;
  const pluginInfo = controller.getSnapshot().plugins.find((item) => item.id === "official.smartrouter");
  assert.match(pluginInfo.version, /^0\.10\.\d+$/);
  assert.ok(pluginInfo.panels.some((panel) => panel.id === "smartrouter"));
  assert.ok(
    pluginInfo.panels.some(
      (panel) =>
        panel.id === "new-session" &&
        panel.title === "SmartRouter" &&
        panel.newConversation === true &&
        panel.form === true,
    ),
    "SmartRouter registers its creation form as a New Conversation source",
  );
  assert.ok(pluginInfo.settings.some((item) => item.id === "config"));
  assert.ok(pluginInfo.settings.some((item) => item.id === "projects" && item.title === "项目"));

  // No saved connection yet: the panel explains how to add a Key.
  const emptyPanel = await controller.renderPluginPanel("official.smartrouter", "new-session", {});
  assert.equal(emptyPanel.ok, true, emptyPanel.error);
  assert.ok(JSON.stringify(emptyPanel.view).includes("还没有 SmartRouter 连接"));

  const saved = await saveTicket(controller, gateway.ticket);
  assert.equal(saved.ok, true, saved.error);
  const syncedAlpha = controller
    .getSnapshot()
    .conversations.find((conversation) => conversation.nativeSessionId === "sess-alpha-1");
  assert.equal(syncedAlpha?.harnessLabel, "SmartRouter · " + pluginInfo.version, "contributed harness reports the plugin version");

  const panel = await controller.renderPluginPanel("official.smartrouter", "new-session", {});
  assert.equal(panel.ok, true, panel.error);
  assert.equal(panel.view.title, undefined, "the shared New Conversation dialog owns the title");
  assert.ok(panel.view.description.includes(gateway.origin));
  assert.equal(
    panel.view.fields.find((field) => field.name === "connection"),
    undefined,
    "a single saved connection does not need a connection selector",
  );
  const providerField = panel.view.fields.find(
    (field) => field.name === "provider" && field.type === "select",
  );
  assert.ok(providerField);
  assert.equal(providerField.value, "claude", "defaults to the first ready provider");
  const providerLabels = providerField.options.map((option) => option.label);
  assert.ok(providerLabels.some((label) => label.includes("Claude Code")));
  assert.ok(providerLabels.some((label) => label.includes("Codex")));
  assert.ok(
    providerLabels.some(
      (label) =>
        label.includes("Antigravity") &&
        label.includes("未就绪") &&
        label.includes("服务器上没有安装 Antigravity"),
    ),
    "unready providers are marked with their reason",
  );
  assert.equal(
    providerField.options.find((option) => option.value === "agy")?.disabled,
    true,
    "unready providers cannot be selected",
  );
  const projectField = panel.view.fields.find(
    (field) => field.name === "project" && field.type === "radio",
  );
  assert.ok(projectField);
  assert.equal(projectField.value, "p-alpha", "defaults to the first project");
  const alphaItem = projectField.options.find((option) => option.value === "p-alpha");
  assert.ok(alphaItem);
  assert.ok(alphaItem.description.includes("/srv/projects/alpha"), "project option shows the server path");
  assert.ok(alphaItem.meta.includes(gatewayFolder), "project list shows the bound local folder");
  assert.equal(alphaItem.action, undefined, "projects no longer create sessions on click");
  const betaItem = projectField.options.find((option) => option.value === "p-beta");
  assert.ok(betaItem.meta.includes("未绑定"));
  assert.equal(
    panel.view.fields.some((field) => field.name === "name" || field.name === "folder"),
    false,
    "new-project fields appear only after selecting the new-project option",
  );
  assert.equal(panel.view.submit?.id, "create");
  assert.equal(panel.view.submit?.disabled, false);
  const newProjectForm = await controller.renderPluginPanel("official.smartrouter", "new-session", {
    values: { project: "__new__" },
  });
  const newProjectName = newProjectForm.view.fields.find((field) => field.name === "name");
  const newProjectFolder = newProjectForm.view.fields.find((field) => field.name === "folder");
  assert.equal(newProjectName?.required, true);
  assert.equal(newProjectFolder?.type, "directory");
  assert.equal(newProjectFolder?.required, undefined);
  assert.equal(newProjectForm.view.submit?.label, "创建项目并新建会话");

  // Selecting a provider and submitting the selected project opens a session.
  const codexPanel = await controller.renderPluginPanel("official.smartrouter", "new-session", {
    values: { provider: "codex" },
  });
  assert.equal(
    codexPanel.view.fields.find((field) => field.name === "provider")?.value,
    "codex",
  );
  const createdViaProject = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    {
      type: "submit",
      id: "create",
      values: { provider: "codex", project: "p-alpha" },
    },
    { values: { provider: "codex", project: "p-alpha" } },
  );
  assert.equal(createdViaProject.ok, true, createdViaProject.error);
  assert.ok(createdViaProject.conversationId);
  assert.match(createdViaProject.sessionId, /^sess-/);
  const createSessionRequest = gateway.requests
    .filter((request) => request.method === "POST" && request.path === "/v1/sessions")
    .at(-1);
  assert.equal(createSessionRequest.body.projectId, "p-alpha");
  assert.equal(createSessionRequest.body.provider, "codex");
  const alphaConversation = controller.findConversation(createdViaProject.conversationId);
  assert.ok(alphaConversation);
  assert.equal(alphaConversation.nativeSessionId, createdViaProject.sessionId);
  assert.equal(
    alphaConversation.workspaceLocal,
    join(home, ".acp-remote", "workspaces", "SmartRouter", "test-gw", "alpha"),
    "a Windows gateway folder is not usable on this Linux host, so the fallback workspace is used",
  );

  // Creating a project with a local POSIX folder writes linux-folders.json and
  // opens a session whose workspace is that folder.
  const createdLinux = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    {
      type: "submit",
      id: "create",
      values: {
        provider: "claude",
        project: "__new__",
        name: "linux-proj",
        folder: workspaceB,
      },
    },
    {
      values: {
        provider: "claude",
        project: "__new__",
        name: "linux-proj",
        folder: workspaceB,
      },
    },
  );
  assert.equal(createdLinux.ok, true, createdLinux.error);
  assert.ok(createdLinux.conversationId);
  const projectLinux = gateway.projects.find((project) => project.displayName === "linux-proj");
  assert.ok(projectLinux);
  assert.equal(projectLinux.localFolder, null, "POSIX folders are not sent to the gateway");
  const linuxCreateRequest = gateway.requests.find(
    (request) => request.method === "POST" && request.path === "/v1/projects" && request.body.name === "linux-proj",
  );
  assert.ok(linuxCreateRequest);
  assert.equal("folder" in linuxCreateRequest.body, false);
  const linuxFoldersFile = join(home, ".config", "SmartRouter Client", "linux-folders.json");
  assert.ok(existsSync(linuxFoldersFile), "linux-folders.json is written under SmartRouter Client");
  assert.equal(statSync(linuxFoldersFile).mode & 0o777, 0o600, "linux-folders.json is 0600");
  const linuxFoldersData = JSON.parse(readFileSync(linuxFoldersFile, "utf8"));
  assert.equal(linuxFoldersData[ticketId][projectLinux.path], workspaceB);
  assert.equal(
    controller.findConversation(createdLinux.conversationId).workspaceLocal,
    workspaceB,
    "the new session uses the folder bound while creating the project",
  );

  // Creating a project with a Windows folder sends it to the gateway.
  const createdWindows = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    {
      type: "submit",
      id: "create",
      values: {
        provider: "claude",
        project: "__new__",
        name: "win-proj",
        folder: "D:\\work\\win",
      },
    },
    {
      values: {
        provider: "claude",
        project: "__new__",
        name: "win-proj",
        folder: "D:\\work\\win",
      },
    },
  );
  assert.equal(createdWindows.ok, true, createdWindows.error);
  const projectWindows = gateway.projects.find((project) => project.displayName === "win-proj");
  assert.ok(projectWindows);
  assert.equal(projectWindows.localFolder, "D:\\work\\win");
  const windowsCreateRequest = gateway.requests.find(
    (request) => request.method === "POST" && request.path === "/v1/projects" && request.body.name === "win-proj",
  );
  assert.equal(windowsCreateRequest.body.folder, "D:\\work\\win");
  assert.equal(
    controller.findConversation(createdWindows.conversationId).workspaceLocal,
    join(home, ".acp-remote", "workspaces", "SmartRouter", "test-gw", "win-proj"),
  );

  // Invalid project submissions return actionable errors and create nothing.
  const badFolder = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    {
      type: "submit",
      id: "create",
      values: {
        provider: "claude",
        project: "__new__",
        name: "bad-proj",
        folder: "relative/path",
      },
    },
    {
      values: {
        provider: "claude",
        project: "__new__",
        name: "bad-proj",
        folder: "relative/path",
      },
    },
  );
  assert.equal(badFolder.ok, false);
  assert.ok(badFolder.error.includes("Windows 绝对路径"));
  const missingFolder = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    {
      type: "submit",
      id: "create",
      values: {
        provider: "claude",
        project: "__new__",
        name: "missing-proj",
        folder: join(home, "no-such-dir"),
      },
    },
    {
      values: {
        provider: "claude",
        project: "__new__",
        name: "missing-proj",
        folder: join(home, "no-such-dir"),
      },
    },
  );
  assert.equal(missingFolder.ok, false);
  assert.ok(missingFolder.error.includes("不存在或不是目录"));
  const emptyName = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    {
      type: "submit",
      id: "create",
      values: { provider: "claude", project: "__new__", name: "   ", folder: "" },
    },
    { values: { provider: "claude", project: "__new__", name: "   ", folder: "" } },
  );
  assert.equal(emptyName.ok, false);
  assert.ok(emptyName.error.includes("项目名称"));
  const unreadyProvider = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    {
      type: "submit",
      id: "create",
      values: { provider: "agy", project: "__new__", name: "agy-proj" },
    },
    { values: { provider: "agy", project: "__new__", name: "agy-proj" } },
  );
  assert.equal(unreadyProvider.ok, false);
  assert.ok(unreadyProvider.error.includes("未就绪"));
  assert.ok(unreadyProvider.error.includes("服务器上没有安装 Antigravity"));
  assert.equal(
    gateway.projects.some((project) =>
      ["bad-proj", "missing-proj", "agy-proj"].includes(project.displayName),
    ),
    false,
  );

  // Projects settings page lists bindings and binds/rebinds folders.
  const projectsPage = await controller.renderPluginSettings("official.smartrouter", "projects", {});
  assert.equal(projectsPage.ok, true, projectsPage.error);
  assert.equal(projectsPage.view.title, "项目");
  assert.equal(projectsPage.view.controls, undefined);
  const pageList = projectsPage.view.sections.find((section) => section.type === "list");
  const listedAlpha = pageList.items.find((item) => item.id === "p-alpha");
  const listedBeta = pageList.items.find((item) => item.id === "p-beta");
  assert.equal(listedAlpha.subtitle, undefined, "the server-side project path is not repeated");
  assert.ok(listedAlpha.meta.includes(gatewayFolder));
  assert.deepEqual(listedAlpha.action, {
    id: "set-folder",
    label: "更换",
    values: { projectId: "p-alpha" },
    pickDirectory: "folder",
  });
  assert.equal(listedBeta.meta, "未绑定");
  assert.equal(listedBeta.action.label, "选择");
  assert.equal(
    projectsPage.view.sections.some(
      (section) => section.type === "form" && section.id !== "save-credentials",
    ),
    false,
    "the separate bind form is gone; the project row opens the folder picker",
  );
  assert.equal(
    projectsPage.view.sections.some(
      (section) =>
        section.id?.startsWith("connect-") ||
        section.id?.startsWith("disconnect-") ||
        String(section.title || "").includes("远程控制") ||
        String(section.hint || "").includes("远程控制"),
    ),
    false,
    "SmartRouter settings no longer expose a global remote-control switch",
  );
  assert.equal(
    JSON.stringify(pageList).includes("/srv/projects/alpha"),
    false,
    "the settings page shows only the local workspace, not the SmartRouter server path",
  );

  // Local POSIX folder binding writes linux-folders.json and refreshes workspaces.
  const putBefore = gateway.requests.filter(
    (request) => request.method === "PUT" && request.path === "/v1/projects/p-alpha/folder",
  ).length;
  const boundLinux = await controller.pluginSettingsAction(
    "official.smartrouter",
    "projects",
    { type: "submit", id: "set-folder", values: { projectId: "p-alpha", folder: workspaceC } },
    {},
  );
  assert.equal(boundLinux.ok, true, boundLinux.error);
  assert.equal(boundLinux.binding, "linux");
  assert.equal(JSON.parse(readFileSync(linuxFoldersFile, "utf8"))[ticketId]["/srv/projects/alpha"], workspaceC);
  assert.equal(
    gateway.requests.filter((request) => request.method === "PUT" && request.path === "/v1/projects/p-alpha/folder").length,
    putBefore,
    "local folder binding does not call the gateway PUT",
  );
  assert.equal(gateway.projects.find((project) => project.projectId === "p-alpha").localFolder, gatewayFolder);
  assert.equal(
    controller.findConversation(createdViaProject.conversationId).workspaceLocal,
    workspaceC,
    "existing linked conversations follow the newly bound local folder",
  );
  const alphaMirror = controller
    .getSnapshot()
    .conversations.find((conversation) => conversation.nativeSessionId === "sess-alpha-1");
  assert.ok(alphaMirror);
  assert.equal(controller.findConversation(alphaMirror.id).workspaceLocal, workspaceC);

  // Windows/UNC folder binding calls the gateway PUT and updates the project.
  const boundWindows = await controller.pluginSettingsAction(
    "official.smartrouter",
    "projects",
    { type: "submit", id: "set-folder", values: { folder: "E:\\work\\alpha2" } },
    { project: "p-alpha" },
  );
  assert.equal(boundWindows.ok, true, boundWindows.error);
  assert.equal(boundWindows.binding, "gateway");
  const putRequests = gateway.requests.filter(
    (request) => request.method === "PUT" && request.path === "/v1/projects/p-alpha/folder",
  );
  assert.equal(putRequests.length, putBefore + 1);
  assert.equal(putRequests.at(-1).body.folder, "E:\\work\\alpha2");
  assert.equal(gateway.projects.find((project) => project.projectId === "p-alpha").localFolder, "E:\\work\\alpha2");
  // The local binding still exists, so the Linux workspace stays usable.
  assert.equal(controller.findConversation(createdViaProject.conversationId).workspaceLocal, workspaceC);

  // Invalid set-folder submissions return errors.
  const relativeFolder = await controller.pluginSettingsAction(
    "official.smartrouter",
    "projects",
    { type: "submit", id: "set-folder", values: { folder: "relative/path" } },
    { project: "p-alpha" },
  );
  assert.equal(relativeFolder.ok, false);
  assert.ok(relativeFolder.error.includes("Windows 绝对路径"));
  const nonexistentFolder = await controller.pluginSettingsAction(
    "official.smartrouter",
    "projects",
    { type: "submit", id: "set-folder", values: { folder: join(home, "not-here") } },
    { project: "p-alpha" },
  );
  assert.equal(nonexistentFolder.ok, false);
  assert.ok(nonexistentFolder.error.includes("不存在或不是目录"));
  const missingProject = await controller.pluginSettingsAction(
    "official.smartrouter",
    "projects",
    { type: "submit", id: "set-folder", values: { folder: workspaceC } },
    {},
  );
  assert.equal(missingProject.ok, false);
  assert.ok(missingProject.error.includes("选择项目"));

  // The Key stays encrypted at rest; local bindings live only in linux-folders.json.
  assert.ok(!readFileSync(join(stateDir, "plugin-secrets.json"), "utf8").includes(gateway.ticket));
});

async function bindWorkspace(controller, project, folder) {
  const bound = await controller.pluginSettingsAction(
    "official.smartrouter",
    "projects",
    { type: "submit", id: "set-folder", values: { folder, projectId: project.projectId } },
    {},
  );
  assert.equal(bound.ok, true, bound.error);
}

async function openWorkspaceSession(controller, nativeSessionId) {
  const conversation = controller.getSnapshot().conversations.find((item) => item.nativeSessionId === nativeSessionId);
  assert.ok(conversation, `SmartRouter session ${nativeSessionId} is synced`);
  const connected = await controller.connectSession(conversation.id);
  assert.equal(connected.ok, true, connected.error);
  return conversation;
}

function workspaceOption(controller, conversation) {
  return controller.findConversation(conversation.id).configOptions.find((option) => option.id === "isolation_mode");
}

function workspaceChoice(controller, conversation, action, previousValue) {
  return waitFor(
    () => workspaceOption(controller, conversation)?.choices.find(
      (choice) => choice.value.startsWith(action + ":") && choice.value !== previousValue,
    ),
    { timeoutMs: 10000 },
  );
}

async function selectWorkspace(controller, conversation, action) {
  const choice = await workspaceChoice(controller, conversation, action);
  const result = await controller.setOption(conversation.id, "isolation_mode", choice.value);
  assert.equal(result.ok, true, result.error);
}

function waitForWorkspaceMode(controller, conversations, mode) {
  return waitFor(
    () => conversations.every((conversation) => {
      const option = workspaceOption(controller, conversation);
      if (option?.currentValue !== mode) return false;
      const current = option.choices.find((choice) => choice.value === mode);
      return mode === "isolated" ? current?.name === "仅 VPS" : current?.name.includes("已连接");
    }),
    { timeoutMs: 10000 },
  );
}

function waitForWorkspaceRoute(routePath, folder, network) {
  return waitFor(() => {
    try {
      const route = JSON.parse(readFileSync(routePath, "utf8"));
      return route.folder === folder && route.network === network && route;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return false;
    }
  }, { timeoutMs: 60000 });
}

async function workspacePrompt(controller, gateway, conversation, message) {
  const sent = await controller.sendPrompt(conversation.id, message);
  assert.equal(sent.ok, true, sent.error);
  const chat = await waitFor(() => gateway.frames.find(
    (frame) => frame.inbound && frame.type === "chat.send" &&
      frame.sessionId === conversation.nativeSessionId && String(frame.content).includes(message),
  ));
  await waitFor(() => controller.findConversation(conversation.id)?.status === "idle");
  return chat.content;
}

test("SmartRouter shares the bound folder and network across live project sessions and restores them after reload", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  if (!canRunLocalRemoteControl()) return t.skip("Requires non-root Linux, OpenSSH and bubblewrap");
  const home = isolateEnv(t);
  const gateway = await startFakeSmartRouter({
    keyName: "isolation-gw",
    secret: "I".repeat(43),
    hostPublicKey: TEST_HOST_PUBLIC_KEY,
  });
  t.after(() => gateway.close());
  const oldFolder = mkdtempSync(join(tmpdir(), "acp-remote-sr-old-ws-"));
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-sr-isolation-ws-"));
  const project = {
    projectId: "p-isolation",
    path: "/srv/isolation",
    displayName: "isolation",
    sessions: [],
    localFolder: null,
  };
  gateway.projects.push(project);
  gateway.makeSession(project, "claude", "sess-isolation-1", "项目会话", []);
  gateway.makeSession(project, "claude", "sess-isolation-2", "旧目录会话", []);
  const { controller } = await startController(t, home, "isolation");
  assert.equal((await saveTicket(controller, gateway.ticket)).ok, true);
  const ticketId = parseTicket(gateway.ticket, { allowInsecure: true }).id;
  const routePath = join(home, ".acp-remote", "smartrouter", `${ticketId}.route.json`);
  const registrations = () =>
    gateway.frames.filter((frame) => frame.inbound && frame.type === "cf.host.register").length;

  // Keep a live adapter whose original cwd predates the project's new binding.
  await bindWorkspace(controller, project, oldFolder);
  const sibling = await openWorkspaceSession(controller, "sess-isolation-2");
  assert.equal(sibling.workspaceLocal, oldFolder);
  await bindWorkspace(controller, project, workspace);
  const primary = await openWorkspaceSession(controller, "sess-isolation-1");
  await selectWorkspace(controller, primary, "full-access");
  await waitForWorkspaceMode(controller, [primary, sibling], "full-access");
  const route = await waitForWorkspaceRoute(routePath, workspace, false);
  assert.equal(route.projectPath, project.path);
  await waitFor(() => registrations() >= 1);
  const projectsSettings = await controller.renderPluginSettings("official.smartrouter", "projects", {});
  assert.equal(projectsSettings.ok, true, projectsSettings.error);
  assert.match(JSON.stringify(projectsSettings.view), /本机通道：isolation · 已连接 · 无外网/);
  assert.ok(JSON.stringify(projectsSettings.view).includes(workspace));

  const chat = await workspacePrompt(controller, gateway, sibling, "检查本机项目");
  assert.match(chat, /ssh -F .*cf-/);
  assert.ok(chat.includes(`ACP_SR_LEASE=${route.owner} 命令`));
  assert.doesNotMatch(chat, /已开启宿主网络|本机工作区通道当前不可用/);

  // The sibling can change project scope without restoring its old folder.
  await selectWorkspace(controller, sibling, "full-access-network");
  await waitForWorkspaceMode(controller, [primary, sibling], "full-access-network");
  const networkRoute = await waitForWorkspaceRoute(routePath, workspace, true);
  assert.notEqual(networkRoute.owner, route.owner, "network changes rotate the lease");
  for (const conversation of [primary, sibling]) {
    const networkChat = await workspacePrompt(controller, gateway, conversation, "检查本机网络");
    assert.match(networkChat, /已开启宿主网络/);
    assert.ok(networkChat.includes(`ACP_SR_LEASE=${networkRoute.owner} 命令`));
  }

  await selectWorkspace(controller, primary, "isolated");
  await waitForWorkspaceMode(controller, [primary, sibling], "isolated");
  await waitFor(() => !existsSync(routePath));
  const isolatedChat = await workspacePrompt(controller, gateway, sibling, "检查仅 VPS");
  assert.doesNotMatch(isolatedChat, /ssh -F|ACP_SR_LEASE=/);

  // Restore the explicitly granted project after reloading the plugin.
  await selectWorkspace(controller, primary, "full-access");
  await waitForWorkspaceRoute(routePath, workspace, false);
  await selectWorkspace(controller, primary, "full-access-network");
  await waitForWorkspaceRoute(routePath, workspace, true);
  const beforeReload = registrations();
  assert.equal((await controller.setPluginEnabled("official.smartrouter", false)).ok, true);
  await waitFor(() => !existsSync(routePath));
  assert.equal((await controller.setPluginEnabled("official.smartrouter", true)).ok, true);
  await waitFor(() => registrations() > beforeReload, { timeoutMs: 60000 });
  const restored = await waitForWorkspaceRoute(routePath, workspace, true);
  assert.equal(restored.projectPath, project.path);

  // A grant for this folder must never apply to a replacement folder.
  await bindWorkspace(controller, project, oldFolder);
  await waitForWorkspaceMode(controller, [primary, sibling], "isolated");
  await waitFor(() => !existsSync(routePath));
  await workspaceChoice(controller, sibling, "full-access");
});

test("SmartRouter requires a reviewed SSH grant and rotates the project lease on enable and revoke", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  if (!canRunLocalRemoteControl()) return t.skip("Requires non-root Linux, OpenSSH and bubblewrap");
  const home = isolateEnv(t);
  const sshDir = join(home, ".ssh");
  mkdirSync(sshDir, { mode: 0o700 });
  t.after(() => rmSync(sshDir, { recursive: true, force: true }));
  const key = (filename) => {
    const path = join(sshDir, filename);
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path]);
    return readFileSync(path + ".pub", "utf8").trim();
  };
  const identity = key("id_ed25519");
  const hostKey = key("test_host");
  rmSync(join(sshDir, "test_host"));
  writeFileSync(join(sshDir, "known_hosts"), `test.example ${hostKey}\n`);

  const gateway = await startFakeSmartRouter({
    keyName: "ssh-gw", secret: "S".repeat(43), hostPublicKey: TEST_HOST_PUBLIC_KEY,
  });
  t.after(() => gateway.close());
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-sr-ssh-ws-"));
  const project = { projectId: "p-ssh", path: "/srv/ssh", displayName: "deploy", sessions: [], localFolder: null };
  gateway.projects.push(project);
  gateway.makeSession(project, "claude", "sess-ssh-1", "部署", []);
  const { controller } = await startController(t, home, "ssh");
  assert.equal((await saveTicket(controller, gateway.ticket)).ok, true);
  const ticketId = parseTicket(gateway.ticket, { allowInsecure: true }).id;
  const routePath = join(home, ".acp-remote", "smartrouter", `${ticketId}.route.json`);
  const settings = async () => {
    const page = await controller.renderPluginSettings("official.smartrouter", "projects", {});
    assert.equal(page.ok, true, page.error);
    return page.view.sections;
  };
  const submit = (id, values = {}) =>
    controller.pluginSettingsAction("official.smartrouter", "projects", { type: "submit", id, values }, {});
  const actionId = (sections, prefix) => {
    const action = sections.flatMap(section => section.items || []).find(item => item.action?.id.startsWith(prefix));
    assert.ok(action, `expected an action starting with ${prefix}`);
    return action.action.id;
  };

  await bindWorkspace(controller, project, workspace);
  const conversation = await openWorkspaceSession(controller, "sess-ssh-1");
  await selectWorkspace(controller, conversation, "full-access");
  await waitForWorkspaceRoute(routePath, workspace, false);
  assert.doesNotMatch(JSON.stringify(await settings()), /ssh-review-|id_ed25519/);
  await selectWorkspace(controller, conversation, "full-access-network");
  const network = await waitForWorkspaceRoute(routePath, workspace, true);
  const form = (await settings()).find(section => section.type === "form" && section.id.startsWith("ssh-review-"));
  assert.ok(form);
  assert.deepEqual(form.fields.map(field => field.name), ["host", "port", "user", "identity"]);
  assert.deepEqual(form.fields.find(field => field.name === "identity").options.map(option => option.value), ["id_ed25519"]);
  const values = { host: "test.example", port: "22", user: "deploy", identity: "id_ed25519" };
  const reviewed = await submit(form.id, values);
  assert.equal(reviewed.ok, true, reviewed.error);
  const confirmation = await settings();
  assert.match(JSON.stringify(confirmation), /deploy@test\.example:22/);
  assert.equal(JSON.stringify(confirmation).match(/SHA256:/g)?.length, 2);
  const enable = actionId(confirmation, "ssh-enable-");
  const pending = await waitForWorkspaceRoute(routePath, workspace, true);
  assert.equal(pending.owner, network.owner);
  assert.equal(pending.sshTarget, undefined);

  const enabled = await submit(enable);
  assert.equal(enabled.ok, true, enabled.error);
  const active = await waitForWorkspaceRoute(routePath, workspace, true);
  assert.notEqual(active.owner, network.owner);
  assert.equal(active.sshTarget, "deploy@test.example:22");
  assert.ok(active.sshExpires > Date.now());
  const chat = await workspacePrompt(controller, gateway, conversation, "检查部署");
  assert.match(chat, /ssh sr-deploy/);
  assert.ok(chat.includes(`ACP_SR_LEASE=${active.owner} 命令`));
  assert.doesNotMatch(chat, /PRIVATE KEY|id_ed25519/);
  for (const pub of [identity, hostKey]) assert.ok(!chat.includes(pub.split(" ")[1]));

  const revoked = await submit(actionId(await settings(), "ssh-revoke-"));
  assert.equal(revoked.ok, true, revoked.error);
  const after = await waitForWorkspaceRoute(routePath, workspace, true);
  assert.notEqual(after.owner, active.owner);
  assert.equal(after.sshTarget, undefined);
  assert.equal((await submit(enable)).ok, false, "a consumed approval cannot be replayed");
  assert.doesNotMatch(await workspacePrompt(controller, gateway, conversation, "检查撤销"), /ssh sr-deploy/);

  const nextForm = (await settings()).find(section => section.type === "form" && section.id.startsWith("ssh-review-"));
  assert.equal((await submit(nextForm.id, values)).ok, true);
  const stale = actionId(await settings(), "ssh-enable-");
  await bindWorkspace(controller, project, mkdtempSync(join(tmpdir(), "acp-remote-sr-ssh-new-")));
  await waitFor(() => !existsSync(routePath));
  assert.equal((await submit(stale)).ok, false, "a different folder cannot reuse an earlier review");
});

test("SmartRouter requires an explicit project switch and never auto-restores a displaced project", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  if (!canRunLocalRemoteControl()) return t.skip("Requires non-root Linux, OpenSSH and bubblewrap");
  const home = isolateEnv(t);
  const gateway = await startFakeSmartRouter({
    keyName: "handoff-gw",
    secret: "H".repeat(43),
    hostPublicKey: TEST_HOST_PUBLIC_KEY,
  });
  t.after(() => gateway.close());
  const workspaceA = mkdtempSync(join(tmpdir(), "acp-remote-sr-handoff-a-"));
  const workspaceB = mkdtempSync(join(tmpdir(), "acp-remote-sr-handoff-b-"));
  const projectA = { projectId: "p-handoff-a", path: "/srv/handoff-a", displayName: "handoff-a", sessions: [], localFolder: null };
  const projectB = { projectId: "p-handoff-b", path: "/srv/handoff-b", displayName: "handoff-b", sessions: [], localFolder: null };
  gateway.projects.push(projectA, projectB);
  gateway.makeSession(projectA, "claude", "sess-handoff-a", "会话 A", []);
  gateway.makeSession(projectB, "claude", "sess-handoff-b", "会话 B", []);
  const { controller } = await startController(t, home, "handoff");
  assert.equal((await saveTicket(controller, gateway.ticket)).ok, true);
  const ticketId = parseTicket(gateway.ticket, { allowInsecure: true }).id;
  const routePath = join(home, ".acp-remote", "smartrouter", `${ticketId}.route.json`);
  await bindWorkspace(controller, projectA, workspaceA);
  await bindWorkspace(controller, projectB, workspaceB);
  const conversationA = await openWorkspaceSession(controller, "sess-handoff-a");
  const conversationB = await openWorkspaceSession(controller, "sess-handoff-b");
  const stale = await workspaceChoice(controller, conversationB, "full-access");

  await selectWorkspace(controller, conversationA, "full-access");
  await waitForWorkspaceRoute(routePath, workspaceA, false);
  const oldSwitch = await workspaceChoice(controller, conversationB, "takeover");
  await selectWorkspace(controller, conversationA, "full-access-network");
  const firstRoute = await waitForWorkspaceRoute(routePath, workspaceA, true);
  const takeover = await workspaceChoice(controller, conversationB, "takeover", oldSwitch.value);
  assert.match(takeover.name, /切换/);
  assert.equal(workspaceOption(controller, conversationB).currentValue, "isolated");
  for (const value of ["full-access", stale.value, oldSwitch.value]) {
    const rejected = await controller.setOption(conversationB.id, "isolation_mode", value);
    assert.equal(rejected.ok, false, "a legacy or stale local choice cannot switch projects");
  }
  const isolatedChat = await workspacePrompt(controller, gateway, conversationB, "项目 B 仍在 VPS");
  assert.doesNotMatch(isolatedChat, /ssh -F|ACP_SR_LEASE=|本机工作区通道当前不可用/);
  assert.equal(JSON.parse(readFileSync(routePath, "utf8")).owner, firstRoute.owner);

  await selectWorkspace(controller, conversationB, "takeover");
  const secondRoute = await waitForWorkspaceRoute(routePath, workspaceB, false);
  assert.equal(secondRoute.projectPath, projectB.path);
  assert.notEqual(secondRoute.owner, firstRoute.owner, "switching projects rotates the lease");
  await waitForWorkspaceMode(controller, [conversationA], "isolated");
  await waitForWorkspaceMode(controller, [conversationB], "full-access");
  const switched = await workspacePrompt(controller, gateway, conversationB, "B 接管通道");
  assert.ok(switched.includes(`ACP_SR_LEASE=${secondRoute.owner} 命令`));
  assert.doesNotMatch(switched, /已开启宿主网络/);
  const displaced = await workspacePrompt(controller, gateway, conversationA, "项目 A 退回 VPS");
  assert.doesNotMatch(displaced, /ssh -F|ACP_SR_LEASE=|本机工作区通道当前不可用/);

  await selectWorkspace(controller, conversationB, "isolated");
  await waitForWorkspaceMode(controller, [conversationA, conversationB], "isolated");
  await waitFor(() => !existsSync(routePath));
  await workspaceChoice(controller, conversationA, "full-access");
  const released = await workspacePrompt(controller, gateway, conversationA, "项目 A 保持 VPS");
  assert.doesNotMatch(released, /ssh -F|ACP_SR_LEASE=/);
  assert.equal(existsSync(routePath), false);
});

test("SmartRouter history import converts TodoWrite plans, compaction notices and attachments", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const home = isolateEnv(t);
  const gateway = await startFakeSmartRouter({ keyName: "hist-gw", secret: "D".repeat(43) });
  t.after(() => gateway.close());
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-sr-extra-hist-"));
  const project = { projectId: "p-hist", path: "/srv/hist", displayName: "hist", sessions: [], localFolder: workspace };
  gateway.projects.push(project);
  gateway.makeSession(project, "claude", "sess-hist-1", "历史转换", [
    { id: "h0", kind: "text", role: "user", content: "", images: [{ name: "only.png" }] },
    {
      id: "h1",
      kind: "text",
      role: "user",
      content: "看看这些",
      images: [{ name: "截图.png" }, { path: "/tmp/photo.jpg" }],
      files: [{ path: "/home/user/report.pdf" }, { name: "notes.txt" }],
    },
    {
      id: "h2",
      kind: "tool_use",
      toolId: "todo-1",
      toolName: "TodoWrite",
      toolInput: {
        todos: [
          { content: "第一步", status: "completed" },
          { content: "第二步", status: "in_progress" },
          { content: "第三步", status: "pending" },
        ],
      },
    },
    {
      id: "h3",
      kind: "tool_result",
      toolId: "todo-1",
      toolResult: { content: "Todos have been modified", isError: false },
    },
    { id: "h4", kind: "text", role: "assistant", content: "已完成第一步" },
    { id: "h5", kind: "text", role: "assistant", content: "", compact: { phase: "done", trigger: "manual", preTokens: 1200, postTokens: 200 } },
    { id: "h6", kind: "text", role: "assistant", content: "压缩后的摘要内容", isCompactSummary: true },
    {
      id: "h7",
      kind: "tool_use",
      toolId: "read-1",
      toolName: "Read",
      toolInput: { path: "a.txt" },
      toolResult: { content: "abc", isError: false },
    },
    { id: "h8", kind: "text", role: "assistant", content: "", compact: { phase: "done", trigger: "auto" } },
    { id: "h9", kind: "text", role: "assistant", content: "自动压缩后的摘要" },
    { id: "h10", kind: "text", role: "user", content: "/compact" },
  ]);

  const { controller } = await startController(t, home, "history");
  assert.equal((await saveTicket(controller, gateway.ticket)).ok, true);
  const sidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(sidebar.ok, true, sidebar.error);
  const linked = controller.getSnapshot().conversations.find((conv) => conv.nativeSessionId === "sess-hist-1");
  assert.ok(linked, "history session is mirrored");
  const conv = controller.findConversation(linked.id);

  // Attachment-only user messages are kept; images/files are appended as 📎 lines.
  const userTexts = conv.messages.filter((message) => message.role === "user").map((message) => message.text);
  assert.equal(userTexts[0], "📎 only.png");
  assert.equal(
    userTexts[1],
    "看看这些\n📎 截图.png\n📎 photo.jpg\n📎 report.pdf\n📎 notes.txt",
  );

  // TodoWrite becomes a plan block; its tool_use and tool_result are not tool cards.
  const planHost = conv.messages.find(
    (message) => message.role === "assistant" && (message.blocks || []).some((block) => block.type === "plan"),
  );
  assert.ok(planHost, "TodoWrite is imported as a plan");
  const plan = planHost.blocks.find((block) => block.type === "plan");
  assert.deepEqual(plan.entries, [
    { content: "第一步", priority: "medium", status: "completed" },
    { content: "第二步", priority: "medium", status: "in_progress" },
    { content: "第三步", priority: "medium", status: "pending" },
  ]);
  const serialized = JSON.stringify(conv.messages);
  assert.ok(!serialized.includes("TodoWrite"), "TodoWrite is not kept as a normal tool block");
  assert.ok(!serialized.includes("Todos have been modified"), "the matching tool_result is suppressed");
  assert.equal(
    conv.messages.flatMap((message) => message.blocks || []).filter((block) => block.type === "tool").length,
    1,
    "only the non-TodoWrite tool remains as a tool block",
  );
  const readTool = conv.messages.flatMap((message) => message.blocks || []).find((block) => block.type === "tool");
  assert.equal(readTool.title, "Read");
  assert.equal(readTool.summary, "abc");

  // Compaction frames become structured blocks; compact summaries stay assistant text.
  const compactionBlocks = conv.messages
    .flatMap((message) => message.blocks || [])
    .filter((block) => block.type === "compaction");
  assert.equal(compactionBlocks.length, 2);
  assert.equal(compactionBlocks[0].status, "done");
  assert.equal(compactionBlocks[0].trigger, "manual");
  assert.equal(compactionBlocks[0].preTokens, 1200);
  assert.equal(compactionBlocks[0].postTokens, 200);
  assert.equal(compactionBlocks[0].id, "h5");
  assert.equal(compactionBlocks[1].status, "done");
  assert.equal(compactionBlocks[1].trigger, "auto");
  assert.equal(compactionBlocks[1].id, "h8");
  const systemTexts = conv.messages.filter((message) => message.role === "system").map((message) => message.text);
  assert.deepEqual(systemTexts, []);
  const assistantTexts = conv.messages
    .filter((message) => message.role === "assistant")
    .flatMap((message) => (message.blocks || []).filter((block) => block.type === "text").map((block) => block.text));
  assert.ok(assistantTexts.includes("压缩后的摘要内容"), "isCompactSummary stays normal assistant text");
  assert.ok(assistantTexts.includes("自动压缩后的摘要"));
  const slashUser = conv.messages.findLast((message) => message.role === "user");
  assert.equal(slashUser.text, "/compact");
  assert.equal(slashUser.slashCommand, true, "a user slash command stays marked after history import");
});

test("SmartRouter writes renamed titles back and refreshes history after a turn", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const home = isolateEnv(t);
  const gateway = await startFakeSmartRouter({ keyName: "sync-gw", secret: "E".repeat(43) });
  t.after(() => gateway.close());
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-sr-extra-sync-"));
  const project = { projectId: "p-sync", path: "/srv/sync", displayName: "sync", sessions: [], localFolder: workspace };
  gateway.projects.push(project);
  gateway.makeSession(project, "claude", "sess-sync-1", "初始标题", []);

  const { controller } = await startController(t, home, "sync");
  assert.equal((await saveTicket(controller, gateway.ticket)).ok, true);
  const sidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(sidebar.ok, true, sidebar.error);
  const linked = controller.getSnapshot().conversations.find((conv) => conv.nativeSessionId === "sess-sync-1");
  assert.ok(linked);

  // Renaming in ACP Remote writes the title back to SmartRouter.
  const renamed = await controller.renameConversation(linked.id, "用户手动标题");
  assert.equal(renamed.ok, true, renamed.error);
  await waitFor(() =>
    gateway.requests.some(
      (request) => request.method === "PUT" && request.path === "/v1/sessions/sess-sync-1",
    ),
  );
  const renameRequest = gateway.requests
    .filter((request) => request.method === "PUT" && request.path === "/v1/sessions/sess-sync-1")
    .at(-1);
  assert.equal(renameRequest.body.summary, "用户手动标题");
  assert.equal(gateway.sessions.get("sess-sync-1").title, "用户手动标题");
  assert.equal(controller.findConversation(linked.id).title, "用户手动标题");
  assert.equal(controller.findConversation(linked.id).titleSource, "manual");

  // An external message appears on the gateway after the conversation's last
  // sync; finishing a turn must trigger a forced history sync that imports it.
  gateway.sessions.get("sess-sync-1").messages.push({
    id: "external-1",
    kind: "text",
    role: "assistant",
    content: "外部刷新标记",
  });
  assert.ok(!JSON.stringify(controller.findConversation(linked.id).messages).includes("外部刷新标记"));
  const sent = await controller.sendPrompt(linked.id, "回合结束自动刷新");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const conv = controller.findConversation(linked.id);
    return (
      conv &&
      conv.status === "idle" &&
      JSON.stringify(conv.messages).includes("外部刷新标记")
    );
  }, { timeoutMs: 30000 });
  assert.ok(
    JSON.stringify(controller.findConversation(linked.id).messages).includes("Hello world"),
    "the turn's own messages are also present",
  );
  assert.equal(controller.findConversation(linked.id).title, "用户手动标题", "manual title is preserved by sync");
  // The rename handler must not echo plugin-synced titles back to the gateway.
  assert.equal(
    gateway.requests.filter((request) => request.method === "PUT" && request.path === "/v1/sessions/sess-sync-1").length,
    1,
  );
});

test("SmartRouter removes a saved connection and cleans up secrets, harnesses and tombstones", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const home = isolateEnv(t);
  const first = await startFakeSmartRouter({ keyName: "first-gw", secret: "F".repeat(43) });
  const second = await startFakeSmartRouter({ keyName: "second-gw", secret: "G".repeat(43) });
  t.after(() => first.close());
  t.after(() => second.close());
  const workspaceFirst = mkdtempSync(join(tmpdir(), "acp-remote-sr-extra-del-first-"));
  const workspaceSecond = mkdtempSync(join(tmpdir(), "acp-remote-sr-extra-del-second-"));
  const projectFirst = { projectId: "p-first", path: "/srv/del-first", displayName: "first", sessions: [], localFolder: workspaceFirst };
  first.projects.push(projectFirst);
  first.makeSession(projectFirst, "claude", "sess-first-1", "服务器一会话", []);
  const projectSecond = { projectId: "p-second", path: "/srv/del-second", displayName: "second", sessions: [], localFolder: workspaceSecond };
  second.projects.push(projectSecond);
  second.makeSession(projectSecond, "claude", "sess-second-1", "服务器二会话", []);

  const { controller, stateDir } = await startController(t, home, "delete");
  assert.equal((await saveTicket(controller, first.ticket)).ok, true);
  assert.equal((await saveTicket(controller, second.ticket)).ok, true);
  const firstId = parseTicket(first.ticket, { allowInsecure: true }).id;
  const secondId = parseTicket(second.ticket, { allowInsecure: true }).id;
  // Render the sidebar so the local Host is connected and the harnesses are synced there.
  assert.equal((await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {})).ok, true);
  await waitFor(() => {
    const plugin = controller.getSnapshot().plugins.find((item) => item.id === "official.smartrouter");
    const harnesses = plugin?.harnesses || [];
    return (
      harnesses.some((harness) => harness.id === `smartrouter-${firstId}`) &&
      harnesses.some((harness) => harness.id === `smartrouter-${secondId}`)
    );
  });

  // Deleting the second connection's mirrored conversation leaves a tombstone
  // for that connection, which removing the connection must clean up.
  const secondConversation = controller
    .getSnapshot()
    .conversations.find((conv) => conv.nativeSessionId === "sess-second-1");
  assert.ok(secondConversation);
  const deletedConversation = await controller.deleteConversation(secondConversation.id);
  assert.equal(deletedConversation.ok, true, deletedConversation.error);
  await waitFor(() =>
    second.requests.some(
      (request) => request.method === "DELETE" && request.path === "/v1/sessions/sess-second-1",
    ),
  );
  await waitFor(() => {
    const secrets = pluginSecrets(stateDir);
    if (!secrets.deletedSessions) return false;
    const map = JSON.parse(secrets.deletedSessions);
    return Boolean(map[secondId] && map[secondId]["sess-second-1"]);
  });

  const configBefore = await controller.renderPluginSettings("official.smartrouter", "config", {});
  const removeList = configBefore.view.sections
    .filter((section) => section.type === "list")
    .find((section) => section.title === "移除连接");
  assert.ok(removeList, "config page lists connections that can be removed");
  assert.ok(removeList.hint.includes("重新添加同一 Key"));
  assert.equal(removeList.items.length, 2);
  assert.deepEqual(removeList.items.find((item) => item.id === secondId)?.action, {
    id: "delete-connection",
    values: { connectionId: secondId },
  });

  // First submit only asks for confirmation; the key and harness stay intact.
  const pendingSecond = await controller.pluginSettingsAction(
    "official.smartrouter",
    "config",
    { type: "submit", id: "delete-connection", values: { connectionId: secondId } },
    {},
  );
  assert.equal(pendingSecond.ok, true, pendingSecond.error);
  assert.equal(pendingSecond.pending, true);
  assert.ok(pluginSecrets(stateDir)[`ticket:${secondId}`], "pending removal keeps the connection ticket");
  const confirmSecondView = await controller.renderPluginSettings("official.smartrouter", "config", {});
  assert.ok(
    confirmSecondView.view.actions.some(
      (action) =>
        action.id === "confirm-delete-connection" &&
        action.values?.connectionId === secondId,
    ),
    "pending removal exposes an explicit confirm action",
  );
  const removedSecond = await controller.pluginSettingsAction(
    "official.smartrouter",
    "config",
    { type: "submit", id: "confirm-delete-connection", values: { connectionId: secondId } },
    {},
  );
  assert.equal(removedSecond.ok, true, removedSecond.error);
  assert.match(removedSecond.message || "", /连接已移除/);
  assert.equal(removedSecond.activeId, firstId, "active falls back to the remaining connection");
  const secretsAfterSecond = pluginSecrets(stateDir);
  assert.equal(secretsAfterSecond[`ticket:${secondId}`], undefined, "removed connection ticket secret is deleted");
  assert.ok(secretsAfterSecond[`ticket:${firstId}`], "the remaining connection's ticket is kept");
  assert.deepEqual(
    JSON.parse(secretsAfterSecond.connections).map((connection) => connection.id),
    [firstId],
  );
  assert.equal(secretsAfterSecond.activeId, firstId);
  if (secretsAfterSecond.deletedSessions) {
    const map = JSON.parse(secretsAfterSecond.deletedSessions);
    assert.equal(map[secondId], undefined, "tombstones for the removed connection are cleaned up");
  }
  await waitFor(() => {
    const plugin = controller.getSnapshot().plugins.find((item) => item.id === "official.smartrouter");
    const harnesses = plugin?.harnesses || [];
    return (
      !harnesses.some((harness) => harness.id === `smartrouter-${secondId}`) &&
      harnesses.some((harness) => harness.id === `smartrouter-${firstId}`)
    );
  });
  await waitFor(() => {
    const host = controller.connectionFor("localhost");
    if (!host || host.status !== "online") return false;
    const harnesses = host.info?.harnesses || [];
    return (
      !harnesses.some((harness) => harness.id === `smartrouter-${secondId}`) &&
      harnesses.some((harness) => harness.id === `smartrouter-${firstId}`)
    );
  });

  // The sidebar now follows the remaining active connection (and the removed
  // target recorded by the previous sidebar render has been reset).
  const afterRemovalSidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(afterRemovalSidebar.ok, true, afterRemovalSidebar.error);
  assert.ok(afterRemovalSidebar.view.subtitle.includes("first-gw"));
  const afterRemovalQuota = await controller.renderPluginPanel("official.smartrouter", "smartrouter", {});
  assert.ok(afterRemovalQuota.view.description.includes(first.origin));

  // Removing the last connection deletes the connection list and active key.
  const pendingFirst = await controller.pluginSettingsAction(
    "official.smartrouter",
    "config",
    { type: "submit", id: "delete-connection", values: { connectionId: firstId } },
    {},
  );
  assert.equal(pendingFirst.ok, true, pendingFirst.error);
  assert.equal(pendingFirst.pending, true);
  const removedFirst = await controller.pluginSettingsAction(
    "official.smartrouter",
    "config",
    { type: "submit", id: "confirm-delete-connection", values: { connectionId: firstId } },
    {},
  );
  assert.equal(removedFirst.ok, true, removedFirst.error);
  assert.equal(removedFirst.remaining, 0);
  const secretsAfterAll = pluginSecrets(stateDir);
  assert.equal(secretsAfterAll[`ticket:${firstId}`], undefined);
  assert.equal(secretsAfterAll.connections, undefined);
  assert.equal(secretsAfterAll.activeId, undefined);
  await waitFor(() => {
    const plugin = controller.getSnapshot().plugins.find((item) => item.id === "official.smartrouter");
    return plugin && plugin.harnesses.length === 0;
  });
  const unconfiguredSidebar = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.ok(JSON.stringify(unconfiguredSidebar.view).includes("未配置"));
  const configLast = await controller.renderPluginSettings("official.smartrouter", "config", {});
  assert.equal(configLast.view.sections.some((section) => section.type === "list"), false);
  const missing = await controller.pluginSettingsAction(
    "official.smartrouter",
    "config",
    { type: "submit", id: "delete-connection", values: { connectionId: "does-not-exist" } },
    {},
  );
  assert.equal(missing.ok, false);
  assert.ok(missing.error.includes("不存在"));
});

test("SmartRouter writes Linux folder bindings to ACP_SMARTROUTER_CLIENT_DIR when configured", { timeout: 120000 }, async (t) => {
  if (!pluginDir) return t.skip("acp-remote-extensions SmartRouter plugin checkout not found");
  const home = isolateEnv(t);
  const customClientDir = join(home, "custom-smartrouter-client");
  process.env.ACP_SMARTROUTER_CLIENT_DIR = customClientDir;
  const gateway = await startFakeSmartRouter({ keyName: "custom-gw", secret: "H".repeat(43) });
  t.after(() => gateway.close());
  const workspace = mkdtempSync(join(tmpdir(), "acp-remote-sr-extra-custom-"));
  const project = { projectId: "p-custom", path: "/srv/custom", displayName: "custom", sessions: [], localFolder: null };
  gateway.projects.push(project);
  const { controller } = await startController(t, home, "custom-dir");
  const ticketId = parseTicket(gateway.ticket, { allowInsecure: true }).id;
  assert.equal((await saveTicket(controller, gateway.ticket)).ok, true);
  const bound = await controller.pluginSettingsAction(
    "official.smartrouter",
    "projects",
    { type: "submit", id: "set-folder", values: { folder: workspace } },
    { project: "p-custom" },
  );
  assert.equal(bound.ok, true, bound.error);
  const customFile = join(customClientDir, "linux-folders.json");
  assert.ok(existsSync(customFile), "ACP_SMARTROUTER_CLIENT_DIR takes precedence for writes");
  assert.equal(statSync(customFile).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(customFile, "utf8"))[ticketId]["/srv/custom"], workspace);
  assert.equal(
    existsSync(join(home, ".config", "SmartRouter Client", "linux-folders.json")),
    false,
    "nothing is written to the default directory when ACP_SMARTROUTER_CLIENT_DIR is set",
  );
  const linked = controller
    .getSnapshot()
    .conversations.find((conv) => conv.nativeSessionId === "sess-custom");
  assert.equal(linked, undefined, "no sessions existed at save time");
  // A later sidebar refresh reads the custom directory and uses the binding.
  await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  gateway.makeSession(project, "claude", "sess-custom-1", "custom 会话", []);
  const refreshed = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.equal(refreshed.ok, true, refreshed.error);
  const customLinked = controller
    .getSnapshot()
    .conversations.find((conv) => conv.nativeSessionId === "sess-custom-1");
  assert.ok(customLinked);
  assert.equal(customLinked.workspaceLocal, workspace);
});
