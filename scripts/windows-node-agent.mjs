#!/usr/bin/env node
// ACP Remote Windows edge-node agent.
//
// This file is intentionally standalone. ACP Remote can upload it to a
// Windows machine that has Node.js and OpenSSH, then start it through an SSH
// stdio channel. The agent speaks newline-delimited JSON and exposes a small
// capability surface. It is not a Harness host and never starts an AI model.

import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, win32 } from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createSocket } from "node:dgram";

const PROTOCOL = 1;
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_WRITE_BYTES = 8 * 1024 * 1024;
const NODE_ID_RE = /^p_[0-9a-f]{16}$/;
const CAPABILITY_PART_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DEFAULT_AGENT_PATH = join(homedir(), ".acp-remote", "windows-node-agent");
const DEFAULT_STATE_PATH = join(DEFAULT_AGENT_PATH, "identity.json");
const DEFAULT_WORKSPACE = join(homedir(), "ACP Remote Workspace");
// Dedicated to execution-node advertisements. Peer collaboration uses 45871.
const DEFAULT_DISCOVERY_PORT = 45874;

function argValue(name, fallback = null) {
  const index = process.argv.indexOf(name);
  if (index < 0) return fallback;
  return process.argv[index + 1] ?? fallback;
}

function hasArg(name) {
  return process.argv.includes(name);
}

function startDiscoveryResponder(options, node) {
  const port = Number(options.discoveryPort) > 0 ? Number(options.discoveryPort) : DEFAULT_DISCOVERY_PORT;
  const socket = createSocket("udp4");
  socket.on("error", (error) => log(`LAN discovery stopped: ${error?.message || error}`));
  socket.on("message", (message, remote) => {
    let request;
    try { request = JSON.parse(message.toString("utf8")); } catch { return; }
    if (!request || request.type !== "acp.node.discover" || request.version !== 1) return;
    const replyPort = Number(request.replyPort) > 0 ? Number(request.replyPort) : remote.port;
    const advertisement = {
      type: "acp.node.advertisement",
      version: 1,
      nonce: typeof request.nonce === "string" ? request.nonce : "",
      node: {
        id: node.id,
        name: node.name,
        platform: node.platform,
        publicKey: node.publicKey,
        user: process.env.USERNAME || process.env.USER || "",
        sshPort: Number(options.sshPort) > 0 ? Number(options.sshPort) : 22,
        capabilities: node.capabilities,
      },
    };
    const payload = Buffer.from(JSON.stringify(advertisement), "utf8");
    socket.send(payload, replyPort, remote.address);
  });
  socket.bind(port, "0.0.0.0", () => log(`LAN discovery listening on UDP ${port}`));
  return socket;
}

function writeMessage(message) {
  try {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  } catch (error) {
    process.stderr.write(`[windows-node-agent] failed to write response: ${error?.message || error}\n`);
  }
}

function log(message) {
  try {
    process.stderr.write(`[windows-node-agent] ${message}\n`);
  } catch {
    /* The SSH channel may already be closed. */
  }
}

function exportSpki(key) {
  return key.export({ type: "spki", format: "der" }).toString("base64");
}

function exportPkcs8(key) {
  return key.export({ type: "pkcs8", format: "der" }).toString("base64");
}

function peerIdFromPublicKey(identityPub) {
  return `p_${createHash("sha256").update(String(identityPub || "")).digest("hex").slice(0, 16)}`;
}

function createIdentity(name = "Windows Node") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const identityPub = exportSpki(publicKey);
  return {
    peerId: peerIdFromPublicKey(identityPub),
    identityPub,
    identityPriv: exportPkcs8(privateKey),
    name,
    platform: "win32",
    createdAt: new Date().toISOString(),
  };
}

