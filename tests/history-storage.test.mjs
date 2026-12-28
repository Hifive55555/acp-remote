// Lazy history loading, paginated history and bounded tool payloads.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Controller,
  THOUGHT_BLOCK_LIMIT,
  TOOL_RAW_INPUT_LIMIT,
  TOOL_SUMMARY_LIMIT,
  TOOL_TITLE_LIMIT,
  readConversationLog,
  sanitizeDisplayUpdate,
  sanitizePermissionToolCall,
  serializeConversationLog,
  truncateDisplayText,
} from "../electron/lib/controller.mjs";
import { sanitizeUpdateForClient } from "../host/host.mjs";
import { validateConversationHistoryOptions } from "../electron/lib/ipc-input.mjs";

const HOST_SCRIPT = fileURLToPath(new URL("../host/host.mjs", import.meta.url));

function localProfile() {
  return {
    id: "localhost",
    name: "本机 (localhost)",
    mode: "local",
    alias: "",
    host: "",
    user: "",
    identityFile: "",
  };
}

function baseConversation(id, overrides = {}) {
  const now = new Date().toISOString();
  return {
    id,
    title: id,
    titleSource: "manual",
    createdAt: now,
    updatedAt: now,
    profileId: "localhost",
    hostName: "localhost",
    local: true,
    harnessId: "mock",
    harnessKind: "mock",
    harnessLabel: "Mock",
    filesSide: "A",
    envAllow: "A",
    workspaceLocal: "/tmp/ws",
    workspaceRemote: "/tmp/ws",
    nativeSessionId: null,
    nativeSessions: {},
    agentInfo: null,
    configOptions: [],
    usage: null,
    currentModeId: null,
    pendingPermission: null,
    status: "idle",
    statusText: null,
    error: null,
    lastSyncedAt: null,
    ...overrides,
  };
}

function message(id, text, role = "user") {
  return role === "assistant"
    ? { id, role, blocks: [{ type: "text", text }], at: new Date().toISOString() }
    : { id, role, text, at: new Date().toISOString() };
}

/**
 * Build a stateDir with the given conversations and message logs. Each entry
 * is `{ conv, log? }`; `log` may be an array of messages (written through the
 * normal serializer) or a raw string.
 */
function makeStateDir(entries) {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-remote-history-"));
  const conversationsDir = join(stateDir, "conversations");
  mkdirSync(conversationsDir, { recursive: true });
  for (const { conv, log } of entries) {
    if (log === undefined) continue;
    const file = join(conversationsDir, `${conv.id}.jsonl`);
    if (typeof log === "string") writeFileSync(file, log);
    else writeFileSync(file, serializeConversationLog(conv.id, log));
  }
  const state = {
    version: 3,
    profiles: [localProfile()],
    activeProfileId: "localhost",
    connectedProfileIds: [],
    conversations: entries.map((entry) => entry.conv),
  };
  writeFileSync(join(stateDir, "state.json"), JSON.stringify(state, null, 2));
  return stateDir;
}

function makeController(stateDir) {
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: HOST_SCRIPT,
  });
  controller.load();
  return controller;
}

