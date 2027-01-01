// Test helpers: throwaway sshd on loopback with an isolated HOME.
// Only used by tests. Never touches the user's SSH config or real home.

import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MOCK_AGENT_PATH = fileURLToPath(new URL("./mock-acp-agent.mjs", import.meta.url));
const HOST_SCRIPT_PATH = fileURLToPath(new URL("../host/host.mjs", import.meta.url));
export const MOCK_HARNESS_PLUGIN_ID = "official.mock-harness";
export const MOCK_HARNESS_PLUGIN_VERSION = "0.0.1";
export const MOCK_HARNESS_NAME = "Mock ACP Agent";
const MOCK_AGENT_VERSION_ARGS = [MOCK_AGENT_PATH, "--version"];

/**
 * Poll `fn` until it returns a truthy value. Throws after `timeoutMs` with
 * `label` in the message so timing failures are diagnosable.
 */
export async function waitFor(fn, { timeoutMs = 30000, intervalMs = 20, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/**
 * Point HOME/USERPROFILE (and any extra `env` keys) at an isolated temporary
 * home for the lifetime of the test, restoring the previous values via
 * `t.after`. When `home` is supplied the caller owns directory cleanup; when
 * omitted a fresh `mkdtempSync(tmpdir()/prefix)` directory is created.
 */
export function isolateHome(t, { prefix = "acp-remote-home-", home, env = {} } = {}) {
  const isolatedHome = home || mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(isolatedHome, { recursive: true });
  const keys = new Set(["HOME", "USERPROFILE", ...Object.keys(env)]);
  const previous = new Map([...keys].map((key) => [key, process.env[key]]));
  process.env.HOME = isolatedHome;
  process.env.USERPROFILE = isolatedHome;
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return isolatedHome;
}

/** Remove a throwaway test directory, retrying transient Windows locks. */
export const cleanupDir = (dir) =>
  rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});

/** Write a POSIX executable script and return its path. */
export function writeExecutable(file, source) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  chmodSync(file, 0o755);
  return file;
}

/** Write an executable Node stub that answers `--version` with `versionText`. */
export function writeVersionStub(file, versionText) {
  return writeExecutable(
    file,
    [
      `#!${process.execPath}`,
      'if (process.argv.includes("--version")) {',
      `  process.stdout.write(${JSON.stringify(`${versionText}\n`)});`,
      "  process.exit(0);",
      "}",
      "process.exit(0);",
      "",
    ].join("\n"),
  );
}

/**
 * Write a fake `npm` executable for Host install tests. It parses
 * `--prefix <dir>` and package specs, writes `<prefix>/node_modules/.bin/
 * <package-name>` executables whose `--version` prints `<name> <version>`,
 * and optionally logs argv plus selected env vars to `NPM_CONFIG_FAKE_LOG`.
 * Packages containing `fail-package` exit 1 with noisy ANSI/secret output so
 * failure sanitization can be asserted.
 */
