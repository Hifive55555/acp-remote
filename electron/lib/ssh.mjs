// Thin wrapper around the local OpenSSH client. The SSH connection is the
// transport and the authentication boundary between the desktop client and
// the remote host agent.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { connect as connectSocket, createServer as createNetServer } from "node:net";
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join, posix as pathPosix, win32 as pathWin32 } from "node:path";
import { resolveCommand } from "./platform.mjs";
import { t, translate } from "./i18n.mjs";
import { SUPPORTED_LOCALES } from "./locale.mjs";

/**
 * Legacy Chinese hint kept for callers that compare against the exported
 * constant. Production messages use SSH_MISSING_MESSAGE_KEY with t().
 */
export const SSH_MISSING_MESSAGE =
  "未找到 SSH 客户端（ssh）。Windows 请在“设置 → 应用 → 可选功能”中安装 OpenSSH 客户端，或将 ssh 加入 PATH。";
export const SSH_MISSING_MESSAGE_KEY =
  "SSH client (ssh) not found. On Windows, install the OpenSSH Client in Settings → Apps → Optional features, or add ssh to PATH.";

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

/** Legacy Chinese hint; production messages use WINDOWS_SYSTEM_SSH_HINT_KEY with t(). */
export const WINDOWS_SYSTEM_SSH_HINT =
  "检测到 Windows 自带的 OpenSSH 客户端（ssh.exe）：它从 Node 启动时会因标准输出管道问题挂起，无法用于连接服务器。" +
  "请安装 Git for Windows（自带可用的 ssh，会被自动选用），或设置环境变量 ACP_REMOTE_SSH_BIN 指向其他 ssh.exe。";
export const WINDOWS_SYSTEM_SSH_HINT_KEY =
  "Detected the OpenSSH client bundled with Windows (ssh.exe): it hangs when launched from Node because of stdout pipe issues, so it cannot be used to connect to servers. " +
  "Install Git for Windows (it includes a working ssh that is selected automatically), or set the ACP_REMOTE_SSH_BIN environment variable to another ssh.exe.";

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
  if (code === "ENOENT" || /\bENOENT\b/.test(message)) return t(SSH_MISSING_MESSAGE_KEY);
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

// ---------------------------------------------------------------------------
// Connection multiplexing (ControlMaster)
//
// Without multiplexing, every sshExec() spawns its own ssh process and pays a
// full TCP + SSH handshake. A single connect used to run probe, remote-host
// checksum and (when changed) the host script upload as three separate
// handshakes. With ControlMaster=auto the first sshExec() becomes a background
// master (ControlPersist) and the following execs ride on that connection.
//
// The long-lived HostAgent connection deliberately does NOT multiplex: its
// stderr is parsed for "Allocated port <n> for remote forward" from `-R 0:...`,
// which a mux client does not reliably reproduce. The agent keeps its own
// dedicated connection and closes the shared master when it exits.
//
// Windows: Win32-OpenSSH cannot be multiplexed (and is not used anyway), so
// multiplexing is only enabled for MSYS2/Cygwin ssh builds (e.g. the Git for
// Windows ssh that the app prefers). Anything else falls back to one ssh
// process per exec without ever spawning a mux control operation.
// ---------------------------------------------------------------------------

/** How long an idle ControlMaster stays alive after its last session ends. */
export const SSH_CONTROL_PERSIST = "10s";

function sshUserId() {
  try {
    const info = userInfo();
    const uid = typeof process.getuid === "function" ? process.getuid() : "";
    return `${info.username}:${uid}`;
  } catch {
    return process.env.USER || process.env.USERNAME || "user";
  }
}

/**
 * True when `binaryPath` is a Windows OpenSSH build that supports connection
 * multiplexing (MSYS2/Cygwin ssh, e.g. Git for Windows). Win32-OpenSSH builds
 * and bare "ssh" lookups are treated as unsupported so we never emit mux
 * options for them. Pure so it can be unit-tested on any platform.
 */
export function windowsSshSupportsMultiplex(binaryPath) {
  if (typeof binaryPath !== "string" || !binaryPath) return false;
  if (!/ssh\.exe$/i.test(binaryPath)) return false;
  if (isWindowsSystemSsh(binaryPath)) return false;
  return /[\\/](?:Git[\\/]usr[\\/]bin|msys64[\\/]usr[\\/]bin|cygwin64?[\\/]bin|usr[\\/]bin)[\\/]ssh\.exe$/i.test(
    binaryPath,
  );
}