test("history: load() is lazy, reads only metadata, and loads a conversation on demand", (t) => {
  const entries = [];
  for (let i = 0; i < 5; i += 1) {
    const id = `conv-${i}`;
    entries.push({
      conv: baseConversation(id, { messageCount: 3 }),
      log: [message("m1", "one"), message("m2", "two", "assistant"), message("m3", "three", "assistant")],
    });
  }
  // Legacy metadata without messageCount (written by older builds).
  entries.push({
    conv: baseConversation("legacy"),
    log: [message("l1", "legacy one"), message("l2", "legacy two", "assistant")],
  });
  // A log containing duplicate snapshots proves the lazy read still applies
  // last-snapshot-wins when the conversation is actually opened.
  entries.push({
    conv: baseConversation("dupes", { messageCount: 2 }),
    log:
      JSON.stringify({ type: "header", version: 1, conversationId: "dupes", createdAt: new Date().toISOString() }) +
      "\n" +
      JSON.stringify({ type: "message", message: message("d1", "old") }) +
      "\n" +
      JSON.stringify({ type: "message", message: message("d1", "new") }) +
      "\n" +
      JSON.stringify({ type: "message", message: message("d2", "second", "assistant") }) +
      "\n",
  });
  const stateDir = makeStateDir(entries);
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());

  assert.equal(controller.historyReadCount, 0, "load() must not read any conversation log");
  for (const id of ["conv-0", "conv-1", "dupes"]) {
    assert.equal(controller.isHistoryLoaded(controller.findConversation(id)), false);
  }

  // Renderer snapshots and state emissions never load histories.
  const renderer = controller.getRendererSnapshot();
  assert.equal(controller.historyReadCount, 0);
  for (const id of ["conv-0", "conv-1", "conv-4", "dupes"]) {
    const meta = renderer.conversations.find((c) => c.id === id);
    assert.equal("messages" in meta, false);
    assert.equal(meta.messageCount, meta.id === "dupes" ? 2 : 3);
  }
  const legacyMeta = renderer.conversations.find((c) => c.id === "legacy");
  assert.equal("messages" in legacyMeta, false);
  assert.equal(typeof legacyMeta.messageCount, "undefined", "unknown legacy count is omitted until resolved");
  assert.equal(controller.historyReadCount, 0);

  // First access loads only that conversation.
  const conv = controller.findConversation("conv-2");
  assert.equal(conv.messages.length, 3);
  assert.equal(controller.historyReadCount, 1);
  assert.equal(controller.isHistoryLoaded(conv), true);
  assert.equal(conv.messageCount, 3);
  // Repeated accesses use the cache.
  assert.equal(conv.messages[1].blocks[0].text, "two");
  assert.equal(controller.historyReadCount, 1);

  const dupes = controller.findConversation("dupes");
  assert.deepEqual(
    dupes.messages.map((m) => m.id),
    ["d1", "d2"],
  );
  assert.equal(dupes.messages[0].text, "new", "the latest snapshot wins");
  assert.equal(controller.historyReadCount, 2);

  // Resolving a legacy conversation (no stored count) persists messageCount.
  const full = controller.getConversationMessages("legacy");
  assert.equal(full.ok, true);
  assert.equal(full.totalCount, 2);
  assert.equal(full.hasMore, false);
  assert.equal(full.nextCursor, null);
  controller.flush();
  const saved = JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"));
  const savedLegacy = saved.conversations.find((c) => c.id === "legacy");
  assert.equal(savedLegacy.messageCount, 2);
  assert.equal(savedLegacy.messages, undefined);
  assert.equal(controller.getRendererSnapshot().conversations.find((c) => c.id === "legacy").messageCount, 2);
});

