import type { JSONRPCMessage, Transport } from "@modelcontextprotocol/client";
import type { PluginSandboxTransportPort } from "@spark/shared/mcp-apps";

/**
 * The host renderer-side MCP `Transport`: raw JSON-RPC runs over one MessagePort (port2 of the channel built by main),
 * and the other end is the official `App` (or hand-written JSON-RPC) in the relay shell → plugin iframe. It does not parse business content, and only does a minimal shape check of JSON-RPC frames.
 */
export function createPluginUiMessagePortTransport(port: PluginSandboxTransportPort): Transport {
  let closed = false;
  const transport: Transport = {
    async start() {
      port.onmessage = (event) => {
        if (closed) return;
        const data = event.data;
        if (
          typeof data !== "object" ||
          data === null ||
          (data as { jsonrpc?: unknown }).jsonrpc !== "2.0"
        ) {
          transport.onerror?.(new Error("plugin-ui: non JSON-RPC frame on sandbox port"));
          return;
        }
        transport.onmessage?.(data as JSONRPCMessage);
      };
      port.start?.();
    },
    async send(message) {
      if (closed) throw new Error("plugin-ui: sandbox transport closed");
      port.postMessage(message);
    },
    async close() {
      if (closed) return;
      closed = true;
      port.onmessage = null;
      port.close();
      transport.onclose?.();
    },
  };
  return transport;
}
