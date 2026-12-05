import type { McpUiHostCapabilities } from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  MCP_APPS_NESTED_FRAMES_EXPERIMENTAL_KEY,
  MCP_APPS_RESOURCE_SUBSCRIBE_EXPERIMENTAL_KEY,
  MCP_APPS_SURFACE_EXPERIMENTAL_KEY,
  MCP_APPS_WIDGET_STATE_EXPERIMENTAL_KEY,
  buildMcpAppsCspExperimentalCapability,
} from "@spark/shared/mcp-apps";

/** The interactions truly available to the host instance; the capability for an absent item is not declared, and the plugin degrades accordingly. */
export interface PluginUiHostCapabilityInput {
  canSample?: boolean;
  canSendFollowUpMessage: boolean;
  canUpdateModelContext: boolean;
  canSetWidgetState: boolean;
  /** The host can proxy resources/subscribe and route server notifications back to this instance. */
  canSubscribeResources: boolean;
  /** downloadFile is declared only when the platform has saveFile (desktop). */
  canDownloadFile: boolean;
  /** A resident panel instance: announces `experimental["zcode/surface"]: { id }`, and the page uses it to judge that it is running in a panel. */
  surfaceId?: string;
  /** The window restore key, accepting only an opaque digest derived by the host. */
  surfaceStateKey?: string;
}

/**
 * The sole construction point of hostCapabilities. Declarations correspond one to one with handlers: without a session action binding message is not declared, and without a composer
 * updateModelContext is not declared. Spark extensions (widgetState, resourceSubscribe, surface, csp relaxation, nestedFrames) are all put in `experimental["zcode/…"]`,
 * because the official SDK's zod strips unknown capability keys outside the standard slots.
 */
export function buildPluginUiHostCapabilities(
  input: PluginUiHostCapabilityInput,
): McpUiHostCapabilities {
  return {
    openLinks: {},
    serverTools: {},
    serverResources: input.canSubscribeResources ? { listChanged: true } : {},
    logging: {},
    ...(input.canSample ? { sampling: {} } : {}),
    ...(input.canDownloadFile ? { downloadFile: {} } : {}),
    // image is declared together with text (png / jpeg / webp, a single image ≤ 4 MiB).
    ...(input.canSendFollowUpMessage ? { message: { text: {}, image: {} } } : {}),
    ...(input.canUpdateModelContext
      ? { updateModelContext: { text: {}, structuredContent: {}, image: {} } }
      : {}),
    experimental: {
      ...buildMcpAppsCspExperimentalCapability(),
      [MCP_APPS_NESTED_FRAMES_EXPERIMENTAL_KEY]: {},
      ...(input.canSetWidgetState ? { [MCP_APPS_WIDGET_STATE_EXPERIMENTAL_KEY]: {} } : {}),
      ...(input.canSubscribeResources
        ? { [MCP_APPS_RESOURCE_SUBSCRIBE_EXPERIMENTAL_KEY]: {} }
        : {}),
      ...(input.surfaceId
        ? {
            [MCP_APPS_SURFACE_EXPERIMENTAL_KEY]: {
              id: input.surfaceId,
              stateKey: input.surfaceStateKey,
            },
          }
        : {}),
    },
  };
}
