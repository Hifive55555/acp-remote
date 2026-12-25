// Peer collaboration end-to-end tests: two real Controllers in one process,
// each with its own local Host + mock Harness, talking over loopback TCP/UDP
// through the real peer gateway/client. Isolated HOME and state dirs per test.
//
// C = owner (shares workspace/conversations), A = guest (attaches).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { freePort, freeUdpPort, writeMockHarness } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";

const hostScriptPath = fileURLToPath(new URL("../host/host.mjs", import.meta.url));
const PEER_DEFAULT_PORT = 45872;

async function waitFor(fn, { timeoutMs = 25000, intervalMs = 80 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

/** Isolate HOME for the mock harness config and register teardown. */
function isolateHome(t, scenario) {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-peer-home-"));
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
  });
  writeMockHarness(home, { scenario });
  return home;
}

/** One Controller with its own statePath (never shared between peers). */
function makeController(name, t) {
  const dir = mkdtempSync(join(tmpdir(), `acp-remote-peer-${name}-`));
  const controller = new Controller({
    statePath: join(dir, "state.json"),
    hostScriptPath,
  });
  controller.load();
  t.after(() => controller.dispose());
  return { controller, dir };
}

async function connectLocal(controller) {
  const result = await controller.connectProfile({ mode: "local" });
  assert.equal(result.ok, true, result.error);
  assert.equal(controller.getSnapshot().connection.status, "online");
}

/**
 * Make C discoverable/share, then let A discover, pair and get approved.
 * Pairing itself must auto-connect and auto-sync C's workspaces: this helper
 * deliberately never calls connectPeer.
 */
async function pairAndConnect({ a, c, discoveryPort, tcpPort, name = "C电脑" }) {
  const settings = await c.setPeerSettings({
    enabled: true,
    discoverable: true,
    shareMode: "read",
    port: tcpPort,
    discoveryPort,
    name,
  });
  assert.equal(settings.ok, true, settings.error);
  assert.equal(c.getSnapshot().peerSettings.enabled, true);
  assert.equal(c.getSnapshot().peerSettings.discoverable, true);
  assert.equal(c.getSnapshot().peerSettings.port, tcpPort, "C listens on the requested TCP port");

  // Loopback UDP probe + unicast announce; scan resolves after timeoutMs.
  const scan = await a.scanPeers({ discoveryPort, timeoutMs: 2000 });
  assert.equal(scan.ok, true, scan.error);
  assert.ok(scan.count >= 1, "A discovered C on loopback");
  const found = a.getSnapshot().discoveredPeers.find((entry) => entry.name === name);
  assert.ok(found, `A's discoveredPeers lists ${name}`);

  const begin = await a.beginPeerPair({ address: found.address, port: found.port });
  assert.equal(begin.ok, true, begin.error);
  assert.ok(begin.pairingId, "beginPeerPair returns a pairingId");

  const pending = await waitFor(() => {
    const list = c.getSnapshot().pendingPeerPairings;
    return list.find((entry) => entry.pairingId === begin.pairingId) || list[0] || null;
  });
  assert.ok(pending, "C sees the incoming pairing request");
  assert.match(String(pending.code), /^\d{6}$/, "C sees the 6-digit pairing code");
  assert.ok(pending.peerName, "C sees the guest's display name");

  const approved = c.approvePeerPairing(pending.pairingId);
  assert.equal(approved.ok, true, approved.error);

  const confirmed = await a.confirmPeerPair({ pairingId: begin.pairingId, code: pending.code });
  assert.equal(confirmed.ok, true, confirmed.error);
  assert.equal(confirmed.peerId, found.peerId, "A paired with the discovered owner identity");
  assert.equal(confirmed.connected, true, "pairing itself connects, no separate 连接 click");
  assert.equal(confirmed.connectError, null);
  const peerAfterPair = a.getSnapshot().peers.find((entry) => entry.id === found.peerId);
  assert.equal(peerAfterPair?.online, true, "A is online right after pairing");

  return { found, peerId: found.peerId };
}

/** C creates a local conversation and runs one real mock turn to completion. */
async function createOwnerConversation(c, { title = "C 的工作区会话", prompt = "hello from C" } = {}) {
  const ws = mkdtempSync(join(tmpdir(), "acp-remote-peer-wsC-"));
  const created = await c.createConversation({ harnessId: "mock", localWorkspace: ws, title });
  assert.equal(created.ok, true, created.error);
  if (prompt) {
    const sent = await c.sendPrompt(created.id, prompt);
    assert.equal(sent.ok, true, sent.error);
    await waitFor(() => {
      const conv = c.getSnapshot().conversations.find((item) => item.id === created.id);
      return conv &&
        conv.status === "idle" &&
        conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"))
        ? conv
        : null;
    });
  }
  return { ws, conversationId: created.id };
}

