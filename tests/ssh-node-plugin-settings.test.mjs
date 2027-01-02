import test from "node:test";
import assert from "node:assert/strict";
import activate from "../official-plugins/official.ssh-node-transport/index.mjs";

function harness(initial) {
  const values = { ...initial };
  const calls = [];
  const ctx = {
    storage: {
      async get(key) { return values[key]; },
      async set(key, value) { values[key] = value; calls.push({ key, value }); },
    },
    settings: {
      register(definition) { ctx.definition = definition; return definition; },
    },
    network: {
      async reloadTransport() { return { ok: true }; },
      async nodes() {
        return { nodes: [{ id: "p_local", platform: "linux" }, ...(values.remoteNodes || [])] };
      },
    },
  };
  return { ctx, values, calls };
}

test("SSH node settings deduplicate stable identities and hide registered discoveries", async () => {
  const { ctx, values } = harness({
    config: {
      nodes: [
        { name: "My PC", host: "10.0.0.5", user: "Hifive", port: 22, nodeId: "p_same", expectedPublicKey: "pub" },
        { name: "Duplicate", host: "10.0.0.5", user: "hifive", port: 22, nodeId: "p_same", expectedPublicKey: "pub" },
      ],
    },
    discoveryCandidates: [{ id: "p_same", host: "10.0.0.5", user: "hifive", capabilities: [] }],
  });
  await activate(ctx);
  const view = await ctx.definition.render();
  assert.equal(view.sections[1].items.length, 1);
  assert.equal(view.sections[1].items[0].title, "My PC");
  assert.equal(view.sections[2].items.length, 0);
  assert.equal(values.config.nodes.length, 1);
});

test("adding the same route with different username casing updates one node", async () => {
  const { ctx, values } = harness({
    config: {
      nodes: [{ name: "My PC", host: "10.0.0.5", user: "Hifive", port: 22, nodeId: "p_same", expectedPublicKey: "pub" }],
    },
    remoteNodes: [{ id: "p_same", platform: "win32", publicKey: "pub" }],
  });
  await activate(ctx);
  const result = await ctx.definition.action({
    type: "submit",
    id: "add-node",
    values: { name: "Renamed PC", host: "10.0.0.5", user: "hifive", port: "22", nodeId: "p_same", publicKey: "pub" },
  }, {});
  assert.equal(result.ok, true);
  assert.equal(values.config.nodes.length, 1);
  assert.equal(values.config.nodes[0].name, "Renamed PC");
});
