import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freeUdpPort } from "./helpers.mjs";
import {
  encodeProbe,
  encodeAnnounce,
  parseDiscovery,
  broadcastTargets,
  unicastSweepTargets,
  planProbeBatches,
  PeerResponder,
  scanPeers,
} from "../electron/lib/peer/peer-discovery.mjs";
import { PeerStore } from "../electron/lib/peer/peer-store.mjs";
import {
  PEER_PROTOCOL,
  PeerError,
  authProof,
  buildTranscript,
  decryptJson,
  directionKeys,
  encryptJson,
  generateEphemeral,
  generateIdentity,
  hmacHex,
  makePairCode,
  okProof,
  pairAcceptedProof,
  pairConfirmProof,
  pairKey,
  peerIdFromPublicKey,
  safeEqual,
  sealWithKey,
  sessionKey,
  sharedSecret,
  signText,
  verifyText,
} from "../electron/lib/peer/peer-protocol.mjs";

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test("peer protocol: identity, signatures, pairing proofs and session encryption", () => {
  const alice = generateIdentity({ name: "Alice" });
  const bob = generateIdentity({ name: "Bob" });
  assert.match(alice.peerId, /^p_[0-9a-f]{16}$/);
  assert.equal(peerIdFromPublicKey(alice.identityPub), alice.peerId);
  assert.notEqual(alice.peerId, bob.peerId);

  // Ed25519 signatures verify, tampered text fails.
  const sig = signText(alice.identityPriv, "hello|world");
  assert.equal(verifyText(alice.identityPub, "hello|world", sig), true);
  assert.equal(verifyText(alice.identityPub, "hello|worlD", sig), false);
  assert.equal(verifyText(bob.identityPub, "hello|world", sig), false);
  assert.equal(verifyText(alice.identityPub, "hello|world", "not-base64"), false);

  // X25519 ECDH agrees on both sides; pairing proofs are HMACs over the code.
  const ephA = generateEphemeral();
  const ephB = generateEphemeral();
  const sharedA = sharedSecret(ephA.privateKey, ephB.publicKey);
  const sharedB = sharedSecret(ephB.privateKey, ephA.publicKey);
  assert.deepEqual(sharedA, sharedB);
  const pairingId = "pair-1";
  const keyA = pairKey(sharedA, pairingId);
  const keyB = pairKey(sharedB, pairingId);
  assert.deepEqual(keyA, keyB);
  const code = "123456";
  assert.equal(pairConfirmProof(keyA, pairingId, code), pairConfirmProof(keyB, pairingId, code));
  assert.notEqual(pairConfirmProof(keyA, pairingId, code), pairConfirmProof(keyB, pairingId, "654321"));
  assert.equal(pairAcceptedProof(keyA, pairingId, code), pairAcceptedProof(keyB, pairingId, code));
  assert.equal(safeEqual(pairConfirmProof(keyA, pairingId, code), pairConfirmProof(keyB, pairingId, code)), true);
  assert.equal(safeEqual("a", "ab"), false);
  assert.ok(makePairCode().match(/^\d{6}$/));

  // Session transcript + keys + auth proofs are symmetric.
  const transcript = buildTranscript({
    aPeerId: alice.peerId,
    bPeerId: bob.peerId,
    aEphPub: ephA.publicKey,
    bEphPub: ephB.publicKey,
    aNonce: "nonceA",
    bNonce: "nonceB",
  });
  const sessionA = sessionKey(sharedA, "nonceA", "nonceB");
  const sessionB = sessionKey(sharedB, "nonceA", "nonceB");
  assert.deepEqual(sessionA, sessionB);
  assert.equal(authProof(sessionA, transcript, "token"), authProof(sessionB, transcript, "token"));
  assert.equal(okProof(sessionA, transcript, "token"), okProof(sessionB, transcript, "token"));
  assert.equal(hmacHex(keyA, "x").length, 64);

  // Record layer: directional keys, sequence in AAD, tamper detection.
  const a = directionKeys(sessionA);
  const b = directionKeys(sessionB);
  assert.deepEqual(a.c2s, b.c2s);
  assert.deepEqual(a.s2c, b.s2c);
  assert.notDeepEqual(a.c2s, a.s2c);
  const frame = encryptJson(a.c2s, { t: "req", id: 1, method: "peer.info" }, { seq: 1, dir: "c2s" });
  assert.equal(frame.n, 1);
  assert.deepEqual(decryptJson(b.c2s, frame, { dir: "c2s" }), { t: "req", id: 1, method: "peer.info" });
  // Wrong direction / sequence / ciphertext must fail authentication.
  assert.throws(() => decryptJson(b.s2c, frame, { dir: "s2c" }));
  assert.throws(() => decryptJson(b.c2s, { ...frame, n: 2 }, { dir: "c2s" }));
  const raw = Buffer.from(frame.d, "base64");
  raw[raw.length - 1] ^= 0xff;
  assert.throws(() => decryptJson(b.c2s, { n: 1, d: raw.toString("base64") }, { dir: "c2s" }));
  // Sealed payload (pair.accepted) roundtrip.
  const sealed = sealWithKey(keyA, { token: "t" });
  assert.deepEqual(sealWithKey(keyB, { token: "t" }) && decryptJson(keyB, { n: 0, d: sealed }, { aadOverride: "acp-peer/pair-accepted" }), { token: "t" });
  assert.throws(() => decryptJson(keyB, { n: 0, d: sealed }, { aadOverride: "other" }));
  assert.ok(new PeerError("EINVAL", "x").code === "EINVAL");
  assert.equal(PEER_PROTOCOL, 1);
});

