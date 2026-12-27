// Peer protocol v1 (LAN collaboration): wire helpers, device identity, pairing
// and the encrypted record layer. Zero dependencies beyond Node's crypto.
//
// Two layers share one TCP stream:
//   - plaintext JSON lines for pairing (`pair.*`) and the hello handshake;
//   - after `hello.ok`, every frame is `{n, d}` where `d` is
//     base64(nonce12 || AES-256-GCM(ciphertext) || tag16) and `n` is the
//     strictly increasing sequence number used as part of the AAD.
//
// This file is pure (no sockets/fs) so it can be unit-tested on any platform.

import { createHash, createHmac, createPrivateKey, createPublicKey, createCipheriv, createDecipheriv, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomInt, sign, timingSafeEqual, verify } from "node:crypto";
import { t } from "../i18n.mjs";

export const PEER_PROTOCOL = 1;
export const PEER_DEFAULT_PORT = 45872;
export const PEER_DISCOVERY_PORT = 45871;
export const PEER_MAGIC = "acp-peer/1";
export const PEER_MAX_FRAME_BYTES = 8 * 1024 * 1024;
/**
 * Maximum size of one encrypted message's plaintext JSON. The ciphertext is
 * base64 encoded and wrapped in a small `{n,d}` envelope, so the plaintext
 * budget is roughly 3/4 of PEER_MAX_FRAME_BYTES.
 */
export const PEER_MAX_MESSAGE_BYTES = Math.floor(((PEER_MAX_FRAME_BYTES - 64) * 3) / 4) - 64;
/** Maximum bytes of conversation history returned by one history response. */
export const PEER_HISTORY_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Normalize a peer's listening-endpoint announcement ("I am listening on
 * port N" or "I am not listening"). Returns null when nothing was announced
 * (legacy peer), otherwise `{ enabled, port }`; `enabled` is only true when a
 * valid TCP port was supplied.
 */
export function normalizeListen(value) {
  if (!value || typeof value !== "object") return null;
  const rawPort = Number(value.port);
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : 0;
  return { enabled: value.enabled === true && port > 0, port };
}

export class PeerError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "PeerError";
    this.code = code;
  }
}

export function encodeFrame(message) {
  const text = JSON.stringify(message) + "\n";
  if (Buffer.byteLength(text, "utf8") > PEER_MAX_FRAME_BYTES) {
    throw new PeerError(
      "ETOOBIG",
      t("Frame size exceeds the {max} byte limit", { max: PEER_MAX_FRAME_BYTES }),
    );
  }
  return text;
}

/**
 * Check that a message fits into one peer frame. `encrypted` messages are
 * base64 wrapped, so they get the smaller plaintext budget. Throws a
 * PeerError with code ETOOBIG instead of letting the far side drop the
 * connection on an oversized frame.
 */
export function assertMessageSize(message, { encrypted = false } = {}) {
  let text;
  try {
    text = JSON.stringify(message);
  } catch {
    throw new PeerError("EINVAL", t("Message cannot be serialized"));
  }
  const bytes = Buffer.byteLength(text, "utf8");
  const limit = encrypted ? PEER_MAX_MESSAGE_BYTES : PEER_MAX_FRAME_BYTES;
  if (bytes > limit) {
    throw new PeerError(
      "ETOOBIG",
      t("Message size {bytes} bytes exceeds the {limit} byte limit", { bytes, limit }),
    );
  }
  return bytes;
}

/**
 * Split an arbitrarily chunked UTF-8 stream into JSON lines.
 *
 * Lines are split FIRST and the size limit is applied per line, so a chunk
 * carrying many small frames never trips the limit, while an unterminated
 * oversized line is reported via onLine(null) as soon as its buffered prefix
 * exceeds the limit.
 */
export function createLineSplitter(onLine, { maxFrameBytes = PEER_MAX_FRAME_BYTES } = {}) {
  let buffer = "";
  return (chunk) => {
    buffer += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (Buffer.byteLength(line, "utf8") > maxFrameBytes) {
        buffer = "";
        onLine(null);
        return;
      }
      if (line.trim()) onLine(line);
    }
    if (Buffer.byteLength(buffer, "utf8") > maxFrameBytes) {
      buffer = "";
      onLine(null);
    }
  };
}

