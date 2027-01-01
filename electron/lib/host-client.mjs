// Client side of the remote host agent: uploads host/host.mjs over SSH once
// (when its checksum changes), then runs it with stdio JSON-RPC.

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { clientCapabilities } from "./platform.mjs";
import { SSH_MISSING_MESSAGE_KEY, closeSshControlMaster, shellQuote, sshExec } from "./ssh.mjs";
import { getLocale, t } from "./i18n.mjs";
import { createConnection } from "./transport.mjs";

const HOST_FILE = '"$HOME/.acp-remote/host.mjs"';

/** Hard cap for one line/frame read from the Host (mirrors the peer 8 MB cap, with headroom). */
export const HOST_MAX_FRAME_BYTES = 16 * 1024 * 1024;
/** Cap for outbound messages buffered while the Host's stdin is backpressured. */
export const HOST_MAX_OUTBOUND_BYTES = 16 * 1024 * 1024;
/** Minimum interval between log lines for malformed Host output. */
const PARSE_LOG_INTERVAL_MS = 5000;

export function hostChecksum(content) {
  return createHash("sha256").update(content).digest("hex");
}

/**
 * Incremental newline-delimited frame decoder with a hard per-frame byte cap.
 * Unlike node:readline it never buffers an unbounded line: once a partial
 * frame exceeds `maxBytes` it reports the overflow once and discards input up
 * to the next newline so the stream can resynchronize. Chunks may be Buffers
 * or strings. Pure and synchronous so it can be unit-tested directly.
 */
export class HostLineDecoder {
  constructor({ maxBytes = HOST_MAX_FRAME_BYTES, onLine, onOverflow } = {}) {
    /** @type {Buffer[]} */ this.parts = [];
    this.pending = 0;
    this.maxBytes = Math.max(1, Number(maxBytes) || HOST_MAX_FRAME_BYTES);
    this.onLine = onLine || (() => {});
    this.onOverflow = onOverflow || (() => {});
    this.discarding = false;
  }

  /** Reset all buffered state (e.g. when the connection goes away). */
  reset() {
    this.parts = [];
    this.pending = 0;
    this.discarding = false;
  }

  push(chunk) {
    if (chunk === undefined || chunk === null) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
    let start = 0;
    while (start < buffer.length) {
      if (this.discarding) {
        const next = buffer.indexOf(0x0a, start);
        if (next === -1) return;
        start = next + 1;
        this.discarding = false;
        continue;
      }
      const newline = buffer.indexOf(0x0a, start);
      if (newline === -1) {
        const rest = buffer.subarray(start);
        this.parts.push(rest);
        this.pending += rest.length;
        if (this.pending > this.maxBytes) this.overflow(true);
        return;
      }
      const piece = buffer.subarray(start, newline);
      this.parts.push(piece);
      this.pending += piece.length;
      start = newline + 1;
      if (this.pending > this.maxBytes) {
        this.overflow(false);
        continue;
      }
      const line = Buffer.concat(this.parts).toString("utf8").replace(/\r$/, "");
      this.parts = [];
      this.pending = 0;
      if (line) this.onLine(line);
    }
  }

  overflow(needsResync) {
    const info = { bytes: this.pending, maxBytes: this.maxBytes };
    this.reset();
    this.discarding = Boolean(needsResync);
    this.onOverflow(info);
  }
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
      promptAttachments: raw.promptAttachments === true,
      processTreeKill: raw.processTreeKill === true,
      mount: raw.mount === true,
      harnessInstall: raw.harnessInstall === true,
      harnessAuth: raw.harnessAuth === true,
      harnessCredentials: raw.harnessCredentials === true,
      sessionContinue: raw.sessionContinue === true,
      workspaceGit: raw.workspaceGit === true,
      workspaceGitRefs: raw.workspaceGitRefs === true,
      workspaceGitTurns: raw.workspaceGitTurns === true,
      workspaceGitLocations: raw.workspaceGitLocations === true,
    },
  };
}

/**
 * Shell script that installs the host script in one round trip: it reads the
 * new content from stdin into a temp file next to the target, compares its
 * sha256 with `expected` and only then atomically moves it into place. This
 * replaces the old separate checksum + conditional upload calls (fewer SSH
 * handshakes when multiplexing is unavailable) while still detecting external
 * modifications of the remote file on every connect.
 */
