// Test helpers: throwaway sshd on loopback with an isolated HOME.
// Only used by tests. Never touches the user's SSH config or real home.

import { spawn, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
      `SetEnv HOME=${isolatedHome}`,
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

export function writeMockHarness(home, { scenario = "basic", extraArgs = [], supportsOnlyA = false } = {}) {
  const dir = join(home, ".acp-remote");
  mkdirSync(dir, { recursive: true });
  const mockAgent = fileURLToPath(new URL("./mock-acp-agent.mjs", import.meta.url));
  const harnesses = [
    {
      id: "mock",
      kind: "mock",
      name: "Mock ACP Agent",
      command: process.execPath,
      args: [mockAgent, "--scenario", scenario, ...extraArgs],
      versionArgs: [mockAgent, "--version"],
      supportsOnlyA,
    },
  ];
  writeFileSync(join(dir, "harnesses.json"), JSON.stringify(harnesses, null, 2));
  return harnesses;
}