export function parseFrame(line) {
  try {
    const msg = JSON.parse(line);
    return msg && typeof msg === "object" && !Array.isArray(msg) ? msg : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Identity (Ed25519) and ephemeral ECDH (X25519)
// ---------------------------------------------------------------------------

function exportSpki(key) {
  return key.export({ type: "spki", format: "der" }).toString("base64");
}

function exportPkcs8(key) {
  return key.export({ type: "pkcs8", format: "der" }).toString("base64");
}

export function peerIdFromPublicKey(identityPub) {
  return "p_" + createHash("sha256").update(String(identityPub || "")).digest("hex").slice(0, 16);
}

export function generateIdentity({ name = "", platform = process.platform } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const identityPub = exportSpki(publicKey);
  return {
    peerId: peerIdFromPublicKey(identityPub),
    identityPub,
    identityPriv: exportPkcs8(privateKey),
    name: name || "ACP Remote",
    platform: platform || "unknown",
    createdAt: new Date().toISOString(),
  };
}

export function signText(identityPriv, text) {
  const key = createPrivateKey({ key: Buffer.from(identityPriv, "base64"), format: "der", type: "pkcs8" });
  return sign(null, Buffer.from(text, "utf8"), key).toString("base64");
}

export function verifyText(identityPub, text, signature) {
  try {
    const key = createPublicKey({ key: Buffer.from(identityPub, "base64"), format: "der", type: "spki" });
    return verify(null, Buffer.from(text, "utf8"), key, Buffer.from(String(signature || ""), "base64"));
  } catch {
    return false;
  }
}

export function generateEphemeral() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return { publicKey: exportSpki(publicKey), privateKey: exportPkcs8(privateKey) };
}

export function sharedSecret(ephPriv, ephPeerPub) {
  const privateKey = createPrivateKey({ key: Buffer.from(ephPriv, "base64"), format: "der", type: "pkcs8" });
  const publicKey = createPublicKey({ key: Buffer.from(ephPeerPub, "base64"), format: "der", type: "spki" });
  return diffieHellman({ privateKey, publicKey });
}

export function deriveKey(shared, salt, info, length = 32) {
  return Buffer.from(hkdfSync("sha256", shared, Buffer.from(String(salt)), Buffer.from(String(info)), length));
}

export function hmacHex(key, text) {
  return createHmac("sha256", key).update(String(text)).digest("hex");
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function randomNonce(bytes = 16) {
  return randomBytes(bytes).toString("base64");
}

export function makePairCode() {
  return String(randomInt(0, 1000000)).padStart(6, "0");
}

// ---------------------------------------------------------------------------
// Pairing key + handshake transcript
// ---------------------------------------------------------------------------

export function pairKey(shared, pairingId) {
  return deriveKey(shared, pairingId, "acp-peer/pair");
}

export function pairConfirmProof(key, pairingId, code) {
  return hmacHex(key, `confirm:${pairingId}:${code}`);
}

export function pairAcceptedProof(key, pairingId, code) {
  return hmacHex(key, `accepted:${pairingId}:${code}`);
}

export function buildTranscript({ aPeerId, bPeerId, aEphPub, bEphPub, aNonce, bNonce }) {
  return [PEER_MAGIC, "hello", aPeerId, bPeerId, aEphPub, bEphPub, aNonce, bNonce].join("|");
}

/** A is the connecting client, B is the listening server. */
export function sessionKey(shared, aNonce, bNonce) {
  return deriveKey(shared, `${aNonce}|${bNonce}`, "acp-peer/session");
}

export function authProof(key, transcript, token) {
  return hmacHex(key, `auth:${transcript}:${token}`);
}

export function okProof(key, transcript, token) {
  return hmacHex(key, `ok:${transcript}:${token}`);
}

export function directionKeys(key) {
  return {
    c2s: deriveKey(key, "c2s", "acp-peer/record"),
    s2c: deriveKey(key, "s2c", "acp-peer/record"),
  };
}

// ---------------------------------------------------------------------------
// Encrypted record layer + sealed payloads (pair.accepted)
// ---------------------------------------------------------------------------

export function encryptJson(key, obj, { seq, dir, aad } = {}) {
  assertMessageSize(obj, { encrypted: true });
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(aad ?? `${dir}:${seq}`));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(obj), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { n: seq, d: Buffer.concat([nonce, ciphertext, tag]).toString("base64") };
}

export function decryptJson(key, frame, { dir, aad, aadOverride } = {}) {
  const raw = Buffer.from(String(frame?.d || ""), "base64");
  if (raw.length < 29) throw new PeerError("EPROTO", t("Invalid encrypted frame"));
  const nonce = raw.subarray(0, 12);
  const tag = raw.subarray(raw.length - 16);
  const ciphertext = raw.subarray(12, raw.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(Buffer.from(aadOverride ?? aad ?? `${dir}:${frame.n}`));
  decipher.setAuthTag(tag);
  const text = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  return JSON.parse(text);
}

/** Seal one payload with a key (used for pair.accepted before the session key exists). */
export function sealWithKey(key, obj, aad = "acp-peer/pair-accepted") {
  return encryptJson(key, obj, { aad }).d;
}

export function openWithKey(key, data, aad = "acp-peer/pair-accepted") {
  return decryptJson(key, { n: 0, d: data }, { aadOverride: aad });
}