export function writeFakeNpm(binDir) {
  const source = `#!${process.execPath}
const { chmodSync, mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const args = process.argv.slice(2);
if (process.env.NPM_CONFIG_FAKE_LOG) {
  writeFileSync(
    process.env.NPM_CONFIG_FAKE_LOG,
    JSON.stringify({
      argv: args,
      cwd: process.cwd(),
      injectedSecret: process.env.FAKE_HARNESS_SECRET ?? null,
      npmConfigToken: process.env.NPM_CONFIG_FAKE_TOKEN ?? null,
      envFileSecret: process.env.ENVFILE_SECRET ?? null,
      envFileToken: process.env.NPM_CONFIG_ENVFILE_TOKEN ?? null,
      nodeUseEnvProxy: process.env.NODE_USE_ENV_PROXY ?? null,
    }) + "\\n",
  );
}

let prefix = null;
const packages = [];
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === "--prefix") {
    prefix = args[++i];
    continue;
  }
  if (arg === "install" || arg.startsWith("--")) continue;
  packages.push(arg);
}
if (!prefix || packages.length === 0) {
  process.stderr.write("fake npm: missing --prefix or packages\\n");
  process.exit(2);
}
if (packages.some((spec) => spec.includes("fail-package"))) {
  process.stderr.write(
    "\\u001b[31mBEGIN_MARKER " +
      "N".repeat(6000) +
      " END_MARKER LEAK_SECRET=" +
      (process.env.FAKE_HARNESS_SECRET || "absent") +
      " LEAK_TOKEN=" +
      (process.env.NPM_CONFIG_FAKE_TOKEN || "absent") +
      " LEAK_ENVFILE_SECRET=" +
      (process.env.ENVFILE_SECRET || "absent") +
      " LEAK_ENVFILE_TOKEN=" +
      (process.env.NPM_CONFIG_ENVFILE_TOKEN || "absent") +
      "\\u001b[0m\\n",
  );
  process.exit(1);
}

const parseSpec = (spec) => {
  const at = spec.startsWith("@") ? spec.indexOf("@", 1) : spec.indexOf("@");
  const name = at === -1 ? spec : spec.slice(0, at);
  const version = at === -1 ? "1.0.0" : spec.slice(at + 1);
  return { name, version };
};

const binDir = join(prefix, "node_modules", ".bin");
mkdirSync(binDir, { recursive: true });
for (const spec of packages) {
  const { name, version } = parseSpec(spec);
  const command = name.split("/").pop();
  const versionText = command + " " + version;
  const bin = join(binDir, command);
  const lines = [
    "#!" + process.execPath,
    "if (process.argv.includes(\\"--version\\")) {",
    "  process.stdout.write(" + JSON.stringify(versionText + "\\n") + ");",
    "  process.exit(0);",
    "}",
    "process.exit(0);",
    "",
  ];
  writeFileSync(bin, lines.join("\\n"));
  chmodSync(bin, 0o755);
}
process.exit(0);
`;
  return writeExecutable(join(binDir, "npm"), source);
}

/**
 * Build the `harness.sync` entry shape shared by Host/Controller tests.
 * Callers override id/kind/name/command/args/environment as needed.
 */
export function harnessSyncEntry(pluginId, harness = {}) {
  return {
    pluginId,
    pluginVersion: "0.1.0",
    harness: {
      args: [],
      versionArgs: ["--version"],
      supportsOnlyA: false,
      ...harness,
    },
  };
}

/**
 * Digest of a credential scope, mirroring host/host.mjs
 * `credentialScopeDigest`: `ref:<trimmed credentialRef>` when present,
 * otherwise `kind:<harness kind>`.
 */
export function credentialScopeDigest(kind, credentialRef) {
  const trimmed = typeof credentialRef === "string" ? credentialRef.trim() : "";
  const scopeKey = trimmed ? `ref:${trimmed}` : `kind:${kind}`;
  return createHash("sha256").update(scopeKey).digest("hex").slice(0, 32);
}

/**
 * On-disk shared credential scope directory for a Host HOME, mirroring
 * host/host.mjs `managedHarnessCredentialDir`.
 */
export function expectedCredentialDir(home, kind, credentialRef) {
  return join(home, ".acp-remote", "credentials", credentialScopeDigest(kind, credentialRef));
}

/**
 * On-disk managed Harness Profile directory for a Host HOME, mirroring
 * host/host.mjs `managedHarnessProfileDir`.
 */
export function expectedProfileDir(home, profileId) {
  const digest = createHash("sha256").update(String(profileId).trim()).digest("hex").slice(0, 32);
  return join(home, ".acp-remote", "profiles", digest);
}

/**
 * Spawn host/host.mjs and expose a newline-delimited JSON-RPC client.
 *
 * Options:
 * - home/pathDir: isolate HOME/USERPROFILE and PATH for the child.
 * - locale: sets ACP_REMOTE_LOCALE (use "en" unless testing localized output).
 * - env: extra/overriding environment variables.
 * - requestTimeoutMs: default per-request timeout (default 15000ms).
 * - cwd/hostScriptPath: override spawn cwd or Host entry script.
 *
 * Returns request(), waitFor(), waitForNotification(), notifications,
 * stop(), child and stderr(). Notifications are collected as raw
 * `{ method, params }` messages in arrival order.
 */