function sharedText(messages) {
  return messages
    .filter((m) => m.role === "assistant")
    .flatMap((m) => (m.blocks || []).filter((b) => b.type === "text").map((b) => b.text || ""))
    .join("|");
}

function assistantBlockTypes(messages) {
  const assistant = messages.filter((m) => m.role === "assistant").at(-1);
  return (assistant?.blocks || []).map((b) => b.type);
}

test("peer: pairing shares a read-only workspace and history without mutating either side's local conversations", { timeout: 60000 }, async (t) => {
  isolateHome(t, "basic");
  const { controller: c } = makeController("c", t);
  const { controller: a } = makeController("a", t);
  await connectLocal(c);
  await connectLocal(a);

  // Defaults: peer sharing/listening is off until the owner explicitly enables it.
  const defaults = a.getSnapshot().peerSettings;
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.discoverable, false);
  assert.equal(defaults.shareMode, "off");
  assert.equal(defaults.port, PEER_DEFAULT_PORT);
  assert.equal(c.getSnapshot().peerSettings.enabled, false);

  const { ws: wsC, conversationId: cConvId } = await createOwnerConversation(c, { prompt: "hello from C" });
  const cBefore = c.getSnapshot().conversations.find((item) => item.id === cConvId);
  const cMessageCount = cBefore.messages.length;
  assert.ok(cMessageCount >= 2, "C has the user + assistant messages before sharing");

  const discoveryPort = await freeUdpPort();
  const tcpPort = await freePort();
  const { peerId } = await pairAndConnect({ a, c, discoveryPort, tcpPort });
  assert.equal(
    a.getSnapshot().sharedConversations.length,
    1,
    "pairing + auto-connect already synced C's shared workspace and conversation",
  );

  // A's view: one paired owner, one shared conversation with history already pulled.
  const aPeers = a.getSnapshot().peers;
  assert.equal(aPeers.length, 1);
  assert.equal(aPeers[0].id, peerId);
  assert.equal(aPeers[0].name, "C电脑");
  assert.equal(aPeers[0].role, "guest");
  assert.equal(aPeers[0].online, true);
  assert.equal(aPeers[0].approve, "owner", "tool approval defaults to the owner");
  assert.equal(a.getSnapshot().peerSettings.enabled, false, "the guest does not start its own peer server");

  const shared = await waitFor(() => {
    const list = a.getSnapshot().sharedConversations;
    return list.length === 1 && list[0].messages.length >= 2 ? list[0] : null;
  });
  assert.equal(shared.id, `peer:${peerId}:${cConvId}`);
  assert.equal(shared.shared.peerId, peerId);
  assert.equal(shared.shared.peerName, "C电脑");
  assert.equal(shared.shared.workspaceName, basename(wsC));
  assert.equal(shared.shared.workspacePath, wsC);
  assert.equal(shared.shared.mode, "read");
  assert.equal(shared.shared.readOnly, true);
  assert.equal(shared.shared.online, true);
  assert.equal(shared.shared.canApprove, false);
  assert.equal(shared.status, "idle");
  assert.match(String(shared.blockedReason), /只读/, "read-only shares explain why they cannot be continued");
  assert.ok(
    shared.messages.some((m) => m.role === "user" && m.text === "hello from C"),
    "A pulled C's user history",
  );
  assert.ok(shared.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text")));
  assert.equal(shared.messages.length, cMessageCount, "A mirrored C's full history");

  // Read-only: A cannot send prompts, and the mirror is untouched.
  const rejected = await a.sendPrompt(shared.id, "should be rejected");
  assert.equal(rejected.ok, false);
  assert.match(String(rejected.error), /只读/);
  const afterReject = a.getSnapshot().sharedConversations[0];
  assert.equal(afterReject.messages.length, cMessageCount, "rejected prompt does not append a local echo");
  assert.equal(afterReject.status, "idle");

  // Records stay with the owner: the shared mirror is not a local conversation on A.
  assert.equal(a.getSnapshot().conversations.length, 0);
  assert.ok(
    a.getSnapshot().conversations.every((conv) => !String(conv.id).startsWith("peer:")),
    "A's local conversation list never contains shared conversations",
  );
  // C's own state only references its local conversation, never a peer: mirror id.
  const cConvs = c.getSnapshot().conversations;
  assert.equal(cConvs.length, 1);
  assert.equal(cConvs[0].id, cConvId);
  assert.ok(
    cConvs.every((conv) => !String(conv.id).startsWith("peer:")),
    "C's state does not store peer conversations",
  );
  assert.equal(cConvs[0].messages.length, cMessageCount, "reading from A did not change C's conversation");
});

