// Codex browser OAuth loopback support:
// - parsing authorization URLs, loopback callback ports and device codes;
// - temporary SSH local port forwarding (localForwardArgs / startSshLocalForward);
// - Controller login jobs with device-code needsInput:false and browser loopback
//   tunnels on localhost and remote Hosts (fake ssh + cleanup on cancel/end/disconnect).

import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Controller,
  extractAuthCode,
  extractAuthUrl,
  extractLoopbackCallbackPort,
} from "../electron/lib/controller.mjs";
import { localForwardArgs, startSshLocalForward } from "../electron/lib/ssh.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const hostScriptPath = join(repoRoot, "host/host.mjs");
const pluginHostScriptPath = join(repoRoot, "electron/lib/plugin-host.mjs");
const skipOnWindows = process.platform === "win32";
const PLUGIN_ID = "test.loopback-auth";

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function isPortBindable(port) {
  return new Promise((resolve) => {
    const server = createNetServer();
    server.once("error", () => resolve(false));
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 30, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await predicate();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? `: ${lastError.message || lastError}` : ""}`,
  );
}

function httpHeadStatus(port) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, method: "HEAD", path: "/", timeout: 3000 },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("timeout", () => req.destroy(new Error("HTTP probe timed out")));
    req.on("error", reject);
    req.end();
  });
}

let fakeSshCounter = 0;

function writeFakeSsh(dir, config) {
  fakeSshCounter += 1;
  const id = fakeSshCounter;
  const scriptPath = join(dir, `fake-ssh-${id}.mjs`);
  const binaryPath = join(dir, `fake-ssh-${id}.sh`);
  const logPath = join(dir, `fake-ssh-${id}.log`);
  const pidPath = join(dir, `fake-ssh-${id}.pid`);
  const script = [
    `#!${process.execPath}`,
    'import { appendFileSync, writeFileSync } from "node:fs";',
    'import { createServer } from "node:http";',
    `const config = ${JSON.stringify({ ...config, logPath, pidPath })};`,
    "const args = process.argv.slice(2);",
    "appendFileSync(config.logPath, JSON.stringify({ pid: process.pid, args }) + '\\n');",
    "writeFileSync(config.pidPath, String(process.pid));",
    "if (config.mode === 'exit') {",
    "  const done = () => process.exit(config.exitCode ?? 3);",
    "  if (config.stderr) {",
    "    process.stderr.write(config.stderr, done);",
    "    setTimeout(done, 1000);",
    "  } else {",
    "    done();",
    "  }",
    "} else if (config.mode === 'hang') {",
    "  setInterval(() => {}, 1000);",
    "} else {",
    "  const index = args.indexOf('-L');",
    "  const spec = index >= 0 ? args[index + 1] || '' : '';",
    "  const match = /^127\\.0\\.0\\.1:(\\d+):/.exec(spec);",
    "  const port = match ? Number(match[1]) : 0;",
    "  if (!port) {",
    "    process.stderr.write('fake ssh: missing -L port\\n', () => process.exit(5));",
    "  } else {",
    "    setTimeout(() => {",
    "      const server = createServer((req, res) => {",
    "        res.writeHead(404, { 'Content-Type': 'text/plain' });",
    "        res.end('not found');",
    "      });",
    "      server.on('error', (error) => {",
    "        process.stderr.write('fake ssh listen failed: ' + error.message + '\\n', () => process.exit(4));",
    "      });",
    "      server.listen(port, '127.0.0.1');",
    "    }, config.delayMs || 0);",
    "  }",
    "}",
    "",
  ].join("\n");
  writeFileSync(scriptPath, script);
  writeFileSync(
    binaryPath,
    `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(scriptPath)} "$@"\n`,
  );
  chmodSync(binaryPath, 0o755);
  return { binary: binaryPath, logPath, pidPath, scriptPath };
}

