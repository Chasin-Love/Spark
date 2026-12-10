import { useBotTopicPreparations } from "@/v4/BotTopicPreparation.js";
/* oxlint-disable eslint(max-lines) -- ConversationTimeline centrally carries virtual scrolling, scroll anchoring, loadOlder and find-highlight coordination; splitting it up would pass the same scroll state across files. */
import {
  Component,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { flushSync } from "react-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon } from "lucide-react";
import { TID_V4_TIMELINE, TID_V4_TIMELINE_BOTTOM } from "@spark/shared/test-ids";
import type {
  ApiRetryState,
  ConversationRow,
  ConversationRowTarget,
  QueueItem,
  SessionPhase,
} from "@spark/shared/zcode-protocol-v4";
import { cn } from "@/components/lib/utils.js";
import { runUserAction } from "@/lib/userActionTelemetry.js";
import { Button } from "@/components/ui/button.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { ConversationTurnGroup } from "@/v4/ConversationTurnGroup.js";
import {
  createLogicalUiInstancesSelector,
  getPluginUiDisclosureSnapshot,
  setPluginUiInstanceDerivation,
  subscribePluginUiDisclosure,
  type PluginUiRowPinResolver,
} from "@/plugin-ui/index.js";
import { ConversationPendingGuideList } from "@/v4/ConversationPendingGuideList.js";
import type { AssistantFeedbackHandler, UserInputEditHandler } from "@/v4/ConversationRowView.js";
import { ConversationTurnNavigator } from "@/v4/ConversationTurnNavigator.js";
import { ConversationExportButton } from "@/v4/ConversationExportButton.js";
import type { ExportableRow } from "@/lib/conversationExport.js";
import { syncConversationShareSelectionPanelLayout } from "@/v4/conversationShareSelectionPanelLayout.js";
import type { ConversationRowRenderContext } from "@/v4/conversationRowContext.js";
import {
  isSameConversationLatestTurnSummary,
  resolveConversationLatestTurnSummary,
  splitConversationTimelineLiveTail,
  withTopicPreparationUnits,
  type ConversationLatestTurnSummary,
} from "@/v4/conversationTimelineLiveTail.js";
import { armHighspeedFooterExpiryClock } from "@/highspeed/highspeedFooterExpiryClock.js";
import { resolveNextHighspeedExpiryMsInPartition } from "@/highspeed/highspeedConversationRows.js";
import { getConversationRowsPartition } from "@/v4/conversationProjectionStore.js";
import { getConversationContentWidthClassName } from "@/v4/conversationLayout.js";
import {
  createConversationTurnRenderUnitsSelector,
  type ConversationTurnRenderUnit,
} from "@/v4/conversationTurnRenderUnits.js";
import {
  CONVERSATION_TURN_NAVIGATOR_MIN_WIDTH_PX,
  createConversationTurnNavigatorQueryRowIdsSelector,
  resolveConversationTurnNavigatorActiveQueryRowId,
  resolveConversationTurnNavigatorHydrationRetryDelayMs,
  shouldHydrateConversationTurnNavigatorDirectory,
  type ConversationTurnNavigatorHydrationResult,
  type ConversationTurnNavigatorQueryPosition,
  type ConversationTurnNavigatorVirtualItem,
} from "@/v4/conversationTurnNavigatorHelpers.js";
import {
  DEFAULT_ROW_HEIGHT_ESTIMATE_PX,
  TimelineRowHeightCache,
} from "@/v4/timelineRowHeightCache.js";
import {
  readChatSessionScrollMemoryState,
  resolveChatSessionScrollRestoreTop,
  saveChatSessionScrollMemoryState,
  type ChatSessionScrollMemoryState,
} from "@/lib/chatSessionScrollMemory.js";
import type {
  ChatSearchResultHighlightRequest,
  ConversationFindMatchState,
} from "@/v4/legacyChatViewTypes.js";
import {
  anchorActionAfterContentChange,
  historyPrefetchTriggerPx,
  initialFollowing,
  prependScrollAdjustment,
  prependVirtualAnchorAdjustment,
  reconcileFollowingForContentAnchor,
  resolveFollowingAfterScroll,
  shouldAdjustVirtualizerForItemSizeChange,
  shouldShowBackToBottom,
  shouldTriggerLoadOlder,
  timelineKeyboardScrollIntent,
  timelineTouchScrollIntent,
  timelineWheelScrollIntent,
  type PrependVirtualAnchor,
  type TimelineUserScrollIntent,
} from "@/v4/timelineScrollAnchor.js";
import { useConversationTimelineFind } from "@/v4/useConversationTimelineFind.js";
import { ConversationSelectionTooltip } from "@/v4/ConversationSelectionTooltip.js";
import type {
  ConversationSelectionAppendResult,
  ConversationSelectionReference,
} from "@/lib/conversationSelectionReference.js";

// The `pendingGuides = []` in the memo component's parameters creates a new reference on every call,
// making renders that do not pass this prop bypass the stable-reference boundary; a shared read-only empty array keeps the default constant.
const EMPTY_PENDING_GUIDES: readonly QueueItem[] = [];

// Bug root cause: a virtual cell is a whole turn of long body text, and 8 turns before and after would synchronously mount a lot of off-screen Markdown on a search jump.
// Keep a two-turn scroll buffer, to avoid inflating the overscan of a small row list into dozens of screens of layout work.
const ROW_OVERSCAN = 2;
const RUNNING_WORK_DURATION_TICK_MS = 1000;
const USER_SCROLL_INTENT_TTL_MS = 1200;
const LAYOUT_SCROLL_GUARD_MS = 250;
const CONTENT_WIDTH_RESIZE_SETTLE_MS = 120;
const SCROLL_MEMORY_RESTORE_TOLERANCE_PX = 1;

function scheduleMicrotask(callback: () => void): void {
  // Some WebView/minimal DOM runtimes have no window.queueMicrotask; the scheduling capability should be injected from
  // globalThis, with a Promise microtask fallback kept, so scroll restoration is not interrupted directly in the commit phase.
  if (typeof globalThis.queueMicrotask === "function") {
    globalThis.queueMicrotask(callback);
    return;
  }
  void Promise.resolve().then(callback);
}

function isEditableScrollTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

// When the v4 timeline rewrote the scroll control, the accessible name was mistakenly made visible text, deviating from the old version's
// round down-arrow style; the icon button is rendered centrally here, so the two positioning branches do not produce a visual difference again.
function ConversationBackToBottomButton({
  className,
  label,
  onClick,
}: {
  className: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <Button
      aria-label={label}
      title={label}
      type="button"
      size="icon"
      variant="outline"
      className={cn(
        "rounded-full border-[0.5px] border-input-border bg-input bg-clip-border backdrop-blur-md shadow-(--shadow-composer-soft)",
        className,
      )}
      data-testid={TID_V4_TIMELINE_BOTTOM}
      onClick={() =>
        runUserAction({
          input: { featureId: "conversation.navigation", action: "jump_bottom", trigger: "button" },
          operation: onClick,
          completed: { resultSource: "local_commit" },
          failureStage: "timeline_scroll",
        })
      }
    >
      <ArrowDownIcon className="size-4" />
    </Button>
  );
}

interface ConversationScrollMemoryScopeSnapshot {
  key: string;
  state: ChatSessionScrollMemoryState;
}

type PendingScrollMemoryRestoreWait = "rows" | "content";

interface PendingScrollMemoryRestore extends ConversationScrollMemoryScopeSnapshot {
  rowWindowKey: string;
  waitFor: PendingScrollMemoryRestoreWait;
}

function resolvePendingScrollMemoryRestoreWait(
  state: ChatSessionScrollMemoryState | null,
  element: Pick<HTMLElement, "clientHeight" | "scrollHeight"> | null,
  hasRows: boolean,
): PendingScrollMemoryRestoreWait | null {
  if (!state || state.wasPinnedToBottom !== false) return null;
  if (!hasRows || !element) return "rows";

  const restoredTop = resolveChatSessionScrollRestoreTop(state, element);
  return restoredTop + SCROLL_MEMORY_RESTORE_TOLERANCE_PX < state.scrollTop ? "content" : null;
}

function canReleasePendingScrollMemoryRestore(
  pendingRestore: PendingScrollMemoryRestore,
  element: Pick<HTMLElement, "clientHeight" | "scrollHeight"> | null,
  rowCount: number,
  hasOlderRows: boolean,
  rowWindowKey: string,
): boolean {
  if (!element) return false;
  if (pendingRestore.waitFor === "rows" && rowCount === 0) return false;
  const restoredTop = resolveChatSessionScrollRestoreTop(pendingRestore.state, element);
  const targetIsRepresentable =
    restoredTop + SCROLL_MEMORY_RESTORE_TOLERANCE_PX >= pendingRestore.state.scrollTop;
  if (targetIsRepresentable || element.scrollHeight >= pendingRestore.state.scrollHeight) {
    return true;
  }
  // The first-frame rows of a new lease may still be a truncated tail window; as long as earlier history can still be fetched, keep the original
  // restore intent, to avoid taking a temporarily clamped scrollTop as the final reading anchor.
  return rowCount > 0 && !hasOlderRows && pendingRestore.rowWindowKey !== rowWindowKey;
}

interface ConversationScrollMemoryScopeCaptureProps {
  scopeKey: string | null;
  capture: (previousKey: string | null) => ConversationScrollMemoryScopeSnapshot | null;
  commit: (snapshot: ConversationScrollMemoryScopeSnapshot | null) => void;
}

/** React's before-mutation snapshot: at scope cleanup an ordinary layout effect has already seen the new DOM. */
class ConversationScrollMemoryScopeCapture extends Component<
  ConversationScrollMemoryScopeCaptureProps,
  unknown,
  ConversationScrollMemoryScopeSnapshot | null
> {
  getSnapshotBeforeUpdate(
    previousProps: ConversationScrollMemoryScopeCaptureProps,
  ): ConversationScrollMemoryScopeSnapshot | null {
    if (previousProps.scopeKey === this.props.scopeKey) return null;
    return this.props.capture(previousProps.scopeKey);
  }

  componentDidUpdate(
    _previousProps: ConversationScrollMemoryScopeCaptureProps,
    _previousState: unknown,
    snapshot: ConversationScrollMemoryScopeSnapshot | null,
  ): void {
    this.props.commit(snapshot);
  }

  render(): null {
    return null;
  }
}

/** A vertical replica of tanstack's default measurement: prefers the ResizeObserver entry (does not trigger synchronous layout). */
function measureRowHeight(element: Element, entry: ResizeObserverEntry | undefined): number {
  const boxSize = entry?.borderBoxSize?.[0];
  if (boxSize) {
    return Math.round(boxSize.blockSize);
  }
  return Math.round(element.getBoundingClientRect().height);
}

function getUnitHeightCacheKey(unit: ConversationTurnRenderUnit | undefined): string | undefined {
  return unit?.key;
}

export interface ConversationTimelineProps {
  rows: readonly ConversationRow[];
  /** On a narrow phone remote-control screen, the whole session flex chain may shrink to the drawer width; the desktop layout stays as is. */
  compactForRemoteControl?: boolean;
  /** The guide waiting for model-step injection in the CLI authoritative queue; it changes only the renderer placement. */
  pendingGuides?: readonly QueueItem[];
  /** Runtime memory state, given only to the current live turn and not entering the history virtual list. */
  apiRetry?: ApiRetryState | null;
  /** Total row count of the projection's total order (rows.totalCount; larger than rows.length after window truncation, used only for scrollbar estimation/diagnostics). */
  totalCount: number;
  /**
   * Session identity key (sessionId ?? "draft"). On switch, reset scroll anchoring and the measured-height cache --
   * rowId repeats across different sessions, and the measured-height cache must not cross sessions.
   */
  sessionKey: string;
  /** renderer-local scroll memory key; null for a draft, which takes no part in saving or restoring. */
  scrollMemoryKey?: string | null;
  /** Row rendering context (theme/codePreviewSettings/workspacePath); the host guarantees a stable reference. */
  rowContext: ConversationRowRenderContext;
  onFork?: (target: ConversationRowTarget) => void;
  onRetry?: (target: ConversationRowTarget) => void;
  onFeedbackChange?: AssistantFeedbackHandler;
  onEdit?: UserInputEditHandler;
  /** Earlier history can still be fetched (window first row > total-order first row). */
  canLoadOlder?: boolean;
  /** loadOlder is in flight, suppressing duplicate triggers. */
  loadingOlder?: boolean;
  /** Fetch an earlier window of history (auto-prefetched when near the top). */
  onLoadOlder?: () => Promise<void> | void;
  /** After the wide-screen question directory mounts, fill in all history of the currently valid branch in one go. */
  onLoadAllOlder?: () => Promise<ConversationTurnNavigatorHydrationResult>;
  /**
   * Invalidation generation of the question navigation directory (store turnNavigatorDirectoryRevision).
   * After a real-user query is added or removed, the terminal state must be invalidated and re-probed; the component hydration key
   * appends this revision, to avoid permanent blocking within the same logEpoch.
   */
  turnNavigatorDirectoryRevision?: number;
  /** Aligned with the old ChatView: the composer dock belongs to the same scroll viewport, sticky to the bottom of the scroll container. */
  bottomDock?: ReactNode;
  /** The shared parent container where the share selection panel lives; used to write the dock's real position into the same coordinate system. */
  selectionPanelLayoutContainerRef?: { current: HTMLElement | null };
  /**
   * Lock background scrolling.
   *
   * The share selection panel isolates only the body's pointer events with a scrim, and the scroll container is still overflow-y-auto,
   * so native scrollbar dragging and keyboard PageUp/Down can still change scrollTop, and the checked target would drift away under the panel.
   */
  backgroundScrollLocked?: boolean;
  /** Optional content when rows is empty; a formal empty session passes empty, a draft state passes a greeting. */
  emptyState?: ReactNode;
  /**
   * Persistent content inside the scroll container and above the message layer (the share-import read-only block + divider).
   *
   * It must be inside the container rather than a fixed banner, to scroll together with the live conversation; it must also render when rows is empty,
   * so it sits outside the emptyState branch.
   */
  headerSlot?: ReactNode;
  /** In the draft state, center emptyState and the same bottomDock as a whole, without remounting the composer. */
  centerEmptyStateWithDock?: boolean;
  /** Narrow screen / coarse pointer viewports keep the compact centered layout, and do not reuse the desktop draft safe spacing. */
  compactEmptyStateWithDock?: boolean;
  /**
   * Side Pane full-view floating window form: the bottom input area has no inner padding, and the input box shell is the floating window's outermost layer;
   * the input area leaves the scroll flow and sticks to the bottom of the timeline, and the scroll container (with its scrollbar) ends above the input box.
   */
  floatingComposerDock?: boolean;
  /** In the floating window form, report the measured height of the bottom input area, which the host uses to clip the collapsed state. */
  onComposerDockHeightChange?: (heightPx: number) => void;
  /**
   * In the floating window form, report the last turn's running state, running time and final answer (the same render unit),
   * for the input box placeholder "Working N seconds" and the answer bubble; called back only when the value changes.
   */
  onLatestTurnSummaryChange?: (summary: ConversationLatestTurnSummary) => void;
  conversationFindQuery?: string;
  conversationFindActiveIndex?: number;
  conversationFindNavigationRequestId?: number;
  onConversationFindMatchStateChange?: (state: ConversationFindMatchState) => void;
  searchResultHighlightRequest?: ChatSearchResultHighlightRequest | null;
  onSearchResultHighlightDone?: (requestId: number) => void;
  sessionPhase?: SessionPhase;
  /** A one-time "scroll to bottom" action the host can call; it holds no conversation or cross-renderer state. */
  scrollToBottomActionRef?: { current: (() => void) | null };
  /** A one-time query locate action the host can call; it does not change the share panel view. */
  scrollToQueryActionRef?: {
    current: ((target: { unitIndex: number; rowId: number }) => void) | null;
  };
  selectionActions?: {
    enabled: boolean;
    sideActionDisabled?: boolean;
    /** "Comment" is offered only when the current session's CLI declares conversationQuoteComment. */
    commentEnabled?: boolean;
    /** The workspaceKey of the main composer's quote scope; when provided, the body draws comment number markers. */
    annotationWorkspaceKey?: string;
    onAddToCurrentTask: (
      reference: ConversationSelectionReference,
    ) => ConversationSelectionAppendResult | undefined;
    /** When not provided, "Ask in side conversation" is not shown (the side conversation's own timeline). */
    onAskInSideChat?: (reference: ConversationSelectionReference) => void;
  };
  /** During range editing, the left rail is used exclusively by the share selection panel. */
  hideTurnNavigator?: boolean;
}

/**
 * Virtual scrolling timeline: dynamic height measurement (ResizeObserver-driven remeasure) + bottom anchoring +
 * "back to bottom". The scroll position / follow state / measured-height cache are all component instance state -- multiple panes (same session or
 * different sessions) are each independent and do not interfere; the data subscription is shared via the sessionDataLayer lease.
 *
 * React performance: rows change at high frequency (streaming delta), and all scroll-related callbacks read the latest value via refs,
 * keeping stable references; the follow state is stored in a ref (per-frame changes trigger no render), and only the visibility of "back to bottom" goes through state.
 */
function ConversationTimelineImpl({
  rows,
  compactForRemoteControl = false,
  pendingGuides = EMPTY_PENDING_GUIDES,
  apiRetry = null,
  totalCount,
  sessionKey,
  scrollMemoryKey = null,
  rowContext,
  onFork,
  onRetry,
  onFeedbackChange,
  onEdit,
  canLoadOlder = false,
  loadingOlder = false,
  onLoadOlder,
  onLoadAllOlder,
  turnNavigatorDirectoryRevision = 0,
  bottomDock,
  selectionPanelLayoutContainerRef,
  backgroundScrollLocked = false,
  emptyState,
  headerSlot,
  centerEmptyStateWithDock = false,
  compactEmptyStateWithDock = false,
  floatingComposerDock = false,
  onComposerDockHeightChange,
  onLatestTurnSummaryChange,
  conversationFindQuery = "",
  conversationFindActiveIndex = -1,
  conversationFindNavigationRequestId = 0,
  onConversationFindMatchStateChange,
  searchResultHighlightRequest,
  onSearchResultHighlightDone,
  sessionPhase,
  scrollToBottomActionRef,
  scrollToQueryActionRef,
  selectionActions,
  hideTurnNavigator = false,
}: ConversationTimelineProps) {
  const { intl } = useSparkIntl();
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerSlotRef = useRef<HTMLDivElement>(null);
  // The headerSlot height takes part in the virtual window conversion (scrollMargin), and must follow content and width changes in real time,
  // otherwise the virtual rows would be offset as a whole after the read-only block finishes loading or the window widens and wraps.
  //
  // The dependency must be "whether there is a slot" rather than headerSlot itself: the latter is a ReactNode, and the host passes inline JSX,
  // a new object on every render, which would make the ResizeObserver rebuild on every frame during streaming output.
  const hasHeaderSlot = Boolean(headerSlot);
  const [headerSlotHeight, setHeaderSlotHeight] = useState(0);
  useEffect(() => {
    const element = headerSlotRef.current;
    if (!element) {
      setHeaderSlotHeight(0);
      return;
    }
    const sync = () => {
      const next = element.getBoundingClientRect().height;
      setHeaderSlotHeight((current) => (Math.abs(current - next) < 0.5 ? current : next));
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasHeaderSlot]);
  const [liveNowMs, setLiveNowMs] = useState(() => Date.now());
  // "Frozen history + tail turn" partition (spec: docs/ui/chat-virtual-scroll.md "Per-frame derivation cost"):
  // the derivations below all cache the history segment by the history reference, and a streaming frame computes only the tail turn.
  const rowsPartition = getConversationRowsPartition(rows);
  // Plugin card display model -- same-resource replacement + auto-expand for the last three turns + manual pinning; the derived result is published for the cards to read themselves.
  const selectPluginUiDerivation = useMemo(() => createLogicalUiInstancesSelector(), []);
  const pluginUiDerivation = useMemo(
    () => selectPluginUiDerivation(rows, rowsPartition),
    [rows, rowsPartition, selectPluginUiDerivation],
  );
  useEffect(() => {
    setPluginUiInstanceDerivation(sessionKey, pluginUiDerivation);
  }, [pluginUiDerivation, sessionKey]);
  const pluginUiPins = useSyncExternalStore(
    subscribePluginUiDisclosure,
    () => getPluginUiDisclosureSnapshot(sessionKey),
    () => getPluginUiDisclosureSnapshot(sessionKey),
  );
  const pluginUiPinResolver = useMemo<PluginUiRowPinResolver>(
    () => (toolCallId) => ({
      disposition: pluginUiDerivation.byToolCallId[toolCallId],
      manualPinned: pluginUiPins.get(toolCallId),
    }),
    [pluginUiDerivation, pluginUiPins],
  );
  const selectRenderUnits = useMemo(() => createConversationTurnRenderUnitsSelector(), []);
  const topicPreparations = useBotTopicPreparations();
  const renderUnits = useMemo(
    () =>
      withTopicPreparationUnits(
        selectRenderUnits(rowsPartition, {
          nowMs: liveNowMs,
          sessionPhase,
          pluginUiPinResolver,
        }),
        rows,
        topicPreparations,
      ),
    [
      liveNowMs,
      pluginUiPinResolver,
      rows,
      rowsPartition,
      sessionPhase,
      topicPreparations,
      selectRenderUnits,
    ],
  );
  const renderUnitCount = renderUnits.history.length + renderUnits.tail.length;
  const { virtualizedUnits, liveUnit, liveUnitIndex } = useMemo(
    () => splitConversationTimelineLiveTail(renderUnits),
    [renderUnits],
  );
  const historyHasRunningUnit = useMemo(
    () => renderUnits.history.some((unit) => unit.isRunning),
    [renderUnits.history],
  );
  const hasRunningUnit = historyHasRunningUnit || renderUnits.tail.some((unit) => unit.isRunning);
  const latestTurnSummary = useMemo(
    () =>
      resolveConversationLatestTurnSummary(
        renderUnits.tail.length > 0 ? renderUnits.tail : renderUnits.history,
      ),
    [renderUnits],
  );
  // The callback changes with the session owner; a changed callback must be reported again, and must not be skipped because the value is the same.
  const reportedLatestTurnSummaryRef = useRef<{
    callback: (summary: ConversationLatestTurnSummary) => void;
    summary: ConversationLatestTurnSummary;
  } | null>(null);
  useEffect(() => {
    if (!onLatestTurnSummaryChange) {
      reportedLatestTurnSummaryRef.current = null;
      return;
    }
    const reported = reportedLatestTurnSummaryRef.current;
    if (
      reported?.callback === onLatestTurnSummaryChange &&
      isSameConversationLatestTurnSummary(reported.summary, latestTurnSummary)
    ) {
      return;
    }
    reportedLatestTurnSummaryRef.current = {
      callback: onLatestTurnSummaryChange,
      summary: latestTurnSummary,
    };
    onLatestTurnSummaryChange(latestTurnSummary);
  }, [latestTurnSummary, onLatestTurnSummaryChange]);
  const nextHighspeedExpiryMs = useMemo(
    () => resolveNextHighspeedExpiryMsInPartition(rowsPartition, liveNowMs),
    [liveNowMs, rowsPartition],
  );
  const selectTurnNavigatorQueryRowIds = useMemo(
    () => createConversationTurnNavigatorQueryRowIdsSelector(),
    [],
  );
  // Collect directory members by partition: a streaming frame looks only at the tail turn, and when members are unchanged keep the same Set (anchor registration is invalidated by its identity).
  const turnNavigatorQueryRowIds = useMemo(
    () => selectTurnNavigatorQueryRowIds(renderUnits),
    [renderUnits, selectTurnNavigatorQueryRowIds],
  );
  const turnNavigatorQueryRowIdsRef = useRef(turnNavigatorQueryRowIds);
  turnNavigatorQueryRowIdsRef.current = turnNavigatorQueryRowIds;
  const centeredEmptyLayout = centerEmptyStateWithDock && renderUnitCount === 0;
  const responsiveCenteredEmptyLayout = centeredEmptyLayout && !compactEmptyStateWithDock;
  // High-frequency values are read by stable callbacks via refs (not in the dependency array).
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const renderUnitCountRef = useRef(renderUnitCount);
  renderUnitCountRef.current = renderUnitCount;
  const virtualizedUnitsRef = useRef(virtualizedUnits);
  virtualizedUnitsRef.current = virtualizedUnits;
  const liveTailRef = useRef<HTMLDivElement>(null);
  const virtualHistoryRef = useRef<HTMLDivElement>(null);
  const stableContentWidthRef = useRef<number | null>(null);
  const contentWidthResizeActiveRef = useRef(false);
  const contentWidthResizeSettleTimerRef = useRef<number | null>(null);
  const committingMeasuredLayoutRef = useRef(false);
  const contentMeasurementPendingRef = useRef(false);
  const isContentWidthChanging = useCallback(() => {
    const currentContentWidth = virtualHistoryRef.current?.clientWidth ?? null;
    const stableContentWidth = stableContentWidthRef.current;
    return (
      committingMeasuredLayoutRef.current ||
      contentWidthResizeActiveRef.current ||
      (currentContentWidth !== null &&
        stableContentWidth !== null &&
        currentContentWidth !== stableContentWidth)
    );
  }, []);
  // loadOlder-related values are read via refs, keeping handleScroll a stable reference.
  const loadOlderRef = useRef({ canLoadOlder, loadingOlder, onLoadOlder });
  loadOlderRef.current = { canLoadOlder, loadingOlder, onLoadOlder };
  const followingRef = useRef(initialFollowing());
  const programmaticScrollFrameRef = useRef<number | null>(null);
  const userScrollIntentRef = useRef<{
    intent: TimelineUserScrollIntent;
    observedAt: number;
  }>({ intent: "none", observedAt: 0 });
  const touchClientYRef = useRef<number | null>(null);
  const scrollbarPointerIdRef = useRef<number | null>(null);
  const layoutScrollGuardUntilRef = useRef(0);
  const userAdjustedScrollSinceRestoreRef = useRef(false);
  const suppressVirtualizerAdjustmentDuringRestoreRef = useRef(false);
  const latestScrollMemoryStateRef = useRef<{
    key: string;
    state: ChatSessionScrollMemoryState;
  } | null>(null);
  const pendingDetachedScrollRestoreRef = useRef<PendingScrollMemoryRestore | null>(null);
  // The component's "accounted" scrollTop -- the value read by a scroll event or the component's own
  // read-back value after a programmatic write (stick to bottom / prepend shift). The stick-to-bottom effect uses it to reconcile unobserved scrolls
  // (a scroll has happened but the scroll event has not been dispatched), to prevent a stale following=true from dragging a user/test scroll-up back to the bottom.
  const lastObservedScrollTopRef = useRef(0);
  // Prepend anchoring baseline (the previous commit's first row / total height), see the reconciliation effect below.
  const prependAnchorRef = useRef<{
    firstRowId: number | null;
    totalSize: number;
  }>({ firstRowId: null, totalSize: 0 });
  const pendingPrependVirtualAnchorRef = useRef<PrependVirtualAnchor | null>(null);
  const heightCacheRef = useRef<TimelineRowHeightCache | null>(null);
  if (heightCacheRef.current === null) {
    heightCacheRef.current = new TimelineRowHeightCache();
  }
  const [backToBottomVisible, setBackToBottomVisible] = useState(false);
  const [turnNavigatorActiveQueryRowId, setTurnNavigatorActiveQueryRowId] = useState<number>();
  const [turnNavigatorContainerWide, setTurnNavigatorContainerWide] = useState(false);
  const turnNavigatorEnabled =
    !hideTurnNavigator && turnNavigatorContainerWide && turnNavigatorQueryRowIds.size >= 2;
  const turnNavigatorEnabledRef = useRef(turnNavigatorEnabled);
  turnNavigatorEnabledRef.current = turnNavigatorEnabled;
  const turnNavigatorAnchorsRef = useRef<{
    root: HTMLDivElement;
    mountedKey: string;
    queryIds: ReadonlySet<number>;
    elements: HTMLElement[];
  } | null>(null);
  const turnNavigatorJumpFrameRef = useRef<number | null>(null);
  const turnNavigatorHydrationAttemptRef = useRef<{
    attemptCount: number;
    key: string | null;
    retryTimer: number | null;
    status: "idle" | "in-flight" | "waiting" | "terminal";
  }>({ attemptCount: 0, key: null, retryTimer: null, status: "idle" });
  const [turnNavigatorHydrationRetryRevision, setTurnNavigatorHydrationRetryRevision] = useState(0);
  const timelineRootRef = useRef<HTMLDivElement>(null);
  const composerDockRef = useRef<HTMLDivElement>(null);
  const shareSelectionPanelLayoutRef = useRef<{
    centerYPx: number;
    maxHeightPx: number;
  } | null>(null);
  const contentWidthClassName = getConversationContentWidthClassName({
    centeredEmptyLayout,
  });

  const syncShareSelectionPanelLayout = useCallback(() => {
    if (!backgroundScrollLocked) return;
    const container = selectionPanelLayoutContainerRef?.current;
    const dock = composerDockRef.current;
    if (!container || !dock) return;

    // The selection panel is a sibling node of SessionPane, so the CSS variables cannot be written on the Timeline
    // itself, otherwise the panel cannot get the dock's real boundary; write them uniformly to the shared parent container for both to use.
    const layout = syncConversationShareSelectionPanelLayout(container, dock);
    const previous = shareSelectionPanelLayoutRef.current;
    if (previous?.centerYPx === layout.centerYPx && previous.maxHeightPx === layout.maxHeightPx) {
      return;
    }
    shareSelectionPanelLayoutRef.current = layout;
  }, [backgroundScrollLocked, selectionPanelLayoutContainerRef]);

  useLayoutEffect(() => {
    if (!backgroundScrollLocked) return;
    const container = selectionPanelLayoutContainerRef?.current;
    const dock = composerDockRef.current;
    if (!container || !dock) return;

    syncShareSelectionPanelLayout();
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(syncShareSelectionPanelLayout);
      resizeObserver.observe(container);
      resizeObserver.observe(timelineRootRef.current ?? container);
      if (scrollRef.current) resizeObserver.observe(scrollRef.current);
      resizeObserver.observe(dock);
    }

    // In some Electron flex layouts, ResizeObserver may fire later than the window size change callback,
    // so a window resize also always triggers one geometry sync, ensuring the panel grows/shrinks with the window.
    window.addEventListener("resize", syncShareSelectionPanelLayout);
    return () => {
      window.removeEventListener("resize", syncShareSelectionPanelLayout);
      resizeObserver?.disconnect();
    };
  }, [backgroundScrollLocked, selectionPanelLayoutContainerRef, syncShareSelectionPanelLayout]);

  const hasBottomDock = Boolean(bottomDock);
  useLayoutEffect(() => {
    // The full-view floating window's collapsed state shows only the bottom input area: the dock itself measures and reports the height (it changes as a permission / Q&A card
    // replaces the input box), and the host does not guess the internal structure of SessionPane.
    const dock = composerDockRef.current;
    if (!onComposerDockHeightChange || !dock || !hasBottomDock) return;
    const report = () => onComposerDockHeightChange(dock.getBoundingClientRect().height);
    report();
    if (typeof ResizeObserver === "undefined") return;
    const resizeObserver = new ResizeObserver(report);
    resizeObserver.observe(dock);
    return () => resizeObserver.disconnect();
  }, [hasBottomDock, onComposerDockHeightChange]);

  useEffect(() => {
    if (!hasRunningUnit) {
      return;
    }

    // The running assistant work status copy must show "Working N seconds" and advance over time;
    // the completed-state duration is fixed by protocol fact, and the builder rejects using this UI clock for an ended turn.
    setLiveNowMs(Date.now());
    const timer = window.setInterval(() => {
      setLiveNowMs(Date.now());
    }, RUNNING_WORK_DURATION_TICK_MS);

    return () => window.clearInterval(timer);
  }, [hasRunningUnit]);

  useEffect(() => {
    if (nextHighspeedExpiryMs === undefined) return;

    // Bug root cause: after a session completes the work clock stops; if the Highspeed card expires later, the footer does not appear by itself.
    // Subscribe separately to the nearest card expiry boundary, to avoid continuously refreshing the whole history list just to wait for a countdown.
    // spec §9.3: the expiry wake is based on the renderer's setTimeout, which Chromium freezes when the window is hidden/occluded;
    // the helper additionally listens for the window becoming visible/gaining focus and immediately catches up liveNowMs, so the footer can appear without the user sending another
    // message. This is split from SessionPane's highspeedAutoShareClock window wake compensation: that one refreshes the completed-state data of the share
    // entry / view button, and this one refreshes the show/hide clock of the group-tail footer.
    return armHighspeedFooterExpiryClock(nextHighspeedExpiryMs, () => setLiveNowMs(Date.now()));
  }, [nextHighspeedExpiryMs]);

  useLayoutEffect(() => {
    const element = timelineRootRef.current;
    if (!element) return;

    // After the rail is hidden by a CSS container query, the full history backfill lost the same width
    // eligibility boundary, and phone remote control and narrow split screens would also request all rows. Here only the read-only pagination eligibility is synced;
    // the rail's show/hide, placeholder and transition are still decided entirely by CSS, and composer geometry measurement is not restored.
    const commitWidth = (width: number) => {
      // Only the eligibility is decided here, and every pixel of a window drag is not propagated to the directory.
      setTurnNavigatorContainerWide(width >= CONVERSATION_TURN_NAVIGATOR_MIN_WIDTH_PX);
    };
    const readWidth = () => commitWidth(element.clientWidth);
    readWidth();

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        const borderBox = entry?.borderBoxSize?.[0];
        commitWidth(borderBox?.inlineSize ?? entry?.contentRect.width ?? element.clientWidth);
      });
      observer.observe(element);
      return () => observer.disconnect();
    }

    window.addEventListener("resize", readWidth);
    return () => window.removeEventListener("resize", readWidth);
  }, []);

  useEffect(() => {
    if (
      hideTurnNavigator ||
      !shouldHydrateConversationTurnNavigatorDirectory({
        canLoadOlder,
        containerWidthPx: turnNavigatorContainerWide ? CONVERSATION_TURN_NAVIGATOR_MIN_WIDTH_PX : 0,
        hasLoadHandler: Boolean(onLoadAllOlder),
        loadingOlder,
      })
    ) {
      return;
    }
    // The terminal key must stay in sync with the store's turnNavigatorDirectoryRevision.
    // With only sessionKey + logEpoch, adding or removing a real-user query does not change the epoch,
    // the component-level terminal blocks permanently, and even if the store invalidates the cache it cannot probe again.
    const hydrationKey = `${sessionKey}:${rowContext.logEpoch ?? "unknown"}:${turnNavigatorDirectoryRevision}`;
    const attempt = turnNavigatorHydrationAttemptRef.current;
    if (attempt.key !== hydrationKey) {
      if (attempt.retryTimer !== null) window.clearTimeout(attempt.retryTimer);
      Object.assign(attempt, {
        attemptCount: 0,
        key: hydrationKey,
        retryTimer: null,
        status: "idle" as const,
      });
    }
    if (attempt.status !== "idle" || !onLoadAllOlder) return;
    attempt.status = "in-flight";
    logger.debug("[v4-turn-navigator] The outline request is filling in the full history", {
      attempt: attempt.attemptCount + 1,
      loadedRows: rows.length,
      sessionKey,
      totalRows: totalCount,
    });
    void onLoadAllOlder().then((result) => {
      if (attempt.key !== hydrationKey) return;
      if (result.status === "hydrated" || result.status === "not-enough-queries") {
        attempt.status = "terminal";
        return;
      }
      if (result.status === "stale") {
        attempt.status = "idle";
        return;
      }
      attempt.attemptCount += 1;
      const retryDelayMs = resolveConversationTurnNavigatorHydrationRetryDelayMs(
        attempt.attemptCount,
      );
      if (retryDelayMs === null) {
        attempt.status = "terminal";
        return;
      }
      attempt.status = "waiting";
      attempt.retryTimer = window.setTimeout(() => {
        if (attempt.key !== hydrationKey) return;
        attempt.retryTimer = null;
        attempt.status = "idle";
        setTurnNavigatorHydrationRetryRevision((revision) => revision + 1);
      }, retryDelayMs);
    });
  }, [
    canLoadOlder,
    loadingOlder,
    onLoadAllOlder,
    rowContext.logEpoch,
    rows,
    sessionKey,
    totalCount,
    turnNavigatorContainerWide,
    hideTurnNavigator,
    turnNavigatorDirectoryRevision,
    turnNavigatorHydrationRetryRevision,
  ]);

  useEffect(
    () => () => {
      const timer = turnNavigatorHydrationAttemptRef.current.retryTimer;
      if (timer !== null) window.clearTimeout(timer);
    },
    [],
  );

  const getScrollElement = useCallback(() => scrollRef.current, []);
  const getItemKey = useCallback(
    (index: number) => virtualizedUnitsRef.current[index]?.key ?? index,
    [],
  );
  // Measured-height cache fallback: when a row unmounts and remounts (even when the virtualizer is rebuilt), use the last real measurement instead of a fixed estimate.
  const estimateSize = useCallback(
    (index: number) =>
      heightCacheRef.current?.estimate(
        getUnitHeightCacheKey(virtualizedUnitsRef.current[index]),
        // One virtual cell is a whole turn; an unknown long turn estimated at a small row's 72px would mount more than ten turns of body on the first screen.
        // Use one screen as a conservative budget; the actual size is still decided by the cache and ResizeObserver.
        scrollRef.current?.clientHeight || DEFAULT_ROW_HEIGHT_ESTIMATE_PX,
      ) ?? DEFAULT_ROW_HEIGHT_ESTIMATE_PX,
    [],
  );
  // Dynamic height measurement: the virtualizer attaches a ResizeObserver to elements in the window, and a streaming row growing taller calls back here;
  // the real height is also written into the stable turnId cache.
  const measureElement = useCallback((element: Element, entry: ResizeObserverEntry | undefined) => {
    const height = measureRowHeight(element, entry);
    const indexAttr = element.getAttribute("data-index");
    const unit = indexAttr === null ? undefined : virtualizedUnitsRef.current[Number(indexAttr)];
    const cacheKey = getUnitHeightCacheKey(unit);
    if (cacheKey !== undefined) {
      heightCacheRef.current?.set(cacheKey, height);
    }
    return height;
  }, []);

  const [measuredLayoutRevision, commitMeasuredLayout] = useState(0);
  const virtualizer = useVirtualizer({
    count: virtualizedUnits.length,
    getScrollElement,
    estimateSize,
    overscan: ROW_OVERSCAN,
    getItemKey,
    measureElement,
    // The headerSlot (the share-import read-only block) is in the same scroll container as the virtual list,
    // and has considerable height. Without telling it this offset, the virtual window would index items directly by scrollTop,
    // the render window would be offset as a whole by one header height, and the area the user scrolled to would be blank.
    scrollMargin: headerSlotHeight,
  });
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item) => {
    return shouldAdjustVirtualizerForItemSizeChange({
      // A prepend batch is compensated uniformly by the prepend anchor below; compensating again per row measurement would push the reading position to the bottom.
      suppressAdjustment:
        suppressVirtualizerAdjustmentDuringRestoreRef.current ||
        (contentMeasurementPendingRef.current &&
          prependAnchorRef.current.firstRowId !== null &&
          (rowsRef.current[0]?.rowId ?? Infinity) < prependAnchorRef.current.firstRowId),
      following: followingRef.current,
      contentWidthChanging: isContentWidthChanging(),
      itemEnd: item.end,
      // The item coordinates of RO in the same batch have not been recomputed, while the native scrollTop already includes the previous row's compensation; mixing them would judge the rows after the target
      // as above the viewport too. Compare the offsets of the virtualizer's same measurement batch, and then account for the native scroll.
      scrollTop: virtualizer.scrollOffset ?? scrollRef.current?.scrollTop ?? 0,
    });
  };
  const virtualRows = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  // The virtualizer's cache may be ahead of the React DOM update; judge whether a sync barrier is needed only from the geometry of the most recent commit.
  const committedVirtualLayoutRef = useRef(new Map<number, { start: number; size: number }>());
  useLayoutEffect(() => {
    committedVirtualLayoutRef.current = new Map(
      virtualRows.map((row) => [row.index, { start: row.start, size: row.size }]),
    );
  }, [virtualRows]);
  const turnNavigatorVirtualItems: ConversationTurnNavigatorVirtualItem[] = useMemo(() => {
    const historyItems = virtualRows.map((row) => ({
      index: row.index,
      size: row.size,
      start: row.start,
    }));
    if (liveUnitIndex === null) return historyItems;
    return [
      ...historyItems,
      {
        index: liveUnitIndex,
        start: totalSize,
        // The live tail does not take part in the virtualizer's height measurement; covering the remaining scroll area is enough for the directory to determine the current turn.
        size: Number.MAX_SAFE_INTEGER - totalSize,
      },
    ];
  }, [liveUnitIndex, totalSize, virtualRows]);
  const mountedRowsKey = useMemo(
    () =>
      [
        measuredLayoutRevision,
        ...virtualRows.map((row) => `${row.key}:${row.start}:${row.size}`),
        ...(liveUnit === null ? [] : [String(liveUnit.key)]),
      ].join(":"),
    [liveUnit, measuredLayoutRevision, virtualRows],
  );
  const mountedRowsKeyRef = useRef(mountedRowsKey);
  mountedRowsKeyRef.current = mountedRowsKey;

  const markProgrammaticScroll = useCallback(() => {
    if (programmaticScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(programmaticScrollFrameRef.current);
    }
    programmaticScrollFrameRef.current = window.requestAnimationFrame(() => {
      programmaticScrollFrameRef.current = null;
    });
  }, []);

  const commitFollowing = useCallback((following: boolean) => {
    if (followingRef.current === following) return;
    followingRef.current = following;
    setBackToBottomVisible(shouldShowBackToBottom(following, renderUnitCountRef.current));
  }, []);

  const clearUserScrollIntent = useCallback(() => {
    userScrollIntentRef.current = { intent: "none", observedAt: 0 };
    touchClientYRef.current = null;
    scrollbarPointerIdRef.current = null;
  }, []);

  const getActiveUserScrollIntent = useCallback((): TimelineUserScrollIntent => {
    const current = userScrollIntentRef.current;
    const interactionActive =
      touchClientYRef.current !== null || scrollbarPointerIdRef.current !== null;
    if (interactionActive) {
      return current.intent === "none" ? "unknown" : current.intent;
    }
    return Date.now() - current.observedAt <= USER_SCROLL_INTENT_TTL_MS ? current.intent : "none";
  }, []);

  const markLayoutScrollGuard = useCallback(() => {
    layoutScrollGuardUntilRef.current = Date.now() + LAYOUT_SCROLL_GUARD_MS;
  }, []);

  const markUserScrollIntent = useCallback(
    (intent: TimelineUserScrollIntent) => {
      if (intent === "none") return;
      userScrollIntentRef.current = { intent, observedAt: Date.now() };
      const element = scrollRef.current;
      // running -> terminal folds the work history and triggers measurement.
      // A scroll up must take the scroll ownership before the scroll event, otherwise the terminal-state
      // layout effect would use a stale following=true to drag the user back to the bottom.
      if (intent === "awayFromBottom" && element && element.scrollHeight > element.clientHeight) {
        commitFollowing(false);
      }
    },
    [commitFollowing],
  );

  const handleWheelCapture = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      markUserScrollIntent(timelineWheelScrollIntent(event.deltaY));
    },
    [markUserScrollIntent],
  );

  const handleTouchStartCapture = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    touchClientYRef.current = event.touches[0]?.clientY ?? null;
  }, []);

  const handleTouchMoveCapture = useCallback(
    (event: ReactTouchEvent<HTMLDivElement>) => {
      const nextClientY = event.touches[0]?.clientY;
      const previousClientY = touchClientYRef.current;
      if (nextClientY === undefined || previousClientY === null) return;
      markUserScrollIntent(timelineTouchScrollIntent(previousClientY, nextClientY));
      touchClientYRef.current = nextClientY;
    },
    [markUserScrollIntent],
  );

  const handleTouchEndCapture = useCallback(() => {
    touchClientYRef.current = null;
  }, []);

  const handleKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      markUserScrollIntent(
        timelineKeyboardScrollIntent({
          key: event.key,
          shiftKey: event.shiftKey,
          editableTarget: isEditableScrollTarget(event.target),
        }),
      );
    },
    [markUserScrollIntent],
  );

  const handlePointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      // A click in the content area (especially the composer send) is not scroll intent; only when the scrollbar / blank area hits
      // the scroll container itself is an unknown direction registered, and the real scroll landing point then decides.
      if (event.target !== event.currentTarget) return;
      scrollbarPointerIdRef.current = event.pointerId;
      markUserScrollIntent("unknown");
    },
    [markUserScrollIntent],
  );

  const handlePointerEndCapture = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (scrollbarPointerIdRef.current === event.pointerId) {
      scrollbarPointerIdRef.current = null;
    }
  }, []);

  useLayoutEffect(() => {
    // Fix reason: in the floating window expanded state the input area was a sticky layer inside the scroll container, and the scrollbar extended behind the input box.
    // In the floating window form the input area is changed to stick to the bottom relative to the timeline root node (the same DOM, not remounted), and the scroll container's bottom edge yields the input area's height.
    const root = timelineRootRef.current;
    const dock = composerDockRef.current;
    if (!floatingComposerDock || !root || !dock) return;
    const sync = () =>
      root.style.setProperty(
        "--v4-floating-composer-dock-height",
        `${dock.getBoundingClientRect().height}px`,
      );
    sync();
    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    resizeObserver?.observe(dock);
    return () => {
      resizeObserver?.disconnect();
      root.style.removeProperty("--v4-floating-composer-dock-height");
    };
  }, [floatingComposerDock, hasBottomDock]);

  const syncTurnNavigatorViewport = useCallback((element: HTMLDivElement) => {
    if (!turnNavigatorEnabledRef.current) {
      turnNavigatorAnchorsRef.current = null;
      return;
    }
    let anchors = turnNavigatorAnchorsRef.current;
    if (
      !anchors ||
      anchors.root !== element ||
      anchors.mountedKey !== mountedRowsKeyRef.current ||
      anchors.queryIds !== turnNavigatorQueryRowIdsRef.current ||
      anchors.elements.some((anchor) => !anchor.isConnected)
    ) {
      anchors = {
        root: element,
        mountedKey: mountedRowsKeyRef.current,
        queryIds: turnNavigatorQueryRowIdsRef.current,
        elements: Array.from(element.querySelectorAll<HTMLElement>("[data-row-id]")).filter((row) =>
          turnNavigatorQueryRowIdsRef.current.has(Number(row.dataset.rowId)),
        ),
      };
      turnNavigatorAnchorsRef.current = anchors;
    }
    const viewportRect = element.getBoundingClientRect();
    const queryPositions: ConversationTurnNavigatorQueryPosition[] = [];
    // Register nodes when the virtual window / directory members change; scrolling reuses the nodes but reads live geometry; expansion and streaming measurement do not go stale.
    for (const rowElement of anchors.elements) {
      const rowId = Number(rowElement.dataset.rowId);
      const rowRect = rowElement.getBoundingClientRect();
      const start = element.scrollTop + rowRect.top - viewportRect.top;
      queryPositions.push({ rowId, start, end: start + rowRect.height });
    }
    // Publish only semantic changes. Pixel scrolling is already held by the virtualizer and must not drive the whole timeline's state again.
    const activeQueryRowId = resolveConversationTurnNavigatorActiveQueryRowId({
      positions: queryPositions,
      scrollOffsetPx: element.scrollTop,
      viewportHeightPx: element.clientHeight,
    });
    setTurnNavigatorActiveQueryRowId(activeQueryRowId);
  }, []);

  const buildCurrentScrollMemoryState = useCallback(
    (element: HTMLDivElement): ChatSessionScrollMemoryState => {
      const metrics = {
        scrollTop: element.scrollTop,
        viewportHeight: element.clientHeight,
        contentHeight: element.scrollHeight,
      };
      const wasPinnedToBottom = reconcileFollowingForContentAnchor({
        following: followingRef.current,
        metrics,
        lastObservedScrollTop: lastObservedScrollTopRef.current,
      });
      return {
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        wasPinnedToBottom,
        updatedAt: Date.now(),
      };
    },
    [],
  );

  const cacheCurrentScrollMemoryState = useCallback(
    (element: HTMLDivElement): ChatSessionScrollMemoryState => {
      const state = buildCurrentScrollMemoryState(element);
      if (scrollMemoryKey) {
        latestScrollMemoryStateRef.current = { key: scrollMemoryKey, state };
      }
      return state;
    },
    [buildCurrentScrollMemoryState, scrollMemoryKey],
  );

  const notifyScrollObserversAfterCommit = useCallback((element: HTMLDivElement) => {
    scheduleMicrotask(() => {
      if (scrollRef.current !== element) return;
      element.dispatchEvent(new Event("scroll"));
    });
  }, []);

  const captureScrollMemoryBeforeScopeMutation = useCallback(
    (previousKey: string | null): ConversationScrollMemoryScopeSnapshot | null => {
      const pendingRestore = pendingDetachedScrollRestoreRef.current;
      if (pendingRestore?.key === previousKey) {
        // When the session data has not arrived, the DOM can only read a clamped scrollTop=0; at this point switching
        // the task must not overwrite the original memory with an empty timeline, and the detached restore intent that has not landed yet must be kept.
        return pendingRestore;
      }
      const element = scrollRef.current;
      if (!previousKey || !element) return null;
      return {
        key: previousKey,
        state: buildCurrentScrollMemoryState(element),
      };
    },
    [buildCurrentScrollMemoryState],
  );

  const commitCapturedScrollMemory = useCallback(
    (snapshot: ConversationScrollMemoryScopeSnapshot | null) => {
      if (!snapshot) return;
      latestScrollMemoryStateRef.current = snapshot;
      saveChatSessionScrollMemoryState(snapshot.key, snapshot.state);
    },
    [],
  );

  // Sticking to the bottom must be instant (scrollTop assignment): the intermediate frames of smooth would be misread by the scroll judgment as "away from the bottom".
  const scrollToBottom = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    markProgrammaticScroll();
    // Draft safe centering allows content to overflow downward at low heights; if the real session's stick-to-bottom were reused,
    // the top safe margin would be scrolled away. A draft always shows the top, while a real session keeps sticking to the bottom.
    element.scrollTop = responsiveCenteredEmptyLayout ? 0 : element.scrollHeight;
    // Read back the clamped landing point and account for it (the browser clamps an assignment to the maximum scrollable distance).
    lastObservedScrollTopRef.current = element.scrollTop;
    syncTurnNavigatorViewport(element);
    userAdjustedScrollSinceRestoreRef.current = false;
    cacheCurrentScrollMemoryState(element);
    notifyScrollObserversAfterCommit(element);
  }, [
    cacheCurrentScrollMemoryState,
    responsiveCenteredEmptyLayout,
    markProgrammaticScroll,
    notifyScrollObserversAfterCommit,
    syncTurnNavigatorViewport,
  ]);

  useLayoutEffect(() => {
    const contentColumn = virtualHistoryRef.current;
    if (!contentColumn || typeof ResizeObserver === "undefined") return;

    stableContentWidthRef.current = contentColumn.clientWidth;
    let observedViewportHeight = scrollRef.current?.clientHeight ?? 0;
    let observeContentFrame: number | null = null;
    let disposed = false;
    const observer = new ResizeObserver(() => {
      const nextWidth = contentColumn.clientWidth;
      const element = scrollRef.current;
      if (!element) return;
      const viewportHeightChanged = observedViewportHeight !== element.clientHeight;
      observedViewportHeight = element.clientHeight;
      if (nextWidth === stableContentWidthRef.current && !viewportHeightChanged) return;
      markLayoutScrollGuard();
      commitFollowing(
        reconcileFollowingForContentAnchor({
          following: followingRef.current,
          metrics: {
            scrollTop: element.scrollTop,
            viewportHeight: element.clientHeight,
            contentHeight: element.scrollHeight,
          },
          lastObservedScrollTop: lastObservedScrollTopRef.current,
          userScrollIntent: getActiveUserScrollIntent(),
        }),
      );
      if (followingRef.current) {
        if (contentWidthResizeSettleTimerRef.current !== null) {
          window.clearTimeout(contentWidthResizeSettleTimerRef.current);
          contentWidthResizeSettleTimerRef.current = null;
        }
        // This batch commits layout and stick-to-bottom together, during which other content effects must not stick to the bottom by an intermediate height.
        observer.unobserve(contentColumn);
        committingMeasuredLayoutRef.current = true;
        try {
          // The virtualizer's ResizeObserver commits React asynchronously by default; sticking to the bottom first would use the old placeholder height,
          // and jump again after the next frame's measurement commits. Batch-measure and commit synchronously only inside the observer, to avoid catching up across frames.
          const measurements = Array.from(
            contentColumn.querySelectorAll(":scope > [data-index]"),
            (node) => ({
              index: Number(node.getAttribute("data-index")),
              height: measureElement(node, undefined),
            }),
          );
          const committed = committedVirtualLayoutRef.current;
          const changed = measurements.filter(
            (item) => committed.get(item.index)?.size !== item.height,
          );
          const pendingLayout = virtualizer.getVirtualItems().some((item) => {
            const rendered = committed.get(item.index);
            return rendered?.start !== item.start || rendered.size !== item.size;
          });
          // The sidebar animation changes the column width on every frame, but messages do not necessarily wrap on every frame. Only when the height or the pending coordinates change
          // flushSync; still compare the committed geometry, and do not miss the anti-jump commit barrier just because RO has already updated the cache.
          if (
            changed.length > 0 ||
            pendingLayout ||
            Number.parseFloat(contentColumn.style.height) !== virtualizer.getTotalSize()
          ) {
            flushSync(() => {
              for (const item of measurements) virtualizer.resizeItem(item.index, item.height);
              commitMeasuredLayout((revision) => revision + 1);
            });
          }
        } finally {
          committingMeasuredLayoutRef.current = false;
          // What is paused is this batch's observation targets that would write heights, without deferring measurement or sticking to the bottom. The next frame continues
          // observing the content column width, to cover the CSS width transition still running after the viewport stops.
          if (observeContentFrame !== null) window.cancelAnimationFrame(observeContentFrame);
          if (!disposed) {
            observeContentFrame = window.requestAnimationFrame(() => {
              observeContentFrame = null;
              observer.observe(contentColumn);
            });
          }
        }
        if (disposed) return;
        stableContentWidthRef.current = contentColumn.clientWidth;
        contentWidthResizeActiveRef.current = false;
        // A synchronous commit may trigger other layout handling; user scroll-up or locating always takes priority.
        if (followingRef.current && getActiveUserScrollIntent() !== "awayFromBottom")
          scrollToBottom();
        return;
      }
      if (nextWidth === stableContentWidthRef.current) return;

      // A width change makes virtual rows re-measure in batches; per-row compensation or per-batch bottom chasing would
      // rewrite scrollTop continuously. Pause both during resize, and after it settles perform a single final stick-to-bottom.
      contentWidthResizeActiveRef.current = true;
      if (contentWidthResizeSettleTimerRef.current !== null) {
        window.clearTimeout(contentWidthResizeSettleTimerRef.current);
      }
      contentWidthResizeSettleTimerRef.current = window.setTimeout(() => {
        stableContentWidthRef.current = contentColumn.clientWidth;
        contentWidthResizeActiveRef.current = false;
        contentWidthResizeSettleTimerRef.current = null;
        // Disable measurement compensation during width correction; publish the end of the existing lifecycle, so the pending locate search takes over at this point.
        // Otherwise, after centering too early, the newly mounted buffer rows above would push the hit out of the viewport.
        commitMeasuredLayout((revision) => revision + 1);
        if (followingRef.current) {
          scrollToBottom();
        }
      }, CONTENT_WIDTH_RESIZE_SETTLE_MS);
    });
    observer.observe(contentColumn);
    if (scrollRef.current) observer.observe(scrollRef.current);

    return () => {
      disposed = true;
      observer.disconnect();
      if (observeContentFrame !== null) window.cancelAnimationFrame(observeContentFrame);
      if (contentWidthResizeSettleTimerRef.current !== null) {
        window.clearTimeout(contentWidthResizeSettleTimerRef.current);
        contentWidthResizeSettleTimerRef.current = null;
      }
      contentWidthResizeActiveRef.current = false;
    };
  }, [
    commitFollowing,
    getActiveUserScrollIntent,
    markLayoutScrollGuard,
    measureElement,
    renderUnitCount === 0,
    scrollToBottom,
    virtualizer,
  ]);

  useLayoutEffect(() => {
    const element = liveTailRef.current;
    const cacheKey = getUnitHeightCacheKey(liveUnit ?? undefined);
    if (!element || cacheKey === undefined) return;

    const cacheHeight = (entry?: ResizeObserverEntry) => {
      const height = measureRowHeight(element, entry);
      heightCacheRef.current?.set(cacheKey, height);
      return height;
    };
    let observedHeight = cacheHeight();
    if (typeof ResizeObserver === "undefined") return;

    // The parent layout effect of a projection revision may run earlier than the Markdown subtree's final measurement;
    // the old observer only cached heights, so the body would first push the loading slot down, and a later commit would fix scrollTop.
    // ResizeObserver gets the real height before paint; here stick to the bottom synchronously only while still holding following scroll ownership;
    // if the user has already scrolled up (including the race where the scroll event has not yet been accounted), only cache, and do not take back the reading position.
    const observer = new ResizeObserver((entries) => {
      const nextHeight = cacheHeight(entries[0]);
      if (nextHeight === observedHeight) return;
      observedHeight = nextHeight;

      const scrollElement = scrollRef.current;
      if (!scrollElement) return;
      markLayoutScrollGuard();
      const following = reconcileFollowingForContentAnchor({
        following: followingRef.current,
        metrics: {
          scrollTop: scrollElement.scrollTop,
          viewportHeight: scrollElement.clientHeight,
          contentHeight: scrollElement.scrollHeight,
        },
        lastObservedScrollTop: lastObservedScrollTopRef.current,
        userScrollIntent: getActiveUserScrollIntent(),
      });
      commitFollowing(following);
      if (anchorActionAfterContentChange(following, isContentWidthChanging()) === "stickToBottom") {
        scrollToBottom();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [
    commitFollowing,
    getActiveUserScrollIntent,
    isContentWidthChanging,
    liveUnit?.key,
    markLayoutScrollGuard,
    scrollToBottom,
  ]);

  const saveCurrentScrollMemory = useCallback(() => {
    const key = scrollMemoryKey;
    const element = scrollRef.current;
    if (!key) return;
    const pendingRestore = pendingDetachedScrollRestoreRef.current;
    const cached = latestScrollMemoryStateRef.current;
    const cachedState = cached?.key === key ? cached.state : null;
    const state =
      pendingRestore?.key === key
        ? pendingRestore.state
        : element
          ? cacheCurrentScrollMemoryState(element)
          : cachedState;
    if (state) saveChatSessionScrollMemoryState(key, state);
  }, [cacheCurrentScrollMemoryState, scrollMemoryKey]);

  const restoreScrollMemory = useCallback(
    (state: ChatSessionScrollMemoryState) => {
      const element = scrollRef.current;
      if (!element) return;
      clearUserScrollIntent();
      markProgrammaticScroll();
      element.scrollTop = resolveChatSessionScrollRestoreTop(state, element);
      lastObservedScrollTopRef.current = element.scrollTop;
      followingRef.current = false;
      setBackToBottomVisible(shouldShowBackToBottom(false, renderUnitCountRef.current));
      syncTurnNavigatorViewport(element);
      userAdjustedScrollSinceRestoreRef.current = false;
      cacheCurrentScrollMemoryState(element);
    },
    [
      cacheCurrentScrollMemoryState,
      clearUserScrollIntent,
      markProgrammaticScroll,
      syncTurnNavigatorViewport,
    ],
  );

  const handleScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const programmaticScroll =
      programmaticScrollFrameRef.current !== null &&
      Math.abs(element.scrollTop - lastObservedScrollTopRef.current) < 1;
    const userScrollIntent = getActiveUserScrollIntent();
    // User input takes priority; other scrolls inside the content/measurement guard are treated as layout compensation, and unclassified events
    // outside the guard continue to be handled as real user scrolling, compatible with native scrollbars and assistive technology.
    const scrollSource =
      userScrollIntent !== "none"
        ? "user"
        : programmaticScroll
          ? "programmatic"
          : Date.now() <= layoutScrollGuardUntilRef.current
            ? "layout"
            : "user";
    // The virtualizer's native offset observer accounts before React's onScroll; reaching here confirms it
    // has already seen the real scrollTop after restoration. A user scroll should also end the protection window immediately and hand scroll ownership back to the user.
    if (scrollSource !== "layout") {
      suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
    }
    lastObservedScrollTopRef.current = element.scrollTop;
    syncTurnNavigatorViewport(element);
    const following = resolveFollowingAfterScroll({
      following: followingRef.current,
      source: scrollSource,
      metrics: {
        scrollTop: element.scrollTop,
        viewportHeight: element.clientHeight,
        contentHeight: element.scrollHeight,
      },
    });
    commitFollowing(following);
    if (scrollSource === "user") {
      pendingDetachedScrollRestoreRef.current = null;
      userAdjustedScrollSinceRestoreRef.current = true;
      saveCurrentScrollMemory();
    }
    // If pages are backfilled only at the 64px top edge, the user would hit the window boundary first and then see content jump in; prefetch two
    // viewports early, so the renderer shared by desktop and phone Web completes the backfill before the user reaches the boundary.
    const loadOlder = loadOlderRef.current;
    const triggerPx = historyPrefetchTriggerPx(element.clientHeight);
    if (
      shouldTriggerLoadOlder({
        scrollTop: element.scrollTop,
        canLoadOlder: loadOlder.canLoadOlder,
        loadingOlder: loadOlder.loadingOlder,
        triggerPx,
      })
    ) {
      // After a prepend exceeds viewport + overscan, the old visible turns are unmounted, and the DOM cannot serve as a cross-
      // commit anchor; here save the measurement start the virtualizer maintains by stable turn key.
      const anchorMeasurement = virtualizer.getVirtualItemForOffset(element.scrollTop);
      const anchorUnit = anchorMeasurement
        ? virtualizedUnitsRef.current[anchorMeasurement.index]
        : undefined;
      pendingPrependVirtualAnchorRef.current =
        anchorMeasurement && anchorUnit?.key === anchorMeasurement.key
          ? {
              key: anchorUnit.key,
              offsetTop: anchorMeasurement.start - element.scrollTop,
              start: anchorMeasurement.start,
            }
          : null;
      logger.debug("[v4-timeline] Near the top of the history window, prefetching earlier rows automatically", {
        scrollTop: element.scrollTop,
        triggerPx,
      });
      loadOlder.onLoadOlder?.();
    }
  }, [
    commitFollowing,
    getActiveUserScrollIntent,
    saveCurrentScrollMemory,
    syncTurnNavigatorViewport,
    virtualizer,
  ]);

  const handleBackToBottom = useCallback(() => {
    pendingDetachedScrollRestoreRef.current = null;
    clearUserScrollIntent();
    commitFollowing(true);
    scrollToBottom();
    // scrollToBottom updates only the in-component ref; if the user switches task right after clicking, the scope
    // cleanup / scroll event may not have run yet, and the old Map would bring the next restore back to the middle or even the top.
    saveCurrentScrollMemory();
  }, [clearUserScrollIntent, commitFollowing, saveCurrentScrollMemory, scrollToBottom]);

  useLayoutEffect(() => {
    if (!scrollToBottomActionRef) return;
    scrollToBottomActionRef.current = handleBackToBottom;
    return () => {
      // Clean up only the actions registered by this instance, to avoid an old cleanup overwriting the new timeline when switching panes.
      if (scrollToBottomActionRef.current === handleBackToBottom) {
        scrollToBottomActionRef.current = null;
      }
    };
  }, [handleBackToBottom, scrollToBottomActionRef]);

  const scrollToQuery = useCallback(
    (target: { unitIndex: number; rowId: number }, behavior: ScrollBehavior = "auto") => {
      clearUserScrollIntent();
      commitFollowing(false);
      if (turnNavigatorJumpFrameRef.current !== null) {
        window.cancelAnimationFrame(turnNavigatorJumpFrameRef.current);
        turnNavigatorJumpFrameRef.current = null;
      }

      const scrollMountedQuery = (element: HTMLDivElement): boolean => {
        const rowElement = element.querySelector<HTMLElement>(`[data-row-id="${target.rowId}"]`);
        if (!rowElement) return false;
        const targetTop =
          element.scrollTop +
          rowElement.getBoundingClientRect().top -
          element.getBoundingClientRect().top;
        if (behavior === "auto") {
          element.scrollTop = targetTop;
        } else {
          element.scrollTo({ top: targetTop, behavior });
        }
        lastObservedScrollTopRef.current = element.scrollTop;
        syncTurnNavigatorViewport(element);
        logger.debug("[v4-turn-navigator] Locate the user query", {
          behavior,
          rowId: target.rowId,
          unitIndex: target.unitIndex,
        });
        return true;
      };

      const element = scrollRef.current;
      if (!element || scrollMountedQuery(element)) return;

      // A product turn is the virtual list's smallest mounting unit, and a steer query is an anchor inside the unit. When the target is not mounted,
      // first mount its turn without animation, then scroll exactly to the row by the user's motion preference, and do not fall back to the turn start.
      if (target.unitIndex === liveUnitIndex) {
        const liveTail = liveTailRef.current;
        if (liveTail) {
          element.scrollTop =
            element.scrollTop +
            liveTail.getBoundingClientRect().top -
            element.getBoundingClientRect().top;
        }
      } else {
        virtualizer.scrollToIndex(target.unitIndex, {
          align: "start",
          behavior: "auto",
        });
      }

      let remainingAttempts = 12;
      const alignMountedQuery = () => {
        turnNavigatorJumpFrameRef.current = null;
        const currentElement = scrollRef.current;
        if (currentElement && scrollMountedQuery(currentElement)) return;
        remainingAttempts -= 1;
        if (remainingAttempts <= 0) {
          logger.warn("[v4-turn-navigator] Timed out waiting for the query anchor to mount", {
            rowId: target.rowId,
            unitIndex: target.unitIndex,
          });
          return;
        }
        turnNavigatorJumpFrameRef.current = window.requestAnimationFrame(alignMountedQuery);
      };
      turnNavigatorJumpFrameRef.current = window.requestAnimationFrame(alignMountedQuery);
    },
    [clearUserScrollIntent, commitFollowing, liveUnitIndex, syncTurnNavigatorViewport, virtualizer],
  );

  useLayoutEffect(() => {
    if (!scrollToQueryActionRef) return;
    const action = (target: { unitIndex: number; rowId: number }) => {
      scrollToQuery(target);
    };
    scrollToQueryActionRef.current = action;
    return () => {
      if (scrollToQueryActionRef.current === action) {
        scrollToQueryActionRef.current = null;
      }
    };
  }, [scrollToQuery, scrollToQueryActionRef]);

  useEffect(
    () => () => {
      if (turnNavigatorJumpFrameRef.current !== null) {
        window.cancelAnimationFrame(turnNavigatorJumpFrameRef.current);
        turnNavigatorJumpFrameRef.current = null;
      }
    },
    [sessionKey],
  );

  const scrollToUnit = useCallback(
    (unitIndex: number, behavior: ScrollBehavior = "auto") => {
      clearUserScrollIntent();
      commitFollowing(false);
      if (unitIndex === liveUnitIndex) {
        const element = scrollRef.current;
        const liveTail = liveTailRef.current;
        if (!element || !liveTail) return;
        const targetTop =
          element.scrollTop +
          liveTail.getBoundingClientRect().top -
          element.getBoundingClientRect().top;
        if (behavior === "auto") {
          element.scrollTop = targetTop;
        } else {
          element.scrollTo({ top: targetTop, behavior });
        }
        lastObservedScrollTopRef.current = element.scrollTop;
        syncTurnNavigatorViewport(element);
        return;
      }
      // Bug root cause: scrollToIndex keeps correcting the turn start, competing for scroll ownership with the later centering of the hit Range;
      // it also measures row by row inside the synchronous commit of a scroll, causing wrong windows to mount repeatedly. Here only a coarse locate is written,
      // and later correction is driven by the find request following the committed measurements, ending once the hit is in place.
      const offset = virtualizer.getOffsetForIndex(unitIndex, "start")?.[0];
      if (offset !== undefined) scrollRef.current?.scrollTo({ top: offset, behavior });
    },
    [clearUserScrollIntent, commitFollowing, liveUnitIndex, syncTurnNavigatorViewport, virtualizer],
  );

  const isMountedLayoutMeasured = useCallback(
    () =>
      !isContentWidthChanging() &&
      virtualizer.getVirtualItems().every((row) => {
        const node = virtualizer.elementsCache.get(row.key);
        return node?.isConnected && measureRowHeight(node, undefined) === row.size;
      }),
    [isContentWidthChanging, virtualizer],
  );

  useConversationTimelineFind({
    rootRef: scrollRef,
    renderUnits,
    rows,
    mountedRowsKey,
    canLoadOlder,
    loadingOlder,
    onLoadOlder,
    sessionPhase,
    conversationFindQuery,
    conversationFindActiveIndex,
    conversationFindNavigationRequestId,
    onConversationFindMatchStateChange,
    searchResultHighlightRequest,
    onSearchResultHighlightDone,
    scrollToUnit,
    isMountedLayoutMeasured,
  });

  const saveCurrentScrollMemoryRef = useRef(saveCurrentScrollMemory);
  saveCurrentScrollMemoryRef.current = saveCurrentScrollMemory;

  useLayoutEffect(() => {
    return () => {
      // On a real unmount the DOM is still there; on a scope update the before-mutation capture reads the old DOM.
      saveCurrentScrollMemoryRef.current();
    };
  }, []);

  const rowCount = renderUnitCount;
  const rowWindowKey = `${rows.length}:${rows[0]?.rowId ?? "none"}:${rows[rows.length - 1]?.rowId ?? "none"}`;
  const pendingGuideKey = pendingGuides.map((item) => item.queueItemId).join(":");

  // After the V4 migration deleted the old ChatView scroll hook, the sessionKey effect still scrolled fixedly to the bottom,
  // leaving the remaining renderer-local memory module completely disconnected. Here, after clearing the measured heights and re-measuring, restore by scope;
  // the first layout writes immediately to prevent flicker, and the next frame corrects the asynchronous measurement, but scroll ownership must be yielded to the user.
  useLayoutEffect(() => {
    clearUserScrollIntent();
    heightCacheRef.current?.clear();
    // The prepend anchoring baseline is reset as well: rowId can repeat across sessions, and comparing against the old session's first row is forbidden.
    prependAnchorRef.current = { firstRowId: null, totalSize: 0 };
    pendingPrependVirtualAnchorRef.current = null;
    // A draft's default stick-to-bottom leaves an old virtualizer.scrollOffset; before the restore write dispatches a scroll event,
    // if measurement keeps correcting by the old offset, it would push the just-restored history position back to the draft's landing point.
    suppressVirtualizerAdjustmentDuringRestoreRef.current = true;
    virtualizer.measure();
    userAdjustedScrollSinceRestoreRef.current = false;

    const restoredState = readChatSessionScrollMemoryState(scrollMemoryKey);
    const pendingRestoreWait = resolvePendingScrollMemoryRestoreWait(
      restoredState,
      scrollRef.current,
      renderUnitCountRef.current > 0,
    );
    pendingDetachedScrollRestoreRef.current =
      scrollMemoryKey && restoredState && pendingRestoreWait
        ? {
            key: scrollMemoryKey,
            rowWindowKey,
            state: restoredState,
            waitFor: pendingRestoreWait,
          }
        : null;
    const restore = () => {
      if (!restoredState || restoredState.wasPinnedToBottom === true) {
        suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
        followingRef.current = initialFollowing();
        setBackToBottomVisible(false);
        scrollToBottom();
        return;
      }
      restoreScrollMemory(restoredState);
    };

    restore();
    let releaseGuardFrame: number | null = null;
    const correctionFrame = window.requestAnimationFrame(() => {
      if (!userAdjustedScrollSinceRestoreRef.current) {
        restore();
      }
      releaseGuardFrame = window.requestAnimationFrame(() => {
        suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
      });
    });
    return () => {
      window.cancelAnimationFrame(correctionFrame);
      if (releaseGuardFrame !== null) {
        window.cancelAnimationFrame(releaseGuardFrame);
      }
      suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
    };
  }, [
    clearUserScrollIntent,
    restoreScrollMemory,
    scrollMemoryKey,
    scrollToBottom,
    sessionKey,
    virtualizer,
  ]);

  // A cold restore first shows the tail window, then fills in the body of the same turnId; a stable ref is not re-measured,
  // and waiting only for ResizeObserver would first paint the new body with old coordinates, causing one frame of overlap. After the commit, batch-read
  // the mounted turns, update the existing virtualizer in the layout phase; after the next synchronous commit, reconcile the anchor again.
  useLayoutEffect(() => {
    const renderedSizes = new Map(virtualRows.map((row) => [row.index, row.size]));
    const measurements = Array.from(
      virtualHistoryRef.current?.querySelectorAll(":scope > [data-index]") ?? [],
      (node) => ({
        index: Number(node.getAttribute("data-index")),
        height: measureElement(node, undefined),
      }),
    ).filter((item) => renderedSizes.get(item.index) !== item.height);
    contentMeasurementPendingRef.current = measurements.length > 0;
    if (measurements.length === 0) return;
    for (const item of measurements) virtualizer.resizeItem(item.index, item.height);
    // RO may have written the cache but not yet committed the DOM; at this point resizeItem has no delta, yet the coordinates must still be committed.
    commitMeasuredLayout((revision) => revision + 1);
  }, [measureElement, rowWindowKey, virtualRows, virtualizer]);

  useLayoutEffect(() => {
    if (contentMeasurementPendingRef.current) return;
    const pendingRestore = pendingDetachedScrollRestoreRef.current;
    if (rowCount === 0 || !pendingRestore || pendingRestore.key !== scrollMemoryKey) {
      return;
    }

    // The session scope often completes before the rows subscription; restoring only at the scope commit and the next frame
    // would clamp the history scrollTop to 0. Land again after the first batch of content arrives, and wait one more frame to correct measurement.
    suppressVirtualizerAdjustmentDuringRestoreRef.current = true;
    restoreScrollMemory(pendingRestore.state);
    let releaseGuardFrame: number | null = null;
    const correctionFrame = window.requestAnimationFrame(() => {
      if (
        pendingDetachedScrollRestoreRef.current === pendingRestore &&
        !userAdjustedScrollSinceRestoreRef.current
      ) {
        restoreScrollMemory(pendingRestore.state);
      }
      releaseGuardFrame = window.requestAnimationFrame(() => {
        if (
          pendingDetachedScrollRestoreRef.current === pendingRestore &&
          canReleasePendingScrollMemoryRestore(
            pendingRestore,
            scrollRef.current,
            rowCount,
            canLoadOlder || totalCount > rows.length,
            rowWindowKey,
          )
        ) {
          pendingDetachedScrollRestoreRef.current = null;
        }
        suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
      });
    });

    return () => {
      window.cancelAnimationFrame(correctionFrame);
      if (releaseGuardFrame !== null) {
        window.cancelAnimationFrame(releaseGuardFrame);
      }
      suppressVirtualizerAdjustmentDuringRestoreRef.current = false;
    };
  }, [
    canLoadOlder,
    restoreScrollMemory,
    rowCount,
    rowWindowKey,
    measuredLayoutRevision,
    scrollMemoryKey,
    totalCount,
    totalSize,
  ]);

  // Prepend anchoring: when loadOlder prepends history rows, shift scrollTop so the reading position does not jump.
  // Existing turn key=turnId and the measurement cache is not invalidated -> a prepend only grows the total height by delta, and scrollTop += delta
  // is the restore anchor (done before paint, no flicker); this effect is declared after the session switch effect, so on a switch commit
  // the baseline is reset first and then reconciled, preventing a cross-session rowId from being misjudged as a prepend.
  useLayoutEffect(() => {
    if (contentMeasurementPendingRef.current) return;
    const prev = prependAnchorRef.current;
    const nextFirstRowId = rowsRef.current[0]?.rowId ?? null;
    const nextTotalSize = virtualizer.getTotalSize();
    const pendingRestore = pendingDetachedScrollRestoreRef.current;
    const pendingRestoreOwnsAnchor = pendingRestore?.key === scrollMemoryKey;
    const didPrepend =
      prev.firstRowId !== null && nextFirstRowId !== null && nextFirstRowId < prev.firstRowId;
    let viewportAdjustment: number | null = null;
    if (didPrepend && !pendingRestoreOwnsAnchor && scrollRef.current) {
      const previousVirtualAnchor = pendingPrependVirtualAnchorRef.current;
      const nextAnchorMeasurement = previousVirtualAnchor
        ? virtualizer.measurementsCache.find(
            (measurement) => measurement.key === previousVirtualAnchor.key,
          )
        : undefined;
      if (previousVirtualAnchor && nextAnchorMeasurement) {
        viewportAdjustment = prependVirtualAnchorAdjustment(
          previousVirtualAnchor,
          {
            key: previousVirtualAnchor.key,
            offsetTop: previousVirtualAnchor.offsetTop,
            start: nextAnchorMeasurement.start,
          },
          scrollRef.current.scrollTop,
        );
      }
    }
    if (didPrepend) pendingPrependVirtualAnchorRef.current = null;
    const adjustment = pendingRestoreOwnsAnchor
      ? null
      : (viewportAdjustment ??
        prependScrollAdjustment({
          prevFirstRowId: prev.firstRowId,
          nextFirstRowId,
          prevTotalSize: prev.totalSize,
          nextTotalSize,
        }));
    if (adjustment !== null && scrollRef.current) {
      const element = scrollRef.current;
      markLayoutScrollGuard();
      element.scrollTop += adjustment;
      // A programmatic shift is accounted for too, to avoid being misread by the stick-to-bottom reconciliation below as an "unobserved scroll".
      lastObservedScrollTopRef.current = element.scrollTop;
      syncTurnNavigatorViewport(element);
      cacheCurrentScrollMemoryState(element);
      // When thousands of rows are prepended at once, the measurement cache and scrollTop update in the same commit,
      // Chromium may merge away the native scroll notification, and the virtualizer still mounts the first screen by the old offset,
      // producing "scrollbar at the bottom but the body blank". After the commit, send a read-only notification by the final landing point; if there is
      // user wheel/pointer intent in the same frame, handleScroll still recognizes it as user first and does not take back scroll ownership.
      notifyScrollObserversAfterCommit(element);
    }
    // A pending away-from-bottom memory owns the current commit's coordinate system; a prepend must not shift the temporary clamped value
    // again. The restore effect replays the original position by the final content height on the next frame of the same commit.
    prependAnchorRef.current = {
      firstRowId: nextFirstRowId,
      totalSize: nextTotalSize,
    };
  });

  // Bottom anchoring: when content changes (new row / streaming delta / dynamic measurement correction -> totalSize changes),
  // stick to the bottom while following, and keep the reading position once following is released. useLayoutEffect sticks to the bottom before paint, to avoid flicker.
  // Terminal automatically collapses the process area and triggers measurement; these scrollTop fallbacks are layout and must keep following.
  // If the user scrolls up in the same frame, the capture handler registers awayFromBottom first, and this effect must yield.
  useLayoutEffect(() => {
    if (contentMeasurementPendingRef.current) return;
    const element = scrollRef.current;
    markLayoutScrollGuard();
    if (element) {
      const following = reconcileFollowingForContentAnchor({
        following: followingRef.current,
        metrics: {
          scrollTop: element.scrollTop,
          viewportHeight: element.clientHeight,
          contentHeight: element.scrollHeight,
        },
        lastObservedScrollTop: lastObservedScrollTopRef.current,
        userScrollIntent: getActiveUserScrollIntent(),
      });
      commitFollowing(following);
    }
    if (
      anchorActionAfterContentChange(followingRef.current, isContentWidthChanging()) ===
      "stickToBottom"
    ) {
      scrollToBottom();
    }
  }, [
    getActiveUserScrollIntent,
    isContentWidthChanging,
    markLayoutScrollGuard,
    commitFollowing,
    headerSlotHeight,
    measuredLayoutRevision,
    pendingGuideKey,
    rowCount,
    rows,
    scrollToBottom,
    totalSize,
  ]);

  useLayoutEffect(() => {
    if (scrollRef.current) {
      syncTurnNavigatorViewport(scrollRef.current);
    }
  }, [
    pendingGuideKey,
    rowCount,
    syncTurnNavigatorViewport,
    totalSize,
    mountedRowsKey,
    turnNavigatorEnabled,
    turnNavigatorQueryRowIds,
  ]);

  // Rows cleared (e.g. a wide editUserQuery rewind): reset to following and collapse the button,
  // and rows that reappear later go through the anchoring effect above to stick to the bottom.
  useEffect(() => {
    if (rowCount === 0) {
      if (pendingDetachedScrollRestoreRef.current?.key === scrollMemoryKey) {
        return;
      }
      followingRef.current = initialFollowing();
      if (backToBottomVisible) {
        setBackToBottomVisible(false);
      }
    }
  }, [rowCount, backToBottomVisible, scrollMemoryKey]);

  useEffect(() => {
    return () => {
      if (programmaticScrollFrameRef.current !== null) {
        window.cancelAnimationFrame(programmaticScrollFrameRef.current);
        programmaticScrollFrameRef.current = null;
      }
    };
  }, []);

  // A raw projection row and a render unit merged by turn are not the same unit of measure;
  // exposing them separately keeps restore/pagination verification from mistaking a visible unit for a persisted row.
  return (
    <div
      ref={timelineRootRef}
      className={cn(
        "relative flex min-h-0 flex-1 flex-col",
        compactForRemoteControl && "min-w-0",
        // The message layer's old mask chased the composited scroll via the scroll callback, so fast scrolling flashed black and dropped characters.
        // Move the bottom blank outside the viewport, clipped by native overflow; the input box is still sticky within the same viewport.
        hasBottomDock && !centeredEmptyLayout && !floatingComposerDock && "pb-4",
      )}
    >
      {selectionActions ? (
        <ConversationSelectionTooltip
          rootRef={scrollRef}
          rows={rows}
          sourceSessionId={sessionKey}
          enabled={selectionActions.enabled}
          sideActionDisabled={selectionActions.sideActionDisabled}
          commentEnabled={selectionActions.commentEnabled === true}
          annotationWorkspaceKey={selectionActions.annotationWorkspaceKey}
          onAddToCurrentTask={selectionActions.onAddToCurrentTask}
          onAskInSideChat={selectionActions.onAskInSideChat}
        />
      ) : null}
      {!compactForRemoteControl && sessionKey !== "draft" && rows.length > 0 ? (
        <ConversationExportButton
          getRows={() => rowsRef.current as readonly ExportableRow[]}
          canLoadOlder={Boolean(canLoadOlder)}
          loadAllOlder={onLoadAllOlder}
          title={sessionKey}
        />
      ) : null}
      <ConversationScrollMemoryScopeCapture
        scopeKey={scrollMemoryKey}
        capture={captureScrollMemoryBeforeScopeMutation}
        commit={commitCapturedScrollMemory}
      />
      {/* Bugfix: in the share selection flow, whether the panel is expanded or collapsed, the left rail is held exclusively by the share panel or the reopen button,
          and the conversation turn navigation must be hidden, so two absolutely positioned controls do not cover each other. It is restored automatically after leaving share selection. */}
      {hideTurnNavigator ? null : (
        <ConversationTurnNavigator
          enabled={turnNavigatorEnabled}
          renderUnits={renderUnits}
          isHydratingDirectory={loadingOlder}
          scrollOffsetPx={virtualizer.scrollOffset ?? 0}
          viewportHeightPx={virtualizer.scrollRect?.height ?? 0}
          virtualItems={turnNavigatorVirtualItems}
          activeQueryRowId={turnNavigatorActiveQueryRowId}
          onJumpToQuery={scrollToQuery}
        />
      )}
      <div
        ref={scrollRef}
        data-testid={TID_V4_TIMELINE}
        data-v4-timeline-scroll="true"
        data-v4-timeline-scroll-locked={backgroundScrollLocked ? "true" : "false"}
        data-markdown-table-layout-root="true"
        data-row-count={rows.length}
        data-window-row-count={rows.length}
        data-render-unit-count={renderUnitCount}
        data-total-row-count={totalCount}
        data-following={backToBottomVisible ? "false" : "true"}
        data-loading-older={loadingOlder ? "true" : "false"}
        onKeyDownCapture={handleKeyDownCapture}
        onPointerCancelCapture={handlePointerEndCapture}
        onPointerDownCapture={handlePointerDownCapture}
        onPointerUpCapture={handlePointerEndCapture}
        onScroll={handleScroll}
        onTouchCancelCapture={handleTouchEndCapture}
        onTouchEndCapture={handleTouchEndCapture}
        onTouchMoveCapture={handleTouchMoveCapture}
        onTouchStartCapture={handleTouchStartCapture}
        onWheelCapture={handleWheelCapture}
        className={cn(
          // When the native scrollbar appears dynamically by content height, it narrows the session viewport, making messages and the composer
          // jump horizontally; reserve a stable gutter, so the width of the scroll area shared by desktop and phone Web stays unchanged.
          // Declaring only overflow-y-auto makes the browser compute the horizontal axis as auto, and wide content would push
          // the whole Conversation into horizontal scrolling; tables and code blocks should scroll in their own inner containers.
          "min-h-0 flex-1 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable_both-edges] [--markdown-table-layout-left-inset:16px] [--markdown-table-layout-right-inset:16px] max-md:[--markdown-table-layout-left-inset:8px] max-md:[--markdown-table-layout-right-inset:8px]",
          // When the share selection panel is expanded, switch to overflow-hidden: scrollTop and scrollbar-gutter both stay unchanged,
          // but the native scrollbar, wheel and keyboard paging can no longer move the background, so the checked target does not drift away.
          backgroundScrollLocked && "!overflow-y-hidden",
          compactForRemoteControl && "min-w-0",
          // After navigation restored the 12px left spacing, the body yields in sync, to avoid its 24px hit area covering the line start again.
          !hideTurnNavigator &&
            turnNavigatorQueryRowIds.size >= 2 &&
            "@min-[864px]/conversation:ml-3",
          // Floating window form: the scroll container ends 12px above the input box, and the message bottom leaves another 16px of blank space.
          floatingComposerDock &&
            "mb-[calc(var(--v4-floating-composer-dock-height,0px)+12px)] pb-4",
          // Fix reason: the Conversation turn map covers the timeline's left 48px; if table-enhanced scrolling still borrowed by the
          // ordinary 16px margin, 32px would fall under the turn map, so the full occupied space must be counted into the left boundary.
          turnNavigatorQueryRowIds.size >= 2 &&
            "@min-[864px]/conversation:[--markdown-table-layout-left-inset:48px]",
        )}
      >
        <div
          className={cn(
            // A fixed-height breakpoint would make the greeting and the composer jump as a group when the window crosses the threshold.
            // The top blank scales with the viewport height, and the input box position is no longer affected by the height of the recommendation list below;
            // when space is insufficient the top can shrink to the floor, and the bottom keeps laying out naturally with the content.
            responsiveCenteredEmptyLayout
              ? // Bugfix root cause: dynamically changing the native window lower bound feeds content wrapping back into the window drag, producing damping;
                // the container keeps its intrinsic minimum height, and the outer timeline takes the overflowing content under the limited height uniformly.
                "flex min-h-full flex-col items-center px-2 before:block before:min-h-[52px] before:w-full before:shrink before:basis-[29dvh] before:content-[''] after:block after:min-h-4 after:w-full after:flex-1 after:content-['']"
              : centeredEmptyLayout
                ? "flex min-h-full flex-col items-center justify-center gap-4 px-2"
                : "flex min-h-full flex-col",
          )}
          // When the session switches to a draft the content height drops sharply, and Chrome picks the sticky composer in the subtree
          // as the native scroll anchor, and overrides the layout/RAF restore value after switching back.
          // V4 already manages prepend, stick-to-bottom and the memory anchor itself; like other virtual lists, anchor candidates should be disabled from the content subtree.
          style={{ overflowAnchor: "none" }}
        >
          {renderUnitCount === 0 && !headerSlot ? (
            <div
              className={cn(
                centeredEmptyLayout
                  ? "flex w-full max-w-2xl shrink-0 items-center justify-center"
                  : "min-h-0 flex-1",
              )}
            >
              {emptyState}
            </div>
          ) : (
            <div
              data-v4-timeline-message-layer="true"
              data-sandbox-page-container="true"
              className="relative w-full flex-1"
            >
              {/*
               * headerSlot shares the content layer and width classes with the live message column, keeping the same scroll and clipping boundary.
               */}
              {headerSlot ? (
                <div
                  ref={headerSlotRef}
                  data-v4-timeline-header-slot="true"
                  data-v4-timeline-content-column="true"
                  className={cn("relative mx-auto w-full shrink-0", contentWidthClassName)}
                >
                  {headerSlot}
                </div>
              ) : null}
              <div
                ref={virtualHistoryRef}
                data-v4-timeline-virtual-history="true"
                data-v4-timeline-content-column="true"
                className={cn(
                  // A width transition would make the input box stretch frame by frame when opening a conversation, and repeatedly trigger message measurement.
                  // The message history, the active turn and the input area directly use the same CSS layout, with no animation on size or offset.
                  "relative mx-auto w-full shrink-0",
                  contentWidthClassName,
                )}
                style={{ height: totalSize }}
              >
                {virtualRows.map((virtualRow) => {
                  const unit = virtualizedUnits[virtualRow.index];
                  if (!unit) return null;
                  return (
                    <div
                      key={`${virtualRow.key}:${rowContext.logEpoch ?? ""}`}
                      ref={virtualizer.measureElement}
                      data-index={virtualRow.index}
                      data-v4-turn-unit="true"
                      data-turn-id={unit.turnId}
                      // The children of virtual history are positioned absolutely, and the parent's padding does not shrink
                      // their containing block; the body's responsive inner padding must land on the turn wrapper itself.
                      className="absolute left-0 top-0 w-full"
                      style={{ transform: `translateY(${virtualRow.start - headerSlotHeight}px)` }}
                    >
                      <ConversationTurnGroup
                        unit={unit}
                        nowMs={unit.isRunning ? liveNowMs : undefined}
                        apiRetry={null}
                        context={rowContext}
                        onFork={onFork}
                        onRetry={onRetry}
                        onFeedbackChange={onFeedbackChange}
                        onEdit={onEdit}
                      />
                    </div>
                  );
                })}
              </div>
              {liveUnit !== null && liveUnitIndex !== null ? (
                <div
                  key={`${liveUnit.key}:${rowContext.logEpoch ?? ""}`}
                  ref={liveTailRef}
                  data-index={liveUnitIndex}
                  data-v4-live-tail="true"
                  data-v4-running-live-tail={liveUnit.isRunning ? "true" : undefined}
                  data-v4-turn-unit="true"
                  data-turn-id={liveUnit.turnId}
                  data-v4-timeline-content-column="true"
                  className={cn("relative mx-auto w-full shrink-0", contentWidthClassName)}
                >
                  <ConversationTurnGroup
                    unit={liveUnit}
                    nowMs={liveUnit.isRunning ? liveNowMs : undefined}
                    apiRetry={apiRetry}
                    context={rowContext}
                    onFork={onFork}
                    onRetry={onRetry}
                    onFeedbackChange={onFeedbackChange}
                    onEdit={onEdit}
                  />
                </div>
              ) : null}
              {pendingGuides.length > 0 ? (
                <div
                  data-v4-timeline-content-column="true"
                  className={cn("relative mx-auto w-full shrink-0", contentWidthClassName)}
                >
                  <ConversationPendingGuideList
                    context={rowContext}
                    items={pendingGuides}
                    turnId={
                      liveUnit?.turnId ??
                      rows.at(-1)?.productTurnId ??
                      rows.at(-1)?.turnId ??
                      "pending-guide"
                    }
                  />
                </div>
              ) : null}
            </div>
          )}
          {bottomDock ? (
            <div
              ref={composerDockRef}
              data-v4-composer-dock="true"
              className={cn(
                // The sticky dock is a z-20 full-width transparent layer, which used to cover the z-10 rail
                // buttons inside the composer's left blank. The shell takes no events, and only the actual content column regains hit testing.
                "pointer-events-none z-20 flex w-full justify-center",
                // Floating window form: neither the scroll container nor the content layer is positioned, and the containing block of absolute is the timeline root node,
                // the input area sticks to the bottom of the timeline, does not scroll with messages, and is not clipped by the scroll container.
                floatingComposerDock
                  ? "absolute inset-x-0 bottom-0"
                  : responsiveCenteredEmptyLayout
                    ? "mt-3 shrink-0"
                    : centeredEmptyLayout
                      ? "shrink-0"
                      : "sticky bottom-0",
              )}
            >
              <div
                data-v4-composer-dock-content="true"
                className={cn(
                  // The draft's inner layer narrows immediately, and the outer layer must also be positioned directly, to avoid the input box sliding from the left to the middle.
                  "pointer-events-auto relative z-10 w-full shrink-0",
                  contentWidthClassName,
                  // In the floating window form the input box shell is the floating window's outermost layer, with no inner padding.
                  !centeredEmptyLayout && !floatingComposerDock && "px-2",
                )}
              >
                <div data-v4-back-to-bottom-anchor="composer-dock" className="relative">
                  {backToBottomVisible ? (
                    <ConversationBackToBottomButton
                      // Under split screen the composer belongs to the sticky dock inside the scroll viewport; if the button were attached to the
                      // timeline outer absolute bottom, it would land below the input relative to the whole pane.
                      //
                      // The round button uses its own centered positioning; `pointer-events-auto` is kept:
                      // it is the only assertable contract that "the button can be clicked".
                      className="pointer-events-auto absolute bottom-full left-1/2 z-30 mb-4 -translate-x-1/2"
                      label={intl.formatMessage({ id: "chat.scrollToBottom" })}
                      onClick={handleBackToBottom}
                    />
                  ) : null}
                  {bottomDock}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      </div>
      {backToBottomVisible && !bottomDock ? (
        <ConversationBackToBottomButton
          className="absolute bottom-3 left-1/2 -translate-x-1/2"
          label={intl.formatMessage({ id: "chat.scrollToBottom" })}
          onClick={handleBackToBottom}
        />
      ) : null}
    </div>
  );
}

export const ConversationTimeline = memo(ConversationTimelineImpl);
