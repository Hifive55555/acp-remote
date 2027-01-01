#!/usr/bin/env node
// Quota Commons ACP Platform — deterministic mock ACP agent for tests.
//
// Newline-delimited JSON-RPC 2.0 over stdio. Deterministic IDs and payloads
// (no randomness, no timestamps, no clock-dependent behaviour). This mock is
// for tests ONLY; it is never evidence of real harness capability. Probe
// evidence must come from real harnesses (scripts/probe-harnesses.mjs).
//
// Spawn as a child process (Rust host tests, Node tests, manual debugging):
//
//   node tests/v1/mock-acp-agent.mjs [options]
//
//   initialize                 -> protocolVersion, agentInfo, agentCapabilities, authMethods
//   session/options            -> { configOptions }            (basic/permission scenarios)
//   session/new                -> { sessionId: "mock-session-1", configOptions }
//   session/prompt             -> session/update notifications + { stopReason }
//       agent_message_chunk "Hello "
//       agent_message_chunk "from mock ACP agent."
//       tool_call "mock-tool-1" (pending)
//       [session/request_permission roundtrip when --permission / --scenario permission]
//       [elicitation/create roundtrip when --question / --scenario question]
//       tool_call_update "mock-tool-1" (completed)
//       agent_message_chunk "Done."
//       -> { stopReason: "end_turn" }  (or "cancelled" / "refusal")
//   session/cancel             -> stops the in-flight prompt and answers it with
//                                 stopReason "cancelled" (needs --prompt-delay-ms > 0
//                                 or --scenario cancelable so cancel can land mid-turn)
//   session/list / resume / load / close / delete / fork / set_config_option
//
// Deterministic constants:
//   session ids      mock-session-1, mock-session-2, ... (per process, from 1)
//   permission ids   9001, 9002, ... (agent -> client request ids)
//   question ids     8001, 8002, ... (agent -> client request ids)
//   tool call id     mock-tool-1
//   prompt chunks    "Hello ", "from mock ACP agent.", "Done."
//   config options   model=mock-model, reasoning_effort=medium
//
// Scenarios (--scenario):
//   basic (default)    full capabilities, normal prompt turn
//   minimal            only list/resume/close; loadSession=false; mcp {http}
//   permission         basic + session/request_permission roundtrip in prompt
//   question           basic + elicitation/create form roundtrip in prompt
//   question-cancel    like question, but the agent withdraws the request with
//                      $/cancel_request instead of waiting for an answer
//   cancelable         basic + 40ms prompt delay so session/cancel can arrive
//   auth-required      initialize ok; session/new -> -32000 "Authentication required"
//   auth-token-revoked initialize ok; session/new -> -32603 "Internal error" with data detail
//   crash-on-prompt    exit non-zero immediately on session/prompt (no response)
//   disconnect-on-prompt  emit one session/update then exit without response
//   error-on-prompt    session/prompt -> JSON-RPC error -32000 "mock prompt failure"
//   hang-on-prompt     never answer session/prompt (keeps process alive)
//
// Generic hooks:
//   --permission            same as --scenario permission (adds the roundtrip)
//   --question              same as --scenario question (adds the roundtrip)
//   --question-cancel-ms <n>  in question-cancel, wait n ms before withdrawing
//   --crash-on <method>     exit non-zero before handling <method>
//   --disconnect-on <method> exit non-zero before handling <method>
//   --prompt-delay-ms <n>   delay between prompt chunks (default 0; needed for cancel)
//   --exit-code <n>         exit code used by crash/disconnect scenarios (default 1)
//   --no-config-options     omit configOptions from session/new and session/options
//   --protocol-version <n>  protocolVersion in initialize (default 1)
//   --agent-name <name>, --agent-version <version>
//   --echo-prompt           session/prompt emits one agent_message_chunk whose
//                           text equals the full received prompt, then end_turn
//   --reply-image           session/prompt also emits one inline image chunk
//   --prompt-usage          session/prompt result includes a per-turn usage object
//   --usage-update          normal session/prompt turns also emit a usage_update
//   --fail-first-prompt     the first session/prompt fails with -32000, later
//                           prompts behave normally (combine with --echo-prompt)
//   --fail-second-prompt    the second session/prompt fails with -32000, later
//                           prompts behave normally (combine with --echo-prompt)
//   --compaction            /compact emits a structured compaction notice update
//                           (with pre/post token fields) and a post-compaction usage_update
//   --compaction-standard   /compact emits ACP compaction_update/summary chunks
//   --version, --help
//
// Programmatic use:
//   import { MockAcpAgent } from "./mock-acp-agent.mjs";
//   const agent = new MockAcpAgent({ scenario: "permission" }, { emit: (m) => out.push(m), fatal: (c) => {...} });
//   await agent.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: {...} });
//
// For an unknown-result test (request accepted by the host, connection dies
// before the host learns the result):
//   node tests/v1/mock-acp-agent.mjs --scenario disconnect-on-prompt
//   node tests/v1/mock-acp-agent.mjs --scenario crash-on-prompt
//   node tests/v1/mock-acp-agent.mjs --crash-on session/prompt
// The process exits non-zero; the prompt request never receives a response.

import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { isAbsolute, resolve } from "node:path";

export const MOCK_AGENT_NAME = "qc-mock-acp-agent";
export const MOCK_AGENT_VERSION = "0.1.0";
export const MOCK_PROTOCOL_VERSION = 1;

