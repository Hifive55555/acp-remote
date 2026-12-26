#!/usr/bin/env node
// ACP Remote host agent. Runs on the remote server (invoked over SSH) and
// speaks newline-delimited JSON-RPC on stdio with the desktop client.
//
// It owns remote harness processes (ACP agents such as DSH), exposes the
// harness instances installed on this server, and proxies ACP session events
// and permission requests back to the client. Each ACP session also gets a
// localhost MCP endpoint ("acp_remote_a") whose tools run on the user's own
// computer (the desktop client) over the same stdio channel. When files live
// on A while the harness runs on B, B mounts A's workspace via sshfs through
// the reverse tunnel opened by the client's SSH connection.
//
// Zero dependencies. Node.js >= 18.

import { spawn, spawnSync, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { readFile as readFileAsync, readdir as readdirAsync, realpath as realpathAsync, stat as statAsync } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  extname,
  join,
  isAbsolute,
  posix as pathPosix,
  relative,
  resolve,
  sep,
  win32 as pathWin32,
} from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const HOST_PROTOCOL = 2;
export const HOST_VERSION = "0.3.0";

/** Capabilities advertised to the client in the hello handshake. */
export function hostCapabilities({ platform = process.platform, hasSshfs } = {}) {
  return {
    localExec: { shell: platform === "win32" ? "powershell" : "bash" },
    clientBridge: true,
    processTreeKill: true,
    mount: platform === "linux" && Boolean(hasSshfs),
  };
}

export const HOST_WORKSPACE_ROOT = () => join(homedir(), ".acp-remote", "workspaces");

const HOST_WORKSPACE_TEXT_PREVIEW_LIMIT = 4 * 1024 * 1024;
const HOST_WORKSPACE_PDF_PREVIEW_LIMIT = 25 * 1024 * 1024;

const KNOWN_HARNESSES = [
  {
    kind: "dsh",
    name: "DeepSeek Harness",
    command: "dsh",
    args: ["--profile", "acp"],
    versionArgs: ["--version"],
    supportsOnlyA: true,
  },
  {
    kind: "codex",
    name: "Codex ACP",
    command: "codex-acp",
    args: [],
    versionArgs: ["--version"],
  },
  {
    kind: "claude",
    name: "Claude Agent ACP",
    command: "claude-agent-acp",
    args: [],
    versionArgs: ["--version"],
  },
  {
    kind: "antigravity",
    name: "Antigravity CLI",
    command: "agy",
    args: ["acp", "--app-data-dir", "appdata", "--disable-telemetry"],
    versionArgs: ["--version"],
  },
];

const log = (...parts) => {
  try {
    process.stderr.write(`[host] ${parts.join(" ")}\n`);
  } catch {
    /* ignore */
  }
};

