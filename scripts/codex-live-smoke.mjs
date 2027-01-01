#!/usr/bin/env node
// Optional real Codex Live Smoke for release QA. Not run by default CI.
//
// Starts a real codex-acp against an existing isolated CODEX_HOME (or a
// freshly created temporary workspace), runs the minimal ACP flow
// initialize -> session/new -> optional model selection -> session/prompt ->
// session/close, prints a redacted summary, and exits non-zero on failure.
// It never reads or modifies ~/.codex unless the user explicitly points
// --codex-home / CODEX_HOME at it, and it never prints auth.json contents.

import { execFile, spawn } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_PROMPT = "Reply with exactly OK. Do not run tools or modify files.";
const DEFAULT_TIMEOUT_MS = 120000;
const ASSISTANT_TEXT_TAIL_CHARS = 4000;
const MAX_ERROR_DETAIL_CHARS = 4000;
const CLOSE_TIMEOUT_MS = 3000;
const EXIT_GRACE_MS = 1500;
const KILL_GRACE_MS = 1500;
const MAX_ASSISTANT_CHARS = 100000;
const MAX_STDERR_CHARS = 8000;
const MAX_NOISE_CHARS = 4000;
const AUTH_HINT =
  "Sign in to Codex again (run the Codex login) or configure an API Key in ACP Remote, then retry.";
const AUTH_ERROR_PATTERN =
  /authentication required|not authenticated|not logged in|login required|please (?:log|sign) in|sign in again|log out and sign in|unauthorized|invalid api key|incorrect api key|api key (?:is )?(?:missing|invalid|required)|access token could not be refreshed|refresh token (?:was |is )?(?:revoked|expired|invalid)|token (?:has )?(?:expired|been revoked)|could not be refreshed/i;

const USAGE = `Usage: node scripts/codex-live-smoke.mjs [options]

Runs a minimal real codex-acp turn against an existing isolated Codex login.
This is an optional release QA gate; default CI does not run it.

Options:
  --codex-home <dir>   Isolated CODEX_HOME containing auth.json (default:
                       CODEX_HOME, ACP_REMOTE_CODEX_HOME, or the newest usable
                       ~/.acp-remote/profiles/*/auth.json)
  --codex-acp <path>   codex-acp executable or script (default: CODEX_ACP_BIN,
                       ACP_REMOTE_CODEX_ACP_BIN, the managed harness-tools
                       install, then PATH)
  --cwd <dir>          Workspace directory (default: temporary directory,
                       removed after the run)
  --model <id>         Select a model with session/set_config_option
  --prompt <text>      Prompt text (default: ${JSON.stringify(DEFAULT_PROMPT)})
  --timeout-ms <ms>    Overall timeout in milliseconds (default: ${DEFAULT_TIMEOUT_MS})
  --node <path>        Node.js binary used to launch script-based codex-acp
  --json               Print a single-line machine-readable summary to stdout
  -h, --help           Show this help
`;

class SmokeError extends Error {
  constructor(code, message, { exitCode = 1, hint = "" } = {}) {
    super(message);
    this.name = "SmokeError";
    this.code = code;
    this.exitCode = exitCode;
    this.hint = hint;
  }
}

class AcpRpcError extends Error {
  constructor(error) {
    const object = error && typeof error === "object" ? error : {};
    const rpcMessage =
      typeof object.message === "string" && object.message.trim()
        ? object.message.trim()
        : typeof error === "string" && error.trim()
          ? error.trim()
          : "RPC error";
    let detail = "";
    if (object.data !== undefined) detail = extractErrorDetail(object.data);
    else if (typeof error === "string") detail = "";
    super(rpcMessage);
    this.name = "AcpRpcError";
    this.rpcCode = object.code;
    this.rpcMessage = rpcMessage;
    this.rpcData = object.data;
    this.detail = detail && detail !== rpcMessage ? detail : "";
  }
}

function extractErrorDetail(data) {
  if (typeof data === "string") return data.trim();
  if (data && typeof data === "object" && !Array.isArray(data)) {
    for (const key of ["message", "detail", "details", "error"]) {
      const value = data[key];
      if (typeof value === "string" && value.trim()) return value.trim();
      if (key === "error" && value && typeof value === "object") {
        const nested = extractErrorDetail(value);
        if (nested) return nested;
      }
    }
  }
  if (data !== undefined && data !== null) {
    try {
      const text = typeof data === "string" ? data : JSON.stringify(data);
      if (text && text !== "{}" && text !== "[]") return text;
    } catch {
      /* ignore non-serializable data */
    }
  }
  return "";
}

function formatAcpRpcError(error) {
  const message = error?.rpcMessage || error?.message || "harness RPC error";
  const detail = error?.detail || "";
  if (!detail) return message;
  const bounded =
    detail.length > MAX_ERROR_DETAIL_CHARS ? `${detail.slice(0, MAX_ERROR_DETAIL_CHARS)}…` : detail;
  if (message.includes(bounded)) return message;
  return `${message}: ${bounded}`;
}

function embeddedResultError(result) {
  if (!result || typeof result !== "object" || Array.isArray(result)) return null;
  if (result.error && typeof result.error === "object") return new AcpRpcError(result.error);
  if (typeof result.error === "string" && result.error.trim()) {
    return new AcpRpcError({ message: result.error });
  }
  if (result.isError === true && typeof result.message === "string") {
    return new AcpRpcError({ message: result.message, data: result.data });
  }
  return null;
}

function normalizeSmokeError(error) {
  if (error instanceof SmokeError) return error;
  if (error instanceof AcpRpcError) return new SmokeError("rpc_error", formatAcpRpcError(error));
  if (error instanceof Error) return new SmokeError("internal_error", error.message || String(error));
  return new SmokeError("internal_error", String(error));
}

