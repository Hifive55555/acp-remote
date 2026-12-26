// Tools that run on computer A (the desktop client), exposed to the remote
// harness through the Host's localhost MCP endpoint. File paths are confined
// to the conversation's local workspace on A. Shell commands are intentionally
// not path-confined (the user selected this workspace to run them in), but
// they inherit only a whitelist of environment variables instead of the full
// client environment.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readlink, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { isPathInside, resolveWorkspacePath, shellInvocation, terminateProcessTree } from "./platform.mjs";

const MAX_OUTPUT = 60_000;
const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_WRITE_BYTES = 8 * 1024 * 1024;
export const MAX_LIST_ENTRIES = 2000;

// Environment variables a command on A may inherit. Everything else (API
// keys/tokens/secrets/passwords, SSH agent sockets, proxy credentials, ...)
// is dropped. Keys are compared case-insensitively because Windows env names
// are case-insensitive.
const SAFE_ENV_KEYS = new Set([
  // POSIX basics
  "path",
  "home",
  "user",
  "logname",
  "username",
  "shell",
  "lang",
  "language",
  "term",
  "colorterm",
  "tmpdir",
  "tmp",
  "temp",
  "pwd",
  "oldpwd",
  "tz",
  // NixOS / Nix profiles (needed for `nix`, npm bins in profiles, TLS certs)
  "nix_profiles",
  "nix_user_profile_dir",
  "nix_ssl_cert_file",
  "nix_path",
  "locale_archive",
  "ssl_cert_file",
  "ssl_cert_dir",
  // XDG / desktop session basics
  "xdg_config_home",
  "xdg_config_dirs",
  "xdg_cache_home",
  "xdg_data_home",
  "xdg_data_dirs",
  "xdg_runtime_dir",
  "xdg_state_home",
  "display",
  "wayland_display",
  "dbus_session_bus_address",
  // Windows basics
  "userprofile",
  "homedrive",
  "homepath",
  "pathext",
  "comspec",
  "systemroot",
  "windir",
  "systemdrive",
  "programfiles",
  "programfiles(x86)",
  "programw6432",
  "commonprogramfiles",
  "commonprogramfiles(x86)",
  "programdata",
  "appdata",
  "localappdata",
  "psmodulepath",
  "processor_architecture",
  "os",
  "term_program",
  "term_program_version",
  "vte_version",
]);

const SAFE_ENV_PREFIXES = ["lc_"];

// Defense in depth: even if a name is added to the whitelist above by mistake,
// credential-looking names are never forwarded.
const SENSITIVE_ENV_NAME = /(?:^|_)(?:KEY|KEYS|TOKEN|TOKENS|SECRET|SECRETS|PASSWORD|PASSWD|PASS|CREDENTIAL|CREDENTIALS|COOKIE|COOKIES|AUTH)(?:$|_)/i;
const SENSITIVE_ENV_PREFIX = /^(?:AWS|AZURE|GCP|GOOGLE|OPENAI|ANTHROPIC|DEEPSEEK|GITHUB|GH|GITLAB|NPM|STRIPE|SLACK|TWILIO|CLOUDFLARE)_/i;

export function isSensitiveEnvKey(name) {
  const key = String(name || "");
  return SENSITIVE_ENV_NAME.test(key) || SENSITIVE_ENV_PREFIX.test(key);
}

/**
 * Build the environment for a shell command running on computer A: a small
 * whitelist of locale/path/system variables plus ACP_REMOTE_ON=A. Returns a
 * fresh object so callers and tests can inject a source env.
 */
export function buildShellEnv(sourceEnv = process.env) {
  const env = {};
  for (const [name, value] of Object.entries(sourceEnv || {})) {
    if (typeof value !== "string") continue;
    const lower = name.toLowerCase();
    if (!SAFE_ENV_KEYS.has(lower) && !SAFE_ENV_PREFIXES.some((prefix) => lower.startsWith(prefix))) continue;
    if (isSensitiveEnvKey(name)) continue;
    env[name] = value;
  }
  env.ACP_REMOTE_ON = "A";
  return env;
}

function truncate(text) {
  if (text.length <= MAX_OUTPUT) return text;
  return `${text.slice(0, MAX_OUTPUT)}\n…(输出已截断，共 ${text.length} 字符)`;
}

function tooLargeReadError(size) {
  return new Error(`文件过大（${size} 字节），只支持读取小于 2 MB 的文本文件`);
}