function readFakeSshEntries(fake) {
  if (!existsSync(fake.logPath)) return [];
  return readFileSync(fake.logPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function readFakeSshLastPid(fake) {
  const entries = readFakeSshEntries(fake);
  if (entries.length) return entries.at(-1).pid;
  try {
    return Number(readFileSync(fake.pidPath, "utf8").trim());
  } catch {
    return null;
  }
}

function trackFakeSsh(t, fake) {
  t.after(() => {
    for (const entry of readFakeSshEntries(fake)) {
      if (isProcessAlive(entry.pid)) {
        try {
          process.kill(entry.pid, "SIGKILL");
        } catch {
          /* ignore */
        }
      }
    }
  });
}

function writeAuthPlugin(stateDir, setup) {
  const pluginsRoot = join(stateDir, "plugins");
  const dir = join(pluginsRoot, "loopback-auth");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify(
      {
        id: PLUGIN_ID,
        name: "Loopback Auth Demo 插件",
        version: "1.0.0",
        description: "Loopback auth demo",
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

async function createAuthController(t, setup) {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-auth-loopback-"));
  writeAuthPlugin(stateDir, setup);
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath,
    pluginHostScriptPath,
    appVersion: "0.1.0",
  });
  controller.load();
  await controller.pluginManager.waitReady();
  t.after(() => {
    controller.dispose();
    try {
      rmSync(stateDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
  return { controller, stateDir };
}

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

function makeRuntime({ profile, sshBinary } = {}) {
  const requests = [];
  const agent = {
    connection: sshBinary ? { sshBinary } : undefined,
    async request(method, params) {
      requests.push({ method, params });
      if (method === "harness.sync") {
        return { ok: true, harnesses: params.harnesses.map((item) => item.harness.id) };
      }
      if (method === "harness.list") return { harnesses: [], warnings: [] };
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
      if (method === "harness.authInput" || method === "harness.authCancel") {
        return { ok: true };
      }
      if (method === "session.create") return { sessionId: "health-session", configOptions: [] };
      if (method === "session.close") return { ok: true };
      if (method === "bye") return { ok: true };
      throw new Error(`Unexpected Host method: ${method}`);
    },
    stop() {},
  };
  const rt = {
    status: "online",
    profile,
    agent,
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
  return { rt, requests, agent };
}

function startProgress(controller, profileId, loginId, methodId, chunk) {
  controller.onHostNotification(profileId, {
    method: "harness.authProgress",
    params: {
      loginId,
      pluginId: PLUGIN_ID,
      harnessId: "authdemo",
      methodId,
      phase: "running",
      chunk,
    },
  });
}

function findAuthForm(view) {
  return (view.sections || []).some(
    (section) => section.type === "form" && String(section.id || "").startsWith("auth-input:"),
  );
}

test("sign-in output parsers prefer the auth URL and parse loopback ports and device codes", () => {
  const browserUrl =
    "https://auth.openai.com/oauth/authorize?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=abc";
  const browserOutput = [
    "Starting local login server on http://localhost:1455.",
    "Open this URL in your browser:",
    browserUrl,
    "",
  ].join("\n");
  assert.equal(extractAuthUrl(browserOutput), browserUrl);
  assert.equal(extractLoopbackCallbackPort(browserOutput), 1455);
  assert.equal(
    extractAuthUrl("Open http://localhost:1455/auth/callback to finish sign-in."),
    "http://localhost:1455/auth/callback",
  );
  assert.equal(
    extractLoopbackCallbackPort(
      "Open https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A53682%2Fauth%2Fcallback&state=1",
    ),
    53682,
  );
  assert.equal(
    extractLoopbackCallbackPort(
      "Visit https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A1456%2Fauth%2Fcallback",
    ),
    1456,
  );
  assert.equal(
    extractLoopbackCallbackPort(
      "Open https://auth.openai.com/oauth/authorize?redirect_uri=http://127.0.0.1:12345/auth/callback&state=1",
    ),
    12345,
  );
  assert.equal(
    extractLoopbackCallbackPort("Starting local login server on http://localhost:43210."),
    43210,
  );
  assert.equal(
    extractLoopbackCallbackPort("Open http://[::1]:1457/auth/callback"),
    1457,
  );
  assert.equal(
    extractLoopbackCallbackPort("Open https://auth.openai.com/oauth/authorize?state=abc"),
    null,
  );

  const deviceOutput = [
    "\u001b[32mWelcome to Codex\u001b[0m",
    "1. Open this link in your browser",
    "   https://auth.openai.com/codex/device",
    "2. Enter this one-time code  (expires in 15 minutes)",
    "   YD09-S8H9Q",
    "",
  ].join("\n");
  assert.equal(extractAuthUrl(deviceOutput), "https://auth.openai.com/codex/device");
  assert.equal(extractAuthCode(deviceOutput), "YD09-S8H9Q");
  assert.equal(
    extractAuthCode("2. Enter this one-time code\n\n  \u001b[1mABCD-12345\u001b[0m\n"),
    "ABCD-12345",
  );
  assert.equal(extractAuthCode("2. Enter this one-time code\n  YD09-S8H9Q.\n"), "YD09-S8H9Q");
  assert.equal(extractAuthCode("Open https://example.test/ABCD-EFGH"), null);
  assert.equal(extractAuthCode("device-code sign-in\nordinary words only"), null);
  assert.equal(extractAuthCode("no code here"), null);
});

test("localForwardArgs builds dedicated ssh local-forward arguments", () => {
  const manual = { mode: "manual", host: "10.0.0.5", port: 2222, user: "alice" };
  const args = localForwardArgs(manual, { localPort: 1455 });
  assert.ok(args.includes("-N"));
  const oIndex = args.indexOf("-o");
  assert.ok(oIndex >= 0);
  assert.ok(args.includes("ExitOnForwardFailure=yes"));
  const lIndex = args.indexOf("-L");
  assert.ok(lIndex >= 0);
  assert.equal(args[lIndex + 1], "127.0.0.1:1455:127.0.0.1:1455");
  assert.equal(args.at(-1), "alice@10.0.0.5");

  const custom = localForwardArgs(
    { mode: "alias", alias: "buildbox" },
    { localPort: 7777, remoteHost: "127.0.0.2", remotePort: 8888 },
  );
  assert.equal(custom[custom.indexOf("-L") + 1], "127.0.0.1:7777:127.0.0.2:8888");
  assert.equal(custom.at(-1), "buildbox");

  for (const bad of [0, 65536, -1, 1.5, "abc"]) {
    assert.throws(
      () => localForwardArgs(manual, { localPort: bad }),
      (error) => error?.code === "EINVAL",
    );
  }
});

test("startSshLocalForward waits for the forwarded response and close is idempotent", { skip: skipOnWindows }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-fake-ssh-"));
  const port = await getFreePort();
  const fake = writeFakeSsh(dir, { mode: "listen", delayMs: 120 });
  trackFakeSsh(t, fake);
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
  const profile = { mode: "manual", host: "10.0.0.5", port: 22, user: "root" };
  const handle = await startSshLocalForward(profile, {
    localPort: port,
    binary: fake.binary,
    timeoutMs: 5000,
    probeTimeoutMs: 300,
  });
  assert.equal(handle.localPort, port);
  assert.equal(handle.remotePort, port);
  assert.equal(await httpHeadStatus(port), 404);
  const entries = readFakeSshEntries(fake);
  assert.equal(entries.length, 1);
  const args = entries[0].args;
  assert.ok(args.includes("-N"));
  assert.ok(args.includes("ExitOnForwardFailure=yes"));
  assert.equal(args[args.indexOf("-L") + 1], `127.0.0.1:${port}:127.0.0.1:${port}`);
  const pid = entries[0].pid;
  await Promise.all([handle.close(), handle.close()]);
  await waitFor(() => !isProcessAlive(pid), { label: "fake ssh exit after close" });
  await waitFor(() => isPortBindable(port), { label: "local port release after close" });
});

test("startSshLocalForward reports ELOCALPORT when the local port is already in use", async () => {
  const port = await getFreePort();
  const blocker = createNetServer();
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen({ host: "127.0.0.1", port, exclusive: true }, resolve);
  });
  try {
    const profile = { mode: "manual", host: "10.0.0.5", port: 22, user: "root" };
    await assert.rejects(
      startSshLocalForward(profile, {
        localPort: port,
        binary: join(tmpdir(), "acp-remote-definitely-missing-ssh-for-port-check"),
        timeoutMs: 1000,
      }),
      (error) => error?.code === "ELOCALPORT",
    );
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }
});

test("startSshLocalForward reports stderr tails, ENOENT, timeouts, and cleans up ssh children", { skip: skipOnWindows }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-fake-ssh-fail-"));
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
  const profile = { mode: "manual", host: "10.0.0.5", port: 22, user: "root" };

  const exitPort = await getFreePort();
  const exitFake = writeFakeSsh(dir, {
    mode: "exit",
    exitCode: 3,
    stderr: "channel 0: open failed: connect failed\nfake-ssh-token=supersecret\n",
  });
  trackFakeSsh(t, exitFake);
  await assert.rejects(
    startSshLocalForward(profile, {
      localPort: exitPort,
      binary: exitFake.binary,
      timeoutMs: 3000,
      probeTimeoutMs: 100,
    }),
    (error) => {
      assert.equal(error?.code, "ESSH");
      assert.match(error.message, /open failed: connect failed/);
      assert.match(error.message, /fake-ssh-token=\*\*\*/);
      assert.doesNotMatch(error.message, /supersecret/);
      return true;
    },
  );
  const exitPid = readFakeSshLastPid(exitFake);
  if (exitPid) await waitFor(() => !isProcessAlive(exitPid), { label: "early-exit child cleanup" });
  await waitFor(() => isPortBindable(exitPort), { label: "early-exit port cleanup" });

  const timeoutPort = await getFreePort();
  const hangFake = writeFakeSsh(dir, { mode: "hang" });
  trackFakeSsh(t, hangFake);
  await assert.rejects(
    startSshLocalForward(profile, {
      localPort: timeoutPort,
      binary: hangFake.binary,
      timeoutMs: 300,
      probeTimeoutMs: 100,
    }),
    (error) => error?.code === "ETIMEDOUT" && /timed out/i.test(error.message),
  );
  const hangPid = readFakeSshLastPid(hangFake);
  assert.ok(hangPid, "fake timeout ssh was spawned");
  await waitFor(() => !isProcessAlive(hangPid), { label: "timeout child cleanup" });
  await waitFor(() => isPortBindable(timeoutPort), { label: "timeout port cleanup" });

  const missingPort = await getFreePort();
  await assert.rejects(
    startSshLocalForward(profile, {
      localPort: missingPort,
      binary: join(dir, "definitely-missing-ssh"),
      timeoutMs: 1000,
      probeTimeoutMs: 100,
    }),
    (error) => {
      assert.equal(error?.code, "ENOENT");
      assert.match(error.message, /ssh/i);
      assert.match(error.message, /PATH|OpenSSH/i);
      return true;
    },
  );
});

test("device-code sign-in hides the generic input form, exposes copy/open actions and code notice; legacy login keeps the form", async (t) => {
  const setup = {
    auth: {
      methods: [
        {
          id: "device",
          kind: "login",
          label: "Device sign-in",
          command: "auth-demo",
          args: ["login", "--device-auth"],
          needsInput: false,
        },
        {
          id: "legacy",
          kind: "login",
          label: "Legacy sign-in",
          command: "auth-demo",
          args: ["login"],
        },
      ],
    },
  };
  const { controller } = await createAuthController(t, setup);
  const profileId = controller.getSnapshot().activeProfileId;
  const profile = controller.state.profiles.find((item) => item.id === profileId);
  const { rt, requests } = makeRuntime({ profile });
  controller.connections.set(profileId, rt);

  const started = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "auth-login:device", values: {} },
    {},
  );
  assert.equal(started.ok, true, started.error);
  const loginRequest = requests.find((item) => item.method === "harness.auth");
  assert.equal(loginRequest.params.methodId, "device");
  const loginId = loginRequest.params.loginId;
  const job = controller.harnessAuthJobs.get(loginId);
  assert.equal(job.loopback, false);
  assert.equal(job.needsInput, false);
  assert.equal(job.tunnel, null);
  assert.equal(job.callbackPort, null);

  const deviceChunk = [
    "\u001b[32mWelcome to Codex\u001b[0m",
    "1. Open this link in your browser",
    "   https://auth.openai.com/codex/device",
    "2. Enter this one-time code  (expires in 15 minutes)",
    "   YD09-S8H9Q",
    "",
  ].join("\n");
  startProgress(controller, profileId, loginId, "device", deviceChunk);
  startProgress(controller, profileId, loginId, "device", deviceChunk);
  const view = (await controller.renderHarnessSettings(PLUGIN_ID, {})).view;
  const openAction = view.actions.find(
    (action) => action.openUrl === "https://auth.openai.com/codex/device",
  );
  assert.ok(openAction, "device-code URL action is shown");
  const copyActions = view.actions.filter((action) => action.id === "auth-copy-code:device");
  assert.equal(copyActions.length, 1);
  assert.equal(copyActions[0].copyText, "YD09-S8H9Q");
  assert.match(copyActions[0].label, /复制验证码|Copy code/);
  const codeNotice = view.sections.find(
    (section) =>
      section.type === "notice" &&
      section.tone === "info" &&
      /一次性验证码|One-time code/.test(section.text) &&
      section.text.includes("YD09-S8H9Q"),
  );
  assert.ok(codeNotice, "one-time code notice is shown");
  assert.equal(findAuthForm(view), false, "needsInput:false hides the generic input form");
  assert.ok(
    view.sections.some(
      (section) =>
        section.type === "notice" && section.text.includes("https://auth.openai.com/codex/device"),
    ),
    "raw sign-in output remains visible",
  );
  const cancelled = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: `auth-cancel:${loginId}`, values: {} },
    {},
  );
  assert.equal(cancelled.ok, true, cancelled.error);
  assert.equal(job.status, "cancelled");
  assert.equal(job.tunnel, null);

  // A login method without needsInput keeps the existing input form and
  // verification-code forwarding behavior.
  const legacyStarted = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "auth-login:legacy", values: {} },
    {},
  );
  assert.equal(legacyStarted.ok, true, legacyStarted.error);
  const legacyRequest = requests
    .filter((item) => item.method === "harness.auth" && item.params.methodId === "legacy")
    .at(-1);
  const legacyLoginId = legacyRequest.params.loginId;
  startProgress(controller, profileId, legacyLoginId, "legacy", "Open https://example.test/legacy\n");
  const legacyView = (await controller.renderHarnessSettings(PLUGIN_ID, {})).view;
  assert.ok(
    legacyView.sections.some(
      (section) => section.type === "form" && section.id === `auth-input:${legacyLoginId}`,
    ),
    "legacy login still shows the input form",
  );
  const sent = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: `auth-input:${legacyLoginId}`, values: { input: "CODE-1234" } },
    {},
  );
  assert.equal(sent.ok, true, sent.error);
  const inputRequest = requests.find((item) => item.method === "harness.authInput");
  assert.deepEqual(inputRequest.params, { loginId: legacyLoginId, input: "CODE-1234" });
  await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: `auth-cancel:${legacyLoginId}`, values: {} },
    {},
  );
});

