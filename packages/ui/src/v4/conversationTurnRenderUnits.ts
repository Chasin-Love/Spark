// Bugfix: this file is inside the share read-only timeline closure, and importing from the `@/plugin-ui/index.js` barrel file would drag all plugin-ui
// components into the web-share build, where subpaths such as `@spark/shared/mcp-apps` cannot be resolved, and the share landing page mirror build fails.
// So reference the pure function module directly.
import { isPluginUiPinnedToolRow } from "@/plugin-ui/domain/pluginUiRowPolicy.js";
import type {
  ConversationTurnRenderUnit,
  BuildConversationTurnRenderUnitsOptions,
} from "@/v4/conversationTurnRenderUnitTypes.js";
export type {
  ConversationTurnRenderUnit,
  BuildConversationTurnRenderUnitsOptions,
} from "@/v4/conversationTurnRenderUnitTypes.js";
import type {
  AssistantTextRow,
  ConversationRow,
  ConversationRowsPartition,
  HookInvocationRow,
  SessionPhase,
  TimelineMarkerRow,
  TurnHeaderRow,
  UserInputRow,
} from "@spark/shared/forge-protocol-v4";
import type { AssistantWorkRow, ConversationTurnFlowItem } from "@/v4/conversationTurnFlowItems.js";
import {
  isWorkflowLaunchUserInputRow,
  resolveWorkflowLaunchMeta,
} from "@/v4/workflowLaunchTurn.js";
import {
  buildConversationTurnWorkSegments,
  resolveConversationTurnWorkDurationMs,
  resolveConversationTurnWorkStatus,
} from "@/v4/conversationTurnWorkSegments.js";
import { markHighspeedOutputFooterUnits } from "@/highspeed/highspeedOutputFooter.js";

export type { AssistantWorkRow, ConversationTurnFlowItem } from "@/v4/conversationTurnFlowItems.js";
export type {
  ConversationTurnWorkSegment,
  ConversationTurnWorkStatus,
} from "@/v4/conversationTurnWorkSegments.js";

interface DraftTurnRenderUnit {
  key: string;
  turnId: string;
  header?: TurnHeaderRow;
  userInputs: UserInputRow[];
  assistantWorkRows: AssistantWorkRow[];
  hookInvocations: HookInvocationRow[];
  orderedRows: ConversationRow[];
}

function isAssistantTextRow(row: ConversationRow): row is AssistantTextRow {
  return row.kind === "assistantText";
}

function isTurnHeaderRow(row: ConversationRow): row is TurnHeaderRow {
  return row.kind === "turnHeader";
}

function isUserInputRow(row: ConversationRow): row is UserInputRow {
  return row.kind === "userInput";
}

function isTimelineMarkerRow(row: ConversationRow): row is TimelineMarkerRow {
  return row.kind === "timelineMarker";
}

function isHookInvocationRow(row: ConversationRow): row is HookInvocationRow {
  return row.kind === "hookInvocation";
}

function isVisibleAssistantWorkRow(row: AssistantWorkRow): boolean {
  // When the wrapper parameters are incomplete there is no authoritative target identity, and the generic card would bypass hiding rules such as Todo.
  // Hide only during parameter generation; once the target identity arrives the original renderer is reused, and failure and stop still keep feedback.
  if (
    row.kind === "toolCall" &&
    row.toolName === "DeferredToolCall" &&
    row.status === "inputStreaming"
  ) {
    return false;
  }
  if (row.kind === "reasoning" && row.text.trim().length === 0) {
    // reasoning_start/reasoning_end may form an empty terminal block; only in the shared
    // The render-unit boundary trims it, to avoid the completed state bypassing the streaming renderer's blank-line filter.
    return false;
  }
  // EnterPlanMode is only an internal mode-switch boundary, and putting it into "Worked" as an ordinary tool
  // would show a "tool call executed" line with no user value. Filter only at the render unit, without rewriting the protocol projection,
  // to keep the run-state and recovery semantics shared by desktop continuous / web remote replayable.
  return row.kind !== "toolCall" || row.toolName !== "EnterPlanMode";
}

