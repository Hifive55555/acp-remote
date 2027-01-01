// Guided Harness authentication in the core settings page:
// setup.auth metadata validation, API-key forms/actions, sign-in job progress,
// URL action, input forwarding, cancellation, and env resolution.

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HARNESS_SETTINGS_ID } from "../electron/lib/plugin-protocol.mjs";
import {
  normalizeHarnessSetup,
} from "../electron/lib/plugins.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import {
  defaultCredentialRef,
  defaultProfileId,
} from "../electron/lib/harness-profiles.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "host/host.mjs");
const pluginHostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");

const PLUGIN_ID = "test.harness-auth";
const SETUP = {
  docs: "https://example.com/auth-demo",
  envHint: "不要填写密钥。",
  install: [
    {
      id: "auth-demo-cli",
      label: "Auth Demo CLI",
      description: "Demo CLI",
      required: true,
      packages: ["auth-demo-cli"],
    },
  ],
  auth: {
    methods: [
      {
        id: "api-key",
        kind: "api-key",
        label: "API Key",
        description: "Use an API key",
        env: "AUTH_DEMO_API_KEY",
        secretKey: "authDemoApiKey",
        placeholder: "sk-demo",
        provision: {
          command: "auth-demo",
          args: ["login", "--with-api-key"],
          stdin: "secret",
        },
        deprovision: {
          command: "auth-demo",
          args: ["logout"],
        },
      },
      {
        id: "login",
        kind: "login",
        label: "Subscription",
        description: "Sign in with a subscription",
        command: "auth-demo",
        args: ["login", "--device"],
      },
      {
        id: "host",
        kind: "host",
        label: "Host config",
        description: "Reuse existing Host login",
      },
    ],
  },
};

function writeAuthPlugin(stateDir, setup = SETUP) {
  const pluginsRoot = join(stateDir, "plugins");
  const dir = join(pluginsRoot, "auth-demo");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify(
      {
        id: PLUGIN_ID,
        name: "Auth Demo Harness 插件",
        version: "1.0.0",
        description: "Auth demo",
        apiVersion: 1,
        main: "index.mjs",
      },
      null,
      2,
    ),
  );
  const descriptor = {
    id: "authdemo",
    kind: "authdemo",
    name: "Auth Demo",
    description: "Auth demo Harness",
    command: "auth-demo",
    args: [],
    versionArgs: ["--version"],
    setup,
  };
  writeFileSync(
    join(dir, "index.mjs"),
    [
      "export default function activate(ctx) {",
      `  ctx.harnesses.register(${JSON.stringify(descriptor, null, 2)});`,
      "}",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(stateDir, "plugins.json"),
    JSON.stringify({ version: 1, enabled: { [PLUGIN_ID]: true } }, null, 2),
  );
}

function findSection(view, type) {
  return (view.sections || []).find((section) => section.type === type);
}

function findSections(view, type) {
  return (view.sections || []).filter((section) => section.type === type);
}

