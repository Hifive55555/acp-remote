#!/usr/bin/env node
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
let mcpUrl = null;
let nextMcpId = 1;

async function mcp(method, params) {
  const id = nextMcpId++;
  const response = await fetch(mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const body = await response.json();
  if (body.error) throw new Error(body.error.message || "MCP error");
  return body.result;
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: {
      protocolVersion: 1,
      agentInfo: { name: "node-bridge-test-agent", version: "0.1.0" },
      agentCapabilities: {},
      authMethods: [],
    } });
    return;
  }
  if (message.method === "session/new") {
    mcpUrl = message.params?.mcpServers?.[0]?.url || null;
    send({ jsonrpc: "2.0", id: message.id, result: { sessionId: "node-bridge-session", configOptions: [] } });
    return;
  }
  if (message.method === "session/prompt") {
    const initialize = await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    const listed = await mcp("tools/list", {});
    const nodes = await mcp("tools/call", { name: "execution_node_list", arguments: {} });
    const node = JSON.parse(nodes.content[0].text).nodes[0];
    const shell = await mcp("tools/call", {
      name: "execution_node_shell",
      arguments: { nodeId: node.id, command: "Write-Output node-ok" },
    });
    const text = [
      `tools:${listed.tools.map((tool) => tool.name).join(",")}`,
      `nodes:${nodes.content[0].text}`,
      `shell:${shell.content[0].text}`,
      `init:${Boolean(initialize)}`,
    ].join("\n");
    send({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: "node-bridge-session",
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    } });
    send({ jsonrpc: "2.0", id: message.id, result: { stopReason: "end_turn" } });
  }
});
