// Test helpers: throwaway sshd on loopback with an isolated HOME.
// Only used by tests. Never touches the user's SSH config or real home.

import { spawn, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MOCK_AGENT_PATH = fileURLToPath(new URL("./mock-acp-agent.mjs", import.meta.url));
export const MOCK_HARNESS_PLUGIN_ID = "official.mock-harness";
export const MOCK_HARNESS_PLUGIN_VERSION = "0.0.1";
export const MOCK_HARNESS_NAME = "Mock ACP Agent";
const MOCK_AGENT_VERSION_ARGS = [MOCK_AGENT_PATH, "--version"];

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
export function freeUdpPort() {
  return new Promise((resolve, reject) => {
    import("node:dgram").then(({ createSocket }) => {
      const socket = createSocket({ type: "udp4", reuseAddr: true });
      socket.once("error", reject);
      socket.bind(0, "0.0.0.0", () => {
        const { port } = socket.address();
        socket.close(() => resolve(port));
      });
    });
  });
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