function loadIdentity(file, name) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (
      parsed &&
      typeof parsed === "object" &&
      NODE_ID_RE.test(parsed.peerId) &&
      typeof parsed.identityPub === "string" &&
      typeof parsed.identityPriv === "string" &&
      peerIdFromPublicKey(parsed.identityPub) === parsed.peerId
    ) {
      return parsed;
    }
  } catch {
    /* First start or an incomplete file. */
  }
  const identity = createIdentity(name);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(identity, null, 2)}\n`, { mode: 0o600 });
  return identity;
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

function grantTranscript(grant) {
  const fields = {
    v: grant.v,
    id: grant.id,
    issuer: grant.issuer,
    issuerPub: grant.issuerPub,
    subject: grant.subject,
    resource: grant.resource,
    actions: grant.actions,
    constraints: grant.constraints || {},
    issuedAt: grant.issuedAt,
  };
  return `acp-network-grant/1:${canonicalJson(fields)}`;
}

function verifyGrant(grant, { trustedIssuer, trustedSubject, resource }) {
  if (!grant || typeof grant !== "object" || Array.isArray(grant)) return "Missing capability grant";
  if (grant.v !== 1 || typeof grant.id !== "string" || !grant.id) return "Invalid capability grant";
  if (!trustedIssuer || grant.issuerPub !== trustedIssuer) return "Capability grant issuer is not trusted";
  if (trustedSubject && grant.subject !== trustedSubject) return "Capability grant subject is not trusted";
  if (grant.resource !== resource) return "Capability grant resource does not match the node";
  if (!Array.isArray(grant.actions) || !grant.actions.includes("capability.invoke")) {
    return "Capability grant does not allow invocation";
  }
  if (typeof grant.issuedAt !== "string" || !Number.isFinite(Date.parse(grant.issuedAt))) {
    return "Capability grant timestamp is invalid";
  }
  const expiresAt = grant.constraints?.expiresAt;
  if (!expiresAt || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now()) {
    return "Capability grant has expired";
  }
  try {
    const key = createPublicKey({
      key: Buffer.from(trustedIssuer, "base64"),
      format: "der",
      type: "spki",
    });
    if (!verify(null, Buffer.from(grantTranscript(grant), "utf8"), key, Buffer.from(grant.signature || "", "base64"))) {
      return "Capability grant signature is invalid";
    }
  } catch {
    return "Capability grant signature is invalid";
  }
  return null;
}

function pathInside(root, input, { allowRoot = false } = {}) {
  const rootPath = win32.resolve(root);
  const target = win32.resolve(rootPath, String(input ?? ""));
  const rel = win32.relative(rootPath, target);
  if (!rel) {
    if (allowRoot) return target;
    throw new Error("The workspace root is not a file");
  }
  if (win32.isAbsolute(rel) || rel === ".." || rel.startsWith("..\\")) {
    throw new Error("Path is outside the node workspace");
  }
  return target;
}

function normalizeCapability(id, kind, title, description, metadata = {}) {
  if (!CAPABILITY_PART_RE.test(id) || !CAPABILITY_PART_RE.test(kind)) throw new Error("Invalid capability descriptor");
  return {
    pluginId: "core.windows-node",
    id,
    kind,
    title,
    description,
    version: typeof metadata.version === "string" ? metadata.version : "1.0.0",
    ...(metadata.risk ? { risk: metadata.risk } : {}),
    ...(metadata.artifact ? { artifact: true } : {}),
  };
}

function capabilityList() {
  return [
    normalizeCapability("terminal", "terminal.shell", "Windows PowerShell", "Run a controlled PowerShell command on the Windows node.", { risk: "high" }),
    normalizeCapability("storage", "storage.workspace", "Windows workspace", "Read, write and list files within the node workspace.", { risk: "medium" }),
    normalizeCapability("render", "document.render", "Document renderer", "Render a document using an allow-listed Windows renderer profile.", { artifact: true }),
  ];
}

function spawnPowerShell(command, cwd, timeoutMs, env = {}) {
  return new Promise((resolvePromise) => {
    const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
    const powershell = `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const taskkill = `${systemRoot}\\System32\\taskkill.exe`;
    const child = spawn(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
      cwd,
      env: { ...process.env, ...env },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(result);
    };
    const timer = setTimeout(() => {
      if (child.pid) {
        const killer = spawn(taskkill, ["/pid", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
        killer.once("close", () => finish({ exitCode: -1, stdout: Buffer.concat(stdout).toString("utf8"), stderr: `${Buffer.concat(stderr).toString("utf8")}\ncommand timed out` }));
        killer.once("error", () => finish({ exitCode: -1, stdout: Buffer.concat(stdout).toString("utf8"), stderr: `${Buffer.concat(stderr).toString("utf8")}\ncommand timed out` }));
      } else {
        finish({ exitCode: -1, stdout: Buffer.concat(stdout).toString("utf8"), stderr: "command timed out" });
      }
    }, Math.max(1000, Math.min(Number(timeoutMs) || 60_000, 600_000)));
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child.once("error", (error) => finish({ exitCode: -1, stdout: "", stderr: error.message }));
    child.once("close", (code) => finish({
      exitCode: Number.isInteger(code) ? code : -1,
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr: Buffer.concat(stderr).toString("utf8"),
    }));
  });
}

