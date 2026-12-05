import type { McpPort } from "./contract.js";
/** Consumers read memory synchronously; connection and tool list refreshes are advanced by the producer side.*/
export function readCurrentTools(port: McpPort) {
  return Object.values(port.getToolSnapshot()).flatMap((server) => server.tools ?? []);
}
