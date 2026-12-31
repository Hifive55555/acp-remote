// Peer robustness tests: frame limits/splitter, bounded history, discovery
// signature/limits, server-side authorization, broadcaster filtering,
// connection-close state handling, unauthenticated socket shutdown, pairing
// code lockout and corrupt state backup.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer as createNetServer, connect as netConnect } from "node:net";
import { mkdtempSync, writeFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freeUdpPort } from "./helpers.mjs";
import {
  PEER_MAX_FRAME_BYTES,
  PEER_MAX_MESSAGE_BYTES,
  assertMessageSize,
  createLineSplitter,
  encodeFrame,
  encryptJson,
  generateIdentity,
} from "../electron/lib/peer/peer-protocol.mjs";
import {
  encodeAnnounce,
  parseDiscovery,
  scanPeers,
  verifyAnnounceSignature,
  PeerResponder,
} from "../electron/lib/peer/peer-discovery.mjs";
import { PeerStore } from "../electron/lib/peer/peer-store.mjs";
import { PeerServer } from "../electron/lib/peer/peer-gateway.mjs";
import { PeerClient } from "../electron/lib/peer/peer-client.mjs";
import { boundConversationHistory, peerMethods } from "../electron/lib/peer/peer-controller.mjs";

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test("peer frame limits: splitter splits lines before applying the limit", () => {
  // Many small frames in one chunk whose combined size exceeds the limit must
  // all be delivered (the limit is per line, not per chunk).
  const lines = [];
  const split = createLineSplitter((line) => lines.push(line), { maxFrameBytes: 100 });
  let chunk = "";
  for (let i = 0; i < 20; i++) chunk += JSON.stringify({ i }) + "\n";
  assert.ok(Buffer.byteLength(chunk) > 100);
  split(chunk);
  assert.equal(lines.length, 20);
  assert.ok(lines.every((line) => line !== null));

  // A single unterminated oversized line is reported as soon as the buffered
  // prefix exceeds the limit.
  const oversize = [];
  const split2 = createLineSplitter((line) => oversize.push(line), { maxFrameBytes: 50 });
  split2("x".repeat(40));
  assert.deepEqual(oversize, []);
  split2("x".repeat(20));
  assert.deepEqual(oversize, [null]);

  // Lines split across chunks are reassembled; a chunk with several lines is
  // handled after the first one.
  const out = [];
  const split3 = createLineSplitter((line) => out.push(line));
  split3('{"a"');
  split3(':1}\n{"b":2}\n');
  assert.deepEqual(out, ['{"a":1}', '{"b":2}']);

  // encodeFrame/encryptJson refuse oversized messages explicitly.
  assert.throws(
    () => encodeFrame({ t: "x", pad: "a".repeat(PEER_MAX_FRAME_BYTES + 10) }),
    (error) => error.code === "ETOOBIG",
  );
  assert.throws(
    () => assertMessageSize({ pad: "a".repeat(PEER_MAX_MESSAGE_BYTES + 10) }, { encrypted: true }),
    (error) => error.code === "ETOOBIG",
  );
  assert.throws(
    () =>
      encryptJson(
        Buffer.alloc(32),
        { pad: "a".repeat(PEER_MAX_MESSAGE_BYTES + 10) },
        { seq: 1, dir: "c2s" },
      ),
    (error) => error.code === "ETOOBIG",
  );
});

test("peer history bound: keeps the newest messages within the byte budget", () => {
  const messages = [
    { id: "1", role: "user", text: "a".repeat(100) },
    { id: "2", role: "assistant", text: "b".repeat(100) },
    { id: "3", role: "user", text: "c".repeat(100) },
  ];
  const sizes = messages.map((m) => Buffer.byteLength(JSON.stringify(m), "utf8"));
  const twoNewest = sizes[2] + sizes[1];

  const two = boundConversationHistory(messages, twoNewest);
  assert.deepEqual(two.messages.map((m) => m.id), ["2", "3"]);
  assert.equal(two.truncated, true);

  const all = boundConversationHistory(messages, twoNewest + sizes[0]);
  assert.equal(all.messages.length, 3);
  assert.equal(all.truncated, false);

  const newestOnly = boundConversationHistory(messages, 10);
  assert.deepEqual(newestOnly.messages.map((m) => m.id), ["3"]);
  assert.equal(newestOnly.truncated, true);

  const empty = boundConversationHistory([], 100);
  assert.deepEqual(empty, { messages: [], truncated: false });
});

