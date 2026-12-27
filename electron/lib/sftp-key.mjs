// Computer A side of the workspace mount: a dedicated SSH key that server B
// uses to reach A's sshd through the reverse tunnel. The key is restricted to
// the SFTP subsystem (no shell, no port forwarding, no agent forwarding) and
// only accepted from loopback, where B's sshfs client sees the forwarded port.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { t } from "./i18n.mjs";

const KEY_COMMENT = "acp-remote-sftp";
export const MAX_KEY_BYTES = 64 * 1024;
/** Options placed in authorized_keys for the SFTP-only key. */
export const SFTP_AUTH_OPTIONS = 'restrict,command="internal-sftp",from="127.0.0.1"';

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
 * Compute the new authorized_keys content for the dedicated key.
 * - lines containing `keyBlob` are deduplicated and normalized to the
 *   canonical SFTP-only + loopback-restricted line (migrates old lines that
 *   had no `from="127.0.0.1"`);
 * - every other line is preserved verbatim, in order;
 * - when the key is not present yet, the canonical line is appended.
 */
export function updateAuthorizedKeysText(existing, keyBlob, canonicalLine) {
  const body = existing && existing.endsWith("\n") ? existing.slice(0, -1) : existing;
  const lines = existing ? body.split(/\r?\n/) : [];
  const next = [];
  let found = false;
  let migrated = false;
  let deduplicated = false;
  for (const line of lines) {
    if (line.includes(keyBlob)) {
      if (found) {
        deduplicated = true;
        continue;
      }
      found = true;
      if (line !== canonicalLine) {
        migrated = true;
        next.push(canonicalLine);
      } else {
        next.push(line);
      }
      continue;
    }
    next.push(line);
  }
  if (!found) next.push(canonicalLine);
  const text = next.length ? `${next.join("\n")}\n` : "";
  return {
    text,
    changed: text !== existing,
    added: !found,
    migrated,
    deduplicated,
  };
}

function assertValidPrivateKey(text, keyPath) {
  const value = typeof text === "string" ? text : "";
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes === 0) throw new Error(t("SFTP private key file is empty: {path}", { path: keyPath }));
  if (bytes > MAX_KEY_BYTES) {
    throw new Error(
      t("SFTP private key file is too large ({bytes} bytes, limit 64 KB): {path}", {
        bytes,
        path: keyPath,
      }),
    );
  }
  const trimmed = value.trim();
  if (
    !trimmed.startsWith("-----BEGIN OPENSSH PRIVATE KEY-----") ||
    !trimmed.endsWith("-----END OPENSSH PRIVATE KEY-----")
  ) {
    throw new Error(
      t("Invalid SFTP private key file format: {path} (delete the file and try again)", {
        path: keyPath,
      }),
    );
  }
}

function resolveWritePath(authPath) {
  try {
    // authorized_keys is often a symlink into a dotfiles repository; update
    // the real file atomically instead of replacing the symlink.
    return realpathSync(authPath);
  } catch {
    return authPath;
  }
}

function writeFileAtomic(target, text) {
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${basename(target) || "authorized_keys"}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
    try {
      renameSync(tmp, target);
    } catch (error) {
      // Windows can transiently refuse to replace a file held by another
      // process (AV/indexer); retry briefly before surfacing the error.
      if (process.platform === "win32" && (error?.code === "EPERM" || error?.code === "EACCES" || error?.code === "EBUSY")) {
        writeFileSync(target, text, { encoding: "utf8", mode: 0o600 });
        rmSync(tmp, { force: true });
      } else {
        throw error;
      }
    }
    chmodSync(target, 0o600);
  } catch (error) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* ignore cleanup failure */
    }
    throw error;
  }
}

/**
 * Ensure a dedicated ed25519 key exists in stateDir and its public half is
 * authorized (SFTP-only, loopback only) in A's authorized_keys.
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
  const privateKey = readFileSync(keyPath, "utf8");
  assertValidPrivateKey(privateKey, keyPath);
  const publicLine = execFileSync("ssh-keygen", ["-y", "-f", keyPath], { encoding: "utf8" }).trim();
  const parts = publicLine.split(/\s+/);
  const keyBlob = parts[1];
  if (!parts[0] || !parts[0].startsWith("ssh-") || !keyBlob || !/^[A-Za-z0-9+/]+={0,2}$/.test(keyBlob)) {
    throw new Error(t("Cannot read computer A's SFTP public key"));
  }

  const authPath = authorizedKeysPath();
  const writePath = resolveWritePath(authPath);
  const existing = existsSync(writePath) ? readFileSync(writePath, "utf8") : "";
  const canonicalLine = `${SFTP_AUTH_OPTIONS} ${publicLine}`;
  const result = updateAuthorizedKeysText(existing, keyBlob, canonicalLine);
  if (result.changed || !existsSync(writePath)) {
    writeFileAtomic(writePath, result.text);
  } else {
    chmodSync(writePath, 0o600);
  }
  return {
    keyPath,
    authPath,
    user: localUserName(),
    privateKey,
    publicLine,
    added: result.added,
    migrated: result.migrated,
    deduplicated: result.deduplicated,
  };
}