test("setup.auth metadata validation accepts methods and rejects invalid entries", () => {
  const normalized = normalizeHarnessSetup(SETUP);
  assert.equal(normalized.ok, true, normalized.error);
  assert.deepEqual(normalized.value.auth.methods.map((method) => method.id), [
    "api-key",
    "login",
    "host",
  ]);
  assert.deepEqual(normalized.value.auth.methods[1].args, ["login", "--device"]);
  assert.deepEqual(normalized.value.auth.methods[0].provision, {
    command: "auth-demo",
    args: ["login", "--with-api-key"],
    stdin: "secret",
  });
  assert.deepEqual(normalized.value.auth.methods[0].deprovision, {
    command: "auth-demo",
    args: ["logout"],
  });
  assert.equal(normalizeHarnessSetup({ auth: "nope" }).ok, false);
  assert.equal(normalizeHarnessSetup({ auth: { methods: "nope" } }).ok, false);
  assert.equal(
    normalizeHarnessSetup({
      auth: { methods: [{ id: "x", kind: "unknown", label: "X" }] },
    }).ok,
    false,
  );
  assert.equal(
    normalizeHarnessSetup({
      auth: {
        methods: [
          {
            id: "api-key",
            kind: "api-key",
            label: "API Key",
            env: "A_KEY",
            secretKey: "a",
            provision: { command: "codex", stdin: "plaintext" },
          },
        ],
      },
    }).ok,
    false,
  );
  assert.equal(
    normalizeHarnessSetup({
      auth: {
        methods: [
          { id: "a", kind: "api-key", label: "A", env: "A_KEY", secretKey: "a" },
          { id: "b", kind: "api-key", label: "B", env: "A_KEY", secretKey: "b" },
        ],
      },
    }).ok,
    false,
  );
  assert.equal(
    normalizeHarnessSetup({
      auth: {
        methods: [
          { id: "login", kind: "login", label: "Login", command: "codex", args: ["a\nb"] },
        ],
      },
    }).ok,
    false,
  );
  assert.equal(
    normalizeHarnessSetup({
      auth: { methods: [{ id: "dup", kind: "host", label: "A" }, { id: "dup", kind: "host", label: "B" }] },
    }).ok,
    false,
  );
  // Defaults stay implicit so existing normalized metadata is unchanged.
  assert.equal("loopback" in normalized.value.auth.methods[1], false);
  assert.equal("needsInput" in normalized.value.auth.methods[1], false);
  const extended = normalizeHarnessSetup({
    auth: {
      methods: [
        {
          id: "browser",
          kind: "login",
          label: "Browser",
          command: "codex",
          args: ["login"],
          loopback: true,
          needsInput: false,
        },
        {
          id: "defaults",
          kind: "login",
          label: "Defaults",
          command: "codex",
          loopback: false,
          needsInput: true,
        },
      ],
    },
  });
  assert.equal(extended.ok, true, extended.error);
  assert.deepEqual(extended.value.auth.methods[0], {
    id: "browser",
    kind: "login",
    label: "Browser",
    command: "codex",
    args: ["login"],
    loopback: true,
    needsInput: false,
  });
  assert.deepEqual(extended.value.auth.methods[1], {
    id: "defaults",
    kind: "login",
    label: "Defaults",
    command: "codex",
  });
  for (const field of ["loopback", "needsInput"]) {
    for (const bad of ["yes", 1, {}, []]) {
      assert.equal(
        normalizeHarnessSetup({
          auth: {
            methods: [{ id: "login", kind: "login", label: "Login", command: "codex", [field]: bad }],
          },
        }).ok,
        false,
        `${field} rejects ${JSON.stringify(bad)}`,
      );
    }
    assert.equal(
      normalizeHarnessSetup({
        auth: {
          methods: [{ id: "key", kind: "api-key", label: "Key", env: "A_KEY", secretKey: "a", [field]: true }],
        },
      }).ok,
      false,
      `${field} is rejected on api-key methods`,
    );
    assert.equal(
      normalizeHarnessSetup({
        auth: { methods: [{ id: "host", kind: "host", label: "Host", [field]: true }] },
      }).ok,
      false,
      `${field} is rejected on host methods`,
    );
  }
});