function listDirectory(root, input) {
  const target = pathInside(root, input, { allowRoot: true });
  return readdirSync(target, { withFileTypes: true })
    .map((entry) => ({ name: entry.name, directory: entry.isDirectory() }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function artifactForFile(file) {
  try {
    const info = statSync(file);
    if (!info.isFile()) return null;
    const bytes = readFileSync(file);
    return {
      path: file,
      name: win32.basename(file),
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } catch {
    return null;
  }
}

async function invokeCapability(capability, request, context, options) {
  const nodeId = options.identity.peerId;
  const resource = `capability:${nodeId}/${capability.pluginId}/${capability.kind}/${capability.id}`;
  const grantError = verifyGrant(context?.grant, {
    trustedIssuer: options.trustedIssuer,
    trustedSubject: options.trustedSubject,
    resource,
  });
  if (grantError && !options.allowUnsigned) throw new Error(grantError);

  if (capability.id === "terminal") {
    if (typeof request?.command !== "string" || !request.command.trim()) throw new Error("command is required");
    const cwd = pathInside(options.workspace, request.cwd || ".", { allowRoot: true });
    return spawnPowerShell(request.command, cwd, request.timeoutMs, request.env);
  }
  if (capability.id === "storage") {
    const op = typeof request?.op === "string" ? request.op : "list";
    if (op === "list") return { entries: listDirectory(options.workspace, request.path || ".") };
    const target = pathInside(options.workspace, request.path || "", { allowRoot: false });
    if (op === "read") {
      if (statSync(target).size > MAX_READ_BYTES) throw new Error("File is too large to read");
      const content = readFileSync(target, "utf8");
      if (Buffer.byteLength(content, "utf8") > MAX_READ_BYTES) throw new Error("File is too large to read");
      return { path: target, content };
    }
    if (op === "write") {
      if (typeof request.content !== "string") throw new Error("content is required");
      if (Buffer.byteLength(request.content, "utf8") > MAX_WRITE_BYTES) throw new Error("File is too large to write");
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, request.content, "utf8");
      return { path: target, bytes: Buffer.byteLength(request.content, "utf8") };
    }
    throw new Error(`Unsupported storage operation: ${op}`);
  }
  if (capability.id === "render") {
    const profile = typeof request?.profile === "string" ? request.profile : "default";
    const renderer = options.renderers[profile];
    if (!renderer || typeof renderer.command !== "string" || !renderer.command.trim()) {
      throw new Error(`Renderer profile is not configured: ${profile}`);
    }
    const input = pathInside(options.workspace, request.inputPath || "", { allowRoot: false });
    const output = pathInside(options.workspace, request.outputPath || "render-output", { allowRoot: true });
    const command = renderer.command
      .replaceAll("{input}", input.replaceAll("'", "''"))
      .replaceAll("{output}", output.replaceAll("'", "''"));
    const result = await spawnPowerShell(command, options.workspace, request.timeoutMs || renderer.timeoutMs);
    return { ...result, input, output, profile, artifact: artifactForFile(output) };
  }
  throw new Error(`Capability is not served by this node: ${capability.id}`);
}

function createAgent(options) {
  const capabilities = capabilityList();
  const node = {
    id: options.identity.peerId,
    name: options.identity.name || "Windows Node",
    platform: "win32",
    enabled: true,
    publicKey: options.identity.identityPub,
    capabilities,
  };
  writeMessage({ type: "node.hello", protocol: PROTOCOL, node });
  if (options.helloOnly) return;
  if (options.listen) {
    const discovery = startDiscoveryResponder(options, node);
    const close = () => {
      try { discovery.close(); } catch { /* ignore */ }
      process.exit(0);
    };
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
    return;
  }

  let closed = false;
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on("line", async (line) => {
    if (closed || Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    const requestId = typeof message.requestId === "string" ? message.requestId : null;
    try {
      let result;
      if (message.type === "ping") {
        result = { ok: true, pong: true, nodeId: node.id, name: node.name };
      } else if (message.type === "node.info") {
        result = node;
      } else if (message.type === "capability.invoke") {
        const capability = capabilities.find(
          (item) => item.id === message.capability?.id && item.kind === message.capability?.kind && item.pluginId === message.capability?.pluginId,
        );
        if (!capability) throw new Error("Capability is not served by this node");
        result = await invokeCapability(capability, message.payload || {}, message.context || {}, options);
      } else if (message.type === "shutdown") {
        result = { ok: true };
        closed = true;
      } else {
        throw new Error(`Unknown node message: ${String(message.type)}`);
      }
      if (requestId) writeMessage({ type: "result", requestId, ok: true, result });
      if (closed) {
        input.close();
        process.exitCode = 0;
      }
    } catch (error) {
      if (requestId) {
        writeMessage({
          type: "result",
          requestId,
          ok: false,
          code: "EREMOTE",
          error: error?.message ? String(error.message) : String(error),
        });
      }
    }
  });
  input.on("close", () => {
    closed = true;
  });
}

const statePath = argValue("--state", process.env.ACP_REMOTE_NODE_STATE || DEFAULT_STATE_PATH);
const workspace = resolve(argValue("--workspace", process.env.ACP_REMOTE_NODE_WORKSPACE || DEFAULT_WORKSPACE));
mkdirSync(workspace, { recursive: true });
const identity = loadIdentity(statePath, argValue("--name", process.env.ACP_REMOTE_NODE_NAME || "Windows Node"));
const trustedIssuer = argValue("--trusted-issuer", process.env.ACP_REMOTE_NODE_TRUSTED_ISSUER || "");
const trustedSubject = argValue("--trusted-subject", process.env.ACP_REMOTE_NODE_TRUSTED_SUBJECT || "");
const renderers = (() => {
  const raw = process.env.ACP_REMOTE_NODE_RENDERERS;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    log("Ignoring invalid ACP_REMOTE_NODE_RENDERERS JSON");
    return {};
  }
})();

if (hasArg("--print-id")) {
  process.stdout.write(`${identity.peerId}\n`);
} else {
  createAgent({
    identity,
    workspace,
    trustedIssuer,
    trustedSubject,
    renderers,
    helloOnly: hasArg("--hello"),
    listen: hasArg("--listen"),
    discoveryPort: Number(argValue("--discovery-port", process.env.ACP_REMOTE_NODE_DISCOVERY_PORT || DEFAULT_DISCOVERY_PORT)),
    sshPort: Number(argValue("--ssh-port", process.env.ACP_REMOTE_NODE_SSH_PORT || 22)),
    allowUnsigned: hasArg("--allow-unsigned") || process.env.ACP_REMOTE_NODE_ALLOW_UNSIGNED === "1",
  });
}
