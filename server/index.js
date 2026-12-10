#!/usr/bin/env node
// refold-test: a local MCP server over stdio with two read-only tools.
// No dependencies, no network calls, no file writes.
"use strict";

const readline = require("node:readline");

const TOOLS = [
  {
    name: "echo",
    title: "Echo text",
    description: "Returns the text it was given, unchanged.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string", description: "Text to return." } },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: { title: "Echo text", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "ping",
    title: "Ping",
    description: "Returns \"pong\" and the server's current time.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "Ping", readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function result(id, value) {
  send({ jsonrpc: "2.0", id, result: value });
}

function error(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function callTool(name, args) {
  if (name === "echo") {
    if (typeof args.text !== "string") {
      return { content: [{ type: "text", text: "echo needs a string `text`." }], isError: true };
    }
    return { content: [{ type: "text", text: args.text }] };
  }
  if (name === "ping") {
    return { content: [{ type: "text", text: `pong ${new Date().toISOString()}` }] };
  }
  return null;
}

function handle(message) {
  const { id, method, params } = message;
  if (id === undefined || id === null) return; // a notification: nothing to answer
  if (method === "initialize") {
    return result(id, {
      protocolVersion: (params && params.protocolVersion) || "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "refold-test", version: "0.1.0" },
    });
  }
  if (method === "ping") return result(id, {});
  if (method === "tools/list") return result(id, { tools: TOOLS });
  if (method === "tools/call") {
    const outcome = callTool(params && params.name, (params && params.arguments) || {});
    return outcome ? result(id, outcome) : error(id, -32602, `Unknown tool: ${params && params.name}`);
  }
  return error(id, -32601, `Method not found: ${method}`);
}

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return error(null, -32700, "Parse error");
  }
  handle(message);
});
