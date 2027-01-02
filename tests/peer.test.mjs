import {gateway, disconnectGateway} from "../gateway/native.mjs";
// Peer collaboration end-to-end tests: two real Controllers in one process,
// each with its own local Host + mock Harness, talking over loopback TCP/UDP
// through the real peer gateway/client. Isolated HOME and state dirs per test.
//
// The model is symmetric (duplex): each side can listen and share, and each
// side's outgoing connection is independent of the other side's inbound access.
// Tests use A and B/C as peers; there is no owner/guest role anymore.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { hostname as osHostname, tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { freePort, freeUdpPort, writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";

const hostScriptPath = fileURLToPath(new URL("../host/host.mjs", import.meta.url));
const PEER_DEFAULT_PORT = 45872;

async function waitFor(fn, { timeoutMs = 25000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

/** Two distinct loopback TCP ports (freePort() could theoretically repeat). */
async function distinctFreePorts() {
  const first = await freePort();
  let second = await freePort();
  while (second === first) second = await freePort();
  return [first, second];
}

/**
 * Isolate HOME for the local Host state and return the official mock-plugin
 * root shared by every peer's Controller in this test.
 */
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
  return writeMockHarnessPlugin({ scenario });
}

/** One Controller with its own statePath (never shared between peers). */
function makeController(name, t, officialPluginsDir) {
  const dir = mkdtempSync(join(tmpdir(), `acp-remote-peer-${name}-`));
  const controller = new Controller({
    statePath: join(dir, "state.json"),
    hostScriptPath,
    officialPluginsDir,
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

function peerOf(controller) {
  return controller.getSnapshot().peers[0];
}

function sharedFor(controller, peerId) {
  return controller.getSnapshot().sharedConversations.find((conv) => conv.shared.peerId === peerId);
}

function localById(controller, conversationId) {
  return controller.getSnapshot().conversations.find((conv) => conv.id === conversationId);
}

/**
 * Enable listening and sharing on one side. Duplex pairing calls this on both
 * peers; discovery-based tests only enable it on the peer that is discovered.
 */
async function enableListening(controller, { port, name, shareMode = "continue", discoverable = false, discoveryPort } = {}) {
  const settings = await controller.setPeerSettings({
    enabled: true,
    discoverable,
    shareMode,
    port,
    name,
    ...(discoveryPort ? { discoveryPort } : {}),
  });
  assert.equal(settings.ok, true, settings.error);
  const peerSettings = controller.getSnapshot().peerSettings;
  assert.equal(peerSettings.enabled, true);
  assert.equal(peerSettings.discoverable, discoverable);
  assert.equal(peerSettings.port, port, "listens on the requested TCP port");
  return settings;
}

/**
 * Make C discoverable/share, then let A discover, pair and get approved.
 * Pairing itself must auto-connect and auto-sync C's workspaces: this helper
 * deliberately never calls connectPeer.
 *
 * Only C enables listening here; A stays enabled:false. A's record of C is
 * outgoing.online (A dialed C) and incoming.online false (C never learned an
 * A listen endpoint), while C sees incoming.online (A's session) and
 * outgoing.online false.
 */
async function pairAndConnect({ a, c, discoveryPort, tcpPort, name = "C电脑" }) {
  await enableListening(c, { port: tcpPort, name, shareMode: "read", discoverable: true, discoveryPort });

  // Loopback UDP probe + unicast announce; scan resolves after timeoutMs
  // (500ms leaves room for the 350ms second probe pass).
  const scan = await a.scanPeers({ targets: ["127.0.0.1"], discoveryPort, timeoutMs: 500 });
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
  assert.ok(pending.peerName, "C sees the pairing peer's display name");

  const approved = c.approvePeerPairing(pending.pairingId);
  assert.equal(approved.ok, true, approved.error);

  const confirmed = await a.confirmPeerPair({ pairingId: begin.pairingId, code: pending.code });
  assert.equal(confirmed.ok, true, confirmed.error);
  assert.equal(confirmed.peerId, found.peerId, "A paired with the discovered identity");
  assert.equal(confirmed.connected, true, "pairing itself connects, no separate 连接 click");
  assert.equal(confirmed.connectError, null);
  const peerAfterPair = a.getSnapshot().peers.find((entry) => entry.id === found.peerId);
  assert.equal(peerAfterPair?.online, true, "A is online right after pairing");

  return { found, peerId: found.peerId };
}

/**
 * Manual loopback pairing with BOTH peers enabled and listening (duplex).
 * A dials B and confirms; B's server sees A's hello `listen` and auto-dials
 * B→A. This helper never calls connectPeer: both directions must come up from
 * pairing alone, and both catalogs must auto-sync.
 */
async function pairDuplex({ a, b, aPort, bPort, aName = "A电脑", bName = "B电脑" }) {
  await enableListening(a, { port: aPort, name: aName, shareMode: "continue", discoverable: false });
  await enableListening(b, { port: bPort, name: bName, shareMode: "continue", discoverable: false });
  if(a.peerStore.gateway) await waitFor(()=>[a,b].every(d=>d.peerStore.gateway.nodes.some(n=>n.id===(d===a?b:a).peerStore.identity.peerId&&n.enabled)));

  const begin = await a.beginPeerPair({ address: a.peerStore.gateway ? b.peerStore.identity.peerId + ".acp.invalid" : "127.0.0.1", port: bPort });
  assert.equal(begin.ok, true, begin.error);
  assert.ok(begin.pairingId, "beginPeerPair returns a pairingId");
  const pending = await waitFor(() => {
    const list = b.getSnapshot().pendingPeerPairings;
    return list.find((entry) => entry.pairingId === begin.pairingId) || list[0] || null;
  });
  assert.ok(pending, "B sees A's pairing request");
  assert.match(String(pending.code), /^\d{6}$/);
  assert.equal(pending.peerName, aName, "B sees A's display name");

  const approved = b.approvePeerPairing(pending.pairingId);
  assert.equal(approved.ok, true, approved.error);
  const confirmed = await a.confirmPeerPair({ pairingId: begin.pairingId, code: pending.code });
  assert.equal(confirmed.ok, true, confirmed.error);
  assert.equal(confirmed.connected, true, "pairing itself connects A→B, no separate 连接 click");
  assert.equal(confirmed.connectError, null);

  // Without any connectPeer call, both directions must be up on both sides:
  // A→B from confirmPeerPair, B→A from B's auto-reverse dial after hello.
  const linked = await waitFor(() => {
    const aPeer = peerOf(a);
    const bPeer = peerOf(b);
    if (!aPeer || !bPeer) return null;
    const bothUp =
      aPeer.outgoing.online &&
      aPeer.incoming.online &&
      bPeer.outgoing.online &&
      bPeer.incoming.online;
    return bothUp ? { aPeer, bPeer } : null;
  });
  assert.equal(confirmed.peerId, linked.aPeer.id, "A's peer record is keyed by B's identity");
  assert.equal(linked.aPeer.name, bName);
  assert.equal(linked.bPeer.name, aName);
  assert.notEqual(linked.aPeer.id, linked.bPeer.id, "each side keys the other by its own identity");

  // Catalog auto-sync: each side has the other's shared conversation online.
  const aShares = await waitFor(() => {
    const list = a.getSnapshot().sharedConversations;
    return list.length > 0 && list.every((conv) => conv.shared.online) ? list : null;
  });
  const bShares = await waitFor(() => {
    const list = b.getSnapshot().sharedConversations;
    return list.length > 0 && list.every((conv) => conv.shared.online) ? list : null;
  });
  return { aPeer: linked.aPeer, bPeer: linked.bPeer, aShares, bShares };
}

/** One Controller creates a local conversation and optionally runs one real mock turn. */
async function createLocalConversation(controller, { title = "本地工作区会话", prompt = "hello" } = {}) {
  const ws = mkdtempSync(join(tmpdir(), "acp-remote-peer-ws-"));
  const created = await controller.createConversation({ harnessId: "mock", localWorkspace: ws, title });
  assert.equal(created.ok, true, created.error);
  if (prompt) {
    const sent = await controller.sendPrompt(created.id, prompt);
    assert.equal(sent.ok, true, sent.error);
    await waitFor(() => {
      const conv = controller.getSnapshot().conversations.find((item) => item.id === created.id);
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

/**
 * Project messages down to the fields that must match between an owner's local
 * conversation and the peer's mirror: role, user/system text and every assistant
 * block's type + text.
 */
function messageTranscript(messages) {
  return messages.map((message) => ({
    role: message.role,
    text: message.role === "assistant" ? "" : message.text || "",
    blocks:
      message.role === "assistant"
        ? (message.blocks || []).map((block) => ({ type: block.type, text: block.text || "" }))
        : [],
  }));
}

test("peer: pairing shares a read-only workspace and history without mutating either side's local conversations", { timeout: 60000 }, async (t) => {
  const officialPluginsDir = isolateHome(t, "basic");
  const { controller: c } = makeController("c", t, officialPluginsDir);
  const { controller: a } = makeController("a", t, officialPluginsDir);
  await connectLocal(c);
  await connectLocal(a);

  // Defaults: peer sharing/listening is off until a side explicitly enables it.
  const defaults = a.getSnapshot().peerSettings;
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.discoverable, false);
  assert.equal(defaults.shareMode, "off");
  assert.equal(defaults.port, PEER_DEFAULT_PORT);
  assert.equal(c.getSnapshot().peerSettings.enabled, false);

  const { ws: wsC, conversationId: cConvId } = await createLocalConversation(c, { prompt: "hello from C" });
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

  // A's view: one paired peer, one shared conversation with history already pulled.
  const aPeers = a.getSnapshot().peers;
  assert.equal(aPeers.length, 1);
  assert.equal(aPeers[0].id, peerId);
  assert.equal(aPeers[0].name, "C电脑");
  assert.equal("role" in aPeers[0], false, "peer records are symmetric; no role field");
  for (const legacy of ["approve", "hostName", "harnesses", "workspaces", "syncing", "address", "port", "shareMode"]) {
    assert.equal(legacy in aPeers[0], false, `peer list item has no top-level ${legacy}`);
  }
  assert.equal(aPeers[0].online, true, "online = outgoing.online || incoming.online");
  assert.equal(aPeers[0].outgoing.online, true, "A connected to C by pairing");
  assert.equal(aPeers[0].outgoing.syncing, false);
  assert.equal(aPeers[0].outgoing.error, null);
  assert.equal(aPeers[0].outgoing.paused, false);
  assert.equal(aPeers[0].outgoing.approve, "owner", "tool approval defaults to the owner");
  assert.equal(aPeers[0].outgoing.shareMode, "read");
  assert.equal(aPeers[0].outgoing.address, "127.0.0.1");
  assert.equal(aPeers[0].outgoing.port, tcpPort);
  assert.equal(aPeers[0].outgoing.hostName, osHostname());
  assert.ok(aPeers[0].outgoing.harnesses.some((h) => h.id === "mock"), "outgoing lists C's harnesses");
  assert.ok(aPeers[0].outgoing.workspaces.some((ws) => ws.path === wsC), "outgoing lists C's shared workspace");
  assert.equal(aPeers[0].incoming.online, false, "C never learned an A listen endpoint (A stays enabled:false)");
  assert.equal(aPeers[0].incoming.approve, "owner");
  assert.equal(a.getSnapshot().peerSettings.enabled, false, "A does not start its own peer server");

  // C's view of A: A's inbound session exists, but C cannot dial A back.
  const cPeers = c.getSnapshot().peers;
  assert.equal(cPeers.length, 1);
  assert.equal("role" in cPeers[0], false);
  assert.equal(cPeers[0].online, true);
  assert.equal(cPeers[0].outgoing.online, false, "A is not listening, so C has no outgoing connection");
  assert.equal(cPeers[0].outgoing.paused, false);
  assert.equal(cPeers[0].outgoing.shareMode, "off", "C has not synced A's catalog, so it falls back to off");
  assert.equal(cPeers[0].incoming.online, true, "C sees A's inbound session");
  assert.equal(cPeers[0].incoming.address, "127.0.0.1");
  assert.equal(cPeers[0].incoming.approve, "owner");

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
  const aPeerSynced = a.getSnapshot().peers[0];
  assert.equal(aPeerSynced.outgoing.shareMode, "read");
  assert.equal(aPeerSynced.outgoing.hostName, osHostname());
  assert.ok(aPeerSynced.outgoing.harnesses.some((h) => h.id === "mock"));
  assert.ok(aPeerSynced.outgoing.workspaces.some((ws) => ws.path === wsC));

  // Read-only: A cannot send prompts, and the mirror is untouched.
  const rejected = await a.sendPrompt(shared.id, "should be rejected");
  assert.equal(rejected.ok, false);
  assert.match(String(rejected.error), /只读/);
  const afterReject = a.getSnapshot().sharedConversations[0];
  assert.equal(afterReject.messages.length, cMessageCount, "rejected prompt does not append a local echo");
  assert.equal(afterReject.status, "idle");

  // Records stay with each owner: the shared mirror is not a local conversation on A.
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
  const officialPluginsDir = isolateHome(t, "permission");
  const { controller: c } = makeController("c", t, officialPluginsDir);
  const { controller: a } = makeController("a", t, officialPluginsDir);
  await connectLocal(c);
  await connectLocal(a);

  const { conversationId: cConvId } = await createLocalConversation(c, { prompt: null });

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
  assert.equal(a.getSnapshot().peers[0].outgoing.shareMode, "continue");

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
  assert.equal(a.getSnapshot().peers[0].outgoing.approve, "owner");
  const denied = await a.replyPermission(shared.id, requestId, allowOption.optionId);
  assert.equal(denied.ok, false);
  assert.match(String(denied.error), /对方电脑确认/);
  assert.equal(a.getSnapshot().sharedConversations[0].pendingPermission.requestId, requestId);
  assert.equal(
    c.getSnapshot().conversations.find((item) => item.id === cConvId).pendingPermission.requestId,
    requestId,
    "a rejected guest reply leaves C's pending permission intact",
  );

  // C delegates tool approval for A via the peer policy; A refreshes through catalog.changed.
  // C keys its peer record by A's identity, which is a different id than A's record of C.
  const cPeers = c.getSnapshot().peers;
  assert.equal(cPeers.length, 1);
  assert.equal(cPeers[0].incoming.online, true, "A's session reaches C");
  assert.equal(cPeers[0].outgoing.online, false, "A is not listening in this setup");
  assert.equal(cPeers[0].incoming.approve, "owner", "C's default policy for A is owner-only approval");
  assert.equal(cPeers[0].outgoing.approve, "owner");
  assert.notEqual(cPeers[0].id, peerId, "C and A key each other by different identities");
  const approve = c.setPeerApprove(cPeers[0].id, "peer");
  assert.equal(approve.ok, true, approve.error);
  await waitFor(() => a.getSnapshot().peers[0]?.outgoing.approve === "peer");
  assert.equal(c.getSnapshot().peers[0].incoming.approve, "peer", "C's own inbound policy now says peer");
  assert.equal(a.getSnapshot().peers[0].incoming.approve, "owner", "A's own policy for C is independent");
  const canApprove = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return conv?.shared?.canApprove === true ? conv : null;
  });
  assert.equal(canApprove.pendingPermission.requestId, requestId, "catalog refresh keeps the pending request");
  assert.deepEqual(
    canApprove.messages.map((m) => m.role),
    ["user", "assistant"],
    "the active mirror shows the submitted turn once during approval",
  );

  // Now A's approval is forwarded to C's authoritative controller and the turn completes.
  const replied = await a.replyPermission(shared.id, requestId, allowOption.optionId);
  assert.equal(replied.ok, true, replied.error);

  // The guest shows an optimistic prompt/placeholder pair until the owner's
  // turn result is merged; wait for both sides to converge before comparing.
  const synced = await waitFor(() => {
    const aConv = a.getSnapshot().sharedConversations[0];
    const cConv = c.getSnapshot().conversations.find((item) => item.id === cConvId);
    const ready = (conv) =>
      conv &&
      conv.status === "idle" &&
      !conv.running &&
      !conv.pendingPermission &&
      conv.messages.some((m) => m.role === "user" && m.text === "hello from A") &&
      conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((b) => b.type === "text"));
    if (!ready(aConv) || !ready(cConv)) return null;
    if (JSON.stringify(aConv.messages.map((m) => m.role)) !== JSON.stringify(cConv.messages.map((m) => m.role))) return null;
    if (JSON.stringify(assistantBlockTypes(aConv.messages)) !== JSON.stringify(assistantBlockTypes(cConv.messages))) return null;
    if (sharedText(aConv.messages) !== sharedText(cConv.messages) || !sharedText(cConv.messages).length) return null;
    return { aConv, cConv };
  });
  const { aConv: aIdle, cConv: cIdle } = synced;

  // The transcript is owned by C and mirrored identically on A.
  assert.deepEqual(
    cIdle.messages.map((m) => m.role),
    aIdle.messages.map((m) => m.role),
    "A and C agree on message roles",
  );
  assert.deepEqual(
    cIdle.messages.filter((m) => m.role === "user").map((m) => m.text),
    ["hello from A"],
    "C's local conversation records the peer's prompt",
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

test("peer: question cards reach the guest and delegated answers reach the owner", { timeout: 60000 }, async (t) => {
  const officialPluginsDir = isolateHome(t, "question");
  const { controller: c } = makeController("c", t, officialPluginsDir);
  const { controller: a } = makeController("a", t, officialPluginsDir);
  await connectLocal(c);
  await connectLocal(a);

  const { conversationId: cConvId } = await createLocalConversation(c, { prompt: null });

  const discoveryPort = await freeUdpPort();
  const tcpPort = await freePort();
  await pairAndConnect({ a, c, discoveryPort, tcpPort });

  const updated = await c.setPeerSettings({ shareMode: "continue" });
  assert.equal(updated.ok, true, updated.error);
  const shared = await waitFor(() => {
    const list = a.getSnapshot().sharedConversations;
    return list.length === 1 && list[0].shared.mode === "continue" && list[0].shared.readOnly === false
      ? list[0]
      : null;
  });

  const sent = await a.sendPrompt(shared.id, "question from A");
  assert.equal(sent.ok, true, sent.error);

  const aPending = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return conv?.pendingQuestions?.[0] ? conv : null;
  });
  const cPending = await waitFor(() => {
    const conv = c.getSnapshot().conversations.find((item) => item.id === cConvId);
    return conv?.pendingQuestions?.[0] ? conv : null;
  });
  const question = aPending.pendingQuestions[0];
  assert.equal(question.mode, "form");
  assert.equal(cPending.pendingQuestions[0].requestId, question.requestId);
  assert.equal(cPending.pendingQuestions[0].message, question.message);
  assert.deepEqual(cPending.pendingQuestions[0].requestedSchema, question.requestedSchema);

  // Default policy is owner-only: A's answer is rejected before reaching C.
  assert.equal(a.getSnapshot().peers[0].outgoing.approve, "owner");
  const denied = await a.replyQuestion(shared.id, question.requestId, "accept", { choice: "Option A" });
  assert.equal(denied.ok, false);
  assert.match(String(denied.error), /对方电脑确认/);
  assert.equal(a.getSnapshot().sharedConversations[0].pendingQuestions[0].requestId, question.requestId);
  assert.equal(
    c.getSnapshot().conversations.find((item) => item.id === cConvId).pendingQuestions[0].requestId,
    question.requestId,
    "a rejected guest answer leaves C's pending question intact",
  );

  // C delegates interaction for A via the same peer policy as tool approval.
  const cPeers = c.getSnapshot().peers;
  assert.equal(cPeers.length, 1);
  const approve = c.setPeerApprove(cPeers[0].id, "peer");
  assert.equal(approve.ok, true, approve.error);
  await waitFor(() => a.getSnapshot().peers[0]?.outgoing.approve === "peer");
  await waitFor(() => a.getSnapshot().sharedConversations[0]?.shared?.canApprove === true);

  const replied = await a.replyQuestion(shared.id, question.requestId, "accept", {
    choice: "Option B",
    notes: "from A",
  });
  assert.equal(replied.ok, true, replied.error);

  const matchesAnswered = (conv) =>
    conv &&
    conv.status === "idle" &&
    !conv.running &&
    (conv.pendingQuestions || []).length === 0 &&
    sharedText(conv.messages).includes("Question answered");
  const aIdle = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return matchesAnswered(conv) ? conv : null;
  });
  const cIdle = await waitFor(() => {
    const conv = c.getSnapshot().conversations.find((item) => item.id === cConvId);
    return matchesAnswered(conv) ? conv : null;
  });
  assert.match(sharedText(aIdle.messages), /Option B/);
  assert.match(sharedText(aIdle.messages), /from A/);
  assert.equal(sharedText(aIdle.messages), sharedText(cIdle.messages));
});

test("peer: disconnecting keeps cached history offline and unpairing clears both sides", { timeout: 60000 }, async (t) => {
  const officialPluginsDir = isolateHome(t, "basic");
  const { controller: c } = makeController("c", t, officialPluginsDir);
  const { controller: a } = makeController("a", t, officialPluginsDir);
  await connectLocal(c);
  await connectLocal(a);

  const { conversationId: cConvId } = await createLocalConversation(c, { prompt: "cached before disconnect" });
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

  // A drops its outgoing connection: cached history stays visible, but the mirror
  // is read-only/offline. A has no incoming session in this setup, so its record
  // goes offline entirely and auto-reconnect is paused ("manual").
  const disconnected = a.disconnectPeer(peerId);
  assert.equal(disconnected.ok, true);
  const offline = await waitFor(() => {
    const conv = a.getSnapshot().sharedConversations[0];
    return conv && conv.shared.online === false && conv.blockedReason ? conv : null;
  });
  assert.match(String(offline.blockedReason), /离线|offline/i);
  assert.equal(offline.shared.readOnly, true, "offline mirrors are read-only");
  assert.equal(offline.shared.canApprove, false);
  assert.equal(offline.messages.length, cMessageCount, "cached messages survive the disconnect");
  assert.ok(offline.messages.some((m) => m.role === "user" && m.text === "cached before disconnect"));
  const aOfflinePeer = a.getSnapshot().peers[0];
  assert.equal(aOfflinePeer.online, false);
  assert.equal(aOfflinePeer.outgoing.online, false, "disconnectPeer cuts only A's outgoing connection");
  assert.equal(aOfflinePeer.outgoing.paused, true, "manual disconnect pauses auto-reconnect");
  assert.equal(aOfflinePeer.incoming.online, false);
  const offlineSend = await a.sendPrompt(connectedShared.id, "after disconnect");
  assert.equal(offlineSend.ok, true, "continue-mode prompts are accepted while the peer is offline");
  assert.equal(offlineSend.queued, true, "the prompt waits for a later reconnect");
  const queuedOffline = a.getSnapshot().sharedConversations[0];
  assert.equal(queuedOffline.status, "disconnected");
  assert.ok(queuedOffline.messages.some((message) => message.role === "user" && message.text === "after disconnect"));

  // C observes A's session closing while C's own outbound record is untouched.
  const cPeersWhileAway = await waitFor(() => {
    const peers = c.getSnapshot().peers;
    return peers.length === 1 && peers[0].incoming.online === false ? peers : null;
  });
  assert.equal(cPeersWhileAway[0].online, false, "C has no direction left to A");
  assert.equal(cPeersWhileAway[0].outgoing.online, false);
  assert.equal(cPeersWhileAway[0].outgoing.paused, false);

  // A unpairs C: A's peer record and shared mirrors are cleared. A's outgoing was
  // already cut and A has no listening server, so C cannot be notified and keeps
  // its (now offline) record until C removes it.
  const aUnpair = a.unpairPeer(peerId);
  assert.equal(aUnpair.ok, true);
  assert.deepEqual(a.getSnapshot().peers, []);
  assert.deepEqual(a.getSnapshot().sharedConversations, []);
  const cPeersAfterAUnpair = await waitFor(() => {
    const peers = c.getSnapshot().peers;
    return peers.length === 1 && peers[0].online === false ? peers : null;
  });
  assert.equal(cPeersAfterAUnpair.length, 1, "unpairing on A does not silently rewrite C's paired-peer list");
  assert.equal(cPeersAfterAUnpair[0].incoming.online, false);
  assert.equal(cPeersAfterAUnpair[0].outgoing.online, false);
  assert.equal(cPeersAfterAUnpair[0].online, false);
  assert.equal(cPeersAfterAUnpair[0].incoming.approve, "owner");

  // C unpairs A: C's paired-peer list is cleared too.
  const cUnpair = c.unpairPeer(cPeersAfterAUnpair[0].id);
  assert.equal(cUnpair.ok, true);
  assert.deepEqual(c.getSnapshot().peers, []);
  assert.deepEqual(a.getSnapshot().peers, []);
  assert.deepEqual(a.getSnapshot().sharedConversations, []);
  // Unpairing does not silently disable a side's sharing server.
  assert.equal(c.getSnapshot().peerSettings.enabled, true);
  assert.equal(c.getSnapshot().conversations.filter((conv) => String(conv.id).startsWith("peer:")).length, 0);
});

test("peer: duplex pairing auto-connects both directions and mirrors each side's workspace and history", { timeout: 60000 }, async (t) => {
  const officialPluginsDir = isolateHome(t, "basic");
  const { controller: a } = makeController("a", t, officialPluginsDir);
  const { controller: b } = makeController("b", t, officialPluginsDir);
  await connectLocal(a);
  await connectLocal(b);

  // Each side owns one local workspace conversation with real history before pairing.
  const { ws: wsA, conversationId: aConvId } = await createLocalConversation(a, {
    title: "A 的工作区会话",
    prompt: "hello from A local",
  });
  const { ws: wsB, conversationId: bConvId } = await createLocalConversation(b, {
    title: "B 的工作区会话",
    prompt: "hello from B local",
  });
  const aMessageCount = localById(a, aConvId).messages.length;
  const bMessageCount = localById(b, bConvId).messages.length;
  assert.ok(aMessageCount >= 2 && bMessageCount >= 2);

  const [aPort, bPort] = await distinctFreePorts();
  if (process.env.ACP_TEST_GATEWAY) {
    t.after(() => disconnectGateway());
    for(const device of [a,b]) await gateway(device,{address:process.env.ACP_TEST_GATEWAY});
    await waitFor(()=>[a,b].every(d=>d.peerStore.gateway.nodes.length));
  }
  const { aPeer, bPeer } = await pairDuplex({ a, b, aPort, bPort });
  // Without any connectPeer call, both directions are online on both sides.
  assert.equal(aPeer.outgoing.online, true, "A→B connected by confirmPeerPair");
  assert.equal(aPeer.incoming.online, true, "B→A auto-dialed after A's hello listen announcement");
  assert.equal(aPeer.online, true);
  assert.equal(bPeer.outgoing.online, true, "B→A auto-dialed");
  assert.equal(bPeer.incoming.online, true, "A→B session received by B's server");
  assert.equal(bPeer.online, true);
  assert.equal(aPeer.outgoing.paused, false);
  assert.equal(bPeer.outgoing.paused, false);
  const bId = aPeer.id; // A's record of B (B's identity)
  const aId = bPeer.id; // B's record of A (A's identity)
  assert.notEqual(bId, aId);

  // Auto-sync: A's shared mirror is B's conversation and vice versa.
  const aMirrorOfB = await waitFor(() => {
    const conv = sharedFor(a, bId);
    return conv && conv.messages.length === bMessageCount && conv.shared.online ? conv : null;
  });
  const bMirrorOfA = await waitFor(() => {
    const conv = sharedFor(b, aId);
    return conv && conv.messages.length === aMessageCount && conv.shared.online ? conv : null;
  });
  assert.equal(aMirrorOfB.id, `peer:${bId}:${bConvId}`);
  assert.equal(bMirrorOfA.id, `peer:${aId}:${aConvId}`);
  assert.equal(a.getSnapshot().sharedConversations.length, 1);
  assert.equal(b.getSnapshot().sharedConversations.length, 1);
  assert.equal(aMirrorOfB.shared.peerId, bId);
  assert.equal(aMirrorOfB.shared.peerName, "B电脑");
  assert.equal(aMirrorOfB.shared.workspaceName, basename(wsB));
  assert.equal(aMirrorOfB.shared.workspacePath, wsB);
  assert.equal(aMirrorOfB.shared.mode, "continue");
  assert.equal(aMirrorOfB.shared.readOnly, false);
  assert.equal(bMirrorOfA.shared.peerId, aId);
  assert.equal(bMirrorOfA.shared.peerName, "A电脑");
  assert.equal(bMirrorOfA.shared.workspaceName, basename(wsA));
  assert.equal(bMirrorOfA.shared.workspacePath, wsA);
  assert.equal(bMirrorOfA.shared.mode, "continue");
  assert.equal(bMirrorOfA.shared.readOnly, false);

  // Initial history is already mirrored: same roles + assistant text as the owner.
  assert.deepEqual(
    messageTranscript(aMirrorOfB.messages),
    messageTranscript(localById(b, bConvId).messages),
    "A's mirror of B matches B's initial local history",
  );
  assert.deepEqual(
    messageTranscript(bMirrorOfA.messages),
    messageTranscript(localById(a, aConvId).messages),
    "B's mirror of A matches A's initial local history",
  );

  // A sends into B's shared conversation: B's local conversation records it.
  const sentA = await a.sendPrompt(aMirrorOfB.id, "hello from A via shared");
  assert.equal(sentA.ok, true, sentA.error);
  const bLocalAfterA = await waitFor(() => {
    const conv = localById(b, bConvId);
    return conv &&
      conv.status === "idle" &&
      !conv.running &&
      !conv.pendingPermission &&
      conv.messages.some((m) => m.role === "user" && m.text === "hello from A via shared") &&
      conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((block) => block.type === "text"))
      ? conv
      : null;
  });
  const aMirrorAfterA = await waitFor(() => {
    const conv = sharedFor(a, bId);
    return conv && conv.status === "idle" && !conv.running && conv.messages.length === bLocalAfterA.messages.length ? conv : null;
  });
  assert.equal(
    aMirrorAfterA.messages.filter((m) => m.role === "user").at(-1)?.text,
    "hello from A via shared",
    "B's local conversation contains A's cross-peer prompt",
  );
  assert.deepEqual(
    messageTranscript(aMirrorAfterA.messages),
    messageTranscript(bLocalAfterA.messages),
    "A's mirror of B matches B's local conversation after A's prompt",
  );

  // B sends into A's shared conversation: A's local conversation records it.
  const sentB = await b.sendPrompt(bMirrorOfA.id, "hello from B via shared");
  assert.equal(sentB.ok, true, sentB.error);
  const aLocalAfterB = await waitFor(() => {
    const conv = localById(a, aConvId);
    return conv &&
      conv.status === "idle" &&
      !conv.running &&
      !conv.pendingPermission &&
      conv.messages.some((m) => m.role === "user" && m.text === "hello from B via shared") &&
      conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((block) => block.type === "text"))
      ? conv
      : null;
  });
  const bMirrorAfterB = await waitFor(() => {
    const conv = sharedFor(b, aId);
    return conv && conv.status === "idle" && !conv.running && conv.messages.length === aLocalAfterB.messages.length ? conv : null;
  });
  assert.equal(
    aLocalAfterB.messages.filter((m) => m.role === "user").at(-1)?.text,
    "hello from B via shared",
    "A's local conversation contains B's cross-peer prompt",
  );
  assert.deepEqual(
    messageTranscript(bMirrorAfterB.messages),
    messageTranscript(aLocalAfterB.messages),
    "B's mirror of A matches A's local conversation after B's prompt",
  );

  // Final cross-check both ways: each mirror equals the other side's local transcript.
  const bLocalFinal = localById(b, bConvId);
  const aMirrorFinal = sharedFor(a, bId);
  assert.deepEqual(messageTranscript(aMirrorFinal.messages), messageTranscript(bLocalFinal.messages));
  const aLocalFinal = localById(a, aConvId);
  const bMirrorFinal = sharedFor(b, aId);
  assert.deepEqual(messageTranscript(bMirrorFinal.messages), messageTranscript(aLocalFinal.messages));
  assert.deepEqual(
    aLocalFinal.messages.filter((m) => m.role === "user").map((m) => m.text),
    ["hello from A local", "hello from B via shared"],
  );
  assert.deepEqual(
    bLocalFinal.messages.filter((m) => m.role === "user").map((m) => m.text),
    ["hello from B local", "hello from A via shared"],
  );
  assert.ok(sharedText(aLocalFinal.messages).length > 0, "A's local conversation has assistant text");
  assert.ok(sharedText(bLocalFinal.messages).length > 0, "B's local conversation has assistant text");

  // Neither side keeps the other's conversation in its local conversation list.
  for (const [label, controller, ownConvId] of [["A", a, aConvId], ["B", b, bConvId]]) {
    const localConvs = controller.getSnapshot().conversations;
    assert.equal(localConvs.length, 1, `${label} has only its own local conversation`);
    assert.equal(localConvs[0].id, ownConvId);
    assert.ok(
      localConvs.every((conv) => !String(conv.id).startsWith("peer:")),
      `${label} local conversations never contain peer: ids`,
    );
  }
});

test("peer: a side that starts listening after pairing announces its endpoint and gets connected back", { timeout: 60000 }, async (t) => {
  const officialPluginsDir = isolateHome(t, "basic");
  const { controller: a } = makeController("a", t, officialPluginsDir);
  const { controller: b } = makeController("b", t, officialPluginsDir);
  await connectLocal(a);
  await connectLocal(b);

  // A owns a workspace conversation before pairing; B has none.
  const { ws: wsA, conversationId: aConvId } = await createLocalConversation(a, {
    title: "A 的工作区会话",
    prompt: "hello from A local",
  });
  const aMessageCount = localById(a, aConvId).messages.length;

  // Pairing with only B listening: A dials B, so A→B is up but B→A is not.
  const tcpB = await freePort();
  await enableListening(b, { port: tcpB, name: "B电脑", shareMode: "continue" });
  const begin = await a.beginPeerPair({ address: "127.0.0.1", port: tcpB });
  assert.equal(begin.ok, true, begin.error);
  const pending = await waitFor(() => b.getSnapshot().pendingPeerPairings.find((e) => e.pairingId === begin.pairingId) || null);
  assert.equal(b.approvePeerPairing(pending.pairingId).ok, true);
  const confirmed = await a.confirmPeerPair({ pairingId: begin.pairingId, code: pending.code });
  assert.equal(confirmed.ok, true, confirmed.error);
  const oneWay = await waitFor(() => {
    const aPeer = peerOf(a);
    const bPeer = peerOf(b);
    return aPeer && bPeer && aPeer.outgoing.online && bPeer.incoming.online && !aPeer.incoming.online && !bPeer.outgoing.online
      ? { aPeer, bPeer }
      : null;
  });
  assert.equal(oneWay.aPeer.online, true);
  assert.equal(oneWay.aPeer.incoming.online, false, "A is not listening yet");
  assert.equal(oneWay.bPeer.outgoing.online, false, "B has no endpoint for A yet");
  assert.equal(oneWay.bPeer.outgoing.shareMode, "off", "B has not synced A's catalog yet");
  assert.equal(oneWay.bPeer.incoming.online, true);
  const bId = oneWay.aPeer.id;
  const aId = oneWay.bPeer.id;

  // A starts listening and sharing after pairing. B learns A's endpoint through
  // peer.endpoint and auto-dials B→A without any connectPeer call.
  const tcpA = await freePort();
  assert.notEqual(tcpA, tcpB);
  const enabledA = await a.setPeerSettings({
    enabled: true,
    discoverable: false,
    port: tcpA,
    shareMode: "continue",
    name: "A电脑",
  });
  assert.equal(enabledA.ok, true, enabledA.error);

  const bothUp = await waitFor(() => {
    const aPeer = peerOf(a);
    const bPeer = peerOf(b);
    return aPeer &&
      bPeer &&
      aPeer.outgoing.online &&
      aPeer.incoming.online &&
      bPeer.outgoing.online &&
      bPeer.incoming.online
      ? { aPeer, bPeer }
      : null;
  });
  assert.equal(bothUp.aPeer.online, true);
  assert.equal(bothUp.bPeer.online, true);

  // B's saved endpoint for A now points at A's announced listen port, and B's
  // catalog sync pulled A's shared conversation.
  await waitFor(() => {
    const bPeer = peerOf(b);
    return bPeer.outgoing.port === tcpA && bPeer.outgoing.shareMode === "continue" && bPeer.outgoing.hostName
      ? true
      : false;
  });
  const bMirror = await waitFor(() => {
    const conv = sharedFor(b, aId);
    return conv && conv.shared.online && conv.messages.length === aMessageCount ? conv : null;
  });
  assert.equal(bMirror.id, `peer:${aId}:${aConvId}`);
  assert.equal(bMirror.shared.peerName, "A电脑");
  assert.equal(bMirror.shared.workspacePath, wsA);
  assert.deepEqual(messageTranscript(bMirror.messages), messageTranscript(localById(a, aConvId).messages));

  // A's outgoing to B is unaffected by its own listener coming up.
  const aPeerAfter = peerOf(a);
  assert.equal(aPeerAfter.id, bId);
  assert.equal(aPeerAfter.outgoing.online, true);
  assert.equal(aPeerAfter.outgoing.shareMode, "continue");
  assert.equal(aPeerAfter.incoming.online, true);
  assert.deepEqual(aPeerAfter.outgoing.workspaces, [], "B has no shared workspace of its own yet");
  assert.equal(a.getSnapshot().conversations.length, 1, "A keeps only its own local conversation");
  assert.equal(b.getSnapshot().conversations.length, 0, "B owns no local conversations in this setup");
  assert.ok(
    b.getSnapshot().conversations.every((conv) => !String(conv.id).startsWith("peer:")),
    "B's local conversations never contain peer: ids",
  );
});

test("peer: inbound and outgoing directions are independent (share mode, approval, disconnect, reconnect, unpair)", { timeout: 90000 }, async (t) => {
  const officialPluginsDir = isolateHome(t, "permission");
  const { controller: a } = makeController("a", t, officialPluginsDir);
  const { controller: b } = makeController("b", t, officialPluginsDir);
  await connectLocal(a);
  await connectLocal(b);

  // Empty local conversations are enough: cross prompts below trigger the mock
  // permission round-trip that exercises each direction's approval policy.
  const wsA = mkdtempSync(join(tmpdir(), "acp-remote-peer-ws-a-"));
  const wsB = mkdtempSync(join(tmpdir(), "acp-remote-peer-ws-b-"));
  const createdA = await a.createConversation({ harnessId: "mock", localWorkspace: wsA, title: "A 的会话" });
  const createdB = await b.createConversation({ harnessId: "mock", localWorkspace: wsB, title: "B 的会话" });
  assert.equal(createdA.ok, true, createdA.error);
  assert.equal(createdB.ok, true, createdB.error);
  const aConvId = createdA.id;
  const bConvId = createdB.id;

  const [aPort, bPort] = await distinctFreePorts();
  await pairDuplex({ a, b, aPort, bPort });
  const bId = peerOf(a).id; // B's identity as A records it (A→B target)
  const aId = peerOf(b).id; // A's identity as B records it (B→A target)

  const aSharedOfB = await waitFor(() => {
    const conv = sharedFor(a, bId);
    return conv && conv.shared.online ? conv : null;
  });
  const bSharedOfA = await waitFor(() => {
    const conv = sharedFor(b, aId);
    return conv && conv.shared.online ? conv : null;
  });
  assert.equal(aSharedOfB.id, `peer:${bId}:${bConvId}`);
  assert.equal(bSharedOfA.id, `peer:${aId}:${aConvId}`);

  // ---- 1. Read-only on B blocks only A's access to B; B can still access A. ----
  const readOnly = await b.setPeerSettings({ shareMode: "read" });
  assert.equal(readOnly.ok, true, readOnly.error);
  const aMirrorReadOnly = await waitFor(() => {
    const conv = sharedFor(a, bId);
    return conv && conv.shared.mode === "read" && conv.shared.readOnly === true && /只读/.test(String(conv.blockedReason))
      ? conv
      : null;
  });
  const readOnlySend = await a.sendPrompt(aMirrorReadOnly.id, "只读时不应发送");
  assert.equal(readOnlySend.ok, false);
  assert.match(String(readOnlySend.error), /只读/);
  assert.equal(localById(b, bConvId).messages.length, 0, "A's rejected read-only prompt never reaches B");

  // Meanwhile B→A keeps working: B's prompt triggers an owner-approval prompt on A.
  const promptFromB = "来自 B 的问候（A 审批）";
  const sentBtoA = await b.sendPrompt(bSharedOfA.id, promptFromB);
  assert.equal(sentBtoA.ok, true, sentBtoA.error);
  const bPending = await waitFor(() => {
    const conv = sharedFor(b, aId);
    return conv?.pendingPermission ? { conv, requestId: conv.pendingPermission.requestId } : null;
  });
  const aPending = await waitFor(() => {
    const conv = localById(a, aConvId);
    return conv?.pendingPermission ? { conv, requestId: conv.pendingPermission.requestId } : null;
  });
  const requestFromB = aPending.requestId;
  assert.equal(bPending.requestId, requestFromB, "both sides see the same permission requestId");
  assert.equal(peerOf(b).outgoing.approve, "owner", "A's policy for B is still owner-only");
  assert.equal(sharedFor(b, aId).shared.canApprove, false);
  const deniedB = await b.replyPermission(bSharedOfA.id, bPending.requestId, "allow_once");
  assert.equal(deniedB.ok, false);
  assert.match(String(deniedB.error), /对方电脑确认/);
  const allowB = bPending.conv.pendingPermission.options.find((o) => o.kind === "allow_once" || o.optionId === "allow_once");
  assert.ok(allowB);
  const approvedLocally = await a.replyPermission(aConvId, requestFromB, allowB.optionId);
  assert.equal(approvedLocally.ok, true, approvedLocally.error);
  const aLocalAfterB = await waitFor(() => {
    const conv = localById(a, aConvId);
    return conv &&
      conv.status === "idle" &&
      !conv.running &&
      !conv.pendingPermission &&
      conv.messages.some((m) => m.role === "user" && m.text === promptFromB) &&
      conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((block) => block.type === "text"))
      ? conv
      : null;
  });
  const bMirrorAfterB = await waitFor(() => {
    const conv = sharedFor(b, aId);
    return conv && conv.status === "idle" && !conv.running && conv.messages.length === aLocalAfterB.messages.length ? conv : null;
  });
  assert.deepEqual(
    messageTranscript(bMirrorAfterB.messages),
    messageTranscript(aLocalAfterB.messages),
    "B's mirror of A matches A's local conversation while B is read-only for A",
  );

  // ---- 2. Approval delegation on B affects only A's access to B. ----
  const continueB = await b.setPeerSettings({ shareMode: "continue" });
  assert.equal(continueB.ok, true, continueB.error);
  await waitFor(() => {
    const conv = sharedFor(a, bId);
    return conv && conv.shared.mode === "continue" && conv.shared.readOnly === false && conv.blockedReason === null;
  });

  const approve = b.setPeerApprove(aId, "peer");
  assert.equal(approve.ok, true, approve.error);
  await waitFor(() => peerOf(b).incoming.approve === "peer");
  await waitFor(() => peerOf(a).outgoing.approve === "peer");
  assert.equal(peerOf(b).outgoing.approve, "owner", "B's access to A stays owner-approval");
  assert.equal(peerOf(a).incoming.approve, "owner", "A's policy for B is independent of B's policy for A");
  await waitFor(() => sharedFor(a, bId).shared.canApprove === true);

  const promptFromA = "来自 A 的问候（B 审批）";
  const sentAtoB = await a.sendPrompt(aSharedOfB.id, promptFromA);
  assert.equal(sentAtoB.ok, true, sentAtoB.error);
  const aPendingForB = await waitFor(() => {
    const conv = sharedFor(a, bId);
    return conv?.pendingPermission ? { conv, requestId: conv.pendingPermission.requestId } : null;
  });
  const bLocalPending = await waitFor(() => {
    const conv = localById(b, bConvId);
    return conv?.pendingPermission ? { conv, requestId: conv.pendingPermission.requestId } : null;
  });
  const requestFromA = aPendingForB.requestId;
  assert.equal(bLocalPending.requestId, requestFromA, "B's local UI sees the same permission request");
  const allowA = aPendingForB.conv.pendingPermission.options.find((o) => o.kind === "allow_once" || o.optionId === "allow_once");
  assert.ok(allowA);
  const repliedByA = await a.replyPermission(aSharedOfB.id, requestFromA, allowA.optionId);
  assert.equal(repliedByA.ok, true, repliedByA.error);
  const bLocalAfterA = await waitFor(() => {
    const conv = localById(b, bConvId);
    return conv &&
      conv.status === "idle" &&
      !conv.running &&
      !conv.pendingPermission &&
      conv.messages.some((m) => m.role === "user" && m.text === promptFromA) &&
      conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((block) => block.type === "text"))
      ? conv
      : null;
  });
  const aMirrorAfterA = await waitFor(() => {
    const conv = sharedFor(a, bId);
    return conv && conv.status === "idle" && !conv.running && conv.messages.length === bLocalAfterA.messages.length ? conv : null;
  });
  assert.deepEqual(
    messageTranscript(aMirrorAfterA.messages),
    messageTranscript(bLocalAfterA.messages),
    "A's mirror of B matches B's local conversation after A's remote approval",
  );

  // ---- 3. disconnectPeer on A cuts only A→B; B→A stays online. ----
  assert.equal(a.disconnectPeer(bId).ok, true);
  await waitFor(() => {
    const aPeer = peerOf(a);
    const bPeer = peerOf(b);
    return aPeer.outgoing.online === false &&
      aPeer.outgoing.paused === true &&
      aPeer.incoming.online === true &&
      bPeer.incoming.online === false &&
      bPeer.outgoing.online === true &&
      bPeer.online === true
      ? true
      : false;
  });
  await waitFor(() => {
    const conv = sharedFor(a, bId);
    return conv && conv.shared.online === false && conv.shared.readOnly === true && /离线/.test(String(conv.blockedReason));
  });
  assert.equal(sharedFor(b, aId).shared.online, true, "B still reaches A while A's outgoing is paused");
  assert.equal(peerOf(a).online, true, "A still counts as online because B→A is up");
  const pausedText = "outgoing paused while incoming up";
  const pausedSend = await a.sendPrompt(aSharedOfB.id, pausedText);
  assert.equal(pausedSend.ok, true, pausedSend.error);
  assert.equal(pausedSend.queued, true, "the reverse connection must not bypass A's outgoing pause");
  const pausedPrompts = (conv) => conv.messages.filter((m) => m.role === "user" && m.text === pausedText);
  assert.equal(pausedPrompts(sharedFor(a, bId)).length, 1);
  assert.equal(pausedPrompts(localById(b, bConvId)).length, 0, "B receives nothing while A is paused");
  assert.equal(peerOf(a).outgoing.paused, true);

  const restoredOutgoing = await a.connectPeer(bId);
  assert.equal(restoredOutgoing.ok, true, restoredOutgoing.error);
  await waitFor(() => {
    const aPeer = peerOf(a);
    const bPeer = peerOf(b);
    return aPeer.outgoing.online === true &&
      aPeer.outgoing.paused === false &&
      aPeer.incoming.online === true &&
      bPeer.incoming.online === true &&
      bPeer.outgoing.online === true
      ? true
      : false;
  });
  await waitFor(() => sharedFor(a, bId)?.shared.online === true);
  const replayPermission = await waitFor(() => localById(b, bConvId)?.pendingPermission);
  assert.equal(pausedPrompts(localById(b, bConvId)).length, 1, "explicit reconnect delivers the prompt once");
  const replayApproval = await b.replyPermission(bConvId, replayPermission.requestId, allowA.optionId);
  assert.equal(replayApproval.ok, true, replayApproval.error);
  await waitFor(() => {
    const mirror = sharedFor(a, bId);
    return mirror?.status === "idle" && !mirror.running && !mirror.pendingPermission;
  });
  assert.equal(pausedPrompts(sharedFor(a, bId)).length, 1);
  assert.deepEqual(messageTranscript(sharedFor(a, bId).messages), messageTranscript(localById(b, bConvId).messages));

  // ---- 4. disconnectIncomingPeer on A cuts only B→A; A→B keeps working. ----
  assert.equal(a.disconnectIncomingPeer(bId).ok, true);
  await waitFor(() => {
    const aPeer = peerOf(a);
    const bPeer = peerOf(b);
    return aPeer.incoming.online === false &&
      aPeer.outgoing.online === true &&
      bPeer.outgoing.online === false &&
      bPeer.outgoing.paused === true &&
      bPeer.incoming.online === true
      ? true
      : false;
  });
  await waitFor(() => {
    const conv = sharedFor(b, aId);
    return conv && conv.shared.online === false && conv.shared.readOnly === true && /离线/.test(String(conv.blockedReason));
  });
  assert.equal(sharedFor(a, bId).shared.online, true, "A still reaches B while B's access to A is cut");
  const bDetachedPeer = peerOf(b);
  assert.equal(bDetachedPeer.outgoing.paused, true, "peer.detached pauses the peer's auto-reconnect");
  assert.equal(peerOf(a).online, true);

  const reconnectedIncoming = await a.reconnectIncomingPeer(bId);
  assert.equal(reconnectedIncoming.ok, true, reconnectedIncoming.error);
  assert.equal(reconnectedIncoming.connected, true, "reconnectIncomingPeer asks the peer to dial back in");
  await waitFor(() => {
    const aPeer = peerOf(a);
    const bPeer = peerOf(b);
    return aPeer.incoming.online === true &&
      aPeer.outgoing.online === true &&
      bPeer.outgoing.online === true &&
      bPeer.outgoing.paused === false &&
      bPeer.incoming.online === true
      ? true
      : false;
  });

  // ---- 5. A manual disconnect on B's own outgoing is respected by A's reconnectIncomingPeer. ----
  assert.equal(b.disconnectPeer(aId).ok, true);
  await waitFor(() => {
    const aPeer = peerOf(a);
    const bPeer = peerOf(b);
    return bPeer.outgoing.online === false &&
      bPeer.outgoing.paused === true &&
      aPeer.incoming.online === false &&
      aPeer.outgoing.online === true &&
      bPeer.incoming.online === true
      ? true
      : false;
  });
  const manualRespected = await a.reconnectIncomingPeer(bId);
  assert.equal(manualRespected.ok, true, manualRespected.error);
  assert.equal(manualRespected.connected, false, "the peer's manual pause is not bypassed by peer.reconnect");
  assert.equal(peerOf(b).outgoing.online, false);
  assert.equal(peerOf(b).outgoing.paused, true);
  assert.equal(peerOf(a).incoming.online, false);
  const manualReconnect = await b.connectPeer(aId);
  assert.equal(manualReconnect.ok, true, manualReconnect.error);
  await waitFor(() => {
    const aPeer = peerOf(a);
    const bPeer = peerOf(b);
    return aPeer.incoming.online === true &&
      bPeer.outgoing.online === true &&
      bPeer.outgoing.paused === false &&
      aPeer.outgoing.online === true &&
      bPeer.incoming.online === true
      ? true
      : false;
  });

  // ---- 6. Unpairing from A clears both sides' trust records and shared mirrors. ----
  assert.equal(a.unpairPeer(bId).ok, true);
  assert.deepEqual(a.getSnapshot().peers, []);
  assert.deepEqual(a.getSnapshot().sharedConversations, []);
  await waitFor(() => b.getSnapshot().peers.length === 0 && b.getSnapshot().sharedConversations.length === 0);
  assert.equal(a.getSnapshot().peerSettings.enabled, true, "unpairing keeps A listening");
  assert.equal(b.getSnapshot().peerSettings.enabled, true, "unpairing keeps B listening");
  for (const [label, controller, convId] of [["A", a, aConvId], ["B", b, bConvId]]) {
    const localConvs = controller.getSnapshot().conversations;
    assert.equal(localConvs.length, 1, `${label} keeps its own local conversation`);
    assert.equal(localConvs[0].id, convId);
    assert.ok(localConvs[0].messages.length >= 2, `${label} keeps its local history`);
    assert.ok(
      localConvs.every((conv) => !String(conv.id).startsWith("peer:")),
      `${label} local conversations never contain peer: ids`,
    );
  }
});

