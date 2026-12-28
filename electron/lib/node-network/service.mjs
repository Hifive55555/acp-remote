// Core-side node network service for the pluggable remote-sharing prototype.
//
// The core owns identity, trust/grants, session bindings and capability
// authorization. Plugins provide transport topologies, placement decisions and
// capability implementations through the extension host. Data-plane channels
// are exposed to the core as Duplex streams; this prototype carries them over
// the existing JSON-line plugin protocol using base64 frames.

import { Duplex } from "node:stream";
import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { TrustService } from "./trust.mjs";
import { peerIdFromPublicKey } from "../peer/peer-protocol.mjs";

const NODE_ID_RE = /^p_[0-9a-f]{16}$/;
const CAPABILITY_PART_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RPC_DEFAULT_TIMEOUT_MS = 10_000;

function networkError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function clone(value) {
  return value === null || value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function normalizeCapability(raw, pluginId) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" ? raw.id : "";
  const kind = typeof raw.kind === "string" ? raw.kind : "";
  if (!CAPABILITY_PART_RE.test(id) || !CAPABILITY_PART_RE.test(kind)) return null;
  return {
    pluginId: typeof raw.pluginId === "string" ? raw.pluginId : pluginId || "",
    id,
    kind,
    title: typeof raw.title === "string" ? raw.title : id,
    description: typeof raw.description === "string" ? raw.description : "",
  };
}

function normalizeNode(raw, provider = {}) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" ? raw.id : "";
  if (!NODE_ID_RE.test(id)) return null;
  const capabilities = [];
  if (Array.isArray(raw.capabilities)) {
    for (const capability of raw.capabilities) {
      const normalized = normalizeCapability(capability, capability?.pluginId);
      if (normalized) capabilities.push(normalized);
    }
  }
  return {
    id,
    name: typeof raw.name === "string" && raw.name ? raw.name.slice(0, 160) : id,
    platform: typeof raw.platform === "string" ? raw.platform.slice(0, 32) : "unknown",
    enabled: raw.enabled !== false,
    capabilities,
    ...(typeof raw.publicKey === "string" && raw.publicKey ? { publicKey: raw.publicKey } : {}),
    ...(typeof raw.tenant === "string" && raw.tenant ? { tenant: raw.tenant } : {}),
    providerId: provider.id || null,
    transportId: provider.transportId || null,
    providerKey: provider.key || null,
  };
}

class RemoteChannel extends Duplex {
  constructor(service, channelId, remoteNodeId, provider) {
    super();
    this.service = service;
    this.channelId = channelId;
    this.remoteNodeId = remoteNodeId;
    this.provider = provider;
    this.localClosed = false;
    this.remoteClosed = false;
    this.on("error", () => {});
  }

  _read() {}

  _write(chunk, encoding, done) {
    if (this.localClosed || this.remoteClosed) {
      done(new Error("Channel is closed"));
      return;
    }
    this.service.sendStreamToHost({
      event: "data",
      channelId: this.channelId,
      data: Buffer.from(chunk).toString("base64"),
    });
    done();
  }

  _final(done) {
    this.closeLocal();
    done();
  }

  _destroy(error, done) {
    this.closeLocal();
    done(error);
  }

  closeLocal() {
    if (this.localClosed || this.remoteClosed) return;
    this.localClosed = true;
    this.service.channels.delete(this.channelId);
    this.service.sendStreamToHost({ event: "close", channelId: this.channelId });
  }

  pushFromHost(buffer) {
    if (!this.remoteClosed) this.push(buffer);
  }

  closeFromHost() {
    if (this.remoteClosed) return;
    this.remoteClosed = true;
    this.service.channels.delete(this.channelId);
    this.push(null);
    this.destroy();
  }
}