export const SCENARIOS = [
  "basic",
  "composer",
  "model-capabilities",
  "minimal",
  "permission",
  "question",
  "question-cancel",
  "cancelable",
  "auth-required",
  "auth-token-revoked",
  "crash-on-prompt",
  "disconnect-on-prompt",
  "error-on-prompt",
  "hang-on-prompt",
];

const SESSION_CAPABILITIES_FULL = {
  list: {},
  resume: {},
  close: {},
  delete: {},
  fork: {},
  additionalDirectories: {},
  options: {},
};

const SESSION_CAPABILITIES_MINIMAL = {
  list: {},
  resume: {},
  close: {},
};

const DEFAULT_CONFIG_OPTIONS = [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "mock-model",
    options: [
      { value: "mock-model", name: "Mock Model" },
      { value: "mock-model-pro", name: "Mock Model Pro" },
    ],
  },
  {
    id: "reasoning_effort",
    name: "Reasoning effort",
    category: "thought_level",
    type: "select",
    currentValue: "medium",
    options: [
      { value: "low", name: "Low" },
      { value: "medium", name: "Medium" },
      { value: "high", name: "High" },
    ],
  },
];

const MODEL_CAPABILITY_EFFORTS = {
  "mock-model": [
    { value: "low", name: "Low" },
    { value: "medium", name: "Medium" },
    { value: "high", name: "High" },
  ],
  "mock-model-pro": [
    { value: "low", name: "Low" },
    { value: "high", name: "High" },
    { value: "max", name: "Max" },
  ],
};

function configOptionsForScenario(scenario) {
  if (scenario !== "model-capabilities") return clone(DEFAULT_CONFIG_OPTIONS);
  return [
    {
      id: "model",
      name: "Model",
      description: "Model used for this session",
      category: "model",
      type: "select",
      currentValue: "mock-model",
      options: [
        {
          value: "mock-model",
          name: "Mock Model",
          description: "Text-only model",
          _meta: { inputModalities: ["text"] },
        },
        {
          value: "mock-model-pro",
          name: "Mock Model Pro",
          description: "Vision and audio model",
          _meta: { inputModalities: ["text", "image", "audio"] },
        },
      ],
    },
    {
      id: "reasoning_effort",
      name: "Reasoning effort",
      category: "thought_level",
      type: "select",
      currentValue: "medium",
      options: clone(MODEL_CAPABILITY_EFFORTS["mock-model"]),
    },
  ];
}

function applyModelCapabilityEfforts(session) {
  if (session.scenario !== "model-capabilities") return;
  const model = (session.configOptions ?? []).find((option) => option.id === "model");
  const reasoning = (session.configOptions ?? []).find((option) => option.id === "reasoning_effort");
  if (!model || !reasoning) return;
  const options = MODEL_CAPABILITY_EFFORTS[model.currentValue] ?? MODEL_CAPABILITY_EFFORTS["mock-model"];
  const defaultValue = model.currentValue === "mock-model-pro" ? "high" : "medium";
  reasoning.options = clone(options);
  if (!options.some((option) => option.value === reasoning.currentValue)) {
    reasoning.currentValue = defaultValue;
  }
}

const PERMISSION_OPTIONS = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  { optionId: "reject_once", name: "Reject once", kind: "reject_once" },
];

const QUESTION_SCHEMA = {
  type: "object",
  properties: {
    choice: {
      type: "string",
      title: "Choose one",
      description: "Pick an option",
      oneOf: [
        { const: "Option A", title: "Option A", description: "The first option" },
        { const: "Option B", title: "Option B", description: "The second option" },
      ],
    },
    notes: { type: "string", title: "Notes", description: "Optional free text" },
    targets: {
      type: "array",
      title: "Targets",
      items: {
        anyOf: [
          { const: "alpha", title: "Alpha" },
          { const: "beta", title: "Beta" },
        ],
      },
    },
    confirm: { type: "boolean", title: "Confirm" },
  },
  required: ["choice"],
};

const PROMPT_CHUNKS = ["Hello ", "from mock ACP agent."];
const TOOL_CALL_ID = "mock-tool-1";

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const clone = (value) => JSON.parse(JSON.stringify(value));

