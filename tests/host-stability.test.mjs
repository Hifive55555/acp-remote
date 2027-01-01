// Tests for Host stability fixes: ACP close semantics, process-tree cleanup,
// session/load replay, prompt timeout/cancel, oversized frames, MCP bridge
// limits and harness discovery caching.

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { MAX_PLUGIN_HARNESSES } from "../electron/lib/plugin-protocol.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const hostScript = join(here, "..", "host", "host.mjs");
const agentScript = join(here, "host-stability-agent.mjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeHome(t, agentArgs = []) {
  const root = mkdtempSync(join(tmpdir(), "acp-host-stability-"));
  const home = join(root, "home");
  const workspace = join(root, "workspace");
  mkdirSync(join(home, ".acp-remote"), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  const logFile = join(root, "agent.log");
  const buildArgs = typeof agentArgs === "function" ? agentArgs : () => agentArgs;
  const harness = {
    id: "hs",
    kind: "hs",
    name: "Host Stability Agent",
    command: process.execPath,
    args: [agentScript, "--log-file", logFile, ...buildArgs(root)],
    versionArgs: [agentScript, "--version"],
  };
  writeFileSync(
    join(home, ".acp-remote", "plugin-harnesses.json"),
    JSON.stringify(
      {
        version: 1,
        harnesses: [{ pluginId: "test.host-stability", pluginVersion: "1.0.0", harness }],
      },
      null,
      2,
    ),
  );
  return { root, home, workspace, logFile };
}

function startHost(t, { home, env = {} }) {
  const proc = spawn(process.execPath, [hostScript], {
    env: { ...process.env, HOME: home, USERPROFILE: home, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const pending = new Map();
  const notifications = [];
  let exitInfo = null;
  let nextId = 1;
  const rl = createInterface({ input: proc.stdout });
  rl.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) {
        const error = new Error(msg.error.message || "host error");
        error.code = msg.error.code;
        entry.reject(error);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }
    if (typeof msg.method === "string") notifications.push(msg);
  });
  proc.on("exit", (code, signal) => {
    exitInfo = { code, signal };
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("host exited"));
    }
    pending.clear();
  });
  const request = (method, params = {}, timeoutMs = 15000) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out; stderr=${stderr}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      proc.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  const waitFor = async (fn, timeoutMs = 10000, label = "condition") => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await fn();
      if (value) return value;
      if (Date.now() >= deadline) throw new Error(`waitFor ${label} timed out; stderr=${stderr}`);
      await sleep(50);
    }
  };
  t.after(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      /* ignore */
    }
  });
  return {
    proc,
    request,
    notifications,
    waitFor,
    get stderr() {
      return stderr;
    },
    get exitInfo() {
      return exitInfo;
    },
  };
}

function readLog(logFile) {
  return existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
}

async function createSession(host, workspace, extra = {}) {
  const created = await host.request("session.create", {
    harnessId: "hs",
    cwd: workspace,
    ...extra,
  });
  assert.equal(typeof created.sessionId, "string");
  return created;
}

test("session.close sends ACP session/close and bye flushes before exit", { timeout: 30000 }, async (t) => {
  const agentArgs = (root) => ["--spawn-child-pid-file", join(root, "child.pid")];
  const { root, home, workspace, logFile } = makeHome(t, agentArgs);
  const host = startHost(t, { home });
  const hello = await host.request("hello", {});
  assert.equal(hello.protocol, 2);
  assert.ok(hello.harnesses.some((h) => h.id === "hs" && h.available));

  const created = await createSession(host, workspace, { clientBridge: false });
  const pidFile = join(root, "child.pid");
  await host.waitFor(() => existsSync(pidFile) && Number(readFileSync(pidFile, "utf8")) > 0, 10000, "child pid");
  const childPid = Number(readFileSync(pidFile, "utf8"));

  const closed = await host.request("session.close", { sessionId: created.sessionId });
  assert.equal(closed.ok, true);
  assert.match(readLog(logFile), /method session\/close hs-session-1/, "ACP session/close must be sent");

  // The whole process group is gone (harness + its child) after close.
  await host.waitFor(() => {
    try {
      process.kill(childPid, 0);
      return false;
    } catch {
      return true;
    }
  }, 10000, "grandchild exit");

  const bye = await host.request("bye", {});
  assert.equal(bye.ok, true);
  await host.waitFor(() => host.exitInfo, 10000, "host exit after bye");
  assert.equal(host.exitInfo.code, 0);
});

