import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startSshd, writeMockHarnessPlugin } from "./helpers.mjs";
import { ensureSftpKey } from "../electron/lib/sftp-key.mjs";
import { Controller } from "../electron/lib/controller.mjs";

test("sftp key is generated and authorized once as SFTP-only", { skip: process.platform === "win32" }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-remote-sftpkey-"));
  const authPath = join(dir, "authorized_keys");
  writeFileSync(authPath, "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExistingKey existing\n");
  const prevAuth = process.env.ACP_REMOTE_AUTHORIZED_KEYS;
  const prevUser = process.env.ACP_REMOTE_A_USER;
  process.env.ACP_REMOTE_AUTHORIZED_KEYS = authPath;
  process.env.ACP_REMOTE_A_USER = "tester";
  t.after(() => {
    if (prevAuth === undefined) delete process.env.ACP_REMOTE_AUTHORIZED_KEYS;
    else process.env.ACP_REMOTE_AUTHORIZED_KEYS = prevAuth;
    if (prevUser === undefined) delete process.env.ACP_REMOTE_A_USER;
    else process.env.ACP_REMOTE_A_USER = prevUser;
  });

  const first = ensureSftpKey(join(dir, "state"));
  const second = ensureSftpKey(join(dir, "state"));
  assert.equal(first.added, true);
  assert.equal(second.added, false);
  assert.equal(first.publicLine, second.publicLine);
  const lines = readFileSync(authPath, "utf8").trim().split(/\r?\n/);
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^restrict,command="internal-sftp",from="127\.0\.0\.1" ssh-ed25519 /);
  assert.ok(lines[1].includes("acp-remote-sftp"));
});

test("reverse tunnel exposes computer A's sshd on B's localhost", { timeout: 60000, skip: process.platform === "win32" }, async (t) => {
  const sshdB = await startSshd();
  const sshdA = await startSshd();
  t.after(() => {
    sshdB.stop();
    sshdA.stop();
  });
  const officialPluginsDir = writeMockHarnessPlugin({ scenario: "basic" });

  const prevPort = process.env.ACP_REMOTE_A_SSHD_PORT;
  process.env.ACP_REMOTE_A_SSHD_PORT = String(sshdA.profile.port);
  t.after(() => {
    if (prevPort === undefined) delete process.env.ACP_REMOTE_A_SSHD_PORT;
    else process.env.ACP_REMOTE_A_SSHD_PORT = prevPort;
  });

  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-tunnel-"));
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: fileURLToPath(new URL("../host/host.mjs", import.meta.url)),
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  const connected = await controller.connectProfile({ ...sshdB.profile, name: "tunnel test" });
  assert.equal(connected.ok, true, connected.error);

  const rt = controller.connections.get(controller.getSnapshot().activeProfileId);
  const tunnelPort = await rt.agent.waitTunnelPort(8000);
  assert.ok(Number.isInteger(tunnelPort) && tunnelPort > 0, "reverse forward port should be allocated");

  const result = await new Promise((resolve) => {
    const child = spawn(
      "ssh",
      [
        "-i",
        sshdA.profile.identityFile,
        "-p",
        String(tunnelPort),
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=no",
        "-o",
        "UserKnownHostsFile=/dev/null",
        "-o",
        "LogLevel=ERROR",
        "-o",
        "IdentitiesOnly=yes",
        `${sshdA.profile.user}@127.0.0.1`,
        "echo TUNNEL_OK",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /TUNNEL_OK/);
});