function isVisibleConversationRow(row: ConversationRow): boolean {
  if (isUserInputRow(row)) return true;
  if (isTurnHeaderRow(row)) return false;
  if (isHookInvocationRow(row)) return false;
  return isVisibleAssistantWorkRow(row);
}

// The placement semantics (lane) are decided and sent down by the CLI projection (the UI must not infer by marker type on its own).
// A missing lane (should not happen) falls back to assistantWork - degrading into the fold group without losing the row.
function isTurnEndingTimelineMarkerRow(row: AssistantWorkRow): row is TimelineMarkerRow {
  return row.kind === "timelineMarker" && row.lane === "turnTailBoundary";
}

/**
 * An artifact row is an output the share projection appends to the end of the turn (insertDiscoveredArtifacts inserts it after the last row of that
 * productTurn), but it also belongs to AssistantWorkRow and becomes the last row of the flow.
 * So the fold anchor's fallback condition "the last row is assistantText" fails - the public projection forbids actions,
 * and the share page has only this fallback - the final answer is rolled into "Worked" and the whole turn is expanded by default.
 *
 * It is an appended output and does not belong to the conversation flow, so treating it as end-of-turn is enough; the same reasoning as browserTurnEndRows pulling out end-of-turn screenshots.
 * Note it cannot be changed to "take the last assistantText in the flow": that would
 * promote the body in the middle of a CUA response to the final answer, splitting the grouping of the same assistantResponseId.
 */
function isTurnTrailingArtifactRow(row: AssistantWorkRow): boolean {
  return row.kind === "artifact";
}

function splitTurnTailRows(rows: readonly AssistantWorkRow[]): {
  flowRows: AssistantWorkRow[];
  tailRows: AssistantWorkRow[];
} {
  let tailStart = rows.length;
  while (
    tailStart > 0 &&
    (isTurnEndingTimelineMarkerRow(rows[tailStart - 1]!) ||
      isTurnTrailingArtifactRow(rows[tailStart - 1]!))
  ) {
    tailStart -= 1;
  }
  return {
    flowRows: rows.slice(0, tailStart),
    tailRows: rows.slice(tailStart),
  };
}

function isBrowserTurnEndRow(row: AssistantWorkRow): boolean {
  // Automatic screenshots are persisted as completed-state tool rows after the final body, and the old grouping recognized only the
  // timeline boundary as end-of-turn, so screenshots were moved into the "Worked" fold area above and became invisible.
  return (
    row.kind === "toolCall" &&
    row.display?.kind === "node_repl_images" &&
    row.display.source === "browser_turn_end"
  );
}

function isLightBoundaryMarkerRow(row: AssistantWorkRow): row is TimelineMarkerRow {
  return row.kind === "timelineMarker" && row.lane === "lightBoundary";
}

function isCompletionBlockingWorkRowRunning(row: AssistantWorkRow): boolean {
  switch (row.kind) {
    case "assistantText":
    case "reasoning":
      return row.state === "streaming";
    case "toolCall":
      return (
        row.backgrounded !== true &&
        (row.status === "inputStreaming" ||
          row.status === "pendingApproval" ||
          row.status === "running")
      );
    case "subagent":
      return row.backgrounded !== true && row.status === "running";
    case "timelineMarker":
      return "status" in row.marker && row.marker.status === "running";
    default:
      return false;
  }
}

function resolveTurnRunning(
  draft: DraftTurnRenderUnit,
  options: BuildConversationTurnRenderUnitsOptions,
): boolean {
  if (draft.header) {
    if (draft.header.executionKind === "controlOnly") return false;
    // turnHeader is the authoritative turn boundary of the projection; a main turn that has reached a terminal state must not be
    // pushed back to running by a background tool/subagent row still running in the same turn.
    return draft.header.state === "running";
  }
  if (
    options.sessionPhase === "completedSuccess" ||
    options.sessionPhase === "completedInterrupted" ||
    options.sessionPhase === "error"
  ) {
    // A cold snapshot that keeps only the tail window may cut off the turnHeader; the old fallback would push
    // an orphaned inputStreaming/running tool row back to thinking, so the terminal control must take priority.
    return false;
  }
  // Only compatible with old projections missing turnHeader; background-only work does not block main-turn completion.
  return draft.assistantWorkRows.some(isCompletionBlockingWorkRowRunning);
}

