// Reference SSH transport for lightweight ACP Remote node agents.
//
// Configuration is stored under this plugin's `config` key:
// {
//   "nodes": [{
//     "name": "Hifive-ASUS",
//     "nodeId": "p_...",
//     "host": "10.227.139.205",
//     "endpoints": [{"host": "10.227.139.205", "port": 22}],
//     "port": 22,
//     "user": "Hifive",
//     "identityFile": "~/.ssh/id_ed25519",
//     "hostKeyAlias": "hifive-b",
//     "agentPath": "C:/Users/A/AppData/Local/Temp/acp-windows-node-agent.mjs",
//     "statePath": "C:/Users/A/AppData/Local/Temp/acp-node-state/identity.json",
//     "workspace": "C:/Users/A/AppData/Local/Temp/acp-node-work",
//     "expectedNodeId": "p_...",
//     "expectedPublicKey": "..."
//   }]
// }
// `nodeId` is the durable key. `host` and `endpoints` are replaceable network
// hints. The provider remembers the last endpoint that produced the pinned
// node identity, so a DHCP change does not create a second logical node.
//
// This reference provider deliberately uses the system OpenSSH client. The
// production built-in provider should move endpoint/profile handling into the
// core so ordinary plugins never read SSH private keys directly.

import { spawn } from "node:child_process";
import { homedir, networkInterfaces } from "node:os";
import { randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";

const DEFAULT_TIMEOUT = 15_000;
// Keep execution-node discovery separate from peer collaboration discovery.
const DISCOVERY_PORT = 45_874;
// Probe the previous node port during the beta14 migration window so an
// existing agent remains discoverable until the user redeploys it.
const LEGACY_DISCOVERY_PORT = 45_871;
const DISCOVERY_PORTS = [DISCOVERY_PORT, LEGACY_DISCOVERY_PORT];

function text(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function expandHome(value) {
  if (typeof value !== "string") return "";
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return `${homedir()}/${value.slice(2)}`;
  return value;
}

function normalizeEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const configuredEndpoints = Array.isArray(raw.endpoints)
    ? raw.endpoints
        .map((endpoint) => {
          if (typeof endpoint === "string") return { host: text(endpoint), port: 22 };
          if (!endpoint || typeof endpoint !== "object") return null;
          const host = text(endpoint.host);
          if (!host) return null;
          return {
            host,
            port: Number.isInteger(Number(endpoint.port)) ? Number(endpoint.port) : 22,
          };
        })
        .filter(Boolean)
    : [];
  const host = text(raw.host) || configuredEndpoints[0]?.host || "";
  const user = text(raw.user);
  if (!host || !user) return null;
  return {
    name: text(raw.name, host),
    host,
    user,
    port: Number.isInteger(Number(raw.port)) ? Number(raw.port) : 22,
    identityFile: expandHome(text(raw.identityFile)),
    hostKeyAlias: text(raw.hostKeyAlias),
    knownHostsFile: expandHome(text(raw.knownHostsFile)),
    agentPath: text(raw.agentPath, "%USERPROFILE%\\.acp-remote\\windows-node-agent.mjs"),
    statePath: text(raw.statePath, "%USERPROFILE%\\.acp-remote\\windows-node-agent\\identity.json"),
    workspace: text(raw.workspace, "%USERPROFILE%\\ACP Remote Workspace"),
    expectedNodeId: text(raw.nodeId, text(raw.expectedNodeId)),
    expectedPublicKey: text(raw.expectedPublicKey),
    endpoints: configuredEndpoints.length
      ? configuredEndpoints
      : [{ host, port: Number.isInteger(Number(raw.port)) ? Number(raw.port) : 22 }],
    allowUnsigned: raw.allowUnsigned === true,
  };
}

function target(entry, endpoint = entry) {
  return `${entry.user}@${endpoint.host}`;
}

function sshArgs(entry, command, endpoint = entry) {
  const args = [
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "LogLevel=ERROR",
    "-o",
    "ConnectTimeout=8",
    "-o",
    "StrictHostKeyChecking=yes",
  ];
  const port = Number(endpoint.port) || 22;
  if (port > 0 && port !== 22) args.push("-p", String(port));
  if (entry.identityFile) args.push("-i", entry.identityFile);
  if (entry.hostKeyAlias) args.push("-o", `HostKeyAlias=${entry.hostKeyAlias}`);
  if (entry.knownHostsFile) args.push("-o", `UserKnownHostsFile=${entry.knownHostsFile}`);
  args.push(target(entry, endpoint), command);
  return args;
}

function agentCommand(entry, identity, { hello = false } = {}) {
  const values = [
    `node "${entry.agentPath}"`,
    `--state "${entry.statePath}"`,
    `--workspace "${entry.workspace}"`,
    `--trusted-issuer "${identity.publicKey}"`,
    `--trusted-subject "${identity.nodeId}"`,
  ];
  if (hello) values.push("--hello");
  if (entry.allowUnsigned) values.push("--allow-unsigned");
  return values.join(" ");
}

function runOnce(entry, identity, command, timeoutMs = DEFAULT_TIMEOUT, endpoint = entry) {
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", sshArgs(entry, command, endpoint), {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout = [];
    const stderr = [];
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      reject(new Error("SSH node probe timed out"));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => stdout.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.from(chunk)));
    child.once("error", (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const out = Buffer.concat(stdout).toString("utf8");
      const err = Buffer.concat(stderr).toString("utf8");
      if (code !== 0) reject(new Error(err.trim() || `SSH node probe failed with code ${code}`));
      else resolve(out);
    });
  });
}

