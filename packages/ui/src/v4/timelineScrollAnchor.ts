// Virtual scrolling core: the v4 timeline bottom-anchor state machine (pure functions, no DOM/React dependency).
//
// Semantics (scrollAnchor):
// - User at the bottom -> following=true, new content (new row / streaming delta / height measurement change) sticks to the bottom automatically;
// - User scrolls up away from the bottom -> following=false, streaming increments must not pull back the reading position, and a "back to bottom" button appears;
// - User manually scrolls back to the bottom (or clicks the button) -> following resumes.
//
// following expresses the user's scroll ownership, not an instantaneous geometry snapshot: only real user scroll input can change it;
// scroll events produced by programmatic bottom-sticking, terminal collapse and virtualizer height-measurement compensation only update the geometry bookkeeping.
//

/** Tolerance for judging away-from-bottom: less than this distance counts as "at the bottom". The value covers sub-pixel scrolling and the last row's padding. */
export const BOTTOM_ANCHOR_EPSILON_PX = 48;

export interface TimelineScrollMetrics {
  /** Scroll container scrollTop. */
  scrollTop: number;
  /** Scroll container visible height (clientHeight). */
  viewportHeight: number;
  /** Total content height (scrollHeight). */
  contentHeight: number;
}

/** Remaining scrollable distance to the bottom (0 when the content is shorter than one screen). */
export function distanceToBottom(metrics: TimelineScrollMetrics): number {
  return Math.max(
    0,
    metrics.contentHeight - metrics.viewportHeight - metrics.scrollTop,
  );
}

export function isAtBottom(
  metrics: TimelineScrollMetrics,
  epsilonPx: number = BOTTOM_ANCHOR_EPSILON_PX,
): boolean {
  return distanceToBottom(metrics) <= epsilonPx;
}

/**
 * The following state after a scroll event. Rule: landing at the bottom <=> following.
 * It covers three sources without needing to tell them apart: user scrolls up (away from bottom -> release), user scrolls back (at bottom -> resume),
 * programmatic bottom-sticking (landing is the bottom -> keep).
 */
export function nextFollowingAfterScroll(
  metrics: TimelineScrollMetrics,
  epsilonPx: number = BOTTOM_ANCHOR_EPSILON_PX,
): boolean {
  return isAtBottom(metrics, epsilonPx);
}

export type TimelineScrollEventSource = "user" | "programmatic" | "layout";

/**
 * The scroll ownership decision after a scroll event. Layout/programmatic scrolls must not change the user's intent; only user input
 * decides, by the final landing point, whether to follow.
 */
export function resolveFollowingAfterScroll(input: {
  following: boolean;
  metrics: TimelineScrollMetrics;
  source: TimelineScrollEventSource;
  epsilonPx?: number;
}): boolean {
  if (input.source !== "user") return input.following;
  return nextFollowingAfterScroll(input.metrics, input.epsilonPx);
}

/**
 * The action after a content change (new row appended / streaming delta growing height / dynamic height-measurement correction):
 * following -> stick to bottom; released -> keep the reading position (never pull back).
 */
export function anchorActionAfterContentChange(
  following: boolean,
  contentWidthChanging: boolean = false,
): "stickToBottom" | "hold" {
  return following && !contentWidthChanging ? "stickToBottom" : "hold";
}

/**
 * The scroll compensation decision after the virtualizer's dynamic height measurement.
 * A width resize makes several messages get measured in batches across adjacent frames; compensating scrollTop one by one then causes visible jitter.
 */
export function shouldAdjustVirtualizerForItemSizeChange(input: {
  following: boolean;
  suppressAdjustment: boolean;
  contentWidthChanging: boolean;
  itemEnd: number;
  scrollTop: number;
}): boolean {
  if (
    input.suppressAdjustment ||
    input.following ||
    input.contentWidthChanging
  ) {
    return false;
  }
  return input.itemEnd <= input.scrollTop;
}

/** Tolerance for unobserved scrolling: a scrollTop rollback smaller than this is sub-pixel jitter and does not count as the user scrolling up. */
export const UNOBSERVED_SCROLL_EPSILON_PX = 2;

