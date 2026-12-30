import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PluginManager } from "../electron/lib/plugins.mjs";
import { Controller } from "../electron/lib/controller.mjs";
import { NetworkService } from "../electron/lib/node-network/service.mjs";
import { TrustService } from "../electron/lib/node-network/trust.mjs";
import { generateIdentity } from "../electron/lib/peer/peer-protocol.mjs";
import { startGatewayBridge } from "../prototype/gateway-bridge.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..");
const PLUGINS_DIR = join(__dirname, "../examples/network-plugins");
const ALL_PLUGINS = [
  "official.gateway-transport",
  "official.node-capabilities",
  "official.fabric-scheduler",
  "official.team-policy",
];

async function waitFor(check, { timeout = 10_000, interval = 25, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  const detail = last instanceof Error ? last.message : JSON.stringify(last);
  throw new Error(`Timed out waiting for ${label} (last=${detail})`);
}

// Windows holds the working directory open until both child processes exit.
function waitForHosts(manager, network) {
  return Promise.all([manager.child, network.transportWorker?.child].map((child) =>
    child && child.exitCode === null && child.signalCode === null
      ? new Promise((resolve) => child.once("close", resolve))
      : Promise.resolve(),
  ));
}

function seedStorage(stateDir, pluginId, values) {
  const dir = join(stateDir, "plugin-data");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${pluginId}.json`),
    JSON.stringify({ version: 1, values }),
    { mode: 0o600 },
  );
}

async function createNode(t, { name, enabledPlugins = ALL_PLUGINS, storage = {}, identity, android = false } = {}) {
  const nodeIdentity = identity || generateIdentity({ name });
  const stateDir = mkdtempSync(join(tmpdir(), "acp-network-test-"));
  const enabled = {};
  for (const id of ALL_PLUGINS) enabled[id] = enabledPlugins.includes(id);
  writeFileSync(join(stateDir, "plugins.json"), JSON.stringify({ version: 1, enabled }), {
    mode: 0o600,
  });
  for (const [pluginId, values] of Object.entries(storage)) {
    seedStorage(stateDir, pluginId, values);
  }
  const logs = [];
  const log = (...args) => logs.push(args.map(String).join(" "));
  const network = new NetworkService({ identity: nodeIdentity, stateDir, logger: log, android });
  const manager = new PluginManager({
    stateDir,
    officialPluginsDir: PLUGINS_DIR,
    appVersion: "0.1.0-beta.8",
    log: (level, pluginId, message) => logs.push(`${level}:${pluginId || ""}:${message}`),
  });
  network.attachPluginManager(manager);
  t.after(async () => {
    const exited = waitForHosts(manager, network);
    try {
      network.close();
    } finally {
      manager.dispose();
    }
    await exited;
    rmSync(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  manager.load();
  await manager.waitReady();
  await network.refreshPlugins();
  return { identity: nodeIdentity, stateDir, network, manager, logs };
}

function gatewayStorage(url, tenant, accountToken) {
  const config = { url };
  if (tenant) config.tenant = tenant;
  if (accountToken) config.accountToken = accountToken;
  return { "official.gateway-transport": { config } };
}

function capabilityStorage(capabilities) {
  return { "official.node-capabilities": { config: { capabilities } } };
}

test("scenario 1: simple bridge gateway discovers nodes and relays channels", { timeout: 30_000 }, async (t) => {
  const gateway = await startGatewayBridge();
  t.after(() => gateway.close());
  const storage = gatewayStorage(gateway.url);
  const a = await createNode(t, {
    name: "node-a",
    enabledPlugins: ["official.gateway-transport"],
    storage,
    android: true,
  });
  const b = await createNode(t, {
    name: "node-b",
    enabledPlugins: ["official.gateway-transport"],
    storage: gatewayStorage(gateway.url),
  });

  await waitFor(
    () =>
      a.network.nodes().some((node) => node.id === b.identity.peerId) &&
      b.network.nodes().some((node) => node.id === a.identity.peerId),
    { label: "both nodes discovered through gateway" },
  );

  const aView = a.network.nodes().find((node) => node.id === b.identity.peerId);
  assert.equal(aView.name, "node-b");
  assert.equal(aView.enabled, true);
  assert.equal(aView.providerId, "gateway");

  const pong = await a.network.pingNode(b.identity.peerId);
  assert.equal(pong.ok, true);
  assert.equal(pong.pong, true);
  assert.equal(pong.nodeId, b.identity.peerId);
  assert.equal(pong.name, "node-b");
});

test("scenario 2: merchant gateway isolates tenants and rejects bad accounts", { timeout: 30_000 }, async (t) => {
  const gateway = await startGatewayBridge({
    accounts: { tenantA: "token-a", tenantB: "token-b" },
  });
  t.after(() => gateway.close());
  const a1 = await createNode(t, {
    name: "a1",
    enabledPlugins: ["official.gateway-transport"],
    storage: gatewayStorage(gateway.url, "tenantA", "token-a"),
  });
  const a2 = await createNode(t, {
    name: "a2",
    enabledPlugins: ["official.gateway-transport"],
    storage: gatewayStorage(gateway.url, "tenantA", "token-a"),
  });
  const b1 = await createNode(t, {
    name: "b1",
    enabledPlugins: ["official.gateway-transport"],
    storage: gatewayStorage(gateway.url, "tenantB", "token-b"),
  });
  const bad = await createNode(t, {
    name: "bad",
    enabledPlugins: ["official.gateway-transport"],
    storage: gatewayStorage(gateway.url, "tenantA", "wrong-token"),
  });

  await waitFor(
    () =>
      a1.network.nodes().some((node) => node.id === a2.identity.peerId) &&
      a2.network.nodes().some((node) => node.id === a1.identity.peerId),
    { label: "tenantA peers discovered each other" },
  );

  // Tenant A sees tenant A only.
  const a1RemoteIds = a1.network.nodes().map((node) => node.id).filter((id) => id !== a1.identity.peerId);
  assert.deepEqual(a1RemoteIds, [a2.identity.peerId]);
  assert.ok(!a1RemoteIds.includes(b1.identity.peerId));
  assert.ok(!a1RemoteIds.includes(bad.identity.peerId));

  // Tenant B sees no tenant A nodes and bad credentials never register.
  const b1RemoteIds = b1.network.nodes().map((node) => node.id).filter((id) => id !== b1.identity.peerId);
  assert.deepEqual(b1RemoteIds, []);
  assert.ok(!b1RemoteIds.includes(a1.identity.peerId));
  await waitFor(
    () =>
      bad.logs.some((line) => line.includes("invalid account token")) &&
      gateway.peerCount() === 3,
    { label: "bad-account rejection" },
  );
  assert.equal(gateway.peerCount(), 3);

  // Same tenant relays; cross-tenant destination is unreachable from the directory.
  const pong = await a1.network.pingNode(a2.identity.peerId);
  assert.equal(pong.nodeId, a2.identity.peerId);
  await assert.rejects(() => a1.network.pingNode(b1.identity.peerId), /unreachable/i);
  await assert.rejects(() => b1.network.pingNode(a1.identity.peerId), /unreachable/i);
});

test("scenario 3: team roles become signed grants enforced by the core", { timeout: 30_000 }, async (t) => {
  const viewer = generateIdentity({ name: "viewer" });
  const member = generateIdentity({ name: "member" });
  const admin = generateIdentity({ name: "admin" });
  const owner = await createNode(t, {
    name: "owner",
    enabledPlugins: ["official.node-capabilities", "official.team-policy"],
    storage: {
      ...capabilityStorage(["storage", "execution", "compute", "terminal"]),
      "official.team-policy": {
        team: {
          roles: {
            viewer: ["session.read", "workspace.read"],
            member: ["session.read", "session.send", "session.invoke", "workspace.read"],
            admin: [
              "session.read",
              "session.send",
              "session.approve",
              "session.invoke",
              "session.bind",
              "session.manage",
              "workspace.read",
              "workspace.write",
              "capability.invoke",
            ],
          },
          members: {
            [viewer.peerId]: "viewer",
            [member.peerId]: "member",
            [admin.peerId]: "admin",
          },
        },
      },
    },
  });
  const session = owner.network.createSession({ title: "team session" });
  const resource = `session:${session.id}`;
  owner.network.applyBinding({
    sessionId: session.id,
    slots: {
      compute: {
        nodeId: owner.identity.peerId,
        pluginId: "official.node-capabilities",
        capabilityId: "compute",
        kind: "compute.tool",
      },
    },
  });

  const applied = await owner.manager.settingsAction(
    "official.team-policy",
    "default",
    { type: "applyPolicy" },
    { values: { resource } },
  );
  assert.equal(applied.ok, true);
  assert.equal(applied.granted, 3);

  const check = (principalNodeId, action) =>
    owner.network.authorize({ principalNodeId, action, resource }).ok;
  assert.equal(check(viewer.peerId, "session.read"), true);
  assert.equal(check(viewer.peerId, "session.send"), false);
  assert.equal(check(viewer.peerId, "session.invoke"), false);
  assert.equal(check(member.peerId, "session.send"), true);
  assert.equal(check(member.peerId, "session.invoke"), true);
  assert.equal(check(member.peerId, "session.approve"), false);
  assert.equal(check(admin.peerId, "session.approve"), true);
  assert.equal(check(admin.peerId, "workspace.write"), true);

  // Enforcement in capability dispatch: viewer denied, member/admin allowed.
  await assert.rejects(
    () =>
      owner.network.invokeCapability(
        session.id,
        "compute",
        { op: "sum", values: [1, 2, 3] },
        { principalNodeId: viewer.peerId },
      ),
    (error) => error.code === "EAUTH",
  );
  const memberResult = await owner.network.invokeCapability(
    session.id,
    "compute",
    { op: "sum", values: [1, 2, 3] },
    { principalNodeId: member.peerId },
  );
  assert.equal(memberResult.value, 6);
  const adminResult = await owner.network.invokeCapability(
    session.id,
    "compute",
    { op: "upper", text: "abc" },
    { principalNodeId: admin.peerId },
  );
  assert.equal(adminResult.value, "ABC");

  // Revocation is effective immediately.
  const grants = owner.network.trust.listGrants();
  const viewerGrant = grants.find((grant) => grant.subject === viewer.peerId);
  assert.ok(viewerGrant);
  owner.network.trust.revokeGrant(viewerGrant.id);
  assert.equal(check(viewer.peerId, "session.read"), false);
});

test("scenario 4: central hub schedules storage/execution/compute/terminal across edge nodes in one session", { timeout: 60_000 }, async (t) => {
  const gateway = await startGatewayBridge();
  t.after(() => gateway.close());
  const owner = await createNode(t, {
    name: "user-terminal",
    enabledPlugins: ["official.gateway-transport", "official.fabric-scheduler"],
    storage: gatewayStorage(gateway.url),
  });
  const edgeSpecs = [
    ["storage", "storage"],
    ["execution", "execution"],
    ["compute", "compute"],
    ["terminal", "terminal"],
  ];
  const edges = {};
  for (const [name, capability] of edgeSpecs) {
    edges[name] = await createNode(t, {
      name: `edge-${name}`,
      enabledPlugins: ["official.gateway-transport", "official.node-capabilities"],
      storage: {
        ...gatewayStorage(gateway.url),
        ...capabilityStorage([capability]),
      },
    });
    edges[name].network.trust.addTrustedIssuer({
      nodeId: owner.identity.peerId,
      publicKey: owner.identity.identityPub,
    });
  }

  await waitFor(
    () => {
      const remote = owner.network.nodes().filter((node) => node.id !== owner.identity.peerId);
      return remote.length === 4 && remote.every((node) => node.capabilities.length === 1);
    },
    { label: "owner discovered all four capability edge nodes" },
  );
  for (const [name, edge] of Object.entries(edges)) {
    assert.ok(owner.network.nodes().some((node) => node.id === edge.identity.peerId && node.name === `edge-${name}`));
  }

  const session = owner.network.createSession({ title: "distributed session" });
  const requirements = [
    { slot: "storage", kind: "storage.workspace" },
    { slot: "execution", kind: "execution.harness" },
    { slot: "compute", kind: "compute.tool" },
    { slot: "terminal", kind: "terminal.shell" },
  ];
  const bound = await owner.network.planBinding({ sessionId: session.id, requirements });
  const slots = bound.binding.slots;
  assert.equal(slots.storage.nodeId, edges.storage.identity.peerId);
  assert.equal(slots.execution.nodeId, edges.execution.identity.peerId);
  assert.equal(slots.compute.nodeId, edges.compute.identity.peerId);
  assert.equal(slots.terminal.nodeId, edges.terminal.identity.peerId);
  assert.equal(bound.ownerNodeId, owner.identity.peerId);

  const write = await owner.network.invokeCapability(session.id, "storage", {
    op: "write",
    path: "notes.txt",
    content: "distributed hello",
  });
  assert.equal(write.ok, true);
  assert.equal(write.nodeId, edges.storage.identity.peerId);

  const read = await owner.network.invokeCapability(session.id, "storage", {
    op: "read",
    path: "notes.txt",
  });
  assert.equal(read.content, "distributed hello");

  const execution = await owner.network.invokeCapability(session.id, "execution", {
    prompt: "summarize notes",
  });
  assert.equal(execution.output, "executed:summarize notes");
  assert.equal(execution.nodeId, edges.execution.identity.peerId);

  const compute = await owner.network.invokeCapability(session.id, "compute", {
    op: "sum",
    values: [4, 5, 6],
  });
  assert.equal(compute.value, 15);
  assert.equal(compute.nodeId, edges.compute.identity.peerId);

  const terminal = await owner.network.invokeCapability(session.id, "terminal", {
    command: "pwd",
  });
  assert.equal(terminal.exitCode, 0);
  assert.equal(terminal.output, "$ pwd");
  assert.equal(terminal.nodeId, edges.terminal.identity.peerId);
});

test("trust grants reject tampering, expiry and untrusted issuers", () => {
  const owner = generateIdentity({ name: "owner" });
  const peer = generateIdentity({ name: "peer" });
  const stranger = generateIdentity({ name: "stranger" });
  const trust = new TrustService({ identity: owner });
  const grant = trust.issueGrant({
    subject: peer.peerId,
    resource: "session:s_1",
    actions: ["session.read"],
    constraints: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
  });
  assert.equal(trust.verifyGrant(grant).ok, true);
  assert.equal(trust.authorize({ principal: { nodeId: peer.peerId }, action: "session.read", resource: "session:s_1" }).ok, true);
  assert.equal(trust.authorize({ principal: { nodeId: peer.peerId }, action: "session.send", resource: "session:s_1" }).ok, false);

  const tampered = { ...grant, actions: ["session.read", "session.send"] };
  assert.equal(trust.verifyGrant(tampered).ok, false);

  const expired = trust.issueGrant({
    subject: peer.peerId,
    resource: "session:s_1",
    actions: ["session.read"],
    constraints: { expiresAt: new Date(Date.now() - 1000).toISOString() },
  });
  assert.equal(trust.verifyGrant(expired).ok, false);

  const strangerTrust = new TrustService({ identity: stranger });
  const foreign = strangerTrust.issueGrant({
    subject: peer.peerId,
    resource: "session:s_1",
    actions: ["session.read"],
  });
  assert.equal(trust.verifyGrant(foreign).ok, false);
  trust.addTrustedIssuer({ nodeId: stranger.peerId, publicKey: stranger.identityPub });
  assert.equal(trust.verifyGrant(foreign).ok, true);

  const readonly = trust.issueGrant({
    subject: peer.peerId,
    resource: "session:s_1",
    actions: ["session.*"],
    constraints: { readOnly: true },
  });
  assert.equal(trust.authorize({ principal: { nodeId: peer.peerId }, action: "session.read", resource: "session:s_1" }).ok, true);
  assert.equal(trust.authorize({ principal: { nodeId: peer.peerId }, action: "session.send", resource: "session:s_1" }).ok, false);
  assert.ok(readonly);
});

test("existing paired-peer share/approval policy is evaluated through signed grants", () => {
  const owner = generateIdentity({ name: "owner" });
  const peer = generateIdentity({ name: "peer" });
  const network = new NetworkService({ identity: owner });
  const peerId = peer.peerId;
  assert.equal(
    network.authorizePeerAction(peerId, "conversation.read", { shareMode: "off" }).ok,
    false,
  );
  const readOnly = { shareMode: "read", approve: "peer" };
  assert.equal(network.authorizePeerAction(peerId, "conversation.read", readOnly).ok, true);
  assert.equal(network.authorizePeerAction(peerId, "workspace.read", readOnly).ok, true);
  assert.equal(network.authorizePeerAction(peerId, "conversation.write", readOnly).ok, false);
  assert.equal(network.authorizePeerAction(peerId, "session.approve", readOnly).ok, false);

  const continueOwnerApproval = { shareMode: "continue", approve: "owner" };
  assert.equal(network.authorizePeerAction(peerId, "conversation.write", continueOwnerApproval).ok, true);
  assert.equal(network.authorizePeerAction(peerId, "conversation.create", continueOwnerApproval).ok, true);
  assert.equal(network.authorizePeerAction(peerId, "session.approve", continueOwnerApproval).ok, false);

  const continuePeerApproval = { shareMode: "continue", approve: "peer" };
  assert.equal(network.authorizePeerAction(peerId, "session.approve", continuePeerApproval).ok, true);
  assert.equal(network.authorizePeerAction(peerId, "session.question", continuePeerApproval).ok, true);
  // Grants are generated from the current policy, not persisted across changes.
  assert.equal(network.authorizePeerAction(peerId, "session.approve", continueOwnerApproval).ok, false);
});

test("network service is wired into the application Controller and plugin host", { timeout: 30_000 }, async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "acp-network-controller-"));
  const enabled = {};
  for (const id of ALL_PLUGINS) enabled[id] = id === "official.node-capabilities";
  writeFileSync(join(stateDir, "plugins.json"), JSON.stringify({ version: 1, enabled }), {
    mode: 0o600,
  });
  seedStorage(stateDir, "official.node-capabilities", {
    config: { capabilities: ["compute", "storage"] },
  });
  const controller = new Controller({
    statePath: join(stateDir, "state.json"),
    hostScriptPath: join(REPO_ROOT, "host/host.mjs"),
    officialPluginsDir: PLUGINS_DIR,
    appVersion: "0.1.0-beta.8",
  });
  t.after(async () => {
    const exited = waitForHosts(controller.pluginManager, controller.network);
    controller.dispose();
    await exited;
    rmSync(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  controller.load();
  await controller.pluginManager.waitReady();
  await waitFor(
    () => controller.network.status().localCapabilities.length === 2,
    { label: "Controller network service sees plugin capabilities" },
  );
  const kinds = controller.network
    .status()
    .localCapabilities.map((capability) => capability.kind)
    .sort();
  assert.deepEqual(kinds, ["compute.tool", "storage.workspace"]);
});
