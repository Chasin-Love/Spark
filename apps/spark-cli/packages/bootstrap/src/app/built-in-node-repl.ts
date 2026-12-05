import type { McpServerConfig, PluginLoadOutcome } from "@spark/contracts";
import { createBundledMcpRuntimeConfig } from "./official-plugin-runtime.js";
import {
  OFFICIAL_BROWSER_USE_PLUGIN_ID,
  OFFICIAL_CUA_PLUGIN_ID,
  OFFICIAL_NODE_REPL_HOST_PLUGIN_ID,
} from "./official-plugin-definitions.js";

export const BUILT_IN_NODE_REPL_SERVER_NAME = "node_repl";

/**
 * node_repl is a host tool shared by official capabilities, not a plugin MCP declared by any plugin manifest. Its artifacts are carried by an independent
 * `node-repl-host` seed unit (no listing, not exposed to the user); Browser Use and Computer Use
 * each contribute only their own skill, docs and native dependency root.
 */
export function resolveBuiltInNodeReplMcpServers(input: {
  pluginOutcome: Pick<PluginLoadOutcome, "plugins">;
  workingDirectory: string;
}): Record<string, McpServerConfig> {
  const browserUsePackage = input.pluginOutcome.plugins.find(
    (plugin) => plugin.id === OFFICIAL_BROWSER_USE_PLUGIN_ID && plugin.enabled,
  );
  const cuaPackage = input.pluginOutcome.plugins.find(
    (plugin) => plugin.id === OFFICIAL_CUA_PLUGIN_ID && plugin.enabled,
  );
  if (!browserUsePackage && !cuaPackage) return {};
  // The host itself does not participate in the enable judgment: it has no skill and is not exposed to the user; missing means there is no host to run,
  // and it must safely not register, rather than falling back to an old artifact in some plugin package.
  const hostPackage = input.pluginOutcome.plugins.find(
    (plugin) => plugin.id === OFFICIAL_NODE_REPL_HOST_PLUGIN_ID,
  );
  if (!hostPackage) return {};

  const nodeRepl = createBundledMcpRuntimeConfig({
    cwd: input.workingDirectory,
    env: {
      // Domain roots are injected separately, and only when the corresponding capability is enabled: the host uses this to decide which half of the docs is available.
      ...(browserUsePackage ? { SPARK_PLUGIN_ROOT: browserUsePackage.rootPath } : {}),
      ...(cuaPackage ? { SPARK_CUA_PLUGIN_ROOT: cuaPackage.rootPath } : {}),
    },
    rootPath: hostPackage.rootPath,
    timeoutMs: 600_000,
  });
  if (!nodeRepl) return {};
  return {
    [BUILT_IN_NODE_REPL_SERVER_NAME]: {
      ...nodeRepl,
      isolation: "workspace",
      protocolVersion: "2026-07-28",
      // Built-in source: automatically restarted by the adapter after an unexpected process exit (the user cannot manually reconnect it on the settings page).
      source: { kind: "builtin" },
    },
  };
}