export type TimelineUserScrollIntent =
  | "none"
  | "awayFromBottom"
  | "towardBottom"
  | "unknown";

/** The wheel deltaY has the same direction as scrollTop: negative reads earlier content, positive approaches the bottom. */
export function timelineWheelScrollIntent(
  deltaY: number,
): TimelineUserScrollIntent {
  if (deltaY < 0) return "awayFromBottom";
  if (deltaY > 0) return "towardBottom";
  return "none";
}

/** Touch finger displacement is opposite to scrollTop: the finger moving down means reading earlier content. */
export function timelineTouchScrollIntent(
  previousClientY: number,
  nextClientY: number,
): TimelineUserScrollIntent {
  if (nextClientY > previousClientY) return "awayFromBottom";
  if (nextClientY < previousClientY) return "towardBottom";
  return "none";
}

/** Keyboard scroll intent; cursor keys inside an input control do not belong to timeline scrolling. */
export function timelineKeyboardScrollIntent(input: {
  key: string;
  shiftKey: boolean;
  editableTarget: boolean;
}): TimelineUserScrollIntent {
  if (input.editableTarget) return "none";
  if (
    input.key === "ArrowUp" ||
    input.key === "PageUp" ||
    input.key === "Home"
  ) {
    return "awayFromBottom";
  }
  if (
    input.key === "ArrowDown" ||
    input.key === "PageDown" ||
    input.key === "End"
  ) {
    return "towardBottom";
  }
  if (input.key === " ") {
    return input.shiftKey ? "awayFromBottom" : "towardBottom";
  }
  return "none";
}

/**
 * Before a content-change commit sticks to the bottom, reconcile the user's scroll intent.
 *
 * The following state is driven by scroll events, but a scroll event is dispatched only on the next render frame after the scroll happens:
 * after the user scrolls up (wheel) or a test assigns scrollTop programmatically, and before the event is dispatched, if it happens to fall into a React commit in which
 * totalSize/rowCount changes (a streaming delta, a ResizeObserver height correction, a
 * window recomputation caused by a composer size change), the bottom-sticking effect would take a **stale following=true**
 * and drag scrollTop back to the bottom, and the bounce landing makes the subsequent scroll event judge following as true -
 * the user's/test's scroll-up is swallowed entirely ("a resize/measurement commit steals scroll ownership").
 *
 * Reconciliation rules (executed before the bottom-sticking action, with live metrics at commit time as input):
 * 1. Explicit upward scrolling -> release following immediately, and a terminal/layout commit in the same frame must yield too;
 * 2. No user input -> keep following as is, and a scrollTop rollback caused by the virtualizer/collapse does not count as scrolling up;
 * 3. User input of unknown or downward direction -> resume following if the landing is at the bottom, release on an obvious rollback, otherwise keep.
 */
export function reconcileFollowingForContentAnchor(input: {
  /** The current following state (the existing value driven by scroll events). */
  following: boolean;
  /** Live scroll metrics at commit time (before the bottom-sticking action). */
  metrics: TimelineScrollMetrics;
  /** The component's most recent "booked" scrollTop (the value read by a scroll event or read back after a programmatic write). */
  lastObservedScrollTop: number;
  /** The user scroll intent captured before the current content commit; when omitted, reconcile with the old unknown source. */
  userScrollIntent?: TimelineUserScrollIntent;
  bottomEpsilonPx?: number;
  scrollEpsilonPx?: number;
}): boolean {
  const userScrollIntent = input.userScrollIntent ?? "unknown";
  if (userScrollIntent === "awayFromBottom") return false;
  if (userScrollIntent === "none") return input.following;
  if (
    isAtBottom(input.metrics, input.bottomEpsilonPx ?? BOTTOM_ANCHOR_EPSILON_PX)
  ) {
    return true;
  }
  const unobservedUpscroll =
    input.metrics.scrollTop <
    input.lastObservedScrollTop -
      (input.scrollEpsilonPx ?? UNOBSERVED_SCROLL_EPSILON_PX);
  if (unobservedUpscroll) {
    return false;
  }
  return input.following;
}

/** Visibility of the "back to bottom" button: shown only when following is released and content really exists. */
export function shouldShowBackToBottom(
  following: boolean,
  rowCount: number,
): boolean {
  return !following && rowCount > 0;
}

