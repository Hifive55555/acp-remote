// Core-side client for the dedicated binary transport worker.
//
// One worker hosts transport provider modules (built-in gateway provider and
// plugin `transportMain` modules). Unlike the generic plugin host, high-rate
// channel bytes use length-prefixed binary frames while control messages stay
// UTF-8 JSON. The worker is supervised independently from ordinary plugins so
// a plugin crash does not drop active peer transports.

import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { Worker } from "node:worker_threads";

const FRAME_JSON = 1;
const FRAME_DATA = 2;
const MAX_FRAME = 12 * 1024 * 1024;
const READY_TIMEOUT_MS = 15000;
const DEFAULT_CALL_TIMEOUT_MS = 60000;

function encodeFrame(type, payload) {
  const length = payload.length + 1;
  if (length > MAX_FRAME) throw new Error("Transport frame too large");
  const frame = Buffer.allocUnsafe(4 + length);
  frame.writeUInt32BE(length, 0);
  frame[4] = type;
  payload.copy(frame, 5);
  return frame;
}

function encodeJson(message) {
  return encodeFrame(FRAME_JSON, Buffer.from(JSON.stringify(message), "utf8"));
}

function encodeData(channelId, data) {
  const payload = Buffer.allocUnsafe(4 + data.length);
  payload.writeUInt32BE(Number(channelId) >>> 0, 0);
  data.copy(payload, 4);
  return encodeFrame(FRAME_DATA, payload);
}

export class TransportWorker extends EventEmitter {
  constructor({ hostScriptPath, android = false, stateDir, locale = "zh-CN", log } = {}) {
    super();
    if (!hostScriptPath) throw new Error("TransportWorker requires hostScriptPath");
    this.hostScriptPath = hostScriptPath;
    this.android = android;
    this.stateDir = stateDir || null;
    this.locale = locale;
    this.log = typeof log === "function" ? log : () => {};
    this.child = null;
    this.ready = false;
    this.closing = false;
    this.transports = [];
    this.errors = [];
    this.requestSeq = 0;
    this.pending = new Map();
    this.rx = Buffer.alloc(0);
    this.onCoreCall = null;
    this.onStream = null;
    this.onChannelData = null;
    this.startPromise = null;
    this.stderrTail = "";
  }

  async start({ plugins = [], builtins = [] } = {}) {
    if (this.startPromise) return this.startPromise;
    this.startPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    try {
      this.spawnChild();
    } catch (error) {
      this.startPromise = null;
      throw error;
    }
    this.writeJson({
      op: "init",
      apiVersion: 1,
      locale: this.locale,
      plugins: plugins.map((plugin) => ({
        id: plugin.id,
        name: plugin.name || plugin.id,
        version: plugin.version || "0.0.0",
        dir: plugin.dir || "",
        mainPath: plugin.mainPath,
      })),
      builtins: builtins.map((entry) => ({
        id: entry.id,
        name: entry.name || entry.id,
        version: entry.version || "1.0.0",
        dir: entry.dir || "",
        mainPath: entry.mainPath,
      })),
    });
    const timeout = setTimeout(() => {
      if (!this.ready) this.failReady(new Error("Transport worker startup timed out"));
    }, READY_TIMEOUT_MS);
    timeout.unref?.();
    try {
      return await this.startPromise;
    } finally {
      clearTimeout(timeout);
    }
  }

  spawnChild() {
    const env = {
      ...process.env,
      ACP_REMOTE_LOCALE: this.locale,
    };
    if (this.android) {
      // Embedded nodejs-mobile cannot spawn process.execPath; a Worker exposes
      // the same stdin/stdout streams for the binary transport protocol.
      const child = new Worker(this.hostScriptPath, {
        stdin: true,
        stdout: true,
        stderr: true,
        execArgv: [],
        env,
      });
      this.child = child;
    } else {
      this.child = spawn(process.execPath, [this.hostScriptPath], {
        cwd: this.stateDir || process.cwd(),
        env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    }
    const child = this.child;
    child.stderr?.setEncoding?.("utf8");
    child.stderr?.on("data", (chunk) => {
      const text = String(chunk);
      this.stderrTail = (this.stderrTail + text).slice(-4000);
      const trimmed = text.trim();
      if (trimmed) this.log("transport worker stderr", trimmed);
    });
    child.stdout?.on("data", (chunk) => this.onData(chunk));
    child.stdin?.on("error", () => {
      /* parent writes handle EPIPE via close/exit */
    });
    child.on("error", (error) => {
      this.log("transport worker error", error?.message || error);
      this.failReady(error);
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      this.ready = false;
      this.child = null;
      const detail = `transport worker exited (code=${code}, signal=${signal})${this.stderrTail ? `: ${this.stderrTail.trim().slice(-300)}` : ""}`;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("Transport worker has exited"));
      }
      this.pending.clear();
      if (!this.closing) {
        this.failReady(new Error(detail));
        this.onStream?.({ event: "reset" });
        this.emit("exit", { code, signal, detail });
      }
    });
  }

