// Node-network trust primitives: transport authentication and signed grants.
//
// The local Ed25519 device identity stays in the core. Plugins can ask the
// core to sign a provider-scoped challenge or issue a grant, but never receive
// the private key itself. Grants are bearer capabilities signed by a trusted
// issuer and are checked before every privileged operation.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  peerIdFromPublicKey,
  signText,
  verifyText,
} from "../peer/peer-protocol.mjs";

export const GRANT_VERSION = 1;
export const GRANT_DOMAIN = "acp-network-grant/1";
export const TRANSPORT_AUTH_PREFIX = "acp-network-auth";

const PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NODE_ID_RE = /^p_[0-9a-f]{16}$/;
const ACTION_RE = /^(?:\*|[A-Za-z][A-Za-z0-9._-]{0,62}(?:\.\*)?)$/;
const RESOURCE_RE = /^[A-Za-z][A-Za-z0-9._-]*:[^\u0000-\u001f\u007f]{1,512}$/;
const MAX_ACTIONS = 64;
const MAX_GRANTS = 4096;

const WRITE_ACTIONS = new Set([
  "session.send",
  "session.approve",
  "session.invoke",
  "session.bind",
  "session.manage",
  "workspace.write",
  "capability.invoke",
  "grant.manage",
]);

function clone(value) {
  return value === null || value === undefined ? value : JSON.parse(JSON.stringify(value));
}

/** Stable JSON serialization for grant signatures. */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateResource(resource) {
  if (typeof resource !== "string" || !RESOURCE_RE.test(resource)) {
    throw new Error("Invalid grant resource");
  }
  return resource;
}

function normalizeActions(actions) {
  if (!Array.isArray(actions) || actions.length === 0 || actions.length > MAX_ACTIONS) {
    throw new Error("Grant actions must be a non-empty string array");
  }
  const seen = new Set();
  const out = [];
  for (const action of actions) {
    if (typeof action !== "string" || !ACTION_RE.test(action)) {
      throw new Error(`Invalid grant action: ${String(action)}`);
    }
    if (seen.has(action)) continue;
    seen.add(action);
    out.push(action);
  }
  return out;
}

function normalizeConstraints(constraints) {
  if (constraints === undefined || constraints === null) return {};
  if (!isPlainObject(constraints)) throw new Error("Grant constraints must be an object");
  let copy;
  try {
    copy = JSON.parse(JSON.stringify(constraints));
  } catch {
    throw new Error("Grant constraints must be JSON-serializable");
  }
  if (copy.expiresAt !== undefined) {
    const at = Date.parse(copy.expiresAt);
    if (!Number.isFinite(at)) throw new Error("Grant expiresAt must be an ISO timestamp");
  }
  if (copy.readOnly !== undefined && typeof copy.readOnly !== "boolean") {
    throw new Error("Grant readOnly constraint must be a boolean");
  }
  return copy;
}

function grantFields(grant) {
  return {
    v: GRANT_VERSION,
    id: grant.id,
    issuer: grant.issuer,
    issuerPub: grant.issuerPub,
    subject: grant.subject,
    resource: grant.resource,
    actions: [...grant.actions],
    constraints: clone(grant.constraints || {}),
    issuedAt: grant.issuedAt,
  };
}

export function grantTranscript(grant) {
  return `${GRANT_DOMAIN}:${canonicalJson(grantFields(grant))}`;
}

export function resourceMatches(granted, requested) {
  if (granted === requested) return true;
  if (granted.endsWith(":*")) return requested.startsWith(granted.slice(0, -1));
  return false;
}

export function actionMatches(grantedActions, action) {
  for (const granted of grantedActions) {
    if (granted === "*" || granted === action) return true;
    if (granted.endsWith(".*") && action.startsWith(granted.slice(0, -1))) return true;
  }
  return false;
}

export class TrustService {
  constructor({ identity, statePath, logger } = {}) {
    if (!identity?.peerId || !identity?.identityPub || !identity?.identityPriv) {
      throw new Error("TrustService requires a node identity");
    }
    this.identity = identity;
    this.statePath = statePath || null;
    this.log = typeof logger === "function" ? logger : () => {};
    this.grants = [];
    this.revoked = new Set();
    this.trustedIssuers = new Map();
    // The local node is always a trusted issuer for its own resources.
    this.trustedIssuers.set(identity.peerId, identity.identityPub);
    this.load();
  }

