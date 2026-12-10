// `plugins/listUiSurfaces`: a workspace-level read-only projection,
// returning the valid entries of enabled-plugin `ui.surfaces[]`. Split from plugin-reference-catalog.ts for the same reason: plugins.ts is near the gate.
import {
  sparkPluginsListUiSurfacesParamsSchema,
  type SparkPluginUiSurface,
  type SparkPluginsListUiSurfacesResult,
} from "@spark/shared";
import type { PluginMetadata } from "@spark/contracts";
import { resolveSparkPlugins } from "../plugins.js";
import { parseParams, type ZCodeProtocolAgentServerContext } from "./server-types.js";

export function listPluginUiSurfacesFromPlugins(
  plugins: readonly PluginMetadata[],
): SparkPluginUiSurface[] {
  const surfaces: SparkPluginUiSurface[] = [];
  for (const plugin of plugins) {
    // A disabled plugin has no runtime MCP and its entry is unusable; resolution is still kept in metadata for the management page.
    if (!plugin.enabled) continue;
    for (const surface of plugin.uiSurfaces ?? []) {
      surfaces.push({
        pluginId: plugin.id,
        pluginName: plugin.name,
        id: surface.id,
        title: surface.title,
        ...(surface.icon ? { icon: surface.icon } : {}),
        server: surface.server,
        resourceUri: surface.resourceUri,
        availability: surface.availability,
      });
    }
  }
  return surfaces;
}

export async function listPluginUiSurfaces(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsListUiSurfacesResult> {
  const params = parseParams(sparkPluginsListUiSurfacesParamsSchema, rawParams);
  const outcome = await resolveSparkPlugins({
    logger: context.logger,
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: params.workspace.workspaceIdentity,
    remoteSessionId: params.workspace.remoteSessionId,
    workingDirectory: params.workspace.workspacePath,
  });
  return { surfaces: listPluginUiSurfacesFromPlugins(outcome.plugins) };
}