  failReady(error) {
    if (this.resolveReady) {
      const reject = this.rejectReady;
      this.resolveReady = null;
      this.rejectReady = null;
      reject?.(error);
    }
  }

  onData(chunk) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.rx = this.rx.length ? Buffer.concat([this.rx, buffer]) : buffer;
    while (this.rx.length >= 4) {
      const length = this.rx.readUInt32BE(0);
      if (length < 1 || length > MAX_FRAME) {
        this.log("transport worker invalid frame length", length);
        try {
          this.child?.kill?.();
        } catch {
          /* ignore */
        }
        return;
      }
      if (this.rx.length < 4 + length) break;
      const type = this.rx[4];
      const payload = this.rx.subarray(5, 4 + length);
      this.rx = this.rx.subarray(4 + length);
      try {
        this.dispatchFrame(type, payload);
      } catch (error) {
        this.log("transport worker dispatch failed", error?.message || error);
      }
    }
  }

  dispatchFrame(type, payload) {
    if (type === FRAME_JSON) {
      let message;
      try {
        message = JSON.parse(payload.toString("utf8"));
      } catch {
        return;
      }
      this.handleControl(message);
      return;
    }
    if (type === FRAME_DATA) {
      if (payload.length < 4) return;
      const channelId = payload.readUInt32BE(0);
      this.onChannelData?.(channelId, Buffer.from(payload.subarray(4)));
    }
  }

  handleControl(message) {
    if (!message || typeof message !== "object") return;
    switch (message.op) {
      case "ready": {
        this.ready = true;
        this.transports = Array.isArray(message.transports) ? message.transports : [];
        this.errors = Array.isArray(message.errors) ? message.errors : [];
        if (this.resolveReady) {
          const resolve = this.resolveReady;
          this.resolveReady = null;
          this.rejectReady = null;
          resolve({ transports: this.transports, errors: this.errors });
        }
        return;
      }
      case "response": {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.ok) pending.resolve(message.result ?? null);
        else pending.reject(new Error(message.error || "Transport request failed"));
        return;
      }
      case "call": {
        void this.handleCoreCall(message);
        return;
      }
      case "stream": {
        this.onStream?.(message);
        return;
      }
      case "log": {
        this.log(message.pluginId || "transport", message.message ?? "");
        return;
      }
      default:
        return;
    }
  }

  async handleCoreCall(message) {
    try {
      if (typeof this.onCoreCall !== "function") {
        throw new Error("Core call handler is not configured");
      }
      const result = await this.onCoreCall(
        message.pluginId,
        message.method,
        message.params && typeof message.params === "object" ? message.params : {},
      );
      let safeResult = result === undefined ? null : result;
      try {
        JSON.stringify(safeResult);
      } catch {
        throw new Error("Core result is not JSON serializable");
      }
      this.writeJson({ op: "result", id: message.id, ok: true, result: safeResult });
    } catch (error) {
      this.writeJson({
        op: "result",
        id: message.id,
        ok: false,
        error: error?.message ? String(error.message) : String(error),
      });
    }
  }

  writeJson(message) {
    if (!this.child?.stdin?.writable) return false;
    try {
      this.child.stdin.write(encodeJson(message));
      return true;
    } catch (error) {
      this.log("transport worker write failed", error?.message || error);
      return false;
    }
  }

  writeData(channelId, data) {
    if (!this.child?.stdin?.writable) return false;
    try {
      const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
      this.child.stdin.write(encodeData(channelId, buffer));
      return true;
    } catch (error) {
      this.log("transport worker data write failed", error?.message || error);
      return false;
    }
  }

  callHost(pluginId, method, payload = {}, timeoutMs = DEFAULT_CALL_TIMEOUT_MS) {
    if (!this.ready || !this.child?.stdin?.writable) {
      return Promise.reject(new Error("Transport worker is not running"));
    }
    const id = `treq-${++this.requestSeq}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Transport request timed out: ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      const ok = this.writeJson({
        op: "request",
        id,
        method,
        payload: { pluginId, ...(payload && typeof payload === "object" ? payload : {}) },
      });
      if (!ok) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("Transport worker is not writable"));
      }
    });
  }

  sendStreamClose(channelId) {
    this.writeJson({ op: "stream", event: "close", channelId });
  }

  sendLocalNode(node) {
    this.writeJson({ op: "localNode", node });
  }

  close() {
    if (this.closing) return;
    this.closing = true;
    this.ready = false;
    const child = this.child;
    this.child = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Transport worker closed"));
    }
    this.pending.clear();
    if (!child) return;
    try {
      if (child.stdin?.writable) child.stdin.write(encodeJson({ op: "shutdown" }));
    } catch {
      /* ignore */
    }
    try {
      if (typeof child.kill === "function") child.kill();
    } catch {
      /* ignore */
    }
    try {
      void child.terminate?.();
    } catch {
      /* ignore */
    }
  }
}