test("browser loopback sign-in on localhost marks the local callback ready and cleans up on completion/cancel", async (t) => {
  const setup = {
    auth: {
      methods: [
        {
          id: "browser",
          kind: "login",
          label: "Browser sign-in",
          command: "auth-demo",
          args: ["login"],
          loopback: true,
          needsInput: false,
        },
      ],
    },
  };
  const { controller } = await createAuthController(t, setup);
  const profileId = controller.getSnapshot().activeProfileId;
  const profile = controller.state.profiles.find((item) => item.id === profileId);
  const { rt, requests } = makeRuntime({ profile });
  controller.connections.set(profileId, rt);
  const authUrl =
    "https://auth.openai.com/oauth/authorize?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=local";

  const started = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "auth-login:browser", values: {} },
    {},
  );
  assert.equal(started.ok, true, started.error);
  const loginId = requests.find((item) => item.method === "harness.auth").params.loginId;
  const job = controller.harnessAuthJobs.get(loginId);
  assert.equal(job.loopback, true);
  assert.equal(job.needsInput, false);
  startProgress(
    controller,
    profileId,
    loginId,
    "browser",
    `Starting local login server on http://localhost:1455.\nOpen ${authUrl}\n`,
  );
  assert.deepEqual(job.tunnel, {
    status: "ready",
    mode: "local",
    port: 1455,
    localPort: 1455,
    handle: null,
  });
  const view = (await controller.renderHarnessSettings(PLUGIN_ID, {})).view;
  const openAction = view.actions.find((action) => action.id === "auth-open:browser");
  assert.ok(openAction);
  assert.ok(openAction.openUrl.startsWith("https://auth.openai.com/oauth/authorize"));
  assert.equal(openAction.openUrl.includes("localhost"), false);
  assert.equal(findAuthForm(view), false);
  assert.equal(
    view.sections.some(
      (section) => section.type === "notice" && /Preparing local browser callback port|正在准备浏览器登录回调端口/.test(section.text),
    ),
    false,
  );

  controller.onHostNotification(profileId, {
    method: "harness.authProgress",
    params: {
      loginId,
      pluginId: PLUGIN_ID,
      harnessId: "authdemo",
      methodId: "browser",
      phase: "succeeded",
      exitCode: 0,
    },
  });
  assert.equal(job.status, "succeeded");
  assert.equal(job.tunnel, null);
  const succeededView = (await controller.renderHarnessSettings(PLUGIN_ID, {})).view;
  assert.ok(
    succeededView.sections.some(
      (section) =>
        section.type === "notice" &&
        /Sign-in completed|登录已完成/.test(section.text),
    ),
  );
  const succeededItem = succeededView.sections
    .filter((section) => section.type === "list")
    .flatMap((section) => section.items)
    .find((item) => item.id === "browser");
  assert.equal(succeededItem.action.id, "auth-login:browser");
  assert.match(succeededItem.action.label, /重新登录|Sign in again/);

  // Auth URL without a callback port still marks local ready on localhost.
  const secondStart = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "auth-login:browser", values: {} },
    {},
  );
  assert.equal(secondStart.ok, true, secondStart.error);
  const secondId = requests
    .filter((item) => item.method === "harness.auth")
    .at(-1).params.loginId;
  const secondJob = controller.harnessAuthJobs.get(secondId);
  startProgress(
    controller,
    profileId,
    secondId,
    "browser",
    "Open https://auth.openai.com/oauth/authorize?state=no-port\n",
  );
  assert.equal(secondJob.tunnel?.status, "ready");
  assert.equal(secondJob.tunnel?.mode, "local");
  assert.equal(secondJob.tunnel?.port, null);
  const secondView = (await controller.renderHarnessSettings(PLUGIN_ID, {})).view;
  assert.ok(secondView.actions.some((action) => action.id === "auth-open:browser"));
  const cancelled = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: `auth-cancel:${secondId}`, values: {} },
    {},
  );
  assert.equal(cancelled.ok, true, cancelled.error);
  assert.equal(secondJob.status, "cancelled");
  assert.equal(secondJob.tunnel, null);
});

