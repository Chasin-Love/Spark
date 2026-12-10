/**
 * The sole owner of plugin page widgetState.
 * The key is `buildPluginUiSurfaceKey(target, scope)`: workspaceKey + sessionId + pluginId + server + resource + scopeId,
 * with the same isolation as pluginUiSurfaceStore. The page's `ui/set-widget-state` writes here synchronously; `usePluginUiHost` takes the initial value from here when
 * creating the AppBridge, so collapse and expand within a session / closing and reopening the panel can both restore it.
 * Renderer memory, not persisted: empty after a process restart; a plugin's business data should be stored on its own server.
 * Since 4a-0 it is no longer written to session storage via CLI commands, and has no "model-visible" semantics: to give the model information, go through updateModelContext.
 */
const states = new Map<string, unknown>();

/** Returns undefined if never written; a null written by the page is kept as is (distinguishing "not loaded" from "cleared"). */
export function getPluginUiWidgetState(key: string): unknown {
  return states.get(key);
}

export function setPluginUiWidgetState(key: string, widgetState: unknown): void {
  states.set(key, widgetState);
}

export function clearPluginUiWidgetState(key: string): void {
  states.delete(key);
}

/** For tests: clears all records. */
export function resetPluginUiWidgetStateForTest(): void {
  states.clear();
}