function makeSharedMirror() {
  const requests = [];
  const fake = {
    ...peerMethods,
    peerStore: { getPeer: () => ({ name: "Owner" }) },
    peerClient: {
      isConnected: () => true,
      request() {
        const { promise, resolve } = Promise.withResolvers();
        requests.push(resolve);
        return promise;
      },
    },
    sharedConversations: new Map(),
    runtime: new Map(),
    peerActionQueues: new Map(),
    peerActionFlushes: new Set(),
    peerOperationResults: new Map(),
    emitConversationMessages: () => {},
    emitConversationMessagesReset: () => {},
    emitState: () => {},
  };
  const id = "peer:peer-1:conv-1";
  const catalog = (conversation) => fake.applyPeerCatalog("peer-1", {
    shareMode: "continue",
    conversations: [{ id: "conv-1", ...conversation }],
  });
  return { fake, requests, id, catalog };
}

test("peer mirror uses user message activity even when history contains later assistant output", async () => {
  const { fake, requests, id, catalog } = makeSharedMirror();
  const userAt = "2026-01-01T00:10:00.000Z";
  const outputAt = "2026-01-01T00:20:00.000Z";
  const initial = catalog({ updatedAt: outputAt });
  const messages = [{ role: "user", at: userAt }, { role: "assistant", at: outputAt }];
  requests.shift()({ messages });
  await initial;
  assert.equal(fake.sharedConversations.get(id).lastUserMessageAt, userAt);

  const newUserAt = "2026-01-01T00:30:00.000Z";
  fake.onPeerEvent({
    peerId: "peer-1",
    method: "conversation.changed",
    params: { conversationId: "conv-1", lastUserMessageAt: newUserAt },
  });
  assert.equal(fake.sharedConversations.get(id).lastUserMessageAt, newUserAt);
  const staleRefresh = requests.shift();
  const staleCatalog = catalog({ lastUserMessageAt: userAt, updatedAt: outputAt });
  requests.shift()({ conversation: { lastUserMessageAt: userAt }, messages });
  staleRefresh({ conversation: { lastUserMessageAt: userAt }, messages });
  await staleCatalog;
  assert.equal(fake.sharedConversations.get(id).lastUserMessageAt, newUserAt);

  // A legacy peer can start streaming before its history reply arrives. The
  // user timestamp still advances while the live messages stay untouched.
  const conv = fake.sharedConversations.get(id);
  fake.runtime.set(id, { running: true });
  const refresh = fake.refreshSharedConversation("peer-1", "conv-1");
  const legacyUserAt = "2026-01-01T00:40:00.000Z";
  requests.shift()({ messages: [{ role: "user", at: legacyUserAt }] });
  await refresh;
  assert.equal(conv.lastUserMessageAt, legacyUserAt);
  assert.equal(conv.messages, messages);
});

test("lazy mirror replays running history after reconnect instead of attaching only", async () => {
  const { fake, id } = makeSharedMirror();
  const connection = {};
  const calls = [];
  fake.peerLazyHistory = true;
  fake.peerHistoryLoaded = new Map([[id, "old-revision"]]);
  fake.peerClient.connection = () => connection;
  fake.peerClient.request = async (_peerId, method, params) => {
    calls.push({ method, params });
    return {
      conversation: { id: "conv-1", running: true, status: "running", messageCount: 2 },
      messages: [
        { id: "user-1", role: "user", text: "hello", at: "2026-01-01T00:00:00.000Z" },
        { id: "assistant-1", role: "assistant", blocks: [{ type: "text", text: "caught up" }] },
      ],
      truncated: false,
    };
  };
  await fake.applyPeerCatalog(
    "peer-1",
    {
      shareMode: "continue",
      conversations: [{ id: "conv-1", running: true, status: "running", messageCount: 2 }],
    },
    null,
    connection,
  );
  assert.deepEqual(calls.map((call) => call.method), ["conversation.history"]);
  assert.deepEqual(fake.sharedConversations.get(id).messages.map((message) => message.id), ["user-1", "assistant-1"]);

  // The first catalog seen by Android may arrive before it has opened the
  // conversation, so there is no lazy-history marker yet. An active turn must
  // still be replayed in that case.
  fake.peerHistoryLoaded.clear();
  calls.length = 0;
  await fake.applyPeerCatalog(
    "peer-1",
    { shareMode: "continue", conversations: [{ id: "conv-1", running: true, status: "running" }] },
    null,
    connection,
  );
  assert.deepEqual(calls.map((call) => call.method), ["conversation.history"]);
});