export function startHostRpc({
  home,
  pathDir,
  locale,
  env = {},
  hostScriptPath = HOST_SCRIPT_PATH,
  requestTimeoutMs = 15000,
  cwd,
} = {}) {
  const childEnv = { ...process.env };
  if (home !== undefined) {
    childEnv.HOME = home;
    childEnv.USERPROFILE = home;
  }
  if (pathDir !== undefined) childEnv.PATH = pathDir;
  if (locale !== undefined) childEnv.ACP_REMOTE_LOCALE = locale;
  Object.assign(childEnv, env);
  const child = spawn(process.execPath, [hostScriptPath], {
    env: childEnv,
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  let sequence = 0;
  const pending = new Map();
  const notifications = [];
  const waiters = [];
  const rejectPending = (error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-8000);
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
      if (message.id === undefined) {
        if (typeof message.method !== "string") continue;
        notifications.push(message);
        for (const waiter of [...waiters]) {
          let matched = false;
          try {
            matched = Boolean(waiter.match(message));
          } catch {
            matched = false;
          }
          if (!matched) continue;
          waiters.splice(waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(message);
        }
        continue;
      }
      if (!pending.has(message.id)) continue;
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) {
        const error = new Error(message.error.message || "Host request failed");
        error.code = message.error.code;
        entry.reject(error);
      } else {
        entry.resolve(message.result);
      }
    }
  });
  child.on("exit", (code, signal) => {
    rejectPending(new Error(`Host exited (${code ?? signal}): ${stderr.trim()}`));
  });
  child.on("error", (error) => rejectPending(error));

  const request = (method, params = {}, { timeoutMs = requestTimeoutMs } = {}) =>
    new Promise((resolve, reject) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        reject(new Error(`Host is not running: ${stderr.trim()}`));
        return;
      }
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Host request timed out: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });

  const waitForNotification = (match, { timeoutMs = 8000, label = "Host notification" } = {}) =>
    new Promise((resolve, reject) => {
      let existing;
      try {
        existing = notifications.find(match);
      } catch {
        existing = undefined;
      }
      if (existing) {
        resolve(existing);
        return;
      }
      const waiter = {
        match,
        resolve,
        timer: null,
      };
      waiter.timer = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(
          new Error(
            `Timed out waiting for ${label}${stderr.trim() ? `; stderr=${stderr.trim()}` : ""}`,
          ),
        );
      }, timeoutMs);
      waiters.push(waiter);
    });

  const hostWaitFor = (fn, { timeoutMs = 8000, intervalMs = 20, label = "condition" } = {}) =>
    waitFor(fn, {
      timeoutMs,
      intervalMs,
      label: `${label}${stderr.trim() ? `; stderr=${stderr.trim()}` : ""}`,
    });

  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
        finish();
      }, 3000);
      timer.unref?.();
      child.once("exit", finish);
      try {
        child.kill("SIGTERM");
      } catch {
        finish();
      }
    });
  };

  return {
    request,
    waitFor: hostWaitFor,
    waitForNotification,
    notifications,
    stop,
    child,
    stderr: () => stderr,
  };
}

/** Kill a child that outlived its Controller and wait for it to exit. */
export async function waitForChildExit(child, timeoutMs = 3000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      finish();
    }, timeoutMs);
    timer.unref?.();
    child.once("exit", finish);
  });
}

/** Run git in `root` with deterministic, non-interactive test settings. */
export function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", GIT_EDITOR: "true", GIT_MERGE_AUTOEDIT: "no" },
  });
}

/** Initialize an existing directory as a test Git repository on `main`. */
export function initGitRepo(
  root,
  { userName = "Test User", userEmail = "test@example.com" } = {},
) {
  git(root, "init", "-q");
  git(root, "symbolic-ref", "HEAD", "refs/heads/main");
  git(root, "config", "user.name", userName);
  git(root, "config", "user.email", userEmail);
  git(root, "config", "commit.gpgsign", "false");
  git(root, "config", "tag.gpgsign", "false");
  git(root, "config", "core.autocrlf", "false");
  git(root, "config", "core.quotepath", "false");
  return root;
}

/** Create a throwaway Git repository under tmpdir(). */
export function makeGitRepo(prefix = "acp-git-", options) {
  return initGitRepo(mkdtempSync(join(tmpdir(), prefix)), options);
}

/** Write files, stage them, commit and return the new HEAD hash. */
export function commitGitFiles(root, files, message, body) {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    if (path.includes("/")) mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  git(root, "add", "-A");
  const args = ["commit", "-q", "-m", message];
  if (body) args.push("-m", body);
  git(root, ...args);
  return git(root, "rev-parse", "HEAD").trim();
}