test("session.prompt timeout cancels the turn and rejects overlapping prompts", { timeout: 30000 }, async (t) => {
  const { home, workspace, logFile } = makeHome(t, ["--hang-first-prompt", "--cancel-response-delay", "1200"]);
  const host = startHost(t, {
    home,
    env: {
      ACP_REMOTE_PROMPT_TIMEOUT_MS: "80",
      ACP_REMOTE_PROMPT_CANCEL_GRACE_MS: "200",
    },
  });
  await host.request("hello", {});
  const created = await createSession(host, workspace, { clientBridge: false });

  await assert.rejects(
    host.request("session.prompt", { sessionId: created.sessionId, text: "first" }),
    (error) => {
      assert.equal(error.code, "EACP_TIMEOUT");
      assert.match(error.message, /超时/);
      return true;
    },
  );
  await host.waitFor(() => /cancel-received/.test(readLog(logFile)), 5000, "session/cancel forwarded");

  // The old turn is still running (waiting for the late cancelled answer):
  // a second prompt must be refused instead of overlapping.
  await assert.rejects(
    host.request("session.prompt", { sessionId: created.sessionId, text: "overlap" }),
    (error) => {
      assert.equal(error.code, "EBUSY");
      return true;
    },
  );

  // Once the harness finally answers the cancelled turn, a new turn works.
  let accepted = null;
  await host.waitFor(async () => {
    try {
      accepted = await host.request("session.prompt", { sessionId: created.sessionId, text: "after" });
      return true;
    } catch (error) {
      if (error.code === "EBUSY") return false;
      throw error;
    }
  }, 8000, "late response clears the busy turn");
  assert.equal(accepted.stopReason, "end_turn");
  await host.request("session.close", { sessionId: created.sessionId });
});

test("session.prompt idle timeout is reset by harness activity", { timeout: 30000 }, async (t) => {
  const { home, workspace, logFile } = makeHome(t, [
    "--active-prompt-ms",
    "700",
    "--activity-interval-ms",
    "50",
  ]);
  const host = startHost(t, {
    home,
    env: {
      ACP_REMOTE_PROMPT_TIMEOUT_MS: "200",
      ACP_REMOTE_PROMPT_CANCEL_GRACE_MS: "200",
    },
  });
  await host.request("hello", {});
  const created = await createSession(host, workspace, { clientBridge: false });

  const result = await host.request(
    "session.prompt",
    { sessionId: created.sessionId, text: "long but active" },
    5000,
  );
  assert.equal(result.stopReason, "end_turn");
  assert.doesNotMatch(readLog(logFile), /cancel-received/, "active turn must not be cancelled");
  await host.request("session.close", { sessionId: created.sessionId });
});

test("initialize fails fast with bridge activation diagnostics from adapter stderr", {
  timeout: 30000,
}, async (t) => {
  const { home, workspace } = makeHome(t, ["--bridge-import-failure"]);
  const host = startHost(t, { home, env: { ACP_REMOTE_LOCALE: "zh-CN" } });
  await host.request("hello", {});
  const startedAt = Date.now();
  await assert.rejects(
    host.request("session.create", {
      harnessId: "hs",
      cwd: workspace,
      envAllow: "B",
      clientBridge: false,
    }),
    (error) => {
      assert.equal(error.code, "EACP_BRIDGE");
      assert.match(error.message, /ACP 桥接入口未能激活/);
      assert.match(error.message, /ERR_REQUIRE_ESM_RACE_CONDITION/);
      assert.match(error.message, /acp-remote-bridge/);
      assert.match(error.message, /Harness 插件/);
      return true;
    },
  );
  assert.ok(
    Date.now() - startedAt < 10000,
    "bridge activation failure must fail well before the 30s initialize timeout",
  );
  // The Host itself keeps serving requests after the failed session.
  const listed = await host.request("harness.list", {});
  assert.ok(Array.isArray(listed.harnesses));
});

