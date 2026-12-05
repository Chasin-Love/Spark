const PERFORMANCE_TIMELINE_CLEANUP_INTERVAL_MS = 10_000;

let cleanupTimer: ReturnType<typeof window.setInterval> | undefined;

export function startPerformanceTimelineCleanup(): void {
  if (!import.meta.env.DEV || cleanupTimer != null) {
    return;
  }

  // React 19.2's development build writes component renders into the Performance timeline.
  // These PerformanceMeasures are strongly referenced by window.performance's native list and pile up to GB scale over long development;
  // this periodic cleanup affects only the DevTools performance trace, not business logic or production builds.
  cleanupTimer = window.setInterval(() => {
    window.performance.clearMeasures();
    window.performance.clearMarks();
  }, PERFORMANCE_TIMELINE_CLEANUP_INTERVAL_MS);
}