test("history replay merges a live chunk that arrived before the response", async () => {
  const { fake, id } = makeSharedMirror();
  const connection = {};
  const history = Promise.withResolvers();
  fake.peerLazyHistory = true;
  fake.peerHistoryLoaded = new Map();
  fake.peerClient.connection = () => connection;
  fake.peerClient.request = async () => history.promise;
  const syncing = fake.applyPeerCatalog(
    "peer-1",
    { shareMode: "continue", conversations: [{ id: "conv-1", running: true, status: "running" }] },
    null,
    connection,
  );
  const live = fake.sharedConversations.get(id);
  live.messages = [
    { id: "user-1", role: "user", text: "hello" },
    { id: "assistant-1", role: "assistant", blocks: [{ type: "thought", text: "live chunk" }] },
  ];
  fake.runtime.set(id, { running: true });
  history.resolve({
    messages: [
      { id: "user-1", role: "user", text: "hello" },
      { id: "assistant-1", role: "assistant", blocks: [] },
    ],
  });
  await syncing;
  assert.equal(live.messages[1].blocks[0].text, "live chunk");
});

test("peer mirror advances user activity immediately when sending a shared prompt", async () => {
  const { fake, id } = makeSharedMirror();
  const conv = { id, shared: { mode: "continue" }, messages: [] };
  fake.sharedConversations.set(id, conv);
  fake.runSharedTurn = async () => {};
  assert.equal((await fake.sendSharedPrompt(id, "hello")).ok, true);
  assert.equal(conv.lastUserMessageAt, conv.messages[0].at);
});

test("lazy mirror catches up an active session when Android joins after thinking starts", async () => {
  const { fake, id } = makeSharedMirror();
  const connection = {};
  const calls = [];
  fake.peerLazyHistory = true;
  fake.peerHistoryLoaded = new Map();
  fake.peerClient.connection = () => connection;
  fake.peerClient.request = async (_peerId, method) => {
    calls.push(method);
    return {
      conversation: { id: "conv-1", running: true, status: "running", messageCount: 2 },
      messages: [
        { id: "user-1", role: "user", text: "hello" },
        { id: "assistant-1", role: "assistant", blocks: [{ type: "text", text: "already generated" }] },
      ],
    };
  };

  await fake.applyPeerCatalog(
    "peer-1",
    { shareMode: "continue", conversations: [{ id: "conv-1", running: true, status: "running" }] },
    null,
    connection,
  );

  assert.deepEqual(calls, ["conversation.history"]);
  assert.equal(fake.sharedConversations.get(id).messages[1].blocks[0].text, "already generated");
});

test("shared prompts queue offline and replay exactly once after reconnect", async () => {
  const { fake, id } = makeSharedMirror();
  const calls = [];
  let connected = false;
  const conv = { id, shared: { mode: "continue" }, messages: [] };
  fake.sharedConversations.set(id, conv);
  fake.peerActionQueues = new Map();
  fake.peerActionFlushes = new Set();
  fake.peerClient.isConnected = () => connected;
  fake.peerClient.request = async (_peerId, method, params) => {
    calls.push({ method, params });
    return { stopReason: null };
  };
  fake.refreshSharedConversation = async () => {};

  const queued = await fake.sendSharedPrompt(id, "offline prompt");
  assert.equal(queued.ok, true);
  assert.equal(queued.queued, true);
  assert.equal(conv.status, "disconnected");
  const pending = fake.peerActionQueues.get(id);
  assert.equal(pending.length, 1);
  assert.match(pending[0].opId, /^[0-9a-f-]{36}$/);
  const opId = pending[0].opId;

  const duplicate = await fake.sendSharedPrompt(id, "second offline prompt");
  assert.equal(duplicate.ok, false, "one pending prompt keeps the conversation mutually exclusive");
  assert.equal(fake.peerActionQueues.get(id).length, 1);

  connected = true;
  await fake.flushPeerActions("peer-1");
  assert.equal(fake.peerActionQueues.has(id), false);
  assert.equal(conv.status, "idle");
  assert.deepEqual(calls.map(({ method }) => method), ["session.prompt"]);
  assert.equal(calls[0].params.opId, opId, "replay keeps the original operation id");

  // A second flush must not duplicate the already acknowledged operation.
  await fake.flushPeerActions("peer-1");
  assert.equal(calls.length, 1);
});