function shouldForceOpenAbnormalHistory(
  header: TurnHeaderRow | undefined,
  sessionPhase: SessionPhase | undefined,
): boolean {
  if (header) {
    return header.state === "completedInterrupted" || header.state === "failed";
  }
  return sessionPhase === "completedInterrupted" || sessionPhase === "error";
}

function materializeDraftUnit(
  draft: DraftTurnRenderUnit,
  index: number,
  total: number,
  options: BuildConversationTurnRenderUnitsOptions,
): ConversationTurnRenderUnit {
  const workflowLaunch = resolveWorkflowLaunchMeta(draft.header, draft.userInputs);
  // The user row of a launch turn is represented by the run card, and enters neither the visible input nor the flow.
  const renderedRows =
    workflowLaunch === undefined
      ? draft.orderedRows
      : draft.orderedRows.filter((row) => !isWorkflowLaunchUserInputRow(row));
  const visibleUserInputs = renderedRows.filter(isUserInputRow);
  const visibleAssistantWorkRows = draft.assistantWorkRows.filter(isVisibleAssistantWorkRow);
  const visibleOrderedRows = renderedRows.filter(isVisibleConversationRow);
  const timelineOnly =
    visibleUserInputs.length === 0 &&
    visibleAssistantWorkRows.length > 0 &&
    visibleAssistantWorkRows.every(isTimelineMarkerRow);

  // modelChange is a turn-top light boundary, rendered before the user input, and does not enter the workflow.
  const leadingBoundaryRows = timelineOnly
    ? []
    : visibleAssistantWorkRows.filter(isLightBoundaryMarkerRow);
  const leadingBoundaryRowIds = new Set(leadingBoundaryRows.map((row) => row.rowId));
  const bodyRows = timelineOnly
    ? visibleAssistantWorkRows
    : visibleAssistantWorkRows.filter((row) => !isLightBoundaryMarkerRow(row));
  // A Browser automatic screenshot has to pass the file diff summary to become the last content block, so it is extracted separately first;
  // other rows are still handled in CLI total order, and only a contiguous suffix of real end-of-turn markers can be split out of the flow.
  const browserTurnEndRows: AssistantWorkRow[] = [];
  const nonBrowserRows: AssistantWorkRow[] = [];
  if (!timelineOnly) {
    for (const row of bodyRows) {
      if (isBrowserTurnEndRow(row)) {
        browserTurnEndRows.push(row);
      } else {
        nonBrowserRows.push(row);
      }
    }
  }
  // One cannot use filter to extract all turnTailBoundary and force ExitPlanMode into the tail as well,
  // which would move the plan and intermediate markers from their original tool rows to the bottom of the turn. Other rows must stay in the flow.
  const { flowRows, tailRows: assistantTailRows } = timelineOnly
    ? { flowRows: [], tailRows: [] }
    : splitTurnTailRows(nonBrowserRows);

  const isLastTurn = index === total - 1;
  const isRunning = resolveTurnRunning(draft, options);
  const isInterrupted = draft.header
    ? draft.header.state === "completedInterrupted"
    : options.sessionPhase === "completedInterrupted";
  // The old expansion rule looked only at running and the final body, and once an abnormal terminal state kept a partial assistant text
  // it would be treated as normally completed and collapsed, hiding the interruption/failure context. The terminal state must take the header as authority; on a cold restore
  // where the tail window lacks a header it falls back to the session phase only then, and desktop continuous and mobile replayable share this boundary.
  const forceOpenHistory = shouldForceOpenAbnormalHistory(draft.header, options.sessionPhase);

  // The final body of the product turn is still the only action target; visual work segments only change the fold boundary.
  const assistantTextRows = flowRows.filter(isAssistantTextRow);
  const actionAssistantTextRow = assistantTextRows.find(
    (row) => row.actions?.canFork === true || row.actions?.canRetry === true,
  );
  const lastFlowRow = flowRows.at(-1);
  const latestAssistantTextRow =
    actionAssistantTextRow ??
    (!isRunning && lastFlowRow && isAssistantTextRow(lastFlowRow) ? lastFlowRow : undefined);
  const workDurationMs = resolveConversationTurnWorkDurationMs(draft.header, options, isRunning);
  const workStatus = resolveConversationTurnWorkStatus(
    draft.header,
    bodyRows,
    isRunning,
    workDurationMs,
    isInterrupted,
  );
  const browserTurnEndRowIds = new Set(browserTurnEndRows.map((row) => row.rowId));
  const orderedBodyRows = visibleOrderedRows.filter(
    // main's workSegments rebuild the flow from orderedRows; if screenshots were extracted only from
    // bodyRows here, they would still be stuffed back into the body flow and rendered again at the end of the turn, causing duplication and wrong order.
    (row) => !leadingBoundaryRowIds.has(row.rowId) && !browserTurnEndRowIds.has(row.rowId),
  );
  const workSegments = buildConversationTurnWorkSegments({
    key: draft.key,
    header: draft.header,
    orderedRows: orderedBodyRows,
    assistantTailRows,
    latestAssistantTextRow,
    isRunning,
    isLastTurn,
    isInterrupted,
    forceOpenHistory,
    timelineOnly,
    nowMs: options.nowMs,
    ...(options.pluginUiPinResolver ? { pluginUiPinResolver: options.pluginUiPinResolver } : {}),
  });
  const orderedAssistantHistoryRows = workSegments.flatMap(
    (segment) => segment.assistantHistoryRows,
  );
  const assistantFollowingRows = workSegments.flatMap((segment) => segment.assistantFollowingRows);
  const flowItems = workSegments.flatMap((segment) => segment.flowItems);
  const mustOpenHistory = workSegments.at(-1)?.assistantHistoryDefaultOpen ?? false;
  return {
    key: draft.key,
    turnId: draft.turnId,
    ...(draft.header ? { header: draft.header } : {}),
    visibleUserInputs,
    // The light boundary is already carried independently by leadingBoundaryRows, and must no longer count as assistant work.
    assistantWorkRows: bodyRows,
    assistantHistoryRows: orderedAssistantHistoryRows,
    assistantFollowingRows,
    assistantTailRows,
    browserTurnEndRows,
    hookInvocations: draft.hookInvocations,
    assistantTextRows,
    leadingBoundaryRows,
    ...(latestAssistantTextRow ? { latestAssistantTextRow } : {}),
    flowItems,
    workSegments,
    // renderRows is a flat view for lookup/diagnostics, and must also obey the CLI row total order.
    renderRows: visibleOrderedRows,
    isLastTurn,
    isRunning,
    assistantHistoryDefaultOpen: mustOpenHistory,
    timelineOnly,
    ...(workStatus ? { workStatus } : {}),
    ...(draft.header ? { startedAt: draft.header.startedAt } : {}),
    ...(workflowLaunch ? { workflowLaunch } : {}),
  };
}