async function assertWithin(root, target, { allowRoot = false } = {}) {
  const platform = process.platform;
  const realRoot = await realpath(root);
  let probe = target;
  // Walk up to the first existing ancestor so writes to new files are checked too.
  const tail = [];
  for (;;) {
    try {
      const real = await realpath(probe);
      const full = tail.length ? resolve(real, ...tail) : real;
      // Compare resolved paths with the platform's own path rules so drive
      // letters and case differences on Windows are handled correctly.
      if (!isPathInside(realRoot, full, { platform })) {
        throw new Error("路径通过符号链接超出了工作区范围");
      }
      if (relative(realRoot, full) === "" && !allowRoot) throw new Error("路径不能是工作区根目录");
      return target;
    } catch (error) {
      if (error && error.code !== "ENOENT") throw error;
      const parent = dirname(probe);
      if (parent === probe) throw new Error("无法解析路径");
      tail.unshift(probe.slice(parent.length + 1) || ".");
      probe = parent;
    }
  }
}

/**
 * Open a file for reading and re-verify, against the opened file descriptor,
 * that the path still resolves inside the workspace and points at that same
 * file. This narrows the symlink-swap TOCTOU window substantially (a full
 * race-free guarantee would require openat/O_NOFOLLOW walking every component
 * and is not portable to Windows).
 */
async function openWithin(workspace, target) {
  await assertWithin(workspace, target);
  const handle = await open(target, "r");
  try {
    const realRoot = await realpath(workspace);
    const realTarget = await realpath(target);
    if (!isPathInside(realRoot, realTarget, { platform: process.platform })) {
      throw new Error("路径通过符号链接超出了工作区范围");
    }
    const [fdInfo, pathInfo] = await Promise.all([handle.stat(), stat(realTarget)]);
    // Compare identity when the platform reports a usable inode number.
    if (fdInfo.ino && pathInfo.ino && (fdInfo.ino !== pathInfo.ino || fdInfo.dev !== pathInfo.dev)) {
      throw new Error("路径在校验期间发生了变化，请重试");
    }
    return handle;
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

async function readHandleLimited(handle, limit) {
  const chunks = [];
  let total = 0;
  for (;;) {
    // Read at most one byte past the limit so oversized files are rejected
    // without ever buffering the whole file.
    const wanted = Math.min(64 * 1024, limit + 1 - total);
    const chunk = Buffer.allocUnsafe(Math.max(1, wanted));
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
    if (!bytesRead) break;
    total += bytesRead;
    if (total > limit) throw tooLargeReadError(total);
    chunks.push(chunk.subarray(0, bytesRead));
  }
  return Buffer.concat(chunks, total);
}

export function runShellOnA({ workspace, command, timeoutMs, platform = process.platform }) {
  return new Promise((resolvePromise) => {
    const limit = Math.min(Math.max(Number(timeoutMs) || 60_000, 1_000), 600_000);
    let stdout = "";
    let stderr = "";
    let settled = false;
    const shell = shellInvocation(command, { platform });
    const child = spawn(shell.file, shell.args, {
      cwd: workspace,
      env: buildShellEnv(process.env),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      // POSIX: put the shell in its own process group so a timeout can kill
      // the whole tree (bash -> background commands/grandchildren). Windows
      // uses taskkill /T instead and must not detach.
      detached: platform !== "win32",
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      // Kill the whole process tree (process group on POSIX, taskkill /T on
      // Windows) before reporting.
      const reportTimeout = () =>
        resolvePromise({
          text: truncate(`命令超时（${limit} ms）\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`),
          isError: true,
        });
      void terminateProcessTree(child, { platform }).then(reportTimeout, reportTimeout);
    }, limit + 2_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => {
      if (stdout.length < MAX_OUTPUT) stdout += c;
    });
    child.stderr.on("data", (c) => {
      if (stderr.length < MAX_OUTPUT) stderr += c;
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ text: `无法在电脑 A 上启动 ${shell.file}: ${error.message}`, isError: true });
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const parts = [];
      parts.push(`exit: ${code ?? "null"}${signal ? ` (signal ${signal})` : ""}`);
      if (stdout.trim()) parts.push(`--- stdout ---\n${stdout.trimEnd()}`);
      if (stderr.trim()) parts.push(`--- stderr ---\n${stderr.trimEnd()}`);
      resolvePromise({ text: truncate(parts.join("\n")), isError: false });
    });
  });
}

