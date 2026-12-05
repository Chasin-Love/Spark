import type { PluginDiscoveryContext, PluginDiscoveryPort } from "./contract.js";
/** Search only reads the official catalog; even with a hit, installing needs another user-confirmed action. */
export function findPluginForTask(port: PluginDiscoveryPort, context: PluginDiscoveryContext) {
  return port.search({ query: "邮件" }, context);
}