test("Harness settings auth: API key forms, login output/actions and Host capability gating", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-auth-settings-"));
  writeAuthPlugin(stateDir);
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const profileId = controller.getSnapshot().activeProfileId;
  const profile = controller.state.profiles.find((item) => item.id === profileId);
  const expectedProfileId = defaultProfileId({
    hostId: profileId,
    pluginId: PLUGIN_ID,
    harnessId: "authdemo",
  });
  const expectedCredentialRef = defaultCredentialRef({
    hostId: profileId,
    pluginId: PLUGIN_ID,
    harnessId: "authdemo",
  });
  const hostRequests = [];
  const fakeAgent = {
    async request(method, params) {
      hostRequests.push({ method, params });
      if (method === "harness.sync") {
        return { ok: true, harnesses: params.harnesses.map((item) => item.harness.id) };
      }
      if (method === "harness.list") return { harnesses: [], warnings: [] };
      if (method === "session.create") {
        return { sessionId: "health-check-session", configOptions: [] };
      }
      if (method === "session.close") return { ok: true };
      if (method === "harness.auth") {
        if (params.wait === true) {
          return {
            ok: true,
            loginId: "provision-job",
            phase: "succeeded",
            exitCode: 0,
            output: "configured",
          };
        }
        return { ok: true, loginId: params.loginId };
      }
      if (method === "harness.authInput" || method === "harness.authCancel") return { ok: true };
      throw new Error(`Unexpected Host method: ${method}`);
    },
    stop() {},
  };
  const hostHarness = {
    id: "authdemo",
    kind: "authdemo",
    name: "Auth Demo",
    source: "plugin",
    pluginId: PLUGIN_ID,
    command: "auth-demo",
    args: [],
    available: true,
    version: "1.0.0",
  };
  const rt = {
    status: "online",
    profile,
    agent: fakeAgent,
    info: {
      hostname: "auth-host",
      platform: "linux",
      home: tmpdir(),
      nodeRuntime: { available: true, source: "system", version: "v24.0.0" },
      capabilities: { harnessInstall: true, harnessAuth: true },
      harnesses: [hostHarness],
      warnings: [],
    },
    probe: null,
    harnessSyncError: null,
  };
  controller.connections.set(profileId, rt);

  // Initial render: methods list, API key form, host-config guidance, and a
  // note that no ACP Remote credential/sign-in is configured yet.
  const initial = await controller.renderHarnessSettings(PLUGIN_ID, {});
  assert.equal(initial.ok, true, initial.error);
  const initialAuthList = findSections(initial.view, "list").find(
    (section) => section.items.some((item) => item.id === "api-key"),
  );
  assert.ok(initialAuthList, "auth methods render as a list");
  assert.deepEqual(initialAuthList.items.map((item) => item.id), ["api-key", "login", "host"]);
  const loginItem = initialAuthList.items.find((item) => item.id === "login");
  assert.equal(loginItem.action.id, "auth-login:login");
  assert.match(loginItem.subtitle, /auth-demo login --device/);
  assert.ok(
    findSections(initial.view, "form").some((section) => section.id === "auth-save:api-key"),
    "API key method renders a password form",
  );
  assert.equal(initial.view.autoRefreshMs, undefined);
  assert.equal(
    findSections(initial.view, "form").some((section) => section.id === "credential-save"),
    false,
    "auth methods replace the legacy credential form for the same env",
  );
  assert.ok(
    initial.view.sections.some(
      (section) => section.type === "notice" && /Host/.test(section.text) && /API/.test(section.text),
    ),
    "guidance notice explains host login reuse / sign-in / API key choices",
  );
  const initialNextStep = findSections(initial.view, "rows")
    .flatMap((section) => section.items)
    .find((item) => item.label === "下一步");
  assert.equal(initialNextStep?.value, "先运行“检查健康状态”，再新建会话并选择模型");
  const healthCheck = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "health", values: {} },
    {},
  );
  assert.equal(healthCheck.ok, true, healthCheck.error);
  const healthCreate = hostRequests.find((item) => item.method === "session.create");
  assert.ok(healthCreate, "health check starts a temporary session");
  assert.equal(healthCreate.params.profileId, expectedProfileId);
  assert.equal(healthCreate.params.credentialRef, expectedCredentialRef);
  const healthView = await controller.renderHarnessSettings(PLUGIN_ID, {});
  const healthRows = findSections(healthView.view, "rows").flatMap((section) => section.items);
  assert.match(healthRows.find((item) => item.label === "健康状态")?.value || "", /健康/);
  assert.equal(
    healthRows.find((item) => item.label === "下一步")?.value,
    "新建会话并选择模型",
    "a healthy probe advances the next-step guidance",
  );

  // Save, resolve into session env, then remove an API key.
  const saved = await controller.harnessSettingsAction(PLUGIN_ID, { id: "auth-save:api-key", values: { value: "sk-test-123" } }, {});
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.message, "凭据已保存");
  const provisionRequest = hostRequests.find(
    (item) => item.method === "harness.auth" && item.params.wait === true,
  );
  assert.ok(provisionRequest, "saving the API key provisions it on the Host");
  assert.equal(provisionRequest.params.command, "auth-demo");
  assert.deepEqual(provisionRequest.params.args, ["login", "--with-api-key"]);
  assert.equal(provisionRequest.params.stdin, "sk-test-123");
  assert.equal(provisionRequest.params.methodId, "api-key");
  assert.equal(
    provisionRequest.params.profileId,
    expectedProfileId,
  );
  assert.equal(provisionRequest.params.credentialRef, expectedCredentialRef);
  assert.equal(controller.pluginManager.getSecret(PLUGIN_ID, "authDemoApiKey"), "sk-test-123");
  assert.deepEqual(await controller.harnessEnvForConversation(rt, "authdemo"), {
    AUTH_DEMO_API_KEY: "sk-test-123",
  });
  const configuredView = await controller.renderHarnessSettings(PLUGIN_ID, {});
  const configuredItem = findSections(configuredView.view, "list")
    .flatMap((section) => section.items)
    .find((item) => item.id === "api-key");
  assert.equal(configuredItem.action.id, "auth-clear:api-key");
  assert.equal(configuredItem.meta, "已配置");
  assert.ok(
    findSections(configuredView.view, "rows")
      .flatMap((section) => section.items)
      .some((item) => item.label === "认证" && item.value === "已配置 API Key"),
  );
  const cleared = await controller.harnessSettingsAction(PLUGIN_ID, { id: "auth-clear:api-key", values: {} }, {});
  assert.equal(cleared.ok, true, cleared.error);
  assert.equal(cleared.message, "凭据已移除");
  const deprovisionRequest = hostRequests.filter(
    (item) => item.method === "harness.auth" && item.params.wait === true,
  ).at(-1);
  assert.deepEqual(deprovisionRequest.params.args, ["logout"]);
  assert.equal(deprovisionRequest.params.stdin, undefined);
  assert.equal(deprovisionRequest.params.profileId, expectedProfileId);
  assert.equal(deprovisionRequest.params.credentialRef, expectedCredentialRef);
  assert.equal(await controller.pluginManager.getSecret(PLUGIN_ID, "authDemoApiKey"), null);

  // Old Hosts without harnessAuth are rejected clearly.
  rt.info.capabilities.harnessAuth = false;
  const unsupported = await controller.harnessSettingsAction(PLUGIN_ID, { id: "auth-login:login", values: {} }, {});
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.error, /Host/);
  assert.match(unsupported.error, /登录/);
  rt.info.capabilities.harnessAuth = true;

  // Start sign-in: sends the plugin command, Host profile binding and loginId.
  const started = await controller.harnessSettingsAction(PLUGIN_ID, { id: "auth-login:login", values: {} }, {});
  assert.equal(started.ok, true, started.error);
  const loginRequest = hostRequests.find(
    (item) => item.method === "harness.auth" && item.params.wait !== true,
  );
  assert.ok(loginRequest);
  assert.equal(loginRequest.params.command, "auth-demo");
  assert.deepEqual(loginRequest.params.args, ["login", "--device"]);
  assert.equal(loginRequest.params.pluginId, PLUGIN_ID);
  assert.equal(loginRequest.params.harnessId, "authdemo");
  assert.equal(loginRequest.params.methodId, "login");
  assert.equal(
    loginRequest.params.profileId,
    expectedProfileId,
    "sign-in targets the same managed Profile binding as real sessions",
  );
  assert.equal(loginRequest.params.credentialRef, expectedCredentialRef);
  assert.ok(loginRequest.params.loginId);
  const loginId = loginRequest.params.loginId;

  // Another start while running is rejected.
  const duplicate = await controller.harnessSettingsAction(PLUGIN_ID, { id: "auth-login:login", values: {} }, {});
  assert.equal(duplicate.ok, false);

  // Stream output + URL/code; the page polls, exposes an open-URL action and
  // shows the input form while the job is running.
  controller.onHostNotification(profileId, {
    method: "harness.authProgress",
    params: {
      loginId,
      pluginId: PLUGIN_ID,
      harnessId: "authdemo",
      methodId: "login",
      phase: "running",
      chunk: "\u001b[32mOpen https://example.test/sign-in\u001b[0m\nEnter CODE-1234\n",
    },
  });
  const runningView = await controller.renderHarnessSettings(PLUGIN_ID, {});
  assert.equal(runningView.view.autoRefreshMs, 1000);
  const openAction = runningView.view.actions.find((action) => action.openUrl === "https://example.test/sign-in");
  assert.ok(openAction);
  assert.ok(
    findSections(runningView.view, "form").some((section) => section.id === `auth-input:${loginId}`),
    "running sign-in shows an input form",
  );
  assert.ok(
    runningView.view.sections.some(
      (section) => section.type === "notice" && /CODE-1234/.test(section.text) && /example\.test/.test(section.text),
    ),
  );
  const runningItem = findSections(runningView.view, "list")
    .flatMap((section) => section.items)
    .find((item) => item.id === "login");
  assert.equal(runningItem.action.id, `auth-cancel:${loginId}`);
  assert.equal(runningItem.meta, "正在登录");

  // Forward verification code.
  const sent = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: `auth-input:${loginId}`, values: { input: "CODE-1234" } },
    {},
  );
  assert.equal(sent.ok, true, sent.error);
  const inputRequest = hostRequests.find((item) => item.method === "harness.authInput");
  assert.deepEqual(inputRequest.params, { loginId, input: "CODE-1234" });

  // Cancel the running job.
  const cancelled = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: `auth-cancel:${loginId}`, values: {} },
    {},
  );
  assert.equal(cancelled.ok, true, cancelled.error);
  const cancelRequest = hostRequests.find((item) => item.method === "harness.authCancel");
  assert.deepEqual(cancelRequest.params, { loginId });
  const cancelledView = await controller.renderHarnessSettings(PLUGIN_ID, {});
  assert.equal(cancelledView.view.autoRefreshMs, undefined);
  const cancelledItem = findSections(cancelledView.view, "list")
    .flatMap((section) => section.items)
    .find((item) => item.id === "login");
  assert.equal(cancelledItem.action.id, "auth-login:login");
  assert.equal(cancelledItem.meta, "登录已取消");

  // A second job fails on the Host; the page shows the failure.
  rt.info.capabilities.harnessAuth = true;
  const secondStart = await controller.harnessSettingsAction(PLUGIN_ID, { id: "auth-login:login", values: {} }, {});
  assert.equal(secondStart.ok, true, secondStart.error);
  const secondLoginId = hostRequests
    .filter((item) => item.method === "harness.auth" && item.params.wait !== true)
    .at(-1).params.loginId;
  controller.onHostNotification(profileId, {
    method: "harness.authProgress",
    params: {
      loginId: secondLoginId,
      pluginId: PLUGIN_ID,
      harnessId: "authdemo",
      methodId: "login",
      phase: "failed",
      error: "Sign-in command exited with code 3",
      exitCode: 3,
    },
  });
  const failedView = await controller.renderHarnessSettings(PLUGIN_ID, {});
  assert.ok(
    failedView.view.sections.some(
      (section) => section.type === "notice" && section.tone === "error" && /exited with code 3/.test(section.text),
    ),
  );
  const failedItem = findSections(failedView.view, "list")
    .flatMap((section) => section.items)
    .find((item) => item.id === "login");
  assert.equal(failedItem.meta, "登录失败");

  // Host exit marks running jobs as failed instead of leaving them spinning.
  const thirdStart = await controller.harnessSettingsAction(PLUGIN_ID, { id: "auth-login:login", values: {} }, {});
  assert.equal(thirdStart.ok, true, thirdStart.error);
  controller.failHarnessAuthJobsForHost(profileId, "Host disconnected");
  const offlineView = await controller.renderHarnessSettings(PLUGIN_ID, {});
  assert.equal(offlineView.view.autoRefreshMs, undefined);
  assert.ok(
    offlineView.view.sections.some(
      (section) => section.type === "notice" && section.tone === "error" && /Host disconnected/.test(section.text),
    ),
  );

  // An explicit credentialRef on the active Profile overrides the default
  // credential scope for health checks and subsequent auth requests.
  const explicitProfile = controller.rememberHarnessProfile(profileId, hostHarness, [{
    id: "model",
    name: "Model",
    type: "select",
    category: "model",
    currentValue: "auth-model",
    choices: [{ value: "auth-model", name: "Auth Model" }],
  }]);
  assert.ok(explicitProfile?.id);
  const savedProfile = await controller.harnessSettingsAction(
    PLUGIN_ID,
    {
      id: "profile-save",
      values: {
        profileId: explicitProfile.id,
        profileName: "Team profile",
        credentialRef: "team-shared",
      },
    },
    {},
  );
  assert.equal(savedProfile.ok, true, savedProfile.error);
  hostRequests.length = 0;
  const explicitHealth = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "health", values: {} },
    {},
  );
  assert.equal(explicitHealth.ok, true, explicitHealth.error);
  const explicitHealthCreate = hostRequests.find((item) => item.method === "session.create");
  assert.equal(explicitHealthCreate?.params.profileId, explicitProfile.id);
  assert.equal(explicitHealthCreate?.params.credentialRef, "team-shared");
  const explicitLogin = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "auth-login:login", values: {} },
    {},
  );
  assert.equal(explicitLogin.ok, true, explicitLogin.error);
  const explicitLoginRequest = hostRequests.find(
    (item) => item.method === "harness.auth" && item.params.wait !== true,
  );
  assert.ok(explicitLoginRequest);
  assert.equal(explicitLoginRequest.params.profileId, explicitProfile.id);
  assert.equal(explicitLoginRequest.params.credentialRef, "team-shared");
});