/**
 * Whether sshExec-style one-shot connections should use a ControlMaster.
 * `ACP_REMOTE_SSH_DISABLE_MUX=1` opts out; `ACP_REMOTE_SSH_MUX=1` forces it
 * (useful for an unusual ssh build); otherwise POSIX always uses it and
 * Windows only for MSYS2/Cygwin ssh binaries.
 */
export function shouldUseSshMultiplex({
  binary = sshBinary(),
  platform = process.platform,
  env = process.env,
} = {}) {
  if (env.ACP_REMOTE_SSH_DISABLE_MUX === "1") return false;
  if (env.ACP_REMOTE_SSH_MUX === "1") return true;
  if (platform !== "win32") return true;
  return windowsSshSupportsMultiplex(binary);
}

/**
 * Path of the per-profile/per-user ControlPath socket. Kept short because
 * OpenSSH control sockets are Unix domain sockets with a ~100 byte path limit;
 * falls back to /tmp when the temp dir path is too long. On Windows (MSYS2)
 * `/tmp` is the MSYS2 temp directory, and os.tmpdir() is a Windows path that
 * Cygwin ssh may not treat as a socket path.
 */
export function sshControlPath(
  profile,
  { platform = process.platform, tmpdir: baseTmp = tmpdir(), user = sshUserId(), maxLength = 100 } = {},
) {
  const identity = JSON.stringify([
    profile?.mode || "",
    profile?.alias || "",
    profile?.host || "",
    profile?.port === undefined || profile?.port === null ? "" : String(profile.port),
    profile?.user || "",
    profile?.identityFile || "",
    profile?.knownHostsFile || "",
    user,
  ]);
  const hash = createHash("sha256").update(identity).digest("hex").slice(0, 16);
  const name = `acp-remote-ssh-${hash}.sock`;
  if (platform === "win32") return `/tmp/${name}`;
  const candidate = pathPosix.join(baseTmp, name);
  if (Buffer.byteLength(candidate) > maxLength) return `/tmp/${name}`;
  return candidate;
}

/** Build the `-o` options enabling multiplexing, or [] when unsupported/disabled. */
export function sshMultiplexArgs(
  profile,
  { binary = sshBinary(), platform = process.platform, env = process.env, tmpdir: baseTmp = tmpdir(), controlPath } = {},
) {
  if (!shouldUseSshMultiplex({ binary, platform, env })) return [];
  const path = controlPath || sshControlPath(profile, { platform, tmpdir: baseTmp });
  return ["-o", "ControlMaster=auto", "-o", `ControlPath=${path}`, "-o", `ControlPersist=${SSH_CONTROL_PERSIST}`];
}

/**
 * Ask the shared master for this profile to exit and remove its socket. Never
 * rejects; resolves true when a master was actually signalled. The control
 * socket is only touched when it exists, so this is a cheap no-op for
 * profiles/transports that never created one.
 */
export function closeSshControlMaster(
  profile,
  { binary = sshBinary(), platform = process.platform, env = process.env, tmpdir: baseTmp = tmpdir(), timeoutMs = 3000, controlPath } = {},
) {
  if (!shouldUseSshMultiplex({ binary, platform, env })) return Promise.resolve(false);
  const path = controlPath || sshControlPath(profile, { platform, tmpdir: baseTmp });
  // On Windows (MSYS2/Cygwin) `/tmp` is mapped by the ssh runtime to its own
  // temp directory, so a Node-side existsSync() check on that POSIX path is
  // meaningless. Try the control command anyway; it exits quickly when no
  // master is running, and the master unlinks its own socket.
  const windowsRuntime = platform === "win32";
  if (!windowsRuntime && !existsSync(path)) return Promise.resolve(false);
  let base;
  try {
    base = sshArgs(profile, [], { multiplex: false });
  } catch {
    return Promise.resolve(false);
  }
  const separator = base.indexOf("--");
  if (separator < 0 || separator + 1 >= base.length) return Promise.resolve(false);
  const optionArgs = base.slice(0, separator);
  const target = base[separator + 1];
  const args = [...optionArgs, "-O", "exit", "-o", `ControlPath=${path}`, "--", target];
  return new Promise((resolve) => {
    let settled = false;
    let child;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!windowsRuntime) {
        try {
          rmSync(path, { force: true });
        } catch {
          /* ignore */
        }
      }
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child?.kill("SIGKILL");
      } catch {
        /* ignore */
      }
      finish(false);
    }, timeoutMs);
    timer.unref?.();
    try {
      child = spawn(binary, args, { stdio: "ignore", windowsHide: true });
    } catch {
      finish(false);
      return;
    }
    child.once("error", () => finish(false));
    child.once("close", (code) => finish(code === 0));
  });
}