export function parseMockArgs(argv = []) {
  const opts = {
    scenario: "basic",
    permission: false,
    question: false,
    questionCancelMs: 0,
    crashOn: null,
    disconnectOn: null,
    promptDelayMs: 0,
    exitCode: 1,
    configOptions: true,
    protocolVersion: MOCK_PROTOCOL_VERSION,
    agentName: MOCK_AGENT_NAME,
    agentVersion: MOCK_AGENT_VERSION,
    echoPrompt: false,
    replyText: null,
    replyImage: false,
    promptUsage: false,
    usageUpdate: false,
    failFirstPrompt: false,
    failSecondPrompt: false,
    compaction: false,
    compactionStandard: false,
    continuation: false,
    continuationUnavailable: false,
    help: false,
    version: false,
  };
  const need = (i, name) => {
    if (i + 1 >= argv.length) throw new Error(`${name} requires a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--scenario":
        opts.scenario = need(i, arg);
        i++;
        break;
      case "--permission":
        opts.permission = true;
        break;
      case "--question":
        opts.question = true;
        break;
      case "--question-cancel-ms":
        opts.questionCancelMs = Number(need(i, arg));
        i++;
        break;
      case "--crash-on":
        opts.crashOn = need(i, arg);
        i++;
        break;
      case "--disconnect-on":
        opts.disconnectOn = need(i, arg);
        i++;
        break;
      case "--prompt-delay-ms":
        opts.promptDelayMs = Number(need(i, arg));
        i++;
        break;
      case "--exit-code":
        opts.exitCode = Number(need(i, arg));
        i++;
        break;
      case "--no-config-options":
        opts.configOptions = false;
        break;
      case "--echo-prompt":
        opts.echoPrompt = true;
        break;
      case "--reply-text":
        opts.replyText = need(i, arg);
        i++;
        break;
      case "--reply-image":
        opts.replyImage = true;
        break;
      case "--prompt-usage":
        opts.promptUsage = true;
        break;
      case "--usage-update":
        opts.usageUpdate = true;
        break;
      case "--fail-first-prompt":
        opts.failFirstPrompt = true;
        break;
      case "--fail-second-prompt":
        opts.failSecondPrompt = true;
        break;
      case "--compaction":
        opts.compaction = true;
        break;
      case "--compaction-standard":
        opts.compactionStandard = true;
        break;
      case "--continuation":
        opts.continuation = true;
        break;
      case "--continuation-unavailable":
        opts.continuationUnavailable = true;
        break;
      case "--protocol-version":
        opts.protocolVersion = Number(need(i, arg));
        i++;
        break;
      case "--agent-name":
        opts.agentName = need(i, arg);
        i++;
        break;
      case "--agent-version":
        opts.agentVersion = need(i, arg);
        i++;
        break;
      case "--help":
      case "-h":
        opts.help = true;
        break;
      case "--version":
      case "-V":
        opts.version = true;
        break;
      default:
        throw new Error(`unknown option: ${arg}`);
    }
  }
  if (!SCENARIOS.includes(opts.scenario)) {
    throw new Error(`unknown scenario: ${opts.scenario} (expected: ${SCENARIOS.join(", ")})`);
  }
  if (!Number.isFinite(opts.promptDelayMs) || opts.promptDelayMs < 0) {
    throw new Error("--prompt-delay-ms must be a non-negative number");
  }
  if (!Number.isFinite(opts.exitCode)) throw new Error("--exit-code must be a number");
  if (!Number.isFinite(opts.questionCancelMs) || opts.questionCancelMs < 0) {
    throw new Error("--question-cancel-ms must be a non-negative number");
  }
  // Scenario-derived defaults.
  if (opts.scenario === "permission") opts.permission = true;
  if (opts.scenario === "question") opts.question = true;
  if (opts.scenario === "question-cancel") {
    opts.question = true;
    if (opts.questionCancelMs === 0) opts.questionCancelMs = 100;
  }
  if (opts.scenario === "cancelable" && opts.promptDelayMs === 0) opts.promptDelayMs = 40;
  if (opts.scenario === "minimal") opts.configOptions = false;
  return opts;
}

export class MockAcpAgent {
  constructor(options = {}, { emit, fatal } = {}) {
    this.options = {
      scenario: "basic",
      permission: false,
      question: false,
      questionCancelMs: 0,
      crashOn: null,
      disconnectOn: null,
      promptDelayMs: 0,
      exitCode: 1,
      configOptions: true,
      protocolVersion: MOCK_PROTOCOL_VERSION,
      agentName: MOCK_AGENT_NAME,
      agentVersion: MOCK_AGENT_VERSION,
      echoPrompt: false,
      replyText: null,
      replyImage: false,
      promptUsage: false,
      usageUpdate: false,
      failFirstPrompt: false,
      failSecondPrompt: false,
      compaction: false,
      compactionStandard: false,
      continuation: false,
      continuationUnavailable: false,
      ...options,
    };
    if (this.options.scenario === "permission") this.options.permission = true;
    if (this.options.scenario === "question") this.options.question = true;
    if (this.options.scenario === "question-cancel") {
      this.options.question = true;
      if (this.options.questionCancelMs === 0) this.options.questionCancelMs = 100;
    }
    if (this.options.scenario === "cancelable" && this.options.promptDelayMs === 0) this.options.promptDelayMs = 40;
    if (this.options.scenario === "minimal") this.options.configOptions = false;
    this.emit = emit ?? (() => {});
    this.fatal = fatal ?? (() => {});
    this.sessions = new Map();
    this.nextSession = 0;
    this.nextPermissionId = 9000;
    this.nextQuestionId = 8000;
    this.pendingPermissions = new Map();
    this.pendingQuestions = new Map();
    this.clientCapabilities = {};
    this.cancelled = new Set();
    this.fatalCalled = false;
    this.firstPromptFailed = false;
    this.textPromptCount = 0;
    this.output = []; // recorded for programmatic tests
  }

  // ── Low-level senders ────────────────────────────────────────────────────
  send(message) {
    this.output.push(message);
    this.emit(message);
  }

  sendResponse(id, result) {
    this.send({ jsonrpc: "2.0", id, result });
  }

  sendError(id, code, message, data = undefined) {
    const error = { code, message };
    if (data !== undefined) error.data = data;
    this.send({ jsonrpc: "2.0", id, error });
  }

  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  agentCapabilities() {
    const minimal = this.options.scenario === "minimal";
    const promptCapabilities =
      this.options.scenario === "composer"
        ? { image: true, audio: false, embeddedContext: true }
        : this.options.scenario === "model-capabilities"
          ? { image: true, audio: true, embeddedContext: true }
          : { image: false, audio: false, embeddedContext: false };
    return {
      loadSession: !minimal,
      promptCapabilities,
      mcpCapabilities: minimal ? { http: true } : { stdio: true, http: true, sse: true, acp: true },
      sessionCapabilities: clone(minimal ? SESSION_CAPABILITIES_MINIMAL : SESSION_CAPABILITIES_FULL),
      authMethods: [],
      _meta: {
        "qc.mock": { scenario: this.options.scenario },
        ...(this.options.continuation ? { "acp-remote.continuation": true } : {}),
      },
    };
  }

  hasCapability(name) {
    const caps = this.agentCapabilities();
    return Boolean(caps.sessionCapabilities && caps.sessionCapabilities[name]);
  }

  // ── Lifecycle hooks ──────────────────────────────────────────────────────
  crash(code = this.options.exitCode) {
    if (this.fatalCalled) return;
    this.fatalCalled = true;
    this.fatal(code);
  }

  // ── Main dispatch ────────────────────────────────────────────────────────
  async handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null;

    // Response from the client to one of our agent -> client requests
    // (currently only session/request_permission).
    if (method === undefined) {
      if (isRequest) this.handleResponse(msg);
      return;
    }

    // Generic crash / disconnect hooks (fire before any handling).
    if (this.options.crashOn === method) {
      this.crash();
      return;
    }
    if (this.options.disconnectOn === method) {
      this.crash();
      return;
    }

    // Notifications from the client.
    if (!isRequest) {
      if (method === "session/cancel") {
        this.handleCancel(params);
      }
      return;
    }

    switch (method) {
      case "initialize":
        return this.handleInitialize(id, params);
      case "session/options":
        return this.handleSessionOptions(id, params);
      case "session/new":
        return this.handleSessionNew(id, params);
      case "session/prompt":
        return this.handleSessionPrompt(id, params);
      case "session/list":
        return this.handleSessionList(id, params);
      case "session/load":
        return this.handleSessionLoad(id, params);
      case "session/resume":
        return this.handleSessionResume(id, params);
      case "session/close":
        return this.handleSessionClose(id, params);
      case "session/delete":
        return this.handleSessionDelete(id, params);
      case "session/fork":
        return this.handleSessionFork(id, params);
      case "session/set_config_option":
        return this.handleSetConfigOption(id, params);
      default:
        return this.sendError(id, -32601, `Method not found: ${method}`);
    }
  }

  // ── initialize ───────────────────────────────────────────────────────────
  handleInitialize(id, params) {
    this.clientCapabilities =
      params && typeof params === "object" && params.clientCapabilities && typeof params.clientCapabilities === "object"
        ? params.clientCapabilities
        : {};
    this.sendResponse(id, {
      protocolVersion: this.options.protocolVersion,
      agentInfo: { name: this.options.agentName, version: this.options.agentVersion },
      agentCapabilities: this.agentCapabilities(),
      authMethods: [],
    });
  }

  // ── session/options ──────────────────────────────────────────────────────
  handleSessionOptions(id, params) {
    if (!this.hasCapability("options")) {
      return this.sendError(id, -32601, "Method not found: session/options");
    }
    if (!params || typeof params.cwd !== "string" || !isAbsolute(params.cwd)) {
      return this.sendError(id, -32602, "cwd must be an absolute path");
    }
    const result = {};
    if (this.options.configOptions) {
      result.configOptions = configOptionsForScenario(this.options.scenario);
    }
    return this.sendResponse(id, result);
  }

  // ── session/new ──────────────────────────────────────────────────────────
  handleSessionNew(id, params) {
    if (this.options.scenario === "auth-required") {
      return this.sendError(id, -32000, "Authentication required");
    }
    if (this.options.scenario === "auth-token-revoked") {
      return this.sendError(
        id,
        -32603,
        "Internal error",
        "Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.\n\nYou have been logged out. Please try again.",
      );
    }
    if (!params || typeof params.cwd !== "string" || !isAbsolute(params.cwd)) {
      return this.sendError(id, -32602, "cwd must be an absolute path");
    }
    if (params.mcpServers !== undefined && !Array.isArray(params.mcpServers)) {
      return this.sendError(id, -32602, "mcpServers must be an array");
    }
    const sessionId = `mock-session-${++this.nextSession}`;
    const session = {
      sessionId,
      cwd: params.cwd,
      mcpServers: clone(params.mcpServers ?? []),
      additionalDirectories: clone(params.additionalDirectories ?? []),
      configOptions: this.options.configOptions ? configOptionsForScenario(this.options.scenario) : null,
      scenario: this.options.scenario,
      title: "Mock session",
      promptCount: 0,
      closed: false,
      history: [],
    };
    this.sessions.set(sessionId, session);
    if (this.options.scenario === "composer") {
      this.notify("session/update", {
        sessionId,
        update: {
          sessionUpdate: "available_commands_update",
          availableCommands: [{ name: "review", description: "Review files", input: { hint: "path" } }],
        },
      });
    }
    const result = { sessionId };
    if (session.configOptions) result.configOptions = clone(session.configOptions);
    return this.sendResponse(id, result);
  }

  // ── session/prompt ───────────────────────────────────────────────────────
  async handleSessionPrompt(id, params) {
    const sessionId = params && typeof params.sessionId === "string" ? params.sessionId : null;
    const session = sessionId ? this.sessions.get(sessionId) : null;
    if (!session) return this.sendError(id, -32000, "Session not found");
    if (!Array.isArray(params.prompt)) return this.sendError(id, -32602, "prompt must be an array");
    if (session.closed) return this.sendError(id, -32000, "Session is closed");
    if (params.prompt.length === 0) {
      if (this.options.continuationUnavailable) {
        return this.sendError(id, -32010, "generation continuation is unavailable");
      }
      if (!this.options.continuation) return this.sendError(id, -32602, "empty prompt");
      this.notify("session/update", {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Upstream retry reply." },
        },
      });
      session.promptCount += 1;
      return this.sendResponse(id, { stopReason: "end_turn" });
    }

    switch (this.options.scenario) {
      case "crash-on-prompt":
        this.crash();
        return;
      case "disconnect-on-prompt":
        // One update is delivered, then the process dies without a prompt
        // response: the host cannot know whether the turn completed.
        this.notify("session/update", {
          sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Starting work..." } },
        });
        this.crash();
        return;
      case "error-on-prompt":
        return this.sendError(id, -32000, "mock prompt failure");
      case "hang-on-prompt":
        // Deliberately never respond; keeps the process alive until killed.
        return;
      default:
        break;
    }

    // One-shot failure hook, used to test that a failed turn does not advance
    // the context watermark.
    const textPromptNumber = ++this.textPromptCount;
    if (this.options.failFirstPrompt && !this.firstPromptFailed) {
      this.firstPromptFailed = true;
      return this.sendError(id, -32000, "mock prompt failure");
    }
    if (this.options.failSecondPrompt && textPromptNumber === 2) {
      return this.sendError(id, -32000, "mock prompt failure");
    }
    const promptText = params.prompt
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("");
    if (this.options.compaction && promptText.trim() === "/compact") {
      this.notify("session/update", {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Compacted 3 history items (~120 tokens)." },
          messageId: "compaction:mock-1",
          _meta: {
            "acp-remote.compaction": {
              status: "done",
              id: "mock-compaction-1",
              trigger: "manual",
              items: 3,
              tokens: 120,
              preTokens: 1200,
              postTokens: 280,
              durationMs: 1200,
              summary: "Earlier work was summarized.",
            },
          },
        },
      });
      this.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "usage_update", used: 280, size: 1000 },
      });
      session.promptCount += 1;
      this.sendResponse(id, { stopReason: "end_turn" });
      return;
    }
    if (this.options.compactionStandard && promptText.trim() === "/compact") {
      const compactionSupported =
        this.clientCapabilities?.session?.compaction &&
        typeof this.clientCapabilities.session.compaction === "object" &&
        !Array.isArray(this.clientCapabilities.session.compaction);
      if (!compactionSupported) {
        return this.sendError(id, -32000, "compaction capability not advertised");
      }
      const sendUpdate = (update) => this.notify("session/update", { sessionId, update });
      sendUpdate({ sessionUpdate: "compaction_update", compactionId: "std-1", status: "in_progress" });
      sendUpdate({
        sessionUpdate: "compaction_summary_chunk",
        compactionId: "std-1",
        content: { type: "text", text: "Earlier " },
      });
      sendUpdate({
        sessionUpdate: "compaction_summary_chunk",
        compactionId: "std-1",
        content: { type: "text", text: "work summarized." },
      });
      sendUpdate({ sessionUpdate: "compaction_update", compactionId: "std-1", status: "completed" });
      sendUpdate({ sessionUpdate: "compaction_update", compactionId: "std-2", status: "in_progress" });
      sendUpdate({
        sessionUpdate: "compaction_update",
        compactionId: "std-2",
        status: "completed",
        summary: [{ type: "text", text: "Replacement summary." }],
        error: null,
      });
      session.promptCount += 1;
      this.sendResponse(id, { stopReason: "end_turn" });
      return;
    }

    this.cancelled.delete(sessionId);
    const isCancelled = () => this.cancelled.has(sessionId);
    const finishCancelled = () => {
      this.cancelled.delete(sessionId);
      this.sendResponse(id, { stopReason: "cancelled" });
    };
    const delay = this.options.promptDelayMs;

    if (this.options.scenario === "composer") {
      // Report the wire shape without reflecting any attachment bytes.
      const summary = params.prompt.map((part) => part.type === "text"
        ? part.text
        : [part.type, part.mimeType ?? part.resource.mimeType, part.data?.length ?? part.resource.text?.length]);
      this.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(summary) } },
      });
      this.sendResponse(id, { stopReason: "end_turn" });
      this.notify("session/update", {
        sessionId, update: { sessionUpdate: "available_commands_update", availableCommands: [] },
      });
      return;
    }

    // Fixed reply mode: substitute {model} with the session's current model
    // option value and end the turn without a tool call. Used to exercise
    // plugin model calls and model overrides.
    if (this.options.replyText !== null && this.options.replyText !== undefined) {
      const modelOption = (session.configOptions ?? []).find((option) => option.id === "model");
      const reply = String(this.options.replyText).replaceAll(
        "{model}",
        String(modelOption?.currentValue ?? ""),
      );
      const promptText = (Array.isArray(params.prompt) ? params.prompt : [])
        .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
        .join("");
      if (isCancelled()) return finishCancelled();
      this.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } },
      });
      if (delay > 0) await sleep(delay);
      if (isCancelled()) return finishCancelled();
      session.promptCount += 1;
      session.history.push({ role: "user", text: promptText });
      session.history.push({ role: "assistant", text: reply });
      return this.sendResponse(id, { stopReason: "end_turn" });
    }

    // Echo mode: emit the complete received prompt as a single deterministic
    // chunk and end the turn. Used to inspect the prompt a harness receives.
    if (this.options.echoPrompt) {
      const promptText = (Array.isArray(params.prompt) ? params.prompt : [])
        .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
        .join("");
      if (isCancelled()) return finishCancelled();
      this.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: promptText } },
      });
      if (delay > 0) await sleep(delay);
      if (isCancelled()) return finishCancelled();
      session.promptCount += 1;
      session.history.push({ role: "user", text: promptText });
      session.history.push({ role: "assistant", text: promptText });
      return this.sendResponse(id, { stopReason: "end_turn" });
    }

    // 1. Stream two assistant text chunks.
    for (const text of PROMPT_CHUNKS) {
      if (isCancelled()) return finishCancelled();
      this.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      });
      if (delay > 0) await sleep(delay);
    }
    if (isCancelled()) return finishCancelled();
    if (this.options.replyImage) {
      this.notify("session/update", {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "image",
            mimeType: "image/png",
            data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          },
        },
      });
      if (delay > 0) await sleep(delay);
      if (isCancelled()) return finishCancelled();
    }

    // 2. Start a tool call.
    this.notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: TOOL_CALL_ID,
        title: "Mock tool",
        kind: "read",
        status: "pending",
        rawInput: { path: "mock.txt" },
      },
    });
    if (delay > 0) await sleep(delay);
    if (isCancelled()) return finishCancelled();

    // 3. Optional permission roundtrip: agent -> client request, wait for the
    //    client's selected option (or cancel/error).
    if (this.options.permission) {
      const permission = await this.requestPermission(sessionId);
      if (permission.cancelled || isCancelled()) return finishCancelled();
      if (permission.selected !== "allow_once") {
        // Client denied the tool: report the failed tool call and end the turn
        // with stopReason "refusal" (the prompt is not executed).
        this.notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: TOOL_CALL_ID,
            status: "failed",
            content: [{ type: "content", content: { type: "text", text: "Permission denied" } }],
          },
        });
        session.history.push({ role: "assistant", text: "Permission denied" });
        return this.sendResponse(id, { stopReason: "refusal" });
      }
    }
    if (this.options.question) {
      if (!this.supportsFormElicitation()) {
        // Real adapters only ask when the client advertised form elicitation;
        // without it the model would simply not get the tool / get no answer.
        this.notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Question skipped: no elicitation support." },
          },
        });
      } else if (this.options.questionCancelMs > 0) {
        const requestId = ++this.nextQuestionId;
        // Start the request, then withdraw it like an adapter whose turn was
        // cancelled: the client must dismiss the card via `$/cancel_request`.
        this.pendingQuestions.set(requestId, { sessionId });
        this.send({
          jsonrpc: "2.0",
          id: requestId,
          method: "elicitation/create",
          params: {
            sessionId,
            toolCallId: TOOL_CALL_ID,
            mode: "form",
            message: "Mock question",
            requestedSchema: clone(QUESTION_SCHEMA),
          },
        });
        await sleep(this.options.questionCancelMs);
        if (this.pendingQuestions.has(requestId)) {
          this.pendingQuestions.delete(requestId);
          this.notify("$/cancel_request", { requestId });
        }
        this.notify("session/update", {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "Question cancelled by agent." },
          },
        });
      } else {
        const answer = await this.requestQuestion(sessionId);
        if (answer.cancelled || isCancelled()) return finishCancelled();
        const summary =
          answer.action === "accept"
            ? `Question answered: ${JSON.stringify(answer.content ?? {})}`
            : answer.action === "decline"
              ? "Question declined."
              : "Question cancelled.";
        this.notify("session/update", {
          sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: summary } },
        });
        if (delay > 0) await sleep(delay);
        if (isCancelled()) return finishCancelled();
      }
    }
    if (isCancelled()) return finishCancelled();

    // 4. Complete the tool call.
    this.notify("session/update", {
      sessionId,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: TOOL_CALL_ID,
        status: "completed",
        content: [{ type: "content", content: { type: "text", text: "mock tool result" } }],
      },
    });
    if (delay > 0) await sleep(delay);
    if (isCancelled()) return finishCancelled();

    // 5. Final assistant chunk and end the turn.
    this.notify("session/update", {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } },
    });
    session.promptCount += 1;
    session.history.push({ role: "user", text: "mock prompt" });
    session.history.push({ role: "assistant", text: "Hello from mock ACP agent. Done." });
    if (this.options.usageUpdate) {
      this.notify("session/update", {
        sessionId,
        update: { sessionUpdate: "usage_update", used: 4096, size: 16384 },
      });
    }
    return this.sendResponse(id, {
      stopReason: "end_turn",
      ...(this.options.promptUsage
        ? {
            usage: {
              totalTokens: 12000,
              inputTokens: 3000,
              outputTokens: 500,
              thoughtTokens: 120,
              cachedReadTokens: 8500,
              cachedWriteTokens: 0,
            },
          }
        : {}),
    });
  }

  requestPermission(sessionId) {
    const requestId = ++this.nextPermissionId;
    return new Promise((resolvePromise) => {
      this.pendingPermissions.set(requestId, { resolve: resolvePromise, sessionId });
      this.send({
        jsonrpc: "2.0",
        id: requestId,
        method: "session/request_permission",
        params: {
          sessionId,
          toolCall: {
            toolCallId: TOOL_CALL_ID,
            title: "Mock tool",
            kind: "read",
            status: "pending",
            rawInput: { path: "mock.txt" },
          },
          options: clone(PERMISSION_OPTIONS),
        },
      });
    });
  }

  supportsFormElicitation() {
    return Boolean(
      this.clientCapabilities &&
        typeof this.clientCapabilities === "object" &&
        this.clientCapabilities.elicitation &&
        typeof this.clientCapabilities.elicitation === "object" &&
        this.clientCapabilities.elicitation.form !== undefined &&
        this.clientCapabilities.elicitation.form !== null,
    );
  }

  requestQuestion(sessionId) {
    const requestId = ++this.nextQuestionId;
    return new Promise((resolvePromise) => {
      this.pendingQuestions.set(requestId, { resolve: resolvePromise, sessionId });
      this.send({
        jsonrpc: "2.0",
        id: requestId,
        method: "elicitation/create",
        params: {
          sessionId,
          toolCallId: TOOL_CALL_ID,
          mode: "form",
          message: "Mock question",
          requestedSchema: clone(QUESTION_SCHEMA),
        },
      });
    });
  }

  handleResponse(msg) {
    const pending = this.pendingPermissions.get(msg.id);
    if (pending) {
      this.pendingPermissions.delete(msg.id);
      if (msg.error) {
        pending.resolve({ cancelled: true });
        return;
      }
      const outcome = msg.result && msg.result.outcome;
      if (outcome && outcome.outcome === "selected" && typeof outcome.optionId === "string") {
        pending.resolve({ selected: outcome.optionId });
      } else {
        // "cancelled" or malformed outcome
        pending.resolve({ cancelled: true });
      }
      return;
    }
    const question = this.pendingQuestions.get(msg.id);
    if (!question || typeof question.resolve !== "function") return;
    this.pendingQuestions.delete(msg.id);
    if (msg.error) {
      question.resolve({ action: "cancelled", cancelled: true });
      return;
    }
    const result = msg.result && typeof msg.result === "object" ? msg.result : {};
    const action = result.action;
    if (action === "accept" || action === "decline" || action === "cancel") {
      question.resolve({
        action,
        ...(action === "accept" ? { content: result.content ?? {} } : {}),
      });
    } else {
      question.resolve({ action: "cancelled", cancelled: true });
    }
  }

  handleCancel(params) {
    const sessionId = params && typeof params.sessionId === "string" ? params.sessionId : null;
    if (!sessionId) return;
    this.cancelled.add(sessionId);
    for (const [id, pending] of [...this.pendingPermissions.entries()]) {
      if (pending.sessionId === sessionId) {
        this.pendingPermissions.delete(id);
        pending.resolve({ cancelled: true });
      }
    }
    for (const [id, pending] of [...this.pendingQuestions.entries()]) {
      if (pending.sessionId === sessionId && typeof pending.resolve === "function") {
        this.pendingQuestions.delete(id);
        pending.resolve({ action: "cancelled", cancelled: true });
      }
    }
  }

  // ── Native session operations ────────────────────────────────────────────
  handleSessionList(id, params) {
    if (!this.hasCapability("list")) return this.sendError(id, -32601, "Method not found: session/list");
    const cwd = params && typeof params.cwd === "string" ? params.cwd : null;
    const sessions = [...this.sessions.values()]
      .filter((s) => !cwd || s.cwd === cwd)
      .map((s) => ({ sessionId: s.sessionId, cwd: s.cwd, title: s.title }));
    return this.sendResponse(id, { sessions });
  }

  handleSessionResume(id, params) {
    if (!this.hasCapability("resume")) return this.sendError(id, -32601, "Method not found: session/resume");
    if (!params || typeof params.sessionId !== "string" || typeof params.cwd !== "string") {
      return this.sendError(id, -32602, "sessionId and cwd are required");
    }
    const session = this.sessions.get(params.sessionId);
    if (!session) return this.sendError(id, -32000, "Session not found");
    if (session.cwd !== params.cwd) return this.sendError(id, -32000, "Session cwd mismatch");
    session.closed = false;
    const result = {};
    if (session.configOptions) result.configOptions = clone(session.configOptions);
    return this.sendResponse(id, result);
  }

  handleSessionLoad(id, params) {
    if (!this.agentCapabilities().loadSession) {
      return this.sendError(id, -32601, "Method not found: session/load");
    }
    if (!params || typeof params.sessionId !== "string" || typeof params.cwd !== "string") {
      return this.sendError(id, -32602, "sessionId and cwd are required");
    }
    const session = this.sessions.get(params.sessionId);
    if (!session) return this.sendError(id, -32000, "Session not found");
    if (session.cwd !== params.cwd) return this.sendError(id, -32000, "Session cwd mismatch");
    session.closed = false;
    // Replay history as session/update notifications before the response.
    for (const entry of session.history) {
      this.notify("session/update", {
        sessionId: session.sessionId,
        update: {
          sessionUpdate: entry.role === "user" ? "user_message_chunk" : "agent_message_chunk",
          content: { type: "text", text: entry.text },
        },
      });
    }
    const result = {};
    if (session.configOptions) result.configOptions = clone(session.configOptions);
    return this.sendResponse(id, result);
  }

  handleSessionClose(id, params) {
    if (!this.hasCapability("close")) return this.sendError(id, -32601, "Method not found: session/close");
    if (!params || typeof params.sessionId !== "string") {
      return this.sendError(id, -32602, "sessionId is required");
    }
    const session = this.sessions.get(params.sessionId);
    if (!session) return this.sendError(id, -32000, "Session not found");
    session.closed = true;
    // Cancel any in-flight prompt for the closed session.
    this.cancelled.add(session.sessionId);
    return this.sendResponse(id, {});
  }

  handleSessionDelete(id, params) {
    if (!this.hasCapability("delete")) return this.sendError(id, -32601, "Method not found: session/delete");
    if (!params || typeof params.sessionId !== "string") {
      return this.sendError(id, -32602, "sessionId is required");
    }
    if (!this.sessions.has(params.sessionId)) return this.sendError(id, -32000, "Session not found");
    this.sessions.delete(params.sessionId);
    this.cancelled.delete(params.sessionId);
    return this.sendResponse(id, {});
  }

  handleSessionFork(id, params) {
    if (!this.hasCapability("fork")) return this.sendError(id, -32601, "Method not found: session/fork");
    if (!params || typeof params.sessionId !== "string") {
      return this.sendError(id, -32602, "sessionId is required");
    }
    const source = this.sessions.get(params.sessionId);
    if (!source) return this.sendError(id, -32000, "Session not found");
    const sessionId = `mock-session-${++this.nextSession}`;
    const forked = {
      ...clone(source),
      sessionId,
      title: `Mock session (fork of ${source.sessionId})`,
      history: clone(source.history),
      closed: false,
    };
    this.sessions.set(sessionId, forked);
    return this.sendResponse(id, { sessionId });
  }

  handleSetConfigOption(id, params) {
    if (!this.options.configOptions) {
      return this.sendError(id, -32601, "Method not found: session/set_config_option");
    }
    if (
      !params ||
      typeof params.sessionId !== "string" ||
      typeof params.configId !== "string" ||
      typeof params.value !== "string"
    ) {
      return this.sendError(id, -32602, "sessionId, configId and value are required");
    }
    const session = this.sessions.get(params.sessionId);
    if (!session) return this.sendError(id, -32000, "Session not found");
    const option = (session.configOptions ?? []).find((o) => o.id === params.configId);
    if (!option) return this.sendError(id, -32602, `Unknown config option: ${params.configId}`);
    option.currentValue = params.value;
    if (params.configId === "model") applyModelCapabilityEfforts(session);
    return this.sendResponse(id, { configOptions: clone(session.configOptions) });
  }
}

// ── CLI ─────────────────────────────────────────────────────────────────────
const HELP = `Deterministic mock ACP agent (newline-delimited JSON-RPC over stdio) — tests only.

Usage: node tests/v1/mock-acp-agent.mjs [options]

Scenarios (--scenario):
  basic (default)        full capabilities, normal prompt turn
  minimal                list/resume/close only; loadSession=false; mcp {http}
  permission             basic + session/request_permission roundtrip
  question               basic + elicitation/create form roundtrip
  question-cancel        ask, then withdraw with $/cancel_request
  cancelable             basic + 40ms prompt delay (use with session/cancel)
  auth-required          initialize ok; session/new -> -32000 "Authentication required"
  auth-token-revoked     session/new -> -32603 Internal error with auth data detail
  crash-on-prompt        exit non-zero immediately on session/prompt (unknown result)
  disconnect-on-prompt   emit one session/update, then exit without response (unknown result)
  error-on-prompt        session/prompt -> JSON-RPC error -32000
  hang-on-prompt         never answer session/prompt

Options:
  --permission            Add the permission roundtrip (same as --scenario permission).
  --question              Add the elicitation question roundtrip (same as --scenario question).
  --crash-on <method>     Exit non-zero before handling <method>.
  --disconnect-on <method> Exit non-zero before handling <method>.
  --prompt-delay-ms <ms>  Delay between prompt chunks (default 0; cancel needs > 0).
  --exit-code <n>         Exit code for crash/disconnect (default 1).
  --no-config-options     Omit configOptions from session/new and session/options.
  --echo-prompt           session/prompt emits one chunk equal to the full prompt, then ends.
  --reply-image           session/prompt also emits one inline image chunk.
  --fail-first-prompt     First session/prompt fails with -32000; later prompts work.
  --fail-second-prompt    Second session/prompt fails with -32000; later prompts work.
  --compaction            /compact emits a structured compaction notice update.
  --compaction-standard   /compact emits ACP compaction_update/summary chunks.
  --continuation          Advertise upstream continuation and handle empty prompts.
  --continuation-unavailable  Advertise continuation but reject empty prompts (-32010).
  --protocol-version <n>  protocolVersion returned by initialize (default 1).
  --agent-name <name>     agentInfo.name (default ${MOCK_AGENT_NAME}).
  --agent-version <ver>   agentInfo.version (default ${MOCK_AGENT_VERSION}).
  --version, -V           Print mock version.
  --help, -h              This help.

Deterministic values: session ids mock-session-1..N; permission request ids
9001..; tool call id mock-tool-1; chunks "Hello " / "from mock ACP agent." / "Done.".
`;

async function runCli(argv) {
  let opts;
  try {
    opts = parseMockArgs(argv);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    process.stdout.write(HELP);
    return;
  }
  if (opts.version) {
    process.stdout.write(`${MOCK_AGENT_VERSION}\n`);
    return;
  }

  let exitScheduled = false;
  const fatal = (code) => {
    if (exitScheduled) return;
    exitScheduled = true;
    // Flush anything already queued on stdout (e.g. the single update in
    // disconnect-on-prompt) before exiting.
    process.stdout.write("", () => process.exit(code));
  };
  const agent = new MockAcpAgent(opts, {
    emit: (message) => {
      process.stdout.write(JSON.stringify(message) + "\n");
    },
    fatal,
  });

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n");
      return;
    }
    agent.handleMessage(msg).catch((err) => {
      const id = msg && msg.id !== undefined ? msg.id : null;
      process.stdout.write(
        JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: `Internal error: ${err?.message ?? err}` } }) + "\n",
      );
    });
  });
  rl.on("close", () => {
    // Parent closed stdin (or exited): stop cleanly. A pending permission or
    // delayed prompt is abandoned.
    if (exitScheduled) return;
    exitScheduled = true;
    process.exit(0);
  });
}

const isDirectRun = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isDirectRun) {
  runCli(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`mock-acp-agent failed: ${err?.stack ?? err}\n`);
    process.exitCode = 1;
  });
}