export function hostInstallCommand(expected) {
  if (!/^[0-9a-f]{64}$/.test(String(expected || ""))) throw new Error(t("Invalid Host script checksum"));
  return [
    'd="$HOME/.acp-remote"',
    'file="$d/host.mjs"',
    'got=""',
    'if [ -f "$file" ]; then',
    "  got=$(sha256sum \"$file\" 2>/dev/null | awk '{print $1}')",
    "  [ -n \"$got\" ] || got=$(shasum -a 256 \"$file\" 2>/dev/null | awk '{print $1}')",
    "fi",
    `if [ -n "$got" ] && [ "$got" = "${expected}" ]; then`,
    "  cat > /dev/null",
    "  printf 'ACP_REMOTE_HOST_UNCHANGED\\n'",
    "  exit 0",
    "fi",
    'mkdir -p "$d" || exit 1',
    'tmp="$d/host.mjs.tmp.$$"',
    'cat > "$tmp" || { rm -f "$tmp"; exit 1; }',
    "got=$(sha256sum \"$tmp\" 2>/dev/null | awk '{print $1}')",
    "[ -n \"$got\" ] || got=$(shasum -a 256 \"$tmp\" 2>/dev/null | awk '{print $1}')",
    `if [ "$got" != "${expected}" ]; then rm -f "$tmp"; printf 'ACP_REMOTE_HOST_CHECKSUM_MISMATCH\\n' >&2; exit 1; fi`,
    'mv -f "$tmp" "$file" && chmod +x "$file" || { rm -f "$tmp"; exit 1; }',
    "printf 'ACP_REMOTE_HOST_UPLOADED\\n'",
  ].join("\n");
}

/**
 * Upload host/host.mjs to the server when the remote copy differs.
 * Performs the checksum comparison and the upload in a single ssh call.
 */
