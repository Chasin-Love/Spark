import type {
  OpenPluginUiSideTabRequest,
  PluginUiPresentation,
  PluginUiSidePaneTab,
} from "./contract.js";
import { buildPluginUiSidePaneTabId, readPluginUiScopeRef } from "./contract.js";

export const examplePresentation: PluginUiPresentation = {
  serverName: "plugin:example-plugin:widget",
  pluginId: "example-plugin@example-marketplace",
  resourceUri: "ui://example-plugin/widget.html",
  preferredDisplayMode: "fullscreen",
  prefersBorder: true,
};

/** The payload when an inline card / panel entry requests to open the sidebar, and the tab created from it. */
export function exampleOpenSideTab(request: OpenPluginUiSideTabRequest): PluginUiSidePaneTab {
  const scope = readPluginUiScopeRef(request);
  if (!scope) throw new Error("request needs toolCallId or surfaceId");
  return {
    id: buildPluginUiSidePaneTabId(request),
    type: "plugin-ui",
    parentSessionId: request.parentSessionId,
    ...(request.toolCallId ? { toolCallId: request.toolCallId } : {}),
    ...(request.surfaceId ? { surfaceId: request.surfaceId } : {}),
    ...(request.serverName ? { serverName: request.serverName } : {}),
    pluginId: request.pluginId,
    resourceUri: request.resourceUri,
    title: request.title,
    workspacePath: request.workspacePath,
    workspaceIdentity: request.workspaceIdentity,
    remoteSessionId: request.remoteSessionId ?? null,
  };
}