test("history: paginated reads return windows with hasMore/totalCount and do not cache full history", (t) => {
  const messages = [];
  for (let i = 1; i <= 12; i += 1) {
    messages.push(message(`m${i}`, `text-${i}`, i % 2 === 0 ? "assistant" : "user"));
  }
  const conv = baseConversation("paged", { messageCount: messages.length });
  const stateDir = makeStateDir([{ conv, log: messages }]);
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());

  const newest = controller.getConversationMessages("paged", { limit: 5 });
  assert.equal(newest.ok, true, newest.error);
  assert.deepEqual(
    newest.messages.map((m) => m.id),
    ["m8", "m9", "m10", "m11", "m12"],
  );
  assert.equal(newest.totalCount, 12);
  assert.equal(newest.startIndex, 7);
  assert.equal(newest.hasMore, true);
  assert.equal(newest.nextCursor, 7);
  assert.equal(
    controller.isHistoryLoaded(controller.findConversation("paged")),
    false,
    "a windowed read must not keep the whole history resident",
  );
  assert.equal(controller.historyReadCount, 1);

  const older = controller.getConversationMessages("paged", { limit: 5, before: newest.nextCursor });
  assert.deepEqual(
    older.messages.map((m) => m.id),
    ["m3", "m4", "m5", "m6", "m7"],
  );
  assert.equal(older.startIndex, 2);
  assert.equal(older.hasMore, true);
  assert.equal(older.nextCursor, 2);

  const oldest = controller.getConversationMessages("paged", { limit: 5, before: older.nextCursor });
  assert.deepEqual(
    oldest.messages.map((m) => m.id),
    ["m1", "m2"],
  );
  assert.equal(oldest.startIndex, 0);
  assert.equal(oldest.hasMore, false);
  assert.equal(oldest.nextCursor, null);

  for (const bad of [{ limit: 0 }, { limit: 1001 }, { before: 5 }, { limit: 5, before: -1 }]) {
    const result = controller.getConversationMessages("paged", bad);
    assert.equal(result.ok, false, `options ${JSON.stringify(bad)} should be rejected`);
  }
  assert.equal(controller.getConversationMessages("does-not-exist", { limit: 5 }).ok, false);

  // The no-options call keeps the legacy full-history contract and caches it.
  const full = controller.getConversationMessages("paged");
  assert.equal(full.ok, true);
  assert.equal(full.messages.length, 12);
  assert.equal(full.totalCount, 12);
  assert.equal(full.hasMore, false);
  assert.equal(full.nextCursor, null);
  assert.equal(controller.isHistoryLoaded(controller.findConversation("paged")), true);
  const readsAfterFull = controller.historyReadCount;
  controller.getConversationMessages("paged");
  assert.equal(controller.historyReadCount, readsAfterFull, "full history stays cached");
});