export async function ensureHostScript(profile, content, { exec = sshExec } = {}) {
  const expected = hostChecksum(content);
  const result = await exec(profile, hostInstallCommand(expected), { input: content, timeoutMs: 30000 });
  const stdout = String(result.stdout || "");
  if (result.code !== 0) {
    const detail = (result.stderr || "").trim();
    if (detail.includes("ACP_REMOTE_HOST_CHECKSUM_MISMATCH")) {
      throw new Error(t("Host script installation failed: transferred content checksum mismatch (sha256), please retry"));
    }
    throw new Error(t("Host script installation failed: {detail}", { detail: detail || `code ${result.code}` }));
  }
  if (stdout.includes("ACP_REMOTE_HOST_UNCHANGED")) return { uploaded: false };
  if (stdout.includes("ACP_REMOTE_HOST_UPLOADED")) return { uploaded: true };
  throw new Error(
    t(
      "Host script installation failed: the remote side did not return a completion marker (make sure the server has a POSIX shell and sha256sum)",
    ),
  );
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
    /** Line/frame decoder for Host stdout; created in start(). */
    this.decoder = null;
    this.maxFrameBytes = Math.max(1, Number(options.maxFrameBytes) || HOST_MAX_FRAME_BYTES);
    /** Injectable logger (defaults to stderr, never throws). */
    this.log =
      typeof options.log === "function"
        ? options.log
        : (message) => {
            try {
              process.stderr.write(`[host-client] ${message}\n`);
            } catch {
              /* ignore */
            }
          };
    this.parseErrorCount = 0;
    this.lastParseErrorAt = 0;
    /** Outbound lines queued while stdin is backpressured. */
    this.outbound = [];
    this.outboundBytes = 0;
    this.outboundBlocked = false;
    this.stdinBroken = false;
  }

  start() {
    const locale = getLocale();
    if (this.local) {
      this.child = this.connection.spawnLocal(this.nodePath, [this.hostScriptPath], {
        env: { ACP_REMOTE_LOCALE: locale },
      });
    } else {
      // A remote login shell does not inherit our environment, so pass the
      // interface locale explicitly to the standalone Host.
      const command = `ACP_REMOTE_LOCALE=${shellQuote(locale)} ${shellQuote(this.nodePath)} ${HOST_FILE}`;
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
          ? t(SSH_MISSING_MESSAGE_KEY)
          : String(error?.message || error);
      this.handleExit(null, null, message);
    });
    this.child.on("close", (code, signal) => this.handleExit(code, signal));

    this.child.stdin?.on("error", (error) => {
      const message = t("Host input channel error: {message}", {
        message: error?.message ? String(error.message) : String(error),
      });
      this.stdinBroken = true;
      this.log(message);
      try {
        this.child?.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      this.handleExit(null, null, message);
    });

    this.decoder = new HostLineDecoder({
      maxBytes: this.maxFrameBytes,
      // onOverflow() calls handleExit() synchronously; ignore any remaining
      // lines decoded from the same chunk after the connection is dead.
      onLine: (line) => {
        if (this.alive) this.onLine(line);
      },
      onOverflow: (info) => this.onFrameOverflow(info),
    });
    this.child.stdout?.on("data", (chunk) => this.decoder?.push(chunk));
  }

  onFrameOverflow(info) {
    const message = t("Host output frame exceeded the limit ({maxBytes} bytes); disconnected", {
      maxBytes: info.maxBytes,
    });
    this.log(message);
    try {
      this.child?.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    this.handleExit(null, null, message);
  }

  handleExit(code, signal, extra) {
    if (!this.alive) return;
    this.alive = false;
    this.resolveTunnel(null);
    this.decoder?.reset();
    this.decoder = null;
    this.outbound = [];
    this.outboundBytes = 0;
    this.outboundBlocked = false;
    const tail = (this.stderrTail || "").trim().slice(-800);
    const error = new Error(
      t("Host connection closed (code={code}, signal={signal})", {
        code: code ?? "null",
        signal: signal ?? "null",
      }) +
        (extra ? `: ${extra}` : tail ? `: ${tail}` : ""),
    );
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    this.emit("exit", { code, signal, error });
    if (!this.local) {
      // The long-lived agent connection does not multiplex; close the shared
      // control master created by probe/upload so it does not linger.
      const options = this.connection?.sshBinary ? { binary: this.connection.sshBinary } : {};
      void closeSshControlMaster(this.profile, options).catch(() => {});
    }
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
      this.parseErrorCount += 1;
      const now = Date.now();
      if (now - this.lastParseErrorAt >= PARSE_LOG_INTERVAL_MS) {
        this.log(
          `无法解析 Host 输出（${this.parseErrorCount} 行无法解析，最后一行 ${trimmed.length} 字节）: ${trimmed.slice(0, 120)}`,
        );
        this.lastParseErrorAt = now;
        this.parseErrorCount = 0;
      }
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const error = new Error(msg.error.message || t("Host request failed"));
        error.code = msg.error.code;
        entry.reject(error);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }
    if (typeof msg.method === "string") {
      if (msg.type === "rpc") this.emit("rpc", msg);
      else {
        this.touchIdleRequests(msg);
        this.emit("notification", msg);
      }
      return;
    }
  }

  /** Answer a Host -> client RPC (the "computer A" bridge). */
  sendRpcResult(id, result) {
    if (!this.alive) return;
    this.enqueueLine(JSON.stringify({ type: "rpc", id, result }));
  }

  sendRpcError(id, error) {
    if (!this.alive) return;
    this.enqueueLine(
      JSON.stringify({ type: "rpc", id, error: { message: error?.message ? String(error.message) : String(error) } }),
    );
  }

  /**
   * Queue one JSON line for stdin. Honors write() backpressure by pausing
   * until 'drain' and caps the queued bytes; returns false when the line could
   * not be accepted (dead connection, broken pipe or queue overflow).
   */
  enqueueLine(text) {
    if (!this.alive || !this.child?.stdin?.writable || this.stdinBroken) return false;
    const line = `${text}\n`;
    const bytes = Buffer.byteLength(line);
    if (this.outboundBytes + bytes > HOST_MAX_OUTBOUND_BYTES) {
      const message = t(
        "Host input buffer exceeded the limit ({maxBytes} bytes); disconnected",
        { maxBytes: HOST_MAX_OUTBOUND_BYTES },
      );
      this.stdinBroken = true;
      this.log(message);
      try {
        this.child?.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      this.handleExit(null, null, message);
      return false;
    }
    this.outbound.push({ line, bytes });
    this.outboundBytes += bytes;
    this.flushOutbound();
    return true;
  }

  flushOutbound() {
    if (this.outboundBlocked || this.stdinBroken) return;
    const stdin = this.child?.stdin;
    if (!stdin || !stdin.writable) return;
    while (this.outbound.length) {
      const item = this.outbound[0];
      let ok;
      try {
        ok = stdin.write(item.line);
      } catch (error) {
        const message = t("Host input channel error: {message}", {
          message: error?.message ? String(error.message) : String(error),
        });
        this.stdinBroken = true;
        this.log(message);
        this.handleExit(null, null, message);
        return;
      }
      this.outbound.shift();
      this.outboundBytes -= item.bytes;
      if (ok === false) {
        this.outboundBlocked = true;
        stdin.once("drain", () => {
          this.outboundBlocked = false;
          this.flushOutbound();
        });
        return;
      }
    }
  }

  request(method, params = {}, timeoutMs = 30000, options = {}) {
    return new Promise((resolve, reject) => {
      if (!this.alive || !this.child?.stdin?.writable) {
        reject(new Error(t("Host is not connected")));
        return;
      }
      const id = ++this.nextId;
      const idle = options.idle === true;
      const sessionId = idle && typeof params.sessionId === "string" ? params.sessionId : null;
      const entry = { resolve, reject, timer: null, idle, sessionId };
      const armTimer = () => {
        if (entry.timer) clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          if (this.pending.get(id) === entry) this.pending.delete(id);
          reject(new Error(t("{method} timed out", { method })));
        }, timeoutMs);
      };
      entry.armTimer = armTimer;
      armTimer();
      this.pending.set(id, entry);
      if (!this.enqueueLine(JSON.stringify({ id, method, params }))) {
        // A queue overflow may already have rejected this entry via handleExit.
        if (this.pending.get(id) === entry) {
          this.pending.delete(id);
          clearTimeout(entry.timer);
          reject(new Error(t("Host input channel unavailable")));
        }
      }
    });
  }

  /** Reset idle request timers after the Host reports session activity. */
  noteSessionActivity(sessionId) {
    if (typeof sessionId !== "string" || !sessionId) return;
    for (const entry of this.pending.values()) {
      if (entry.idle && entry.sessionId === sessionId) entry.armTimer?.();
    }
  }

  touchIdleRequests(msg) {
    if (!msg || typeof msg.method !== "string" || msg.method === "session.exited") return;
    const sessionId = msg.params && typeof msg.params.sessionId === "string" ? msg.params.sessionId : null;
    this.noteSessionActivity(sessionId);
  }

  async hello() {
    return this.request("hello", { clientCapabilities: clientCapabilities(), harnessScope: "connection" }, 30000);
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