function createDraftUnit(turnId: string): DraftTurnRenderUnit {
  return {
    // A cold snapshot may be cut in the middle of the assistant/tool rows of the same turn, and after filling in
    // the turnHeader the first visible rowId changes. The virtual list key must depend only on the protocol-stable turnId,
    // otherwise paging in more would remount the original turn as a new node, losing the height-measurement cache and the viewport anchor.
    key: turnId,
    turnId,
    userInputs: [],
    assistantWorkRows: [],
    hookInvocations: [],
    orderedRows: [],
  };
}

function shouldKeepRenderUnit(unit: ConversationTurnRenderUnit): boolean {
  // After the invisible rows are zeroed out (the projection no longer produces unrenderable markers), any work row is renderable;
  // "which markers are renderable" is no longer a UI judgment.
  return (
    unit.visibleUserInputs.length > 0 ||
    unit.assistantWorkRows.length > 0 ||
    unit.hookInvocations.some((row) => row.executions.some((execution) => execution.didExecute)) ||
    unit.leadingBoundaryRows.length > 0 ||
    // A directly launched turn: the user row is invisible and there is no assistant content, and the turn is presented by the run card - of course it has to stay.
    unit.workflowLaunch !== undefined ||
    unit.isRunning
  );
}

function normalizeRenderUnitPosition(
  unit: ConversationTurnRenderUnit,
  index: number,
  total: number,
  options: BuildConversationTurnRenderUnitsOptions,
): ConversationTurnRenderUnit {
  const isLastTurn = index === total - 1;
  const forceOpenHistory = shouldForceOpenAbnormalHistory(unit.header, options.sessionPhase);
  const assistantHistoryDefaultOpen =
    unit.workSegments && unit.workSegments.length > 0
      ? !unit.timelineOnly &&
        (forceOpenHistory ||
          (isLastTurn && unit.workSegments.at(-1)?.workStatus?.state === "running") ||
          (unit.workSegments.length === 1 &&
            unit.latestAssistantTextRow === undefined &&
            unit.assistantWorkRows.length > 0))
      : !unit.timelineOnly &&
        (forceOpenHistory ||
          (isLastTurn && unit.workStatus?.state === "running") ||
          (unit.latestAssistantTextRow === undefined && unit.assistantWorkRows.length > 0));
  const lastSegment = unit.workSegments?.at(-1);
  const lastSegmentDefaultOpen = lastSegment
    ? !unit.timelineOnly &&
      (forceOpenHistory ||
        (isLastTurn && lastSegment.workStatus?.state === "running") ||
        (unit.workSegments?.length === 1 &&
          unit.latestAssistantTextRow === undefined &&
          lastSegment.assistantWorkRows.length > 0))
    : undefined;
  if (
    unit.isLastTurn === isLastTurn &&
    unit.assistantHistoryDefaultOpen === assistantHistoryDefaultOpen &&
    lastSegmentDefaultOpen === lastSegment?.assistantHistoryDefaultOpen
  ) {
    return unit;
  }
  // The old implementation copied the segments of all turns before judging nothing had changed; with long history every frame produced lots of objects that were then discarded.
  const workSegments = unit.workSegments?.map((segment) =>
    segment === lastSegment && segment.assistantHistoryDefaultOpen !== lastSegmentDefaultOpen
      ? { ...segment, assistantHistoryDefaultOpen: lastSegmentDefaultOpen === true }
      : segment,
  );
  return {
    ...unit,
    isLastTurn,
    assistantHistoryDefaultOpen,
    ...(workSegments ? { workSegments } : {}),
  };
}

