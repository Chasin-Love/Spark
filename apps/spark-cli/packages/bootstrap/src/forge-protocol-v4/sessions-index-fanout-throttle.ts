// Throttling of high-frequency sessions-index fan-out events (docs/v4-refactor/14-sessions-index.md "Event fan-out cadence").
// Pure scheduling: window state and timers live here, publish is injected by the caller, the gateway keeps only the call sites.
//
// Root-cause memo: engine events of one workflow run return to the parent session as DynamicWorkflowRunProgress, 4000 entries within 8s measured.
// Each bumps record.updatedAt, so the digest changes every time -> the old implementation flushed a sessions-index delta frame per event
// -> the host recomputed task rows -> the renderer re-pulled the task list at event frequency. ModelStreaming was excluded long ago for the same reason.

/** The fan-out window of workflow progress events: progress within a window merges into one publish at window end (sidebar run rows <=4Hz). */
export const WORKFLOW_PROGRESS_INDEX_FANOUT_MS = 250;

/** The timer handle is opaque to the scheduling logic: production uses setTimeout, tests may inject any implementation. */
export type FanoutTimerHandle = unknown;

export interface SessionsIndexFanoutThrottleOptions {
  /** Publishes the current digest of a session to sessions-index (the gateway publishCurrentSummaryToIndex). */
  publish: (sessionId: string) => void;
  windowMs?: number;
  setTimer?: (callback: () => void, delayMs: number) => FanoutTimerHandle;
  clearTimer?: (handle: FanoutTimerHandle) => void;
}

interface WindowState {
  /** Whether the window still has unpublished progress; falls back to false once satisfied by any immediate publish. */
  pending: boolean;
  handle: FanoutTimerHandle;
}

function defaultSetTimer(callback: () => void, delayMs: number): FanoutTimerHandle {
  const timer = setTimeout(callback, delayMs);
  // CLI process exit is not held up by the throttle window (same posture as scheduleFlush).
  timer.unref?.();
  return timer;
}

function defaultClearTimer(handle: FanoutTimerHandle): void {
  clearTimeout(handle as ReturnType<typeof setTimeout>);
}

/**
 * leading + trailing window throttle, windowed independently per session:
 * the first request after silence publishes immediately and opens a window; later requests in-window only set pending, merging into one publish at window end.
 * At window end, if pending is set, publish and renew the window, guaranteeing at most one frame per window during a burst; with no pending, close the window,
 * and the next request takes the leading edge again.
 */
export class SessionsIndexFanoutThrottle {
  private readonly windows = new Map<string, WindowState>();
  private readonly publish: (sessionId: string) => void;
  private readonly windowMs: number;
  private readonly setTimer: (callback: () => void, delayMs: number) => FanoutTimerHandle;
  private readonly clearTimer: (handle: FanoutTimerHandle) => void;

  constructor(options: SessionsIndexFanoutThrottleOptions) {
    this.publish = options.publish;
    this.windowMs = options.windowMs ?? WORKFLOW_PROGRESS_INDEX_FANOUT_MS;
    this.setTimer = options.setTimer ?? defaultSetTimer;
    this.clearTimer = options.clearTimer ?? defaultClearTimer;
  }

  /** Publish request of a high-frequency event: publish immediately (leading) or merge into the single window-end publish (trailing). */
  request(sessionId: string): void {
    const open = this.windows.get(sessionId);
    if (open) {
      open.pending = true;
      return;
    }
    this.openWindow(sessionId);
    this.publish(sessionId);
  }

  /**
   * Any immediate publish (non-progress event, hydration backfill, etc.) already carries the in-window merged progress,
   * so the pending trailing is satisfied by it: only pending is cleared, the window keeps throttling, no empty delta frame is added.
   */
  notePublished(sessionId: string): void {
    const open = this.windows.get(sessionId);
    if (open) open.pending = false;
  }

  /** Session runtime cleanup: the window timer must disappear with it (cleanupSessionRuntime). */
  clearSession(sessionId: string): void {
    const open = this.windows.get(sessionId);
    if (!open) return;
    this.clearTimer(open.handle);
    this.windows.delete(sessionId);
  }

  /** Gateway dispose: clears all window timers. */
  clear(): void {
    for (const open of this.windows.values()) this.clearTimer(open.handle);
    this.windows.clear();
  }

  private openWindow(sessionId: string): void {
    this.windows.set(sessionId, {
      pending: false,
      handle: this.setTimer(() => this.onWindowElapsed(sessionId), this.windowMs),
    });
  }

  private onWindowElapsed(sessionId: string): void {
    const open = this.windows.get(sessionId);
    if (!open) return;
    if (!open.pending) {
      // No new progress in the window -> close it; the next progress publishes immediately again.
      this.windows.delete(sessionId);
      return;
    }
    // Renew the window before publishing: publish calls notePublished back, so the state must already be the new window.
    open.pending = false;
    open.handle = this.setTimer(() => this.onWindowElapsed(sessionId), this.windowMs);
    this.publish(sessionId);
  }
}