export async function readFileOnA({ workspace, path, offset, limit }) {
  const target = resolveWorkspacePath(workspace, path);
  const handle = await openWithin(workspace, target);
  try {
    const info = await handle.stat();
    if (info.size > MAX_READ_BYTES) throw tooLargeReadError(info.size);
    const buffer = await readHandleLimited(handle, MAX_READ_BYTES);
    const text = buffer.toString("utf8");
    const lines = text.split(/\r?\n/);
    let start = 1;
    if (Number.isFinite(Number(offset)) && Number(offset) > 0) start = Math.floor(Number(offset));
    let end = lines.length;
    if (Number.isFinite(Number(limit)) && Number(limit) > 0) end = Math.min(lines.length, start + Math.floor(Number(limit)) - 1);
    const slice = lines.slice(start - 1, end);
    const body = slice.map((line, index) => `${start + index}: ${line}`).join("\n");
    return { text: body || "(空文件)", isError: false };
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * Follow an existing in-workspace symlink so writing through it updates the
 * link target instead of replacing the link, while refusing links that leave
 * the workspace (including dangling links whose target does not exist yet).
 */
async function resolveWriteTarget(workspace, target) {
  let info;
  try {
    info = await lstat(target);
  } catch (error) {
    if (error && error.code === "ENOENT") return target;
    throw error;
  }
  if (!info.isSymbolicLink()) return target;
  let real;
  try {
    real = await realpath(target);
  } catch (error) {
    // Dangling symlink: resolve its link target textually and allow it only
    // when the would-be target still lives inside the workspace.
    if (!error || error.code !== "ENOENT") throw error;
    const linkTarget = await readlink(target);
    real = resolve(dirname(target), linkTarget);
    const realRoot = await realpath(workspace);
    if (!isPathInside(realRoot, real, { platform: process.platform }) || real === realRoot) {
      throw new Error("路径通过符号链接超出了工作区范围");
    }
    return real;
  }
  const realRoot = await realpath(workspace);
  if (!isPathInside(realRoot, real, { platform: process.platform })) {
    throw new Error("路径通过符号链接超出了工作区范围");
  }
  return real;
}

function isRetryableRenameError(error) {
  return (
    process.platform === "win32" &&
    (error?.code === "EPERM" || error?.code === "EACCES" || error?.code === "EBUSY")
  );
}

async function renameReplacing(from, to) {
  let lastError;
  // Windows antivirus/indexers can briefly hold the destination; retry a few
  // times before surfacing the failure.
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!isRetryableRenameError(error)) throw error;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 40 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function atomicWriteFile(workspace, target, content) {
  const dir = dirname(target);
  const tmp = join(dir, `.${basename(target) || "workspace-file"}.${process.pid}.${randomUUID()}.tmp`);
  let existingMode;
  try {
    existingMode = (await stat(target)).mode & 0o777;
  } catch {
    existingMode = undefined;
  }
  const mode = existingMode === undefined || existingMode === 0 ? 0o666 : existingMode;
  try {
    await writeFile(tmp, content, { encoding: "utf8", flag: "wx", mode });
    // Re-check the destination's parent chain right before replacing it.
    await assertWithin(workspace, target);
    await renameReplacing(tmp, target);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

export async function writeFileOnA({ workspace, path, content }) {
  if (typeof content !== "string") throw new Error("content 必须是字符串");
  if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
    throw new Error(`文件过大（${Buffer.byteLength(content, "utf8")} 字节），最多写入 8 MB`);
  }
  const target = resolveWorkspacePath(workspace, path);
  await assertWithin(workspace, target);
  await mkdir(dirname(target), { recursive: true });
  // mkdir may have created new ancestors (or raced with a symlink swap).
  await assertWithin(workspace, target);
  const writeTarget = await resolveWriteTarget(workspace, target);
  await assertWithin(workspace, writeTarget);
  await atomicWriteFile(workspace, writeTarget, content);
  return { text: `已写入电脑 A 上的文件: ${path} (${content.length} 字符)`, isError: false };
}

export async function listDirOnA({ workspace, path }) {
  const target = resolveWorkspacePath(workspace, path ?? ".", { allowRoot: true });
  await assertWithin(workspace, target, { allowRoot: true });
  const entries = await readdir(target, { withFileTypes: true });
  const lines = entries
    .map((entry) => `${entry.isDirectory() ? "dir " : "file"} ${entry.name}`)
    .sort();
  const truncated = lines.length > MAX_LIST_ENTRIES;
  const shown = truncated ? lines.slice(0, MAX_LIST_ENTRIES) : lines;
  let text = shown.join("\n");
  if (truncated) {
    text += `\n…（还有 ${lines.length - MAX_LIST_ENTRIES} 个条目未显示，共 ${lines.length} 个）`;
  }
  return { text: text || "(空目录)", isError: false };
}

/** Dispatch a Host -> client RPC for a bridged conversation workspace. */
export async function handleBridgeRpc(method, params, workspaceForBridge) {
  if (!method || typeof method !== "string") throw new Error("无效的桥接请求");
  const workspace = workspaceForBridge(params?.bridgeId);
  if (!workspace) throw new Error("桥接工作区未找到（会话可能已关闭）");
  switch (method) {
    case "bridge.shell":
      return runShellOnA({ workspace, command: params.command, timeoutMs: params.timeoutMs });
    case "bridge.readFile":
      return readFileOnA({ workspace, path: params.path, offset: params.offset, limit: params.limit });
    case "bridge.writeFile":
      return writeFileOnA({ workspace, path: params.path, content: params.content });
    case "bridge.listDir":
      return listDirOnA({ workspace, path: params.path });
    default:
      throw new Error(`未知的桥接方法: ${method}`);
  }
}