test("offline replay removes a conflicting operation and reports a local conflict", async () => {
  const { fake, id } = makeSharedMirror();
  let connected = false;
  const conv = { id, shared: { mode: "continue" }, messages: [] };
  fake.sharedConversations.set(id, conv);
  fake.peerActionQueues = new Map();
  fake.peerActionFlushes = new Set();
  fake.peerClient.isConnected = () => connected;
  fake.peerClient.request = async () => {
    const error = new Error("concurrent turn");
    error.code = "ECONFLICT";
    throw error;
  };
  fake.refreshSharedConversation = async () => {};

  const queued = await fake.sendSharedPrompt(id, "stale prompt");
  assert.equal(queued.queued, true);
  connected = true;
  await fake.flushPeerActions("peer-1");

  assert.equal(fake.peerActionQueues.has(id), false, "conflicting actions do not replay forever");
  assert.equal(conv.status, "error");
  assert.match(String(conv.error), /冲突|conflict/i);
  assert.equal(conv.messages.length, 0, "a rejected optimistic prompt is removed from the mirror");
});

test("owner deduplicates a replayed operation by its stable operation id", async () => {
  const { fake } = makeSharedMirror();
  fake.peerOperationResults = new Map();
  let executions = 0;
  fake.peerSessionPromptOnce = async () => {
    executions += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { turnId: "turn-1" };
  };

  const first = fake.peerSessionPrompt({ conversationId: "conv-1", opId: "op-1" }, { peerId: "peer-1" });
  const second = fake.peerSessionPrompt({ conversationId: "conv-1", opId: "op-1" }, { peerId: "peer-1" });
  assert.deepEqual(await first, { turnId: "turn-1" });
  assert.deepEqual(await second, { turnId: "turn-1" });
  assert.equal(executions, 1);
});

test("peer discovery: announce signature verification and expiry clamp", () => {
  const identity = generateIdentity({ name: "Signer" });
  const now = Date.now();
  const signed = parseDiscovery(
    encodeAnnounce({
      peerId: identity.peerId,
      name: "Signer",
      hostname: "host",
      platform: "linux",
      port: 45872,
      nonce: "n-1",
      expiresAt: now + 60 * 60 * 1000,
      identityPriv: identity.identityPriv,
    }),
  );
  assert.ok(signed.expiresAt <= now + 16000, "far-future expiry is clamped");
  assert.equal(verifyAnnounceSignature(signed, identity.identityPub), true);
  assert.equal(verifyAnnounceSignature({ ...signed, nonce: "n-1", port: 1 }, identity.identityPub), false);
  assert.equal(verifyAnnounceSignature(signed, generateIdentity().identityPub), false);

  const unsigned = parseDiscovery(
    encodeAnnounce({ peerId: "p_abc", port: 45872, nonce: "n-2", expiresAt: now + 1000 }),
  );
  assert.equal(verifyAnnounceSignature(unsigned, identity.identityPub), false);

  // Malformed fields are rejected rather than blindly mirrored.
  assert.equal(parseDiscovery(JSON.stringify({ t: "probe", v: 1, nonce: "x".repeat(500) })), null);
  assert.equal(
    parseDiscovery(JSON.stringify({ t: "announce", v: 1, peerId: "p", port: 1, nonce: 5 })),
    null,
  );
});

test("peer responder: per-source probe rate limiting", () => {
  const responder = new PeerResponder({
    peerId: "p_r",
    name: "R",
    hostname: "h",
    platform: "linux",
    tcpPort: 45872,
    discoveryPort: 45871,
    maxProbesPerSecond: 1,
    maxProbeBurst: 2,
  });
  const now = Date.now();
  assert.equal(responder.allowProbe("192.168.1.10", now), true);
  assert.equal(responder.allowProbe("192.168.1.10", now), true);
  assert.equal(responder.allowProbe("192.168.1.10", now), false);
  assert.equal(responder.allowProbe("192.168.1.11", now), true, "other sources have their own bucket");
  assert.equal(responder.allowProbe("192.168.1.10", now + 1500), true, "tokens refill over time");
});