test("remote browser loopback starts a temporary ssh local forward and cleans it up on cancel, completion and disconnect", { skip: skipOnWindows }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-controller-loopback-"));
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
  const port = await getFreePort();
  const fake = writeFakeSsh(dir, { mode: "listen", delayMs: 180 });
  trackFakeSsh(t, fake);
  const setup = {
    auth: {
      methods: [
        {
          id: "browser",
          kind: "login",
          label: "Browser sign-in",
          command: "auth-demo",
          args: ["login"],
          loopback: true,
          needsInput: false,
        },
      ],
    },
  };
  const { controller } = await createAuthController(t, setup);
  const remoteProfile = {
    id: "remote-loopback",
    name: "Remote Loopback Host",
    mode: "manual",
    alias: "",
    host: "10.0.0.5",
    port: 22,
    user: "root",
    identityFile: "",
    knownHostsFile: "",
  };
  controller.state.profiles.push(remoteProfile);
  const { rt, requests } = makeRuntime({
    profile: remoteProfile,
    sshBinary: fake.binary,
  });
  controller.connections.set(remoteProfile.id, rt);
  const input = { profileId: remoteProfile.id };
  const authUrl = `https://auth.openai.com/oauth/authorize?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A${port}%2Fauth%2Fcallback&state=remote`;
  const chunk = `Starting local login server on http://localhost:${port}.\nOpen ${authUrl}\n`;

  // 1. Cancel while ready closes the fake ssh process and releases the port.
  const started = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "auth-login:browser", values: {} },
    input,
  );
  assert.equal(started.ok, true, started.error);
  const loginId = requests
    .filter((item) => item.method === "harness.auth" && item.params.wait !== true)
    .at(-1).params.loginId;
  const job = controller.harnessAuthJobs.get(loginId);
  assert.equal(job.loopback, true);
  assert.equal(job.needsInput, false);
  assert.equal(job.tunnel, null);
  startProgress(controller, remoteProfile.id, loginId, "browser", chunk);
  assert.equal(job.tunnel?.status, "starting");
  assert.equal(job.tunnel?.mode, "remote");
  assert.equal(job.callbackPort, port);
  const startingView = (await controller.renderHarnessSettings(PLUGIN_ID, input)).view;
  assert.equal(
    startingView.actions.some((action) => action.openUrl?.includes("auth.openai.com")),
    false,
    "open action stays hidden while the tunnel is starting",
  );
  assert.ok(
    startingView.sections.some(
      (section) =>
        section.type === "notice" &&
        section.tone === "info" &&
        /Preparing local browser callback port|正在准备浏览器登录回调端口/.test(section.text),
    ),
    "starting notice explains the callback port preparation",
  );
  assert.equal(findAuthForm(startingView), false);

  await waitFor(() => job.tunnel?.status === "ready", { label: "remote tunnel ready" });
  assert.equal(job.tunnel.mode, "remote");
  assert.equal(job.tunnel.port, port);
  assert.ok(job.tunnel.handle);
  assert.equal(await httpHeadStatus(port), 404);
  const entries = readFakeSshEntries(fake);
  assert.equal(entries.length, 1);
  assert.ok(entries[0].args.includes("-N"));
  assert.ok(entries[0].args.includes("ExitOnForwardFailure=yes"));
  assert.equal(
    entries[0].args[entries[0].args.indexOf("-L") + 1],
    `127.0.0.1:${port}:127.0.0.1:${port}`,
  );
  const firstPid = entries[0].pid;
  // Repeated output on the same port must not spawn another tunnel.
  startProgress(controller, remoteProfile.id, loginId, "browser", chunk);
  assert.equal(readFakeSshEntries(fake).length, 1);

  const readyView = (await controller.renderHarnessSettings(PLUGIN_ID, input)).view;
  const openAction = readyView.actions.find((action) => action.id === "auth-open:browser");
  assert.ok(openAction, "open action appears once the tunnel is ready");
  assert.ok(openAction.openUrl.startsWith("https://auth.openai.com/oauth/authorize"));
  assert.equal(openAction.openUrl.includes(`localhost:${port}`), false);
  assert.equal(openAction.primary, true);
  assert.equal(
    readyView.sections.some(
      (section) =>
        section.type === "notice" &&
        /Preparing local browser callback port|正在准备浏览器登录回调端口/.test(section.text),
    ),
    false,
  );
  const cancelled = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: `auth-cancel:${loginId}`, values: {} },
    input,
  );
  assert.equal(cancelled.ok, true, cancelled.error);
  assert.equal(job.status, "cancelled");
  assert.equal(job.tunnel, null);
  await waitFor(() => !isProcessAlive(firstPid), { label: "fake ssh gone after cancel" });
  await waitFor(() => isPortBindable(port), { label: "port released after cancel" });

  // 2. Completion (succeeded) closes the tunnel.
  const secondStart = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "auth-login:browser", values: {} },
    input,
  );
  assert.equal(secondStart.ok, true, secondStart.error);
  const secondId = requests
    .filter((item) => item.method === "harness.auth" && item.params.wait !== true)
    .at(-1).params.loginId;
  const secondJob = controller.harnessAuthJobs.get(secondId);
  startProgress(controller, remoteProfile.id, secondId, "browser", chunk);
  await waitFor(() => secondJob.tunnel?.status === "ready", { label: "second tunnel ready" });
  const secondPid = readFakeSshEntries(fake).at(-1).pid;
  controller.onHostNotification(remoteProfile.id, {
    method: "harness.authProgress",
    params: {
      loginId: secondId,
      pluginId: PLUGIN_ID,
      harnessId: "authdemo",
      methodId: "browser",
      phase: "succeeded",
      exitCode: 0,
    },
  });
  assert.equal(secondJob.status, "succeeded");
  assert.equal(secondJob.tunnel, null);
  await waitFor(() => !isProcessAlive(secondPid), { label: "fake ssh gone after success" });
  await waitFor(() => isPortBindable(port), { label: "port released after success" });
  const finalView = (await controller.renderHarnessSettings(PLUGIN_ID, input)).view;
  assert.equal(
    finalView.actions.some((action) => action.openUrl?.includes("auth.openai.com")),
    false,
    "completed tunnel no longer offers the open action",
  );

  // 3. Host disconnect fails the running job and closes the tunnel.
  const thirdStart = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "auth-login:browser", values: {} },
    input,
  );
  assert.equal(thirdStart.ok, true, thirdStart.error);
  const thirdId = requests
    .filter((item) => item.method === "harness.auth" && item.params.wait !== true)
    .at(-1).params.loginId;
  const thirdJob = controller.harnessAuthJobs.get(thirdId);
  startProgress(controller, remoteProfile.id, thirdId, "browser", chunk);
  await waitFor(() => thirdJob.tunnel?.status === "ready", { label: "third tunnel ready" });
  const thirdPid = readFakeSshEntries(fake).at(-1).pid;
  await controller.disconnect(remoteProfile.id);
  assert.equal(thirdJob.status, "failed");
  assert.equal(thirdJob.tunnel, null);
  await waitFor(() => !isProcessAlive(thirdPid), { label: "fake ssh gone after disconnect" });
  await waitFor(() => isPortBindable(port), { label: "port released after disconnect" });
});