function readHello(textOutput) {
  for (const line of String(textOutput).split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      if (value?.type === "node.hello" && value.node) return value.node;
    } catch {
      /* Ignore unrelated shell output and inspect the next line. */
    }
  }
  throw new Error("SSH node did not return a node.hello message");
}

function verifyExpected(entry, node) {
  if (entry.expectedNodeId && entry.expectedNodeId !== node.id) {
    throw new Error(`SSH node identity changed: expected ${entry.expectedNodeId}, got ${node.id}`);
  }
  if (entry.expectedPublicKey && entry.expectedPublicKey !== node.publicKey) {
    throw new Error("SSH node public key changed");
  }
}

function discoverLanNodes(timeoutMs = 1_200, endpointHints = []) {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    const nonce = randomBytes(12).toString("hex");
    const found = new Map();
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* ignore */ }
      resolve([...found.values()]);
    };
    const timer = setTimeout(finish, Math.max(300, timeoutMs));
    socket.on("error", finish);
    socket.on("message", (message, remote) => {
      try {
        const value = JSON.parse(message.toString("utf8"));
        const node = value?.node;
        if (value?.type !== "acp.node.advertisement" || value.version !== 1 || value.nonce !== nonce) return;
        if (!node?.id || !node?.publicKey || !remote?.address) return;
        found.set(node.id, {
          id: node.id,
          name: node.name || node.id,
          platform: node.platform || "unknown",
          publicKey: node.publicKey,
          user: node.user || "",
          host: remote.address,
          port: Number(node.sshPort) > 0 ? Number(node.sshPort) : 22,
          capabilities: Array.isArray(node.capabilities) ? node.capabilities : [],
          seenAt: new Date().toISOString(),
        });
      } catch {
        /* Ignore unrelated LAN packets. */
      }
    });
    socket.bind(0, "0.0.0.0", () => {
      try { socket.setBroadcast(true); } catch { /* ignore */ }
      const payload = Buffer.from(JSON.stringify({
        type: "acp.node.discover",
        version: 1,
        nonce,
        replyPort: socket.address().port,
      }), "utf8");
      const targets = new Set(["255.255.255.255"]);
      for (const hint of endpointHints) {
        const host = typeof hint === "string" ? hint : hint?.host;
        if (host) targets.add(host);
      }
      for (const interfaces of Object.values(networkInterfaces())) {
        for (const item of interfaces || []) {
          if (item?.family !== "IPv4" || item.internal || !item.address || !item.netmask) continue;
          const address = item.address.split(".").map(Number);
          const mask = item.netmask.split(".").map(Number);
          if (address.length !== 4 || mask.length !== 4 || address.some((part) => !Number.isInteger(part)) || mask.some((part) => !Number.isInteger(part))) continue;
          const broadcast = address.map((part, index) => (part & mask[index]) | (255 ^ mask[index])).join(".");
          targets.add(broadcast);
        }
      }
      for (const target of targets) {
        for (const port of DISCOVERY_PORTS) socket.send(payload, port, target);
      }
    });
  });
}

