// Persistent peer identity, settings and trust records.
//
// <stateDir>/peer-identity.json  { peerId, identityPub, identityPriv, name, platform }
// <stateDir>/peers.json          { version: 1, settings, peers: [trusted peer + token] }
//
// Files are written with mode 0600. The token is a shared secret between a
// paired pair of computers; the Ed25519 identity private key never leaves the
// computer that created it.

import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  PEER_DEFAULT_PORT,
  PEER_DISCOVERY_PORT,
  generateIdentity,
  normalizeListen,
  peerIdFromPublicKey,
} from "./peer-protocol.mjs";

const DEFAULT_SETTINGS = () => ({
  enabled: false,
  discoverable: false,
  port: PEER_DEFAULT_PORT,
  discoveryPort: PEER_DISCOVERY_PORT,
  shareMode: "off", // "off" | "read" | "continue"
  name: hostname() || "ACP Remote",
});

export class PeerStore {
  constructor({ stateDir, log } = {}) {
    this.stateDir = stateDir;
    this.log = log || (() => {});
    this.identityPath = join(stateDir, "peer-identity.json");
    this.storePath = join(stateDir, "peers.json");
    this.identity = null;
    this.settings = DEFAULT_SETTINGS();
    this.peers = [];
    /** Backups of unparseable state files; the originals are never overwritten. */
    this.corruptBackups = [];
  }

  /**
   * Move an unparseable state file aside instead of overwriting it, so the
   * identity / paired-peer records can still be recovered by hand.
   */
  backupCorrupt(file) {
    const backup = `${file}.corrupt-${Date.now()}`;
    try {
      renameSync(file, backup);
    } catch (error) {
      try {
        copyFileSync(file, backup);
      } catch (copyError) {
        this.log("peer corrupt state backup failed", file, copyError?.message || error?.message);
        return null;
      }
    }
    this.corruptBackups.push(backup);
    this.log("peer corrupt state backed up", backup);
    return backup;
  }

  load() {
    mkdirSync(this.stateDir, { recursive: true });
    let identityCorrupt = false;
    try {
      if (existsSync(this.identityPath)) {
        this.identity = JSON.parse(readFileSync(this.identityPath, "utf8"));
      }
    } catch (error) {
      this.log("peer identity load failed", error?.message);
      this.identity = null;
      identityCorrupt = true;
    }
    if (
      this.identity &&
      (typeof this.identity !== "object" ||
        !this.identity.peerId ||
        !this.identity.identityPub ||
        !this.identity.identityPriv ||
        peerIdFromPublicKey(this.identity.identityPub) !== this.identity.peerId)
    ) {
      identityCorrupt = true;
      this.identity = null;
    }
    if (
      !this.identity ||
      !this.identity.peerId ||
      !this.identity.identityPub ||
      !this.identity.identityPriv ||
      peerIdFromPublicKey(this.identity.identityPub) !== this.identity.peerId
    ) {
      if (identityCorrupt) this.backupCorrupt(this.identityPath);
      this.identity = generateIdentity({ name: hostname() || "ACP Remote" });
      this.writeFile(this.identityPath, this.identity);
    }
    let storeCorrupt = false;
    try {
      if (existsSync(this.storePath)) {
        const parsed = JSON.parse(readFileSync(this.storePath, "utf8"));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("peer store is not an object");
        this.peers = Array.isArray(parsed.peers) ? dedupePeers(parsed.peers.map(migratePeer)) : [];
        this.settings = { ...DEFAULT_SETTINGS(), ...(parsed.settings || {}) };
      }
    } catch (error) {
      this.log("peer store load failed", error?.message);
      this.peers = [];
      this.settings = DEFAULT_SETTINGS();
      storeCorrupt = true;
      this.backupCorrupt(this.storePath);
    }
    // Older builds let the owner start listening while leaving shareMode at
    // "off"; a paired guest then connected but saw no workspaces. Listening now
    // implies sharing: normalize to "continue" (the UI can still switch to
    // read-only). "off" only describes a stopped listener.
    if (this.settings.enabled && this.settings.shareMode === "off") {
      this.settings.shareMode = "continue";
    }
    // When peers.json was corrupt, leave the (now backed-up) path untouched
    // during load; the next explicit save writes a fresh file.
    if (!storeCorrupt) this.save();
    return this;
  }