/** The client itself is always available as a "localhost" server. */
export const LOCAL_PROFILE_ID = "localhost";

export function localProfile() {
  return {
    id: LOCAL_PROFILE_ID,
    name: t("Local (localhost)"),
    mode: "local",
    alias: "",
    host: "",
    port: undefined,
    user: "",
    identityFile: "",
  };
}

/** True for the generated localhost display name in any shipped locale. */
export function isDefaultLocalProfileName(name) {
  const value = typeof name === "string" ? name.trim() : "";
  if (!value) return true;
  if (value.toLowerCase() === "localhost") return true;
  return SUPPORTED_LOCALES.some(
    (locale) => translate(locale, "Local (localhost)") === value,
  );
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

/**
 * Options for the local ssh binary (no target host; used by rsync -e).
 * Multiplexing is opt-in via `{ multiplex: true }` so sshSpawn (the long-lived
 * HostAgent connection with `-R`) and rsync keep their own connections.
 */
export function sshOptionArgs(profile, extraOptions = [], { multiplex = false, ...muxOptions } = {}) {
  const args = [...SSH_BASE_ARGS];
  if (profile.knownHostsFile) {
    args.push("-o", `UserKnownHostsFile=${profile.knownHostsFile}`);
  }
  if (profile.mode === "manual") {
    const port = parsePort(profile.port);
    if (port) args.push("-p", String(port));
    if (profile.identityFile) args.push("-i", String(profile.identityFile).replace(/^~(?=\/)/, homedir()));
  }
  if (multiplex) args.push(...sshMultiplexArgs(profile, muxOptions));
  if (extraOptions.length) args.push(...extraOptions);
  return args;
}

/** Build the argv passed to the local ssh binary (excluding the command). */
export function sshArgs(profile, extraOptions = [], options = {}) {
  const args = sshOptionArgs(profile, extraOptions, options);
  if (profile.mode !== "manual" && profile.alias) {
    args.push("--", profile.alias);
    return args;
  }
  const host = String(profile.host || "").trim();
  if (!host) throw new Error(t("Missing host address"));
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
 * Read at most `maxBytes` from a file without loading the whole thing into
 * memory (used for the Windows sshExec temp-file fallback and other captured
 * ssh output).
 */
export function readBoundedFile(file, maxBytes = 4 * 1024 * 1024) {
  if (!existsSync(file)) return { text: "", truncated: false };
  let fd;
  try {
    fd = openSync(file, "r");
    const info = fstatSync(fd);
    const cap = Math.max(0, Number(maxBytes) || 0);
    const size = Math.min(info.size, cap);
    if (size <= 0) return { text: "", truncated: info.size > 0 && cap === 0 };
    const buffer = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      const read = readSync(fd, buffer, offset, size - offset, offset);
      if (!read) break;
      offset += read;
    }
    return { text: buffer.subarray(0, offset).toString("utf8"), truncated: info.size > offset };
  } catch {
    return { text: "", truncated: false };
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Collect stream output up to a byte cap. Data beyond the cap is counted as
 * truncated and dropped immediately so a chatty remote command cannot grow
 * memory without bound.
 */
export function createBoundedCollector(maxBytes = 4 * 1024 * 1024) {
  const cap = Math.max(0, Number(maxBytes) || 0);
  const chunks = [];
  let collected = 0;
  let truncated = false;
  return {
    push(chunk) {
      if (chunk === undefined || chunk === null) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
      if (!buffer.length) return;
      if (collected >= cap) {
        truncated = true;
        return;
      }
      const remaining = cap - collected;
      if (buffer.length > remaining) {
        chunks.push(buffer.subarray(0, remaining));
        collected = cap;
        truncated = true;
      } else {
        chunks.push(buffer);
        collected += buffer.length;
      }
    },
    toString() {
      return Buffer.concat(chunks).toString("utf8");
    },
    get truncated() {
      return truncated;
    },
    get bytes() {
      return collected;
    },
  };
}

/**
 * Collect output from the sshExec fallback that uses temporary files (Windows).
 * Returns the same { code, stdout, stderr } shape as the regular path. The
 * files are read with the same byte cap as the pipe path so a huge remote
 * output does not get loaded in full.
 */
export function readTempOutput(dir, { outFile, errFile, code, error, maxBytes = 4 * 1024 * 1024 }) {
  try {
    const out = readBoundedFile(outFile, maxBytes);
    const err = readBoundedFile(errFile, maxBytes);
    const result = { code: code ?? -1, stdout: out.text, stderr: err.text || error || "" };
    if (out.truncated || err.truncated) result.truncated = true;
    return result;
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
      resolve(readTempOutput(dir, { outFile, errFile, code: -1, error: sshErrorMessage(error), maxBytes }));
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
        const result = readTempOutput(dir, { outFile, errFile, code: -2, error: "timeout", maxBytes });
        if (!result.stderr) result.stderr = "timeout";
        finish(result);
      }, 500);
    }, timeoutMs);
    child.on("error", (error) =>
      finish(readTempOutput(dir, { outFile, errFile, code: -1, error: sshErrorMessage(error), maxBytes })),
    );
    child.on("close", (code) => {
      const result = readTempOutput(dir, {
        outFile,
        errFile,
        code: timedOut ? -2 : code,
        error: timedOut ? "timeout" : undefined,
        maxBytes,
      });
      if (timedOut && !result.stderr) result.stderr = "timeout";
      finish(result);
    });
  });
}