test("peer discovery: wire format and target selection", () => {
  const probe = parseDiscovery(encodeProbe());
  assert.equal(probe.t, "probe");
  assert.ok(probe.nonce.length > 0);
  const announce = parseDiscovery(
    encodeAnnounce({
      peerId: "p_abc",
      name: "Peer's PC",
      hostname: "peer-host",
      platform: "win32",
      port: 45872,
      nonce: "n1",
      expiresAt: 12345,
    }),
  );
  assert.deepEqual(announce, {
    t: "announce",
    peerId: "p_abc",
    name: "Peer's PC",
    hostname: "peer-host",
    platform: "win32",
    port: 45872,
    expiresAt: 12345,
  });
  assert.equal(parseDiscovery("not json"), null);
  assert.equal(parseDiscovery(JSON.stringify({ t: "probe", v: 99, nonce: "x" })), null);
  assert.equal(parseDiscovery(JSON.stringify({ t: "announce", v: 1, peerId: "p", port: 0 })), null);
  assert.equal(parseDiscovery(encodeAnnounce({ peerId: "", name: "x", port: 45872 })), null);

  // Broadcast targets: directed broadcast per IPv4 interface plus global/loopback.
  const ifaces = {
    lo: [{ family: "IPv4", internal: true, address: "127.0.0.1", netmask: "255.0.0.0" }],
    eth0: [{ family: "IPv4", internal: false, address: "192.168.1.23", netmask: "255.255.255.0" }],
    wlan0: [{ family: "IPv4", internal: false, address: "10.0.5.9", netmask: "255.255.0.0" }],
    linklocal: [{ family: "IPv4", internal: false, address: "169.254.3.4", netmask: "255.255.0.0" }],
    v6: [{ family: "IPv6", internal: false, address: "fe80::1", netmask: "ffff:ffff:ffff:ffff::" }],
  };
  assert.deepEqual(broadcastTargets(ifaces).sort(), ["10.0.255.255", "127.0.0.1", "192.168.1.255", "255.255.255.255"].sort());

  // Unicast sweep: only /24 or smaller subnets, skipping self and network/broadcast.
  const sweep = unicastSweepTargets(ifaces);
  assert.ok(sweep.includes("192.168.1.1"));
  assert.ok(sweep.includes("192.168.1.254"));
  assert.ok(!sweep.includes("192.168.1.23"), "own address is skipped");
  assert.ok(!sweep.includes("192.168.1.0") && !sweep.includes("192.168.1.255"), "network/broadcast skipped");
  assert.ok(!sweep.some((ip) => ip.startsWith("10.0.")), "/16 subnets are not swept");
  assert.ok(!sweep.some((ip) => ip.startsWith("169.254.")), "link-local is never swept");
  assert.ok(sweep.length <= 254);
  const capped = unicastSweepTargets(
    { eth0: [{ family: "IPv4", internal: false, address: "10.1.2.3", netmask: "255.255.255.0" }] },
    { maxHosts: 10 },
  );
  assert.equal(capped.length, 10);

  // Probe planning: a /24 sweep to both discovery ports is spread across
  // several sockets so no single UDP send queue overflows (a peer at a high
  // address would otherwise be probed too late / dropped).
  const jobs = [];
  for (let i = 1; i <= 254; i++) {
    for (const port of [45871, 45873]) jobs.push([`10.0.0.${i}`, port]);
  }
  const batches = planProbeBatches(jobs);
  assert.equal(batches.length, 8, "508 probes are split over 8 sockets");
  assert.ok(batches.every((batch) => batch.length > 0 && batch.length <= 64), "each socket sends at most 64 probes");
  assert.deepEqual(
    batches.flat().map((job) => job.join(":")).sort(),
    jobs.map((job) => job.join(":")).sort(),
    "every probe job is sent exactly once",
  );
  assert.equal(planProbeBatches([["127.0.0.1", 45871]]).length, 1, "a small explicit target list uses one socket");
});