export default async function activate(ctx) {
  const identity = await ctx.network.identity();
  const discovered = new Map();
  const children = new Set();
  let stopped = false;
  // Configuration can be saved after the transport worker has loaded this
  // module. Read it when the provider starts so a settings save followed by
  // network.reloadTransport takes effect without restarting the application.
  let resolved = {};
  const provider = {
    id: "ssh-node",
    name: "SSH edge-node transport",
    description: "Connects to a lightweight ACP Remote node agent over SSH.",
    async start(env) {
      stopped = false;
      discovered.clear();
      const stored = (await ctx.storage.get("config")) || {};
      const config = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
      const entries = Array.isArray(config.nodes) ? config.nodes.map(normalizeEntry).filter(Boolean) : [];
      const storedResolved = (await ctx.storage.get("resolvedEndpoints")) || {};
      resolved = storedResolved && typeof storedResolved === "object" && !Array.isArray(storedResolved)
        ? { ...storedResolved }
        : {};
      const discoveredCandidates = await discoverLanNodes(1_200, entries.flatMap((entry) => entry.endpoints || []));
      await ctx.storage.set("discoveryCandidates", discoveredCandidates);
      for (const entry of entries) {
        const remembered = resolved[entry.expectedNodeId] || null;
        const candidates = [];
        const lanCandidate = discoveredCandidates.find((candidate) => candidate.id === entry.expectedNodeId);
        if (lanCandidate?.host) candidates.push({ host: lanCandidate.host, port: lanCandidate.port || 22 });
        if (remembered?.host) candidates.push({ host: remembered.host, port: remembered.port || 22 });
        for (const endpoint of entry.endpoints) {
          if (!candidates.some((item) => item.host === endpoint.host && item.port === endpoint.port)) {
            candidates.push(endpoint);
          }
        }
        let lastError = null;
        for (const endpoint of candidates) {
          try {
            const output = await runOnce(entry, identity, agentCommand(entry, identity, { hello: true }), DEFAULT_TIMEOUT, endpoint);
            const node = readHello(output);
            verifyExpected(entry, node);
            discovered.set(node.id, { ...node, _entry: entry, _endpoint: endpoint });
            resolved[node.id] = endpoint;
            break;
          } catch (error) {
            lastError = error;
          }
        }
        if (![...discovered.values()].some((record) => record._entry === entry)) {
          ctx.logger.warn(`SSH node ${entry.name} unavailable: ${lastError?.message || "no endpoint succeeded"}`);
        }
      }
      await ctx.storage.set("resolvedEndpoints", resolved);
      env.setNodes([...discovered.values()].map(({ _entry, ...node }) => node));
      env.setStatus({ online: true, error: null });
      return true;
    },
    async stop() {
      stopped = true;
      for (const child of [...children]) {
        try { child.kill("SIGTERM"); } catch { /* ignore */ }
      }
      children.clear();
      discovered.clear();
      return true;
    },
    async listNodes() {
      return [...discovered.values()].map(({ _entry, ...node }) => node);
    },
    async dial(remoteNodeId, _options, channel) {
      if (stopped) throw new Error("SSH node transport is stopped");
      const record = discovered.get(remoteNodeId);
      if (!record) throw new Error(`SSH node is not discovered: ${remoteNodeId}`);
      const child = spawn("ssh", sshArgs(record._entry, agentCommand(record._entry, identity), record._endpoint), {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      children.add(child);
      const cleanup = () => {
        children.delete(child);
        try { channel.close(); } catch { /* ignore */ }
      };
      channel.onData((data) => {
        if (!child.stdin.writable) return;
        try { child.stdin.write(Buffer.from(data)); } catch { cleanup(); }
      });
      channel.onClose(() => {
        try { child.kill("SIGTERM"); } catch { /* ignore */ }
        children.delete(child);
      });
      child.stdout.on("data", (chunk) => {
        try { channel.write(Buffer.from(chunk)); } catch { cleanup(); }
      });
      child.stderr.on("data", (chunk) => {
        const message = Buffer.from(chunk).toString("utf8").trim();
        if (message) ctx.logger.warn(`SSH node ${record.name}: ${message.slice(-2000)}`);
      });
      child.once("error", (error) => {
        ctx.logger.warn(`SSH node ${record.name} failed: ${error?.message || error}`);
        cleanup();
      });
      child.once("close", cleanup);
      return true;
    },
  };
  return ctx.transports.register(provider);
}
