#!/usr/bin/env node
// E2E MCP fixture (docs/plugins/extension-host.md section 16.6): a stdio server that does not depend on the MCP SDK.
// Tool mention_search({ query }): for the host to call only (visibility app), composer.mention's tool target.
// Returns structuredContent.items (the CLI validates it against plugins/mentionItems' strict schema).
// Startup and each call append one line to e2e-mcp-mention-calls.jsonl next to the plugin directory; E2E reads it to confirm the query received.
import { appendFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const callsFile = join(root, "..", "e2e-mcp-mention-calls.jsonl");

const input = readline.createInterface({ input: process.stdin });
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");

input.on("line", async (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = request;
  if (method === "initialize") {
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "e2e-mcp-mention", version: "1.0.0" },
      },
    });
    return;
  }
  if (method === "tools/list") {
    await appendFile(callsFile, JSON.stringify({ event: "listed", at: Date.now() }) + "\n");
    send({
      jsonrpc: "2.0",
      id,
      result: {
        tools: [
          {
            name: "mention_search",
            description: "Search E2E documents for the composer @ panel",
            inputSchema: {
              type: "object",
              properties: { query: { type: "string" } },
              required: ["query"],
            },
            annotations: { readOnlyHint: true },
            _meta: { ui: { visibility: ["app"] } },
          },
        ],
      },
    });
    return;
  }
  if (method === "tools/call" && params?.name === "mention_search") {
    const query = String(params.arguments?.query ?? "");
    await appendFile(
      callsFile,
      JSON.stringify({ event: "call", tool: "mention_search", query, at: Date.now() }) + "\n",
    );
    const tag = query || "all";
    send({
      jsonrpc: "2.0",
      id,
      result: {
        content: [{ type: "text", text: `E2E_MCP_MENTION ${tag}` }],
        structuredContent: {
          items: [1, 2].map((n) => ({
            id: `${tag}-${n}`,
            label: `E2E doc ${tag} #${n}`,
            description: `MCP candidate ${n}`,
            icon: "database",
            insertText: `E2E_MCP_INSERT[${tag}#${n}]`,
          })),
        },
      },
    });
    return;
  }
  if (id !== undefined) send({ jsonrpc: "2.0", id, result: {} });
});

// Register the line listener before writing the startup record: readline starts reading once created, and an initialize arriving before the listener is lost,
// so the connection fails only after a 30-second timeout (that is what happened on the first run).
void appendFile(callsFile, JSON.stringify({ event: "started", at: Date.now() }) + "\n");