test("peer: continue mode forwards prompts and permission replies after the owner delegates approval", { timeout: 60000 }, async (t) => {
  isolateHome(t, "permission");
  const { controller: c } = makeController("c", t);
  const { controller: a } = makeController("a", t);
  await connectLocal(c);
  await connectLocal(a);

  const { conversationId: cConvId } = await createOwnerConversation(c, { prompt: null });

  const discoveryPort = await freeUdpPort();
  const tcpPort = await freePort();
  const { peerId } = await pairAndConnect({ a, c, discoveryPort, tcpPort });

  // Switch C to "continue" after pairing; A learns the new mode through catalog.changed.
  const updated = await c.setPeerSettings({ shareMode: "continue" });
  assert.equal(updated.ok, true, updated.error);

  const shared = await waitFor(() => {
    const list = a.getSnapshot().sharedConversations;
    return list.length === 1 && list[0].shared.mode === "continue" && list[0].shared.readOnly === false
      ? list[0]
      : null;
  });
  assert.equal(shared.id, `peer:${peerId}:${cConvId}`);
  assert.equal(shared.blockedReason, null);

  // A sends a prompt; the call returns immediately while the turn runs on C.
  const sent = await a.sendPrompt(shared.id, "hello from A");
  assert.equal(sent.ok, true, sent.error);

  // Both sides surface the same pending permission request.
  const aPending = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return conv?.pendingPermission ? conv : null;
  });
  const cPending = await waitFor(() => {
    const conv = c.getSnapshot().conversations.find((item) => item.id === cConvId);
    return conv?.pendingPermission ? conv : null;
  });
  const requestId = aPending.pendingPermission.requestId;
  assert.ok(requestId, "A sees the permission requestId");
  assert.equal(aPending.running, true, "A mirrors C's running state while the remote turn is active");
  assert.equal(aPending.status, "running");
  assert.equal(cPending.pendingPermission.requestId, requestId, "C's local UI sees the same permission request");
  const allowOption = aPending.pendingPermission.options.find((o) => o.kind === "allow_once" || o.optionId === "allow_once");
  assert.ok(allowOption, "permission options include allow_once");

  // Default policy is owner-only: A's reply is rejected before it reaches C.
  const denied = await a.replyPermission(shared.id, requestId, allowOption.optionId);
  assert.equal(denied.ok, false);
  assert.match(String(denied.error), /对方电脑确认/);
  assert.equal(a.getSnapshot().sharedConversations[0].pendingPermission.requestId, requestId);
  assert.equal(
    c.getSnapshot().conversations.find((item) => item.id === cConvId).pendingPermission.requestId,
    requestId,
    "a rejected guest reply leaves C's pending permission intact",
  );

  // C delegates tool approval to A via the peer policy; A refreshes through catalog.changed.
  const cPeers = c.getSnapshot().peers;
  assert.equal(cPeers.length, 1);
  assert.equal(cPeers[0].role, "owner");
  assert.equal(cPeers[0].approve, "owner");
  const approve = c.setPeerApprove(cPeers[0].id, "peer");
  assert.equal(approve.ok, true, approve.error);
  await waitFor(() => a.getSnapshot().peers[0]?.approve === "peer");
  const canApprove = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return conv?.shared?.canApprove === true ? conv : null;
  });
  assert.equal(canApprove.pendingPermission.requestId, requestId, "catalog refresh keeps the pending request");

  // Now A's approval is forwarded to C's authoritative controller and the turn completes.
  const replied = await a.replyPermission(shared.id, requestId, allowOption.optionId);
  assert.equal(replied.ok, true, replied.error);

  const aIdle = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    const hasUser = conv?.messages?.some((m) => m.role === "user" && m.text === "hello from A");
    const hasAssistantText = conv?.messages?.some(
      (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"),
    );
    return conv && conv.status === "idle" && !conv.running && !conv.pendingPermission && hasUser && hasAssistantText
      ? conv
      : null;
  });
  const cIdle = await waitFor(() => {
    const conv = c.getSnapshot().conversations.find((item) => item.id === cConvId);
    const hasUser = conv?.messages?.some((m) => m.role === "user" && m.text === "hello from A");
    const hasAssistantText = conv?.messages?.some(
      (m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"),
    );
    return conv && conv.status === "idle" && !conv.running && !conv.pendingPermission && hasUser && hasAssistantText
      ? conv
      : null;
  });

  // The transcript is owned by C and mirrored identically on A.
  assert.deepEqual(
    cIdle.messages.map((m) => m.role),
    aIdle.messages.map((m) => m.role),
    "A and C agree on message roles",
  );
  assert.deepEqual(
    cIdle.messages.filter((m) => m.role === "user").map((m) => m.text),
    ["hello from A"],
    "C's local conversation records the guest's prompt",
  );
  assert.deepEqual(
    aIdle.messages.filter((m) => m.role === "user").map((m) => m.text),
    ["hello from A"],
  );
  assert.deepEqual(assistantBlockTypes(aIdle.messages), assistantBlockTypes(cIdle.messages));
  assert.ok(assistantBlockTypes(cIdle.messages).includes("text"));
  assert.equal(sharedText(aIdle.messages), sharedText(cIdle.messages), "assistant text matches on both sides");
  assert.ok(sharedText(cIdle.messages).length > 0);
  assert.equal(a.getSnapshot().conversations.length, 0, "A still keeps no local copy of the shared conversation");
  assert.equal(c.getSnapshot().conversations.length, 1, "C's state has only its own conversation");
});