test("peer: lazy mirror fetches shared history only when a conversation is opened", { timeout: 60000 }, async (t) => {
  const officialPluginsDir = isolateHome(t, "basic");
  const { controller: c } = makeController("c", t, officialPluginsDir);
  const { controller: a } = makeController("a", t, officialPluginsDir);
  await connectLocal(c);
  await connectLocal(a);
  const { ws: wsC, conversationId: cConvId } = await createLocalConversation(c, { prompt: "hello from C" });
  const cBefore = c.getSnapshot().conversations.find((item) => item.id === cConvId);
  const cMessageCount = cBefore.messages.length;
  a.peerLazyHistory = true;
  const discoveryPort = await freeUdpPort();
  const tcpPort = await freePort();
  const { peerId } = await pairAndConnect({ a, c, discoveryPort, tcpPort });
  const shared = await waitFor(() => {
    const conv = sharedFor(a, peerId);
    return conv && conv.shared.online ? conv : null;
  });
  assert.equal(shared.id, `peer:${peerId}:${cConvId}`);
  assert.equal(shared.messageCount, cMessageCount, "catalog summary supplies the count before history loads");
  assert.equal(shared.messages.length, 0, "catalog sync must not eagerly download every history");
  const requests = [];
  const original = a.peerClient.request.bind(a.peerClient);
  a.peerClient.request = (peerIdArg, method, params, timeout) => {
    requests.push(method);
    return original(peerIdArg, method, params, timeout);
  };
  const result = await a.getConversationMessages(shared.id, { limit: 50 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.messages.length, cMessageCount);
  assert.ok(requests.includes("conversation.history"), "opening the conversation loads its history on demand");
  assert.equal(sharedFor(a, peerId).messages.length, cMessageCount);
});

test("peer: shared conversations carry attachments and preview reads back through the peer", { timeout: 60000 }, async (t) => {
  const officialPluginsDir = isolateHome(t, "composer");
  const { controller: a } = makeController("a", t, officialPluginsDir);
  const { controller: b } = makeController("b", t, officialPluginsDir);
  await connectLocal(a);
  await connectLocal(b);
  await createLocalConversation(a, { title: "A 的共享会话", prompt: "hello from A" });
  const { conversationId: bConvId } = await createLocalConversation(b, { title: "B 的共享会话", prompt: "hello from B" });
  const [aPort, bPort] = await distinctFreePorts();
  const { aPeer } = await pairDuplex({ a, b, aPort, bPort });
  const bId = aPeer.id;
  const shared = await waitFor(() => {
    const conv = sharedFor(a, bId);
    return conv && conv.shared.online && conv.shared.mode === "continue" ? conv : null;
  });
  assert.equal(shared.promptCapabilities?.attachments, true, "owner prompt capabilities reach the guest mirror");
  const files = [
    { name: "note.txt", mimeType: "text/plain", data: Buffer.from("hello attach").toString("base64") },
    { name: "shot.png", mimeType: "image/png", data: Buffer.from([0, 128, 255]).toString("base64") },
  ];
  const sent = await a.sendPrompt(shared.id, "附件测试", files);
  assert.equal(sent.ok, true, sent.error);
  const owner = await waitFor(() => {
    const conv = localById(b, bConvId);
    const message = conv?.messages.findLast((item) => item.role === "user" && item.text?.includes("附件测试"));
    return conv && conv.status === "idle" && message?.attachments?.length === 2 ? { conv, message } : null;
  });
  assert.deepEqual(
    owner.message.attachments.map(({ name, mimeType, size }) => [name, mimeType, size]),
    [["note.txt", "text/plain", 12], ["shot.png", "image/png", 3]],
  );
  const authoritativeMirror = () => {
    const conv = sharedFor(a, bId);
    const message = conv?.messages.findLast((item) => item.role === "user" && item.text?.includes("附件测试"));
    if (!conv || conv.status !== "idle" || conv.running || message?.attachments?.length !== 2) return null;
    // The guest shows optimistic pending-* attachments until the owner's
    // authoritative message arrives; wait for the real attachment ids.
    const ownerIds = new Set(owner.message.attachments.map((item) => item.id));
    return message.attachments.every((item) => ownerIds.has(item.id)) ? { conv, message } : null;
  };
  let mirror;
  try {
    mirror = await waitFor(authoritativeMirror, { timeoutMs: 15000 });
  } catch {
    // The automatic post-turn refresh can lose a race on slow CI runners;
    // fetch the acknowledged history explicitly and verify the same result.
    const loaded = await a.loadSharedConversationHistory(shared.id);
    assert.equal(loaded.ok, true, loaded.error);
    mirror = await waitFor(authoritativeMirror, { timeoutMs: 10000 });
  }
  const note = mirror.message.attachments.find((item) => item.name === "note.txt");
  const image = mirror.message.attachments.find((item) => item.name === "shot.png");
  const notePreview = await a.readMessageAttachment(shared.id, note.id);
  assert.equal(notePreview.ok, true, notePreview.error);
  assert.equal(notePreview.file.kind, "text");
  assert.equal(notePreview.file.text, "hello attach");
  const imagePreview = await a.readMessageAttachment(shared.id, image.id);
  assert.equal(imagePreview.ok, true, imagePreview.error);
  assert.equal(imagePreview.file.kind, "image");
  assert.equal(imagePreview.file.base64, files[1].data);
});

test("peer: shared drafts load and apply owner-approved options before the first prompt", { timeout: 60000 }, async t => {
  const root = isolateHome(t, "composer");
  const { controller: guest } = makeController("guest", t, root);
  const { controller: owner } = makeController("owner", t, root);
  await connectLocal(guest);
  await connectLocal(owner);
  await createLocalConversation(guest, { prompt: "" });
  const { ws: ownerWorkspace } = await createLocalConversation(owner, { prompt: "" });
  writeFileSync(join(ownerWorkspace, "owner-note.txt"), "shared note\n");
  const [aPort, bPort] = await distinctFreePorts();
  const { aPeer } = await pairDuplex({ a: guest, b: owner, aPort, bPort });
  const input = { peerId: aPeer.id, workspaceId: owner.peerWorkspaces()[0].id, harnessId: "mock" };
  const config = (result) => Object.fromEntries(result.configOptions.map(o => [o.id, o.currentValue]));

  const loaded = await guest.configureSharedConversation(input);
  assert.equal(loaded.ok, true, loaded.error);
  assert.deepEqual(config(loaded), { model: "mock-model", reasoning_effort: "medium" });
  assert.deepEqual(
    loaded.availableCommands?.map((command) => command.name),
    ["review"],
    "shared draft probe returns owner-approved commands",
  );
  assert.equal(loaded.agentInfo?.name, "qc-mock-acp-agent");
  const draftListing = await guest.listDraftWorkspaceFiles(
    { peerId: aPeer.id, workspaceId: input.workspaceId },
    "",
  );
  assert.equal(draftListing.ok, true, draftListing.error);
  assert.ok(draftListing.entries.some((entry) => entry.name === "owner-note.txt"));

  const selections = [{ id: "model", currentValue: "mock-model-pro" }, { id: "reasoning_effort", currentValue: "high" }];
  const preview = await guest.configureSharedConversation({ ...input, selections });
  assert.equal(preview.ok, true, preview.error);
  assert.deepEqual(config(preview), { model: "mock-model-pro", reasoning_effort: "high" });
  assert.equal(owner.state.conversations.length, 1, "the option probe does not add a conversation");

  const managed = [{ id: "permission_mode", currentValue: "default" }];
  await assert.rejects(owner.peerConfigureConversation({ ...input, selections: managed }), { code: "EPERM" });
  await assert.rejects(owner.peerCreateConversation({ ...input, initialOptions: managed }), { code: "EPERM" });
  await assert.rejects(owner.peerConfigureConversation({ ...input, selections: Array(17).fill(selections[0]) }), { code: "EINVAL" });

  const created = await guest.createSharedConversation({ ...input, initialOptions: selections });
  assert.equal(created.ok, true, created.error);
  const mirror = guest.getSnapshot().sharedConversations.find(c => c.id === created.conversationId);
  assert.deepEqual(config(mirror), { model: "mock-model-pro", reasoning_effort: "high" });
  assert.equal(owner.state.conversations.length, 2);

  delete owner.peerServer.handlers["conversation.configure"];
  assert.deepEqual(await guest.configureSharedConversation(input), { ok: true, configOptions: [] });
  const sent = await guest.sendPrompt(created.conversationId, "hello from the draft");
  assert.equal(sent.ok, true, sent.error);

  owner.peerStore.setSettings({ shareMode: "read" });
  await assert.rejects(owner.peerConfigureConversation(input), { code: "EPERM" });
  await assert.rejects(owner.peerCreateConversation(input), { code: "EPERM" });
});

test("peer: live capabilities while idle, command withdrawal, creation and permission fences", { timeout: 60000 }, async t => {
  const root = isolateHome(t, "composer");
  const { controller: a } = makeController("guest", t, root);
  const { controller: b } = makeController("owner", t, root);
  await connectLocal(a);
  await connectLocal(b);
  await createLocalConversation(a, { prompt: "" });
  const { conversationId } = await createLocalConversation(b, { prompt: "" });
  const [aPort, bPort] = await distinctFreePorts();
  const { aPeer } = await pairDuplex({ a, b, aPort, bPort });
  const peerId = aPeer.id;
  const id = sharedFor(a, peerId).id;
  const conv = b.findConversation(conversationId);
  const ws = b.peerWorkspaces()[0];
  const harnesses = b.connectionFor(conv.profileId).info.harnesses;
  harnesses.push({ id: "private", name: "Private", kind: "private", available: true, creatable: false });
  assert.equal(b.peerWorkspaces()[0].harnesses.find(h => h.id === "private").creatable, false);
  for (const harnessId of ["private", "removed"]) {
    await assert.rejects(b.peerCreateConversation({ workspaceId: ws.id, harnessId }), { code: "EINVAL" });
  }
  assert.equal(sharedFor(a, peerId).capabilityVersion, 1);
  const ready = await a.connectSession(id);
  assert.equal(ready.ok, true, ready.error);
  await waitFor(() => b.peerAttachments.get(conversationId)?.size);
  const publish = (version, names) => b.applyUpdate(conv, null, {
    sessionUpdate: "available_commands_update",
    availableCommandsVersion: version,
    availableCommands: names.map(name => ({ name, description: name })),
  });
  publish(101, ["compact", "logout"]);
  await waitFor(() => sharedFor(a, peerId).availableCommands?.[0]?.name === "compact");
  assert.equal(sharedFor(a, peerId).availableCommands.length, 1);
  assert.equal(sharedFor(a, peerId).running, false);
  const ok = await a.sendPrompt(id, "/compact");
  assert.equal(ok.ok, true, ok.error);
  await waitFor(() => !sharedFor(a, peerId).running && conv.messages.some(m => m.text === "/compact"));
  publish(102, []);
  publish(101, ["compact"]);
  await waitFor(() => sharedFor(a, peerId).availableCommands?.length === 0);
  const before = conv.messages.length;
  assert.equal((await a.sendPrompt(id, "/compact with focus")).ok, false);
  await assert.rejects(b.peerSessionPrompt({ conversationId, text: "/compact" }), { code: "EUNSUPPORTED" });
  assert.equal(conv.messages.length, before);
  await assert.rejects(b.peerSessionSetOption({ conversationId, configId: "permission_mode", value: "bypassPermissions" }), { code: "EPERM" });
  await assert.rejects(b.peerSessionSetOption({ conversationId, configId: "model", value: "unknown" }), { code: "EPERM" });
  b.peerStore.setSettings({ shareMode: "read" });
  await assert.rejects(b.peerSessionCapabilities({ conversationId }), { code: "EPERM" });
});