test("session/load replay updates are forwarded before the create response", { timeout: 30000 }, async (t) => {
  const { home, workspace } = makeHome(t, []);
  const host = startHost(t, { home });
  await host.request("hello", {});
  const created = await createSession(host, workspace, {
    clientBridge: false,
    resumeNativeId: "hs-session-1",
  });
  assert.equal(created.nativeSessionId, "hs-session-1");
  assert.equal(created.configOptions[0].currentValue, "stability-model");
  assert.equal(created.availableCommandsVersion, 0);
  assert.equal(created.availableCommands.length, 256);
  assert.deepEqual(created.availableCommands[0], {
    name: "review:$plan", description: "d".repeat(512), input: { hint: "h".repeat(256) },
  });
  assert.equal(created.availableCommands[1].name, "cmd0");
  const replayed = host.notifications.find(
    (n) =>
      n.method === "session.event" &&
      n.params?.update?.sessionUpdate === "agent_message_chunk" &&
      n.params?.update?.content?.text === "replayed-history",
  );
  assert.ok(replayed, `replayed history update must not be filtered out; got ${JSON.stringify(host.notifications)}`);
  await host.request("session.close", { sessionId: created.sessionId });
});

test("oversized harness frame is rejected without crashing the Host", { timeout: 30000 }, async (t) => {
  const { home, workspace } = makeHome(t, ["--oversized-frame"]);
  const host = startHost(t, { home, env: { ACP_REMOTE_MAX_FRAME_BYTES: "1024" } });
  await host.request("hello", {});
  const created = await createSession(host, workspace, { clientBridge: false });
  await assert.rejects(
    host.request("session.prompt", { sessionId: created.sessionId, text: "big" }),
    (error) => {
      assert.match(error.message, /单帧超过 1024 字节/);
      return true;
    },
  );
  await host.waitFor(() => host.notifications.some((n) => n.method === "session.exited"), 5000, "session.exited");
  assert.match(host.stderr, /exceeded 1024 bytes/);
  // The Host itself keeps serving other requests.
  const listed = await host.request("harness.list", {});
  assert.ok(Array.isArray(listed.harnesses));
});

test("MCP bridge enforces a byte body limit and DELETE revokes the bridge id", { timeout: 30000 }, async (t) => {
  const { home, workspace, logFile } = makeHome(t, []);
  const host = startHost(t, { home });
  await host.request("hello", {});
  const created = await createSession(host, workspace);
  assert.ok(created.bridge?.id);
  const url = await host.waitFor(() => {
    const match = readLog(logFile).match(/mcp-url (http:\/\/\S+)/);
    return match ? match[1] : null;
  }, 5000, "mcp url");

  // Over 4 MiB (by bytes, not UTF-16 code units) is rejected with 413.
  const tooBig = "x".repeat(4 * 1024 * 1024 + 64);
  const bigResponse = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: tooBig,
  });
  assert.equal(bigResponse.status, 413);
  await bigResponse.text();

  // A normal request still works, then DELETE terminates the bridge.
  const okResponse = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal(okResponse.status, 200);
  const ping = await okResponse.json();
  assert.deepEqual(ping.result, {});

  const deleted = await fetch(url, { method: "DELETE" });
  assert.equal(deleted.status, 200);
  const afterDelete = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
  });
  assert.equal(afterDelete.status, 404);
  await afterDelete.text();
  await host.request("session.close", { sessionId: created.sessionId });
});

test("permissions pending at session.close are answered as cancelled", { timeout: 30000 }, async (t) => {
  const { home, workspace, logFile } = makeHome(t, ["--permission-once"]);
  const host = startHost(t, { home });
  await host.request("hello", {});
  const created = await createSession(host, workspace, { clientBridge: false });
  host.request("session.prompt", { sessionId: created.sessionId, text: "need permission" }).catch(() => {});
  await host.waitFor(() => host.notifications.some((n) => n.method === "session.permission"), 5000, "permission request");
  const closed = await host.request("session.close", { sessionId: created.sessionId });
  assert.equal(closed.ok, true);
  await host.waitFor(() => /permission-result cancelled/.test(readLog(logFile)), 5000, "cancelled permission");
});

test("harness discovery caches hello results and refreshes on harness.list", { timeout: 30000 }, async (t) => {
  const { home, workspace, root } = makeHome(t, []);
  const harnessFile = join(home, ".acp-remote", "plugin-harnesses.json");
  const updateHarness = (mutate) => {
    const parsed = JSON.parse(readFileSync(harnessFile, "utf8"));
    mutate(parsed.harnesses[0].harness);
    writeFileSync(harnessFile, JSON.stringify(parsed, null, 2));
  };
  const host = startHost(t, { home });
  const first = await host.request("hello", {});
  assert.equal(first.harnesses.find((h) => h.id === "hs").name, "Host Stability Agent");

  updateHarness((harness) => {
    harness.name = "Renamed Harness";
  });
  // hello reuses the cached discovery (within the TTL)...
  const cached = await host.request("hello", {});
  assert.equal(cached.harnesses.find((h) => h.id === "hs").name, "Host Stability Agent");

  // ...while harness.list (the client's "refresh harnesses" action) is fresh.
  const refreshed = await host.request("harness.list", {});
  assert.equal(refreshed.harnesses.find((h) => h.id === "hs").name, "Renamed Harness");

  // Plugin harness env values are stringified before reaching the harness.
  updateHarness((harness) => {
    harness.env = { HS_TEST_ENV: 12345 };
  });
  await host.request("harness.list", {});
  const logFile = join(root, "agent.log");
  await createSession(host, workspace, { clientBridge: false });
  await host.waitFor(() => /env-test 12345/.test(readLog(logFile)), 5000, "stringified env");
});

