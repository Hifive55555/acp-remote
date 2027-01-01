#!/usr/bin/env node
// Minimal ACP agent used by tests/host-stability.test.mjs. It records every
// method it receives to a log file and implements just enough ACP to exercise
// the Host's close, resume/load replay, prompt timeout/cancel, permission and
// oversized-frame paths.

import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("0.1.0\n");
  process.exit(0);
}

function argValue(name, fallback = null) {
  const index = args.indexOf(name);
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback;
}

const logFile = argValue("--log-file");
const hangFirstPrompt = args.includes("--hang-first-prompt");
const cancelResponseDelay = Number(argValue("--cancel-response-delay", "0")) || 0;
const activePromptMs = Number(argValue("--active-prompt-ms", "0")) || 0;
const activityIntervalMs = Math.max(10, Number(argValue("--activity-interval-ms", "50")) || 50);
const oversizedFrame = args.includes("--oversized-frame");
const permissionOnce = args.includes("--permission-once");
const bridgeImportFailure = args.includes("--bridge-import-failure");
const childPidFile = argValue("--spawn-child-pid-file");

const log = (line) => {
  if (logFile) appendFileSync(logFile, `${line}\n`);
};
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

log("started");
if (bridgeImportFailure) {
  process.stderr.write(
    [
      "dsh: warning: 1 entry did not activate",
      "acp-remote-bridge (file:///tmp/plugin-harnesses/official.harness-dsh/bridge.mjs): failed to import: Error [ERR_REQUIRE_ESM_RACE_CONDITION]: Cannot require() ES Module /tmp/node_modules/@deepseek-ai/dsh-agent/lib/index.js because it is not yet fully loaded.",
      "This may be caused by a race condition if the module is simultaneously dynamically import()-ed via Promise.all().",
      "Try await-ing the import() sequentially in a loop instead.",
      "",
    ].join("\n"),
  );
}
if (process.env.HS_TEST_ENV !== undefined) log(`env-test ${process.env.HS_TEST_ENV}`);
if (childPidFile) {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync(childPidFile, String(child.pid));
  log(`child-pid ${child.pid}`);
}

const PERMISSION_ID = 7001;
let promptCount = 0;
let permissionServed = false;
let pendingPromptId = null;
let pendingPromptParams = null;
let pendingPermissionPromiseId = null;

const configOptions = () => [
  {
    id: "model",
    name: "Model",
    type: "select",
    currentValue: "stability-model",
    options: [{ value: "stability-model", name: "Stability Model" }],
  },
];

function respondPrompt(stopReason) {
  if (pendingPromptId === null) return;
  send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason } });
  pendingPromptId = null;
}

function handlePrompt(msg) {
  pendingPromptId = msg.id;
  pendingPromptParams = msg.params || {};
  promptCount += 1;
  if (oversizedFrame) {
    // A single line far over the Host's frame limit.
    send({ jsonrpc: "2.0", method: "session/update", params: { pad: "x".repeat(8192) } });
    return;
  }
  if (hangFirstPrompt && promptCount === 1) {
    return; // waits for session/cancel
  }
  if (permissionOnce && !permissionServed) {
    permissionServed = true;
    pendingPermissionPromiseId = msg.id;
    log("permission-requested");
    send({
      jsonrpc: "2.0",
      id: PERMISSION_ID,
      method: "session/request_permission",
      params: {
        sessionId: "hs-session-1",
        toolCall: { toolCallId: "t1", title: "Test tool", kind: "other", status: "pending" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      },
    });
    return;
  }
  if (activePromptMs > 0) {
    const promptId = msg.id;
    const startedAt = Date.now();
    let seq = 0;
    const tick = () => {
      if (pendingPromptId !== promptId) return;
      seq += 1;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "hs-session-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `tick ${seq}` },
          },
        },
      });
      if (Date.now() - startedAt >= activePromptMs) {
        respondPrompt("end_turn");
        return;
      }
      setTimeout(tick, activityIntervalMs);
    };
    tick();
    return;
  }
  respondPrompt("end_turn");
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (msg.method === undefined && msg.id === PERMISSION_ID) {
    const outcome = msg.result?.outcome?.outcome || "unknown";
    log(`permission-result ${outcome}${msg.result?.outcome?.optionId ? ` ${msg.result.outcome.optionId}` : ""}`);
    if (pendingPermissionPromiseId !== null) {
      send({ jsonrpc: "2.0", id: pendingPermissionPromiseId, result: { stopReason: "end_turn" } });
      pendingPermissionPromiseId = null;
    }
    return;
  }
  if (msg.method) log(`method ${msg.method}${msg.params?.sessionId ? ` ${msg.params.sessionId}` : ""}`);
  switch (msg.method) {
    case "initialize":
      if (bridgeImportFailure) return; // bridge never activates; keep waiting
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: "host-stability-agent", version: "0.1.0" },
          // loadSession only: exercises the session/load replay path.
          agentCapabilities: { sessionCapabilities: { loadSession: true, close: {} } },
          authMethods: [],
        },
      });
      return;
    case "session/new": {
      const mcp = msg.params?.mcpServers || [];
      for (const server of mcp) log(`mcp-url ${server?.url || ""}`);
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { sessionId: "hs-session-1", configOptions: configOptions() },
      });
      return;
    }
    case "session/load":
      // ACP replays history as session/update notifications before responding.
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: msg.params.sessionId,
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands: [
              null, { name: "invalid name" }, { name: "x".repeat(129) },
              { name: "review:$plan", description: "d".repeat(600), input: { hint: "h".repeat(300) }, extra: true },
              { name: "review:$plan" },
              ...Array.from({ length: 300 }, (_, i) => ({ name: "cmd" + i })),
            ],
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: msg.params?.sessionId || "hs-session-1",
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "replayed-history" },
          },
        },
      });
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { configOptions: configOptions() },
      });
      return;
    case "session/resume":
      send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: configOptions() } });
      return;
    case "session/prompt":
      handlePrompt(msg);
      return;
    case "session/cancel": {
      log("cancel-received");
      if (pendingPromptId !== null) {
        const id = pendingPromptId;
        const finish = () => {
          if (pendingPromptId === id) {
            send({ jsonrpc: "2.0", id, result: { stopReason: "cancelled" } });
            pendingPromptId = null;
          }
        };
        if (cancelResponseDelay > 0) setTimeout(finish, cancelResponseDelay);
        else finish();
      }
      return;
    }
    case "session/set_config_option":
      send({ jsonrpc: "2.0", id: msg.id, result: { configOptions: configOptions() } });
      return;
    case "session/close":
      send({ jsonrpc: "2.0", id: msg.id, result: {} });
      return;
    default:
      if (msg.id !== undefined) {
        send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `unsupported: ${msg.method}` } });
      }
  }
});
rl.on("close", () => process.exit(0));
