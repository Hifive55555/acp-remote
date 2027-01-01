import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, rmSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Controller, readConversationLog, serializeConversationLog } from "../electron/lib/controller.mjs";
import { applyDelta, trimCache } from "../src/lib/message-cache.ts";
import { cleanupDir, waitForChildExit } from "./helpers.mjs";

function fixture(t, conversations = [], raw = null) {
  const root = mkdtempSync(join(tmpdir(), "acp-history-perf-"));
  const statePath = join(root, "state.json");
  writeFileSync(statePath, raw ?? JSON.stringify({ version: 3, conversations, profiles: [], connectedProfileIds: [] }));
  const c = new Controller({ statePath, hostScriptPath: "host/host.mjs" });
  t.after(async () => {
    const hostExit = waitForChildExit(c.pluginManager.child);
    c.dispose();
    await hostExit;
    await cleanupDir(root);
  });
  c.load();
  return c;
}

const msg = (id, text = "hello") => ({ id, text, role: "user" });
const conv = id => ({ id, status: "idle", profileId: "localhost", local: true, messageCount: 1 });

test("unreadable state is never silently overwritten and valid backups can recover", t => {
  const broken = fixture(t, [], "{bad");
  broken.flush();
  assert.ok(broken.getRendererSnapshot().loadError);
  assert.equal(readFileSync(broken.statePath, "utf8"), "{bad");
  const c = fixture(t, [conv("a")]);
  c.flush();
  writeFileSync(c.statePath, "{bad");
  const fresh = new Controller({ statePath: c.statePath, hostScriptPath: "host/host.mjs" });
  fresh.load();
  assert.ok(fresh.findConversation("a"));
  assert.ok(fresh.getRendererSnapshot().loadError);
  fresh.dispose();
});

test("a torn tail does not swallow the next record, unreadable logs cannot be compacted", t => {
  const c = fixture(t, [conv("x")]);
  mkdirSync(c.conversationsDir, { recursive: true });
  const path = c.conversationLogPath("x");
  writeFileSync(path, serializeConversationLog("x", [msg("1")]) + '{"type":"mes');
  c.pushSystemMessage(c.findConversation("x"), "new");
  assert.deepEqual(readConversationLog(path).map(m => m.text), ["hello", "new"]);
  renameSync(path, path + ".original");
  mkdirSync(path);
  assert.equal(c.compactConversationLog("x").ok, false);
  assert.equal(c.getConversationMessages("x").messages.length, 2);
});

test("failed writes survive cache pressure, retry on flush and clear the warning", t => {
  const c = fixture(t, [conv("x")]);
  const x = c.findConversation("x");
  void x.messages;
  rmSync(c.conversationsDir, { recursive: true, force: true });
  writeFileSync(c.conversationsDir, "blocked");
  c.pushSystemMessage(x, "unsaved");
  assert.ok(c.getRendererSnapshot().loadError);
  for (let i = 0; i < 30; i++) c.setConversationHistory(conv(String(i)), []);
  assert.ok(c.isHistoryLoaded(x));
  rmSync(c.conversationsDir);
  c.flush();
  assert.equal(c.getRendererSnapshot().loadError, null);
  assert.equal(readConversationLog(c.conversationLogPath("x"))[0].text, "unsaved");
});

test("indexed paging reuses byte offsets, preserves latest snapshots and rebuilds stale indexes", t => {
  const c = fixture(t, [conv("x")]);
  const path = c.conversationLogPath("x");
  mkdirSync(c.conversationsDir, { recursive: true });
  writeFileSync(path, serializeConversationLog("x", [msg("A"), msg("B", "文本🌍".repeat(30000)), msg("A", "最新")]));
  const page = before => c.getConversationMessages("x", { limit: 1, before });
  assert.equal(page().messages[0].id, "B");
  assert.equal(page(1).messages[0].text, "最新");
  assert.equal(c.historyReadCount, 1);
  assert.equal(c.messageCache.size, 0);
  writeFileSync(path + ".idx", "bad");
  assert.equal(page(1).messages[0].text, "最新");
  appendFileSync(path, JSON.stringify({ type: "message", message: msg("C") }) + "\n");
  assert.equal(page().messages[0].id, "C");
  assert.equal(c.historyReadCount, 3);
});

test("large unique logs append without repeated scans and plugin listing stays lazy", async t => {
  const c = fixture(t, Array.from({ length: 30 }, (_, i) => conv(String(i))));
  const x = c.findConversation("0");
  c.writeConversationLog(x, [msg("large", "x".repeat(9 * 1024 * 1024))]);
  await c.handlePluginCall("test", "conversations.list", {});
  assert.equal(c.historyReadCount, 0);
  for (let i = 0; i < 3; i++) c.pushSystemMessage(x, String(i));
  assert.equal(c.historyReadCount, 1);
  assert.equal(c.history.readPage(x.id, 1).messages[0].text, "2");
  assert.equal(c.historyReadCount, 1);
});

test("streamed text coalesces into one delta without global state or redundant writes", t => {
  const c = fixture(t, [conv("x")]);
  const x = c.findConversation("x");
  x.status = "running";
  const assistant = { id: "a", role: "assistant", blocks: [{ type: "text", text: "start" }] };
  x.messages = [assistant];
  const initial = structuredClone(x.messages);
  c.runtime.set("x", { turnId: "t", running: true });
  const events = [];
  c.on("conversation-message", e => events.push(e));
  c.emitState = c.save = () => assert.fail("no state broadcast or metadata write on tokens");
  for (const text of [" one", " two"]) {
    c.applyUpdate(x, "t", { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  }
  c.flushMessageEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].delta.text, " one two");
  assert.equal(events[0].message, undefined);
  assert.deepEqual(applyDelta(initial, events[0].delta, 0), x.messages);
  assert.equal(applyDelta(initial, events[0].delta, 1), null);
  delete c.save;
  delete c.emitState;
  c.persistLatestAssistant(x);
  c.flushMessageEvents();
  assert.deepEqual(events.at(-1).message, assistant);
});