function wrapPhaseError(code, label, error) {
  if (error instanceof SmokeError) return error;
  if (error instanceof AcpRpcError) {
    const text = formatAcpRpcError(error);
    const auth =
      AUTH_ERROR_PATTERN.test(text) ||
      (typeof error.rpcData === "string" && AUTH_ERROR_PATTERN.test(error.rpcData));
    return new SmokeError(auth ? "auth_required" : code, `${label} failed: ${text}`, {
      ...(auth ? { hint: AUTH_HINT } : {}),
    });
  }
  return new SmokeError(code, `${label} failed: ${error?.message || String(error)}`);
}

function appendBounded(current, chunk, limit) {
  const next = `${current ?? ""}${chunk ?? ""}`;
  return next.length > limit ? next.slice(-limit) : next;
}

function tailText(text, limit) {
  const value = String(text ?? "");
  if (!value) return "";
  if (value.length <= limit) return value;
  return `…${value.slice(-(limit - 1))}`;
}

function cleanText(text) {
  return String(text ?? "")
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-_]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function redactText(text, secrets = [], { includeSecrets = true } = {}) {
  let out = cleanText(text);
  if (includeSecrets) {
    const values = [...new Set((secrets || []).filter((item) => typeof item === "string" && item.length >= 4))]
      .sort((a, b) => b.length - a.length);
    for (const secret of values) out = out.split(secret).join("[redacted]");
  }
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, "Bearer [redacted]");
  out = out.replace(/\bsk-[A-Za-z0-9_-]{4,}/g, "[redacted]");
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted]");
  return out;
}

function emitWarning(message, state) {
  process.stderr.write(`Warning: ${redactText(message, state.secrets)}\n`);
}

function parseArgs(argv) {
  const options = {
    codexHome: null,
    codexAcp: null,
    cwd: null,
    model: null,
    prompt: DEFAULT_PROMPT,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    node: null,
    json: false,
    help: false,
  };
  const apply = (name, value) => {
    if (value === undefined || value === null || value === "") {
      throw new SmokeError("usage_error", `Missing value for ${name}`, {
        exitCode: 2,
        hint: "Run with --help to see supported options.",
      });
    }
    if (name === "--codex-home") options.codexHome = value;
    else if (name === "--codex-acp") options.codexAcp = value;
    else if (name === "--cwd") options.cwd = value;
    else if (name === "--model") options.model = value;
    else if (name === "--prompt") options.prompt = value;
    else if (name === "--node") options.node = value;
    else if (name === "--timeout-ms") {
      const parsed = Number(value);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        throw new SmokeError("usage_error", `--timeout-ms must be a positive integer: ${value}`, {
          exitCode: 2,
          hint: "Run with --help to see supported options.",
        });
      }
      options.timeoutMs = parsed;
    } else {
      throw new SmokeError("usage_error", `Unknown argument: ${name}`, {
        exitCode: 2,
        hint: "Run with --help to see supported options.",
      });
    }
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      continue;
    }
    if (arg === "--json") {
      options.json = true;
      continue;
    }
    if (arg.startsWith("--") && arg.includes("=")) {
      const split = arg.indexOf("=");
      const name = arg.slice(0, split);
      const value = arg.slice(split + 1);
      if (name === "--json") {
        if (value !== "true" && value !== "false") {
          throw new SmokeError("usage_error", `Invalid boolean for --json: ${value}`, { exitCode: 2 });
        }
        options.json = value === "true";
      } else {
        apply(name, value);
      }
      continue;
    }
    if (["--codex-home", "--codex-acp", "--cwd", "--model", "--prompt", "--node", "--timeout-ms"].includes(arg)) {
      const value = argv[index + 1];
      index += 1;
      apply(arg, value);
      continue;
    }
    throw new SmokeError("usage_error", `Unknown argument: ${arg}`, {
      exitCode: 2,
      hint: "Run with --help to see supported options.",
    });
  }
  if (!options.prompt || typeof options.prompt !== "string" || !options.prompt.trim()) {
    throw new SmokeError("usage_error", "--prompt must not be empty", {
      exitCode: 2,
      hint: "Run with --help to see supported options.",
    });
  }
  return options;
}

function expandHomePath(value, homeDir) {
  if (typeof value !== "string") return value;
  if (value === "~") return homeDir;
  if (value.startsWith("~/") || value.startsWith("~\\")) return join(homeDir, value.slice(2));
  return value;
}

function collectAuthSecrets(value, secrets, depth = 0) {
  if (depth > 5 || !value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === "string") {
      if (/token|key|secret|password|credential/i.test(key) && child.trim().length >= 4) {
        secrets.add(child.trim());
      }
    } else if (Array.isArray(child)) {
      for (const item of child) collectAuthSecrets(item, secrets, depth + 1);
    } else if (child && typeof child === "object") {
      collectAuthSecrets(child, secrets, depth + 1);
    }
  }
}

function inspectAuthFile(authPath) {
  let stat;
  try {
    stat = statSync(authPath);
  } catch (error) {
    return { usable: false, reason: error?.code === "ENOENT" ? "missing" : "unreadable", secrets: [] };
  }
  if (!stat.isFile()) return { usable: false, reason: "not a file", secrets: [] };
  if (stat.size === 0) return { usable: false, reason: "empty", secrets: [] };
  let raw;
  try {
    raw = readFileSync(authPath, "utf8");
  } catch {
    return { usable: false, reason: "unreadable", secrets: [] };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { usable: false, reason: "invalid JSON", secrets: [] };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { usable: false, reason: "invalid auth structure", secrets: [] };
  }
  const secrets = new Set();
  collectAuthSecrets(parsed, secrets);
  const apiKey = typeof parsed.OPENAI_API_KEY === "string" ? parsed.OPENAI_API_KEY.trim() : "";
  const tokens =
    parsed.tokens && typeof parsed.tokens === "object" && !Array.isArray(parsed.tokens)
      ? parsed.tokens
      : null;
  const hasTokens = Boolean(
    tokens &&
      ["access_token", "id_token", "refresh_token", "api_key"].some(
        (key) => typeof tokens[key] === "string" && tokens[key].trim().length > 0,
      ),
  );
  if (!apiKey && !hasTokens) {
    return { usable: false, reason: "no API key or OAuth tokens", secrets: [] };
  }
  return { usable: true, mtimeMs: stat.mtimeMs, secrets: [...secrets] };
}

