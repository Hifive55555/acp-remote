#!/usr/bin/env node
// Deterministic fake Codex ACP agent plus auth CLI used by credential-scope
// tests. It never touches the network or real user credentials.
//
// ACP mode (no CLI auth flag):
//   - reads $CODEX_HOME/auth.json for session/new
//   - missing auth       -> -32000 "Authentication required"
//   - revoked token      -> -32603 "Internal error" + data detail
//   - valid token        -> session/new succeeds; session/prompt echoes token
// Auth CLI mode:
//   --version            -> prints a version line
//   --login              -> writes a fresh token into $CODEX_HOME/auth.json
//   --logout             -> removes $CODEX_HOME/auth.json
//   --login-api-key      -> writes an API key from stdin into auth.json

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const FRESH_TOKEN = "fresh-profile-token";
const args = process.argv.slice(2);
const codexHome = process.env.CODEX_HOME || "";

function authPath() {
  if (!codexHome) throw new Error("CODEX_HOME is not set");
  return join(codexHome, "auth.json");
}

function readToken() {
  try {
    const parsed = JSON.parse(readFileSync(authPath(), "utf8"));
    if (parsed?.OPENAI_API_KEY) return String(parsed.OPENAI_API_KEY);
    if (parsed?.tokens?.access_token) return String(parsed.tokens.access_token);
    return null;
  } catch {
    return null;
  }
}

if (args.includes("--version")) {
  console.log("fake-codex-acp 1.0.0");
  process.exit(0);
}

if (args.includes("--login")) {
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(
    authPath(),
    `${JSON.stringify(
      {
        auth_mode: "chatgpt",
        tokens: { access_token: FRESH_TOKEN, refresh_token: "fresh-refresh-token" },
      },
      null,
      2,
    )}\n`,
  );
  console.log("Signed in with fake Codex account.");
  process.exit(0);
}

if (args.includes("--logout")) {
  try {
    unlinkSync(authPath());
  } catch {
    /* already logged out */
  }
  console.log("Successfully logged out.");
  process.exit(0);
}

if (args.includes("--login-api-key")) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    input += chunk;
  });
  process.stdin.on("end", () => {
    mkdirSync(codexHome, { recursive: true });
    const apiKey = input.trim();
    writeFileSync(authPath(), `${JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: apiKey })}\n`);
    console.log("API key saved.");
    process.exit(0);
  });
} else {
  startAcpServer();
}

function startAcpServer() {
  const sessions = new Map();
  let nextSession = 0;
  let selectedModel = "fake-model-a";

  const send = (message) => {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const respond = (id, result) => send({ id, result });
  const fail = (id, code, message, data) =>
    send({ id, error: { code, message, ...(data !== undefined ? { data } : {}) } });

  const configOptions = () => [
    {
      id: "model",
      name: "Model",
      type: "select",
      category: "model",
      currentValue: selectedModel,
      options: [
        { value: "fake-model-a", name: "Fake Model A" },
        { value: "fake-model-b", name: "Fake Model B" },
      ],
    },
    {
      id: "reasoning_effort",
      name: "Reasoning effort",
      type: "select",
      category: "thought_level",
      currentValue: "medium",
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
      ],
    },
  ];

  const handle = (message) => {
    if (!message || typeof message !== "object") return;
    if (message.id === undefined || typeof message.method !== "string") return;
    const { id, method, params = {} } = message;

    if (method === "initialize") {
      return respond(id, {
        protocolVersion: 1,
        agentInfo: { name: "fake-codex-acp", title: "Fake Codex", version: "1.0.0" },
        agentCapabilities: {
          loadSession: false,
          promptCapabilities: { image: false, audio: false, embeddedContext: false },
          sessionCapabilities: { close: {} },
        },
        authMethods: [],
      });
    }

    if (method === "session/new") {
      const token = readToken();
      if (!token) {
        return fail(id, -32000, "Authentication required");
      }
      if (token === "stale-host-token" || token.startsWith("revoked")) {
        return fail(
          id,
          -32603,
          "Internal error",
          "Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.\n\nYou have been logged out. Please try again.",
        );
      }
      const sessionId = `fake-session-${++nextSession}`;
      sessions.set(sessionId, { token, title: "Fake Codex session" });
      return respond(id, {
        sessionId,
        configOptions: configOptions(),
      });
    }

    if (method === "session/set_config_option") {
      if (params.configId === "model" && typeof params.value === "string") {
        selectedModel = params.value;
      }
      return respond(id, { configOptions: configOptions() });
    }

    if (method === "session/prompt") {
      const session = sessions.get(params.sessionId);
      if (!session) return fail(id, -32000, "Session not found");
      const promptText = Array.isArray(params.prompt)
        ? params.prompt.map((block) => (block?.type === "text" ? block.text : "")).join("")
        : "";
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `ok:${session.token}:${promptText.trim()}` },
          },
        },
      });
      return respond(id, { stopReason: "end_turn" });
    }

    if (method === "session/close") {
      sessions.delete(params.sessionId);
      return respond(id, {});
    }

    if (method === "session/cancel") {
      return undefined;
    }

    return fail(id, -32601, `Method not found: ${method}`);
  };

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      handle(JSON.parse(trimmed));
    } catch {
      /* ignore malformed test input */
    }
  });
}