function send(message) {
  try {
    process.stdout.write(JSON.stringify(message) + "\n");
  } catch {
    /* client went away */
  }
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const CMD_ARG_NEEDS_QUOTES = /[\s"&|<>^()%!;,=]/;

function pathApiFor(platform) {
  return platform === "win32" ? pathWin32 : pathPosix;
}

function pathextExtensions(env) {
  const raw = env && typeof env.PATHEXT === "string" && env.PATHEXT.trim() ? env.PATHEXT : DEFAULT_PATHEXT;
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

/**
 * Pure command lookup used by whichSync. Uses POSIX or Windows path semantics
 * according to `platform` so it can be unit-tested on any host:
 * - commands containing "/" or "\\" (or absolute paths) are resolved against cwd;
 * - bare names are searched in PATH (";" on win32, ":" elsewhere);
 * - on win32, PATHEXT extensions are tried when the name has no extension
 *   (and after the exact name for bare names).
 */
export function resolveCommandOnPath(
  command,
  { platform = process.platform, envPath = process.env.PATH || "", env = process.env, exists = existsSync, cwd = process.cwd() } = {},
) {
  if (typeof command !== "string" || !command) return null;
  const pathApi = pathApiFor(platform);
  const check = (candidate) => {
    try {
      return Boolean(exists(candidate));
    } catch {
      return false;
    }
  };
  const withExtension = (base, ext) => {
    // Windows is case-insensitive, but injected exists() functions may not be.
    for (const variant of new Set([ext, ext.toLowerCase(), ext.toUpperCase()])) {
      const candidate = base + variant;
      if (check(candidate)) return candidate;
    }
    return null;
  };
  const extensions = platform === "win32" ? pathextExtensions(env) : [];
  const searchBase = (base, { tryExtensions }) => {
    // On Windows, cmd.exe/PowerShell resolve a bare name by trying PATHEXT
    // extensions before any extensionless file. npm installs BOTH an
    // extensionless sh shim (`dsh`) and a Windows shim (`dsh.cmd`); the sh
    // script cannot be spawned by CreateProcess, so checking the exact name
    // first picks the wrong file and spawn fails with ENOENT. Try PATHEXT
    // first, then fall back to the exact name.
    if (tryExtensions) {
      for (const ext of extensions) {
        const match = withExtension(base, ext);
        if (match) return match;
      }
    }
    if (check(base)) return base;
    return null;
  };

  if (command.includes("/") || command.includes("\\") || pathApi.isAbsolute(command)) {
    const resolved = pathApi.resolve(cwd, command);
    return searchBase(resolved, {
      tryExtensions: platform === "win32" && !pathWin32.extname(resolved),
    });
  }

  for (const rawDir of envPath.split(platform === "win32" ? ";" : ":")) {
    const dir = rawDir.trim();
    if (!dir) continue;
    const candidate = pathApi.resolve(cwd, dir, command);
    const match = searchBase(candidate, { tryExtensions: platform === "win32" });
    if (match) return match;
  }
  return null;
}

function quoteCmdArg(value) {
  const text = String(value);
  return text === "" || CMD_ARG_NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '\\"')}"` : text;
}

/**
 * Build the spawn spec for a harness command. On Windows, `.cmd`/`.bat` shims
 * cannot be spawned directly by Node; run them through `cmd.exe /d /s /c`
 * with a fully quoted command line. Other platforms/commands pass through.
 */
export function buildSpawnSpec(
  command,
  args = [],
  { platform = process.platform, comspec = process.env.ComSpec || "cmd.exe" } = {},
) {
  if (platform !== "win32" || typeof command !== "string" || !/\.(?:cmd|bat)$/i.test(command)) {
    return { file: command, args };
  }
  const quotedCommand = `"${command.replace(/"/g, '\\"')}"`;
  const commandLine = [quotedCommand, ...args.map(quoteCmdArg)].join(" ");
  // cmd.exe /s strips the outer pair of quotes before running the command line.
  // Node must pass the line verbatim: its default argument escaping would
  // re-quote the string and break the /s convention.
  return {
    file: comspec,
    args: ["/d", "/s", "/c", `"${commandLine}"`],
    windowsVerbatimArguments: true,
  };
}

/**
 * Terminate a spawned process. On POSIX send SIGTERM (callers may follow up
 * with SIGKILL). On Windows kill the whole process tree with taskkill /T /F,
 * because Node's kill only terminates the direct child and leaves
 * grandchildren running. Returns true when a termination was attempted.
 */
export function killProcessTree(proc, { platform = process.platform, spawnTaskkill = spawnSync } = {}) {
  if (!proc) return false;
  if (platform === "win32") {
    const pid = proc.pid;
    if (!pid) return false;
    try {
      spawnTaskkill("taskkill", ["/pid", String(pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
        timeout: 5000,
      });
      return true;
    } catch {
      return false;
    }
  }
  try {
    proc.kill("SIGTERM");
    return true;
  } catch {
    return false;
  }
}

function whichSync(command) {
  const resolved = resolveCommandOnPath(command);
  if (resolved) return resolved;
  // Fall back to a login shell: npm/nix global bins often live on the profile
  // PATH, which a non-interactive SSH session may not include. Windows has no
  // bash by default, so only do this on POSIX, and not for explicit paths.
  const isPathLike = typeof command === "string" && (command.includes("/") || command.includes("\\") || isAbsolute(command));
  if (process.platform === "win32" || isPathLike) return null;
  try {
    const out = execFileSync("bash", ["-lc", `command -v ${shQuote(command)}`], {
      timeout: 5000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out.split("\n").pop() || null;
  } catch {
    try {
      const out = execFileSync("sh", ["-lc", `command -v ${shQuote(command)}`], {
        timeout: 5000,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      return out.split("\n").pop() || null;
    } catch {
      return null;
    }
  }
}

/** Optional KEY=VALUE env file: ~/.acp-remote/env (e.g. DEEPSEEK_API_KEY=...). */
function loadEnvFile() {
  const file = join(homedir(), ".acp-remote", "env");
  if (!existsSync(file)) return;
  try {
    for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!match) continue;
      let value = match[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[match[1]] === undefined) process.env[match[1]] = value;
    }
  } catch (error) {
    log("failed to read env file", error.message);
  }
}

loadEnvFile();

function firstLine(text) {
  return String(text || "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
}

function versionOf(binary, versionArgs) {
  try {
    // On Windows a harness resolved to a .cmd/.bat shim must run through
    // cmd.exe; buildSpawnSpec passes non-Windows commands through unchanged.
    const spec = buildSpawnSpec(binary, versionArgs && versionArgs.length ? versionArgs : ["--version"]);
    const out = execFileSync(spec.file, spec.args, {
      timeout: 8000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
      windowsVerbatimArguments: Boolean(spec.windowsVerbatimArguments),
    });
    return firstLine(out) || null;
  } catch (error) {
    const out = firstLine(error?.stdout) || firstLine(error?.stderr);
    const raw = `${error?.stderr || ""}\n${error?.stdout || ""}`;
    if (/unexpected argument/i.test(raw) || /--version.*(?:not found|unsupported)/i.test(raw) || (out && /^error:/i.test(out))) {
      return packageVersionNear(binary);
    }
    return out || null;
  }
}

/** Some ACP adapters (codex-acp) have no --version flag; read their package.json. */
function packageVersionNear(binary) {
  try {
    let dir = dirname(realpathSync(binary));
    for (let i = 0; i < 6; i++) {
      const pkg = join(dir, "package.json");
      if (existsSync(pkg)) {
        const parsed = JSON.parse(readFileSync(pkg, "utf8"));
        if (parsed && typeof parsed.version === "string" && String(parsed.name || "").includes("codex-acp")) {
          return parsed.version;
        }
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function readCustomHarnesses() {
  const file = join(homedir(), ".acp-remote", "harnesses.json");
  if (!existsSync(file)) return { list: [], warnings: [] };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.harnesses) ? parsed.harnesses : [];
    return { list, warnings: [] };
  } catch (error) {
    return { list: [], warnings: [`无法解析 ${file}: ${error.message}`] };
  }
}

export function discoverHarnesses() {
  const warnings = [];
  const custom = readCustomHarnesses();
  warnings.push(...custom.warnings);
  const definitions = [
    ...KNOWN_HARNESSES.map((def) => ({ ...def, source: "builtin" })),
    ...custom.list.map((item, index) => ({
      id: typeof item.id === "string" && item.id ? item.id : undefined,
      kind: typeof item.kind === "string" && item.kind ? item.kind : `custom-${index + 1}`,
      name: typeof item.name === "string" && item.name ? item.name : item.kind || `Custom ${index + 1}`,
      command: item.command,
      args: Array.isArray(item.args) ? item.args.map(String) : [],
      versionArgs: Array.isArray(item.versionArgs) ? item.versionArgs.map(String) : ["--version"],
      env: item.env && typeof item.env === "object" ? item.env : undefined,
      supportsOnlyA: item.supportsOnlyA === true,
      source: "custom",
    })),
  ];

  const used = new Set();
  const harnesses = [];
  for (const def of definitions) {
    if (typeof def.command !== "string" || !def.command) continue;
    let id = def.id || def.kind;
    let n = 2;
    while (used.has(id)) id = `${def.kind}-${n++}`;
    used.add(id);
    const target = whichSync(def.command);
    const available = Boolean(target);
    const harness = {
      id,
      kind: def.kind,
      name: def.name,
      source: def.source,
      command: target || def.command,
      args: def.args,
      available,
      version: available ? versionOf(target, def.versionArgs) : null,
      env: def.env,
      supportsOnlyA: Boolean(def.supportsOnlyA),
    };
    if (!available) {
      harness.error = `未找到命令 ${def.command}`;
    }
    harnesses.push(harness);
  }
  return { harnesses, warnings };
}

function acpError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.acpRemote = true;
  return error;
}

// ---------------------------------------------------------------------------
// Environment restriction: "only A" hides the harness's native tools on B so
// the model can only act through the computer-A bridge (DSH via a profile
// overlay). Harnesses that cannot hide native tools report supportsOnlyA=false.
// ---------------------------------------------------------------------------

const DSH_ONLY_A_PATCH = [
  "# Generated by acp-remote: disable native tools so only computer-A tools remain.",
  ...[
    "tool-bash",
    "tool-pwsh",
    "tool-jobs",
    "tool-fs",
    "tool-fs-search",
    "tool-web",
    "tool-todo",
    "tool-goal",
    "tool-skill",
    "tool-agent-team",
    "tool-subagent-control",
    "tool-subagent",
    "tool-subagent-fork",
    "tool-workflow",
  ].flatMap((id) => [`- id: ${id}`, "  disabled: true"]),
  "",
].join("\n");

function onlyAPatchPath() {
  const dir = join(homedir(), ".acp-remote", "patches");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "only-a.yml");
  try {
    if (readFileSync(file, "utf8") !== DSH_ONLY_A_PATCH) writeFileSync(file, DSH_ONLY_A_PATCH);
  } catch {
    writeFileSync(file, DSH_ONLY_A_PATCH);
  }
  return file;
}

// ---------------------------------------------------------------------------
// Workspace mount: when the files live on computer A but the harness runs its
// commands on this server (B), B mounts A's workspace with sshfs through the
// reverse tunnel the client opened on its SSH connection to B. Both sides then
// see the same files, so no copy/sync is needed.
// ---------------------------------------------------------------------------

const activeMounts = new Map(); // mountPoint -> { port, path }

function mountTablePaths() {
  const out = new Set();
  try {
    for (const line of readFileSync("/proc/mounts", "utf8").split(/\r?\n/)) {
      if (!line) continue;
      // /proc/mounts columns: <source> <mountpoint> <fstype> <options> ...
      const field = line.split(" ")[1] || "";
      out.add(field.replace(/\\([0-7]{3})/g, (_m, oct) => String.fromCharCode(parseInt(oct, 8))));
    }
  } catch {
    /* ignore */
  }
  return out;
}

function isMounted(mountPoint) {
  return mountTablePaths().has(resolve(mountPoint));
}

function unmountPath(mountPoint) {
  const target = resolve(mountPoint);
  if (!isMounted(target)) {
    activeMounts.delete(target);
    return;
  }
  for (const [bin, args] of [
    ["fusermount3", ["-u", target]],
    ["fusermount3", ["-uz", target]],
    ["fusermount", ["-u", target]],
    ["umount", [target]],
    ["umount", ["-l", target]],
  ]) {
    try {
      spawnSync(bin, args, { timeout: 8000, stdio: "ignore" });
    } catch {
      /* ignore */
    }
    if (!isMounted(target)) break;
  }
  activeMounts.delete(target);
}

function workspaceMountPoint(value) {
  if (typeof value !== "string" || !isAbsolute(value) || value.includes("\0")) {
    throw acpError("EINVAL", "挂载点必须是绝对路径");
  }
  const base = resolve(HOST_WORKSPACE_ROOT());
  const target = resolve(value);
  const rel = relative(base, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw acpError("EINVAL", "挂载点必须位于 ~/.acp-remote/workspaces 内");
  }
  mkdirSync(target, { recursive: true });
  return target;
}

function waitForMount(child, mountPoint, timeoutMs = 20000) {
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(deadline);
      resolvePromise(ok);
    };
    const poll = setInterval(() => {
      if (isMounted(mountPoint)) finish(true);
    }, 200);
    const deadline = setTimeout(() => finish(false), timeoutMs);
    child.once("error", () => finish(false));
    child.once("exit", (code) => {
      if (code === 0) {
        setTimeout(() => {
          if (isMounted(mountPoint)) finish(true);
          else finish(false);
        }, 200);
      } else {
        finish(false);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Computer-A bridge (MCP over localhost HTTP)
//
// ACP agents run on this server (B). DSH and codex-acp do not use the ACP
// client's fs/terminal capabilities, so we hand each session an MCP server
// whose tools forward work to the desktop client (A) over the existing stdio
// channel. The agent keeps its native tools on B and also gains tools that
// run on A.
// ---------------------------------------------------------------------------

const bridge = {
  server: null,
  port: null,
  ids: new Set(),
  pending: new Map(),
  nextId: 1,
};

const A_TOOLS = [
  {
    name: "a_shell",
    description:
      "Run a shell command on computer A (bash -lc on Linux/macOS, PowerShell on Windows), the user's own desktop machine " +
      "(the machine running the ACP Remote client), " +
      "with its working directory set to the conversation's local workspace. Use this when a command must run on A " +
      "rather than on this server B. Returns stdout, stderr and the exit code.",
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "Shell command executed on computer A (bash -lc on Linux/macOS, PowerShell on Windows)",
        },
        timeoutMs: { type: "number", description: "Optional timeout in milliseconds (default 60000, max 600000)" },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
  {
    name: "a_read_file",
    description:
      "Read a UTF-8 text file on computer A. Paths are relative to the conversation's local workspace on A " +
      "(or an absolute path inside it). This reads the user's real local files, not the copy on server B.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace on A" },
        offset: { type: "number", description: "Optional 1-based line offset" },
        limit: { type: "number", description: "Optional maximum number of lines" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "a_write_file",
    description:
      "Write a UTF-8 text file on computer A inside the conversation's local workspace. " +
      "Use this to create or replace a file in the user's real local workspace on A.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the workspace on A" },
        content: { type: "string", description: "Full new file content" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "a_list_dir",
    description:
      "List entries of a directory on computer A inside the conversation's local workspace. " +
      "Returns names and whether each entry is a directory.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory path relative to the workspace on A (default '.')" },
      },
      additionalProperties: false,
    },
  },
];

/** Send a request from the server Host to the desktop client (A). */
function callClient(method, params, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const id = `srv-${bridge.nextId++}`;
    const timer = setTimeout(() => {
      bridge.pending.delete(id);
      reject(new Error(`${method} 在电脑 A 上执行超时`));
    }, timeoutMs);
    bridge.pending.set(id, { resolve, reject, timer });
    send({ type: "rpc", id, method, params });
  });
}

function handleClientRpcResult(msg) {
  const entry = bridge.pending.get(msg.id);
  if (!entry) return;
  bridge.pending.delete(msg.id);
  clearTimeout(entry.timer);
  if (msg.error) entry.reject(new Error(msg.error.message || String(msg.error)));
  else entry.resolve(msg.result ?? null);
}

async function handleMcpMessage(bridgeId, msg) {
  if (!msg || typeof msg !== "object") return null;
  // Notifications (no id) get no response body.
  if (msg.id === undefined || msg.id === null) return null;
  const ok = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
  switch (msg.method) {
    case "initialize": {
      const requested =
        msg.params && typeof msg.params.protocolVersion === "string" ? msg.params.protocolVersion : "2025-06-18";
      return ok({
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "acp-remote-a", version: HOST_VERSION },
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: A_TOOLS });
    case "resources/list":
      return ok({ resources: [] });
    case "prompts/list":
      return ok({ prompts: [] });
    case "logging/setLevel":
      return ok({});
    case "tools/call": {
      const name = msg.params?.name;
      const args = msg.params?.arguments || {};
      try {
        const result = await runATool(bridgeId, name, args);
        return ok({ content: [{ type: "text", text: String(result?.text ?? "") }], isError: Boolean(result?.isError) });
      } catch (error) {
        return ok({
          content: [{ type: "text", text: `error: ${error?.message ? String(error.message) : String(error)}` }],
          isError: true,
        });
      }
    }
    default:
      return err(-32601, `Method not found: ${msg.method}`);
  }
}

async function runATool(bridgeId, name, args) {
  if (name === "a_shell") {
    if (typeof args.command !== "string" || !args.command.trim()) throw new Error("command is required");
    const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 60000, 1000), 600000);
    return callClient("bridge.shell", { bridgeId, command: args.command, timeoutMs }, timeoutMs + 10000);
  }
  if (name === "a_read_file") {
    return callClient(
      "bridge.readFile",
      { bridgeId, path: args.path, offset: args.offset, limit: args.limit },
      30000,
    );
  }
  if (name === "a_write_file") {
    return callClient("bridge.writeFile", { bridgeId, path: args.path, content: args.content }, 30000);
  }
  if (name === "a_list_dir") {
    return callClient("bridge.listDir", { bridgeId, path: args.path ?? "." }, 30000);
  }
  throw new Error(`unknown tool: ${name}`);
}

function startMcpServer() {
  if (bridge.server) return Promise.resolve(bridge.port);
  bridge.server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const match = url.pathname.match(/^\/mcp\/([A-Za-z0-9-]+)$/);
      const bridgeId = match ? match[1] : null;
      if (!bridgeId || !bridge.ids.has(bridgeId)) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("not found");
        return;
      }
      if (req.method === "GET") {
        res.writeHead(405, { Allow: "POST" });
        res.end();
        return;
      }
      if (req.method === "DELETE") {
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST" });
        res.end();
        return;
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4 * 1024 * 1024) {
          res.writeHead(413);
          res.end();
          return;
        }
      }
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }));
        return;
      }
      const items = Array.isArray(payload) ? payload : [payload];
      const responses = [];
      for (const item of items) {
        const response = await handleMcpMessage(bridgeId, item);
        if (response) responses.push(response);
      }
      if (!responses.length) {
        res.writeHead(202);
        res.end();
        return;
      }
      const out = Array.isArray(payload) ? responses : responses[0];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(out));
    } catch (error) {
      try {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: String(error?.message || error) } }),
        );
      } catch {
        /* ignore */
      }
    }
  });
  return new Promise((resolve, reject) => {
    bridge.server.once("error", reject);
    bridge.server.listen(0, "127.0.0.1", () => {
      const address = bridge.server.address();
      bridge.port = typeof address === "object" && address ? address.port : 0;
      resolve(bridge.port);
    });
  });
}