test("peer: disconnecting keeps cached history offline and unpairing clears both sides", { timeout: 60000 }, async (t) => {
  isolateHome(t, "basic");
  const { controller: c } = makeController("c", t);
  const { controller: a } = makeController("a", t);
  await connectLocal(c);
  await connectLocal(a);

  const { conversationId: cConvId } = await createOwnerConversation(c, { prompt: "cached before disconnect" });
  const cMessageCount = c.getSnapshot().conversations.find((item) => item.id === cConvId).messages.length;

  const discoveryPort = await freeUdpPort();
  const tcpPort = await freePort();
  const { peerId } = await pairAndConnect({ a, c, discoveryPort, tcpPort });
  await c.setPeerSettings({ shareMode: "continue" });

  const connectedShared = await waitFor(() => {
    const list = a.getSnapshot().sharedConversations;
    return list.length === 1 &&
      list[0].shared.online &&
      list[0].shared.mode === "continue" &&
      list[0].shared.readOnly === false &&
      list[0].messages.length === cMessageCount
      ? list[0]
      : null;
  });
  assert.equal(connectedShared.shared.readOnly, false);

  // A drops the connection: cached history stays visible, but the mirror is read-only/offline.
  const disconnected = a.disconnectPeer(peerId);
  assert.equal(disconnected.ok, true);
  const offline = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return conv && conv.shared.online === false && conv.blockedReason ? conv : null;
  });
  assert.match(String(offline.blockedReason), /离线/);
  assert.equal(offline.shared.readOnly, true, "offline mirrors are read-only");
  assert.equal(offline.shared.canApprove, false);
  assert.equal(offline.messages.length, cMessageCount, "cached messages survive the disconnect");
  assert.ok(offline.messages.some((m) => m.role === "user" && m.text === "cached before disconnect"));
  assert.equal(a.getSnapshot().peers[0].online, false);
  const offlineSend = await a.sendPrompt(connectedShared.id, "after disconnect");
  assert.equal(offlineSend.ok, false);
  assert.match(String(offlineSend.error), /未连接/);

  // A unpairs C: its peer record and shared mirrors are cleared; C's store still has the
  // (now offline) guest record until C removes it.
  const aUnpair = a.unpairPeer(peerId);
  assert.equal(aUnpair.ok, true);
  assert.deepEqual(a.getSnapshot().peers, []);
  assert.deepEqual(a.getSnapshot().sharedConversations, []);
  // Closing A's socket is observed asynchronously on C, so wait for C's session to drop.
  const cPeersAfterAUnpair = await waitFor(() => {
    const peers = c.getSnapshot().peers;
    return peers.length === 1 && peers[0].online === false ? peers : null;
  });
  assert.equal(cPeersAfterAUnpair.length, 1, "unpairing on A does not silently rewrite C's paired-peer list");
  assert.equal(cPeersAfterAUnpair[0].online, false);

  // C unpairs A: C's paired-peer list is cleared too.
  const cUnpair = c.unpairPeer(cPeersAfterAUnpair[0].id);
  assert.equal(cUnpair.ok, true);
  assert.deepEqual(c.getSnapshot().peers, []);
  assert.deepEqual(a.getSnapshot().peers, []);
  assert.deepEqual(a.getSnapshot().sharedConversations, []);
  // Unpairing does not silently disable the owner's sharing server.
  assert.equal(c.getSnapshot().peerSettings.enabled, true);
  assert.equal(c.getSnapshot().conversations.filter((conv) => String(conv.id).startsWith("peer:")).length, 0);
});