/**
 * Run a command over SSH and collect its output.
 * One-shot execs reuse the per-profile ControlMaster when the ssh build
 * supports it (see sshMultiplexArgs); pass `multiplex: false` to force a
 * dedicated connection. stdout/stderr are byte-capped by `maxBytes`.
 */
export function sshExec(
  profile,
  command,
  { input, timeoutMs = 60000, maxBytes = 4 * 1024 * 1024, binary, multiplex } = {},
) {
  const binaryName = binary || sshBinary();
  const useMultiplex = multiplex === undefined ? shouldUseSshMultiplex({ binary: binaryName }) : Boolean(multiplex);
  const args = [...sshArgs(profile, [], { multiplex: useMultiplex, binary: binaryName }), command];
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
    const stdout = createBoundedCollector(maxBytes);
    const stderr = createBoundedCollector(maxBytes);
    const resultOf = (code, errorText) => {
      const result = { code, stdout: stdout.toString(), stderr: stderr.toString() || errorText || "" };
      if (stdout.truncated || stderr.truncated) result.truncated = true;
      return result;
    };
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
      finish(resultOf(-2, "timeout"));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", (error) => finish(resultOf(-1, sshErrorMessage(error))));
    child.on("close", (code) => finish(resultOf(code ?? -1)));
    if (input !== undefined) {
      child.stdin.on("error", () => {});
      child.stdin.end(typeof input === "string" ? input : input);
    }
  });
}

/**
 * Start a long-lived command over SSH (used for the remote host agent).
 * Never multiplexed: the agent's stderr is parsed for the `-R 0:...` tunnel
 * port, which stays reliable only on a dedicated connection.
 */
export function sshSpawn(profile, command, extraOptions = [], { binary } = {}) {
  const child = spawn(binary || sshBinary(), [...sshArgs(profile, extraOptions), command], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  // Registered before the caller's listeners so a missing ssh binary reaches
  // them with a clear, actionable message instead of a bare ENOENT.
  child.on("error", (error) => {
    if (error && error.code === "ENOENT") error.message = t(SSH_MISSING_MESSAGE_KEY);
  });
  return child;
}

// ---------------------------------------------------------------------------
// Temporary local port forwarding for browser OAuth loopback callbacks
// ---------------------------------------------------------------------------

const LOCAL_FORWARD_STDERR_LIMIT = 4096;
const LOCAL_FORWARD_ERROR_DETAIL_LIMIT = 500;
const LOCAL_FORWARD_POLL_INTERVAL_MS = 100;
const LOCAL_FORWARD_KILL_GRACE_MS = 1000;

function normalizeForwardPort(value, field) {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    const error = new Error(
      `Invalid ${field}: ${JSON.stringify(value)} (expected an integer from 1 to 65535)`,
    );
    error.code = "EINVAL";
    throw error;
  }
  return parsed;
}

/**
 * Build the argv for a dedicated non-multiplexed ssh process that opens a
 * temporary local forward (A 127.0.0.1:<localPort> -> B <remoteHost>:<remotePort>).
 * Pure so tests can verify the arguments on every platform.
 */