  load() {
    if (!this.statePath || !existsSync(this.statePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.statePath, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      if (Array.isArray(parsed.grants)) {
        this.grants = parsed.grants.filter((grant) => isPlainObject(grant) && this.validateShape(grant) === null);
      }
      if (Array.isArray(parsed.revoked)) {
        this.revoked = new Set(parsed.revoked.filter((id) => typeof id === "string"));
      }
      for (const entry of Array.isArray(parsed.trustedIssuers) ? parsed.trustedIssuers : []) {
        if (
          entry &&
          typeof entry.nodeId === "string" &&
          NODE_ID_RE.test(entry.nodeId) &&
          typeof entry.publicKey === "string" &&
          peerIdFromPublicKey(entry.publicKey) === entry.nodeId
        ) {
          this.trustedIssuers.set(entry.nodeId, entry.publicKey);
        }
      }
    } catch (error) {
      this.log("network trust state load failed", error?.message || error);
    }
  }

  save() {
    if (!this.statePath) return;
    try {
      mkdirSync(dirname(this.statePath), { recursive: true, mode: 0o700 });
      const tmp = `${this.statePath}.tmp`;
      const issuers = [...this.trustedIssuers.entries()].map(([nodeId, publicKey]) => ({
        nodeId,
        publicKey,
      }));
      writeFileSync(
        tmp,
        JSON.stringify(
          {
            version: 1,
            grants: this.grants,
            revoked: [...this.revoked],
            trustedIssuers: issuers,
          },
          null,
          2,
        ),
        { mode: 0o600 },
      );
      renameSync(tmp, this.statePath);
    } catch (error) {
      this.log("network trust state save failed", error?.message || error);
    }
  }

  identityInfo() {
    return {
      nodeId: this.identity.peerId,
      publicKey: this.identity.identityPub,
      name: this.identity.name || "ACP Remote",
      platform: process.platform,
    };
  }

  signTransportChallenge(providerId, challenge, scheme = "network") {
    if (typeof providerId !== "string" || !PROVIDER_ID_RE.test(providerId)) {
      throw new Error("Invalid transport provider id");
    }
    if (typeof challenge !== "string" || challenge.length === 0 || challenge.length > 256) {
      throw new Error("Invalid transport challenge");
    }
    let text;
    if (scheme === "gateway-v2") {
      // Compatibility with the production remote gateway's existing
      // challenge transcript (`acp-gateway/2:<challenge>`).
      if (!/^[0-9a-f]{64}$/.test(challenge)) {
        throw new Error("Invalid gateway challenge");
      }
      text = `acp-gateway/2:${challenge}`;
    } else if (scheme === "network" || scheme === undefined || scheme === null) {
      text = `${TRANSPORT_AUTH_PREFIX}:${providerId}:${challenge}`;
    } else {
      throw new Error("Unsupported transport auth scheme");
    }
    return {
      text,
      signature: signText(this.identity.identityPriv, text),
    };
  }

  addTrustedIssuer({ nodeId, publicKey } = {}) {
    if (typeof publicKey !== "string" || !publicKey) throw new Error("Missing issuer public key");
    const derived = peerIdFromPublicKey(publicKey);
    if (typeof nodeId === "string" && nodeId !== derived) {
      throw new Error("Issuer node id does not match its public key");
    }
    const finalId = typeof nodeId === "string" && nodeId ? nodeId : derived;
    if (!NODE_ID_RE.test(finalId)) throw new Error("Invalid issuer node id");
    this.trustedIssuers.set(finalId, publicKey);
    this.save();
    return { ok: true, nodeId: finalId };
  }

  isTrustedIssuer(issuer, publicKey) {
    if (issuer === this.identity.peerId && publicKey === this.identity.identityPub) return true;
    return this.trustedIssuers.get(issuer) === publicKey;
  }

  validateShape(grant) {
    if (!isPlainObject(grant)) return "Grant must be an object";
    if (grant.v !== GRANT_VERSION) return "Unsupported grant version";
    if (typeof grant.id !== "string" || !grant.id || grant.id.length > 128) return "Invalid grant id";
    if (typeof grant.issuer !== "string" || !NODE_ID_RE.test(grant.issuer)) return "Invalid grant issuer";
    if (typeof grant.issuerPub !== "string" || !grant.issuerPub) return "Missing grant issuer key";
    if (peerIdFromPublicKey(grant.issuerPub) !== grant.issuer) return "Grant issuer key mismatch";
    if (typeof grant.subject !== "string" || !NODE_ID_RE.test(grant.subject)) return "Invalid grant subject";
    if (typeof grant.resource !== "string" || !RESOURCE_RE.test(grant.resource)) return "Invalid grant resource";
    if (!Array.isArray(grant.actions) || grant.actions.length === 0 || grant.actions.length > MAX_ACTIONS) {
      return "Invalid grant actions";
    }
    if (grant.actions.some((action) => typeof action !== "string" || !ACTION_RE.test(action))) {
      return "Invalid grant action";
    }
    if (!isPlainObject(grant.constraints || {})) return "Invalid grant constraints";
    if (typeof grant.issuedAt !== "string" || !Number.isFinite(Date.parse(grant.issuedAt))) {
      return "Invalid grant issuedAt";
    }
    if (typeof grant.signature !== "string" || !grant.signature) return "Missing grant signature";
    return null;
  }

  issueGrant(input = {}, { store = true } = {}) {
    if (!isPlainObject(input)) throw new Error("Grant input must be an object");
    const subject = input.subject;
    if (typeof subject !== "string" || !NODE_ID_RE.test(subject)) {
      throw new Error("Invalid grant subject node id");
    }
    const resource = validateResource(input.resource);
    const actions = normalizeActions(input.actions);
    const constraints = normalizeConstraints(input.constraints);
    const grant = {
      v: GRANT_VERSION,
      id: typeof input.id === "string" && input.id ? input.id : `g_${randomUUID()}`,
      issuer: this.identity.peerId,
      issuerPub: this.identity.identityPub,
      subject,
      resource,
      actions,
      constraints,
      issuedAt: new Date().toISOString(),
    };
    grant.signature = signText(this.identity.identityPriv, grantTranscript(grant));
    if (store) {
      if (this.grants.length >= MAX_GRANTS) {
        throw new Error(`Too many grants (max ${MAX_GRANTS})`);
      }
      this.grants.push(grant);
      this.save();
    }
    return clone(grant);
  }

  revokeGrant(grantId) {
    if (typeof grantId !== "string" || !grantId) throw new Error("Missing grant id");
    const grant = this.grants.find((entry) => entry.id === grantId) || null;
    if (grant && grant.issuer !== this.identity.peerId) {
      throw new Error("Only the issuing node can revoke this grant");
    }
    if (!grant && !this.revoked.has(grantId)) {
      // Allow revoking by id even if the grant was issued elsewhere but is
      // known locally; unknown ids are kept as tombstones for verification.
      this.revoked.add(grantId);
      this.save();
      return { ok: true, revoked: true };
    }
    this.revoked.add(grantId);
    this.save();
    return { ok: true, revoked: true };
  }

  verifyGrant(grant, { now = Date.now(), checkTrust = true } = {}) {
    const shapeError = this.validateShape(grant);
    if (shapeError) return { ok: false, error: shapeError };
    if (this.revoked.has(grant.id)) return { ok: false, error: "Grant has been revoked" };
    if (checkTrust && !this.isTrustedIssuer(grant.issuer, grant.issuerPub)) {
      return { ok: false, error: "Grant issuer is not trusted" };
    }
    if (!verifyText(grant.issuerPub, grantTranscript(grant), grant.signature)) {
      return { ok: false, error: "Grant signature is invalid" };
    }
    const expiresAt = grant.constraints?.expiresAt;
    if (expiresAt) {
      const at = Date.parse(expiresAt);
      if (!Number.isFinite(at) || at <= now) return { ok: false, error: "Grant has expired" };
    }
    return { ok: true, grant };
  }

  /** Return only serializable grants; signatures stay visible for verification. */
  listGrants() {
    return this.grants
      .filter((grant) => !this.revoked.has(grant.id))
      .map((grant) => clone(grant));
  }

  authorize({ principal, action, resource, grants, now = Date.now() } = {}) {
    const nodeId =
      typeof principal === "string" ? principal : principal && typeof principal === "object" ? principal.nodeId : "";
    if (typeof action !== "string" || !ACTION_RE.test(action)) {
      return { ok: false, error: "Invalid action" };
    }
    try {
      validateResource(resource);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    if (typeof nodeId !== "string" || !NODE_ID_RE.test(nodeId)) {
      return { ok: false, error: "Invalid principal node id" };
    }
    // The local node owns its local resources in the prototype; remote nodes
    // must present a signed grant.
    if (nodeId === this.identity.peerId) {
      return { ok: true, reason: "local-node" };
    }
    const candidates = Array.isArray(grants) ? grants : this.grants;
    for (const grant of candidates) {
      if (!isPlainObject(grant)) continue;
      if (grant.subject !== nodeId) continue;
      if (!resourceMatches(grant.resource, resource)) continue;
      if (!actionMatches(grant.actions || [], action)) continue;
      if (grant.constraints?.readOnly === true && WRITE_ACTIONS.has(action)) continue;
      const verified = this.verifyGrant(grant, { now });
      if (!verified.ok) continue;
      return { ok: true, grant: clone(grant) };
    }
    return { ok: false, error: `Not authorized: ${action} on ${resource}` };
  }
}