class AcpSession {
  constructor({ id, harness, cwd, mcpServers = [], bridgeId = null }) {
    this.id = id;
    this.harness = harness;
    this.cwd = cwd;
    this.mcpServers = mcpServers;
    this.bridgeId = bridgeId;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.alive = false;
    this.acpSessionId = null;
    this.agentInfo = null;
    this.capabilities = null;
    this.configOptions = [];
    this.currentTurnId = null;
    this.permissions = new Map();
    this.buffer = "";
  }

  start() {
    const env = { ...process.env, ...(this.harness.env || {}) };
    const spec = buildSpawnSpec(this.harness.command, this.harness.args || []);
    this.proc = spawn(spec.file, spec.args, {
      cwd: this.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsVerbatimArguments: Boolean(spec.windowsVerbatimArguments),
    });
    this.alive = true;

    this.proc.on("error", (error) => {
      log("harness spawn error", error.message);
      this.failAll(acpError("EACP_SPAWN", `无法启动 ${this.harness.command}: ${error.message}`));
    });
    this.proc.on("exit", (code, signal) => {
      log("harness exited", code, signal);
      this.alive = false;
      const stderrTail = this.stderrTail || "";
      this.failAll(
        acpError(
          "EACP_DISCONNECTED",
          `harness 进程已退出 (code=${code ?? "null"}, signal=${signal ?? "null"})` +
            (stderrTail ? `: ${stderrTail.trim().slice(-400)}` : ""),
        ),
      );
      send({ method: "session.exited", params: { sessionId: this.id, code, signal } });
    });
    this.proc.stdin.on("error", () => {
      /* surfaced through exit/close */
    });
    this.proc.stdout.setEncoding("utf8");
    this.stderrTail = "";
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (chunk) => {
      // Keep only a small tail for diagnostics; never forward harness output
      // to the client unless a session dies unexpectedly.
      this.stderrTail = (this.stderrTail + chunk).slice(-2000);
    });

