// The transport implementation lives in transport.mjs and is loaded by the
// dedicated transport worker. This main module keeps the plugin installable by
// the ordinary plugin host as well.
export default async function activate(ctx) {
  return ctx.settings.register({
    id: "nodes",
    title: "SSH execution nodes",
    description: "Configure stable node identities and replaceable SSH endpoint hints.",
    async render() {
      const config = (await ctx.storage.get("config")) || {};
      const node = Array.isArray(config.nodes) && config.nodes[0] && typeof config.nodes[0] === "object"
        ? config.nodes[0]
        : {};
      const endpoint = Array.isArray(node.endpoints) && node.endpoints[0] ? node.endpoints[0] : node;
      return {
        title: "Windows execution node",
        description: "The node ID and public key pin the device. IP addresses are only endpoint hints and may change with DHCP.",
        sections: [{
          type: "form",
          id: "node",
          title: "Connection",
          hint: "Use the node ID reported by the agent. Configure a DHCP reservation or provide more than one endpoint when the address can change.",
          submitLabel: "Save and connect",
          fields: [
            { name: "name", label: "Display name", type: "text", value: String(node.name || "Windows node") },
            { name: "nodeId", label: "Stable node ID", type: "text", value: String(node.nodeId || node.expectedNodeId || ""), required: true },
            { name: "publicKey", label: "Pinned node public key", type: "text", value: String(node.expectedPublicKey || ""), required: true },
            { name: "host", label: "SSH host or current IP", type: "text", value: String(endpoint.host || node.host || ""), required: true },
            { name: "endpoints", label: "Fallback endpoints (comma-separated)", type: "text", value: Array.isArray(node.endpoints) ? node.endpoints.map((item) => typeof item === "string" ? item : item?.host).filter(Boolean).join(",") : "" },
            { name: "port", label: "SSH port", type: "text", value: String(endpoint.port || node.port || 22) },
            { name: "user", label: "Windows user", type: "text", value: String(node.user || ""), required: true },
            { name: "identityFile", label: "SSH private key path", type: "text", value: String(node.identityFile || "") },
            { name: "hostKeyAlias", label: "SSH host key alias", type: "text", value: String(node.hostKeyAlias || "") },
            { name: "knownHostsFile", label: "SSH known-hosts file", type: "text", value: String(node.knownHostsFile || "") },
            { name: "agentPath", label: "Agent path on Windows", type: "text", value: String(node.agentPath || "%USERPROFILE%\\.acp-remote\\windows-node-agent.mjs"), required: true },
            { name: "statePath", label: "Node identity file", type: "text", value: String(node.statePath || "%USERPROFILE%\\.acp-remote\\windows-node-agent\\identity.json"), required: true },
            { name: "workspace", label: "Node workspace", type: "text", value: String(node.workspace || "%USERPROFILE%\\ACP Remote Workspace"), required: true },
          ],
        }],
      };
    },
    async action(action, input) {
      if (action?.type !== "submit" && action?.id !== "node" && action?.id !== "save") {
        return { ok: false, error: "Unknown node settings action" };
      }
      const values = input?.values && typeof input.values === "object" ? input.values : {};
      const required = ["nodeId", "publicKey", "host", "user", "agentPath", "statePath", "workspace"];
      for (const field of required) {
        if (typeof values[field] !== "string" || !values[field].trim()) return { ok: false, error: `${field} is required` };
      }
      const config = {
        nodes: [{
          name: String(values.name || "Windows node").trim(),
          nodeId: String(values.nodeId).trim(),
          expectedNodeId: String(values.nodeId).trim(),
          expectedPublicKey: String(values.publicKey).trim(),
          host: String(values.host).trim(),
          endpoints: [String(values.host).trim(), ...String(values.endpoints || "").split(",").map((item) => item.trim()).filter(Boolean)]
            .filter((value, index, list) => list.indexOf(value) === index)
            .map((value) => ({ host: value, port: Number(values.port) > 0 ? Number(values.port) : 22 })),
          port: Number(values.port) > 0 ? Number(values.port) : 22,
          user: String(values.user).trim(),
          identityFile: String(values.identityFile || "").trim(),
          hostKeyAlias: String(values.hostKeyAlias || "").trim(),
          knownHostsFile: String(values.knownHostsFile || "").trim(),
          agentPath: String(values.agentPath).trim(),
          statePath: String(values.statePath).trim(),
          workspace: String(values.workspace).trim(),
          allowUnsigned: false,
        }],
      };
      await ctx.storage.set("config", config);
      await ctx.network.reloadTransport("ssh-node");
      return { ok: true, message: "Saved. The SSH execution node is reconnecting." };
    },
  });
}