test("migration and renderer caches enforce capacity while retaining the selected page", t => {
  const c = fixture(t, Array.from({ length: 30 }, (_, i) => ({ ...conv(String(i)), messages: [msg("a")] })));
  assert.ok(c.messageCache.size <= 12);
  assert.ok(c.persistedMessages.size <= 12);
  const cache = { messages: { x: [msg("a")], y: [msg("b")], z: [msg("c")] },
    loaded: { x: true, y: true, z: true }, hasMore: {}, totalCount: {}, nextCursor: {} };
  const recent = trimCache(cache, "x", new Map([["y", 2], ["z", 1]]), 1);
  assert.deepEqual(Object.keys(recent.loaded), ["x", "y"]);
  assert.deepEqual(Object.keys(trimCache(recent, "x", new Map(), 5, 1).messages), ["x"]);
});

test("replacing an imported page invalidates same-count renderer history", async t => {
  const c = fixture(t);
  const profile = c.state.profiles[0];
  const harnesses = [{ id: "mock", kind: "mock", name: "Mock", available: true }];
  c.connections.set(profile.id, { profile, status: "online", info: { harnesses }, agent: {} });
  const sync = text => c.syncPluginConversations("demo", { profileId: profile.id, harnessId: "mock",
    workspace: c.stateDir, sessions: [{ nativeSessionId: "n", replaceMessages: true, messages: [msg("1", text)] }] });
  const before = await sync("before");
  assert.ok(before.ok, before.error);
  const id = before.conversations[0].conversationId;
  const events = [];
  c.on("conversation-message", e => events.push(e));
  const revision = c.messageRevision(id);
  assert.ok((await sync("after")).ok);
  assert.ok(c.messageRevision(id) > revision);
  assert.equal(events.at(-1).invalidate, true);
  assert.equal(c.getConversationMessages(id, { limit: 1 }).messages[0].text, "after");
  c.connections.clear();
});

test("cancelled replies stay ahead of the stop notice after reopening", async t => {
  const c = fixture(t, [conv("x")]);
  const x = c.findConversation("x");
  x.messages.push(msg("user"), { id: "reply", role: "assistant", blocks: [{ type: "text", text: "partial" }] });
  c.persistMessages(x, [x.messages[0]]);
  c.runtime.set(x.id, { turnId: "t", running: true });
  await c.runTurn(x.id, "t", Promise.resolve({ stopReason: "cancelled" }), c.state.profiles[0], {});
  assert.deepEqual(readConversationLog(c.conversationLogPath(x.id)).map(m => m.role), ["user", "assistant", "system"]);
});

test("same-length external replacement followed by append cannot revive stale offsets", t => {
  const c = fixture(t, [conv("x")]);
  const x = c.findConversation("x");
  const path = c.conversationLogPath("x");
  c.writeConversationLog(x, [msg("old")]);
  const page = () => c.history.readPage("x", 2);
  assert.equal(page().messages[0].id, "old");
  const cached = c.history.index.last;
  assert.ok(cached);
  page();
  assert.equal(c.history.index.last, cached);
  writeFileSync(path + ".replacement", serializeConversationLog("x", [msg("new")]));
  renameSync(path + ".replacement", path);
  c.pushSystemMessage(x, "next");
  assert.equal(page().messages[0].id, "new");
  assert.equal(page().messages[1].text, "next");
  c.history.remove("x");
  assert.equal(c.history.index.last, null);
  assert.throws(() => readFileSync(path + ".idx"), { code: "ENOENT" });
});

test("peer streaming publishes the running transition once", t => {
  const c = fixture(t);
  const id = "peer:peer-1:conv-1";
  c.sharedConversations.set(id, { id, status: "idle", messages: [{ id: "m", role: "assistant", blocks: [] }] });
  let states = 0;
  c.emitState = () => states++;
  for (const text of ["hello", " there"]) {
    c.onPeerEvent({
      peerId: "peer-1", method: "session.event",
      params: { conversationId: "conv-1", turnId: "t",
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
    });
  }
  assert.equal(states, 1);
  assert.equal(c.sharedConversations.get(id).messages[0].blocks[0].text, "hello there");
  delete c.emitState;
});

test("a single unwritable conversation does not block other queued appends", t => {
  const c = fixture(t, [conv("a"), conv("b")]);
  mkdirSync(c.conversationsDir, { recursive: true });
  for (const id of ["a", "b"]) {
    const conversation = c.findConversation(id);
    void conversation.messages;
    mkdirSync(c.conversationLogPath(id));
    c.pushSystemMessage(conversation, id);
  }
  assert.equal(c.history.pending.size, 2);
  rmSync(c.conversationLogPath("b"), { recursive: true });
  c.flush();
  assert.deepEqual([...c.history.pending.keys()], ["a"]);
  assert.equal(readConversationLog(c.conversationLogPath("b"))[0].text, "b");
  rmSync(c.conversationLogPath("a"), { recursive: true });
  c.flush();
  assert.equal(c.history.pending.size, 0);
});
