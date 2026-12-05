import {
  EMPTY_PLUGIN_UI_SURFACE_FEED,
  mergePluginUiSurfaceFeed,
  type PluginUiSurfaceFeed,
} from "../domain/pluginUiToolFeed.js";

/**
 * The owner of panel feed snapshots (renderer memory, not persisted). The key is `buildPluginUiSurfaceKey(target, surfaceScope)`,
 * with the same isolation as pluginUiSurfaceStore / pluginUiWidgetStateStore. The panel model reduces a snapshot from the projection window and merges it here,
 * so when the panel is closed and reopened, or the projection window trims old rows, the "last successful result" can still be obtained. Merged monotonically by rowId only, with no rollback accepted.
 */
const feeds = new Map<string, PluginUiSurfaceFeed>();
const listeners = new Set<() => void>();

export function getPluginUiSurfaceFeed(key: string): PluginUiSurfaceFeed {
  return feeds.get(key) ?? EMPTY_PLUGIN_UI_SURFACE_FEED;
}

/** Returns the stored snapshot after merging; when there is no change it returns the original reference and does not notify. */
export function offerPluginUiSurfaceFeed(
  key: string,
  candidate: PluginUiSurfaceFeed,
): PluginUiSurfaceFeed {
  const current = getPluginUiSurfaceFeed(key);
  const next = mergePluginUiSurfaceFeed(current, candidate);
  if (next === current) return current;
  feeds.set(key, next);
  for (const listener of listeners) listener();
  return next;
}

export function subscribePluginUiSurfaceFeeds(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: clears all records. */
export function resetPluginUiSurfaceFeedsForTest(): void {
  feeds.clear();
  listeners.clear();
}

export function clearPluginUiSurfaceFeed(key: string): void {
  feeds.delete(key);
}
