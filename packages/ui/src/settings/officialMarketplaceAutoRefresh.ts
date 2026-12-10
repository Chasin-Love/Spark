// Throttle criterion of store page "Catalog Auto-Refresh".
//
// Requirement: refresh the Spark official market by default every time the store page is entered, so that plugins newly listed on the CDN are visible without manually clicking refresh;
// but with throttling (skip if less than the window since the last successful refresh) and debouncing (no repeated trigger after a refresh failure or while a request is still in flight).
//
// Criterion = now - max(lastUpdated, lastAttemptAt) >= window.
// - lastUpdated comes from the agent-persisted known_marketplaces.json, and any successful refresh (manual, session recommended plugin
//   path) rewrites it, so it is naturally shared across windows and restarts, and after a manual refresh the auto window resets accordingly.
// - lastAttemptAt is the "launch time" in this module's memory. The UI-side PluginMarketplaceSummary cannot get the failure timestamp,
//   and relying on lastUpdated alone would make an offline user retry a long-timeout request on every entry; recording the attempt time immediately at launch
//   blocks both repeats, "just failed" and "the last one still in flight". Resetting to zero on process restart is acceptable (one more try is allowed after restart).
// - Every entry to the store page is a fresh mount (the key carries pluginStoreOpenVersion), so a ref inside the component cannot hold the throttle state,
//   so it lives at module level.

export const OFFICIAL_MARKETPLACE_AUTO_REFRESH_INTERVAL_MS = 10 * 60_000;

const lastAttemptAtByMarketplace = new Map<string, number>();

function parseTimestamp(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export function shouldAutoRefreshMarketplace(params: {
  lastUpdated?: string;
  lastAttemptAt?: number;
  now: number;
}): boolean {
  const lastUpdatedAt = parseTimestamp(params.lastUpdated);
  const lastKnownAt = Math.max(lastUpdatedAt ?? -Infinity, params.lastAttemptAt ?? -Infinity);
  return params.now - lastKnownAt >= OFFICIAL_MARKETPLACE_AUTO_REFRESH_INTERVAL_MS;
}

/**
 * Decide whether to auto-refresh; if it passes, immediately take the slot (record this attempt time) and return true.
 * Deciding and taking the slot complete in one step, to avoid a repeated launch when the effect reruns during the same mount or when quickly entering and leaving the store page.
 */
export function claimMarketplaceAutoRefresh(
  marketplaceId: string,
  lastUpdated: string | undefined,
  now: number = Date.now(),
): boolean {
  const shouldRefresh = shouldAutoRefreshMarketplace({
    lastUpdated,
    lastAttemptAt: lastAttemptAtByMarketplace.get(marketplaceId),
    now,
  });
  if (shouldRefresh) {
    lastAttemptAtByMarketplace.set(marketplaceId, now);
  }
  return shouldRefresh;
}

export function resetMarketplaceAutoRefreshForTests(): void {
  lastAttemptAtByMarketplace.clear();
}
