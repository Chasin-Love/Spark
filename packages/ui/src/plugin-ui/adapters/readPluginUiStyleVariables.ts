import type { McpAppsStyleVariables } from "@spark/shared/mcp-apps";
import { buildPluginUiStyleVariables } from "../domain/pluginUiStyleVariables.js";

/**
 * Reads the computed values of theme tokens from the host root element (they change after the `.dark` / zai theme class switches),
 * and non-DOM environments (unit tests, SSR) all fall to fallback values.
 */
export function readPluginUiStyleVariables(): McpAppsStyleVariables {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return buildPluginUiStyleVariables(() => undefined);
  }
  const style = getComputedStyle(document.documentElement);
  return buildPluginUiStyleVariables((token) => style.getPropertyValue(token));
}