export function buildConversationTurnRenderUnits(
  rows: readonly ConversationRow[],
  options: BuildConversationTurnRenderUnitsOptions = {},
): ConversationTurnRenderUnit[] {
  return buildRenderUnits(rows, options, materializeDraftUnit);
}

// Root cause of the bug: the selector's reuse judgment used zustand shallow. When it compares arrays or objects it builds a Map for each side,
// and the judgment runs for every history turn on every frame. During long-session streaming output this became the top hotspot on the renderer main thread
// (about 1.75ms per frame at around 8000 rows; after the wide-screen question catalog fills in the full history, the cost grows with history length).
// Reuse needs only item-by-item reference comparison, so it is changed to a comparison that allocates no objects.
export function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/** Consistent with shallow's object semantics: the same set of own fields and Object.is field by field; one field can be ignored. */
function sameFields(a: object | undefined, b: object | undefined, ignoredKey?: string): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  let fieldCount = 0;
  for (const key in left) {
    if (key === ignoredKey) continue;
    if (!Object.hasOwn(right, key) || !Object.is(left[key], right[key])) return false;
    fieldCount += 1;
  }
  for (const key in right) {
    if (key !== ignoredKey) fieldCount -= 1;
  }
  return fieldCount === 0;
}

function groupDraftUnits(rows: readonly ConversationRow[]): DraftTurnRenderUnit[] {
  const units: DraftTurnRenderUnit[] = [];
  const unitByTurnId = new Map<string, DraftTurnRenderUnit>();

  const getOrCreateUnit = (turnId: string) => {
    const existing = unitByTurnId.get(turnId);
    if (existing) {
      return existing;
    }
    const unit = createDraftUnit(turnId);
    units.push(unit);
    unitByTurnId.set(turnId, unit);
    return unit;
  };

  for (const row of rows) {
    const unit = getOrCreateUnit(row.turnId);
    if (isTurnHeaderRow(row)) {
      unit.header = row;
      continue;
    }
    unit.orderedRows.push(row);
    if (isUserInputRow(row)) {
      unit.userInputs.push(row);
      continue;
    }
    if (isHookInvocationRow(row)) {
      unit.hookInvocations.push(row);
      continue;
    }
    unit.assistantWorkRows.push(row);
  }
  return units;
}

