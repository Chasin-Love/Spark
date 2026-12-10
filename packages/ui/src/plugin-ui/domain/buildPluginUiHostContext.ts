import type {
  McpUiAppCapabilities,
  McpUiDisplayMode,
  McpUiHostContext,
  McpUiStyles,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import type { McpAppsHostTitleBar, McpAppsStyleVariables } from "@spark/shared/mcp-apps";
import { PLUGIN_UI_CARD_MAX_HEIGHT_PX } from "../contract.js";

export interface PluginUiHostContextInput {
  theme: "light" | "dark";
  locale: string;
  displayMode: McpUiDisplayMode;
  /** Container width (px); 0 when unknown. */
  width: number;
  /** The card height cap (spec `containerDimensions.maxHeight`: the page uses it to decide size-changed); defaults to the host cap. */
  maxHeight?: number;
  timeZone?: string;
  /** The header of the fullscreen container; not passed for inline. An extension key provided by the host (hostContext allows additional keys). */
  titleBar?: McpAppsHostTitleBar;
  /** The modes this instance can truly switch to; both are allowed by default. */
  availableDisplayModes?: readonly McpUiDisplayMode[];
  /** The MCP Apps standard variables that theme tokens are mapped to; without it styles are not carried. */
  styleVariables?: McpAppsStyleVariables;
}

/** The sole construction point of hostContext. */
export function buildPluginUiHostContext(input: PluginUiHostContextInput): McpUiHostContext {
  return {
    theme: input.theme,
    locale: input.locale,
    displayMode: input.displayMode,
    availableDisplayModes: [...(input.availableDisplayModes ?? ["inline", "fullscreen"])],
    // Spec: the inline card height follows the content (size-changed), the host gives only the cap; the width is a determined value.
    containerDimensions: {
      width: Math.max(0, Math.round(input.width)),
      maxHeight: input.maxHeight ?? PLUGIN_UI_CARD_MAX_HEIGHT_PX,
    },
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    platform: "desktop",
    userAgent: "zcode",
    timeZone: input.timeZone ?? resolveTimeZone(),
    // The desktop host always has hover and no touch.
    deviceCapabilities: { hover: true, touch: false },
    ...(input.styleVariables ? { styles: { variables: input.styleVariables as McpUiStyles } } : {}),
    ...(input.titleBar ? { titleBar: input.titleBar } : {}),
  };
}

function resolveTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** A page that does not declare `availableDisplayModes` is treated as supporting all; if declared, it can only switch to declared modes (spec MUST NOT). */
export function appAllowsDisplayMode(
  capabilities: McpUiAppCapabilities | undefined,
  mode: McpUiDisplayMode,
  preferredDisplayMode?: McpUiDisplayMode,
): boolean {
  const declared = capabilities?.availableDisplayModes;
  if (declared && !declared.includes(mode)) return false;
  // A fullscreen tool used to go back to inline after the sidebar was closed; a capability supporting both does not mean this presentation should return to the conversation.
  return !(
    mode === "inline" &&
    preferredDisplayMode === "fullscreen" &&
    (!declared || declared.includes("fullscreen"))
  );
}

/** The registered capability is a hard boundary; neither preference nor anchor updates may reintroduce a mode the page does not support. */
export function constrainPluginUiDisplayModes(
  context: McpUiHostContext,
  capabilities: McpUiAppCapabilities | undefined,
  preferredDisplayMode?: McpUiDisplayMode,
): McpUiHostContext {
  const availableDisplayModes = (context.availableDisplayModes ?? ["inline", "fullscreen"]).filter(
    (mode) => mode !== "pip" && appAllowsDisplayMode(capabilities, mode, preferredDisplayMode),
  );
  const current = context.displayMode ?? "inline";
  return {
    ...context,
    availableDisplayModes,
    displayMode: availableDisplayModes.includes(current)
      ? current
      : (availableDisplayModes[0] ?? current),
  };
}

/** An inline instance receives `ui/request-display-mode`: it switches only within the host's available set, and `pip` and unavailable modes are answered honestly with the current mode. */
export function resolveRequestedDisplayMode(
  requested: McpUiDisplayMode,
  current: McpUiDisplayMode,
  available: readonly McpUiDisplayMode[],
): McpUiDisplayMode {
  return requested !== "pip" && available.includes(requested) ? requested : current;
}

/**
 * A sidebar instance receives `ui/request-display-mode`: requesting inline holds only if that scope still has an inline card in the session flow that can take over
 * (the host closes the panel and goes back to inline); otherwise it honestly replies fullscreen. pip likewise falls back to fullscreen.
 */
export function resolveSidePaneDisplayModeRequest(
  requested: McpUiDisplayMode,
  canReturnInline: boolean,
): McpUiDisplayMode {
  return requested === "inline" && canReturnInline ? "inline" : "fullscreen";
}