export class NetworkService extends EventEmitter {
  constructor({ identity, stateDir, logger } = {}) {
    super();
    if (!identity?.peerId || !identity?.identityPub || !identity?.identityPriv) {
      throw new Error("NetworkService requires a node identity");
    }
    this.identity = identity;
    this.stateDir = stateDir || null;
    this.log = typeof logger === "function" ? logger : () => {};
    this.trust = new TrustService({
      identity,
      statePath: stateDir ? join(stateDir, "network-trust.json") : null,
      logger: this.log,
    });
    this.pluginManager = null;
    this.unsubscribeChange = null;
    this.unsubscribeStream = null;
    this.providers = new Map(); // pluginId/transportId -> descriptor/status
    this.providerNodes = new Map(); // pluginId/transportId -> NodeDescriptor[]
    this.localCapabilities = new Map(); // pluginId:capabilityId -> descriptor
    this.channels = new Map(); // channelId -> RemoteChannel
    this.sessions = new Map();
    this.sessionsPath = stateDir ? join(stateDir, "network-sessions.json") : null;
    this.refreshChain = Promise.resolve();
    this.closed = false;
    this.loadSessions();
  }

  attachPluginManager(manager, { setCoreCall = true } = {}) {
    this.pluginManager = manager;
    if (setCoreCall) {
      manager.setCoreCall((pluginId, method, params) =>
        this.handlePluginCall(pluginId, method, params),
      );
    }
    this.unsubscribeChange = manager.onChange(() => {
      this.refreshPlugins().catch((error) => this.log("network refresh failed", error));
    });
    if (typeof manager.onStream === "function") {
      this.unsubscribeStream = manager.onStream((message) => {
        try {
          this.handleStreamMessage(message);
        } catch (error) {
          this.log("network stream message failed", error);
        }
      });
    }
  }

  detachPluginManager() {
    try {
      this.unsubscribeChange?.();
    } catch {
      /* ignore */
    }
    try {
      this.unsubscribeStream?.();
    } catch {
      /* ignore */
    }
    this.unsubscribeChange = null;
    this.unsubscribeStream = null;
    this.pluginManager = null;
  }

