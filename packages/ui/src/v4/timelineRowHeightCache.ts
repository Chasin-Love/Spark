// Virtual scrolling core: the v4 timeline row height cache (a pure data structure, no DOM/React dependency).
//
// Why it is needed: @tanstack/react-virtual's own measurementsCache caches by itemKey,
// and a row unmounted/remounted within the window does not lose its measurement; but while a streaming row's height keeps growing, a virtualizer reset
// (rows array rebuild, component StrictMode remount, error state <-> timeline switch) clears the cache back to
// the fixed value of estimateSize, causing scrollbar jumps and bottom-anchor jitter. Here a component-instance persistent cache keyed by the render unit's stable
// key (turnId) guarantees that "a row unmount/remount keeps the measured-height cache".
//

/** Fallback estimated height for unmeasured rows (same as ROW_ESTIMATE_PX in the old ConversationTimeline). */
export const DEFAULT_ROW_HEIGHT_ESTIMATE_PX = 72;

/** Cache cap: prevents memory bloat in very long sessions; evicts the row written longest ago (write order ~ row order, old rows evicted first). */
export const MAX_ROW_HEIGHT_CACHE_ENTRIES = 4000;

export type TimelineRowHeightCacheKey = string | number;

export class TimelineRowHeightCache {
  private readonly sizes = new Map<TimelineRowHeightCacheKey, number>();

  constructor(
    private readonly maxEntries: number = MAX_ROW_HEIGHT_CACHE_ENTRIES,
  ) {}

  get size(): number {
    return this.sizes.size;
  }

  /** Record one real measurement. A repeated write refreshes the eviction order (active rows are not evicted). */
  set(key: TimelineRowHeightCacheKey, heightPx: number): void {
    if (!Number.isFinite(heightPx) || heightPx <= 0) {
      return;
    }
    // Map iteration order = insertion order; deleting then inserting moves the row to the "newest" end.
    this.sizes.delete(key);
    this.sizes.set(key, heightPx);
    while (this.sizes.size > this.maxEntries) {
      const oldest = this.sizes.keys().next();
      if (oldest.done) break;
      this.sizes.delete(oldest.value);
    }
  }

  get(key: TimelineRowHeightCacheKey): number | undefined {
    return this.sizes.get(key);
  }

  /** estimateSize entry: use the measurement if there is one, otherwise fall back to the estimate. */
  estimate(
    key: TimelineRowHeightCacheKey | undefined,
    fallbackPx: number = DEFAULT_ROW_HEIGHT_ESTIMATE_PX,
  ): number {
    if (key === undefined) return fallbackPx;
    return this.sizes.get(key) ?? fallbackPx;
  }

  /** Reset as a whole on session switch (turnId cannot be assumed globally unique across sessions either). */
  clear(): void {
    this.sizes.clear();
  }
}