test("Harness settings auth guidance omits sign-in wording when only API key and Host config exist", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-auth-no-login-"));
  const noLoginSetup = {
    ...SETUP,
    auth: {
      methods: [SETUP.auth.methods[0], SETUP.auth.methods[2]],
    },
  };
  writeAuthPlugin(stateDir, noLoginSetup);
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const rendered = await controller.renderHarnessSettings(PLUGIN_ID, {});
  assert.equal(rendered.ok, true, rendered.error);
  const noticeText = rendered.view.sections
    .filter((section) => section.type === "notice")
    .map((section) => section.text)
    .join("\n");
  assert.match(noticeText, /API Key/);
  assert.match(noticeText, /Host/);
  assert.doesNotMatch(noticeText, /在下方登录|订阅登录|sign in below|Subscription sign-in/i);
  assert.doesNotMatch(noticeText, /登录方式/);

  const authList = findSections(rendered.view, "list").find((section) =>
    section.items.some((item) => item.id === "api-key"),
  );
  assert.ok(authList);
  assert.deepEqual(authList.items.map((item) => item.id), ["api-key", "host"]);
  assert.match(authList.hint, /API Key/);
  assert.match(authList.hint, /Host/);
  assert.doesNotMatch(authList.hint, /订阅登录|Subscription sign-in/i);

  const rows = findSections(rendered.view, "rows").flatMap((section) => section.items);
  const authRow = rows.find((item) => item.label === "认证");
  assert.ok(authRow);
  assert.match(authRow.hint, /API Key/);
  assert.match(authRow.hint, /Host/);
  assert.doesNotMatch(authRow.hint, /登录方式|sign-in method|sign in below/i);
});

