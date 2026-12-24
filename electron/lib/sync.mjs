// Workspace mirroring between the local computer (A) and the remote host (B).
//
// The prototype copies the selected local folder into a per-conversation
// sandbox on B before starting the harness, and writes the sandbox back to the
// local folder after each turn. rsync (incremental) is used when available on
// both ends; otherwise a tar stream over SSH is used. Heavy build directories
// are excluded.

import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { remoteSpec, shellQuote, sshArgs, sshCommandString, sshExec } from "./ssh.mjs";

export const SYNC_EXCLUDES = ["node_modules", "target", ".qc", ".venv", ".DS_Store"];

function hasBinary(name) {
  const path = process.env.PATH || "";
  for (const dir of path.split(":")) {
    if (!dir) continue;
    try {
      if (existsSync(join(dir, name))) return true;
    } catch {
      /* ignore */
    }
  }
  return false;
}

function collect(child) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (c) => {
      if (stdout.length < 200000) stdout += c;
    });
    child.stderr?.on("data", (c) => {
      if (stderr.length < 200000) stderr += c;
    });
    child.on("error", (error) => resolve({ code: -1, stdout, stderr: String(error.message || error) }));
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/**
 * Wait for a process that streams binary data through stdout. Its stdout must
 * never be decoded or consumed here; only stderr is captured for diagnostics.
 */
function waitWithStderr(child) {
  return new Promise((resolve) => {
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (c) => {
      if (stderr.length < 200000) stderr += c;
    });
    child.on("error", (error) => resolve({ code: -1, stderr: String(error.message || error) }));
    child.on("close", (code) => resolve({ code: code ?? -1, stderr }));
  });
}

async function ensureRemoteDir(profile, remoteDir) {
  const result = await sshExec(profile, `mkdir -p ${shellQuote(remoteDir)}`, { timeoutMs: 20000 });
  if (result.code !== 0) {
    throw new Error(`创建远端工作区失败: ${(result.stderr || "").trim() || `code ${result.code}`}`);
  }
}

function cleanupSpaces(path) {
  return path.replace(/\/+$/, "") || "/";
}

async function runRsync(args, { timeoutMs = 10 * 60 * 1000 } = {}) {
  const child = spawn("rsync", args, { stdio: ["ignore", "pipe", "pipe"] });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  }, timeoutMs);
  const result = await collect(child);
  clearTimeout(timer);
  if (result.code !== 0) {
    throw new Error(`rsync ${timedOut ? "超时" : `失败 (code ${result.code})`}: ${(result.stderr || result.stdout || "").trim().slice(-500)}`);
  }
}

/** Push the local workspace to a remote directory. */
export async function pushWorkspace(profile, { localDir, remoteDir, remoteTools }) {
  let stats;
  try {
    stats = statSync(localDir);
  } catch {
    throw new Error(`本地工作区不存在: ${localDir}`);
  }
  if (!stats.isDirectory()) throw new Error(`本地工作区不是目录: ${localDir}`);
  await ensureRemoteDir(profile, remoteDir);
  const useRsync = Boolean(remoteTools?.rsync) && hasBinary("rsync");
  if (useRsync) {
    const excludeArgs = SYNC_EXCLUDES.flatMap((name) => ["--exclude", name]);
    await runRsync([
      "-az",
      ...excludeArgs,
      "-e",
      sshCommandString(profile),
      cleanupSpaces(localDir) + "/",
      `${remoteSpec(profile)}:${cleanupSpaces(remoteDir)}/`,
    ]);
    return { method: "rsync" };
  }
  if (!remoteTools?.tar) throw new Error("服务器缺少 rsync 与 tar，无法同步工作区");
  // tar fallback: local tar -> stdout -> ssh stdin -> remote tar.
  const remoteCommand = `mkdir -p ${shellQuote(remoteDir)} && tar -xzf - -C ${shellQuote(remoteDir)}`;
  const ssh = spawn("ssh", [...sshArgs(profile), remoteCommand], { stdio: ["pipe", "pipe", "pipe"] });
  const sshResult = waitWithStderr(ssh);
  ssh.stdout.resume();
  const tar = spawn(
    "tar",
    ["-czf", "-", "-C", localDir, ...SYNC_EXCLUDES.flatMap((name) => [`--exclude=${name}`]), "."],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const tarResult = waitWithStderr(tar);
  tar.stdout.pipe(ssh.stdin);
  ssh.stdin.on("error", () => {});
  const [tarDone, sshDone] = await Promise.all([tarResult, sshResult]);
  if (tarDone.code !== 0) throw new Error(`本地打包失败: ${(tarDone.stderr || "").trim().slice(-500)}`);
  if (sshDone.code !== 0) throw new Error(`上传工作区失败: ${(sshDone.stderr || "").trim().slice(-500)}`);
  return { method: "tar" };
}

/** Write remote changes back to the local workspace. */
export async function pullWorkspace(profile, { localDir, remoteDir, remoteTools }) {
  await ensureRemoteDir(profile, remoteDir);
  const useRsync = Boolean(remoteTools?.rsync) && hasBinary("rsync");
  if (useRsync) {
    const excludeArgs = SYNC_EXCLUDES.flatMap((name) => ["--exclude", name]);
    await runRsync([
      "-az",
      ...excludeArgs,
      "-e",
      sshCommandString(profile),
      `${remoteSpec(profile)}:${cleanupSpaces(remoteDir)}/`,
      cleanupSpaces(localDir) + "/",
    ]);
    return { method: "rsync" };
  }
  if (!remoteTools?.tar) throw new Error("服务器缺少 rsync 与 tar，无法同步工作区");
  const ssh = spawn("ssh", [...sshArgs(profile), `tar -czf - -C ${shellQuote(remoteDir)} .`], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const sshResult = waitWithStderr(ssh);
  const tar = spawn("tar", ["-xzf", "-", "-C", localDir], { stdio: ["pipe", "ignore", "pipe"] });
  const tarResult = waitWithStderr(tar);
  ssh.stdout.pipe(tar.stdin);
  tar.stdin.on("error", () => {});
  const [sshDone, tarDone] = await Promise.all([sshResult, tarResult]);
  if (sshDone.code !== 0) throw new Error(`读取远端工作区失败: ${(sshDone.stderr || "").trim().slice(-500)}`);
  if (tarDone.code !== 0) throw new Error(`写回本地工作区失败: ${(tarDone.stderr || "").trim().slice(-500)}`);
  return { method: "tar" };
}
