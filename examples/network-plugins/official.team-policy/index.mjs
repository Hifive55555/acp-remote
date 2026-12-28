// Prototype team policy plugin.
//
// Configuration in `ctx.storage` key "team":
//   {
//     roles: { viewer: ["session.read"], member: [...], admin: [...] },
//     members: { "p_...": "member", ... }
//   }
//
// Applying the policy for a resource (for example "session:s_...") revokes
// this plugin's previous grants for that resource and issues fresh signed
// grants through the core's trust API. The core remains the enforcement point.

export default async function activate(ctx) {
  return ctx.settings.register({
    id: "default",
    title: "Team policy",
    description: "Assigns team roles to signed core grants for a shared resource.",
    async render() {
      const team = (await ctx.storage.get("team")) || {};
      return {
        title: "Team policy",
        description: "Roles are converted into signed grants by the core.",
        sections: [
          {
            type: "rows",
            title: "Configured roles",
            rows: Object.keys(team.roles || {}).map((role) => ({
              label: role,
              value: `${(team.roles[role] || []).length} actions`,
            })),
          },
          {
            type: "rows",
            title: "Members",
            rows: Object.entries(team.members || {}).map(([nodeId, role]) => ({
              label: nodeId,
              value: String(role),
            })),
          },
        ],
      };
    },
    async action(action, input) {
      const resource =
        (input && input.values && typeof input.values.resource === "string"
          ? input.values.resource
          : null) ||
        (action && typeof action.resource === "string" ? action.resource : "");
      if (!resource) throw new Error("Missing team policy resource");
      const team = (await ctx.storage.get("team")) || {};
      const roles = team.roles && typeof team.roles === "object" ? team.roles : {};
      const members = team.members && typeof team.members === "object" ? team.members : {};
      const existing = (await ctx.trust.list())?.grants || [];
      for (const grant of existing) {
        if (
          grant &&
          grant.resource === resource &&
          grant.constraints &&
          grant.constraints.source === ctx.plugin.id
        ) {
          await ctx.trust.revoke(grant.id);
        }
      }
      const issued = [];
      for (const [nodeId, role] of Object.entries(members)) {
        if (typeof role !== "string" || !Array.isArray(roles[role])) continue;
        const grant = await ctx.trust.grant({
          subject: nodeId,
          resource,
          actions: roles[role],
          constraints: {
            source: ctx.plugin.id,
            teamRole: role,
          },
        });
        issued.push(grant);
      }
      return { ok: true, resource, granted: issued.length, grants: issued };
    },
  });
}
