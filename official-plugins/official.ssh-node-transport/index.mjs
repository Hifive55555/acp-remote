// The transport implementation lives in transport.mjs and is loaded by the
// dedicated transport worker. This module owns the user-facing registration
// flow. Users enter an SSH route once. The first successful agent hello pins
// the durable node identity automatically, so node IDs and public keys do not
// need to be copied between terminals and the settings page.

const DEFAULT_AGENT_PATH = "%USERPROFILE%\\.acp-remote\\windows-node-agent.mjs";
const DEFAULT_STATE_PATH = "%USERPROFILE%\\.acp-remote\\windows-node-agent\\identity.json";
const DEFAULT_WORKSPACE = "%USERPROFILE%\\ACP Remote Workspace";

function recordConfig(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function configuredNodes(config) {
  const nodes = Array.isArray(config.nodes) ? config.nodes.filter((node) => node && typeof node === "object") : [];
  const result = [];
  const indexes = new Map();
  for (const node of nodes) {
    const key = nodeIdentityKey(node);
    const previous = indexes.get(key);
    if (previous === undefined) {
      indexes.set(key, result.length);
      result.push(node);
    } else {
      result[previous] = mergeNodeEntries(result[previous], node);
    }
  }
  return result;
}

function normalizedRoute(node) {
  const host = String(node?.host || firstEndpoint(node).host || "").trim().toLowerCase();
  const user = String(node?.user || "").trim().toLowerCase();
  const port = Number(node?.port || firstEndpoint(node).port || 22) || 22;
  return `${user}@${host}:${port}`;
}

function nodeIdentityKey(node) {
  const stable = String(node?.nodeId || node?.expectedNodeId || "").trim();
  return stable ? `id:${stable}` : `route:${normalizedRoute(node)}`;
}

function mergeNodeEntries(previous, next) {
  const endpoints = [...(Array.isArray(previous?.endpoints) ? previous.endpoints : []), ...(Array.isArray(next?.endpoints) ? next.endpoints : [])];
  const uniqueEndpoints = [];
  const seen = new Set();
  for (const endpoint of endpoints) {
    const host = String(endpoint?.host || "").trim();
    if (!host) continue;
    const port = Number(endpoint?.port || 22) || 22;
    const key = `${host.toLowerCase()}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueEndpoints.push({ ...endpoint, host, port });
  }
  const merged = { ...previous, ...next, endpoints: uniqueEndpoints };
  if (previous?.name && previous.name !== "Windows node" && previous.name !== "Windows Node") {
    merged.name = previous.name;
  }
  return merged;
}

function firstEndpoint(node) {
  return Array.isArray(node?.endpoints) && node.endpoints[0] && typeof node.endpoints[0] === "object"
    ? node.endpoints[0]
    : node || {};
}

function endpointValues(value, port) {
  return [...new Set(String(value || "").split(",").map((item) => item.trim()).filter(Boolean))]
    .map((host) => ({ host, port }));
}

function nodeKey(node) {
  return String(node?.nodeId || node?.expectedNodeId || `${node?.user || ""}@${node?.host || ""}`).trim();
}

function nodeLabel(node) {
  return String(node?.name || node?.nodeId || node?.expectedNodeId || node?.host || "Windows node");
}

function capabilitySummary(node) {
  const labels = (Array.isArray(node?.capabilities) ? node.capabilities : [])
    .map((capability) => capability?.title || capability?.kind || capability?.id)
    .filter(Boolean);
  return labels.length ? labels.join(" · ") : "No advertised capabilities";
}

function formValues(values) {
  const port = Number(values.port) > 0 ? Number(values.port) : 22;
  return {
    name: String(values.name || "Windows node").trim(),
    host: String(values.host || "").trim(),
    endpoints: endpointValues(values.endpoints || values.host, port),
    port,
    user: String(values.user || "").trim(),
    identityFile: String(values.identityFile || "").trim(),
    hostKeyAlias: String(values.hostKeyAlias || "").trim(),
    knownHostsFile: String(values.knownHostsFile || "").trim(),
    agentPath: String(values.agentPath || DEFAULT_AGENT_PATH).trim(),
    statePath: String(values.statePath || DEFAULT_STATE_PATH).trim(),
    workspace: String(values.workspace || DEFAULT_WORKSPACE).trim(),
    allowUnsigned: false,
  };
}

function nodeList(nodes) {
  return nodes.map((node) => {
    const id = nodeKey(node);
    const endpoint = firstEndpoint(node);
    const pinned = Boolean(node.expectedNodeId || node.nodeId) && Boolean(node.expectedPublicKey);
    return {
      id,
      title: nodeLabel(node),
      subtitle: pinned
        ? `Pinned identity ${node.nodeId || node.expectedNodeId}`
        : "Identity will be pinned after the first successful connection",
      meta: `${node.user || ""}@${endpoint.host || node.host || ""}${node.workspace ? ` · ${node.workspace}` : ""}`,
      action: { id: "remove-node", label: "Remove", values: { nodeKey: id } },
    };
  });
}

async function renderView(ctx) {
  const config = recordConfig((await ctx.storage.get("config")) || {});
  const nodes = configuredNodes(config);
  if (Array.isArray(config.nodes) && nodes.length !== config.nodes.length) {
    await ctx.storage.set("config", { ...config, nodes });
  }
  const rawDiscovered = await ctx.storage.get("discoveryCandidates");
  const registeredIds = new Set(nodes.flatMap((node) => [node.nodeId, node.expectedNodeId]).filter(Boolean));
  const discovered = (Array.isArray(rawDiscovered) ? rawDiscovered : []).filter((node) => !registeredIds.has(node?.id));
  return {
    title: "Windows execution nodes",
    description: "Add Windows computers by SSH route. ACP Remote can install the official agent, then reads and pins each node's stable identity automatically.",
    autoRefreshMs: 5_000,
    sections: [
      {
        type: "notice",
        tone: "info",
        text: "The SSH host is only a route. The node ID and public key are learned from the agent and pinned after the first successful connection. DHCP changes do not create a new node.",
      },
      {
        type: "list",
        title: "Registered nodes",
        hint: nodes.length ? "Each node can have several fallback endpoints. Adding the same node again updates it." : "No execution nodes have been added yet.",
        items: nodeList(nodes),
      },
      {
        type: "list",
        title: "Nearby computers",
        hint: discovered.length ? "These announcements are only connection hints. Adding one verifies the SSH host and pins its agent identity." : "No ACP Remote computers were found on the local network.",
        items: discovered.map((node) => ({
          id: node.id,
          title: node.name || node.id,
          subtitle: `${node.user || "Windows user"}@${node.host}:${node.port || 22}`,
          meta: `${node.id} · ${capabilitySummary(node)}`,
          action: {
            id: "add-discovered-node",
            label: "Add",
            values: {
              nodeId: node.id,
              publicKey: node.publicKey,
              name: node.name || "Windows node",
              host: node.host,
              port: String(node.port || 22),
              user: node.user || "",
            },
          },
        })),
      },
      {
        type: "form",
        id: "add-node",
        title: "Add a Windows computer",
        hint: "Only SSH host, user and optional key settings are required. If the official agent is missing, ACP Remote installs it over SSH. Agent paths and the workspace use managed defaults.",
        submitLabel: "Connect and add",
        fields: [
          { name: "name", label: "Display name", type: "text", value: "Windows node" },
          { name: "host", label: "SSH host or current IP", type: "text", required: true, placeholder: "windows-host or 10.0.0.25", hint: "The address used to open SSH. It is a route hint, not the node identity." },
          { name: "endpoints", label: "Fallback hosts", type: "text", hint: "Comma-separated alternate addresses for the same computer" },
          { name: "port", label: "SSH port", type: "number", value: "22", min: "1", max: "65535" },
          { name: "user", label: "Windows user", type: "text", required: true },
          { name: "identityFile", label: "SSH private key path", type: "text", hint: "Leave empty to use the system OpenSSH defaults" },
          { name: "knownHostsFile", label: "Known-hosts file", type: "text", hint: "Leave empty to use ~/.ssh/known_hosts" },
          { name: "workspace", label: "Windows workspace", type: "text", value: DEFAULT_WORKSPACE, hint: "The root directory used by file and document-rendering capabilities on Windows" },
        ],
      },
    ],
  };
}

function matchingNode(nodes, beforeIds, entry) {
  const fresh = nodes.filter((node) => !beforeIds.has(node.id));
  const pool = fresh.length ? fresh : nodes;
  if (entry.expectedNodeId) return pool.find((node) => node.id === entry.expectedNodeId) || null;
  if (pool.length === 1) return pool[0];
  return pool.find((node) => node.platform === "win32") || null;
}

export default async function activate(ctx) {
  return ctx.settings.register({
    id: "nodes",
    title: "SSH execution nodes",
    description: "Register multiple Windows execution nodes with automatic identity discovery.",
    async render() {
      return renderView(ctx);
    },
    async action(action, input) {
      const config = recordConfig((await ctx.storage.get("config")) || {});
      const nodes = configuredNodes(config);

      if (action?.id === "remove-node") {
        const key = String(action?.values?.nodeKey || input?.nodeKey || "").trim();
        const nextNodes = nodes.filter((node) => nodeKey(node) !== key);
        await ctx.storage.set("config", { ...config, nodes: nextNodes });
        await ctx.network.reloadTransport("ssh-node");
        return { ok: true, message: "Execution node removed." };
      }

      if (action?.id === "add-discovered-node") {
        action = { type: "submit", id: "add-node", values: action.values || {} };
      }
      if (action?.type !== "submit" || action?.id !== "add-node") {
        return { ok: false, error: "Unknown execution-node action" };
      }

      const submitted = action?.values && typeof action.values === "object" ? action.values : input?.values;
      const values = submitted && typeof submitted === "object" ? submitted : {};
      const entry = formValues(values);
      if (typeof values.nodeId === "string" && values.nodeId.trim()) {
        entry.nodeId = values.nodeId.trim();
        entry.expectedNodeId = values.nodeId.trim();
      }
      if (typeof values.publicKey === "string" && values.publicKey.trim()) {
        entry.expectedPublicKey = values.publicKey.trim();
      }
      if (!entry.host) return { ok: false, error: "SSH host is required" };
      if (!entry.user) return { ok: false, error: "Windows user is required" };

      const before = await ctx.network.nodes();
      const beforeIds = new Set(Array.isArray(before?.nodes) ? before.nodes.map((node) => node.id) : []);
      const submittedIdentity = String(entry.nodeId || entry.expectedNodeId || "").trim();
      const sameIdentity = submittedIdentity
        ? nodes.findIndex((node) => nodeIdentityKey(node) === `id:${submittedIdentity}`)
        : -1;
      const sameRoute = sameIdentity >= 0
        ? sameIdentity
        : nodes.findIndex((node) => normalizedRoute(node) === normalizedRoute(entry));
      const nextNodes = [...nodes];
      if (sameRoute >= 0) nextNodes[sameRoute] = { ...nextNodes[sameRoute], ...entry };
      else nextNodes.push(entry);
      await ctx.storage.set("config", { ...config, nodes: nextNodes });
      await ctx.network.reloadTransport("ssh-node");

      let after = await ctx.network.nodes();
      let discovered = matchingNode(Array.isArray(after?.nodes) ? after.nodes : [], beforeIds, entry);
      if (!discovered?.id && typeof ctx.network.bootstrapNode === "function") {
        try {
          const bootstrap = await ctx.network.bootstrapNode(entry);
          if (bootstrap?.nodeId && bootstrap?.publicKey) {
            entry.nodeId = bootstrap.nodeId;
            entry.expectedNodeId = bootstrap.nodeId;
            entry.expectedPublicKey = bootstrap.publicKey;
            const bootstrapIndex = sameRoute >= 0 ? sameRoute : nextNodes.length - 1;
            nextNodes[bootstrapIndex] = entry;
            await ctx.storage.set("config", { ...config, nodes: configuredNodes({ nodes: nextNodes }) });
            await ctx.network.reloadTransport("ssh-node");
            after = await ctx.network.nodes();
            discovered = (Array.isArray(after?.nodes) ? after.nodes : []).find((node) => node.id === bootstrap.nodeId) || null;
          }
        } catch (error) {
          return {
            ok: false,
            error: `SSH connected but the Windows agent was not ready. ${error?.message || error}`,
          };
        }
      }
      if (!discovered?.id || !discovered?.publicKey) {
        return {
          ok: false,
          error: "SSH connected, but the Windows agent did not return a stable identity. Check the agent installation and try again.",
        };
      }

      const pinned = { ...entry, nodeId: discovered.id, expectedNodeId: discovered.id, expectedPublicKey: discovered.publicKey };
      const finalNodes = configuredNodes({ nodes: nextNodes });
      const index = sameRoute >= 0 ? sameRoute : finalNodes.length - 1;
      finalNodes[index] = pinned;
      await ctx.storage.set("config", { ...config, nodes: configuredNodes({ nodes: finalNodes }) });
      // Restart once more so every subsequent grant is checked against the
      // identity learned during this explicit add operation.
      await ctx.network.reloadTransport("ssh-node");
      return {
        ok: true,
        message: `Added ${nodeLabel(discovered)} and pinned node ID ${discovered.id}.`,
      };
    },
  });
}
