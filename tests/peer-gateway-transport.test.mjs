// End-to-end remote gateway migration test: two real Controllers pair and
// sync a shared conversation through the built-in gateway transport provider
// running in the dedicated binary transport worker, against the production
// gateway router protocol (legacy acp-gateway/2 auth + {list} + 35-byte frames).

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { freePort, writeMockHarnessPlugin } from "./helpers.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { startGatewayRouter } from "../gateway/router.mjs";
import {
  attachGatewayAdapter,
  disconnectGateway,
  gateway,
} from "../gateway/native.mjs";

const hostScriptPath = fileURLToPath(new URL("../host/host.mjs", import.meta.url));

async function waitFor(fn, { timeoutMs = 20000, intervalMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error("waitFor timed out");
}

function isolateHome(t, scenario) {
  const home = mkdtempSync(join(tmpdir(), "acp-remote-gateway-home-"));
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

function makeController(name, t, officialPluginsDir) {
  const dir = mkdtempSync(join(tmpdir(), `acp-remote-gateway-${name}-`));
  const controller = new Controller({
    statePath: join(dir, "state.json"),
    hostScriptPath,
    officialPluginsDir,
  });
  controller.load();
  t.after(() => controller.dispose());
  return controller;
}

async function connectLocal(controller) {
  const result = await controller.connectProfile({ mode: "local" });
  assert.equal(result.ok, true, result.error);
}

async function enableGateway(controller, url) {
  await controller.network.connectGateway({ address: url });
  attachGatewayAdapter(controller, controller.network);
}

test("remote gateway transport provider: 真实网关协议完成配对、双向连接和共享会话同步", { timeout: 60000 }, async (t) => {
  const router = await startGatewayRouter({ host: "127.0.0.1", port: 0 });
  t.after(() => router.close());
  const gatewayUrl = `ws://127.0.0.1:${router.port}/acp-peer`;
  const officialPluginsDir = isolateHome(t, "basic");
  const a = makeController("a", t, officialPluginsDir);
  const b = makeController("b", t, officialPluginsDir);
  await connectLocal(a);
  await connectLocal(b);

  const wsB = mkdtempSync(join(tmpdir(), "acp-remote-gateway-ws-"));
  const created = await b.createConversation({ harnessId: "mock", localWorkspace: wsB, title: "B 的共享会话" });
  assert.equal(created.ok, true, created.error);
  const sent = await b.sendPrompt(created.id, "hello from B through gateway");
  assert.equal(sent.ok, true, sent.error);
  await waitFor(() => {
    const conv = b.getSnapshot().conversations.find((item) => item.id === created.id);
    return conv &&
      conv.status === "idle" &&
      conv.messages.some((m) => m.role === "assistant" && (m.blocks || []).some((block) => block.type === "text"))
      ? conv
      : null;
  });

  const [aPort, bPort] = [await freePort(), await freePort()];
  const aSettings = await a.setPeerSettings({
    enabled: true,
    discoverable: false,
    shareMode: "continue",
    port: aPort,
    name: "A电脑",
  });
  assert.equal(aSettings.ok, true, aSettings.error);
  const bSettings = await b.setPeerSettings({
    enabled: true,
    discoverable: false,
    shareMode: "continue",
    port: bPort,
    name: "B电脑",
  });
  assert.equal(bSettings.ok, true, bSettings.error);

  await enableGateway(a, gatewayUrl);
  await enableGateway(b, gatewayUrl);
  await waitFor(() =>
    [a, b].every((device) =>
      device.network
        .builtinGatewayNodes()
        .some(
          (node) =>
            node.id === (device === a ? b : a).peerStore.identity.peerId &&
            node.enabled === true,
        ),
    ),
  );
  const aStatus = a.network.builtinGatewayStatus();
  assert.equal(aStatus.active, true);
  assert.equal(aStatus.online, true);
  const pong = await a.network.pingNode(b.peerStore.identity.peerId);
  assert.equal(pong.nodeId, b.peerStore.identity.peerId);
  assert.equal(pong.name, "B电脑");

  const begin = await a.beginPeerPair({
    address: b.peerStore.identity.peerId + ".acp.invalid",
    port: bPort,
  });
  assert.equal(begin.ok, true, begin.error);
  assert.ok(begin.pairingId);
  const pending = await waitFor(() => {
    const list = b.getSnapshot().pendingPeerPairings;
    return list.find((entry) => entry.pairingId === begin.pairingId) || list[0] || null;
  });
  assert.ok(pending);
  assert.match(String(pending.code), /^\d{6}$/);
  assert.equal(pending.peerName, "A电脑");
  assert.equal(b.approvePeerPairing(pending.pairingId).ok, true);
  const confirmed = await a.confirmPeerPair({ pairingId: begin.pairingId, code: pending.code });
  assert.equal(confirmed.ok, true, confirmed.error);
  assert.equal(confirmed.connected, true, confirmed.connectError);

  const linked = await waitFor(() => {
    const aPeer = a.getSnapshot().peers[0];
    const bPeer = b.getSnapshot().peers[0];
    if (!aPeer || !bPeer) return null;
    return aPeer.outgoing.online &&
      aPeer.incoming.online &&
      bPeer.outgoing.online &&
      bPeer.incoming.online
      ? { aPeer, bPeer }
      : null;
  });
  assert.equal(linked.aPeer.name, "B电脑");
  assert.equal(linked.bPeer.name, "A电脑");

  // B's shared conversation mirrors on A through the migrated gateway channel.
  const bId = linked.aPeer.id;
  const mirror = await waitFor(() => {
    const conv = a
      .getSnapshot()
      .sharedConversations.find((entry) => entry.shared.peerId === bId);
    return conv && conv.messages.length >= 2 && conv.shared.online ? conv : null;
  });
  assert.equal(mirror.id, `peer:${bId}:${created.id}`);
  assert.ok(
    mirror.messages.some(
      (message) =>
        message.role === "assistant" &&
        (message.blocks || []).some((block) => block.type === "text"),
    ),
  );

  // Reverse direction also works: A sends a prompt into B's conversation.
  const reply = await a.sendPrompt(mirror.id, "hello from A through gateway");
  assert.equal(reply.ok, true, reply.error);
  await waitFor(() =>
    b
      .getSnapshot()
      .conversations.find((entry) => entry.id === created.id)
      ?.messages.some((message) => message.role === "user" && message.text === "hello from A through gateway"),
  );

  await disconnectGateway(a);
  await disconnectGateway(b);
  assert.equal(a.peerStore.gateway, undefined);
  assert.equal(b.peerStore.gateway, undefined);
  assert.equal(a.network.builtinGatewayStatus().active, false);
});

test("gateway control adapter validates HTTPS and forwards dial to NetworkService", async () => {
  const calls = [];
  const nodes = [
    {
      id: "p_0123456789abcdef",
      name: "peer",
      platform: "linux",
      enabled: true,
      publicKey: "pub",
      capabilities: [{ pluginId: "p", id: "cap", kind: "compute.tool" }],
    },
  ];
  const network = {
    gatewayConfig: null,
    builtinGatewayNodes: () => nodes,
    builtinGatewayStatus: () => ({ active: true, online: true, address: "https://example.test/acp-peer", nodes }),
    connectGateway: async ({ address }) => {
      calls.push(["connect", address]);
      network.gatewayConfig = { address };
      return network.builtinGatewayStatus();
    },
    disconnectGateway: async () => {
      calls.push(["disconnect"]);
      network.gatewayConfig = null;
      return { active: false, nodes: [] };
    },
    openChannel: async (peerId, options) => {
      calls.push(["open", peerId, options]);
      return { fakeChannel: true };
    },
  };
  const owner = { peerStore: {}, network };
  await assert.rejects(
    () => gateway(owner, { address: "http://127.0.0.1:1/acp-peer" }),
    /HTTPS/,
  );
  const status = await gateway(owner, { address: "https://example.test/acp-peer" });
  assert.equal(status.active, true);
  assert.equal(status.online, true);
  assert.deepEqual(calls[0], ["connect", "https://example.test/acp-peer"]);
  assert.equal(owner.peerStore.gateway.nodes[0].id, "p_0123456789abcdef");
  const channel = await owner.peerStore.gateway.dial("p_0123456789abcdef");
  assert.equal(channel.fakeChannel, true);
  assert.deepEqual(calls[1], ["open", "p_0123456789abcdef", { kind: "peer" }]);
  assert.equal((await gateway(owner)).online, true);
  const off = await gateway(owner, null);
  assert.equal(off.active, false);
  assert.equal(owner.peerStore.gateway, undefined);
  assert.equal(calls.at(-1)[0], "disconnect");
});