/** Session switch / first binding: reset to following (opening a session positions at the latest message). */
export function initialFollowing(): boolean {
  return true;
}

// -- loadOlder: prepend scroll anchoring (the classic pitfall of prepending in virtual scrolling) --
//
// Semantics: when history rows are prepended at the window top, the position in the viewport of the row (the anchor) the user is reading must not jump.
// Under a virtual list, prepending changes only the total height (existing turns cache measured values by turnId, with no remount or re-measure),
// so anchor restoration = shifting scrollTop by "the stretch that the prepended content added":
//   scrollTop' = scrollTop + (nextTotalSize - prevTotalSize)
// Precondition: existing render unit keys are stable (getItemKey=turnId) and there is no other measurement correction in the same frame -
// in the prepend commit the new rows have only estimated heights, and the later ResizeObserver corrections go through the virtualizer's
// regular shift logic, no longer through this function.

export interface PrependVirtualAnchor {
  key: string;
  /** The offset of the anchor measurement start relative to the viewport top. */
  offsetTop: number;
  start: number;
}

/**
 * The scrollTop correction to apply to the same stable key after a prepend.
 *
 * Between triggering loadOlder and the rows commit, restoring layout or the virtualizer may rewrite
 * scrollTop first; adding only the difference of measurement.start would count this intermediate displacement twice. Computing the absolute target from the viewport
 * offset saved at the moment of triggering, then subtracting the live scrollTop, restores the original reading position stably.
 */
export function prependVirtualAnchorAdjustment(
  previous: PrependVirtualAnchor,
  next: PrependVirtualAnchor,
  currentScrollTop: number,
): number | null {
  if (previous.key !== next.key) return null;
  if (
    !Number.isFinite(previous.offsetTop) ||
    !Number.isFinite(next.start) ||
    !Number.isFinite(currentScrollTop)
  ) {
    return null;
  }
  return next.start - previous.offsetTop - currentScrollTop;
}

export interface PrependAnchorInput {
  /** The first row rowId of the window at the previous commit (null = no rows yet). */
  prevFirstRowId: number | null;
  /** The first row rowId of the window at this commit (null = rows cleared). */
  nextFirstRowId: number | null;
  /** The total height of the virtual list at the previous commit. */
  prevTotalSize: number;
  /** The total height of the virtual list at this commit. */
  nextTotalSize: number;
}

/**
 * The scrollTop shift after a prepend. Returns a positive shift only when "the first row rowId gets smaller" (a true prepend);
 * append/replace/clear/first frame all give null (the scroll position is untouched, left to the bottom-anchor logic).
 */
export function prependScrollAdjustment(
  input: PrependAnchorInput,
): number | null {
  if (input.prevFirstRowId === null || input.nextFirstRowId === null) {
    return null;
  }
  if (input.nextFirstRowId >= input.prevFirstRowId) return null;
  const delta = input.nextTotalSize - input.prevTotalSize;
  return delta > 0 ? delta : null;
}

/** Top trigger threshold: a distance from the top smaller than this counts as "reached the top", and the earlier window is fetched automatically. */
export const LOAD_OLDER_TRIGGER_PX = 64;

/** Fetch pages two viewports ahead; the network and rendering should finish before the user reaches the window boundary. */
export const LOAD_OLDER_PREFETCH_VIEWPORTS = 2;

export function historyPrefetchTriggerPx(viewportHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return LOAD_OLDER_TRIGGER_PX;
  }
  return Math.max(
    LOAD_OLDER_TRIGGER_PX,
    viewportHeight * LOAD_OLDER_PREFETCH_VIEWPORTS,
  );
}

/** Whether a scroll event should trigger loadOlder (at top + can pull + not in flight). */
export function shouldTriggerLoadOlder(input: {
  scrollTop: number;
  canLoadOlder: boolean;
  loadingOlder: boolean;
  triggerPx?: number;
}): boolean {
  return (
    input.canLoadOlder &&
    !input.loadingOlder &&
    input.scrollTop <= (input.triggerPx ?? LOAD_OLDER_TRIGGER_PX)
  );
}