test("peer discovery: signed announce survives a loopback scan and verifies", { timeout: 15000 }, async () => {
  const identity = generateIdentity({ name: "Signed Peer" });
  const discoveryPort = await freeUdpPort();
  const responder = new PeerResponder({
    peerId: identity.peerId,
    name: "Signed Peer",
    hostname: "loop",
    platform: "linux",
    tcpPort: 45872,
    discoveryPort,
    identityPriv: identity.identityPriv,
  });
  assert.equal(await responder.start(), true);
  try {
    const found = await scanPeers({
      selfPeerId: "p_scanner",
      targets: ["127.0.0.1"],
      discoveryPort,
      timeoutMs: 2000,
    });
    assert.equal(found.length, 1);
    assert.equal(verifyAnnounceSignature(found[0], identity.identityPub), true);
    assert.equal(verifyAnnounceSignature(found[0], generateIdentity().identityPub), false);
  } finally {
    responder.stop();
  }
});

test("peer server: stopping destroys unauthenticated connections", { timeout: 15000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-peer-robust-stop-"));
  const store = new PeerStore({ stateDir: dir }).load();
  const port = await freePort();
  store.setSettings({ enabled: true, port });
  const server = new PeerServer({ store, handlers: {}, log: () => {} });
  t.after(() => server.stop().catch(() => {}));
  await server.start();
  assert.equal(server.boundPort, port);

  const socket = netConnect({ host: "127.0.0.1", port });
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const closed = new Promise((resolve) => socket.once("close", resolve));
  const started = Date.now();
  await server.stop();
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1500, `stop() should not block on an idle pre-auth socket (took ${elapsed}ms)`);
  await closed;
});

test("peer server: an occupied preferred port falls back without overwriting settings.port", { timeout: 15000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "acp-peer-robust-port-"));
  const store = new PeerStore({ stateDir: dir }).load();
  // Match the peer listener's address. Windows can bind a wildcard address
  // even when a loopback-only listener already owns the same port.
  const blocker = createNetServer();
  await new Promise((resolve, reject) => {
    blocker.once("error", reject);
    blocker.listen(0, "0.0.0.0", resolve);
  });
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  const occupied = blocker.address().port;
  store.setSettings({ enabled: true, port: occupied });
  const server = new PeerServer({ store, handlers: {}, log: () => {} });
  t.after(() => server.stop().catch(() => {}));
  const started = await server.start();
  assert.notEqual(started.port, occupied, "falls back to another port");
  assert.equal(store.settings.port, occupied, "the user's preferred port is not overwritten");
});

test("peer server: too many wrong pairing codes invalidate the pairing request", { timeout: 30000 }, async (t) => {
  const serverDir = mkdtempSync(join(tmpdir(), "acp-peer-robust-pair-s-"));
  const clientDir = mkdtempSync(join(tmpdir(), "acp-peer-robust-pair-c-"));
  const serverStore = new PeerStore({ stateDir: serverDir }).load();
  const clientStore = new PeerStore({ stateDir: clientDir }).load();
  const port = await freePort();
  serverStore.setSettings({ enabled: true, port, shareMode: "continue" });
  const server = new PeerServer({ store: serverStore, handlers: {}, log: () => {} });
  const client = new PeerClient({ store: clientStore, log: () => {} });
  t.after(() => {
    client.stop();
    return server.stop().catch(() => {});
  });
  await server.start();

  const begin = await client.beginPair({ address: "127.0.0.1", port });
  const pending = server.pendingIncoming().find((p) => p.pairingId === begin.pairingId);
  assert.ok(pending, "server sees the pairing request");
  assert.equal(server.approvePairing(pending.pairingId).ok, true);
  const wrong = pending.code === "000000" ? "111111" : "000000";
  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      client.confirmPair({ pairingId: begin.pairingId, code: wrong }),
      (error) => /配对/.test(String(error.message)),
    );
  }
  assert.equal(server.pendingIncoming().length, 0, "the pairing request is gone after too many wrong codes");
  assert.equal(client.pendingPairings().length, 0);
});

