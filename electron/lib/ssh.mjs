// Thin wrapper around the local OpenSSH client. The SSH connection is the
// transport and the authentication boundary between the desktop client and
// the remote host agent.

import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, win32 as pathWin32 } from "node:path";
import { resolveCommand } from "./platform.mjs";

/** User-facing hint when the system OpenSSH client is not available. */
export const SSH_MISSING_MESSAGE =
  "未找到 SSH 客户端（ssh）。Windows 请在“设置 → 应用 → 可选功能”中安装 OpenSSH 客户端，或将 ssh 加入 PATH。";

/**
 * Well-known MSYS2/Cygwin ssh builds on Windows (Git for Windows ships one).
 * Unlike Win32-OpenSSH's ssh.exe, they exit properly when stdout is a pipe
 * created by Node (Win32-OpenSSH hangs after the remote command finishes).
 * Returns the first existing path or null. Inputs are injectable for tests.
 */
export function preferredWindowsSsh({ env = process.env, exists = existsSync } = {}) {
  const joinWin = pathWin32.join;
  const roots = [
    env.ProgramFiles,
    env.ProgramW6432,
    env["ProgramFiles(x86)"],
    env.LOCALAPPDATA ? joinWin(env.LOCALAPPDATA, "Programs") : null,
  ];
  const candidates = [];
  for (const root of roots) {
    if (root) candidates.push(joinWin(root, "Git", "usr", "bin", "ssh.exe"));
  }
  candidates.push("C:\\msys64\\usr\\bin\\ssh.exe", "C:\\cygwin64\\bin\\ssh.exe");
  for (const candidate of candidates) {
    try {
      if (exists(candidate)) return candidate;
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** True for the operating system's Win32-OpenSSH ssh.exe builds. */
export function isWindowsSystemSsh(binaryPath) {
  if (typeof binaryPath !== "string") return false;
  return /[\\/]Windows[\\/]System32[\\/]OpenSSH[\\/]ssh\.exe$/i.test(binaryPath) ||
    /[\\/]Program Files[\\/]OpenSSH[\\/]ssh\.exe$/i.test(binaryPath);
}

export const WINDOWS_SYSTEM_SSH_HINT =
  "检测到 Windows 自带的 OpenSSH 客户端（ssh.exe）：它从 Node 启动时会因标准输出管道问题挂起，无法用于连接服务器。" +
  "请安装 Git for Windows（自带可用的 ssh，会被自动选用），或设置环境变量 ACP_REMOTE_SSH_BIN 指向其他 ssh.exe。";

/**
 * Name/path of the ssh binary to execute. Overridable via ACP_REMOTE_SSH_BIN.
 * On Windows a MSYS2/Cygwin ssh (Git for Windows) is preferred over the
 * operating system's Win32-OpenSSH build; see preferredWindowsSsh().
 */
export function sshBinary() {
  if (process.env.ACP_REMOTE_SSH_BIN) return process.env.ACP_REMOTE_SSH_BIN;
  if (process.platform === "win32") {
    const preferred = preferredWindowsSsh();
    if (preferred) return preferred;
  }
  return "ssh";
}

/**
 * Resolve the ssh executable on `platform` (PATH lookup, plus PATHEXT on
 * Windows). Returns the absolute path or null when not found. All inputs are
 * injectable so the Windows branch can be unit-tested on Linux.
 */
export function findSshBinary({ platform = process.platform, envPath, env, exists = existsSync, cwd } = {}) {
  // Read the override from the (possibly injected) env: the same variable
  // sshBinary() uses, but without consulting the real process env in tests.
  const envObj = env || process.env;
  let binary = "ssh";
  if (Object.prototype.hasOwnProperty.call(envObj, "ACP_REMOTE_SSH_BIN")) {
    binary = envObj.ACP_REMOTE_SSH_BIN || "ssh";
  }
  // On Windows prefer a MSYS2/Cygwin ssh when it exists (works with pipes).
  if (platform === "win32" && binary === "ssh") {
    const preferred = preferredWindowsSsh({ env: envObj, exists });
    if (preferred) return preferred;
  }
  const options = { platform, exists };
  if (envPath !== undefined) options.envPath = envPath;
  if (env !== undefined) options.env = env;
  if (cwd !== undefined) options.cwd = cwd;
  return resolveCommand(binary, options);
}

function sshErrorMessage(error) {
  const code = error?.code;
  const message = String(error?.message || error);
  if (code === "ENOENT" || /\bENOENT\b/.test(message)) return SSH_MISSING_MESSAGE;
  return message;
}

export const SSH_BASE_ARGS = [
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=12",
  "-o",
  "ServerAliveInterval=30",
  "-o",
  "ServerAliveCountMax=3",
  "-o",
  "StrictHostKeyChecking=accept-new",
];

/** The client itself is always available as a "localhost" server. */
export const LOCAL_PROFILE_ID = "localhost";

export function localProfile() {
  return {
    id: LOCAL_PROFILE_ID,
    name: "本机 (localhost)",
    mode: "local",
    alias: "",
    host: "",
    port: undefined,
    user: "",
    identityFile: "",
  };
}

export function isLocalProfile(profile) {
  return profile?.mode === "local" || profile?.id === LOCAL_PROFILE_ID;
}

function parsePort(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

/**
 * Parsed-alias cache keyed by file path. getSnapshot() calls listSshAliases()
 * on every state broadcast (including 25Hz during streaming), so avoid
 * re-reading and re-parsing ~/.ssh/config unless its stat signature changed.
 */
const sshAliasCache = new Map();

/** Parse ~/.ssh/config Host aliases (first block settings only). */
export function listSshAliases(file = join(homedir(), ".ssh", "config")) {
  let stat;
  try {
    stat = statSync(file);
  } catch {
    sshAliasCache.delete(file);
    return [];
  }
  const cached = sshAliasCache.get(file);
  if (
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.ctimeMs === stat.ctimeMs &&
    cached.size === stat.size
  ) {
    return cached.aliases;
  }
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const aliases = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(\S+)\s+(.+)$/);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = match[2].trim().replace(/^"(.*)"$/, "$1");
    if (key === "host") {
      const names = value.split(/\s+/).filter((name) => name && !name.includes("*") && !name.includes("?") && !name.startsWith("!"));
      current = names.length ? { alias: names[0], hostname: null, user: null, port: null, identityFile: null } : null;
      if (current) {
        // First name is display; multiple names rarely matter for a picker.
        aliases.push(current);
      }
      continue;
    }
    if (!current) continue;
    if (key === "hostname" && !current.hostname) current.hostname = value;
    else if (key === "user" && !current.user) current.user = value;
    else if (key === "port" && !current.port) current.port = parsePort(value);
    else if (key === "identityfile" && !current.identityFile) current.identityFile = value.replace(/^~(?=\/)/, homedir());
  }
  const result = aliases.filter((item) => item && item.alias);
  sshAliasCache.set(file, {
    mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs,
    size: stat.size,
    aliases: result,
  });
  return result;
}

/**
 * A host profile is either an SSH config alias or explicit connection fields.
 * @typedef {{ id?: string, name?: string, mode?: "alias"|"manual", alias?: string,
 *   host?: string, port?: number|string, user?: string, identityFile?: string }} HostProfile
 */

/** Options for the local ssh binary (no target host; used by rsync -e). */
export function sshOptionArgs(profile, extraOptions = []) {
  const args = [...SSH_BASE_ARGS];
  if (profile.knownHostsFile) {
    args.push("-o", `UserKnownHostsFile=${profile.knownHostsFile}`);
  }
  if (profile.mode === "manual") {
    const port = parsePort(profile.port);
    if (port) args.push("-p", String(port));
    if (profile.identityFile) args.push("-i", String(profile.identityFile).replace(/^~(?=\/)/, homedir()));
  }
  if (extraOptions.length) args.push(...extraOptions);
  return args;
}

/** Build the argv passed to the local ssh binary (excluding the command). */
export function sshArgs(profile, extraOptions = []) {
  const args = sshOptionArgs(profile, extraOptions);
  if (profile.mode !== "manual" && profile.alias) {
    args.push("--", profile.alias);
    return args;
  }
  const host = String(profile.host || "").trim();
  if (!host) throw new Error("缺少主机地址");
  const user = String(profile.user || "").trim();
  args.push("--", user ? `${user}@${host}` : host);
  return args;
}

/**
 * How rsync -e should invoke ssh. rsync appends the remote host and its
 * server command itself, so this must not include the host.
 */
export function sshCommandString(profile) {
  return ["ssh", ...sshOptionArgs(profile).map(shellQuote)].join(" ");
}

export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** Target part for scp/rsync remote specs. */
export function remoteSpec(profile) {
  if (profile.mode !== "manual" && profile.alias) return profile.alias;
  const user = String(profile.user || "").trim();
  const host = String(profile.host || "").trim();
  return user ? `${user}@${host}` : host;
}

function normalizeProfile(profile) {
  return {
    mode: profile.mode === "local" ? "local" : profile.mode === "manual" ? "manual" : "alias",
    alias: profile.alias || "",
    host: profile.host || "",
    port: profile.port ? Number(profile.port) : undefined,
    user: profile.user || "",
    identityFile: profile.identityFile || "",
    knownHostsFile: profile.knownHostsFile || "",
  };
}

export function profileLabel(profile) {
  if (profile.mode === "local") return "localhost";
  if (profile.mode !== "manual" && profile.alias) return profile.alias;
  const user = profile.user ? `${profile.user}@` : "";
  const port = profile.port ? `:${profile.port}` : "";
  return `${user}${profile.host}${port}`;
}

export function publicProfile(profile) {
  const n = normalizeProfile(profile);
  return {
    ...n,
    id: profile.id,
    name: profile.name || profileLabel(n),
  };
}

/**
 * Collect output from the sshExec fallback that uses temporary files (Windows).
 * Returns the same { code, stdout, stderr } shape as the regular path.
 */
function readTempOutput(dir, { outFile, errFile, code, error }) {
  try {
    const stdout = existsSync(outFile) ? readFileSync(outFile, "utf8") : "";
    const stderr = existsSync(errFile) ? readFileSync(errFile, "utf8") : "";
    return { code: code ?? -1, stdout, stderr: stderr || error || "" };
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/**
 * On Windows, Win32-OpenSSH's ssh.exe does not exit when its stdout/stderr are
 * pipes created by Node: it finishes the remote command and then stays alive,
 * so a one-shot exec would wait forever. Redirect output to temporary files
 * instead, which ssh.exe handles correctly, and read them once it exits.
 */
function sshExecViaTempFiles(binaryName, args, { input, timeoutMs, maxBytes }) {
  return new Promise((resolve) => {
    let dir;
    try {
      dir = mkdtempSync(join(tmpdir(), "acp-remote-ssh-"));
    } catch (error) {
      resolve({ code: -1, stdout: "", stderr: sshErrorMessage(error) });
      return;
    }
    const outFile = join(dir, "stdout");
    const errFile = join(dir, "stderr");
    const inFile = input === undefined ? null : join(dir, "stdin");
    let child;
    let fdOut;
    let fdErr;
    let fdIn;
    try {
      if (inFile) writeFileSync(inFile, typeof input === "string" ? input : input);
      fdOut = openSync(outFile, "w");
      fdErr = openSync(errFile, "w");
      fdIn = inFile ? openSync(inFile, "r") : null;
      child = spawn(binaryName, args, {
        stdio: [fdIn ?? "ignore", fdOut, fdErr],
        windowsHide: true,
      });
    } catch (error) {
      for (const fd of [fdOut, fdErr, fdIn]) {
        try {
          if (fd !== undefined && fd !== null) closeSync(fd);
        } catch {
          /* ignore */
        }
      }
      resolve(readTempOutput(dir, { outFile, errFile, code: -1, error: sshErrorMessage(error) }));
      return;
    }
    for (const fd of [fdOut, fdErr, fdIn]) {
      try {
        if (fd !== undefined && fd !== null) closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    let settled = false;
    let timedOut = false;
    let fallbackTimer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (fallbackTimer) clearTimeout(fallbackTimer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      // Wait briefly for the child to release the temp files, then resolve.
      fallbackTimer = setTimeout(() => {
        const result = readTempOutput(dir, { outFile, errFile, code: -2, error: "timeout" });
        if (!result.stderr) result.stderr = "timeout";
        finish(result);
      }, 500);
    }, timeoutMs);
    child.on("error", (error) => finish(readTempOutput(dir, { outFile, errFile, code: -1, error: sshErrorMessage(error) })));
    child.on("close", (code) => {
      const result = readTempOutput(dir, {
        outFile,
        errFile,
        code: timedOut ? -2 : code,
        error: timedOut ? "timeout" : undefined,
      });
      if (timedOut && !result.stderr) result.stderr = "timeout";
      finish(result);
    });
  });
}

/** Run a command over SSH and collect its output. */
export function sshExec(
  profile,
  command,
  { input, timeoutMs = 60000, maxBytes = 4 * 1024 * 1024, binary } = {},
) {
  const binaryName = binary || sshBinary();
  const args = [...sshArgs(profile), command];
  if (process.platform === "win32") {
    return sshExecViaTempFiles(binaryName, args, { input, timeoutMs, maxBytes });
  }
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(binaryName, args, {
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({ code: -1, stdout: "", stderr: sshErrorMessage(error) });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      finish({ code: -2, stdout, stderr: stderr || "timeout" });
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (stdout.length < maxBytes) stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < maxBytes) stderr += chunk;
    });
    child.on("error", (error) => finish({ code: -1, stdout, stderr: sshErrorMessage(error) }));
    child.on("close", (code) => finish({ code: code ?? -1, stdout, stderr }));
    if (input !== undefined) {
      child.stdin.on("error", () => {});
      child.stdin.end(typeof input === "string" ? input : input);
    }
  });
}

/** Start a long-lived command over SSH (used for the remote host agent). */
export function sshSpawn(profile, command, extraOptions = [], { binary } = {}) {
  const child = spawn(binary || sshBinary(), [...sshArgs(profile, extraOptions), command], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  // Registered before the caller's listeners so a missing ssh binary reaches
  // them with a clear, actionable message instead of a bare ENOENT.
  child.on("error", (error) => {
    if (error && error.code === "ENOENT") error.message = SSH_MISSING_MESSAGE;
  });
  return child;
}

/** Probe the remote server: shell, node, and sync tools. */
export async function probeServer(profile) {
  const script = [
    "printf 'ACP_REMOTE_PROBE\\n'",
    "printf 'uname='; uname -sm 2>/dev/null || true",
    "NODE_BIN=$(command -v node 2>/dev/null || bash -lc 'command -v node' 2>/dev/null || true)",
    "printf 'node=%s\\n' \"$NODE_BIN\"",
    "if [ -n \"$NODE_BIN\" ]; then printf 'nodeVersion='; \"$NODE_BIN\" -v 2>/dev/null || true; fi",
    "printf 'rsync=%s\\n' \"$(command -v rsync 2>/dev/null || true)\"",
    "printf 'tar=%s\\n' \"$(command -v tar 2>/dev/null || true)\"",
    "printf 'home=%s\\n' \"$HOME\"",
  ].join("; ");
  const result = await sshExec(profile, script, { timeoutMs: 30000 });
  if (!result.stdout.includes("ACP_REMOTE_PROBE")) {
    return {
      ok: false,
      error: (result.stderr || "").trim() || `SSH 连接失败 (code ${result.code})`,
    };
  }
  const parse = (key) => {
    const match = result.stdout.match(new RegExp(`^${key}=(.*)$`, "m"));
    return match ? match[1].trim() : null;
  };
  const nodePath = parse("node") || null;
  if (!nodePath) {
    return {
      ok: false,
      error: "服务器上未找到 Node.js (>=18)。请先在服务器安装 Node.js，或把 node 加入 PATH。",
      raw: result.stdout,
    };
  }
  return {
    ok: true,
    nodePath,
    nodeVersion: parse("nodeVersion"),
    rsync: parse("rsync") || null,
    tar: parse("tar") || null,
    uname: parse("uname") || null,
    home: parse("home") || null,
  };
}