export function localForwardArgs(
  profile,
  { localPort, remoteHost = "127.0.0.1", remotePort = localPort } = {},
) {
  const local = normalizeForwardPort(localPort, "localPort");
  const remote = normalizeForwardPort(remotePort, "remotePort");
  if (
    typeof remoteHost !== "string" ||
    !remoteHost.trim() ||
    /[\s\0\r\n]/.test(remoteHost)
  ) {
    const error = new Error("Invalid remoteHost for SSH local port forwarding");
    error.code = "EINVAL";
    throw error;
  }
  return sshArgs(profile, [
    "-N",
    "-o",
    "ExitOnForwardFailure=yes",
    "-L",
    `127.0.0.1:${local}:${remoteHost.trim()}:${remote}`,
  ]);
}

function sanitizeLocalForwardStderr(text, maxLength = LOCAL_FORWARD_ERROR_DETAIL_LIMIT) {
  const cleaned = String(text || "")
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\b(password|passphrase|token|secret)\s*[:=]\s*\S+/gi, "$1=***")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxLength) return cleaned;
  return `…${cleaned.slice(-maxLength)}`;
}

function localForwardError(baseMessage, { code, stderr } = {}) {
  const detail = sanitizeLocalForwardStderr(stderr);
  const error = new Error(detail ? `${baseMessage}: ${detail}` : baseMessage);
  if (code) error.code = code;
  return error;
}

function spawnFailureToForwardError(error, stderr) {
  if (error && error.code === "ENOENT") {
    const result = new Error(t(SSH_MISSING_MESSAGE_KEY));
    result.code = "ENOENT";
    result.cause = error;
    return result;
  }
  return localForwardError(
    `Failed to start SSH local port forward: ${error?.message || String(error)}`,
    { code: error?.code || "EINVAL", stderr },
  );
}

function exitFailureToForwardError(info, stderr) {
  const detail =
    info && info.code !== null && info.code !== undefined
      ? `code ${info.code}`
      : info && info.signal
        ? `signal ${info.signal}`
        : "unknown status";
  return localForwardError(
    `SSH local port forward exited before the tunnel was ready (${detail})`,
    { code: "ESSH", stderr },
  );
}

function checkLocalForwardPortAvailable(port) {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    let settled = false;
    const fail = (cause) => {
      if (settled) return;
      settled = true;
      if (server.listening) {
        try {
          server.close();
        } catch {
          /* ignore */
        }
      }
      const error = new Error(`Local port ${port} is already in use`);
      error.code = "ELOCALPORT";
      if (cause?.code && cause.code !== "EADDRINUSE") {
        error.message = `Cannot bind local port ${port} for the browser callback: ${
          cause.message || cause.code
        }`;
      }
      error.cause = cause;
      reject(error);
    };
    server.once("error", fail);
    try {
      server.listen({ host: "127.0.0.1", port, exclusive: true }, () => {
        server.close((closeError) => {
          if (settled) return;
          settled = true;
          if (closeError) {
            reject(
              localForwardError(
                `Cannot release local port ${port} before starting the browser callback tunnel: ${
                  closeError.message || closeError.code || String(closeError)
                }`,
                { code: "ELOCALPORT" },
              ),
            );
            return;
          }
          resolve();
        });
      });
    } catch (error) {
      fail(error);
    }
  });
}

function probeLocalForward(port, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let socket = null;
    let timer = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        socket?.destroy();
      } catch {
        /* ignore */
      }
      resolve(ok);
    };
    timer = setTimeout(() => finish(false), timeoutMs);
    try {
      socket = connectSocket({ host: "127.0.0.1", port });
    } catch {
      finish(false);
      return;
    }
    socket.once("connect", () => {
      try {
        socket.write(
          "HEAD / HTTP/1.0\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
        );
      } catch {
        finish(false);
      }
    });
    socket.once("data", () => finish(true));
    socket.once("end", () => finish(false));
    socket.once("error", () => finish(false));
    socket.once("close", () => finish(false));
  });
}

function waitForForwardChildExit(child) {
  if (
    !child ||
    child.pid === undefined ||
    child.exitCode !== null ||
    child.signalCode !== null
  ) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    let graceTimer = null;
    let hardTimer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (graceTimer) clearTimeout(graceTimer);
      if (hardTimer) clearTimeout(hardTimer);
      child.removeListener("exit", finish);
      child.removeListener("close", finish);
      resolve();
    };
    child.once("exit", finish);
    child.once("close", finish);
    let signalled = false;
    try {
      signalled = child.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    if (!signalled && (child.exitCode !== null || child.signalCode !== null)) {
      finish();
      return;
    }
    graceTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }, LOCAL_FORWARD_KILL_GRACE_MS);
    hardTimer = setTimeout(finish, LOCAL_FORWARD_KILL_GRACE_MS + 1500);
  });
}