    // ACP servers can return Content-Length framed or newline-delimited JSON.
    // We accept both by scanning for complete JSON values.
    this.decoder = createInterface({ input: this.proc.stdout });
    this.decoder.on("line", (line) => this.onLine(line));
  }

  failAll(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    for (const perm of this.permissions.values()) {
      try {
        this.write({ jsonrpc: "2.0", id: perm.acpId, result: { outcome: { outcome: "cancelled" } } });
      } catch {
        /* ignore */
      }
    }
    this.permissions.clear();
  }

  write(message) {
    if (!this.alive || !this.proc?.stdin?.writable) {
      throw acpError("EACP_DISCONNECTED", "harness 连接已关闭");
    }
    this.proc.stdin.write(JSON.stringify(message) + "\n");
  }

  onLine(rawLine) {
    const line = rawLine.trim();
    if (!line) return;
    if (line.startsWith("Content-Length:")) return; // partial LSP headers unsupported
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    this.onMessage(msg);
  }

  onMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(acpError("EACP_RPC", msg.error.message || "harness RPC error"));
      } else {
        entry.resolve(msg.result ?? null);
      }
      return;
    }
    if (typeof msg.method !== "string") return;

    if (msg.id !== undefined && msg.id !== null) {
      // Server -> client request.
      if (msg.method === "session/request_permission") {
        const params = msg.params || {};
        const requestId = randomUUID();
        const toolCall = params.toolCall || {};
        const options = Array.isArray(params.options)
          ? params.options
              .filter((o) => o && typeof o.optionId === "string")
              .map((o) => ({
                optionId: o.optionId,
                name: typeof o.name === "string" ? o.name : o.optionId,
                kind: typeof o.kind === "string" ? o.kind : "unknown",
              }))
          : [];
        this.permissions.set(requestId, {
          acpId: msg.id,
          turnId: this.currentTurnId,
        });
        send({
          method: "session.permission",
          params: {
            sessionId: this.id,
            turnId: this.currentTurnId,
            requestId,
            toolCall: {
              toolCallId: toolCall.toolCallId ?? null,
              title: typeof toolCall.title === "string" ? toolCall.title : "请求权限",
              kind: typeof toolCall.kind === "string" ? toolCall.kind : "other",
              status: typeof toolCall.status === "string" ? toolCall.status : null,
              rawInput: truncateJson(toolCall.rawInput, 4000),
            },
            options,
          },
        });
        return;
      }
      this.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `unsupported: ${msg.method}` } });
      return;
    }

    // Notification.
    if (msg.method === "session/update") {
      const params = msg.params || {};
      if (params.sessionId && params.sessionId !== this.acpSessionId) return;
      const update = params.update;
      if (update && typeof update === "object") {
        if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
          this.configOptions = normalizeConfigOptions(update.configOptions);
          update.configOptions = this.configOptions;
        }
      }
      send({
        method: "session.event",
        params: { sessionId: this.id, turnId: this.currentTurnId, update },
      });
      return;
    }
    // Other harness notifications (quota/status etc.): forward as opaque event.
    if (msg.method === "quota/status_update" || msg.method === "auth/status_update") {
      send({ method: "session.event", params: { sessionId: this.id, turnId: this.currentTurnId, update: { sessionUpdate: msg.method, ...msg.params } } });
    }
  }

  request(method, params, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.alive || !this.proc?.stdin?.writable) {
        reject(acpError("EACP_DISCONNECTED", "harness 未运行"));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(acpError("EACP_TIMEOUT", `${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.write({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  notify(method, params) {
    this.write({ jsonrpc: "2.0", method, params });
  }

  async initialize() {
    const result = await this.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          session: { configOptions: { boolean: {} } },
        },
        clientInfo: { name: "acp-remote", version: HOST_VERSION },
      },
      30000,
    );
    this.agentInfo = result?.agentInfo ?? null;
    this.capabilities = result?.agentCapabilities ?? null;
    return result;
  }

  async newSession() {
    const result = await this.request(
      "session/new",
      { cwd: this.cwd, mcpServers: this.mcpServers },
      60000,
    );
    if (!result || typeof result.sessionId !== "string" || !result.sessionId) {
      throw acpError("EACP_PROTOCOL", "harness 的 session/new 未返回 sessionId");
    }
    this.acpSessionId = result.sessionId;
    this.configOptions = normalizeConfigOptions(result.configOptions);
    return result;
  }

  async resumeSession(nativeSessionId) {
    const capabilities = this.capabilities || {};
    const supported =
      (capabilities.sessionCapabilities && capabilities.sessionCapabilities.resume) ||
      capabilities.sessionCapabilities?.loadSession ||
      capabilities.loadSession;
    if (!supported) {
      throw acpError("EACP_UNSUPPORTED", "该 harness 不支持恢复会话");
    }
    const method = capabilities.sessionCapabilities?.resume ? "session/resume" : "session/load";
    const result = await this.request(
      method,
      { sessionId: nativeSessionId, cwd: this.cwd, mcpServers: this.mcpServers },
      60000,
    );
    this.acpSessionId = nativeSessionId;
    this.configOptions = normalizeConfigOptions(result?.configOptions ?? []);
    return result || {};
  }

  async close() {
    this.alive = false;
    try {
      if (this.acpSessionId) {
        await this.request("session/close", { sessionId: this.acpSessionId }, 3000).catch(() => {});
      }
    } finally {
      killProcessTree(this.proc);
      if (process.platform !== "win32") {
        setTimeout(() => {
          try {
            this.proc?.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }, 1500).unref?.();
      }
    }
  }
}

function truncateJson(value, limit) {
  if (value === undefined || value === null) return null;
  let text;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return null;
  }
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

export function normalizeConfigOptions(options) {
  if (!Array.isArray(options)) return [];
  return options
    .filter((option) => option && typeof option === "object" && typeof option.id === "string")
    .map((option) => {
      const raw = Array.isArray(option.options) ? option.options : [];
      let choices = [];
      if (raw.length && raw[0] && raw[0].group !== undefined && raw[0].options) {
        for (const group of raw) {
          for (const item of Array.isArray(group.options) ? group.options : []) {
            if (item && typeof item.value === "string") {
              choices.push({
                value: item.value,
                name: `${group.name || group.group || ""}${group.name || group.group ? " · " : ""}${item.name || item.value}`,
                description: item.description ?? null,
              });
            }
          }
        }
      } else {
        for (const item of raw) {
          if (!item || typeof item !== "object") continue;
          const value = typeof item.value === "string" ? item.value : typeof item.id === "string" ? item.id : null;
          if (value === null) continue;
          choices.push({
            value,
            name: item.name || value,
            description: item.description ?? null,
          });
        }
      }
      return {
        id: option.id,
        name: typeof option.name === "string" ? option.name : option.id,
        type: typeof option.type === "string" ? option.type : "select",
        currentValue: option.currentValue ?? null,
        choices,
      };
    });
}

// ---------------------------------------------------------------------------
// Client protocol
// ---------------------------------------------------------------------------

function hostWorkspaceError(error) {
  if (error?.acpRemote) return error;
  if (error?.code === "ENOENT") return acpError("ENOENT", "文件或目录不存在");
  if (error?.code === "EACCES" || error?.code === "EPERM") {
    return acpError("EACCES", "没有权限读取该文件或目录");
  }
  if (error?.code === "ENOTDIR") return acpError("EINVAL", "路径不是有效的目录");
  return error instanceof Error ? error : acpError("EINVAL", String(error));
}

function hostWorkspacePath(root, relativePath, allowRoot) {
  if (typeof root !== "string" || !root.trim()) throw acpError("EINVAL", "工作区目录无效");
  if (relativePath != null && typeof relativePath !== "string") {
    throw acpError("EINVAL", "路径必须是字符串");
  }
  const resolvedRoot = resolve(root);
  const requested = typeof relativePath === "string" && relativePath.trim() ? relativePath.trim() : ".";
  const target = resolve(resolvedRoot, requested);
  const rel = relative(resolvedRoot, target);
  if (rel === "") {
    if (!allowRoot) throw acpError("EINVAL", "路径不能是工作区根目录");
  } else if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw acpError("EINVAL", "路径超出工作区范围");
  }
  return { resolvedRoot, target };
}

async function hostRealWorkspacePath(root, relativePath, allowRoot) {
  const { resolvedRoot, target } = hostWorkspacePath(root, relativePath, allowRoot);
  let realRoot;
  let realTarget;
  try {
    realRoot = await realpathAsync(resolvedRoot);
    realTarget = await realpathAsync(target);
  } catch (error) {
    throw hostWorkspaceError(error);
  }
  const rel = relative(realRoot, realTarget);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw acpError("EACCES", "路径通过符号链接超出了工作区范围");
  }
  return { resolvedRoot, target, realTarget };
}

function toPosixWorkspacePath(root, target) {
  const rel = relative(root, target);
  return rel ? rel.split(sep).join("/") : "";
}

function hostLooksBinary(buffer) {
  const length = Math.min(buffer.length, 8192);
  for (let i = 0; i < length; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

function formatHostSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "未知大小";
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 || size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

/** List one directory inside a workspace root for the right-hand preview panel. */
export async function listHostWorkspace(params = {}) {
  try {
    const { resolvedRoot, target, realTarget } = await hostRealWorkspacePath(
      params.root,
      params.path,
      true,
    );
    let info;
    try {
      info = await statAsync(realTarget);
    } catch (error) {
      throw hostWorkspaceError(error);
    }
    if (!info.isDirectory()) throw acpError("EINVAL", "路径不是目录");
    let dirents;
    try {
      dirents = await readdirAsync(realTarget, { withFileTypes: true });
    } catch (error) {
      throw hostWorkspaceError(error);
    }
    const base = toPosixWorkspacePath(resolvedRoot, target);
    const entries = [];
    for (const dirent of dirents) {
      let type = dirent.isDirectory() ? "directory" : "file";
      if (dirent.isSymbolicLink()) {
        try {
          const followed = await statAsync(join(realTarget, dirent.name));
          type = followed.isDirectory() ? "directory" : "file";
        } catch {
          /* keep broken symlinks listed as files */
        }
      }
      entries.push({
        name: dirent.name,
        path: base ? `${base}/${dirent.name}` : dirent.name,
        type,
      });
    }
    entries.sort((a, b) => {
      if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });
    return { path: base, entries };
  } catch (error) {
    throw hostWorkspaceError(error);
  }
}

/** Read one workspace file on the server for preview (PDF bytes or text). */
export async function readHostWorkspace(params = {}) {
  try {
    const { resolvedRoot, target, realTarget } = await hostRealWorkspacePath(
      params.root,
      params.path,
      false,
    );
    let info;
    try {
      info = await statAsync(realTarget);
    } catch (error) {
      throw hostWorkspaceError(error);
    }
    if (info.isDirectory()) throw acpError("EINVAL", "路径是目录，不能作为文件预览");
    if (!info.isFile()) throw acpError("EINVAL", "不支持预览此类型的文件");
    const name = basename(target);
    const path = toPosixWorkspacePath(resolvedRoot, target);
    if (extname(name).toLowerCase() === ".pdf") {
      if (info.size > HOST_WORKSPACE_PDF_PREVIEW_LIMIT) {
        throw acpError(
          "E2BIG",
          `PDF 文件过大（${formatHostSize(info.size)}），仅支持预览不超过 ${formatHostSize(HOST_WORKSPACE_PDF_PREVIEW_LIMIT)} 的文件`,
        );
      }
      const buffer = await readFileAsync(realTarget);
      return {
        kind: "pdf",
        name,
        path,
        size: buffer.length,
        mimeType: "application/pdf",
        base64: buffer.toString("base64"),
      };
    }
    if (info.size > HOST_WORKSPACE_TEXT_PREVIEW_LIMIT) {
      throw acpError(
        "E2BIG",
        `文件过大（${formatHostSize(info.size)}），仅支持预览不超过 ${formatHostSize(HOST_WORKSPACE_TEXT_PREVIEW_LIMIT)} 的文本文件`,
      );
    }
    const buffer = await readFileAsync(realTarget);
    if (hostLooksBinary(buffer)) {
      return { kind: "binary", name, path, size: buffer.length };
    }
    let text = buffer.toString("utf8");
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return { kind: "text", name, path, size: buffer.length, text };
  } catch (error) {
    throw hostWorkspaceError(error);
  }
}

const sessions = new Map();

function requireSession(id) {
  const session = sessions.get(id);
  if (!session) throw acpError("ENOENT", "会话不存在");
  return session;
}

function fail(message, id) {
  send({ id, error: { code: message?.code || "EINTERNAL", message: message?.message || String(message) } });
}

async function handleRequest(msg) {
  const { id, method, params = {} } = msg;
  try {
    switch (method) {
      case "hello": {
        const platform = process.platform;
        // Protocol v2 clients may send params.clientCapabilities. Accept the
        // object and ignore unknown fields; absent or malformed values are
        // tolerated so older/newer clients keep working.
        const clientCapabilities = params?.clientCapabilities;
        if (
          clientCapabilities !== undefined &&
          (clientCapabilities === null || typeof clientCapabilities !== "object" || Array.isArray(clientCapabilities))
        ) {
          log("ignoring malformed clientCapabilities");
        }
        const { harnesses, warnings } = discoverHarnesses();
        const hasSshfs = platform === "linux" && Boolean(whichSync("sshfs"));
        send({
          id,
          result: {
            hostId: process.env.HOSTNAME || "remote",
            hostname: (await import("node:os")).hostname(),
            platform,
            arch: process.arch,
            node: process.version,
            home: homedir(),
            hostVersion: HOST_VERSION,
            protocol: HOST_PROTOCOL,
            capabilities: hostCapabilities({ hasSshfs }),
            harnesses,
            warnings,
          },
        });
        return;
      }
      case "harness.list": {
        const { harnesses, warnings } = discoverHarnesses();
        send({ id, result: { harnesses, warnings } });
        return;
      }
      case "workspace.list": {
        const result = await listHostWorkspace(params);
        send({ id, result });
        return;
      }
      case "workspace.read": {
        const result = await readHostWorkspace(params);
        send({ id, result });
        return;
      }
      case "sftp.installKey": {
        const { key } = params;
        if (typeof key !== "string" || !key.startsWith("-----BEGIN OPENSSH PRIVATE KEY-----")) {
          throw acpError("EINVAL", "无效的 SFTP 私钥");
        }
        const dir = join(homedir(), ".acp-remote");
        mkdirSync(dir, { recursive: true });
        const file = join(dir, "sftp_key");
        writeFileSync(file, key, { mode: 0o600 });
        chmodSync(file, 0o600);
        const sshfs = whichSync("sshfs");
        const fusermount = whichSync("fusermount3") || whichSync("fusermount");
        send({ id, result: { ok: true, sshfs, fusermount } });
        return;
      }
      case "mount.create": {
        const { mountPoint, user, path, port } = params;
        const mountDir = workspaceMountPoint(mountPoint);
        if (typeof user !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(user)) {
          throw acpError("EINVAL", "无效的 SFTP 用户名");
        }
        if (typeof path !== "string" || !isAbsolute(path) || /[\0\r\n]/.test(path)) {
          throw acpError("EINVAL", "电脑 A 上的工作区路径必须是绝对路径");
        }
        const tunnelPort = Number(port);
        if (!Number.isInteger(tunnelPort) || tunnelPort < 1 || tunnelPort > 65535) {
          throw acpError("EINVAL", "无效的反向隧道端口");
        }
        const sshfs = whichSync("sshfs");
        if (!sshfs) {
          throw acpError("EUNSUPPORTED", "服务器上没有安装 sshfs，请先在服务器安装（例如 apt-get install sshfs）");
        }
        const keyFile = join(homedir(), ".acp-remote", "sftp_key");
        if (!existsSync(keyFile)) throw acpError("EINVAL", "尚未安装 SFTP 私钥（请先调用 sftp.installKey）");
        unmountPath(mountDir);
        mkdirSync(mountDir, { recursive: true });
        const args = [
          `${user}@127.0.0.1:${path}`,
          mountDir,
          "-p",
          String(tunnelPort),
          "-o",
          "StrictHostKeyChecking=no",
          "-o",
          "UserKnownHostsFile=/dev/null",
          "-o",
          "BatchMode=yes",
          "-o",
          `IdentityFile=${keyFile}`,
          "-o",
          "IdentitiesOnly=yes",
          "-o",
          "ConnectTimeout=15",
          "-o",
          "ServerAliveInterval=15",
          "-o",
          "ServerAliveCountMax=3",
          "-o",
          "reconnect",
          "-o",
          "idmap=user",
        ];
        const child = spawn(sshfs, args, { stdio: ["ignore", "ignore", "pipe"] });
        let stderr = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk) => {
          if (stderr.length < 4000) stderr += chunk;
        });
        const mounted = await waitForMount(child, mountDir);
        if (!mounted) {
          try {
            child.kill("SIGKILL");
          } catch {
            /* ignore */
          }
          const detail = stderr.trim().slice(-500);
          throw acpError(
            "EMOUNT",
            `挂载电脑 A 的工作区失败${detail ? `: ${detail}` : "（sshfs 未在超时内完成挂载）"}`,
          );
        }
        activeMounts.set(mountDir, { port: tunnelPort, path });
        send({ id, result: { ok: true, mountPoint: mountDir } });
        return;
      }
      case "mount.remove": {
        const { mountPoint } = params;
        const mountDir = workspaceMountPoint(mountPoint);
        unmountPath(mountDir);
        send({ id, result: { ok: true } });
        return;
      }
      case "session.create": {
        const { harnessId, cwd, resumeNativeId, envAllow } = params;
        if (typeof harnessId !== "string" || !harnessId) throw acpError("EINVAL", "缺少 harnessId");
        if (typeof cwd !== "string" || !cwd) throw acpError("EINVAL", "缺少 cwd");
        const { harnesses } = discoverHarnesses();
        const harness = harnesses.find((h) => h.id === harnessId);
        if (!harness || !harness.available) throw acpError("EUNSUPPORTED", "指定的 harness 实例不可用");
        const sessionHarness = { ...harness, args: [...(harness.args || [])] };
        if (envAllow === "A") {
          if (!harness.supportsOnlyA) {
            throw acpError("EUNSUPPORTED", "该 Harness 不能在隐藏服务器 B 原生工具的情况下运行，不支持“仅 A 环境”");
          }
          if (harness.kind === "dsh") {
            sessionHarness.args.push("--patch", onlyAPatchPath());
          }
        }
        // Files-on-B workspaces may not exist yet; create the directory for them.
        try {
          mkdirSync(cwd, { recursive: true });
        } catch (error) {
          throw acpError("EINVAL", `无法创建工作区目录 ${cwd}: ${error.message}`);
        }
        const sessionId = randomUUID();
        // Give the agent a localhost MCP endpoint whose tools execute on the
        // desktop client (computer A) through the existing stdio channel.
        const useBridge = params.clientBridge !== false;
        let bridgeId = null;
        const mcpServers = [];
        if (useBridge) {
          try {
            const port = await startMcpServer();
            bridgeId = `b-${randomUUID()}`;
            bridge.ids.add(bridgeId);
            mcpServers.push({
              type: "http",
              name: "acp_remote_a",
              url: `http://127.0.0.1:${port}/mcp/${bridgeId}`,
              headers: [],
            });
          } catch (error) {
            log("failed to start A bridge", error.message);
          }
        }
        const session = new AcpSession({ id: sessionId, harness: sessionHarness, cwd, mcpServers, bridgeId });
        session.start();
        try {
          const init = await session.initialize();
          let created;
          if (resumeNativeId) {
            await session.resumeSession(resumeNativeId);
            created = { sessionId: resumeNativeId };
          } else {
            created = await session.newSession();
          }
          sessions.set(sessionId, session);
          send({
            id,
            result: {
              sessionId,
              nativeSessionId: session.acpSessionId,
              agentInfo: session.agentInfo,
              capabilities: session.capabilities,
              configOptions: session.configOptions,
              initResult: init ?? null,
              bridge: bridgeId ? { id: bridgeId, tools: A_TOOLS.map((t) => t.name) } : null,
            },
          });
        } catch (error) {
          await session.close().catch(() => {});
          if (bridgeId) bridge.ids.delete(bridgeId);
          throw error;
        }
        return;
      }
      case "session.prompt": {
        const session = requireSession(params.sessionId);
        if (typeof params.text !== "string" || !params.text.trim()) throw acpError("EINVAL", "消息不能为空");
        if (session.currentTurnId) throw acpError("EBUSY", "当前会话正在执行一个回合");
        const turnId = params.turnId || randomUUID();
        session.currentTurnId = turnId;
        try {
          const result = await session.request(
            "session/prompt",
            {
              sessionId: session.acpSessionId,
              prompt: [{ type: "text", text: params.text }],
            },
            30 * 60 * 1000,
          );
          // Cancel any lingering permission prompts from this turn.
          for (const [requestId, perm] of session.permissions) {
            if (perm.turnId === turnId) {
              session.write({ jsonrpc: "2.0", id: perm.acpId, result: { outcome: { outcome: "cancelled" } } });
              session.permissions.delete(requestId);
            }
          }
          send({ id, result: { turnId, stopReason: result?.stopReason ?? null } });
        } catch (error) {
          send({ id, error: { code: error?.code || "EACP", message: error?.message || String(error) } });
        } finally {
          session.currentTurnId = null;
        }
        return;
      }
      case "session.cancel": {
        const session = requireSession(params.sessionId);
        if (!session.alive) throw acpError("EACP_DISCONNECTED", "会话已断开");
        try {
          session.notify("session/cancel", { sessionId: session.acpSessionId });
        } catch (error) {
          throw error;
        }
        send({ id, result: { ok: true } });
        return;
      }
      case "session.permissionReply": {
        const session = requireSession(params.sessionId);
        const perm = session.permissions.get(params.requestId);
        session.permissions.delete(params.requestId);
        if (!perm) throw acpError("ENOENT", "权限请求不存在或已结束");
        const optionId = typeof params.optionId === "string" && params.optionId ? params.optionId : null;
        session.write({
          jsonrpc: "2.0",
          id: perm.acpId,
          result: optionId
            ? { outcome: { outcome: "selected", optionId } }
            : { outcome: { outcome: "cancelled" } },
        });
        send({ id, result: { ok: true } });
        return;
      }
      case "session.setOption": {
        const session = requireSession(params.sessionId);
        const { configId, value } = params;
        if (typeof configId !== "string" || !configId) throw acpError("EINVAL", "缺少 configId");
        const payload = { sessionId: session.acpSessionId, configId, value };
        if (typeof value === "boolean") payload.type = "boolean";
        const result = await session.request("session/set_config_option", payload, 30000);
        if (result && Array.isArray(result.configOptions)) {
          session.configOptions = normalizeConfigOptions(result.configOptions);
        }
        send({ id, result: { configOptions: session.configOptions } });
        return;
      }
      case "session.close": {
        const session = requireSession(params.sessionId);
        sessions.delete(params.sessionId);
        if (session.bridgeId) bridge.ids.delete(session.bridgeId);
        await session.close().catch(() => {});
        send({ id, result: { ok: true } });
        return;
      }
      case "bye": {
        send({ id, result: { ok: true } });
        cleanupAndExit(0);
        return;
      }
      default:
        throw acpError("ENOTFOUND", `unknown method: ${method}`);
    }
  } catch (error) {
    fail(error, id);
  }
}