function buildRenderUnits(
  rows: readonly ConversationRow[],
  options: BuildConversationTurnRenderUnitsOptions,
  materialize: typeof materializeDraftUnit,
): ConversationTurnRenderUnit[] {
  const units = groupDraftUnits(rows);
  const materializedUnits = units.map((unit, index) =>
    materialize(unit, index, units.length, options),
  );
  const keptUnits = materializedUnits.filter(shouldKeepRenderUnit);
  const normalizedUnits = keptUnits.map((unit, index) =>
    normalizeRenderUnitPosition(unit, index, keptUnits.length, options),
  );
  return markHighspeedOutputFooterUnits(normalizedUnits, options.nowMs ?? Date.now());
}

function hasHighspeedCard(unit: ConversationTurnRenderUnit): boolean {
  return unit.visibleUserInputs.some((row) => row.highspeed !== undefined);
}

/** The render unit corresponding to the rows partition (spec: docs/ui/chat-virtual-scroll.md "Per-frame derivation cost"). */
export interface ConversationTurnRenderUnitsPartition {
  /** The units of the history segment; the reference changes only when the history derivation result changes. */
  readonly history: readonly ConversationTurnRenderUnit[];
  /** The units of the tail turn (usually 0-1). */
  readonly tail: readonly ConversationTurnRenderUnit[];
}

/**
 * The output is item-by-item equal to a full build over history ++ tail, but each frame only materializes the tail turn.
 *
 * Root cause of the bug: the original selector had to group all rows on every frame, and confirm row by row for every history turn that it was "unchanged",
 * with cost growing linearly with history length; after the wide-screen question catalog filled in the full history, long-session streaming output visibly stuttered.
 * Now the history segment result is cached by history array reference. Only when history contains a turn without a header (reads phase),
 * a turn still running (reads the clock) or a pinnable plugin card (reads the pin decision) does the cache key additionally carry the corresponding input.
 * Cross-turn rules are handled at merge time: when the tail turn unit is filtered out, the last history item is renormalized as the last turn;
 * the highspeed footer is closed only on units containing a card, and a unit without a card neither affects it nor gets a footer,
 * so closing on the subsequence of "history units with cards + the tail turn unit" gives the same result as closing over everything.
 */