test("history: compacting a log keeps the latest snapshot per message and drops duplicates/torn lines", (t) => {
  const conv = baseConversation("compact", { messageCount: 3 });
  const stateDir = makeStateDir([{ conv, log: undefined }]);
  const conversationsDir = join(stateDir, "conversations");
  const file = join(conversationsDir, "compact.jsonl");
  const header = JSON.stringify({
    type: "header",
    version: 1,
    conversationId: "compact",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  const rawLines = [
    header,
    JSON.stringify({ type: "message", message: message("m1", "v1") }),
    JSON.stringify({ type: "message", message: message("m2", "v1", "assistant") }),
    JSON.stringify({ type: "message", message: message("m1", "v2") }),
    JSON.stringify({ type: "message", message: message("m2", "v2", "assistant") }),
    '{"type":"message","message":{"id":"torn"',
    '{"type":"unknown","x":1}',
    JSON.stringify({ type: "message", message: { role: "user" } }),
    JSON.stringify({ type: "message", message: message("m3", "v1", "assistant") }),
  ];
  writeFileSync(file, rawLines.join("\n") + "\n");
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());

  const before = readConversationLog(file);
  assert.deepEqual(
    before.map((m) => m.id),
    ["m1", "m2", "m3"],
  );

  const result = controller.compactConversationLog("compact");
  assert.equal(result.ok, true);
  assert.equal(result.compacted, true);
  assert.equal(result.afterRecords, 3);
  assert.ok(result.beforeRecords > result.afterRecords);
  const lines = readFileSync(file, "utf8").trimEnd().split("\n");
  assert.equal(JSON.parse(lines[0]).type, "header");
  assert.equal(JSON.parse(lines[0]).createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(lines.length, 4, "header + 3 unique messages");
  const after = readConversationLog(file);
  assert.deepEqual(
    after.map((m) => m.id),
    ["m1", "m2", "m3"],
    "first-seen order is preserved",
  );
  assert.equal(after[0].text, "v2");
  assert.equal(after[1].blocks[0].text, "v2");

  // Idempotent: a second compaction changes nothing.
  const contentAfterFirst = readFileSync(file, "utf8");
  const second = controller.compactConversationLog("compact");
  assert.equal(second.ok, true);
  assert.equal(second.compacted, false);
  assert.equal(readFileSync(file, "utf8"), contentAfterFirst);

  // Appending continues to work after compaction.
  const loadedConv = controller.findConversation("compact");
  assert.equal(loadedConv.messages.length, 3);
  controller.persistMessages(loadedConv, [message("m4", "v1")]);
  assert.equal(readConversationLog(file).length, 4);
  assert.equal(JSON.parse(readFileSync(file, "utf8").trimEnd().split("\n").at(-1)).message.id, "m4");

  // Exporting/log-serializing helpers round-trip.
  const serialized = serializeConversationLog("x", [message("a", "1")]);
  assert.equal(serialized.trimEnd().split("\n").length, 2);
  assert.deepEqual(
    readConversationLog(join(conversationsDir, "missing.jsonl")),
    [],
  );
  assert.equal(typeof sanitizeDisplayUpdate, "function");
  assert.equal(typeof truncateDisplayText, "function");
});

test("history: repeated snapshots trigger automatic log compaction", (t) => {
  const conv = baseConversation("auto", { messageCount: 1 });
  const log = [message("m1", "v0")];
  const stateDir = makeStateDir([{ conv, log }]);
  const file = join(stateDir, "conversations", "auto.jsonl");
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());

  const loaded = controller.findConversation("auto");
  assert.equal(loaded.messages.length, 1);
  for (let i = 1; i <= 130; i += 1) {
    loaded.messages[0].text = `v${i}`;
    controller.persistMessages(loaded, [loaded.messages[0]]);
  }
  const lines = readFileSync(file, "utf8").trimEnd().split("\n");
  assert.ok(lines.length < 30, `log should have been compacted, got ${lines.length} lines`);
  assert.equal(readConversationLog(file).length, 1);
  assert.equal(readConversationLog(file)[0].text, "v130", "latest snapshot survives compaction");
  assert.equal(loaded.messageCount, 1);
});

test("history: tool payloads in updates, events, permissions and logs are bounded", (t) => {
  const stateDir = makeStateDir([
    {
      conv: baseConversation("tool", { messageCount: 2, status: "running" }),
      log: [message("u1", "do the thing"), { id: "a1", role: "assistant", blocks: [], at: new Date().toISOString() }],
    },
  ]);
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());
  const conv = controller.findConversation("tool");
  const assistant = conv.messages[1];
  controller.runtime.set("tool", { hostSessionId: "hs", turnId: "t1", running: true, profileId: "localhost" });

  const events = [];
  controller.on("conversation-message", (event) => events.push(event));

  const hugeRaw = { path: "mock.txt", blob: "x".repeat(120_000) };
  const hugeContent = "y".repeat(120_000);
  const hugeTitle = "t".repeat(3000);
  controller.applyUpdate(conv, "t1", {
    sessionUpdate: "tool_call",
    toolCallId: "tc-1",
    title: hugeTitle,
    kind: "execute",
    status: "in_progress",
    rawInput: hugeRaw,
    rawOutput: "o".repeat(120_000),
    content: [{ type: "text", text: hugeContent }],
  });
  controller.flushMessageEvents();

  const tool = assistant.blocks.find((block) => block.type === "tool");
  assert.ok(tool, "tool block created");
  assert.ok(tool.rawInput.length <= TOOL_RAW_INPUT_LIMIT, `rawInput length ${tool.rawInput.length}`);
  assert.match(tool.rawInput, /已截断/);
  assert.ok(tool.title.length <= TOOL_TITLE_LIMIT, `title length ${tool.title.length}`);
  assert.ok(tool.summary.length <= TOOL_SUMMARY_LIMIT, `summary length ${tool.summary.length}`);
  assert.match(tool.summary, /已截断/);

  const toolEvents = events.filter((event) => event.message?.id === "a1");
  assert.ok(toolEvents.length > 0, "the tool update was emitted");
  const eventSize = Buffer.byteLength(JSON.stringify(toolEvents.at(-1)));
  assert.ok(eventSize < 80_000, `message event should stay small, got ${eventSize} bytes`);

  // Oversized thought chunks are bounded too (text/thought caps).
  controller.applyUpdate(conv, "t1", {
    sessionUpdate: "agent_thought_chunk",
    content: { text: "z".repeat(THOUGHT_BLOCK_LIMIT + 5000) },
  });
  const thought = assistant.blocks.find((block) => block.type === "thought");
  assert.ok(thought, "thought block created");
  assert.ok(thought.text.length <= THOUGHT_BLOCK_LIMIT, `thought length ${thought.text.length}`);
  assert.match(thought.text, /已截断/);

  // Persisted log stays bounded as well.
  controller.persistLatestAssistant(conv);
  const logFile = join(stateDir, "conversations", "tool.jsonl");
  const persisted = readConversationLog(logFile).find((m) => m.id === "a1");
  const persistedTool = persisted.blocks.find((block) => block.type === "tool");
  assert.ok(persistedTool.rawInput.length <= TOOL_RAW_INPUT_LIMIT);
  assert.ok(persistedTool.summary.length <= TOOL_SUMMARY_LIMIT);
  assert.ok(readFileSync(logFile).length < 300_000, "the log stays well under a MB");

  // Permission payloads are bounded in both helpers and controller state.
  const permissionToolCall = sanitizePermissionToolCall({
    toolCallId: "p1",
    title: "p".repeat(2000),
    rawInput: { data: "q".repeat(50_000) },
  });
  assert.ok(permissionToolCall.title.length <= TOOL_TITLE_LIMIT);
  assert.ok(permissionToolCall.rawInput.length <= TOOL_RAW_INPUT_LIMIT);
  assert.match(permissionToolCall.rawInput, /已截断/);

  // The pure truncation helper always ends within the requested limit.
  const truncated = truncateDisplayText("a".repeat(1000), 80);
  assert.equal(truncated.length, 80);
  assert.match(truncated, /原文 1000 字符/);
  assert.equal(truncateDisplayText("short", 80), "short");

  // Host-side sanitization bounds tool updates before they cross the channel.
  const hostUpdate = sanitizeUpdateForClient({
    sessionUpdate: "tool_call_update",
    toolCallId: "tc-host",
    title: "h".repeat(2000),
    rawInput: { data: "r".repeat(100_000) },
    content: [{ type: "content", content: { type: "text", text: "c".repeat(100_000) } }],
  });
  assert.ok(hostUpdate.title.length <= TOOL_TITLE_LIMIT);
  assert.ok(hostUpdate.rawInput.length <= TOOL_RAW_INPUT_LIMIT);
  assert.match(hostUpdate.rawInput, /已截断/);
  assert.equal(hostUpdate.content.length, 1);
  assert.ok(hostUpdate.content[0].text.length <= TOOL_SUMMARY_LIMIT);
  assert.match(hostUpdate.content[0].text, /已截断/);
  const unchanged = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hello" } };
  assert.equal(sanitizeUpdateForClient(unchanged), unchanged, "non-tool updates are passed through");
  const imageData = Buffer.from("tiny-reply-image").toString("base64");
  const imageUpdate = {
    sessionUpdate: "agent_message_chunk",
    content: { type: "image", mimeType: "image/png", data: imageData },
  };
  const hostImage = sanitizeUpdateForClient(imageUpdate);
  assert.equal(hostImage.content.type, "image");
  assert.equal(hostImage.content.mimeType, "image/png");
  assert.equal(hostImage.content.data, imageData);
  const displayImage = sanitizeDisplayUpdate(imageUpdate);
  assert.equal(displayImage.content.type, "image");
  assert.equal(displayImage.content.data, imageData);
  const resourceImage = sanitizeDisplayUpdate({
    sessionUpdate: "agent_message_chunk",
    content: {
      type: "resource",
      resource: { uri: "http://example.invalid/image.png", mimeType: "image/png", blob: imageData },
    },
  });
  assert.equal(resourceImage.content.type, "image");
  assert.equal(resourceImage.content.data, imageData);
  const invalidHostImage = sanitizeUpdateForClient({
    sessionUpdate: "agent_message_chunk",
    content: { type: "image", mimeType: "image/svg+xml", data: imageData },
  });
  assert.deepEqual(invalidHostImage.content, { type: "text", text: "" });
  const invalidDisplayImage = sanitizeDisplayUpdate({
    sessionUpdate: "agent_message_chunk",
    content: { type: "image", mimeType: "image/png", data: "not-base64" },
  });
  assert.deepEqual(invalidDisplayImage.content, { type: "text", text: "" });
  assert.ok(
    Buffer.byteLength(JSON.stringify(sanitizeUpdateForClient({ sessionUpdate: "tool_call", rawInput: "u".repeat(50_000) }))) < 20_000,
  );
});