function cleanupAndExit(code) {
  for (const mountPoint of [...activeMounts.keys()]) {
    try {
      unmountPath(mountPoint);
    } catch {
      /* ignore */
    }
  }
  activeMounts.clear();
  bridge.ids.clear();
  for (const entry of bridge.pending.values()) {
    clearTimeout(entry.timer);
    entry.reject(new Error("连接已关闭"));
  }
  bridge.pending.clear();
  try {
    bridge.server?.close();
  } catch {
    /* ignore */
  }
  for (const session of sessions.values()) {
    try {
      killProcessTree(session.proc);
    } catch {
      /* ignore */
    }
  }
  sessions.clear();
  if (typeof process.exit === "function") process.exit(code);
}

function main() {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "rpc") {
      handleClientRpcResult(msg);
      return;
    }
    if (typeof msg.method !== "string") return;
    handleRequest(msg).catch((error) => fail(error, msg.id));
  });
  rl.on("close", () => cleanupAndExit(0));
  process.on("SIGTERM", () => cleanupAndExit(0));
  process.on("SIGINT", () => cleanupAndExit(0));
  process.stdout.on("error", () => cleanupAndExit(0));
  log(`ready v${HOST_VERSION} node ${process.version}`);
}

/** Run main() only when executed as the entry module (works on Windows too). */
function isDirectRun() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(entry));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  main();
}