export function createConversationTurnRenderUnitsSelector() {
  type Entry = {
    draft: DraftTurnRenderUnit;
    isLast: boolean;
    phase: SessionPhase | undefined;
    clock: number | undefined;
    pinnedRows: ConversationRow[];
    unit: ConversationTurnRenderUnit;
  };
  type UnitMap = Map<string, ConversationTurnRenderUnit>;
  type HistoryCache = {
    rows: readonly ConversationRow[];
    draftCount: number;
    phaseDependent: boolean;
    phase: SessionPhase | undefined;
    clockDependent: boolean;
    clock: number;
    pinDependent: boolean;
    resolver: BuildConversationTurnRenderUnitsOptions["pluginUiPinResolver"];
    // Already filtered and normalized as "there is still a tail turn after", with the footer not yet closed.
    units: ConversationTurnRenderUnit[];
    cardIndexes: number[];
    /**
     * The history array after renormalizing the last history item as the last turn when the tail turn units are all filtered out.
     * Root cause of the bug: this array used to be created anew on every call, so the history reference changed every time and all downstream derivations cached by history were invalidated.
     * Normalization reads only the unit and the session phase, so caching by phase is enough.
     */
    tailDropped?: { phase: SessionPhase | undefined; units: readonly ConversationTurnRenderUnit[] };
  };
  // The materialize reuse table splits the history segment and the tail segment by turn key; when a turn migrates between the two segments, both sides are looked up.
  let historyEntries = new Map<string, Entry>();
  let tailEntries = new Map<string, Entry>();
  // The reuse table of final units (after footer closing).
  let historyFinalByKey: UnitMap = new Map();
  let tailFinalByKey: UnitMap = new Map();
  let history: HistoryCache | null = null;
  let historyFinal: {
    base: readonly ConversationTurnRenderUnit[];
    units: ConversationTurnRenderUnit[];
  } | null = null;

  const materializeReusing = (
    draft: DraftTurnRenderUnit,
    index: number,
    total: number,
    options: BuildConversationTurnRenderUnitsOptions & { nowMs: number },
    lookup: (key: string) => Entry | undefined,
    next: Map<string, Entry>,
  ): Entry => {
    const old = lookup(draft.key);
    const isLast = index === total - 1;
    const phase = draft.header ? undefined : options.sessionPhase;
    const clock = resolveTurnRunning(draft, options) ? options.nowMs : undefined;
    // The resolver is rebuilt with plugin derivation, but ordinary messages do not change the plugin's actual fold decision.
    const pinnedRows = draft.orderedRows.filter((row) =>
      isPluginUiPinnedToolRow(row, options.pluginUiPinResolver),
    );
    const unchanged =
      old &&
      old.draft.header === draft.header &&
      sameItems(old.draft.orderedRows, draft.orderedRows) &&
      old.isLast === isLast &&
      old.phase === phase &&
      old.clock === clock &&
      sameItems(old.pinnedRows, pinnedRows);
    const entry: Entry = {
      draft,
      isLast,
      phase,
      clock,
      pinnedRows,
      unit: unchanged ? old.unit : materializeDraftUnit(draft, index, total, options),
    };
    next.set(draft.key, entry);
    return entry;
  };

  // The card-level footer is closed anew each time; the previous final unit is reused only when the value and all other derived fields are unchanged.
  const reuseFinal = (
    unit: ConversationTurnRenderUnit,
    lookup: (key: string) => ConversationTurnRenderUnit | undefined,
  ): ConversationTurnRenderUnit => {
    const old = lookup(unit.key);
    if (!old || old === unit) return unit;
    const target = unit.highspeedOutputFooterTarget;
    const oldTarget = old.highspeedOutputFooterTarget;
    return sameFields(unit, old, "highspeedOutputFooterTarget") &&
      target?.cardId === oldTarget?.cardId &&
      sameFields(target?.metrics, oldTarget?.metrics)
      ? old
      : unit;
  };

  const isHistoryReusable = (
    cache: HistoryCache | null,
    rows: readonly ConversationRow[],
    options: BuildConversationTurnRenderUnitsOptions & { nowMs: number },
  ): cache is HistoryCache =>
    cache !== null &&
    cache.rows === rows &&
    (!cache.phaseDependent || cache.phase === options.sessionPhase) &&
    (!cache.clockDependent || cache.clock === options.nowMs) &&
    (!cache.pinDependent || cache.resolver === options.pluginUiPinResolver);

  return (
    partition: ConversationRowsPartition,
    options: BuildConversationTurnRenderUnitsOptions = {},
  ): ConversationTurnRenderUnitsPartition => {
    const currentOptions = { ...options, nowMs: options.nowMs ?? Date.now() };
    const previousHistoryEntries = historyEntries;
    const previousTailEntries = tailEntries;
    const previousHistoryFinalByKey = historyFinalByKey;
    const previousTailFinalByKey = tailFinalByKey;
    const tailDrafts = groupDraftUnits(partition.tail);

    if (!isHistoryReusable(history, partition.history, currentOptions)) {
      const drafts = groupDraftUnits(partition.history);
      // When the tail turn is non-empty none of the history drafts is the last; when the window is empty both segments are empty.
      const total = drafts.length + tailDrafts.length;
      const next = new Map<string, Entry>();
      let clockDependent = false;
      const materialized = drafts.map((draft, index) => {
        const entry = materializeReusing(
          draft,
          index,
          total,
          currentOptions,
          (key) => previousHistoryEntries.get(key) ?? previousTailEntries.get(key),
          next,
        );
        if (entry.clock !== undefined) clockDependent = true;
        return entry.unit;
      });
      historyEntries = next;
      const kept = materialized.filter(shouldKeepRenderUnit);
      // First normalize as "there is still a tail turn unit after"; the case where the tail turn is filtered out is handled in the merge below.
      const units = kept.map((unit, index) =>
        normalizeRenderUnitPosition(unit, index, kept.length + 1, currentOptions),
      );
      history = {
        rows: partition.history,
        draftCount: drafts.length,
        phaseDependent: drafts.some((draft) => !draft.header),
        phase: currentOptions.sessionPhase,
        clockDependent,
        clock: currentOptions.nowMs,
        // When no resolver is passed, isPluginUiPinnedToolRow happens to judge "whether the row is affected by the pin decision".
        pinDependent: drafts.some((draft) =>
          draft.orderedRows.some((row) => isPluginUiPinnedToolRow(row)),
        ),
        resolver: currentOptions.pluginUiPinResolver,
        units,
        cardIndexes: units.flatMap((unit, index) => (hasHighspeedCard(unit) ? [index] : [])),
      };
    }

    const historyDraftCount = history.draftCount;
    const tailNext = new Map<string, Entry>();
    const tailKept = tailDrafts
      .map(
        (draft, index) =>
          materializeReusing(
            draft,
            historyDraftCount + index,
            historyDraftCount + tailDrafts.length,
            currentOptions,
            (key) => previousTailEntries.get(key) ?? previousHistoryEntries.get(key),
            tailNext,
          ).unit,
      )
      .filter(shouldKeepRenderUnit);
    tailEntries = tailNext;
    const historyCount = history.units.length;
    const tailUnits = tailKept.map((unit, index) =>
      normalizeRenderUnitPosition(
        unit,
        historyCount + index,
        historyCount + tailKept.length,
        currentOptions,
      ),
    );

    let historyUnits: readonly ConversationTurnRenderUnit[] = history.units;
    const lastIndex = historyCount - 1;
    if (tailUnits.length === 0 && lastIndex >= 0) {
      if (!history.tailDropped || history.tailDropped.phase !== currentOptions.sessionPhase) {
        // Normalization changes only isLastTurn and the default expansion, and reads only other fields, so doing it once more on an already normalized unit is enough.
        const last = normalizeRenderUnitPosition(
          history.units[lastIndex]!,
          lastIndex,
          historyCount,
          currentOptions,
        );
        history.tailDropped = {
          phase: currentOptions.sessionPhase,
          units:
            last === history.units[lastIndex]
              ? history.units
              : [...history.units.slice(0, -1), last],
        };
      }
      historyUnits = history.tailDropped.units;
    }

    const cardIndexes = history.cardIndexes;
    const marked = markHighspeedOutputFooterUnits(
      [...cardIndexes.map((index) => historyUnits[index]!), ...tailUnits],
      currentOptions.nowMs,
    );
    const historyLookup = (key: string) =>
      previousHistoryFinalByKey.get(key) ?? previousTailFinalByKey.get(key);
    const markedCards = cardIndexes.map((_, index) => reuseFinal(marked[index]!, historyLookup));
    const previousFinal = historyFinal;
    if (
      previousFinal?.base !== historyUnits ||
      cardIndexes.some((unitIndex, index) => previousFinal.units[unitIndex] !== markedCards[index])
    ) {
      const units = historyUnits.map((unit) => reuseFinal(unit, historyLookup));
      cardIndexes.forEach((unitIndex, index) => {
        units[unitIndex] = markedCards[index]!;
      });
      historyFinal = { base: historyUnits, units };
      historyFinalByKey = new Map(units.map((unit) => [unit.key, unit]));
    }
    const tailFinal = marked
      .slice(cardIndexes.length)
      .map((unit) =>
        reuseFinal(
          unit,
          (key) => previousTailFinalByKey.get(key) ?? previousHistoryFinalByKey.get(key),
        ),
      );
    tailFinalByKey = new Map(tailFinal.map((unit) => [unit.key, unit]));
    return { history: historyFinal!.units, tail: tailFinal };
  };
}
