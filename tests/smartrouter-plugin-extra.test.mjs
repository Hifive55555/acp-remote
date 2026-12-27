import test from "node:test";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startFakeSmartRouter } from "./smartrouter-fake.mjs";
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
  "ACP_SMARTROUTER_INSECURE",
  "ACP_SMARTROUTER_CLIENT_DIR",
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
  delete process.env.ACP_SMARTROUTER_CLIENT_DIR;
  delete process.env.ACP_SMARTROUTER_WORKSPACE;
  t.after(() => {
    for (const key of ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  return home;
}

async function startController(t, home, statePrefix = "extra") {
  const stateDir = mkdtempSync(join(tmpdir(), `acp-remote-sr-${statePrefix}-state-`));
  cpSync(pluginDir, join(stateDir, "plugins", "official-smartrouter"), { recursive: true });
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(repoRoot, "host/host.mjs"),
    pluginHostScriptPath: hostScriptPath,
    appVersion: "0.1.0-beta.3",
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

test("SmartRouter sidebar follows the selected conversation harness and keeps direct session creation", { timeout: 120000 }, async (t) => {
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
  const firstHarness = { id: `smartrouter-${firstId}`, kind: `smartrouter-${firstId}`, label: "SmartRouter · 0.3.5" };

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
  assert.equal(selectedSidebar.view.accent, "oklch(0.82 0.17 96)");
  const details = selectedSidebar.view.headerActions?.find((action) => action.id === "details");
  assert.deepEqual(details, { id: "details", label: "额度详情", icon: "info", openPanel: "smartrouter" });
  assert.deepEqual(selectedSidebar.view.actions?.map((action) => action.id), ["new-session", "configure"]);
  assert.equal(
    selectedSidebar.view.actions?.find((action) => action.id === "new-session")?.openPanel,
    "new-session",
  );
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
    selectedNewSession.view.description.includes(first.origin),
    "the new-session panel targets the selected connection",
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
    { type: "submit", id: "new-session", values: { projectId: "p-first" } },
    { provider: "claude" },
  );
  assert.equal(panelCreated.ok, true, panelCreated.error);
  assert.ok(panelCreated.conversationId);
  assert.equal(
    first.requests.filter((request) => request.method === "POST" && request.path === "/v1/sessions").length,
    1,
    "clicking a project in the new-session panel creates the session on the selected connection",
  );
  assert.equal(
    second.requests.some((request) => request.method === "POST" && request.path === "/v1/sessions"),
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

  // Legacy direct sidebar action (old clients / tests) still creates a session,
  // preferring input.context.selectedHarness over the active connection.
  const directFirst = await controller.pluginSidebarAction(
    "official.smartrouter",
    "smartrouter",
    { type: "action", id: "new-session" },
    { context: { selectedHarness: firstHarness } },
  );
  assert.equal(directFirst.ok, true, directFirst.error);
  assert.match(directFirst.sessionId, /^sess-/);
  assert.ok(
    first.requests.some(
      (request) => request.method === "POST" && request.path === "/v1/sessions" && request.body.projectId === "p-first",
    ),
    "direct sidebar action creates the session on the selected conversation's connection",
  );
  assert.equal(
    second.requests.some((request) => request.method === "POST" && request.path === "/v1/sessions"),
    false,
    "nothing is created on the active connection when another harness is selected",
  );
  const firstConversation = controller.findConversation(directFirst.conversationId);
  assert.ok(firstConversation);
  assert.equal(firstConversation.pluginConnectionId, firstId);
  assert.equal(firstConversation.workspaceLocal, workspaceFirst);

  // Sidebar render records the target so a direct action without input.context
  // still targets the same connection.
  await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {
    context: { selectedHarness: firstHarness },
  });
  const directRecordedTarget = await controller.pluginSidebarAction(
    "official.smartrouter",
    "smartrouter",
    { type: "action", id: "new-session" },
    {},
  );
  assert.equal(directRecordedTarget.ok, true, directRecordedTarget.error);
  assert.equal(
    first.requests.filter((request) => request.method === "POST" && request.path === "/v1/sessions").length,
    3,
    "the recorded sidebar target is used when no harness context is passed",
  );
  assert.equal(
    second.requests.some((request) => request.method === "POST" && request.path === "/v1/sessions"),
    false,
  );

  // Rendering without a selected SmartRouter conversation resets the target to active.
  const activeAgain = await controller.renderPluginSidebar("official.smartrouter", "smartrouter", {});
  assert.ok(activeAgain.view.subtitle.includes("second-gw"));
  const directActive = await controller.pluginSidebarAction(
    "official.smartrouter",
    "smartrouter",
    { type: "action", id: "new-session" },
    {},
  );
  assert.equal(directActive.ok, true, directActive.error);
  const secondConversation = controller.findConversation(directActive.conversationId);
  assert.ok(secondConversation);
  assert.equal(secondConversation.pluginConnectionId, secondId);
  assert.ok(second.requests.some((request) => request.method === "POST" && request.path === "/v1/sessions"));
});

test("SmartRouter new-session panel and projects settings create projects and bind folders", { timeout: 120000 }, async (t) => {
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
  assert.equal(pluginInfo.version, "0.3.5");
  assert.ok(pluginInfo.panels.some((panel) => panel.id === "smartrouter"));
  assert.ok(pluginInfo.panels.some((panel) => panel.id === "new-session" && panel.title === "新建会话"));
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
  assert.equal(syncedAlpha?.harnessLabel, "SmartRouter · 0.3.5", "contributed harness reports the plugin version");

  const panel = await controller.renderPluginPanel("official.smartrouter", "new-session", {});
  assert.equal(panel.ok, true, panel.error);
  assert.equal(panel.view.title, "新建会话");
  assert.equal(panel.view.accent, "oklch(0.82 0.17 96)");
  assert.equal(panel.view.controls?.length, 1);
  assert.equal(panel.view.controls[0].id, "provider");
  assert.equal(panel.view.controls[0].value, "claude", "defaults to the first ready provider");
  const providerLabels = panel.view.controls[0].options.map((option) => option.label);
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
  const providerRows = panel.view.sections.find((section) => section.type === "rows");
  assert.ok(providerRows?.items.some((item) => item.label === "Antigravity" && item.value.includes("未就绪")));

  const projectList = panel.view.sections.find((section) => section.type === "list");
  assert.ok(projectList);
  const alphaItem = projectList.items.find((item) => item.id === "p-alpha");
  assert.ok(alphaItem);
  assert.ok(alphaItem.subtitle.includes("/srv/projects/alpha"), "project list shows the server path");
  assert.ok(alphaItem.meta.includes(gatewayFolder), "project list shows the bound local folder");
  assert.deepEqual(alphaItem.action, { id: "new-session", values: { projectId: "p-alpha" } });
  const betaItem = projectList.items.find((item) => item.id === "p-beta");
  assert.ok(betaItem.meta.includes("未绑定"));
  const createForm = panel.view.sections.find((section) => section.type === "form" && section.id === "create-project");
  assert.ok(createForm);
  assert.deepEqual(createForm.fields.map((field) => field.name), ["name", "folder"]);
  assert.equal(createForm.fields[0].required, true);
  assert.ok(!createForm.fields[1].required);

  // Selecting a provider and clicking a project opens a session in that project.
  const codexPanel = await controller.renderPluginPanel("official.smartrouter", "new-session", { provider: "codex" });
  assert.equal(codexPanel.view.controls[0].value, "codex");
  const createdViaProject = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    { type: "submit", id: "new-session", values: { projectId: "p-alpha" } },
    { provider: "codex" },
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
    { type: "submit", id: "create-project", values: { name: "linux-proj", folder: workspaceB } },
    { provider: "claude" },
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
    { type: "submit", id: "create-project", values: { name: "win-proj", folder: "D:\\work\\win" } },
    { provider: "claude" },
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

  // Invalid create-project submissions return actionable errors and create nothing.
  const badFolder = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    { type: "submit", id: "create-project", values: { name: "bad-proj", folder: "relative/path" } },
    { provider: "claude" },
  );
  assert.equal(badFolder.ok, false);
  assert.ok(badFolder.error.includes("Windows 绝对路径"));
  const missingFolder = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    { type: "submit", id: "create-project", values: { name: "missing-proj", folder: join(home, "no-such-dir") } },
    { provider: "claude" },
  );
  assert.equal(missingFolder.ok, false);
  assert.ok(missingFolder.error.includes("不存在或不是目录"));
  const emptyName = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    { type: "submit", id: "create-project", values: { name: "   ", folder: "" } },
    { provider: "claude" },
  );
  assert.equal(emptyName.ok, false);
  assert.ok(emptyName.error.includes("项目名称"));
  const unreadyProvider = await controller.pluginPanelAction(
    "official.smartrouter",
    "new-session",
    { type: "submit", id: "create-project", values: { name: "agy-proj" } },
    { provider: "agy" },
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
  const projectsPage = await controller.renderPluginSettings("official.smartrouter", "projects", {
    project: "p-alpha",
  });
  assert.equal(projectsPage.ok, true, projectsPage.error);
  assert.equal(projectsPage.view.title, "项目");
  assert.equal(projectsPage.view.controls?.[0]?.id, "project");
  assert.equal(projectsPage.view.controls?.[0]?.value, "p-alpha");
  const pageList = projectsPage.view.sections.find((section) => section.type === "list");
  const listedAlpha = pageList.items.find((item) => item.id === "p-alpha");
  assert.ok(listedAlpha.subtitle.includes("/srv/projects/alpha"));
  assert.ok(listedAlpha.meta.includes(gatewayFolder));
  const setFolderForm = projectsPage.view.sections.find(
    (section) => section.type === "form" && section.id === "set-folder",
  );
  assert.ok(setFolderForm);
  assert.deepEqual(setFolderForm.fields.map((field) => field.name), ["folder"]);
  assert.equal(setFolderForm.fields[0].required, true);
  assert.ok(setFolderForm.hint.includes("alpha"), "form hint names the selected project");
  assert.ok(setFolderForm.hint.includes(gatewayFolder), "form hint shows the current binding");

  // Local POSIX folder binding writes linux-folders.json and refreshes workspaces.
  const putBefore = gateway.requests.filter(
    (request) => request.method === "PUT" && request.path === "/v1/projects/p-alpha/folder",
  ).length;
  const boundLinux = await controller.pluginSettingsAction(
    "official.smartrouter",
    "projects",
    { type: "submit", id: "set-folder", values: { folder: workspaceC } },
    { project: "p-alpha" },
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

  // Compaction frames become system notices; compact summaries stay assistant text.
  const systemTexts = conv.messages.filter((message) => message.role === "system").map((message) => message.text);
  assert.deepEqual(systemTexts, ["上下文已压缩（手动 /compact）", "上下文已压缩（自动）"]);
  const assistantTexts = conv.messages
    .filter((message) => message.role === "assistant")
    .flatMap((message) => (message.blocks || []).filter((block) => block.type === "text").map((block) => block.text));
  assert.ok(assistantTexts.includes("压缩后的摘要内容"), "isCompactSummary stays normal assistant text");
  assert.ok(assistantTexts.includes("自动压缩后的摘要"));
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

  const removedSecond = await controller.pluginSettingsAction(
    "official.smartrouter",
    "config",
    { type: "submit", id: "delete-connection", values: { connectionId: secondId } },
    {},
  );
  assert.equal(removedSecond.ok, true, removedSecond.error);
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
  const removedFirst = await controller.pluginSettingsAction(
    "official.smartrouter",
    "config",
    { type: "submit", id: "delete-connection", values: { connectionId: firstId } },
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