test("history: IPC history options are validated", () => {
  assert.deepEqual(validateConversationHistoryOptions(undefined), {});
  assert.deepEqual(validateConversationHistoryOptions(null), {});
  assert.deepEqual(validateConversationHistoryOptions({ limit: 200 }), { limit: 200 });
  assert.deepEqual(validateConversationHistoryOptions({ limit: 1000, before: 5000 }), { limit: 1000, before: 5000 });
  assert.deepEqual(validateConversationHistoryOptions({ limit: 50, before: 0 }), { limit: 50, before: 0 });
  for (const bad of [
    [],
    "limit=10",
    { limit: 0 },
    { limit: 1001 },
    { limit: 1.5 },
    { limit: "10" },
    { before: 5 },
    { limit: 10, before: -1 },
    { limit: 10, before: 10_000_001 },
    { limit: 10, before: "5" },
  ]) {
    assert.throws(() => validateConversationHistoryOptions(bad), /分页|历史|参数/);
  }
});

test("history: loaded histories are bounded (LRU) and running conversations are never evicted", (t) => {
  const entries = [];
  for (let i = 0; i < 16; i += 1) {
    entries.push({
      conv: baseConversation(`lru-${i}`, { messageCount: 2 }),
      log: [message("m1", `one-${i}`), message("m2", `two-${i}`, "assistant")],
    });
  }
  const stateDir = makeStateDir(entries);
  const controller = makeController(stateDir);
  t.after(() => controller.dispose());
  assert.equal(controller.messageCache.size, 0);

  // Loading each conversation fully fills the bounded cache.
  for (let i = 0; i < 16; i += 1) {
    assert.equal(controller.findConversation(`lru-${i}`).messages.length, 2);
  }
  assert.ok(controller.messageCache.size <= 12, `cache size ${controller.messageCache.size}`);
  assert.equal(controller.isHistoryLoaded(controller.findConversation("lru-0")), false, "oldest idle history was evicted");
  assert.equal(controller.isHistoryLoaded(controller.findConversation("lru-15")), true);

  // The evicted conversation reloads transparently from its log.
  const reloaded = controller.findConversation("lru-0");
  assert.equal(reloaded.messages[1].blocks[0].text, "two-0");
  assert.equal(controller.isHistoryLoaded(reloaded), true);

  // A running conversation stays pinned in the cache while others churn.
  assert.equal(controller.findConversation("lru-1").messages.length, 2);
  controller.findConversation("lru-1").status = "running";
  controller.runtime.set("lru-1", { hostSessionId: "hs", turnId: "t", running: true, profileId: "localhost" });
  for (let round = 0; round < 3; round += 1) {
    for (const conv of controller.state.conversations) {
      if (conv.id !== "lru-1") conv.messages;
    }
  }
  assert.equal(controller.isHistoryLoaded(controller.findConversation("lru-1")), true, "running history kept");

  // getSnapshot keeps the legacy full-history contract by loading on demand.
  const full = controller.getSnapshot();
  assert.equal(full.conversations.length, 16);
  for (const conv of full.conversations) assert.equal(conv.messages.length, 2);
  assert.equal(controller.historyReadCount > 0, true);
});
