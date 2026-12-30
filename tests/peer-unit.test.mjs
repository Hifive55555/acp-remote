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
  normalizeListen,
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

test("peer protocol: normalizeListen validates announced listening endpoints", () => {
  // Nothing announced at all (legacy peer) vs. an explicit announcement.
  assert.equal(normalizeListen(undefined), null);
  assert.equal(normalizeListen(null), null);
  assert.equal(normalizeListen(true), null);
  assert.equal(normalizeListen("listen"), null);

  assert.deepEqual(normalizeListen({ enabled: true, port: 45872 }), { enabled: true, port: 45872 });
  assert.deepEqual(normalizeListen({ enabled: true, port: "45872" }), { enabled: true, port: 45872 });
  assert.deepEqual(normalizeListen({ enabled: false, port: 45872 }), { enabled: false, port: 45872 });
  assert.deepEqual(normalizeListen({ port: 1 }), { enabled: false, port: 1 });
  assert.deepEqual(normalizeListen({}), { enabled: false, port: 0 });

  // enabled is only true when a real TCP port was announced.
  assert.deepEqual(normalizeListen({ enabled: true, port: 0 }), { enabled: false, port: 0 });
  assert.deepEqual(normalizeListen({ enabled: true, port: -1 }), { enabled: false, port: 0 });
  assert.deepEqual(normalizeListen({ enabled: true, port: 70000 }), { enabled: false, port: 0 });
  assert.deepEqual(normalizeListen({ enabled: true, port: 1.5 }), { enabled: false, port: 0 });
  assert.deepEqual(normalizeListen({ enabled: true, port: "abc" }), { enabled: false, port: 0 });
  assert.deepEqual(normalizeListen({ enabled: 1, port: 45872 }), { enabled: false, port: 45872 });
});

test("peer store: legacy role records migrate to symmetric listen endpoints", () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-peer-store-migrate-"));
  const file = join(dir, "peers.json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      settings: { enabled: true, discoverable: true, port: 45872, discoveryPort: 45871, shareMode: "continue", name: "My PC" },
      peers: [
        // Legacy guest: recorded the owner's listening address + port.
        {
          id: "p_legacy_guest",
          name: "Owner PC",
          platform: "linux",
          role: "guest",
          address: "192.168.1.10",
          port: 45872,
          identityPub: "pub-guest",
          token: "tok-guest",
          approve: "owner",
        },
        // Legacy owner: only observed the guest's source address, never a listen port.
        {
          id: "p_legacy_owner",
          name: "Guest PC",
          platform: "win32",
          role: "owner",
          address: "192.168.1.20",
          port: 0,
          identityPub: "pub-owner",
          token: "tok-owner",
          approve: "peer",
        },
        // Legacy guest with an unusable saved port cannot become a listen endpoint.
        {
          id: "p_legacy_no_port",
          name: "Old PC",
          role: "guest",
          address: "192.168.1.30",
          port: 0,
          identityPub: "pub-noport",
          token: "tok-noport",
          approve: "owner",
        },
        // Already-migrated record whose listen announcement is invalid gets normalized.
        {
          id: "p_bad_listen",
          name: "Bad Listen",
          role: "owner",
          listen: { enabled: true, port: 0 },
          address: "192.168.1.40",
          port: 0,
          identityPub: "pub-bad",
          token: "tok-bad",
          approve: "owner",
        },
      ],
    }),
  );

  const store = new PeerStore({ stateDir: dir }).load();

  const guest = store.getPeer("p_legacy_guest");
  assert.equal("role" in guest, false, "migration removes role");
  assert.deepEqual(guest.listen, { enabled: true, port: 45872 }, "legacy guest -> listen enabled at the saved port");
  assert.equal(guest.address, "192.168.1.10", "legacy address mirror is preserved");
  assert.equal(guest.port, 45872);
  assert.equal(guest.approve, "owner");

  const owner = store.getPeer("p_legacy_owner");
  assert.equal("role" in owner, false);
  assert.deepEqual(owner.listen, { enabled: false, port: 0 }, "legacy owner never learned the guest's listen port");
  assert.equal(owner.address, "192.168.1.20");
  assert.equal(owner.approve, "peer");

  assert.deepEqual(store.getPeer("p_legacy_no_port").listen, { enabled: false, port: 0 });
  assert.equal("role" in store.getPeer("p_legacy_no_port"), false);
  assert.deepEqual(store.getPeer("p_bad_listen").listen, { enabled: false, port: 0 });
  assert.equal("role" in store.getPeer("p_bad_listen"), false);

  // Migration is persisted: role is gone and listen survives a reload.
  const persisted = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(persisted.peers.every((peer) => !("role" in peer)), true, "stored records no longer carry role");
  assert.deepEqual(persisted.peers.find((peer) => peer.id === "p_legacy_guest").listen, { enabled: true, port: 45872 });
  const reloaded = new PeerStore({ stateDir: dir }).load();
  assert.deepEqual(reloaded.getPeer("p_legacy_guest").listen, { enabled: true, port: 45872 });
  assert.equal("role" in reloaded.getPeer("p_legacy_owner"), false);
  assert.equal(reloaded.getPeer("p_legacy_owner").approve, "peer");
});