function credentialError(message, reason) {
  return new SmokeError(reason === "missing" ? "auth_missing" : "auth_unreadable", message, {
    hint: "Sign in to Codex (complete the Codex login) first, then retry; pass --codex-home <profile-dir> to choose a specific isolated profile.",
  });
}

function resolveCodexHome(options, env, homeDir) {
  if (options.codexHome) {
    const dir = resolve(expandHomePath(options.codexHome, homeDir));
    const authPath = join(dir, "auth.json");
    const auth = inspectAuthFile(authPath);
    if (!auth.usable) {
      throw credentialError(
        `No usable Codex credential found in --codex-home ${dir} (auth.json: ${auth.reason}).`,
        auth.reason,
      );
    }
    return { dir, authPath, source: "--codex-home", secrets: auth.secrets };
  }
  const envName =
    env.CODEX_HOME && env.CODEX_HOME.trim()
      ? "CODEX_HOME"
      : env.ACP_REMOTE_CODEX_HOME && env.ACP_REMOTE_CODEX_HOME.trim()
        ? "ACP_REMOTE_CODEX_HOME"
        : null;
  if (envName) {
    const dir = resolve(expandHomePath(env[envName].trim(), homeDir));
    const authPath = join(dir, "auth.json");
    const auth = inspectAuthFile(authPath);
    if (!auth.usable) {
      throw credentialError(
        `No usable Codex credential found in ${envName}=${dir} (auth.json: ${auth.reason}).`,
        auth.reason,
      );
    }
    return { dir, authPath, source: envName, secrets: auth.secrets };
  }
  const profilesRoot = join(homeDir, ".acp-remote", "profiles");
  let entries = [];
  try {
    entries = readdirSync(profilesRoot, { withFileTypes: true });
  } catch {
    entries = [];
  }
  const profiles = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const dir = join(profilesRoot, entry.name);
    const authPath = join(dir, "auth.json");
    const auth = inspectAuthFile(authPath);
    if (auth.usable) {
      profiles.push({ dir, authPath, mtimeMs: auth.mtimeMs, secrets: auth.secrets });
    }
  }
  profiles.sort((a, b) => b.mtimeMs - a.mtimeMs || a.dir.localeCompare(b.dir));
  const chosen = profiles[0];
  if (!chosen) {
    throw new SmokeError(
      "auth_missing",
      `No usable Codex credential found under ${profilesRoot} (expected */auth.json).`,
      {
        hint: "Sign in to Codex in ACP Remote (complete the Codex login) or configure an API Key, then retry; or pass --codex-home <profile-dir>.",
      },
    );
  }
  return { dir: chosen.dir, authPath: chosen.authPath, source: "auto-profile", secrets: chosen.secrets };
}

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

function pathextExtensions(env) {
  const raw =
    env && typeof env.PATHEXT === "string" && env.PATHEXT.trim() ? env.PATHEXT : DEFAULT_PATHEXT;
  return [
    ...new Set(
      raw
        .split(";")
        .map((ext) => ext.trim())
        .filter(Boolean)
        .map((ext) => (ext.startsWith(".") ? ext : `.${ext}`)),
    ),
  ];
}

function findEnvPathKey(env) {
  return Object.keys(env || {}).find((key) => key.toLowerCase() === "path") || null;
}

function getEnvPath(env, platform = process.platform) {
  const key = findEnvPathKey(env);
  if (key) return env[key] || "";
  if (platform === "win32") return env?.Path || env?.PATH || "";
  return env?.PATH || "";
}