  loadSessions() {
    if (!this.sessionsPath || !existsSync(this.sessionsPath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.sessionsPath, "utf8"));
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.sessions)) return;
      for (const session of parsed.sessions) {
        if (
          session &&
          typeof session.id === "string" &&
          typeof session.ownerNodeId === "string" &&
          NODE_ID_RE.test(session.ownerNodeId)
        ) {
          this.sessions.set(session.id, session);
        }
      }
    } catch (error) {
      this.log("network sessions load failed", error?.message || error);
    }
  }

  saveSessions() {
    if (!this.sessionsPath) return;
    try {
      mkdirSync(dirname(this.sessionsPath), { recursive: true, mode: 0o700 });
      const tmp = `${this.sessionsPath}.tmp`;
      writeFileSync(
        tmp,
        JSON.stringify({ version: 1, sessions: [...this.sessions.values()] }, null, 2),
        { mode: 0o600 },
      );
      renameSync(tmp, this.sessionsPath);
    } catch (error) {
      this.log("network sessions save failed", error?.message || error);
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

  localNodeDescriptor() {
    return {
      id: this.identity.peerId,
      name: this.identity.name || "ACP Remote",
      platform: process.platform,
      enabled: true,
      publicKey: this.identity.identityPub,
      capabilities: [...this.localCapabilities.values()].map((capability) => ({ ...capability })),
      providerId: null,
      transportId: null,
      providerKey: null,
    };
  }

  nodes() {
    const seen = new Set([this.identity.peerId]);
    const out = [this.localNodeDescriptor()];
    for (const [providerKey, nodes] of this.providerNodes) {
      const provider = this.providers.get(providerKey);
      for (const node of nodes) {
        if (seen.has(node.id)) continue;
        seen.add(node.id);
        out.push({
          ...clone(node),
          providerId: provider?.id || node.providerId || null,
          transportId: provider?.transportId || node.transportId || null,
          providerKey,
        });
      }
    }
    return out;
  }

  activePlugins() {
    if (!this.pluginManager) return new Set();
    return new Set(
      this.pluginManager
        .list()
        .filter((plugin) => plugin.status === "active")
        .map((plugin) => plugin.id),
    );
  }

  refreshPlugins() {
    const run = this.refreshChain.then(
      () => this._refreshPlugins(),
      () => this._refreshPlugins(),
    );
    this.refreshChain = run.catch(() => {});
    return run;
  }

  async _refreshPlugins() {
    if (!this.pluginManager || this.closed) return;
    const active = this.activePlugins();
    let changed = false;

    // 1. Local capabilities.
    const rawCapabilities =
      typeof this.pluginManager.listCapabilities === "function"
        ? this.pluginManager.listCapabilities()
        : [];
    const nextCapabilities = new Map();
    for (const raw of rawCapabilities) {
      if (!active.has(raw.pluginId)) continue;
      const normalized = normalizeCapability(raw, raw.pluginId);
      if (normalized) nextCapabilities.set(`${normalized.pluginId}:${normalized.id}`, normalized);
    }
    if (JSON.stringify([...this.localCapabilities]) !== JSON.stringify([...nextCapabilities])) {
      this.localCapabilities = nextCapabilities;
      changed = true;
    }

    // 2. Transport providers.
    const rawTransports =
      typeof this.pluginManager.listTransports === "function"
        ? this.pluginManager.listTransports()
        : [];
    const desired = new Map();
    for (const raw of rawTransports) {
      if (!active.has(raw.pluginId)) continue;
      const key = `${raw.pluginId}/${raw.id}`;
      desired.set(key, raw);
    }
    for (const [key, provider] of [...this.providers]) {
      if (!desired.has(key)) {
        await this.stopProvider(key, provider);
        changed = true;
      }
    }
    for (const [key, raw] of desired) {
      const existing = this.providers.get(key);
      if (existing && existing.status !== "stopped") continue;
      await this.startProvider(key, raw);
      changed = true;
    }

    if (changed) this.emitNodesChanged();
  }

  async startProvider(key, raw) {
    const provider = {
      key,
      pluginId: raw.pluginId,
      id: raw.id,
      transportId: raw.id,
      name: raw.name || raw.id,
      description: raw.description || "",
      status: "starting",
      error: null,
    };
    this.providers.set(key, provider);
    try {
      await this.pluginManager.callPluginService(
        provider.pluginId,
        "transport.start",
        { transportId: provider.id, node: this.localNodeDescriptor() },
        20_000,
      );
      provider.status = "online";
      provider.error = null;
      if (typeof this.pluginManager.callPluginService === "function") {
        try {
          const listed = await this.pluginManager.callPluginService(
            provider.pluginId,
            "transport.listNodes",
            { transportId: provider.id },
            10_000,
          );
          if (Array.isArray(listed)) this.setProviderNodes(key, listed);
        } catch (error) {
          this.log("transport listNodes failed", key, error?.message || error);
        }
      }
    } catch (error) {
      provider.status = "failed";
      provider.error = error?.message ? String(error.message) : String(error);
      this.log("transport start failed", key, provider.error);
    }
    this.emitNodesChanged();
    return provider;
  }

  async stopProvider(key, provider) {
    try {
      if (provider.status === "online") {
        await this.pluginManager.callPluginService(
          provider.pluginId,
          "transport.stop",
          { transportId: provider.id },
          10_000,
        );
      }
    } catch (error) {
      this.log("transport stop failed", key, error?.message || error);
    }
    provider.status = "stopped";
    this.providers.delete(key);
    this.providerNodes.delete(key);
    for (const [channelId, channel] of [...this.channels]) {
      if (channel.provider?.key === key) {
        channel.closeFromHost();
        this.channels.delete(channelId);
      }
    }
  }

  setProviderNodes(key, rawNodes) {
    const provider = this.providers.get(key);
    const nodes = [];
    for (const raw of Array.isArray(rawNodes) ? rawNodes : []) {
      const normalized = normalizeNode(raw, {
        key,
        id: provider?.id || key.split("/").slice(1).join("/"),
        transportId: provider?.id || key.split("/").slice(1).join("/"),
      });
      if (!normalized || normalized.id === this.identity.peerId) continue;
      nodes.push(normalized);
    }
    this.providerNodes.set(key, nodes);
    this.emitNodesChanged();
  }

  emitNodesChanged() {
    const payload = { nodes: this.nodes() };
    this.emit("nodes.changed", payload);
    try {
      this.pluginManager?.emitEvent?.("network.nodes.changed", payload);
    } catch {
      /* plugin event failures must not break the core */
    }
  }

  emitSessionChanged(session) {
    const payload = { session: this.sessionSnapshot(session) };
    this.emit("session.changed", payload);
    try {
      this.pluginManager?.emitEvent?.("network.session.changed", payload);
    } catch {
      /* ignore */
    }
  }

  sendStreamToHost(message) {
    if (!this.pluginManager || typeof this.pluginManager.writeStream !== "function") return;
    this.pluginManager.writeStream({ ...message });
  }

  handleStreamMessage(message) {
    if (!message || typeof message !== "object") return;
    switch (message.event) {
      case "nodes": {
        const key = `${message.pluginId}/${message.transportId}`;
        if (!this.providers.has(key)) return;
        this.setProviderNodes(key, message.nodes);
        return;
      }
      case "open": {
        const channelId = typeof message.channelId === "string" ? message.channelId : "";
        const remoteNodeId = typeof message.remoteNodeId === "string" ? message.remoteNodeId : "";
        if (!channelId || !NODE_ID_RE.test(remoteNodeId) || this.channels.has(channelId)) return;
        const key = `${message.pluginId}/${message.transportId}`;
        const provider = this.providers.get(key) || null;
        const channel = new RemoteChannel(this, channelId, remoteNodeId, provider);
        this.channels.set(channelId, channel);
        this._handleIncomingChannel(channel, remoteNodeId).catch((error) => {
          this.log("incoming node channel failed", error?.message || error);
          channel.closeFromHost();
        });
        return;
      }
      case "data": {
        const channel = this.channels.get(message.channelId);
        if (!channel || typeof message.data !== "string") return;
        channel.pushFromHost(Buffer.from(message.data, "base64"));
        return;
      }
      case "close": {
        const channel = this.channels.get(message.channelId);
        if (channel) channel.closeFromHost();
        return;
      }
      case "reset": {
        for (const channel of [...this.channels.values()]) {
          try {
            channel.closeFromHost();
          } catch {
            /* ignore */
          }
        }
        this.channels.clear();
        return;
      }
      default:
        return;
    }
  }

  async handlePluginCall(pluginId, method, params) {
    const input = isPlainObject(params) ? params : {};
    switch (method) {
      case "network.identity":
        return this.identityInfo();
      case "network.signTransportChallenge":
        return this.trust.signTransportChallenge(input.providerId, input.challenge);
      case "network.nodes":
        return { nodes: this.nodes() };
      case "network.localNode":
        return this.localNodeDescriptor();
      case "trust.grant":
        return this.trust.issueGrant(input);
      case "trust.revoke":
        return this.trust.revokeGrant(input.id ?? input.grantId);
      case "trust.list":
        return { grants: this.trust.listGrants() };
      case "trust.authorize":
        return this.trust.authorize({
          principal: input.principal,
          action: input.action,
          resource: input.resource,
        });
      case "trust.addIssuer":
        return this.trust.addTrustedIssuer(input);
      case "network.createSession":
        return this.createSession(input);
      case "network.getSession": {
        const session = this.requireSession(input.sessionId);
        return this.sessionSnapshot(session);
      }
      case "network.listSessions":
        return { sessions: this.listSessions() };
      case "network.bindSession":
        return this.applyBinding({ ...input, principalNodeId: input.principalNodeId });
      case "network.planBinding":
        return this.planBinding({ ...input, principalNodeId: input.principalNodeId });
      case "network.authorize":
        return this.authorize({
          principalNodeId: input.principalNodeId,
          principal: input.principal,
          action: input.action,
          resource: input.resource,
        });
      case "network.invokeCapability":
        return this.invokeCapability(input.sessionId, input.slot ?? input.ref, input.request ?? input.input ?? {}, {
          principalNodeId: input.principalNodeId,
          timeoutMs: input.timeoutMs,
        });
      case "storage.get":
        return this.pluginManager.getStorage(pluginId, input.key);
      case "storage.set":
        return this.pluginManager.setStorage(pluginId, input.key, input.value);
      case "storage.delete":
        this.pluginManager.deleteStorage(pluginId, input.key);
        return true;
      case "secrets.get":
        return this.pluginManager.getSecret(pluginId, input.key);
      case "secrets.set":
        if (typeof input.key !== "string" || !input.key) throw new Error("Missing secret name");
        if (typeof input.value !== "string") throw new Error("Secret value must be a string");
        this.pluginManager.setSecret(pluginId, input.key, input.value);
        return true;
      case "secrets.delete":
        this.pluginManager.deleteSecret(pluginId, input.key);
        return true;
      default:
        throw new Error(`Unsupported network core call: ${String(method)}`);
    }
  }

  sessionSnapshot(session) {
    return clone(session);
  }

  listSessions() {
    return [...this.sessions.values()].map((session) => this.sessionSnapshot(session));
  }

  requireSession(sessionId) {
    if (typeof sessionId !== "string" || !sessionId) {
      throw networkError("EINVAL", "Missing session id");
    }
    const session = this.sessions.get(sessionId);
    if (!session) throw networkError("ENOENT", `Session not found: ${sessionId}`);
    return session;
  }

  createSession({ title, ownerNodeId } = {}) {
    const owner = typeof ownerNodeId === "string" && NODE_ID_RE.test(ownerNodeId)
      ? ownerNodeId
      : this.identity.peerId;
    const session = {
      id: `s_${randomBytes(8).toString("hex")}`,
      title: typeof title === "string" && title ? title.slice(0, 200) : "Shared session",
      ownerNodeId: owner,
      createdAt: new Date().toISOString(),
      binding: null,
    };
    this.sessions.set(session.id, session);
    this.saveSessions();
    this.emitSessionChanged(session);
    return this.sessionSnapshot(session);
  }

  authorize({ principalNodeId, principal, action, resource } = {}) {
    const nodeId =
      typeof principalNodeId === "string" && principalNodeId
        ? principalNodeId
        : typeof principal === "string"
          ? principal
          : principal && typeof principal === "object"
            ? principal.nodeId
            : this.identity.peerId;
    if (nodeId === this.identity.peerId) return { ok: true, reason: "local-node" };
    return this.trust.authorize({
      principal: { nodeId },
      action,
      resource,
    });
  }

  requireAuthorized({ principalNodeId, action, resource }) {
    const decision = this.authorize({ principalNodeId, action, resource });
    if (!decision.ok) throw networkError("EAUTH", decision.error || "Not authorized");
    return decision;
  }

  _resolveNode(nodeId) {
    const node = this.nodes().find((entry) => entry.id === nodeId);
    if (!node) throw networkError("ENOENT", `Node not found: ${nodeId}`);
    return node;
  }

  _resolveCapabilityOnNode(node, ref) {
    if (!isPlainObject(ref)) throw networkError("EINVAL", "Invalid capability reference");
    const capabilityId = typeof ref.capabilityId === "string" ? ref.capabilityId : ref.id;
    const kind = typeof ref.kind === "string" ? ref.kind : null;
    const pluginId = typeof ref.pluginId === "string" && ref.pluginId ? ref.pluginId : null;
    const match = (node.capabilities || []).find((capability) => {
      if (pluginId && capability.pluginId !== pluginId) return false;
      if (kind && capability.kind !== kind) return false;
      return capability.id === capabilityId;
    });
    if (!match) {
      throw networkError("ENOENT", `Capability not found on ${node.id}: ${capabilityId || "unknown"}`);
    }
    return match;
  }

  validateBindingSlots(slots) {
    if (!isPlainObject(slots) || Object.keys(slots).length === 0) {
      throw networkError("EINVAL", "Binding must contain at least one slot");
    }
    const out = {};
    for (const [slot, raw] of Object.entries(slots)) {
      if (typeof slot !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(slot)) {
        throw networkError("EINVAL", `Invalid binding slot name: ${String(slot)}`);
      }
      if (!isPlainObject(raw)) throw networkError("EINVAL", `Invalid binding slot: ${slot}`);
      if (typeof raw.nodeId !== "string" || !NODE_ID_RE.test(raw.nodeId)) {
        throw networkError("EINVAL", `Invalid node id for slot ${slot}`);
      }
      const node = this._resolveNode(raw.nodeId);
      const capability = this._resolveCapabilityOnNode(node, raw);
      out[slot] = {
        nodeId: node.id,
        pluginId: capability.pluginId,
        capabilityId: capability.id,
        kind: capability.kind,
      };
    }
    return out;
  }

  applyBinding({ sessionId, slots, principalNodeId } = {}) {
    const session = this.requireSession(sessionId);
    this.requireAuthorized({
      principalNodeId,
      action: "session.bind",
      resource: `session:${session.id}`,
    });
    const normalizedSlots = this.validateBindingSlots(slots);
    session.binding = {
      version: (session.binding?.version || 0) + 1,
      slots: normalizedSlots,
      updatedAt: new Date().toISOString(),
    };
    this.saveSessions();
    this.emitSessionChanged(session);
    return this.sessionSnapshot(session);
  }

  planBinding({ sessionId, requirements, placementId, principalNodeId } = {}) {
    const session = this.requireSession(sessionId);
    this.requireAuthorized({
      principalNodeId,
      action: "session.bind",
      resource: `session:${session.id}`,
    });
    if (!Array.isArray(requirements) || requirements.length === 0) {
      throw networkError("EINVAL", "Missing binding requirements");
    }
    const placements =
      typeof this.pluginManager?.listPlacements === "function"
        ? this.pluginManager.listPlacements().filter((entry) => entry.status !== "inactive")
        : [];
    let placement = null;
    if (placementId) {
      placement = placements.find(
        (entry) => entry.id === placementId || `${entry.pluginId}:${entry.id}` === placementId,
      );
    } else {
      placement = placements[0] || null;
    }
    if (!placement) throw networkError("ENOENT", "No placement plugin is available");
    return this.pluginManager
      .callPlacement(placement.pluginId, placement.id, {
        session: this.sessionSnapshot(session),
        requirements: clone(requirements),
        nodes: this.nodes(),
        principal: { nodeId: principalNodeId || this.identity.peerId },
      })
      .then((plan) => {
        if (!plan || typeof plan !== "object" || !isPlainObject(plan.slots)) {
          throw networkError("EPROTO", "Placement plugin returned an invalid plan");
        }
        return this.applyBinding({
          sessionId,
          slots: plan.slots,
          principalNodeId,
        });
      });
  }

  async invokeCapability(sessionId, slotOrRef, request = {}, options = {}) {
    const session = this.requireSession(sessionId);
    const principalNodeId = options.principalNodeId || this.identity.peerId;
    this.requireAuthorized({
      principalNodeId,
      action: "session.invoke",
      resource: `session:${session.id}`,
    });
    let ref = slotOrRef;
    let slot = null;
    if (typeof slotOrRef === "string") {
      slot = slotOrRef;
      ref = session.binding?.slots?.[slot];
      if (!ref) throw networkError("ENOENT", `Session has no binding for slot: ${slot}`);
    }
    if (!isPlainObject(ref)) throw networkError("EINVAL", "Invalid capability reference");
    const node = this._resolveNode(ref.nodeId);
    const capability = this._resolveCapabilityOnNode(node, ref);
    const context = {
      sessionId: session.id,
      slot,
      caller: { nodeId: this.identity.peerId },
      principal: { nodeId: principalNodeId },
      targetNodeId: node.id,
    };
    if (node.id === this.identity.peerId) {
      return this.invokeLocalCapability(capability, request, context);
    }
    if (node.enabled === false) {
      throw networkError("EOFFLINE", `Node is not accepting connections: ${node.id}`);
    }
    const resource = `capability:${node.id}/${capability.pluginId}/${capability.kind}/${capability.id}`;
    const grant = this.trust.issueGrant(
      {
        subject: this.identity.peerId,
        resource,
        actions: ["capability.invoke"],
        constraints: {
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          sessionId: session.id,
          targetNodeId: node.id,
        },
      },
      { store: false },
    );
    const response = await this.rpcCall(
      node.id,
      {
        type: "capability.invoke",
        capability: {
          pluginId: capability.pluginId,
          id: capability.id,
          kind: capability.kind,
        },
        resource,
        payload: request,
        context: { ...context, grant },
      },
      options.timeoutMs || RPC_DEFAULT_TIMEOUT_MS,
    );
    return response;
  }

  async invokeLocalCapability(capability, request, context) {
    if (typeof this.pluginManager?.callCapability !== "function") {
      throw networkError("EFAIL", "Plugin manager cannot invoke capabilities");
    }
    return this.pluginManager.callCapability(
      capability.pluginId,
      capability.id,
      request,
      context,
    );
  }

  findRoute(targetNodeId) {
    for (const [providerKey, nodes] of this.providerNodes) {
      const node = nodes.find((entry) => entry.id === targetNodeId);
      if (!node) continue;
      if (node.enabled === false) continue;
      const provider = this.providers.get(providerKey);
      if (!provider || provider.status !== "online") continue;
      return { provider, node };
    }
    return null;
  }

  async openChannel(targetNodeId, options = {}) {
    if (typeof targetNodeId !== "string" || !NODE_ID_RE.test(targetNodeId)) {
      throw networkError("EINVAL", "Invalid target node id");
    }
    if (targetNodeId === this.identity.peerId) {
      throw networkError("EINVAL", "Cannot open a transport channel to the local node");
    }
    const route = this.findRoute(targetNodeId);
    if (!route) throw networkError("EOFFLINE", `Target node is unreachable: ${targetNodeId}`);
    const channelId = `ch_${randomBytes(12).toString("hex")}`;
    const channel = new RemoteChannel(this, channelId, targetNodeId, route.provider);
    this.channels.set(channelId, channel);
    channel.on("error", () => {});
    try {
      await this.pluginManager.callPluginService(
        route.provider.pluginId,
        "transport.dial",
        {
          transportId: route.provider.id,
          channelId,
          remoteNodeId: targetNodeId,
          options: isPlainObject(options) ? clone(options) : {},
        },
        15_000,
      );
    } catch (error) {
      channel.closeFromHost();
      throw error;
    }
    if (channel.remoteClosed) {
      throw networkError("ECONN", `Transport provider closed the channel to ${targetNodeId}`);
    }
    return channel;
  }

  rpcCall(targetNodeId, message, timeoutMs = RPC_DEFAULT_TIMEOUT_MS) {
    return this.openChannel(targetNodeId, { mode: "rpc" }).then(
      (channel) =>
        new Promise((resolve, reject) => {
          const requestId = `r_${randomBytes(8).toString("hex")}`;
          let buffer = "";
          let settled = false;
          const finish = (error, result) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try {
              channel.destroy();
            } catch {
              /* ignore */
            }
            if (error) reject(error);
            else resolve(result);
          };
          const timer = setTimeout(() => {
            finish(networkError("ETIMEDOUT", `Node RPC timed out: ${targetNodeId}`));
          }, timeoutMs);
          timer.unref?.();
          channel.on("data", (chunk) => {
            if (settled) return;
            buffer += chunk.toString("utf8");
            const index = buffer.indexOf("\n");
            if (index < 0) return;
            const line = buffer.slice(0, index);
            let response;
            try {
              response = JSON.parse(line);
            } catch {
              finish(networkError("EPROTO", `Invalid node RPC response from ${targetNodeId}`));
              return;
            }
            if (!response || response.requestId !== requestId) {
              finish(networkError("EPROTO", "Mismatched node RPC response"));
              return;
            }
            if (response.ok) finish(null, response.result);
            else finish(networkError(response.code || "ERPC", response.error || "Node RPC failed"));
          });
          channel.on("error", (error) => finish(error));
          channel.on("close", () => {
            if (!settled) finish(networkError("EDISCONNECTED", "Node RPC channel closed"));
          });
          channel.write(
            `${JSON.stringify({ ...message, requestId })}\n`,
            (error) => {
              if (error) finish(error);
            },
          );
        }),
    );
  }

  async _handleIncomingChannel(channel, remoteNodeId) {
    let buffer = "";
    let queue = Promise.resolve();
    channel.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        queue = queue
          .then(() => this.handleIncomingLine(line, channel, remoteNodeId))
          .catch((error) => this.log("node request handling failed", error?.message || error));
      }
    });
    await new Promise((resolve) => {
      channel.on("close", resolve);
      channel.on("end", resolve);
    });
  }

  async handleIncomingLine(line, channel, remoteNodeId) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    const requestId = typeof message.requestId === "string" ? message.requestId : null;
    try {
      const result = await this.handleNodeRequest(message, remoteNodeId);
      if (requestId) {
        channel.write(`${JSON.stringify({ type: "result", requestId, ok: true, result })}\n`);
      }
    } catch (error) {
      if (requestId) {
        channel.write(
          `${JSON.stringify({
            type: "result",
            requestId,
            ok: false,
            code: error?.code || "ERPC",
            error: error?.message ? String(error.message) : String(error),
          })}\n`,
        );
      }
    }
  }

  async handleNodeRequest(message, remoteNodeId) {
    if (message.type === "ping") {
      return {
        ok: true,
        pong: true,
        nodeId: this.identity.peerId,
        name: this.identity.name || "ACP Remote",
        nonce: typeof message.nonce === "string" ? message.nonce : null,
      };
    }
    if (message.type !== "capability.invoke") {
      throw networkError("EPROTO", `Unknown node RPC type: ${String(message.type)}`);
    }
    const caller = message.context?.caller;
    if (!caller || caller.nodeId !== remoteNodeId) {
      throw networkError("EAUTH", "Caller identity does not match the transport channel");
    }
    const ref = message.capability;
    if (
      !ref ||
      typeof ref.pluginId !== "string" ||
      typeof ref.id !== "string" ||
      typeof ref.kind !== "string"
    ) {
      throw networkError("EINVAL", "Invalid capability reference");
    }
    const key = `${ref.pluginId}:${ref.id}`;
    const localCapability = this.localCapabilities.get(key);
    if (!localCapability || localCapability.kind !== ref.kind) {
      throw networkError("ENOENT", `Capability is not served by this node: ${ref.id}`);
    }
    const expectedResource = `capability:${this.identity.peerId}/${ref.pluginId}/${ref.kind}/${ref.id}`;
    if (message.resource !== expectedResource) {
      throw networkError("EAUTH", "Capability resource does not match this node");
    }
    const grant = message.context?.grant;
    const verified = this.trust.verifyGrant(grant);
    if (!verified.ok) throw networkError("EAUTH", verified.error || "Invalid capability grant");
    const decision = this.trust.authorize({
      principal: { nodeId: remoteNodeId },
      action: "capability.invoke",
      resource: expectedResource,
      grants: [grant],
    });
    if (!decision.ok) throw networkError("EAUTH", decision.error || "Not authorized");
    return this.invokeLocalCapability(localCapability, message.payload ?? {}, {
      ...(isPlainObject(message.context) ? message.context : {}),
      caller: { nodeId: remoteNodeId },
      targetNodeId: this.identity.peerId,
    });
  }

  async pingNode(targetNodeId, { timeoutMs = RPC_DEFAULT_TIMEOUT_MS } = {}) {
    if (targetNodeId === this.identity.peerId) {
      return { ok: true, pong: true, nodeId: this.identity.peerId, self: true };
    }
    return this.rpcCall(
      targetNodeId,
      { type: "ping", nonce: randomBytes(8).toString("hex") },
      timeoutMs,
    );
  }

  status() {
    return {
      identity: this.identityInfo(),
      providers: [...this.providers.values()].map((provider) => ({ ...provider })),
      localCapabilities: [...this.localCapabilities.values()].map((capability) => ({ ...capability })),
      nodes: this.nodes().map((node) => ({
        id: node.id,
        name: node.name,
        enabled: node.enabled,
        capabilities: (node.capabilities || []).map((capability) => ({
          pluginId: capability.pluginId,
          id: capability.id,
          kind: capability.kind,
        })),
      })),
      sessions: [...this.sessions.keys()],
      channels: this.channels.size,
    };
  }

  close() {
    this.closed = true;
    this.detachPluginManager();
    for (const channel of [...this.channels.values()]) {
      try {
        channel.closeFromHost();
      } catch {
        /* ignore */
      }
    }
    this.channels.clear();
    this.providers.clear();
    this.providerNodes.clear();
  }
}

export function nodeIdMatchesPublicKey(nodeId, publicKey) {
  try {
    return peerIdFromPublicKey(publicKey) === nodeId;
  } catch {
    return false;
  }
}