test("peer server: retries from one device replace the older pending pairing", { timeout: 30000 }, async (t) => {
  const serverDir = mkdtempSync(join(tmpdir(), "acp-peer-robust-dedupe-s-"));
  const clientDir = mkdtempSync(join(tmpdir(), "acp-peer-robust-dedupe-c-"));
  const serverStore = new PeerStore({ stateDir: serverDir }).load();
  const clientStore = new PeerStore({ stateDir: clientDir }).load();
  const port = await freePort();
  serverStore.setSettings({ enabled: true, port, shareMode: "continue" });
  const server = new PeerServer({ store: serverStore, handlers: {}, log: () => {} });
  const client = new PeerClient({ store: clientStore, log: () => {} });
  t.after(() => {
    client.stop();
    return server.stop().catch(() => {});
  });
  await server.start();

  const first = await client.beginPair({ address: "127.0.0.1", port });
  const second = await client.beginPair({ address: "127.0.0.1", port });
  const pending = server.pendingIncoming();
  assert.equal(pending.length, 1, "one device has one pending pairing request");
  assert.equal(pending[0].peerId, clientStore.identity.peerId);
  assert.equal(pending[0].deviceId, clientStore.identity.peerId);
  assert.equal(pending[0].pairingId, second.pairingId);
  assert.notEqual(first.pairingId, second.pairingId);
});

function makePeerController(shareMode = "continue", approve = "peer") {
  const conv = { id: "conv-1", title: "T", filesSide: "A", workspaceLocal: "/tmp/ws", messages: [] };
  const calls = { prompt: 0, permission: 0, cancel: 0, option: 0 };
  const fake = Object.assign({}, peerMethods, {
    peerStore: {
      settings: { shareMode },
      getPeer: () => ({ id: "peer-1", approve }),
    },
    peerAttachments: new Map(),
    peerLog: () => {},
    findConversation: (id) => (id === conv.id ? conv : null),
    peerConversationSummary: (c) => ({ id: c.id, title: c.title }),
    sendPrompt: async () => {
      calls.prompt += 1;
      return { ok: true, turnId: "t-1" };
    },
    waitForTurn: async () => ({ stopReason: "end_turn" }),
    cancelTurn: async () => {
      calls.cancel += 1;
      return { ok: true };
    },
    replyPermission: async () => {
      calls.permission += 1;
      return { ok: true };
    },
    setOption: async () => {
      calls.option += 1;
      return { ok: true };
    },
  });
  return { fake, conv, calls };
}

test("peer server authorization: read-only shares reject writes and approval", async () => {
  const { fake, calls } = makePeerController("read", "peer");
  const ctx = { peerId: "peer-1" };
  await assert.rejects(
    fake.peerSessionPermissionReply({ conversationId: "conv-1", requestId: "r1", optionId: "allow_once" }, ctx),
    (error) => error.code === "EPERM" && /只读/.test(error.message),
  );
  await assert.rejects(
    fake.peerSessionPrompt({ conversationId: "conv-1", text: "hi" }, ctx),
    (error) => error.code === "EPERM" && /只读/.test(error.message),
  );
  await assert.rejects(
    fake.peerSessionSetOption({ conversationId: "conv-1", configId: "model", value: "x" }, ctx),
    (error) => error.code === "EPERM",
  );
  await assert.rejects(
    fake.peerSessionCancel({ conversationId: "conv-1" }, ctx),
    (error) => error.code === "EPERM",
  );
  assert.deepEqual(calls, { prompt: 0, permission: 0, cancel: 0, option: 0 }, "read-only rejects before any action");

  // Unknown conversations are rejected even in continue mode.
  const { fake: continueFake } = makePeerController("continue", "peer");
  await assert.rejects(
    continueFake.peerSessionPermissionReply({ conversationId: "missing", requestId: "r1" }, ctx),
    (error) => error.code === "ENOENT",
  );

  // Owner-only approval policy still blocks the peer in continue mode.
  const { fake: ownerFake } = makePeerController("continue", "owner");
  await assert.rejects(
    ownerFake.peerSessionPermissionReply({ conversationId: "conv-1", requestId: "r1", optionId: "allow_once" }, ctx),
    (error) => error.code === "EPERM" && /对方电脑确认/.test(error.message),
  );

  // Delegated approval works only in continue mode.
  const { fake: allowed, calls: allowedCalls } = makePeerController("continue", "peer");
  const result = await allowed.peerSessionPermissionReply(
    { conversationId: "conv-1", requestId: "r1", optionId: "allow_once" },
    ctx,
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(allowedCalls.permission, 1);
});

test("peer server: history attaches the requesting peer; broadcasts are filtered by attachment", () => {
  const { fake } = makePeerController("read", "owner");
  const handlers = fake.peerHandlers();
  const history = handlers["conversation.history"]({ conversationId: "conv-1" }, { peerId: "peer-1" });
  assert.equal(history.conversationId, "conv-1");
  assert.equal(history.truncated, false);
  assert.ok(fake.peerAttachments.get("conv-1").has("peer-1"), "fetching history subscribes the peer");

  const calls = [];
  const broadcaster = {
    peerStore: { settings: { shareMode: "continue" } },
    peerAttachments: new Map(),
    peerLog: () => {},
    peerServer: {
      broadcastEvent: (...args) => {
        calls.push(args);
        return 1;
      },
    },
  };
  peerMethods.broadcastPeerEvent.call(broadcaster, "session.event", { conversationId: "conv-1", update: {} });
  assert.equal(calls.length, 0, "no event for a conversation the peer never attached to");
  broadcaster.peerAttachments.set("conv-1", new Set(["peer-1"]));
  peerMethods.broadcastPeerEvent.call(broadcaster, "session.event", { conversationId: "conv-1", update: {} });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][2], { peerIds: new Set(["peer-1"]) });
  peerMethods.broadcastPeerEvent.call(broadcaster, "catalog.changed", {});
  assert.equal(calls.length, 2);
  assert.equal(calls[1].length, 2, "catalog.changed goes to all connected peers");
});

