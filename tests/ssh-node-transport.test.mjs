import test from "node:test";
import assert from "node:assert/strict";
import { generateIdentity } from "../electron/lib/peer/peer-protocol.mjs";
import { TrustService } from "../electron/lib/node-network/trust.mjs";
import activate from "../official-plugins/official.ssh-node-transport/transport.mjs";

const enabled = process.env.ACP_REMOTE_WINDOWS_NODE_TEST === "1";

test("SSH node transport discovers and invokes a real Windows node", { skip: !enabled, timeout: 30_000 }, async () => {
  const identity = generateIdentity({ name: "A test client" });
  const nodes = [];
  let provider = null;
  const cleanup = await activate({
    storage: {
      async get(key) {
        if (key === "resolvedEndpoints") return {};
        assert.equal(key, "config");
        return {
          nodes: [{
            name: process.env.ACP_REMOTE_WINDOWS_NODE_NAME || "Windows test node",
            host: process.env.ACP_REMOTE_WINDOWS_NODE_HOST,
            user: process.env.ACP_REMOTE_WINDOWS_NODE_USER,
            port: Number(process.env.ACP_REMOTE_WINDOWS_NODE_PORT || 22),
            identityFile: process.env.ACP_REMOTE_WINDOWS_NODE_KEY || "",
            hostKeyAlias: process.env.ACP_REMOTE_WINDOWS_NODE_HOST_KEY_ALIAS || "",
            agentPath: process.env.ACP_REMOTE_WINDOWS_NODE_AGENT,
            statePath: process.env.ACP_REMOTE_WINDOWS_NODE_STATE,
            workspace: process.env.ACP_REMOTE_WINDOWS_NODE_WORKSPACE,
            allowUnsigned: false,
          }],
        };
      },
      async set(key, value) {
        assert.equal(key, "resolvedEndpoints");
        assert.ok(value && typeof value === "object");
      },
    },
    network: { identity: async () => ({ nodeId: identity.peerId, publicKey: identity.identityPub }) },
    logger: { warn() {} },
    transports: { register(value) { provider = value; return () => {}; } },
  });
  assert.equal(typeof cleanup, "function");
  const env = {
    setNodes(value) { nodes.splice(0, nodes.length, ...value); },
    setStatus() {},
  };
  await provider.start(env);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].platform, "win32");
  assert.ok(nodes[0].id.startsWith("p_"));

  const received = [];
  const handlers = [];
  let input = null;
  let closeHandler = null;
  const channel = {
    onData(handler) { handlers.push(handler); input = handler; },
    onClose(handler) { closeHandler = handler; },
    write(data) { received.push(Buffer.from(data)); },
    close() { closeHandler?.(); },
  };
  await provider.dial(nodes[0].id, { kind: "node-rpc" }, channel);
  await new Promise((resolve) => setTimeout(resolve, 300));
  for (const handler of handlers) {
    handler(Buffer.from(JSON.stringify({ type: "ping", requestId: "ping-1" }) + "\n"));
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && !received.some((chunk) => chunk.toString("utf8").includes('"requestId":"ping-1"'))) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const output = Buffer.concat(received).toString("utf8");
  assert.match(output, /"requestId":"ping-1"/);
  assert.match(output, /"pong":true/);
  const trust = new TrustService({ identity });
  const resource = `capability:${nodes[0].id}/core.windows-node/storage.workspace/storage`;
  const grant = trust.issueGrant(
    {
      subject: identity.peerId,
      resource,
      actions: ["capability.invoke"],
      constraints: {
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        sessionId: "s_real_windows_node_test",
        targetNodeId: nodes[0].id,
      },
    },
    { store: false },
  );
  input(Buffer.from(JSON.stringify({
    type: "capability.invoke",
    requestId: "signed-1",
    capability: { pluginId: "core.windows-node", id: "storage", kind: "storage.workspace" },
    resource,
    payload: { op: "write", path: "signed-test.txt", content: "grant-ok" },
    context: { caller: { nodeId: identity.peerId }, grant },
  }) + "\n"));
  const signedDeadline = Date.now() + 10_000;
  while (Date.now() < signedDeadline && !received.some((chunk) => chunk.toString("utf8").includes('"requestId":"signed-1"'))) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const signedOutput = Buffer.concat(received).toString("utf8");
  assert.match(signedOutput, /"requestId":"signed-1"/);
  assert.match(signedOutput, /"ok":true/);
  await provider.stop();
});