test("plugin harness registry count is capped with a warning", { timeout: 30000 }, async (t) => {
  const { home } = makeHome(t, []);
  const harnessFile = join(home, ".acp-remote", "plugin-harnesses.json");
  const many = Array.from({ length: MAX_PLUGIN_HARNESSES + 8 }, (_, i) => ({
    pluginId: "test.many",
    pluginVersion: "1.0.0",
    harness: {
      id: `c${i}`,
      kind: `c${i}`,
      name: `Plugin Harness ${i}`,
      command: "/nonexistent/harness",
      args: [],
      supportsOnlyA: false,
    },
  }));
  writeFileSync(harnessFile, JSON.stringify({ version: 1, harnesses: many }, null, 2));
  const host = startHost(t, { home });
  const listed = await host.request("harness.list", {});
  const pluginHarnesses = listed.harnesses.filter((h) => h.source === "plugin");
  assert.ok(pluginHarnesses.length <= MAX_PLUGIN_HARNESSES);
  assert.ok(
    listed.warnings.some((warning) =>
      new RegExp(`插件 Harness 注册表超过 ${MAX_PLUGIN_HARNESSES}`).test(warning),
    ),
  );
});

test("mount.remove validates the path, tolerates not-mounted dirs, and does not mkdir", { timeout: 30000, skip: process.platform === "win32" }, async (t) => {
  const { home } = makeHome(t, []);
  const host = startHost(t, { home });
  await host.request("hello", {});

  await assert.rejects(
    host.request("mount.remove", { mountPoint: "/tmp/not-under-workspace" }),
    (error) => {
      assert.equal(error.code, "EINVAL");
      return true;
    },
  );

  const mountPoint = join(home, ".acp-remote", "workspaces", "not-mounted");
  assert.equal(existsSync(mountPoint), false);
  const removed = await host.request("mount.remove", { mountPoint });
  assert.equal(removed.ok, true);
  assert.equal(existsSync(mountPoint), false, "mount.remove must not recreate the mount directory");
});

test("oversized stdin frame is dropped without crashing or blocking later requests", { timeout: 30000 }, async (t) => {
  const { home } = makeHome(t, []);
  const host = startHost(t, { home, env: { ACP_REMOTE_MAX_FRAME_BYTES: "2048" } });
  await host.request("hello", {});
  // A malformed line larger than the frame limit, then a normal request.
  host.proc.stdin.write(`${"x".repeat(5000)}\n`);
  const listed = await host.request("harness.list", {});
  assert.ok(Array.isArray(listed.harnesses));
  await host.waitFor(() => /oversized frame/.test(host.stderr), 5000, "oversized stdin logged");

  // A malformed small JSON frame is logged and ignored, not fatal.
  host.proc.stdin.write("not-json\n");
  const pinged = await host.request("hello", {});
  assert.equal(pinged.protocol, 2);
  await host.waitFor(() => /dropped invalid JSON frame/.test(host.stderr), 5000, "parse failure logged");
});

test("sftp.installKey rejects malformed or oversized keys", { timeout: 30000 }, async (t) => {
  const { home } = makeHome(t, []);
  const host = startHost(t, { home });
  await host.request("hello", {});
  await assert.rejects(
    host.request("sftp.installKey", { key: "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n" }),
    (error) => error.code === "EINVAL",
  );
  await assert.rejects(
    host.request("sftp.installKey", {
      key: `-----BEGIN OPENSSH PRIVATE KEY-----\n${"a".repeat(70 * 1024)}\n-----END OPENSSH PRIVATE KEY-----\n`,
    }),
    (error) => error.code === "EINVAL",
  );
  assert.equal(existsSync(join(home, ".acp-remote", "sftp_key")), false);
});
