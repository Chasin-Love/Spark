import { z } from "zod";
import {
  MCP_APPS_RESOURCE_URI_MAX_CHARS,
  MCP_APPS_CONTENT_MAX_BYTES,
  MCP_APPS_STRUCTURED_CONTENT_MAX_BYTES,
  MCP_APPS_SURFACE_ID_MAX_CHARS,
  MCP_APPS_SURFACE_ID_PATTERN,
  MCP_APPS_WIDGET_META_MAX_BYTES,
} from "./contract.js";

/**
 * The following schemas are the runtime validation surface of mcp-apps-protocol: covering only Spark's own projection / metadata shapes.
 * The page <-> host `ui/*` parameters are validated by the official SDK (`McpUi*Schema`) and not repeated here. See contract.ts for the types.
 */

export const mcpAppsDisplayModeSchema = z.enum(["inline", "fullscreen", "pip"]);
export const mcpAppsToolVisibilitySchema = z.enum(["model", "app"]);
/** The panel id. */
export const mcpAppsSurfaceIdSchema = z
  .string()
  .min(1)
  .max(MCP_APPS_SURFACE_ID_MAX_CHARS)
  .regex(MCP_APPS_SURFACE_ID_PATTERN);

export const mcpToolUiCspSchema = z
  .object({
    connectDomains: z.array(z.string().min(1).max(512)).optional(),
    resourceDomains: z.array(z.string().min(1).max(512)).optional(),
    frameDomains: z.array(z.string().min(1).max(512)).optional(),
    baseUriDomains: z.array(z.string().min(1).max(512)).optional(),
  })
  .strict();

/** The shape of the resource-level `_meta["forge/csp"]` after normalization (only keys that are true). */
export const mcpAppCspRelaxationsSchema = z
  .object({ unsafeEval: z.boolean().optional(), wasmUnsafeEval: z.boolean().optional() })
  .strict();

export const mcpToolUiDescriptorSchema = z
  .object({
    resourceUri: z.string().min(1).max(MCP_APPS_RESOURCE_URI_MAX_CHARS),
    visibility: z.array(mcpAppsToolVisibilitySchema).optional(),
    preferredDisplayMode: mcpAppsDisplayModeSchema.optional(),
    csp: mcpToolUiCspSchema.optional(),
    prefersBorder: z.boolean().optional(),
    surface: mcpAppsSurfaceIdSchema.optional(),
    showInline: z.boolean().optional(),
  })
  .strict();

/**
 * `display.ui`: the plugin UI metadata the agent projects onto ToolCallRow.display.
 * The strict schemas in both contracts and forge-protocol-v4 reuse it from here, to avoid three hand-written copies drifting apart.
 */
export const mcpToolDisplayUiSchema = z
  .object({
    pluginId: z.string().min(1).max(256),
    resourceUri: z.string().min(1).max(MCP_APPS_RESOURCE_URI_MAX_CHARS),
    preferredDisplayMode: mcpAppsDisplayModeSchema.optional(),
    prefersBorder: z.boolean().optional(),
    csp: mcpToolUiCspSchema.optional(),
    // The limit is guaranteed by the agent side in UTF-8 bytes; the max here counts characters and is only a fallback (character count <= byte count).
    structuredContent: z.string().max(MCP_APPS_STRUCTURED_CONTENT_MAX_BYTES).optional(),
    widgetMeta: z.string().max(MCP_APPS_WIDGET_META_MAX_BYTES).optional(),
    /** The JSON text of the raw `content` array (<= 32 KiB); the page tool-result uses it rather than the concatenated plain text. */
    content: z.string().max(MCP_APPS_CONTENT_MAX_BYTES).optional(),
    truncated: z.boolean().optional(),
    /** The sum of UTF-8 bytes of the omitted fields. */
    truncatedBytes: z.number().int().nonnegative().optional(),
    /** The MCP result `isError: true` (the call itself completed, the tool reported an error); the page tool-result carries isError, and the panel does not use it to overwrite the previous successful snapshot. */
    isError: z.literal(true).optional(),
    /** Tool-level force-stay-visible (`openai/widgetShowCodexWidgetInline`); the card does not go into the collapsed area. */
    showInline: z.literal(true).optional(),
    // The owning panel; synced with mcpToolDisplayUiPayloadSchema on the contracts side.
    surface: mcpAppsSurfaceIdSchema.optional(),
  })
  .strict();
export type McpToolDisplayUi = z.infer<typeof mcpToolDisplayUiSchema>;

/** The successful UI tool result of the current execution; independent of the conversation subscription, and not used for history replay. */
export const pluginUiToolResultNotificationSchema = z
  .object({
    sessionId: z.string().min(1),
    toolCallId: z.string().min(1),
    serverName: z.string().min(1),
    ui: mcpToolDisplayUiSchema.refine((ui) => !ui.isError),
    input: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type PluginUiToolResultNotification = z.infer<typeof pluginUiToolResultNotificationSchema>;
