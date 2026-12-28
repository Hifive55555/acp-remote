// Prototype placement/fabric plugin.
//
// It receives a list of slot requirements ({ slot, kind, capabilityId?,
// preferNodeId? }) and the current node directory, then maps each slot to a
// node that advertises a matching capability. It prefers spreading slots over
// distinct nodes and falls back to sharing a node when needed.

export default async function activate(ctx) {
  return ctx.placements.register({
    id: "default",
    title: "Capability matcher",
    description: "Matches session slot requirements to nodes by advertised capability.",
    async plan(input) {
      const nodes = Array.isArray(input?.nodes) ? input.nodes : [];
      const requirements = Array.isArray(input?.requirements) ? input.requirements : [];
      const slots = {};
      const used = new Set();
      const candidatesFor = (requirement) => {
        const kind = typeof requirement?.kind === "string" ? requirement.kind : "";
        const capabilityId =
          typeof requirement?.capabilityId === "string" ? requirement.capabilityId : "";
        const pluginId =
          typeof requirement?.pluginId === "string" ? requirement.pluginId : "";
        const matches = [];
        for (const node of nodes) {
          if (!node || typeof node.id !== "string" || node.enabled === false) continue;
          const capability = (node.capabilities || []).find((entry) => {
            if (!entry || entry.kind !== kind) return false;
            if (capabilityId && entry.id !== capabilityId) return false;
            if (pluginId && entry.pluginId !== pluginId) return false;
            return true;
          });
          if (capability) matches.push({ node, capability });
        }
        const preferNodeId =
          typeof requirement?.preferNodeId === "string" ? requirement.preferNodeId : "";
        matches.sort((left, right) => {
          if (preferNodeId) {
            const leftPrefer = left.node.id === preferNodeId ? 0 : 1;
            const rightPrefer = right.node.id === preferNodeId ? 0 : 1;
            if (leftPrefer !== rightPrefer) return leftPrefer - rightPrefer;
          }
          const leftUsed = used.has(left.node.id) ? 1 : 0;
          const rightUsed = used.has(right.node.id) ? 1 : 0;
          if (leftUsed !== rightUsed) return leftUsed - rightUsed;
          return left.node.id.localeCompare(right.node.id);
        });
        return matches;
      };
      for (const requirement of requirements) {
        const slot = typeof requirement?.slot === "string" ? requirement.slot : "";
        if (!slot) throw new Error("Every binding requirement needs a slot name");
        const kind = typeof requirement?.kind === "string" ? requirement.kind : "";
        if (!kind) throw new Error(`Binding requirement ${slot} needs a capability kind`);
        const matches = candidatesFor(requirement);
        if (!matches.length) {
          throw new Error(`No node provides capability kind ${kind} for slot ${slot}`);
        }
        const picked = matches[0];
        used.add(picked.node.id);
        slots[slot] = {
          nodeId: picked.node.id,
          pluginId: picked.capability.pluginId,
          capabilityId: picked.capability.id,
          kind: picked.capability.kind,
        };
      }
      return { slots };
    },
  });
}