/** For fixtures with a single live desktop connection to this HOME. */
export function connectionHarnessRoot(home) {
  const dir = join(home, ".acp-remote", "harness-connections");
  const roots = readdirSync(dir).filter(name => name.startsWith("host-"));
  if (roots.length !== 1) throw new Error(`Expected one Host deployment in ${dir}, got ${roots.length}`);
  return join(dir, roots[0]);
}

export function findSshd() {
  // The loopback sshd harness is POSIX-only (bash, ssh-keygen, sftp subsystem).
  if (process.platform === "win32") return null;
  for (const candidate of ["/run/current-system/sw/bin/sshd", "/usr/sbin/sshd", "/usr/bin/sshd"]) {
    if (existsSync(candidate)) return candidate;
  }
  const which = execFileSync("bash", ["-lc", "command -v sshd"], { encoding: "utf8" }).trim();
  return which || null;
}

export function freePort() {
  return new Promise((resolve, reject) => {
    import("node:net").then(({ createServer }) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address();
        server.close(() => resolve(port));
      });
    });
  });
}

/** An available UDP port (TCP freePort() may land in a Windows-reserved UDP range). */
export async function freeUdpPort() {
  const { createSocket } = await import("node:dgram");
  const tryBind = (port) =>
    new Promise((resolve) => {
      const socket = createSocket({ type: "udp4", reuseAddr: true });
      const failed = () => resolve(null);
      socket.once("error", failed);
      socket.bind(port, "0.0.0.0", () => {
        const actual = socket.address().port;
        socket.close(() => resolve(actual));
      });
    });
  // Pick a random port (and verify the responder fallback port +2 is free too)
  // so concurrently running peer test files do not land on adjacent ephemeral
  // ports and discover each other's responders.
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = 30000 + Math.floor(Math.random() * 29998);
    const first = await tryBind(candidate);
    if (first !== candidate) continue;
    const second = await tryBind(candidate + 2);
    if (second !== candidate + 2) continue;
    return candidate;
  }
  const fallback = await tryBind(0);
  if (fallback === null) throw new Error("No free UDP port available");
  return fallback;
}

export async function startSshd({ home } = {}) {
  const sshd = findSshd();
  if (!sshd) throw new Error("sshd not found; skipping loopback SSH test");
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-sshd-"));
  const isolatedHome = home || join(dir, "home");
  mkdirSync(isolatedHome, { recursive: true });
  const hostKey = join(dir, "hostkey");
  const userKey = join(dir, "userkey");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", hostKey]);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", userKey]);
  writeFileSync(join(dir, "authorized_keys"), readFileSync(`${userKey}.pub`, "utf8"));
  chmodSync(join(dir, "authorized_keys"), 0o600);
  const port = await freePort();
  const config = join(dir, "sshd_config");
  writeFileSync(
    config,
    [
      `Port ${port}`,
      `ListenAddress 127.0.0.1`,
      `HostKey ${hostKey}`,
      `AuthorizedKeysFile ${join(dir, "authorized_keys")}`,
      `PidFile ${join(dir, "sshd.pid")}`,
      `PasswordAuthentication no`,
      `KbdInteractiveAuthentication no`,
      `UsePAM no`,
      `StrictModes no`,
      `PermitRootLogin no`,
      `LogLevel ERROR`,
      `SetEnv HOME=${isolatedHome} "PATH=${[dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter)}"`,
      `Subsystem sftp internal-sftp`,
      `AllowTcpForwarding yes`,
      `GatewayPorts no`,
      "",
    ].join("\n"),
  );
  const logPath = join(dir, "sshd.log");
  const child = spawn(sshd, ["-D", "-f", config, "-E", logPath], { stdio: "ignore" });
  const user = userInfo().username;
  const profile = {
    mode: "manual",
    host: "127.0.0.1",
    port,
    user,
    identityFile: userKey,
    knownHostsFile: join(dir, "known_hosts"),
  };
  // Wait for the listener.
  const deadline = Date.now() + 10000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const { connect } = await import("node:net");
      await new Promise((resolve, reject) => {
        const socket = connect({ host: "127.0.0.1", port }, () => {
          socket.end();
          resolve();
        });
        socket.setTimeout(500, () => {
          socket.destroy();
          reject(new Error("timeout"));
        });
        socket.on("error", reject);
      });
      ready = true;
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }
  if (!ready) {
    child.kill("SIGKILL");
    throw new Error("sshd did not start");
  }
  return {
    dir,
    home: isolatedHome,
    port,
    profile,
    stop: () => {
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    },
  };
}

