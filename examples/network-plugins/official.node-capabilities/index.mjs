// Prototype edge node capability provider.
//
// Configuration in `ctx.storage` key "config":
//   { capabilities: ["storage", "execution", "compute", "terminal"] }
//
// The implementations are intentionally deterministic in-memory fakes: they
// stand in for real workspace storage, a Harness execution node, a compute
// service and a terminal/shell service so the scheduling/authorization
// plumbing can be exercised end to end.

export default async function activate(ctx) {
  const config = (await ctx.storage.get("config")) || {};
  const enabled = new Set(
    Array.isArray(config.capabilities)
      ? config.capabilities.filter((entry) => typeof entry === "string")
      : [],
  );
  const files = new Map();
  const unregisters = [];

  if (enabled.has("storage")) {
    unregisters.push(
      ctx.capabilities.register({
        id: "storage",
        kind: "storage.workspace",
        title: "Prototype workspace storage",
        description: "In-memory key/value file storage for one edge node.",
        async invoke(request, context) {
          const op = typeof request?.op === "string" ? request.op : "read";
          const path = typeof request?.path === "string" ? request.path : "file.txt";
          if (op === "write") {
            const content = typeof request?.content === "string" ? request.content : "";
            files.set(path, content);
            return {
              ok: true,
              nodeId: context?.targetNodeId || null,
              path,
              bytes: Buffer.byteLength(content, "utf8"),
            };
          }
          if (op === "read") {
            if (!files.has(path)) throw new Error(`Storage file not found: ${path}`);
            return {
              ok: true,
              nodeId: context?.targetNodeId || null,
              path,
              content: files.get(path),
            };
          }
          if (op === "list") {
            return { ok: true, nodeId: context?.targetNodeId || null, files: [...files.keys()].sort() };
          }
          throw new Error(`Unsupported storage operation: ${op}`);
        },
      }),
    );
  }

  if (enabled.has("execution")) {
    unregisters.push(
      ctx.capabilities.register({
        id: "execution",
        kind: "execution.harness",
        title: "Prototype execution node",
        description: "Deterministic fake Harness execution.",
        async invoke(request, context) {
          const prompt = typeof request?.prompt === "string" ? request.prompt : "";
          return {
            ok: true,
            nodeId: context?.targetNodeId || null,
            sessionId: context?.sessionId || null,
            harness: typeof request?.harness === "string" ? request.harness : "prototype",
            output: `executed:${prompt}`,
          };
        },
      }),
    );
  }

  if (enabled.has("compute")) {
    unregisters.push(
      ctx.capabilities.register({
        id: "compute",
        kind: "compute.tool",
        title: "Prototype compute node",
        description: "Small deterministic compute operations.",
        async invoke(request, context) {
          const op = typeof request?.op === "string" ? request.op : "echo";
          if (op === "sum") {
            const values = Array.isArray(request?.values)
              ? request.values.filter((value) => typeof value === "number" && Number.isFinite(value))
              : [];
            return {
              ok: true,
              nodeId: context?.targetNodeId || null,
              value: values.reduce((total, value) => total + value, 0),
            };
          }
          if (op === "upper") {
            return {
              ok: true,
              nodeId: context?.targetNodeId || null,
              value: String(request?.text ?? "").toUpperCase(),
            };
          }
          return {
            ok: true,
            nodeId: context?.targetNodeId || null,
            value: request?.input ?? null,
          };
        },
      }),
    );
  }

  if (enabled.has("terminal")) {
    unregisters.push(
      ctx.capabilities.register({
        id: "terminal",
        kind: "terminal.shell",
        title: "Prototype terminal node",
        description: "Deterministic fake shell session.",
        async invoke(request, context) {
          const command = typeof request?.command === "string" ? request.command : "";
          return {
            ok: true,
            nodeId: context?.targetNodeId || null,
            exitCode: 0,
            output: `$ ${command}`,
          };
        },
      }),
    );
  }

  return () => {
    for (const unregister of unregisters) {
      try {
        unregister();
      } catch {
        /* ignore */
      }
    }
  };
}
