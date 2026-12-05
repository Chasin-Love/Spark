import { join } from "node:path";
import type { AgentRuntimeConfig } from "@spark/core";
import type { PluginLoadOutcome } from "@spark/contracts";
import {
  OFFICIAL_BROWSER_USE_PLUGIN_ID,
  OFFICIAL_CUA_PLUGIN_ID,
} from "./official-plugin-definitions.js";

export type RuntimeFeaturesConfig = NonNullable<AgentRuntimeConfig["runtimeFeatures"]>;

export function resolvePluginRuntimeFeatures(
  pluginOutcome: Pick<PluginLoadOutcome, "plugins">,
): RuntimeFeaturesConfig {
  const browserUsePlugin = pluginOutcome.plugins.find(
    (plugin) => plugin.id === OFFICIAL_BROWSER_USE_PLUGIN_ID && plugin.enabled,
  );
  const cuaPlugin = pluginOutcome.plugins.find(
    (plugin) => plugin.id === OFFICIAL_CUA_PLUGIN_ID && plugin.enabled,
  );
  if (!browserUsePlugin && !cuaPlugin) {
    return {};
  }
  return {
    // Node REPL has migrated to a real MCP server; here only BrowserControlPort injection is enabled, and the core bare js* is no longer registered.
    ...(browserUsePlugin ? { browserUse: true } : {}),
    ...(browserUsePlugin
      ? { browserDocumentationRoot: join(browserUsePlugin.rootPath, "docs") }
      : {}),
    // CUA and Browser Use share the same stateless node_repl MCP server; here we only record whether the CUA
    // SDK needs the broker injected by bootstrap. Do not set nodeRepl: that field would re-register
    // the pre-migration core bare js tools, duplicating the projection between MCP and core.
    ...(cuaPlugin ? { computerUse: true } : {}),
  };
}