function waitForwardPoll(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Start a temporary ssh local port forward and wait until the forwarded port
 * actually accepts a connection and returns data. The listener is bound to
 * 127.0.0.1 only; an existing local listener is reported as ELOCALPORT rather
 * than being mistaken for a working tunnel.
 *
 * Resolves to `{ localPort, remotePort, close }`; callers must call close()
 * (idempotent) to terminate the dedicated ssh child process.
 */
export async function startSshLocalForward(
  profile,
  {
    localPort,
    remoteHost = "127.0.0.1",
    remotePort = localPort,
    binary,
    timeoutMs = 8000,
    probeTimeoutMs = 400,
  } = {},
) {
  const local = normalizeForwardPort(localPort, "localPort");
  const remote = normalizeForwardPort(remotePort, "remotePort");
  const args = localForwardArgs(profile, {
    localPort: local,
    remoteHost,
    remotePort: remote,
  });
  const waitMs =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 8000;
  const probeMs =
    Number.isFinite(Number(probeTimeoutMs)) && Number(probeTimeoutMs) > 0
      ? Number(probeTimeoutMs)
      : 400;

  await checkLocalForwardPortAvailable(local);

  let child;
  try {
    child = spawn(binary || sshBinary(), args, {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
  } catch (error) {
    throw spawnFailureToForwardError(error, "");
  }

  let stderrTail = "";
  let spawnError = null;
  let exited = false;
  let exitInfo = null;
  child.stderr?.on("error", () => {});
  child.stderr?.on("data", (chunk) => {
    stderrTail = `${stderrTail}${String(chunk)}`.slice(-LOCAL_FORWARD_STDERR_LIMIT);
  });
  child.once("error", (error) => {
    spawnError = error;
  });
  child.once("close", (code, signal) => {
    exited = true;
    exitInfo = { code, signal };
  });

  let closePromise = null;
  const close = () => {
    if (!closePromise) closePromise = waitForForwardChildExit(child);
    return closePromise;
  };

  try {
    const deadline = Date.now() + waitMs;
    for (;;) {
      if (spawnError) throw spawnFailureToForwardError(spawnError, stderrTail);
      if (exited) throw exitFailureToForwardError(exitInfo, stderrTail);
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw localForwardError(
          `SSH local port forward timed out after ${waitMs}ms`,
          { code: "ETIMEDOUT", stderr: stderrTail },
        );
      }
      const ok = await probeLocalForward(
        local,
        Math.max(20, Math.min(probeMs, remaining)),
      );
      if (spawnError) throw spawnFailureToForwardError(spawnError, stderrTail);
      if (exited) throw exitFailureToForwardError(exitInfo, stderrTail);
      if (ok) {
        if (Date.now() > deadline) {
          throw localForwardError(
            `SSH local port forward timed out after ${waitMs}ms`,
            { code: "ETIMEDOUT", stderr: stderrTail },
          );
        }
        return {
          localPort: local,
          remotePort: remote,
          close,
        };
      }
      const pause = Math.min(
        LOCAL_FORWARD_POLL_INTERVAL_MS,
        Math.max(0, deadline - Date.now()),
      );
      if (pause <= 0) {
        throw localForwardError(
          `SSH local port forward timed out after ${waitMs}ms`,
          { code: "ETIMEDOUT", stderr: stderrTail },
        );
      }
      await waitForwardPoll(pause);
    }
  } catch (error) {
    try {
      await close();
    } catch {
      /* ignore */
    }
    throw error;
  }
}

/** Minimum Node.js major version required on the remote server. */
export const MIN_NODE_MAJOR = 18;
/** Node version ACP Remote bootstraps when a remote Host has no usable Node. */
const configuredManagedRemoteNodeVersion = process.env.ACP_REMOTE_NODE_VERSION;
export const MANAGED_REMOTE_NODE_VERSION =
  /^\d+\.\d+\.\d+$/.test(configuredManagedRemoteNodeVersion || "")
    ? configuredManagedRemoteNodeVersion
    : "22.14.0";

/**
 * Parse a Node.js version string (`v22.12.0`, `18.19.0`, ...). Returns null
 * when the text does not contain a recognizable version, so callers never
 * treat unparseable output as a usable Node.js installation.
 */
export function parseNodeVersion(raw) {
  const text = String(raw ?? "").trim();
  const match = text.match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isInteger(major) || !Number.isInteger(minor) || !Number.isInteger(patch)) return null;
  return { major, minor, patch, raw: text };
}

/**
 * Validate the server's Node.js version against the minimum major version.
 * Returns { ok: true, version } or { ok: false, error } with an actionable
 * localized message. Unparseable/missing output is a failure.
 */
export function checkNodeVersion(raw, { minimumMajor = MIN_NODE_MAJOR } = {}) {
  const version = parseNodeVersion(raw);
  if (!version) {
    return {
      ok: false,
      error: t(
        "Cannot recognize the Node.js version on the server{version}: Node.js >= {minimum} is required. Make sure node runs correctly on the server, or add Node.js to PATH.",
        { version: raw ? `（${String(raw).trim()}）` : "", minimum: minimumMajor },
      ),
    };
  }
  if (version.major < minimumMajor) {
    return {
      ok: false,
      error: t(
        "The Node.js version on the server is {version}, below the required {minimum}. Upgrade to Node.js >= {minimum} before connecting.",
        { version: version.raw, minimum: minimumMajor },
      ),
    };
  }
  return { ok: true, version };
}

/**
 * Probe and, when necessary, bootstrap the remote Host runtime. The bootstrap
 * is deliberately POSIX-shell based because this is the only code path that
 * runs before host/host.mjs exists on the remote machine. It installs one
 * fixed Node distribution under ~/.acp-remote/runtimes/node and then returns
 * that absolute executable path to HostAgent.
 */
export async function probeServer(profile, { exec = sshExec } = {}) {
  const version = String(MANAGED_REMOTE_NODE_VERSION).replace(/[^0-9A-Za-z.+-]/g, "");
  const script = [
    "printf 'ACP_REMOTE_PROBE\\n'",
    "printf 'uname='; uname -sm 2>/dev/null || true",
    "NODE_BIN=$(command -v node 2>/dev/null || bash -lc 'command -v node' 2>/dev/null || true)",
    `if [ -n "$NODE_BIN" ]; then
  NODE_MAJOR=$("$NODE_BIN" -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)
  case "$NODE_MAJOR" in
    ''|[!0-9]*) NODE_BIN= ;;
    0|1|2|3|4|5|6|7|8|9|10|11|12|13|14|15|16|17) NODE_BIN= ;;
  esac
fi`,
    `if [ -z "$NODE_BIN" ]; then
  OS=$(uname -s 2>/dev/null || true)
  ARCH=$(uname -m 2>/dev/null || true)
  case "$OS:$ARCH" in
    Linux:x86_64|Linux:amd64) TARGET_OS=linux; TARGET_ARCH=x64 ;;
    Linux:aarch64|Linux:arm64) TARGET_OS=linux; TARGET_ARCH=arm64 ;;
    Linux:armv7l|Linux:armv7*) TARGET_OS=linux; TARGET_ARCH=armv7l ;;
    Darwin:x86_64|Darwin:amd64) TARGET_OS=darwin; TARGET_ARCH=x64 ;;
    Darwin:arm64|Darwin:aarch64) TARGET_OS=darwin; TARGET_ARCH=arm64 ;;
    *) TARGET_OS=; TARGET_ARCH= ;;
  esac
  if [ -n "$TARGET_OS" ] && [ -n "$TARGET_ARCH" ]; then
    NODE_VERSION=${JSON.stringify(version)}
    NODE_BASE="node-v$NODE_VERSION-$TARGET_OS-$TARGET_ARCH"
    NODE_ROOT="$HOME/.acp-remote/runtimes/node/$NODE_VERSION/$TARGET_OS-$TARGET_ARCH"
    NODE_DIR="$NODE_ROOT/$NODE_BASE"
    CACHED_NODE="$NODE_DIR/bin/node"
    if [ -x "$CACHED_NODE" ]; then NODE_BIN="$CACHED_NODE"; fi
    if [ -z "$NODE_BIN" ] && command -v tar >/dev/null 2>&1; then
      ARCHIVE="$NODE_BASE.tar.gz"
      URL="https://nodejs.org/dist/v$NODE_VERSION/$ARCHIVE"
      TMP_ROOT="$HOME/.acp-remote/runtimes/node/.bootstrap-$$"
      mkdir -p "$TMP_ROOT" "$NODE_ROOT" 2>/dev/null || true
      ARCHIVE_PATH="$TMP_ROOT/$ARCHIVE"
      if command -v curl >/dev/null 2>&1; then
        curl -fsSL --connect-timeout 15 --max-time 600 "$URL" -o "$ARCHIVE_PATH" >/dev/null 2>&1
      elif command -v wget >/dev/null 2>&1; then
        wget -q -T 600 -O "$ARCHIVE_PATH" "$URL" >/dev/null 2>&1
      else
        rm -rf "$TMP_ROOT"
        ARCHIVE_PATH=
      fi
      if [ -s "$ARCHIVE_PATH" ]; then
        SUMS_PATH="$TMP_ROOT/SHASUMS256.txt"
        if command -v curl >/dev/null 2>&1; then
          curl -fsSL --connect-timeout 15 --max-time 60 "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$SUMS_PATH" >/dev/null 2>&1
        elif command -v wget >/dev/null 2>&1; then
          wget -q -T 60 -O "$SUMS_PATH" "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" >/dev/null 2>&1
        fi
        EXPECTED_SUM=$(awk -v file="$ARCHIVE" '$2 == file || $2 == "*" file { print $1; exit }' "$SUMS_PATH" 2>/dev/null || true)
        ACTUAL_SUM=
        if [ -n "$EXPECTED_SUM" ] && command -v sha256sum >/dev/null 2>&1; then
          ACTUAL_SUM=$(sha256sum "$ARCHIVE_PATH" 2>/dev/null | awk '{print $1}')
        elif [ -n "$EXPECTED_SUM" ] && command -v shasum >/dev/null 2>&1; then
          ACTUAL_SUM=$(shasum -a 256 "$ARCHIVE_PATH" 2>/dev/null | awk '{print $1}')
        fi
        if [ -n "$EXPECTED_SUM" ] && [ "$EXPECTED_SUM" = "$ACTUAL_SUM" ] && tar -xzf "$ARCHIVE_PATH" -C "$TMP_ROOT" >/dev/null 2>&1 && [ -x "$TMP_ROOT/$NODE_BASE/bin/node" ]; then
          rm -rf "$NODE_DIR"
          mv "$TMP_ROOT/$NODE_BASE" "$NODE_DIR" 2>/dev/null || true
          if [ -x "$NODE_DIR/bin/node" ]; then NODE_BIN="$NODE_DIR/bin/node"; fi
        fi
      fi
      rm -rf "$TMP_ROOT"
    fi
  fi
fi`,
    "printf 'node=%s\\n' \"$NODE_BIN\"",
    "if [ -n \"$NODE_BIN\" ]; then printf 'nodeVersion='; \"$NODE_BIN\" -v 2>/dev/null || true; fi",
    "printf 'rsync=%s\\n' \"$(command -v rsync 2>/dev/null || true)\"",
    "printf 'tar=%s\\n' \"$(command -v tar 2>/dev/null || true)\"",
    "home=${HOME:-}; printf 'home=%s\\n' \"$home\"",
  ].join("; ");
  // A first-time bootstrap may download and unpack a Node archive. Keep the
  // normal probe fast when Node exists, while allowing the bounded download
  // path to complete.
  const result = await exec(profile, script, { timeoutMs: 11 * 60 * 1000 });
  if (!result.stdout.includes("ACP_REMOTE_PROBE")) {
    return {
      ok: false,
      error: (result.stderr || "").trim() || t("SSH connection failed (code {code})", { code: result.code }),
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
      error: t("Node.js (>=18) was not found on the server. Install Node.js on the server, or add node to PATH."),
      raw: result.stdout,
    };
  }
  const nodeVersionRaw = parse("nodeVersion");
  const versionCheck = checkNodeVersion(nodeVersionRaw);
  if (!versionCheck.ok) {
    return {
      ok: false,
      error: versionCheck.error,
      nodePath,
      nodeVersion: nodeVersionRaw,
      raw: result.stdout,
    };
  }
  return {
    ok: true,
    nodePath,
    nodeVersion: nodeVersionRaw,
    nodeMajor: versionCheck.version.major,
    rsync: parse("rsync") || null,
    tar: parse("tar") || null,
    uname: parse("uname") || null,
    home: parse("home") || null,
  };
}
