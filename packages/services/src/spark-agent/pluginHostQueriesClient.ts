// App-side plugin host queries: plugins/readUserOptions and plugins/mentionItems (the plugin-host-queries module).
// Spec: apps/spark-cli/docs/design/v2/plugin-compat.md, sections "App reads extension settings" and "Composer Mention Items";
// overall design docs/plugins/extension-host.md sections 16.6 and 16.7.
//
// Do not create a logger at module top level: this file is reachable from the Renderer via sparkAgent, and createServiceLogger reads process.pid, which would white-screen.
// The result of readPluginUserOptions contains sensitive values, so nothing is logged here.
//
// The two methods have different exposure surfaces:
// - getPluginMentionItems hangs on ISparkAgentService (exposed over RPC through the SparkAgent channel), and tool calls go through the session's authorization chain.
// - readPluginUserOptions lives only inside the Window Host process: sparkAgentService puts it in a side table, and node.ts's
//   getPluginUserOptionsReader(services) takes it out and hands it to the extension gateway as a dependency. It is not a property of any registered service object,
//   and ProxyChannel dispatches by property name, so no RPC channel can reach it (structurally fail-closed, not relying on blacklist stripping).
import {
  sparkPluginsMentionItemsParamsSchema,
  sparkPluginsMentionItemsResultSchema,
  sparkPluginsReadUserOptionsParamsSchema,
  sparkPluginsReadUserOptionsResultSchema,
  zcodeProtocolMethods,
  type SparkPluginMentionItem,
  type SparkPluginsReadUserOptionsResult,
} from "@spark/shared";
import type { SparkAgentWorkspaceTarget } from "#src/spark-agent/sparkAgentPluginParams.js";
import type { ZCodeProtocolClient } from "#src/spark-agent/zcodeProtocolClient.js";

/** JSON-RPC method-not-found: an old CLI does not recognize the query method. */
const METHOD_NOT_FOUND_CODE = -32601;

export interface SparkAgentReadPluginUserOptionsParams {
  pluginId: string;
}

/** `supported: false`: an old CLI has no plugins/readUserOptions, so the caller uses only non-sensitive values. */
export type SparkAgentPluginUserOptionsResult =
  | { supported: true; values: SparkPluginsReadUserOptionsResult["values"] }
  | { supported: false };

export interface SparkAgentPluginMentionItemsParams extends SparkAgentWorkspaceTarget {
  sessionId: string;
  pluginId: string;
  /** The raw tool name on the plugin MCP server (manifest `target.tool`). */
  tool: string;
  query: string;
}

/** `supported: false`: an old CLI has no plugins/mentionItems, so the `@` panel does not show this group. */
export type SparkAgentPluginMentionItemsResult =
  | { supported: true; items: SparkPluginMentionItem[] }
  | { supported: false };

/** Held only inside the Window Host process; not registered as a service and not attached to any service object. */
export interface PluginUserOptionsReader {
  readPluginUserOptions(
    params: SparkAgentReadPluginUserOptionsParams,
  ): Promise<SparkAgentPluginUserOptionsResult>;
}

export interface PluginHostQueriesClientDeps {
  /** The local CLI for the plugin management surface: user-level settings are workspace-independent and go through the same process as the settings page's plugin management. */
  getPluginManagementClient(): Promise<ZCodeProtocolClient>;
  /** existing-only: the workspace CLI that holds the session; throws runtime-unavailable when no CLI is running, and never starts a process. */
  getExistingClient(target: SparkAgentWorkspaceTarget): Promise<ZCodeProtocolClient>;
}

export interface PluginHostQueriesClient extends PluginUserOptionsReader {
  getPluginMentionItems(
    params: SparkAgentPluginMentionItemsParams,
  ): Promise<SparkAgentPluginMentionItemsResult>;
}

export function createPluginHostQueriesClient(
  deps: PluginHostQueriesClientDeps,
): PluginHostQueriesClient {
  return {
    async readPluginUserOptions(params) {
      const wire = sparkPluginsReadUserOptionsParamsSchema.parse({ pluginId: params.pluginId });
      const client = await deps.getPluginManagementClient();
      try {
        const result = await client.request(
          zcodeProtocolMethods.pluginsReadUserOptions,
          wire,
          sparkPluginsReadUserOptionsResultSchema,
        );
        return { supported: true, values: result.values };
      } catch (error) {
        // Old CLI: treat as "not supported", not an error. Other errors (such as data.code plugin_not_found) are thrown upward.
        if (isMethodNotFoundError(error)) return { supported: false };
        throw error;
      }
    },
    async getPluginMentionItems(params) {
      const wire = sparkPluginsMentionItemsParamsSchema.parse({
        sessionId: params.sessionId,
        pluginId: params.pluginId,
        tool: params.tool,
        query: params.query,
      });
      // existing-only: the session must already be in CLI memory; with no running CLI a runtime-unavailable error is thrown upward.
      const client = await deps.getExistingClient(params);
      try {
        const result = await client.request(
          zcodeProtocolMethods.pluginsMentionItems,
          wire,
          sparkPluginsMentionItemsResultSchema,
          // The first call may wait in the session for user approval (the CLI sets no timeout). A long wait does not mean the CLI is hung: the timeout only fails this query,
          // and must not report "connection untrusted" under the default semantics, otherwise the process manager would reclaim the CLI of the whole workspace.
          { invalidateConnectionOnTimeout: false },
        );
        return { supported: true, items: result.items };
      } catch (error) {
        if (isMethodNotFoundError(error)) return { supported: false };
        throw error;
      }
    },
  };
}

function isMethodNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === METHOD_NOT_FOUND_CODE
  );
}