test("remote browser loopback shows a device-code fallback error when the callback port is occupied or the tunnel fails", { skip: skipOnWindows }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-controller-loopback-fail-"));
  t.after(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });
  const setup = {
    auth: {
      methods: [
        {
          id: "browser",
          kind: "login",
          label: "Browser sign-in",
          command: "auth-demo",
          args: ["login"],
          loopback: true,
          needsInput: false,
        },
      ],
    },
  };
  const { controller } = await createAuthController(t, setup);
  const remoteProfile = {
    id: "remote-loopback-fail",
    name: "Remote Loopback Fail Host",
    mode: "manual",
    alias: "",
    host: "10.0.0.6",
    port: 22,
    user: "root",
    identityFile: "",
    knownHostsFile: "",
  };
  controller.state.profiles.push(remoteProfile);
  const input = { profileId: remoteProfile.id };

  // ELOCALPORT: an existing local listener must produce the fallback error
  // without spawning ssh and without exposing the open action.
  const occupiedPort = await getFreePort();
  const blocker = createNetServer();
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen({ host: "127.0.0.1", port: occupiedPort, exclusive: true }, resolve);
  });
  const occupiedFake = writeFakeSsh(dir, { mode: "exit", exitCode: 9, stderr: "should not run" });
  trackFakeSsh(t, occupiedFake);
  const occupiedRuntime = makeRuntime({
    profile: remoteProfile,
    sshBinary: occupiedFake.binary,
  });
  controller.connections.set(remoteProfile.id, occupiedRuntime.rt);
  try {
    const started = await controller.harnessSettingsAction(
      PLUGIN_ID,
      { id: "auth-login:browser", values: {} },
      input,
    );
    assert.equal(started.ok, true, started.error);
    const loginId = occupiedRuntime.requests
      .filter((item) => item.method === "harness.auth")
      .at(-1).params.loginId;
    const job = controller.harnessAuthJobs.get(loginId);
    const authUrl = `https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A${occupiedPort}%2Fauth%2Fcallback`;
    startProgress(
      controller,
      remoteProfile.id,
      loginId,
      "browser",
      `Starting local login server on http://localhost:${occupiedPort}.\nOpen ${authUrl}\n`,
    );
    await waitFor(() => job.tunnel?.status === "failed", { label: "occupied port failure" });
    assert.match(job.tunnel.error, /已被占用|already in use/);
    assert.match(job.tunnel.error, /设备码|device-code|device code/i);
    const view = (await controller.renderHarnessSettings(PLUGIN_ID, input)).view;
    const errorNotice = view.sections.find(
      (section) =>
        section.type === "notice" &&
        section.tone === "error" &&
        /已被占用|already in use/.test(section.text),
    );
    assert.ok(errorNotice, "occupied callback port shows an error notice");
    assert.match(errorNotice.text, /设备码|device-code|device code/i);
    assert.equal(
      view.actions.some((action) => action.openUrl?.includes("auth.openai.com")),
      false,
      "open action is hidden when the callback port is occupied",
    );
    assert.equal(readFakeSshEntries(occupiedFake).length, 0, "ssh is not spawned for ELOCALPORT");
    await controller.harnessSettingsAction(
      PLUGIN_ID,
      { id: `auth-cancel:${loginId}`, values: {} },
      input,
    );
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
  }

  // Early ssh exit: stderr tail is shown and the device-code fallback hint appears.
  const failPort = await getFreePort();
  const exitFake = writeFakeSsh(dir, {
    mode: "exit",
    exitCode: 2,
    stderr: "channel 0: open failed: connect failed: fake-ssh-stderr-xyz\n",
  });
  trackFakeSsh(t, exitFake);
  const failRuntime = makeRuntime({
    profile: remoteProfile,
    sshBinary: exitFake.binary,
  });
  controller.connections.set(remoteProfile.id, failRuntime.rt);
  const started = await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: "auth-login:browser", values: {} },
    input,
  );
  assert.equal(started.ok, true, started.error);
  const loginId = failRuntime.requests
    .filter((item) => item.method === "harness.auth")
    .at(-1).params.loginId;
  const job = controller.harnessAuthJobs.get(loginId);
  const authUrl = `https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A${failPort}%2Fauth%2Fcallback`;
  startProgress(
    controller,
    remoteProfile.id,
    loginId,
    "browser",
    `Starting local login server on http://localhost:${failPort}.\nOpen ${authUrl}\n`,
  );
  await waitFor(() => job.tunnel?.status === "failed", { label: "early ssh exit failure" });
  assert.match(job.tunnel.error, /fake-ssh-stderr-xyz/);
  assert.match(job.tunnel.error, /设备码|device-code|device code/i);
  const failView = (await controller.renderHarnessSettings(PLUGIN_ID, input)).view;
  const failErrorNotice = failView.sections.find(
    (section) =>
      section.type === "notice" &&
      section.tone === "error" &&
      section.text.includes("fake-ssh-stderr-xyz"),
  );
  assert.ok(failErrorNotice, "tunnel failure notice includes the ssh error reason");
  assert.match(failErrorNotice.text, /设备码|device-code|device code/i);
  assert.equal(
    failView.actions.some((action) => action.openUrl?.includes("auth.openai.com")),
    false,
    "open action is hidden when the tunnel fails",
  );
  const failPid = readFakeSshLastPid(exitFake);
  if (failPid) await waitFor(() => !isProcessAlive(failPid), { label: "failed ssh exit" });
  await controller.harnessSettingsAction(
    PLUGIN_ID,
    { id: `auth-cancel:${loginId}`, values: {} },
    input,
  );
});