test("Harness settings next step reflects a degraded health check and stays blocked offline", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-harness-health-next-"));
  writeAuthPlugin(stateDir);
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => controller.dispose());

  const profileId = controller.getSnapshot().activeProfileId;
  const profile = controller.state.profiles.find((item) => item.id === profileId);
  const hostHarness = {
    id: "authdemo",
    kind: "authdemo",
    name: "Auth Demo",
    source: "plugin",
    pluginId: PLUGIN_ID,
    command: "auth-demo",
    args: [],
    available: true,
    version: "1.0.0",
  };
  const rt = {
    status: "online",
    profile,
    agent: {
      async request(method) {
        if (method === "session.create") throw new Error("init failed");
        if (method === "session.close") return { ok: true };
        if (method === "harness.sync") return { ok: true, harnesses: [] };
        if (method === "harness.list") return { harnesses: [], warnings: [] };
        throw new Error(`Unexpected Host method: ${method}`);
      },
      stop() {},
    },
    info: {
      hostname: "auth-host",
      platform: "linux",
      home: tmpdir(),
      nodeRuntime: { available: true, source: "system", version: "v24.0.0" },
      capabilities: { harnessInstall: true, harnessAuth: true },
      harnesses: [hostHarness],
      warnings: [],
    },
    probe: null,
    harnessSyncError: null,
  };
  controller.connections.set(profileId, rt);
  const failedHealth = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "health", values: {} },
    {},
  );
  assert.equal(failedHealth.ok, false);
  const degraded = await controller.renderHarnessSettings(PLUGIN_ID, {});
  const degradedRows = findSections(degraded.view, "rows").flatMap((section) => section.items);
  assert.match(degradedRows.find((item) => item.label === "健康状态")?.value || "", /降级/);
  assert.equal(
    degradedRows.find((item) => item.label === "下一步")?.value,
    "先运行“检查健康状态”，再新建会话并选择模型",
  );
  rt.status = "offline";
  rt.agent = null;
  const offline = await controller.renderHarnessSettings(PLUGIN_ID, {});
  const offlineRows = findSections(offline.view, "rows").flatMap((section) => section.items);
  assert.equal(offlineRows.find((item) => item.label === "下一步")?.value, "请先连接 Host");
});
