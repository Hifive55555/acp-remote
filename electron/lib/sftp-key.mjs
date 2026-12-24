// Computer A side of the workspace mount: a dedicated SSH key that server B
// uses to reach A's sshd through the reverse tunnel. The key is restricted to
// the SFTP subsystem (no shell, no port forwarding, no agent forwarding).

import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";

const KEY_COMMENT = "acp-remote-sftp";

export function localUserName() {
  return process.env.ACP_REMOTE_A_USER || userInfo().username;
}

/** Port of computer A's sshd that the reverse tunnel points at. */
export function localSshdPort() {
  const n = Number(process.env.ACP_REMOTE_A_SSHD_PORT);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 22;
}

export function authorizedKeysPath() {
  return process.env.ACP_REMOTE_AUTHORIZED_KEYS || join(homedir(), ".ssh", "authorized_keys");
}

/**
 * Ensure a dedicated ed25519 key exists in stateDir and its public half is
 * authorized (SFTP-only) in A's authorized_keys.
 */
export function ensureSftpKey(stateDir) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const keyPath = join(stateDir, "sftp_key");
  if (!existsSync(keyPath)) {
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", KEY_COMMENT, "-f", keyPath], {
      stdio: "ignore",
    });
  }
  chmodSync(keyPath, 0o600);
  const publicLine = execFileSync("ssh-keygen", ["-y", "-f", keyPath], { encoding: "utf8" }).trim();
  const parts = publicLine.split(/\s+/);
  const keyBlob = parts[1];
  if (!keyBlob) throw new Error("无法读取电脑 A 的 SFTP 公钥");

  const authPath = authorizedKeysPath();
  const existing = existsSync(authPath) ? readFileSync(authPath, "utf8") : "";
  const already = existing
    .split(/\r?\n/)
    .some((line) => line.includes(keyBlob) && line.includes("internal-sftp"));
  let added = false;
  if (!already) {
    mkdirSync(dirname(authPath), { recursive: true, mode: 0o700 });
    const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
    appendFileSync(
      authPath,
      `${prefix}restrict,command="internal-sftp" ${publicLine} ${KEY_COMMENT}\n`,
    );
    chmodSync(authPath, 0o600);
    added = true;
  }
  return {
    keyPath,
    authPath,
    user: localUserName(),
    privateKey: readFileSync(keyPath, "utf8"),
    publicLine,
    added,
  };
}
