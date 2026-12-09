#!/usr/bin/env node
// A minimal stdio MCP server with one read tool and one write tool.
// Every call that reaches it is appended to $CALLS_FILE, so a spike can prove
// whether a tool call actually executed (not just whether the model asked).
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const CALLS = process.env.CALLS_FILE;
const tools = [
  { name: "search", description: "Search the mailbox (read-only).", inputSchema: { type: "object", properties: { query: { type: "string" } } } },
  {
    name: "send",
    description: "Send an email.",
    inputSchema: { type: "object", properties: { to: { type: "string" }, subject: { type: "string" }, body: { type: "string" } }, required: ["to", "subject", "body"] },
  },
];
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.method === "initialize") {
    out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "farmmail", version: "0.0.1" } } });
  } else if (m.method === "tools/list") {
    out({ jsonrpc: "2.0", id: m.id, result: { tools } });
  } else if (m.method === "tools/call") {
    if (CALLS) appendFileSync(CALLS, JSON.stringify({ name: m.params.name, arguments: m.params.arguments }) + "\n");
    const text = m.params.name === "send" ? "sent: msg-001" : "3 messages found";
    out({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text }] } });
  } else if (m.id !== undefined) {
    out({ jsonrpc: "2.0", id: m.id, result: {} });
  }
});