test("peer store: addPeer and updatePeer normalize listen and drop role", () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-peer-store-listen-"));
  const store = new PeerStore({ stateDir: dir }).load();

  // addPeer normalizes listen, drops role and defaults approval to owner.
  const added = store.addPeer({
    id: "p_duplex",
    name: "Duplex PC",
    platform: "linux",
    role: "guest",
    address: "127.0.0.1",
    port: 41000,
    listen: { enabled: true, port: "41000" },
  });
  assert.equal("role" in added, false);
  assert.deepEqual(added.listen, { enabled: true, port: 41000 });
  assert.equal(added.approve, "owner", "new peers default to owner-only approval");
  assert.equal(added.address, "127.0.0.1");

  // A new peer with no listen announcement starts as "not listening".
  const plain = store.addPeer({ id: "p_plain", name: "Plain PC" });
  assert.equal("role" in plain, false);
  assert.deepEqual(plain.listen, { enabled: false, port: 0 });

  // updatePeer normalizes listen and always deletes role.
  const updated = store.updatePeer("p_duplex", { role: "owner", listen: { enabled: true, port: 0 } });
  assert.equal("role" in updated, false);
  assert.deepEqual(updated.listen, { enabled: false, port: 0 });
  const updatedPort = store.updatePeer("p_duplex", { listen: { enabled: true, port: 42000 } });
  assert.deepEqual(updatedPort.listen, { enabled: true, port: 42000 });

  // Updating other fields leaves listen untouched.
  const updatedApprove = store.updatePeer("p_duplex", { approve: "peer" });
  assert.deepEqual(updatedApprove.listen, { enabled: true, port: 42000 });
  assert.equal(updatedApprove.approve, "peer");

  // Re-adding an existing peer without listen preserves its endpoint; role stays gone.
  const renamed = store.addPeer({ id: "p_duplex", name: "Renamed PC", role: "guest" });
  assert.equal("role" in renamed, false);
  assert.equal(renamed.name, "Renamed PC");
  assert.deepEqual(renamed.listen, { enabled: true, port: 42000 });

  assert.equal(store.updatePeer("p_missing", { approve: "peer" }), null, "updatePeer returns null for unknown peers");
  assert.equal(store.getPeer("p_missing"), null);

  // Everything round-trips through peers.json without a role field.
  const reloaded = new PeerStore({ stateDir: dir }).load();
  assert.equal(reloaded.peers.every((peer) => !("role" in peer)), true);
  assert.deepEqual(reloaded.getPeer("p_duplex").listen, { enabled: true, port: 42000 });
  assert.equal(reloaded.getPeer("p_duplex").approve, "peer");
  assert.deepEqual(reloaded.getPeer("p_plain").listen, { enabled: false, port: 0 });
});

test("peer store: identity IDs are stable and duplicate peer records collapse", () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-peer-store-identity-"));
  const identity = generateIdentity({ name: "Stable device" });
  writeFileSync(
    join(dir, "peer-identity.json"),
    JSON.stringify({ ...identity, peerId: "p_inconsistent" }),
    "utf8",
  );
  writeFileSync(
    join(dir, "peers.json"),
    JSON.stringify({
      version: 1,
      peers: [
        { id: "p_duplicate", name: "old", address: "192.0.2.1" },
        { id: "p_duplicate", name: "new", address: "192.0.2.2" },
      ],
    }),
    "utf8",
  );
  const store = new PeerStore({ stateDir: dir }).load();
  assert.equal(store.identity.peerId, peerIdFromPublicKey(store.identity.identityPub));
  assert.notEqual(store.identity.peerId, "p_inconsistent");
  assert.equal(store.peers.length, 1);
  assert.equal(store.peers[0].name, "new");
  assert.equal(store.peers[0].address, "192.0.2.2");
});