test("peer server: oversized conversation history is truncated with a marker", () => {
  const { fake, conv } = makePeerController("read", "owner");
  // Six ~1 MiB messages exceed the 5 MiB history budget.
  const big = "x".repeat(1024 * 1024);
  conv.messages = Array.from({ length: 6 }, (_, i) => ({
    id: `m${i}`,
    role: "user",
    text: big,
    at: new Date().toISOString(),
  }));
  const handlers = fake.peerHandlers();
  const history = handlers["conversation.history"]({ conversationId: "conv-1" }, { peerId: "peer-1" });
  assert.equal(history.truncated, true, "older messages are dropped");
  assert.ok(history.messages.length < 6, "not every oversized message is kept");
  assert.equal(history.messageCount, 6);
  assert.equal(history.messages.at(-1).id, "m5", "the newest messages are kept");
  assert.ok(Buffer.byteLength(JSON.stringify(history.messages), "utf8") <= 5 * 1024 * 1024);
});

test("peer client: a replaced connection's late close cannot override the new state", () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-peer-robust-client-"));
  const store = new PeerStore({ stateDir: dir }).load();
  const client = new PeerClient({ store, log: () => {} });
  const events = [];
  client.on("disconnected", (info) => events.push(info));
  const oldConn = { close() {} };
  const newConn = { close() {} };
  client.connections.set("peer-1", oldConn);

  // A late close from the connection that was replaced is ignored.
  client.handleConnectionClosed("peer-1", newConn, { error: null });
  assert.equal(events.length, 0);
  assert.equal(client.connections.get("peer-1"), oldConn);

  // The current connection's close emits exactly once and clears state.
  client.handleConnectionClosed("peer-1", oldConn, { error: null });
  assert.equal(events.length, 1);
  assert.equal(client.connections.has("peer-1"), false);
  client.handleConnectionClosed("peer-1", oldConn, { error: null });
  assert.equal(events.length, 1, "duplicate close events do not emit again");

  // Manual disconnect emits once; a later socket close is a no-op.
  client.connections.set("peer-1", oldConn);
  client.disconnect("peer-1");
  assert.equal(events.length, 2);
  client.handleConnectionClosed("peer-1", oldConn, { error: null });
  assert.equal(events.length, 2);
});

