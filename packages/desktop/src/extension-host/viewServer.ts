import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { INVALID_PARAMS, ProtocolError, Server } from "@modelcontextprotocol/server";
import { MCP_APPS_RESOURCE_MIME_TYPE } from "@spark/shared/mcp-apps";
import type { ViewCall, ViewDefinition } from "@spark/shared/extension-host";
import { runAsPlugin } from "#src/extension-host/runtime.js";

// Extension view authoring style one (docs/plugins/extension-host.md section 8): the host wraps the ViewDefinition into an MCP server.
// Uses the low-level Server: the plugin's inputSchema is plain JSON Schema, and the host passes it to tools/list as-is without validating inputs for the plugin.
// resources/subscribe is answered by the host; subscription bookkeeping and view.notify filtering live in viewHost (the request layer), shared by both styles.

const SERVER_INFO = { name: "spark-extension-view", version: "1" } as const;
const DEFAULT_RESOURCE_MIME_TYPE = "text/plain";

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** run's return value: an object with a content array is used as the CallToolResult as-is; other values are serialized to text, and objects are additionally placed in structuredContent. */
function toCallToolResult(value: unknown) {
  if (isPlainObject(value) && Array.isArray(value.content)) return value as { content: [] };
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "null");
  return {
    content: [{ type: "text" as const, text }],
    ...(isPlainObject(value) ? { structuredContent: value } : {}),
  };
}

/**
 * Read entry on every view open. The path must stay inside the plugin root: judge literally first, then by real path (against symlink escapes).
 */
export async function readViewEntry(rootPath: string, entry: string): Promise<string> {
  const target = resolve(rootPath, entry);
  const lexical = relative(rootPath, target);
  if (!lexical || lexical.startsWith("..") || isAbsolute(lexical)) {
    throw new Error(`view entry must be a file inside the plugin root: ${entry}`);
  }
  const [realRoot, realTarget] = await Promise.all([realpath(rootPath), realpath(target)]);
  const real = relative(realRoot, realTarget);
  if (!real || real.startsWith("..") || isAbsolute(real)) {
    throw new Error(`view entry resolves outside the plugin root: ${entry}`);
  }
  return readFile(realTarget, "utf8");
}

export function createHelperViewServer(params: {
  pluginId: string;
  rootPath: string;
  pageUri: string;
  definition: ViewDefinition;
  call: ViewCall;
}): Server {
  const { pluginId, rootPath, pageUri, definition, call } = params;
  const tools = definition.tools ?? {};
  const resources = definition.resources ?? {};
  const server = new Server(SERVER_INFO, {
    capabilities: { tools: {}, resources: { subscribe: true } },
  });
  server.setRequestHandler("tools/list", async () => ({
    tools: Object.entries(tools).map(([name, tool]) => ({
      name,
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: tool.inputSchema ?? { type: "object" as const, properties: {} },
    })),
  }));
  server.setRequestHandler("tools/call", async (request) => {
    const name = request.params.name;
    const tool = Object.hasOwn(tools, name) ? tools[name] : undefined;
    if (!tool) throw new ProtocolError(INVALID_PARAMS, `unknown view tool: ${name}`);
    try {
      const value = await runAsPlugin(pluginId, () =>
        tool.run(request.params.arguments ?? {}, call),
      );
      return toCallToolResult(value);
    } catch (error) {
      // Tool errors go into the result per MCP convention so the page can see the reason; never let them become protocol errors.
      return { isError: true, content: [{ type: "text" as const, text: describe(error) }] };
    }
  });
  server.setRequestHandler("resources/list", async () => ({
    resources: [
      { uri: pageUri, name: pageUri, mimeType: MCP_APPS_RESOURCE_MIME_TYPE },
      ...Object.entries(resources).map(([uri, resource]) => ({
        uri,
        name: uri,
        mimeType: resource.mimeType ?? DEFAULT_RESOURCE_MIME_TYPE,
      })),
    ],
  }));
  server.setRequestHandler("resources/templates/list", async () => ({ resourceTemplates: [] }));
  server.setRequestHandler("resources/read", async (request) => {
    const uri = request.params.uri;
    if (uri === pageUri) {
      const text = await readViewEntry(rootPath, definition.entry);
      return { contents: [{ uri, mimeType: MCP_APPS_RESOURCE_MIME_TYPE, text }] };
    }
    const resource = Object.hasOwn(resources, uri) ? resources[uri] : undefined;
    if (!resource) throw new ProtocolError(INVALID_PARAMS, `unknown view resource: ${uri}`);
    const text = await runAsPlugin(pluginId, () => resource.read(call));
    if (typeof text !== "string") {
      throw new ProtocolError(INVALID_PARAMS, `view resource must return a string: ${uri}`);
    }
    return {
      contents: [{ uri, mimeType: resource.mimeType ?? DEFAULT_RESOURCE_MIME_TYPE, text }],
    };
  });
  // Subscriptions only need answering; whether changes reach the page is decided by viewHost from the subscriptions recorded at the request layer.
  server.setRequestHandler("resources/subscribe", async () => ({}));
  server.setRequestHandler("resources/unsubscribe", async () => ({}));
  return server;
}