test("peer discovery: responder answers a loopback probe", { timeout: 15000 }, async () => {
  const discoveryPort = await freeUdpPort();
  const responder = new PeerResponder({
    peerId: "p_loopback",
    name: "Loopback Owner",
    hostname: "loop",
    platform: "linux",
    tcpPort: 45872,
    discoveryPort,
  });
  const started = await responder.start();
  assert.equal(started, true);
  try {
    const found = await scanPeers({
      selfPeerId: "p_scanner",
      targets: ["127.0.0.1"],
      discoveryPort,
      timeoutMs: 2000,
    });
    assert.equal(found.length, 1);
    assert.equal(found[0].peerId, "p_loopback");
    assert.equal(found[0].name, "Loopback Owner");
    assert.equal(found[0].port, 45872);
    // A scanner never reports itself.
    const self = await scanPeers({
      selfPeerId: "p_loopback",
      targets: ["127.0.0.1"],
      discoveryPort,
      timeoutMs: 1200,
    });
    assert.deepEqual(self, []);
  } finally {
    responder.stop();
  }
});

test("peer discovery: a peer at the end of a long target list is still found", { timeout: 15000 }, async () => {
  const discoveryPort = await freeUdpPort();
  const responder = new PeerResponder({
    peerId: "p_last",
    name: "Last Target",
    hostname: "loop",
    platform: "linux",
    tcpPort: 45872,
    discoveryPort,
  });
  assert.equal(await responder.start(), true);
  try {
    // 130 dummy loopback hosts + the responder last => 262 probe jobs, which
    // planProbeBatches spreads over 5 sockets; the reply from the last target
    // must still reach a scanner socket.
    const targets = [];
    for (let i = 2; i <= 131; i++) targets.push(`127.0.0.${i}`);
    targets.push("127.0.0.1");
    const found = await scanPeers({
      selfPeerId: "p_scanner",
      targets,
      discoveryPort,
      timeoutMs: 2000,
    });
    assert.equal(found.length, 1);
    assert.equal(found[0].peerId, "p_last");
    assert.equal(found[0].name, "Last Target");
  } finally {
    responder.stop();
  }
});

test("peer store: enabling the listener shares workspaces; legacy enabled+off migrates", () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-peer-store-"));
  const store = new PeerStore({ stateDir: dir }).load();
  assert.equal(store.settings.enabled, false);
  assert.equal(store.settings.shareMode, "off");

  // Turning on the listener without picking a mode means "share", so a guest
  // that pairs and auto-connects gets C's workspaces instead of an empty list.
  store.setSettings({ enabled: true, discoverable: true });
  assert.equal(store.settings.shareMode, "continue");
  // An explicit read-only choice is kept.
  store.setSettings({ shareMode: "read" });
  assert.equal(store.settings.shareMode, "read");
  store.setSettings({ enabled: false, discoverable: false });
  assert.equal(store.settings.enabled, false);

  // Older builds persisted enabled=true with shareMode="off"; loading that
  // state upgrades it to "continue" so connected peers see the workspaces.
  const file = join(dir, "peers.json");
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  parsed.settings.enabled = true;
  parsed.settings.shareMode = "off";
  writeFileSync(file, JSON.stringify(parsed));
  const reloaded = new PeerStore({ stateDir: dir }).load();
  assert.equal(reloaded.settings.shareMode, "continue");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).settings.shareMode, "continue");
});