test("peer store: corrupt state files are backed up, not overwritten", () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-peer-robust-store-"));
  writeFileSync(join(dir, "peers.json"), "{ not valid json", "utf8");
  writeFileSync(join(dir, "peer-identity.json"), "broken", "utf8");
  const store = new PeerStore({ stateDir: dir, log: () => {} }).load();
  const files = readdirSync(dir);
  assert.ok(files.some((name) => name.startsWith("peers.json.corrupt-")), "corrupt peers.json backed up");
  assert.ok(
    files.some((name) => name.startsWith("peer-identity.json.corrupt-")),
    "corrupt identity backed up",
  );
  assert.equal(store.peers.length, 0);
  assert.ok(store.identity?.peerId, "a new identity is generated so the app still starts");
  assert.equal(existsSync(join(dir, "peers.json")), false, "corrupt store is not silently replaced on load");
  const backup = files.find((name) => name.startsWith("peers.json.corrupt-"));
  assert.equal(readFileSync(join(dir, backup), "utf8"), "{ not valid json", "backup keeps the original content");
});

test("peer publishes the catalog before slow history and ignores a previous connection's reply", async () => {
  const initial = {};
  let current = initial;
  const history = Promise.withResolvers();
  let published = false;
  const fake = {
    ...peerMethods,
    peerStore: { getPeer: () => ({ name: "owner" }) },
    peerClient: {
      isConnected: () => true,
      connection: () => current,
      request: () => history.promise,
    },
    sharedConversations: new Map(),
    runtime: new Map(),
    emitState() { published = this.sharedConversations.has("peer:p:c"); },
  };
  const syncing = fake.applyPeerCatalog("p", { conversations: [{id: "c"}] }, null, initial);
  assert.ok(published);
  current = {};
  history.resolve({messages: [{text: "stale"}]});
  await syncing;
  assert.deepEqual(fake.sharedConversations.get("peer:p:c").messages, []);
});

test("unchanged idle history is reused only on the same subscribed connection", async () => {
  let connection = {};
  let count = 0;
  const fake = {
    ...peerMethods,
    peerStore: { getPeer: () => ({ name: "owner" }) },
    peerClient: {
      isConnected: () => true,
      connection: () => connection,
      request: async () => ({ messages: [{text: String(++count)}] }),
    },
    sharedConversations: new Map(),
    runtime: new Map(),
    emitConversationMessagesReset() {},
    emitState() {},
  };
  const sync = updatedAt => fake.applyPeerCatalog("p", {
    conversations: [{id: "c", status: "idle", updatedAt, messageCount: 1}],
  }, null, connection);
  await sync("a");
  await sync("a");
  assert.equal(count, 1);
  await sync("b");
  assert.equal(count, 2);
  connection = {};
  await sync("b");
  assert.equal(count, 3);
});

test("lazy peer reconnect restores command updates without downloading unchanged messages", async () => {
  const { fake, id } = makeSharedMirror();
  const requests = [];
  let connection = {};
  fake.peerLazyHistory = true;
  fake.peerHistoryLoaded = new Map([[id, "same:1"]]);
  fake.peerClient.connection = () => connection;
  fake.peerClient.request = async (_, method) => {
    requests.push(method);
    return { capabilities: { capabilityVersion: 1, hostSessionActive: true, availableCommands: [{ name: "compact" }] } };
  };
  const sync = () => fake.applyPeerCatalog("peer-1", {
    shareMode: "continue",
    conversations: [{ id: "conv-1", status: "idle", updatedAt: "same", messageCount: 1, capabilityVersion: 1 }],
  }, null, connection);
  await sync();
  assert.equal(fake.sharedConversations.get(id).availableCommands[0].name, "compact");
  await sync();
  connection = {};
  await sync();
  assert.deepEqual(requests, ["conversation.attach", "conversation.attach"]);
  await fake.applyPeerCatalog("peer-1", { shareMode: "continue", conversations: [{ id: "conv-1" }] });
  assert.equal(fake.sharedConversations.get(id).availableCommands, null, "legacy catalogs clear stale capabilities");
});

test("newly created peer session catches up with a catalog pull started before creation", async () => {
  const { fake, id } = makeSharedMirror();
  let pulls = 0;
  fake.refreshPeer = async () => {
    if (++pulls === 2) fake.sharedConversations.set(id, {});
  };
  assert.deepEqual(await fake.openCreatedMirror("peer-1", "conv-1"), { ok: true, conversationId: id });
  assert.equal(pulls, 2);
  assert.equal((await fake.openCreatedMirror("peer-1", "removed")).ok, false);
  assert.equal(pulls, 4);
});
