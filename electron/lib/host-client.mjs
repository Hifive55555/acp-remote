// Client side of the remote host agent: uploads host/host.mjs over SSH once
// (when its checksum changes), then runs it with stdio JSON-RPC.

import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { EventEmitter } from "node:events";
import { clientCapabilities } from "./platform.mjs";
import { SSH_MISSING_MESSAGE, shellQuote, sshExec } from "./ssh.mjs";
import { createConnection } from "./transport.mjs";

const HOST_DIR = '"$HOME/.acp-remote"';
const HOST_FILE = '"$HOME/.acp-remote/host.mjs"';

export function hostChecksum(content) {
  return createHash("sha256").update(content).digest("hex");
}

/**
 * Normalize the protocol/capabilities advertised in the host's hello result.
 * Legacy hosts omit both: protocol becomes null and capabilities stay null so
 * callers can preserve the old behavior. Malformed values are ignored safely.
 */
export function normalizeHostCapabilities(info) {
  const protocol = Number.isInteger(info?.protocol) ? info.protocol : null;
  const raw = info?.capabilities;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { protocol, capabilities: null };
  }
  const localExec =
    raw.localExec && typeof raw.localExec === "object" && !Array.isArray(raw.localExec)
      ? { shell: typeof raw.localExec.shell === "string" ? raw.localExec.shell : null }
      : null;
  return {
    protocol,
    capabilities: {
      localExec,
      clientBridge: raw.clientBridge === true,
      processTreeKill: raw.processTreeKill === true,
      mount: raw.mount === true,
    },
  };
}

/** Upload host/host.mjs to the server when the remote copy differs. */
export async function ensureHostScript(profile, content) {
  const expected = hostChecksum(content);
  const shaResult = await sshExec(profile, `sha256sum ${HOST_FILE} 2>/dev/null || true`, { timeoutMs: 20000 });
  const actual = (shaResult.stdout || "").trim().split(/\s+/)[0] || "";
  if (actual === expected) return { uploaded: false };
  const upload = await sshExec(
    profile,
    `mkdir -p ${HOST_DIR} && cat > ${HOST_FILE}.tmp && mv ${HOST_FILE}.tmp ${HOST_FILE} && chmod +x ${HOST_FILE}`,
    { input: content, timeoutMs: 30000 },
  );
  if (upload.code !== 0) {
    throw new Error(`上传 Host 脚本失败: ${(upload.stderr || "").trim() || `code ${upload.code}`}`);
  }
  return { uploaded: true };
}

export class HostAgent extends EventEmitter {
  constructor(profile, nodePath, options = {}) {
    super();
    this.profile = profile;
    this.nodePath = nodePath;
    /** Localhost mode: run host/host.mjs as a local child instead of over SSH. */
    this.local = Boolean(options.local);
    this.hostScriptPath = options.hostScriptPath || null;
    /** Port on A that B's localhost should tunnel back to (A's sshd). */
    this.reverseForwardPort = Number(options.reverseForwardPort) || null;
    /** Transport used to start the host process; injectable for future transports/tests. */
    this.connection =
      options.connection ||
      createConnection(profile, {
        nodePath,
        hostScriptPath: this.hostScriptPath,
        env: options.env,
        local: this.local,
      });
    this.tunnelPort = null;
    this.tunnelWaiters = [];
    this.child = null;
    this.nextId = 0;
    this.pending = new Map();
    this.alive = false;
    this.stderrTail = "";
    this.rl = null;
  }

  start() {
    if (this.local) {
      this.child = this.connection.spawnLocal(this.nodePath, [this.hostScriptPath]);
    } else {
      const command = `${shellQuote(this.nodePath)} ${HOST_FILE}`;
      const extra = this.reverseForwardPort
        ? ["-R", `0:127.0.0.1:${this.reverseForwardPort}`]
        : [];
      this.child = this.connection.spawnRemote(command, { extraArgs: extra });
    }
    this.alive = true;
    this.stderrTail = "";

    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
      const allocated = this.stderrTail.match(/Allocated port (\d+) for remote forward/);
      if (allocated && !this.tunnelPort) {
        this.tunnelPort = Number(allocated[1]);
        this.resolveTunnel(this.tunnelPort);
      }
      if (/remote port forwarding failed/i.test(chunk) && !this.tunnelPort) {
        this.resolveTunnel(null);
      }
    });
    this.child.on("error", (error) => {
      const message =
        !this.local && error?.code === "ENOENT"
          ? SSH_MISSING_MESSAGE
          : String(error?.message || error);
      this.handleExit(null, null, message);
    });
    this.child.on("close", (code, signal) => this.handleExit(code, signal));

    this.rl = createInterface({ input: this.child.stdout });
    this.rl.on("line", (line) => this.onLine(line));
  }

  handleExit(code, signal, extra) {
    if (!this.alive) return;
    this.alive = false;
    this.resolveTunnel(null);
    const tail = (this.stderrTail || "").trim().slice(-800);
    const error = new Error(
      `Host 连接已断开 (code=${code ?? "null"}, signal=${signal ?? "null"})` +
        (extra ? `: ${extra}` : tail ? `: ${tail}` : ""),
    );
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    this.emit("exit", { code, signal, error });
  }

  resolveTunnel(port) {
    const waiters = this.tunnelWaiters;
    this.tunnelWaiters = [];
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(port);
    }
  }

  /** Resolve the allocated reverse-forward port on B (or null when unavailable). */
  waitTunnelPort(timeoutMs = 8000) {
    if (this.tunnelPort) return Promise.resolve(this.tunnelPort);
    if (!this.alive || !this.reverseForwardPort) return Promise.resolve(null);
    return new Promise((resolve) => {
      const waiter = { resolve };
      waiter.timer = setTimeout(() => {
        this.tunnelWaiters = this.tunnelWaiters.filter((w) => w !== waiter);
        resolve(null);
      }, timeoutMs);
      this.tunnelWaiters.push(waiter);
    });
  }

  onLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const error = new Error(msg.error.message || "Host 请求失败");
        error.code = msg.error.code;
        entry.reject(error);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }
    if (typeof msg.method === "string") {
      if (msg.type === "rpc") this.emit("rpc", msg);
      else this.emit("notification", msg);
      return;
    }
  }

  /** Answer a Host -> client RPC (the "computer A" bridge). */
  sendRpcResult(id, result) {
    if (!this.alive || !this.child?.stdin?.writable) return;
    try {
      this.child.stdin.write(JSON.stringify({ type: "rpc", id, result }) + "\n");
    } catch {
      /* ignore */
    }
  }

  sendRpcError(id, error) {
    if (!this.alive || !this.child?.stdin?.writable) return;
    try {
      this.child.stdin.write(
        JSON.stringify({ type: "rpc", id, error: { message: error?.message ? String(error.message) : String(error) } }) +
          "\n",
      );
    } catch {
      /* ignore */
    }
  }

  request(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!this.alive) {
        reject(new Error("Host 未连接"));
        return;
      }
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  async hello() {
    return this.request("hello", { clientCapabilities: clientCapabilities() }, 30000);
  }

  stop() {
    if (this.child) {
      try {
        this.child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    }
    this.handleExit(null, "SIGTERM");
  }
}