/**
 * Build a mock Harness descriptor. `command` defaults to `process.execPath`
 * running tests/mock-acp-agent.mjs. `supportsOnlyA: true` also declares the
 * non-empty `onlyA` strategy required of plugin Harnesses (sets
 * ACP_MOCK_ONLY_A=1 for only-A sessions).
 */
function mockHarnessDescriptor({
  scenario = "basic",
  extraArgs = [],
  supportsOnlyA = false,
  id = "mock",
  kind = "mock",
  name = MOCK_HARNESS_NAME,
  command = process.execPath,
  args,
  versionArgs,
  version,
  env,
  onlyA,
  secrets,
} = {}) {
  const descriptor = {
    id,
    kind,
    name,
    command,
    args: args === undefined ? [MOCK_AGENT_PATH, "--scenario", scenario, ...extraArgs] : [...args],
    versionArgs: versionArgs === undefined ? [...MOCK_AGENT_VERSION_ARGS] : [...versionArgs],
  };
  if (version !== undefined) descriptor.version = version;
  if (env !== undefined) descriptor.env = { ...env };
  if (supportsOnlyA || onlyA !== undefined) {
    if (supportsOnlyA) descriptor.supportsOnlyA = true;
    descriptor.onlyA = onlyA !== undefined ? { ...onlyA } : { env: { ACP_MOCK_ONLY_A: "1" } };
  }
  if (secrets !== undefined) descriptor.secrets = { ...secrets };
  return descriptor;
}

/**
 * Create a throwaway directory containing an official mock-Harness plugin
 * (`plugin.json` + `index.mjs` contributing one command Harness). Pass the
 * returned root as the Controller's `officialPluginsDir`: official plugins are
 * enabled by default and the controller syncs their Harnesses to every
 * connected Host through `harness.sync`.
 */
export function writeMockHarnessPlugin(options = {}) {
  const {
    root = mkdtempSync(join(tmpdir(), "acp-remote-mock-plugins-")),
    pluginId = MOCK_HARNESS_PLUGIN_ID,
    pluginVersion = MOCK_HARNESS_PLUGIN_VERSION,
    pluginName = "Mock Harness Plugin",
    dirName = "mock-harness",
    harnesses,
  } = options;
  const descriptors = harnesses === undefined ? [mockHarnessDescriptor(options)] : harnesses;
  const pluginDir = join(root, dirName);
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(
    join(pluginDir, "plugin.json"),
    JSON.stringify(
      {
        id: pluginId,
        name: pluginName,
        version: pluginVersion,
        description: "Test-only plugin contributing mock ACP harnesses.",
        apiVersion: 1,
        main: "index.mjs",
      },
      null,
      2,
    ),
  );
  const source = [
    "// Generated by tests/helpers.mjs: contributes the mock Harness descriptors.",
    "export default function activate(ctx) {",
    `  const harnesses = ${JSON.stringify(descriptors, null, 2)};`,
    "  for (const harness of harnesses) ctx.harnesses.register(harness);",
    "}",
    "",
  ].join("\n");
  writeFileSync(join(pluginDir, "index.mjs"), source);
  return root;
}

/**
 * Register a mock Harness directly in a Host's plugin registry
 * (`~/.acp-remote/plugin-harnesses.json`) for tests that spawn host/host.mjs
 * without a Controller. The legacy `harnesses.json` custom-Harness file is no
 * longer read by the Host.
 */
export function writeMockHarness(home, options = {}) {
  const { pluginId = MOCK_HARNESS_PLUGIN_ID, pluginVersion = MOCK_HARNESS_PLUGIN_VERSION } = options;
  const dir = join(home, ".acp-remote");
  mkdirSync(dir, { recursive: true });
  const harness = mockHarnessDescriptor(options);
  const registry = {
    version: 1,
    harnesses: [{ pluginId, pluginVersion, harness }],
  };
  writeFileSync(join(dir, "plugin-harnesses.json"), JSON.stringify(registry, null, 2));
  return [harness];
}