function isFileEntry(candidate) {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function isExecutableFileOnPlatform(candidate, platform = process.platform) {
  try {
    const stat = statSync(candidate);
    if (!stat.isFile()) return false;
    return platform === "win32" || (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function findFileCandidate(
  base,
  { platform = process.platform, env = process.env, tryExtensions = false, requireExecutable = false } = {},
) {
  const check = (candidate) =>
    requireExecutable ? isExecutableFileOnPlatform(candidate, platform) : isFileEntry(candidate);
  const withExtension = (name, ext) => {
    for (const variant of new Set([ext, ext.toLowerCase(), ext.toUpperCase()])) {
      const candidate = name + variant;
      if (check(candidate)) return candidate;
    }
    return null;
  };
  // On Windows, npm installs both an extensionless POSIX sh shim and a
  // .cmd/PATHEXT shim; try PATHEXT first so we never pick the sh shim.
  if (tryExtensions) {
    for (const ext of pathextExtensions(env)) {
      const match = withExtension(base, ext);
      if (match) return match;
    }
  }
  if (check(base)) return base;
  return null;
}

function findOnPath(command, { platform = process.platform, env = process.env, cwd = process.cwd() } = {}) {
  const pathValue = getEnvPath(env, platform);
  for (const rawDir of pathValue.split(platform === "win32" ? ";" : ":")) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    const base = resolve(cwd, dir, command);
    const match = findFileCandidate(base, {
      platform,
      env,
      tryExtensions: platform === "win32",
      requireExecutable: platform !== "win32",
    });
    if (match) return match;
  }
  return null;
}

function resolveExecutableInput(
  raw,
  { env, homeDir, platform = process.platform, cwd = process.cwd(), requireExecutable = false } = {},
) {
  const expanded = expandHomePath(raw, homeDir);
  if (expanded.includes("/") || expanded.includes("\\") || isAbsolute(expanded)) {
    const base = resolve(cwd, expanded);
    const match = findFileCandidate(base, {
      platform,
      env,
      tryExtensions: platform === "win32" && !extname(base),
      requireExecutable,
    });
    let isDirectory = false;
    if (!match) {
      try {
        isDirectory = statSync(base).isDirectory();
      } catch {
        /* missing */
      }
    }
    return { path: match, absolute: base, isDirectory };
  }
  return { path: findOnPath(expanded, { platform, env, cwd }), absolute: null, isDirectory: false };
}

function codexAcpMissingError(label, value, detail = "") {
  return new SmokeError(
    "codex_acp_missing",
    `Could not resolve codex-acp from ${label}${value ? ` (${value})` : ""}.${detail ? ` ${detail}` : ""}`,
    {
      hint: "Install the official Codex harness adapter (or configure it in ACP Remote Harness settings), or pass --codex-acp <path> / set CODEX_ACP_BIN.",
    },
  );
}

function resolveCodexAcp(options, env, homeDir) {
  const fromInput = (label, value) => {
    const result = resolveExecutableInput(value, { env, homeDir });
    if (!result.path) {
      const detail = result.isDirectory
        ? `${result.absolute || value} is a directory.`
        : `Path not found: ${result.absolute || value}.`;
      throw codexAcpMissingError(label, value, detail);
    }
    return { path: result.path, source: label, managedBinDir: null };
  };
  if (options.codexAcp) return fromInput("--codex-acp", options.codexAcp);
  if (env.CODEX_ACP_BIN && env.CODEX_ACP_BIN.trim()) return fromInput("CODEX_ACP_BIN", env.CODEX_ACP_BIN.trim());
  if (env.ACP_REMOTE_CODEX_ACP_BIN && env.ACP_REMOTE_CODEX_ACP_BIN.trim()) {
    return fromInput("ACP_REMOTE_CODEX_ACP_BIN", env.ACP_REMOTE_CODEX_ACP_BIN.trim());
  }
  const managedBinDir = join(
    homeDir,
    ".acp-remote",
    "harness-tools",
    "official.harness-codex",
    "codex",
    "node_modules",
    ".bin",
  );
  const managedBase = join(managedBinDir, "codex-acp");
  const managed = findFileCandidate(managedBase, {
    platform: process.platform,
    env,
    tryExtensions: process.platform === "win32",
    requireExecutable: false,
  });
  if (managed) return { path: managed, source: "managed", managedBinDir };
  const onPath = findOnPath("codex-acp", { platform: process.platform, env });
  if (onPath) return { path: onPath, source: "PATH", managedBinDir: null };
  throw new SmokeError(
    "codex_acp_missing",
    `Could not find codex-acp. Checked ${managedBase} and PATH.`,
    {
      hint: "Install the official Codex harness adapter in ACP Remote (or on PATH), or pass --codex-acp <path> / set CODEX_ACP_BIN.",
    },
  );
}

function versionParts(value) {
  return String(value ?? "")
    .replace(/^v/, "")
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((part) => Number(part));
}

function compareVersionLabels(a, b) {
  const partsA = versionParts(a);
  const partsB = versionParts(b);
  for (let index = 0; index < Math.max(partsA.length, partsB.length); index += 1) {
    const diff = (partsB[index] || 0) - (partsA[index] || 0);
    if (diff !== 0) return diff;
  }
  return String(b).localeCompare(String(a));
}

function findManagedNode(homeDir) {
  const osName =
    process.platform === "win32"
      ? "win"
      : process.platform === "darwin"
        ? "darwin"
        : process.platform === "linux"
          ? "linux"
          : null;
  const nodeArch =
    process.arch === "x64" || process.arch === "arm64"
      ? process.arch
      : process.arch === "arm" && process.platform === "linux"
        ? "armv7l"
        : null;
  if (!osName || !nodeArch) return null;
  const root = join(homeDir, ".acp-remote", "runtimes", "node");
  let versions = [];
  try {
    versions = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(compareVersionLabels);
  } catch {
    return null;
  }
  for (const version of versions) {
    const base = `node-v${version}-${osName}-${nodeArch}`;
    const dir = join(root, version, `${osName}-${nodeArch}`, base);
    const node = join(dir, process.platform === "win32" ? "node.exe" : join("bin", "node"));
    if (isExecutableFileOnPlatform(node)) return node;
  }
  return null;
}

function resolveNode(options, env, homeDir) {
  if (options.node) {
    const result = resolveExecutableInput(options.node, {
      env,
      homeDir,
      requireExecutable: process.platform !== "win32",
    });
    if (!result.path) {
      throw new SmokeError("node_missing", `Node.js binary not found: ${result.absolute || options.node}`, {
        hint: "Pass --node <path> pointing to a Node.js executable.",
      });
    }
    return result.path;
  }
  if (
    process.execPath &&
    !process.versions.electron &&
    isExecutableFileOnPlatform(process.execPath)
  ) {
    return process.execPath;
  }
  const managed = findManagedNode(homeDir);
  if (managed) return managed;
  if (process.execPath && isFileEntry(process.execPath)) return process.execPath;
  throw new SmokeError("node_missing", "Could not find a Node.js binary to run codex-acp.", {
    hint: "Pass --node <path> pointing to a Node.js executable.",
  });
}

function readFirstLine(file) {
  let descriptor = null;
  try {
    descriptor = openSync(file, "r");
    const buffer = Buffer.alloc(256);
    const bytes = readSync(descriptor, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytes).toString("utf8").split(/\r?\n/, 1)[0] || "";
  } catch {
    return "";
  } finally {
    if (descriptor !== null) {
      try {
        closeSync(descriptor);
      } catch {
        /* ignore */
      }
    }
  }
}

function shouldRunWithNode(file) {
  const ext = extname(file).toLowerCase();
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") return true;
  if (process.platform !== "win32") {
    try {
      const stat = statSync(file);
      if (stat.isFile() && (stat.mode & 0o111) === 0) return true;
    } catch {
      /* fall through to shebang check */
    }
  }
  return /^#!.*\bnode(?:js)?\b/.test(readFirstLine(file));
}

function buildSpawnSpec(codexAcp, nodePath, env) {
  const target = codexAcp.path;
  if (shouldRunWithNode(target)) {
    return { file: nodePath, args: [target], windowsVerbatimArguments: false };
  }
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(target)) {
    const comspec = env.ComSpec || env.COMSPEC || "cmd.exe";
    const quoted = `"${target.replace(/"/g, '\\"')}"`;
    return {
      file: comspec,
      args: ["/d", "/s", "/c", `"${quoted}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { file: target, args: [], windowsVerbatimArguments: false };
}

function buildChildEnv(baseEnv, codexHome, nodePath, codexAcp) {
  const env = { ...baseEnv };
  env.CODEX_HOME = codexHome;
  const pathKey = findEnvPathKey(env) || (process.platform === "win32" ? "Path" : "PATH");
  const prepend = [dirname(nodePath)];
  if (codexAcp.managedBinDir) prepend.push(codexAcp.managedBinDir);
  if (codexAcp.path) prepend.push(dirname(codexAcp.path));
  const current = env[pathKey] || "";
  const parts = [...new Set([...prepend.filter(Boolean), ...current.split(delimiter)])].filter(Boolean);
  env[pathKey] = parts.join(delimiter);
  return env;
}

function findModelOption(configOptions) {
  if (!Array.isArray(configOptions)) return null;
  return (
    configOptions.find((option) => option && typeof option === "object" && option.category === "model") ||
    configOptions.find(
      (option) =>
        option &&
        typeof option === "object" &&
        (option.id === "model" ||
          /(^|[._-])model($|[._-])/i.test(String(option.id || "")) ||
          /^(model|模型)$/i.test(String(option.name || ""))),
    ) ||
    null
  );
}

function waitForExit(proc, timeoutMs) {
  return new Promise((resolvePromise) => {
    if (!proc || !proc.pid || proc.exitCode !== null || proc.signalCode !== null) {
      resolvePromise(true);
      return;
    }
    let settled = false;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      proc.removeListener("exit", onExit);
      resolvePromise(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), Math.max(1, timeoutMs));
    proc.once("exit", onExit);
  });
}

async function terminateProcessTree(proc, { graceMs = KILL_GRACE_MS, platform = process.platform, detached = false } = {}) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  const pid = proc.pid;
  if (pid == null) return;
  if (platform === "win32") {
    await new Promise((resolvePromise) => {
      try {
        execFile(
          "taskkill",
          ["/pid", String(pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore", timeout: 5000 },
          () => resolvePromise(),
        );
      } catch {
        resolvePromise();
      }
    });
    if (proc.exitCode === null && proc.signalCode === null) {
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
    }
    return;
  }
  const signalTree = (signal) => {
    if (detached && pid) {
      try {
        process.kill(-pid, signal);
        return;
      } catch {
        /* fall back to the direct child */
      }
    }
    try {
      proc.kill(signal);
    } catch {
      /* ignore */
    }
  };
  signalTree("SIGTERM");
  if (await waitForExit(proc, graceMs)) return;
  signalTree("SIGKILL");
  await waitForExit(proc, 500);
}

async function runLiveSmoke(options, state, env, homeDir) {
  const startedAt = Date.now();
  const deadlineAt = startedAt + options.timeoutMs;

  const auth = resolveCodexHome(options, env, homeDir);
  state.codexHome = auth.dir;
  state.secrets = auth.secrets;
  const codexAcp = resolveCodexAcp(options, env, homeDir);
  const nodePath = resolveNode(options, env, homeDir);

  let tempCwd = null;
  let cwd;
  if (options.cwd) {
    const resolvedCwd = resolve(expandHomePath(options.cwd, homeDir));
    let cwdStat = null;
    try {
      cwdStat = statSync(resolvedCwd);
    } catch {
      /* missing */
    }
    if (!cwdStat) {
      throw new SmokeError("cwd_missing", `Working directory does not exist: ${resolvedCwd}`, {
        hint: "Create it or omit --cwd to use a temporary workspace.",
      });
    }
    if (!cwdStat.isDirectory()) {
      throw new SmokeError("cwd_invalid", `Working directory is not a directory: ${resolvedCwd}`);
    }
    cwd = resolvedCwd;
  } else {
    tempCwd = mkdtempSync(join(tmpdir(), "acp-remote-codex-smoke-"));
    cwd = tempCwd;
  }

  let child = null;
  let childExited = false;
  let spawnError = null;
  let stderrTail = "";
  let stdoutNoiseTail = "";
  let stdoutBuffer = "";
  let nextRequestId = 1;
  let aborted = null;
  let currentPhase = "initialize";
  let timeoutTimer = null;
  let exitInfo = null;
  let configOptions = [];
  const pending = new Map();

  const appendAssistantText = (text) => {
    if (typeof text !== "string" || !text) return;
    state.assistantText = appendBounded(state.assistantText, text, MAX_ASSISTANT_CHARS);
  };
  const appendAssistantContent = (content) => {
    if (typeof content === "string") {
      appendAssistantText(content);
      return;
    }
    if (Array.isArray(content)) {
      for (const item of content) appendAssistantContent(item);
      return;
    }
    if (
      content &&
      typeof content === "object" &&
      (content.type === "text" || content.type === undefined) &&
      typeof content.text === "string"
    ) {
      appendAssistantText(content.text);
    }
  };
  const makeExitError = () => {
    const code = exitInfo ? exitInfo.code : child?.exitCode;
    const signal = exitInfo ? exitInfo.signal : child?.signalCode;
    const stderr = cleanText(stderrTail).trim();
    const noise = cleanText(stdoutNoiseTail).trim();
    const detail = stderr || noise;
    return new SmokeError(
      "process_exited",
      `Codex ACP exited before the smoke run completed (code=${code ?? "null"}, signal=${signal ?? "null"})${detail ? `: ${tailText(detail, 2000)}` : ""}`,
    );
  };
  const rejectAllPending = (error) => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(error);
    }
  };
  const abortRun = (error) => {
    if (aborted) return;
    aborted = error;
    rejectAllPending(error);
  };
  const isChildAlive = () =>
    Boolean(child && child.pid && !childExited && child.exitCode === null && child.signalCode === null);

  const request = (
    method,
    params,
    { timeoutMs, timeoutCode = "request_timeout", timeoutMessage } = {},
  ) => {
    if (aborted) return Promise.reject(aborted);
    if (spawnError) {
      return Promise.reject(
        new SmokeError("spawn_failed", `Failed to start Codex ACP: ${spawnError.message || spawnError}`),
      );
    }
    if (!isChildAlive()) return Promise.reject(makeExitError());
    const id = nextRequestId;
    nextRequestId += 1;
    return new Promise((resolvePromise, rejectPromise) => {
      const entry = { resolve: resolvePromise, reject: rejectPromise, timer: null };
      if (timeoutMs !== undefined) {
        entry.timer = setTimeout(() => {
          if (pending.get(id) !== entry) return;
          pending.delete(id);
          rejectPromise(
            new SmokeError(
              timeoutCode,
              timeoutMessage || `Request ${method} timed out after ${timeoutMs}ms.`,
            ),
          );
        }, timeoutMs);
        entry.timer.unref?.();
      }
      pending.set(id, entry);
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch (error) {
        if (pending.delete(id)) {
          if (entry.timer) clearTimeout(entry.timer);
          rejectPromise(
            new SmokeError(
              "write_failed",
              `Failed to send ${method} to codex-acp: ${error?.message || error}`,
            ),
          );
        }
      }
    });
  };

  const writeMessage = (message) => {
    if (!isChildAlive()) return;
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
      /* surfaced through child exit/timeout */
    }
  };
  const handleServerRequest = (id, method, params) => {
    if (method === "session/request_permission") {
      const optionsList = Array.isArray(params?.options) ? params.options : [];
      const rejectOption = optionsList.find(
        (option) =>
          option &&
          typeof option === "object" &&
          typeof option.kind === "string" &&
          option.kind.toLowerCase().includes("reject"),
      );
      if (rejectOption && typeof rejectOption.optionId === "string") {
        writeMessage({
          jsonrpc: "2.0",
          id,
          result: { outcome: { outcome: "selected", optionId: rejectOption.optionId } },
        });
      } else {
        writeMessage({ jsonrpc: "2.0", id, result: { outcome: { outcome: "cancelled" } } });
      }
      return;
    }
    writeMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not supported by acp-remote-smoke: ${method}` },
    });
  };
  const handleNotification = (method, params) => {
    if (method !== "session/update") return;
    if (state.sessionId && params?.sessionId && params.sessionId !== state.sessionId) return;
    const update = params?.update;
    if (!update || typeof update !== "object") return;
    if (update.sessionUpdate === "agent_message_chunk") {
      appendAssistantContent(update.content);
    } else if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
      configOptions = update.configOptions;
    }
  };
  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      stdoutNoiseTail = appendBounded(stdoutNoiseTail, `${line}\n`, MAX_NOISE_CHARS);
      return;
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) return;
    const hasId = Object.prototype.hasOwnProperty.call(message, "id") && message.id !== null && message.id !== undefined;
    const hasMethod = typeof message.method === "string";
    if (hasId && !hasMethod) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (message.error !== undefined && message.error !== null) {
        entry.reject(new AcpRpcError(message.error));
      } else {
        entry.resolve(message.result);
      }
      return;
    }
    if (hasMethod) {
      const params = message.params && typeof message.params === "object" ? message.params : {};
      if (hasId) handleServerRequest(message.id, message.method, params);
      else handleNotification(message.method, params);
    }
  };

  const cleanup = async () => {
    if (child) {
      if (isChildAlive() && !aborted && state.sessionId) {
        const closeTimeout = Math.min(CLOSE_TIMEOUT_MS, deadlineAt - Date.now());
        if (closeTimeout > 0) {
          currentPhase = "session/close";
          try {
            await request(
              "session/close",
              { sessionId: state.sessionId },
              {
                timeoutMs: closeTimeout,
                timeoutCode: "close_failed",
                timeoutMessage: `session/close timed out after ${Math.round(closeTimeout)}ms.`,
              },
            );
          } catch {
            /* session/close is best effort */
          }
        }
      }
      try {
        child.stdin?.end();
      } catch {
        /* ignore */
      }
      if (isChildAlive()) {
        if (aborted) {
          await terminateProcessTree(child, { graceMs: KILL_GRACE_MS, detached: process.platform !== "win32" });
        } else {
          const gracefulMs = Math.min(EXIT_GRACE_MS, deadlineAt - Date.now());
          const exitedGracefully = gracefulMs > 0 ? await waitForExit(child, gracefulMs) : false;
          if (!exitedGracefully && isChildAlive()) {
            await terminateProcessTree(child, { graceMs: KILL_GRACE_MS, detached: process.platform !== "win32" });
          }
        }
      }
      try {
        child.stdin?.destroy();
      } catch {
        /* ignore */
      }
      try {
        child.stdout?.destroy();
      } catch {
        /* ignore */
      }
      try {
        child.stderr?.destroy();
      } catch {
        /* ignore */
      }
      if (isChildAlive() && typeof child.unref === "function") child.unref();
    }
  };

  const spec = buildSpawnSpec(codexAcp, nodePath, env);
  const childEnv = buildChildEnv(env, auth.dir, nodePath, codexAcp);

  try {
    if (deadlineAt - Date.now() <= 0) {
      throw new SmokeError("timeout", `Live smoke timed out after ${options.timeoutMs}ms before starting codex-acp.`);
    }
    const detached = process.platform !== "win32";
    try {
      child = spawn(spec.file, spec.args, {
        cwd,
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        windowsVerbatimArguments: Boolean(spec.windowsVerbatimArguments),
        detached,
      });
    } catch (error) {
      throw new SmokeError(
        "spawn_failed",
        `Failed to start Codex ACP (${spec.file}): ${error?.message || error}`,
      );
    }

    child.on("error", (error) => {
      spawnError = error;
      rejectAllPending(
        new SmokeError(
          "spawn_failed",
          `Failed to start Codex ACP (${spec.file}): ${error?.message || error}`,
        ),
      );
    });
    child.on("exit", (code, signal) => {
      childExited = true;
      exitInfo = { code, signal };
    });
    child.on("close", (code, signal) => {
      childExited = true;
      if (!exitInfo) exitInfo = { code, signal };
      rejectAllPending(makeExitError());
    });
    child.stdin?.on("error", () => {
      /* surfaced through child exit/error */
    });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdoutBuffer += chunk;
      let index;
      while ((index = stdoutBuffer.indexOf("\n")) >= 0) {
        const line = stdoutBuffer.slice(0, index).replace(/\r$/, "");
        stdoutBuffer = stdoutBuffer.slice(index + 1);
        handleLine(line);
      }
      if (stdoutBuffer.length > 8 * 1024 * 1024) {
        stdoutNoiseTail = appendBounded(stdoutNoiseTail, stdoutBuffer.slice(0, 1000), MAX_NOISE_CHARS);
        stdoutBuffer = "";
      }
    });
    child.stderr?.on("data", (chunk) => {
      stderrTail = appendBounded(stderrTail, chunk, MAX_STDERR_CHARS);
    });

    const remainingAtSpawn = deadlineAt - Date.now();
    if (remainingAtSpawn <= 0) {
      throw new SmokeError("timeout", `Live smoke timed out after ${options.timeoutMs}ms while starting codex-acp.`);
    }
    timeoutTimer = setTimeout(() => {
      abortRun(
        new SmokeError(
          "timeout",
          `Live smoke timed out after ${options.timeoutMs}ms while waiting for ${currentPhase}.`,
          {
            hint: "Increase --timeout-ms, check network connectivity, and confirm Codex is signed in.",
          },
        ),
      );
    }, remainingAtSpawn);

    currentPhase = "initialize";
    let initResult;
    try {
      initResult = await request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "acp-remote-smoke", version: "0.1.0" },
      });
    } catch (error) {
      throw wrapPhaseError("initialize_failed", "initialize", error);
    }
    const initEmbedded = embeddedResultError(initResult);
    if (initEmbedded) throw wrapPhaseError("initialize_failed", "initialize", initEmbedded);
    if (!initResult || typeof initResult !== "object" || Array.isArray(initResult)) {
      throw new SmokeError("initialize_failed", "initialize returned an invalid result.");
    }
    if (initResult.protocolVersion !== undefined && initResult.protocolVersion !== 1) {
      throw new SmokeError(
        "initialize_failed",
        `initialize negotiated unsupported protocolVersion: ${String(initResult.protocolVersion)}.`,
      );
    }

    currentPhase = "session/new";
    let newResult;
    try {
      newResult = await request("session/new", { cwd, mcpServers: [] });
    } catch (error) {
      throw wrapPhaseError("session_new_failed", "session/new", error);
    }
    const newEmbedded = embeddedResultError(newResult);
    if (newEmbedded) throw wrapPhaseError("session_new_failed", "session/new", newEmbedded);
    if (!newResult || typeof newResult !== "object" || Array.isArray(newResult)) {
      throw new SmokeError("session_new_failed", "session/new returned an invalid result.");
    }
    if (typeof newResult.sessionId !== "string" || !newResult.sessionId.trim()) {
      throw new SmokeError("session_new_failed", "session/new did not return a sessionId.");
    }
    state.sessionId = newResult.sessionId;
    if (newResult.configOptions !== undefined && !Array.isArray(newResult.configOptions)) {
      throw new SmokeError("session_new_failed", "session/new returned invalid configOptions.");
    }
    configOptions = Array.isArray(newResult.configOptions) ? newResult.configOptions : [];
    const initialModelOption = findModelOption(configOptions);
    if (initialModelOption && typeof initialModelOption.currentValue === "string") {
      state.model = initialModelOption.currentValue;
    }

    if (options.model) {
      const modelOption = findModelOption(configOptions);
      if (!modelOption) {
        throw new SmokeError(
          "model_config_failed",
          `Cannot set model "${options.model}": session/new did not expose a model config option.`,
          { hint: "Omit --model or use a codex-acp build that reports model configOptions." },
        );
      }
      const currentValue = typeof modelOption.currentValue === "string" ? modelOption.currentValue : null;
      if (currentValue === options.model) {
        state.model = options.model;
      } else {
        currentPhase = "session/set_config_option";
        let setResult;
        try {
          setResult = await request("session/set_config_option", {
            sessionId: state.sessionId,
            configId: modelOption.id,
            value: options.model,
          });
        } catch (error) {
          throw wrapPhaseError(
            "model_config_failed",
            `session/set_config_option (model "${options.model}")`,
            error,
          );
        }
        const setEmbedded = embeddedResultError(setResult);
        if (setEmbedded) {
          throw wrapPhaseError(
            "model_config_failed",
            `session/set_config_option (model "${options.model}")`,
            setEmbedded,
          );
        }
        if (setResult && Array.isArray(setResult.configOptions)) configOptions = setResult.configOptions;
        const selectedOption = findModelOption(configOptions);
        const actualModel =
          selectedOption && typeof selectedOption.currentValue === "string"
            ? selectedOption.currentValue
            : options.model;
        state.model = actualModel;
        if (actualModel !== options.model) {
          emitWarning(
            `codex-acp reported model "${actualModel}" after requesting "${options.model}".`,
            state,
          );
        }
      }
    } else if (!state.model && initialModelOption && typeof initialModelOption.currentValue === "string") {
      state.model = initialModelOption.currentValue;
    }

    currentPhase = "session/prompt";
    let promptResult;
    try {
      promptResult = await request("session/prompt", {
        sessionId: state.sessionId,
        prompt: [{ type: "text", text: options.prompt }],
      });
    } catch (error) {
      throw wrapPhaseError("prompt_failed", "session/prompt", error);
    }
    const promptEmbedded = embeddedResultError(promptResult);
    if (promptEmbedded) throw wrapPhaseError("prompt_failed", "session/prompt", promptEmbedded);
    if (!promptResult || typeof promptResult !== "object" || Array.isArray(promptResult)) {
      throw new SmokeError("prompt_failed", "session/prompt returned an invalid result.");
    }
    const stopReason = promptResult.stopReason;
    if (typeof stopReason !== "string" || !stopReason.trim()) {
      throw new SmokeError("prompt_failed", "session/prompt did not return a stopReason.");
    }
    if (stopReason === "cancelled" || stopReason === "refusal") {
      throw new SmokeError("prompt_failed", `session/prompt stopped with stopReason "${stopReason}".`);
    }
    if (!["end_turn", "max_tokens", "max_turn_requests"].includes(stopReason)) {
      throw new SmokeError(
        "prompt_failed",
        `session/prompt ended with unexpected stopReason "${stopReason}".`,
      );
    }
    if (stopReason !== "end_turn") {
      emitWarning(`session/prompt stopped with stopReason "${stopReason}".`, state);
    }
    if (!cleanText(state.assistantText).trim()) {
      emitWarning("session/prompt completed without assistant text.", state);
    }
  } finally {
    try {
      await cleanup();
    } catch {
      /* cleanup is best effort and must not mask the run result */
    }
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (tempCwd) {
      try {
        rmSync(tempCwd, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }

  if (aborted) throw aborted;
}

function formatHumanSummary(summary) {
  const lines = [];
  if (summary.status === "success") {
    lines.push(`Codex live smoke succeeded in ${summary.durationMs}ms.`);
    lines.push(`  sessionId: ${summary.sessionId ?? "(none)"}`);
    lines.push(`  model: ${summary.model ?? "(default)"}`);
    lines.push(`  prompt: ${summary.prompt ?? ""}`);
    lines.push(
      `  assistantTextTail: ${summary.assistantTextTail || "(empty)"}`,
    );
  } else {
    lines.push(`Codex live smoke failed (${summary.errorCode}) in ${summary.durationMs}ms.`);
    if (summary.sessionId) lines.push(`  sessionId: ${summary.sessionId}`);
    if (summary.model) lines.push(`  model: ${summary.model}`);
    if (summary.assistantTextTail) lines.push(`  assistantTextTail: ${summary.assistantTextTail}`);
    lines.push(`  error: ${summary.errorMessage}`);
  }
  return `${lines.join("\n")}\n`;
}

async function main(argv = process.argv.slice(2)) {
  const startedAt = Date.now();
  const wantsJson = argv.includes("--json") || argv.includes("--json=true");
  const state = { sessionId: null, model: null, assistantText: "", secrets: [], codexHome: null };
  let options = null;
  let failure = null;
  try {
    options = parseArgs(argv);
    if (options.help) {
      process.stdout.write(USAGE);
      return 0;
    }
    await runLiveSmoke(options, state, process.env, homedir());
  } catch (error) {
    failure = normalizeSmokeError(error);
  }
  const durationMs = Math.max(0, Date.now() - startedAt);
  const prompt = options?.prompt ?? null;
  const summary = {
    status: failure ? "error" : "success",
    sessionId: state.sessionId ?? null,
    model: state.model ?? null,
    prompt: prompt === null ? null : redactText(prompt, state.secrets),
    assistantTextTail: tailText(
      redactText(state.assistantText, state.secrets, { includeSecrets: false }).trim(),
      ASSISTANT_TEXT_TAIL_CHARS,
    ),
    durationMs,
  };
  if (failure) {
    const message = failure.hint ? `${failure.message}\nHint: ${failure.hint}` : failure.message;
    summary.errorCode = failure.code || "error";
    summary.errorMessage = redactText(message, state.secrets);
  }
  const jsonMode = options ? options.json : wantsJson;
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    if (failure) {
      process.stderr.write(`codex-live-smoke failed (${summary.errorCode}): ${summary.errorMessage}\n`);
    }
  } else if (failure) {
    process.stderr.write(formatHumanSummary(summary));
  } else {
    process.stdout.write(formatHumanSummary(summary));
  }
  return failure ? failure.exitCode ?? 1 : 0;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isMainModule()) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`codex-live-smoke fatal: ${error?.message || error}\n`);
      process.exitCode = 1;
    },
  );
}

export { main, parseArgs };
