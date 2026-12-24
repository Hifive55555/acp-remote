// Client side of the remote host agent: uploads host/host.mjs over SSH once
// (when its checksum changes), then runs it with stdio JSON-RPC.

import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { EventEmitter } from "node:events";
import { shellQuote, sshExec, sshSpawn } from "./ssh.mjs";

const HOST_DIR = '"$HOME/.acp-remote"';
const HOST_FILE = '"$HOME/.acp-remote/host.mjs"';

export function hostChecksum(content) {
  return createHash("sha256").update(content).digest("hex");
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
  constructor(profile, nodePath) {
    super();
    this.profile = profile;
    this.nodePath = nodePath;
    this.child = null;
    this.nextId = 0;
    this.pending = new Map();
    this.alive = false;
    this.stderrTail = "";
    this.rl = null;
  }

  start() {
    const command = `${shellQuote(this.nodePath)} ${HOST_FILE}`;
    this.child = sshSpawn(this.profile, command);
    this.alive = true;
    this.stderrTail = "";

    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
    });
    this.child.on("error", (error) => this.handleExit(null, null, String(error.message || error)));
    this.child.on("close", (code, signal) => this.handleExit(code, signal));

    this.rl = createInterface({ input: this.child.stdout });
    this.rl.on("line", (line) => this.onLine(line));
  }

  handleExit(code, signal, extra) {
    if (!this.alive) return;
    this.alive = false;
    const tail = (this.stderrTail || "").trim().slice(-800);
    const error = new Error(
      `远程 Host 连接已断开 (code=${code ?? "null"}, signal=${signal ?? "null"})` +
        (extra ? `: ${extra}` : tail ? `: ${tail}` : ""),
    );
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    this.emit("exit", { code, signal, error });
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
        reject(new Error("远程 Host 未连接"));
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
    return this.request("hello", {}, 30000);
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