  writeFile(file, data) {
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  }

  save() {
    try {
      mkdirSync(this.stateDir, { recursive: true });
      this.writeFile(this.storePath, { version: 1, settings: this.settings, peers: this.peers });
    } catch (error) {
      this.log("peer store save failed", error?.message);
    }
  }

  setSettings(patch = {}) {
    const next = { ...this.settings };
    if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
    if (typeof patch.discoverable === "boolean") next.discoverable = patch.discoverable;
    if (typeof patch.name === "string" && patch.name.trim()) next.name = patch.name.trim().slice(0, 64);
    if (patch.shareMode === "off" || patch.shareMode === "read" || patch.shareMode === "continue") {
      next.shareMode = patch.shareMode;
    }
    if (Number.isInteger(patch.port) && patch.port >= 1 && patch.port <= 65535) next.port = patch.port;
    if (Number.isInteger(patch.discoveryPort) && patch.discoveryPort >= 1 && patch.discoveryPort <= 65535) {
      next.discoveryPort = patch.discoveryPort;
    }
    // Turning the listener on without choosing a mode means "share so paired
    // peers can attach", not "listen but share nothing".
    if (next.enabled && next.shareMode === "off") next.shareMode = "continue";
    this.settings = next;
    this.save();
    return this.settings;
  }

  displayName() {
    return this.settings.name || this.identity?.name || hostname() || "ACP Remote";
  }

  getPeer(peerId) {
    return this.peers.find((p) => p.id === peerId) || null;
  }

  addPeer(record) {
    const next = { ...record };
    delete next.role;
    if ("listen" in next) next.listen = normalizeListen(next.listen) || { enabled: false, port: 0 };
    else if (!this.getPeer(record.id)) next.listen = { enabled: false, port: 0 };
    const existing = this.getPeer(record.id);
    if (existing) {
      Object.assign(existing, next);
    } else {
      this.peers.push({ approve: "owner", createdAt: new Date().toISOString(), ...next });
    }
    this.save();
    return this.getPeer(record.id);
  }

  updatePeer(peerId, patch) {
    const peer = this.getPeer(peerId);
    if (!peer) return null;
    const next = { ...patch };
    delete next.role;
    if ("listen" in next) next.listen = normalizeListen(next.listen) || { enabled: false, port: 0 };
    Object.assign(peer, next);
    this.save();
    return peer;
  }

  removePeer(peerId) {
    const before = this.peers.length;
    this.peers = this.peers.filter((p) => p.id !== peerId);
    if (this.peers.length !== before) this.save();
    return this.peers.length !== before;
  }
}

/**
 * Migrate a stored peer record to the symmetric (duplex) model.
 *
 * Older builds stored `role: "owner" | "guest"` and had no `listen` field:
 *   - a guest record knew the owner's address + listening port -> the owner
 *     was listening at `port`;
 *   - an owner record only knew the guest's observed source address and never
 *     learned the guest's listen port -> "not listening / unknown".
 * Both directions are now peers with equal standing; `listen` always describes
 * the *other* computer's listening endpoint (what this computer dials), and
 * `address`/`port` mirror it for compatibility.
 */
function migratePeer(record) {
  if (!record || typeof record !== "object") return record;
  const next = { ...record };
  const legacyRole = next.role;
  delete next.role;
  if (!("listen" in next)) {
    if (legacyRole === "guest" && Number.isInteger(next.port) && next.port > 0) {
      next.listen = { enabled: true, port: next.port };
    } else {
      next.listen = { enabled: false, port: 0 };
    }
  } else {
    next.listen = normalizeListen(next.listen) || { enabled: false, port: 0 };
  }
  return next;
}

/** Collapse duplicate records by stable device ID after a state migration. */
function dedupePeers(records) {
  const byId = new Map();
  for (const record of records) {
    if (!record || typeof record !== "object" || typeof record.id !== "string" || !record.id) continue;
    const existing = byId.get(record.id);
    if (existing) Object.assign(existing, record);
    else byId.set(record.id, { ...record });
  }
  return [...byId.values()];
}
