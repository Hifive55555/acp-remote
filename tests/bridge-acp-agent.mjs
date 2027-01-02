#!/usr/bin/env node
// Minimal ACP agent used to test the Host's "computer A" MCP bridge.
// On session/prompt it calls the MCP server passed in session/new and reports
// the tool results as agent text.

import { createInterface } from "node:readline";

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
let nextMcpId = 1;
let mcpUrl = null;

async function mcp(method, params) {
  const id = nextMcpId++;
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message || "mcp error");
  return body.result;
}

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "bridge-test-agent", version: "0.1.0" },
        agentCapabilities: { sessionCapabilities: { resume: {}, loadSession: true } },
        authMethods: [],
      },
    });
    return;
  }
  if (msg.method === "session/new") {
    mcpUrl = msg.params?.mcpServers?.[0]?.url || null;
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "bridge-session-1", configOptions: [] } });
    return;
  }
  if (msg.method === "session/prompt") {
    const out = [];
    if (!mcpUrl) {
      out.push("no mcp server");
    } else {
      await mcp("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "bridge-test-agent", version: "0.1.0" },
      });
      const tools = await mcp("tools/list", {});
      out.push("tools:" + tools.tools.map((t) => t.name).join(","));
      const shell = await mcp("tools/call", {
        name: "local_shell",
        // Works in both bash and PowerShell (the shell selected on Windows).
        arguments: { command: 'node -e "console.log(\'from-A:\' + process.cwd())"' },
      });
      out.push("shell:" + shell.content[0].text);
      const write = await mcp("tools/call", {
        name: "local_write_file",
        arguments: { path: "written-by-agent.txt", content: "hello A\n" },
      });
      out.push("write:" + write.content[0].text);
      const read = await mcp("tools/call", { name: "local_read_file", arguments: { path: "written-by-agent.txt" } });
      out.push("read:" + read.content[0].text);
      const escape = await mcp("tools/call", { name: "local_read_file", arguments: { path: "../outside.txt" } });
      out.push("escape:" + escape.content[0].text);
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "bridge-session-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: out.join("\n") },
        },
      },
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    return;
  }
  if (msg.method === "session/cancel") return;
  if (msg.id !== undefined) {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "unsupported" } });
  }
});
