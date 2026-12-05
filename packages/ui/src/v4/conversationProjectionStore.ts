import type { SessionLifecycleSnapshot } from "@spark/shared";
import { getLocalTtftObserver } from "@/v4/telemetry/local-ttft/contract.js";
/* eslint-disable max-lines -- projection/base/recovery/optimistic must share one atomic store state machine, and splitting would reintroduce cross-object races. */
// Per-session projection store (read-only projection store).
// The only writer is the subscription push; the UI is read-only. The client obeys three rules:
//   1. snapshot -> replace as a whole, never merge;
//   2. delta frames are applied only when the range connects (frame.fromSeq === snapshot.seq); on a gap, do not guess and do not cache compensation;
//   3. base and state live and die together - on a gap the state is not polluted, so resubscribe with the current watermark, and the server decides resume/snapshot.
// Apart from the optimistic overlay (pending command display), this store produces no conversation facts.
import {
  applyConversationDeltas,
  isDeterministicContentFault,
  parseConversationTopic,
  PROTOCOL_V4_LIMITS,
  type ConversationDelta,
  SUBSCRIPTION_CONTENT_REJECTED,
  type ConversationRow,
  type ConversationRowsPartition,
  type ConversationSnapshot,
  type ConversationOpenTiming,
  type ConversationTopicFrame,
  type SessionModelTransition,
  type ToolCallRow,
  type TopicFrameDeliveryKind,
} from "@spark/shared/zcode-protocol-v4";
import { logger } from "@/logger.js";
import type { ConversationTurnNavigatorHydrationResult } from "@/v4/conversationTurnNavigatorHelpers.js";
import type { ConversationTransport } from "@/v4/transport.js";
import { ConversationRowPool } from "@/v4/conversationRowSharing.js";
import { uiMemoryDiagnosticsRegistry } from "@/lib/memoryDiagnostics.js";

/**
 * The backoff rhythm after a runtime generation change interrupts subscribe.
 *
 * The CUA Helper cold-start ready triggers recycleUntilStable -> disposeWorkspace to reclaim the agent
 * runtime, and the in-flight subscribe is interrupted by rejectAll. If this transient failure were frozen into status="error",
 * the lazily started agent might not be brought up by anyone after dispose, onRuntimeRestart would not arrive, and the panel could only rely on the user
 * manually clicking "Reconnect". subscribeConversationV4 goes start-if-needed, and resubscribing itself brings up the runtime,
 * so a bounded backoff is done here following the established pattern of sessionsIndexStore.
 */
const RUNTIME_RECYCLE_RETRY_DELAYS_MS = [250, 1_000, 3_000] as const;

/**
 * The grace period of waiting for the authoritative input projection after the accepted ACK.
 *
 * The Core admission ACK does not wait for the TurnStarted/QueueItem/userInput projection; normally these two
 * paths differ by only one renderer/network round-trip. Setting the window to 2s covers normal desktop/mobile
 * latency, and also self-heals as quickly as possible from a half-open channel where "the CLI keeps working and the subscription is completely silent". A timeout only recovers the subscription and does not replay the command.
 */
export const ACCEPTED_INPUT_PROJECTION_GRACE_MS = 2_000;
const ACCEPTED_INPUT_COMMAND_TYPES = new Set(["sendText", "editUserQuery"]);

export function requiresAcceptedInputProjection(type: string): boolean {
  return ACCEPTED_INPUT_COMMAND_TYPES.has(type);
}

/** The lastError shown to the user when backoff is exhausted (the generation-change path with no underlying error object to reference). */
const RUNTIME_RECYCLED_ERROR = "The Spark agent runtime was reclaimed and reconnecting failed";

/** The cause of a recovery flight. Given explicitly only by the call site and not inferred back from state, otherwise the log would mix two causes into one. */
type RecoveryReason =
  | "staleAuthority"
  | "deltasWithoutBase"
  | "applyGap"
  | "contentFault"
  | "assemblyFault"
  | "acceptedInputSilent";

function monotonicNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function roundedDuration(startedAt: number, endedAt: number): number {
  return Math.max(0, Math.round(endedAt - startedAt));
}

/**
 * Whether this is a transient subscribe failure caused by a runtime generation change/reclaim.
 *
 * The known messages all come from the same reclaim: when the transport closes ZCodeProtocolClient.rejectAll interrupts in-flight requests
 * (transport closed), reusing a reclaimed client makes assertNotDisposed return early (client disposed),
 * and the fail-fast when the runtime has not been brought up again (runtime is not running).
 */
function isRuntimeRecycleError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    // A cold subscription may bring up a new runtime itself; after a restart invalidates the in-flight ACK there must still be a bounded resubscribe, and it must not stop at error.
    message.includes("fault.subscription.runtimeRestarted") ||
    message.includes("Spark agent transport closed") ||
    message.includes("ZCode Protocol client disposed") ||
    message.includes("ZCode Protocol client is disposed") ||
    message.includes("Spark Agent runtime is not running")
  );
}

function hasAcceptedInputProjection(
  snapshot: ConversationSnapshot | null,
  commandId: string,
): boolean {
  if (!snapshot) return false;
  if (snapshot.queue.items.some((item) => item.sourceCommandId === commandId)) return true;
  return snapshot.rows.window.some(
    (row) =>
      row.kind === "userInput" && row.origin === "realUser" && row.sourceCommandId === commandId,
  );
}

export type ConversationStoreStatus =
  // subscribe in flight (first connection or resubscribe after a gap).
  | "connecting"
  // Subscribed and frames are continuous.
  | "live"
  // subscribe failed, waiting for retry().
  | "error"
  // Released (after SessionDataLayer unsubscribed), no longer accepts any operation.
  | "closed";

/** An optimistic overlay entry: the command has gone upstream and the server has not yet confirmed it in the projection. */
export interface OptimisticCommand {
  commandId: string;
  type: string;
  issuedAt: number;
}

export interface ConversationStoreState {
  status: ConversationStoreStatus;
  lifecycle?: SessionLifecycleSnapshot;
  projectionReady?: boolean;
  snapshot: ConversationSnapshot | null;
  subscriptionId: string | null;
  lastError: string | null;
  /** Low-frequency Host/CLI timing of the first conversation subscribe; does not enter snapshot facts. */
  openTiming?: ConversationOpenTiming;
  /** Renderer first-frame timing; notified together with the snapshot, so the UI does not read a half-updated diagnostic state. */
  rendererTiming?: SessionOpenRendererTiming;
  optimisticCommands: readonly OptimisticCommand[];
  /** Old rows for display only during an edit resend; they take no part in the authoritative snapshot, commands or recovery decisions. */
  editPresentation: {
    commandId: string;
    logEpoch: string;
    rows: ConversationSnapshot["rows"];
    errorAt: number | null;
  } | null;
  /** loadOlder in-flight marker (guards automatic prefetch against reentry). */
  loadingOlder: boolean;
  /** The terminal plan catalog returned by the CLI's complete valid projection. */
  sessionPlans: readonly ToolCallRow[];
  /** Used only to trigger the plan catalog read-only query; not a conversation protocol fact. */
  planDirectoryRevision: number;
  plansLoading: boolean;
  /**
   * The invalidation generation of the question navigation catalog (turn navigator).
   * The not-enough-queries terminal state used to be judged valid by logEpoch alone, but
   * "whether there are already >=2 navigable queries" is a derived condition that changes with increments, and logEpoch denotes the log generation rather than
   * content being at rest. This revision is incremented on real-user query addition/removal (row.appended/row.upserted hitting a realUser userInput,
   * or the row.removed truncation branch) and on a whole snapshot replacement, invalidating the terminal-state cache.
   */
  turnNavigatorDirectoryRevision: number;
}

export interface SessionOpenRendererTiming {
  rendererPrepareMs?: number;
  initialFrameTransportMs?: number;
  rendererSnapshotApplyMs?: number;
  snapshotAppliedAt?: number;
}

const INITIAL_STATE: ConversationStoreState = {
  status: "connecting",
  snapshot: null,
  subscriptionId: null,
  lastError: null,
  rendererTiming: undefined,
  optimisticCommands: [],
  editPresentation: null,
  loadingOlder: false,
  sessionPlans: [],
  planDirectoryRevision: 0,
  plansLoading: false,
  turnNavigatorDirectoryRevision: 0,
};

const TERMINAL_PLAN_STATUSES: ReadonlySet<ToolCallRow["status"]> = new Set([
  "success",
  "error",
  "cancelled",
]);

function shouldInvalidatePlanDirectory(frame: ConversationTopicFrame): boolean {
  if (frame.payload.kind === "snapshot") return true;
  return frame.payload.deltas.some((delta) => {
    if (delta.op === "row.removed") return true;
    if (delta.op !== "row.appended" && delta.op !== "row.upserted") return false;
    const row = delta.row;
    return (
      row.kind === "toolCall" &&
      row.toolName === "ExitPlanMode" &&
      TERMINAL_PLAN_STATUSES.has(row.status)
    );
  });
}

/**
 * Whether the question navigation catalog needs to be invalidated.
 * The not-enough-queries terminal state used to be judged by logEpoch alone, so after a real-user query was appended within the same epoch
 * it permanently hit the cache. Judgment conditions:
 * - whole snapshot replacement -> true (brand-new state, the terminal state is void);
 * - row.removed -> true (rewind/branch pruning changes the set of navigable queries);
 * - row.appended/row.upserted hitting a realUser userInput -> true (user question added/changed);
 * - other deltas (assistant text, tool, reasoning streaming) -> false, no re-probe is triggered.
 */
function shouldInvalidateTurnNavigatorDirectory(frame: ConversationTopicFrame): boolean {
  if (frame.payload.kind === "snapshot") return true;
  return frame.payload.deltas.some((delta) => {
    if (delta.op === "row.removed") return true;
    if (delta.op !== "row.appended" && delta.op !== "row.upserted") return false;
    const row = delta.row;
    return row.kind === "userInput" && row.origin === "realUser";
  });
}

function logSubagentProjectionTransition(
  topic: string,
  previous: ConversationSnapshot | null,
  next: ConversationSnapshot,
  delivery: "snapshot" | "deltas",
): void {
  const previousIds = previous?.subagents?.running.map((item) => item.childSessionId) ?? [];
  const nextIds = next.subagents?.running.map((item) => item.childSessionId) ?? [];
  if (
    previousIds.length === nextIds.length &&
    previousIds.every((childSessionId, index) => childSessionId === nextIds[index])
  ) {
    return;
  }
  // The root cause of the interaction bug lies in the subscription snapshot handoff, not the React DOM; only when the Agent running set changes
  // record a lightweight identity and watermark, so a local repro can tell a legitimate terminal state from a late snapshot overwrite.
  logger.info("[v4-store] running subagent projection changed", {
    delivery,
    nextBackgroundWorkIds: next.backgroundWorks
      .filter((work) => work.kind === "subagent" && work.status === "running")
      .map((work) => work.childSessionId ?? work.workId),
    nextIds,
    nextSeq: next.seq,
    previousIds,
    previousSeq: previous?.seq ?? null,
    topic,
  });
}

/**
 * More earlier history can be pulled <=> the first row of the window is not the first row of the total order (judged by firstRowId).
 * A pure function shared by the store/component; a missing snapshot / empty window / unknown firstRowId is always false.
 */
export function hasOlderRows(snapshot: ConversationSnapshot | null): boolean {
  if (!snapshot) return false;
  const first = snapshot.rows.window[0];
  if (!first || snapshot.rows.firstRowId === null) return false;
  return first.rowId > snapshot.rows.firstRowId;
}

/**
 * Whether the cold snapshot tail window is cut off in the middle of a turn. turnHeader is the authoritative start of a complete turn; the first row may be
 * a lightBoundary, so one cannot judge only the kind of the first row, and must check whether the first turn already has a header in the current window.
 */
export function shouldAutoLoadIncompleteLeadingTurn(
  snapshot: ConversationSnapshot | null,
  loadingOlder: boolean,
): boolean {
  if (loadingOlder || !hasOlderRows(snapshot) || !snapshot) return false;
  const leadingTurnId = snapshot.rows.window[0]?.turnId;
  if (!leadingTurnId) return false;
  return !snapshot.rows.window.some(
    (row) => row.turnId === leadingTurnId && row.kind === "turnHeader",
  );
}

/**
 * Merge a rows/range result into the local window (merge spec): keyed by rowId, accept only rows
 * before the first row of the window, dedup, then prepend; order key = rowId ascending (guaranteed by the total order).
 * Returns null when there are no rows to merge (the window is unchanged, and the caller does not change the reference).
 */
export function mergeOlderRows(
  window: readonly ConversationRow[],
  fetched: readonly ConversationRow[],
): ConversationRow[] | null {
  const firstRowId = window[0]?.rowId ?? Number.POSITIVE_INFINITY;
  const older = fetched.filter((row) => row.rowId < firstRowId);
  if (older.length === 0) return null;
  return [...older, ...window];
}

/**
 * The "frozen history + tail turn" partition cache of rows.window (see ConversationRowsPartition for the type,
 * spec: docs/ui/chat-virtual-scroll.md "Per-frame derivation cost").
 *
 * Why it is needed: a streaming frame changes only the last turn, but rows is a new array every frame, so the consumer can only compare row by row to know history is unchanged,
 * and the per-frame cost grows linearly with history length. The partition keeps the history segment the same array reference across frames that change only the tail turn,
 * the consumer caches history derivations by reference, and each frame computes only the tail turn.
 *
 * The partition is a pure derived cache of rows, keyed by window array identity: the reader always gets the partition corresponding to the current rows,
 * not a second copy of message state.
 */
const EMPTY_ROWS_PARTITION: ConversationRowsPartition = { history: [], tail: [] };
const rowsPartitions = new WeakMap<readonly ConversationRow[], ConversationRowsPartition>();

export function getConversationRowsPartition(
  rows: readonly ConversationRow[],
): ConversationRowsPartition {
  let partition = rowsPartitions.get(rows);
  if (!partition) {
    partition = splitConversationRows(rows);
    rowsPartitions.set(rows, partition);
  }
  return partition;
}

/**
 * A generic cache on the partition for derivations that scan row by row (spec: docs/ui/chat-virtual-scroll.md "Per-frame derivation cost").
 *
 * Why it is needed: a row-scanning derivation needs constant overhead on streaming frames, so the history segment result is cached by history array reference,
 * each frame computes only the tail segment, and the consumer then merges the two segments. Here only the get/compute/set boilerplate of "caching by row array" is gathered;
 * the merge methods (OR, take the latest, sort and binary search, build an index) all differ and stay in their own consumers.
 * It is used only for deduplication, and cannot stop a newly added derivation from traversing the whole window directly and falling back to O(N).
 *
 * `fn` must depend only on the rows passed in (protocol rows are immutable), and the result is cached by array reference: history keeps its reference between streaming frames,
 * so it is recomputed only when history changes; reading the same tail segment several times within the same frame also computes it once. WeakMap does not extend the array's lifetime.
 */
export function memoizeByRows<T>(
  fn: (rows: readonly ConversationRow[]) => T,
): (rows: readonly ConversationRow[]) => T {
  const results = new WeakMap<readonly ConversationRow[], T>();
  return (rows) => {
    if (!results.has(rows)) results.set(rows, fn(rows));
    return results.get(rows) as T;
  };
}

/**
 * Called after applying a delta frame. When the frame changes only the tail turn the previous history array is reused, at cost O(delta + tail turn);
 * other cases (a new turn starts, an old row updates, rewind into history) are not registered, and the whole window is rebuilt on first read.
 * The judgment relies on the window being ascending by rowId: rowId >= the tail turn's first row means inside the tail turn.
 */
export function advanceConversationRowsPartition(
  previousRows: readonly ConversationRow[],
  nextRows: readonly ConversationRow[],
  deltas: readonly ConversationDelta[],
): void {
  if (nextRows === previousRows) return;
  const previous = rowsPartitions.get(previousRows);
  const tailStartRowId = previous?.tail[0]?.rowId;
  if (!previous || tailStartRowId === undefined) return;
  const isTailTurn = (turnId: string) => previous.tail.some((row) => row.turnId === turnId);
  for (const delta of deltas) {
    switch (delta.op) {
      case "row.appended":
        if (!isTailTurn(delta.row.turnId)) return;
        break;
      case "row.upserted":
        if (delta.row.rowId < tailStartRowId || !isTailTurn(delta.row.turnId)) return;
        break;
      case "row.delta":
        if (delta.rowId < tailStartRowId) return;
        break;
      case "row.removed":
        if (delta.fromRowId <= tailStartRowId) return;
        break;
      default:
        // state / pluginUi / workflowRun deltas do not change rows.
        break;
    }
  }
  rowsPartitions.set(nextRows, {
    history: previous.history,
    tail: nextRows.slice(previous.history.length),
  });
}

/**
 * Tail turn start = the first row of the turn the last row belongs to. If a turn in the tail segment also appears at an earlier position, the start moves forward to there,
 * until the turns of the two segments do not intersect; derivations grouped by turn can therefore be computed in segments and then concatenated. O(N), executed only when history changes.
 */
function splitConversationRows(rows: readonly ConversationRow[]): ConversationRowsPartition {
  const last = rows.at(-1);
  if (!last) return EMPTY_ROWS_PARTITION;
  const firstIndexByTurnId = new Map<string, number>();
  rows.forEach((row, index) => {
    if (!firstIndexByTurnId.has(row.turnId)) firstIndexByTurnId.set(row.turnId, index);
  });
  let start = firstIndexByTurnId.get(last.turnId)!;
  let checkedFrom = rows.length;
  while (start < checkedFrom) {
    let nextStart = start;
    for (let index = start; index < checkedFrom; index += 1) {
      nextStart = Math.min(nextStart, firstIndexByTurnId.get(rows[index]!.turnId)!);
    }
    checkedFrom = start;
    start = nextStart;
  }
  return { history: rows.slice(0, start), tail: rows.slice(start) };
}

/**
 * External store (useSyncExternalStore compatible: subscribe + getState returns a stable reference).
 * The lifecycle is managed by SessionDataLayer (reference counting + keep-warm), and components do not new it directly.
 */
// Memory diagnostic counter: counts the number of live stores and the sum of their rows.window row counts,
// used to observe memory growth of window data. Added at construction and removed on close().
const liveProjectionStores = new Set<ConversationProjectionStore>();
uiMemoryDiagnosticsRegistry.register("projection", () => {
  let rows = 0;
  for (const store of liveProjectionStores) {
    rows += store.countProjectionRows();
  }
  return { stores: liveProjectionStores.size, rows };
});

export class ConversationProjectionStore {
  private state: ConversationStoreState = INITIAL_STATE;
  private readonly listeners = new Set<() => void>();
  private readonly modelTransitionListeners = new Set<
    (transition: SessionModelTransition) => void
  >();
  /** A side-channel listener for live-only deltas (plugin resource notifications); fires only after a delta frame is applied, not for snapshot frames. */
  private readonly liveDeltaListeners = new Set<(deltas: readonly ConversationDelta[]) => void>();
  private observedModelTransitionEventId: string | null = null;
  // Subscription generation: concurrent connects recognize only the latest generation, and an expired result unsubscribes immediately to prevent a dangling server side.
  private generation = 0;
  // While the first subscription has not yet got an ACK, runtime available is only the normal completion signal of the current startup flow;
  // record the in-flight count, to avoid a lifecycle notice starting connect again and creating a subscription replacement race on the same topic.
  private connectInFlight = 0;
  /**
   * The subscribe ACK mode persists until the first logical frame of that generation; it cannot rely only on the synchronous activate stack,
   * because a notification may arrive asynchronously after the ACK Promise resolves.
   */
  private awaitingInitial: { subscriptionId: string; mode: "snapshot" | "resume" } | null = null;
  /** Whether the current subscription's watermark has been proven valid by an old applied base or a logical frame of this generation. */
  private subscriptionHasAppliedBase = false;
  private recovery: {
    subscriptionId: string;
    requestInFlight: boolean;
    ackReceived: boolean;
    validFrameSeen: boolean;
    upgradePending: boolean;
    ackMode: "snapshot" | "resume" | null;
    forceSnapshot: boolean;
    postRecoveryGapPending: boolean;
    frameDeadline: ReturnType<typeof setTimeout> | null;
    /** This flight was started for a deterministic content failure: the terminal state uses contentRejected, and is not mixed into transient statistics. */
    contentFault: boolean;
  } | null = null;
  private readonly offSessionLifecycle: (() => void) | undefined;
  private readonly offAssemblyFault: () => void;
  private readonly offRuntimeRestart: (() => void) | null = null;
  private readonly offRuntimeLifecycle: (() => void) | null = null;
  private runtimeRecycleRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private runtimeRecycleRetryAttempt = 0;
  private sessionOpenRendererTiming: SessionOpenRendererTiming = {};
  private initialSubscribeAckAt: number | null = null;
  private planQueryInFlight = false;
  private planQueryPending = false;
  /** The projection confirmation watchdog for accepted input; it carries no command and generates no local facts. */
  private readonly acceptedInputProjectionTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // The hydrated/not-enough-queries terminal state cache. In the past it was judged valid only by
  // logEpoch, and after a real-user query was appended within the same epoch it still permanently hit. Now
  // directoryRevision is added - real-user query addition/removal increments that revision, making the terminal state invalid and re-probed.
  private turnNavigatorHydrationTerminal:
    | (Extract<
        ConversationTurnNavigatorHydrationResult,
        { status: "hydrated" | "not-enough-queries" }
      > & { directoryRevision: number })
    | null = null;
  private closed = false;

  constructor(
    readonly topic: string,
    private readonly transport: ConversationTransport,
    // Row structural sharing pool (docs/performance/conversation-row-structural-sharing.md);
    // SessionDataLayer injects a pool shared across stores, and when constructed alone it degrades to sharing within the store.
    private readonly rowPool: ConversationRowPool = new ConversationRowPool(),
  ) {
    liveProjectionStores.add(this);
    this.offSessionLifecycle = transport.onSessionLifecycle?.((snapshot) =>
      this.handleSessionLifecycle(snapshot),
    );
    this.offAssemblyFault = transport.onAssemblyFault((fault) => {
      if (fault.topic === this.topic) {
        this.handleAssemblyFault(fault.subscriptionId, fault.deliveryKind, fault.reasonCode);
      }
    });
    // A runtime generation change (CLI process generation change) prefers lifecycle per the sessionsIndexStore convention: at dispose
    // time only unavailable is observable, and onRuntimeRestart waits for the new process to spawn - under lazy start it may never arrive.
    if (transport.onRuntimeLifecycle) {
      this.offRuntimeLifecycle = transport.onRuntimeLifecycle((state) => {
        if (state === "available") this.handleRuntimeAvailable();
        else this.handleRuntimeUnavailable();
      });
      // A proxy handoff is not a runtime generation change, and only the restart channel carries that semantics -
      // ReplaceableConversationTransport.replace() broadcasts only runtimeRestartListeners and sends no
      // lifecycle event. If the restart channel were abandoned entirely here because of "pick one of two", the proxy generation change of a remote workspace
      // would be received by nobody: replace() has already best-effort unsubscribed the old proxy's subscription, yet the store stays in live + the old
      // subscriptionId, the frame stream is silently interrupted and does not self-heal.
      // Recognizing only transportReplaced keeps the two non-overlapping: the underlying runtime restart is forwarded via bindRuntimeRestartListener
      // by calling listener() (reason undefined), and is already taken over by lifecycle's available.
      this.offRuntimeRestart = transport.onRuntimeRestart((reason) => {
        if (reason !== "transportReplaced") return;
        this.handleRuntimeRestart(reason);
      });
    } else {
      this.offRuntimeRestart = transport.onRuntimeRestart((reason) =>
        this.handleRuntimeRestart(reason),
      );
    }
  }

  getState(): ConversationStoreState {
    return this.state;
  }

  getSessionOpenRendererTiming(): SessionOpenRendererTiming {
    return { ...this.sessionOpenRendererTiming };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Subscribe to the delta list after each frame is applied. The use is live-only `pluginUi.*` deltas (they change no rows and do not enter the snapshot),
   * while regular row state is still based on subscribe + getState.
   */
  onLiveDeltas(listener: (deltas: readonly ConversationDelta[]) => void): () => void {
    this.liveDeltaListeners.add(listener);
    return () => this.liveDeltaListeners.delete(listener);
  }

  onOnlineModelTransition(listener: (transition: SessionModelTransition) => void): () => void {
    this.modelTransitionListeners.add(listener);
    return () => this.modelTransitionListeners.delete(listener);
  }

  private setState(patch: Partial<ConversationStoreState>): void {
    const next = { ...this.state, ...patch };
    const edit = next.editPresentation;
    if (
      edit &&
      (next.status === "error" ||
        next.status === "closed" ||
        next.snapshot?.logEpoch !== edit.logEpoch ||
        !next.optimisticCommands.some((command) => command.commandId === edit.commandId) ||
        hasAcceptedInputProjection(next.snapshot, edit.commandId) ||
        (next.snapshot.control.lastError !== null &&
          next.snapshot.control.lastError.at !== edit.errorAt))
    ) {
      // Root cause of the bug: when the branch cut and the replacement arrive in separate frames, displaying the truncation immediately would first shrink and then grow.
      // The authoritative snapshot still advances immediately; the display is handed over only on same-commandId input or an explicit failure/generation change,
      // and the old rows are released in the same notification; whether the replacement has arrived cannot be guessed from an ACK or a timer.
      next.editPresentation = null;
    }
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  /**
   * Initiate/resend the subscription. base comes from the current snapshot watermark (watermark invariant: carried only when truly holding
   * a consistent state of that moment); forceSnapshot is the fallback for when a resume continuation frame still has a gap, dropping base to get a full copy.
   */
  private handleSessionLifecycle(snapshot: SessionLifecycleSnapshot, queried = false): void {
    if (this.closed || snapshot.sessionId !== parseConversationTopic(this.topic)) return;
    const previous = this.state.lifecycle;
    if (previous && snapshot.revision <= previous.revision) return;
    this.setState({ lifecycle: snapshot });
    if (snapshot.state === "stopping" || snapshot.state === "faulted") {
      this.generation += 1;
      this.clearRuntimeRecycleRetry();
      this.discardRecovery();
      this.awaitingInitial = null;
      this.subscriptionHasAppliedBase = false;
      this.setState({
        subscriptionId: null,
        editPresentation: null,
        projectionReady: false,
        status: snapshot.state === "faulted" ? "error" : "connecting",
        lastError: snapshot.lastError?.message ?? null,
      });
      return;
    }
    if (snapshot.state === "unloaded" && snapshot.lastError) {
      this.setState({ status: "error", lastError: snapshot.lastError.message });
      return;
    }
    if (
      !queried &&
      (snapshot.state === "starting" || snapshot.state === "ready") &&
      !this.state.subscriptionId &&
      this.connectInFlight === 0
    ) {
      void this.connect({ forceSnapshot: true });
    }
  }

  async connect(
    options: {
      forceSnapshot?: boolean;
      retryInitialization?: string;
      initialOverflowRetry?: boolean;
      rendererPrepareStartedAt?: number;
    } = {},
  ): Promise<void> {
    if (this.closed) return;
    const generation = ++this.generation;
    this.discardRecovery();
    const snapshot = options.forceSnapshot ? null : this.state.snapshot;
    const connectStartedAt = options.rendererPrepareStartedAt ?? monotonicNow();
    const subscribeStartedAt = monotonicNow();
    logger.lifecycle.info("v4 conversation store connect started", {
      event: "v4.conversation.store.connect.started",
      generation,
      hasBase: Boolean(snapshot),
      module: "ui.v4.conversation_projection_store",
      status: "started",
      topic: this.topic,
    });
    this.sessionOpenRendererTiming = {
      rendererPrepareMs: roundedDuration(connectStartedAt, subscribeStartedAt),
    };
    this.initialSubscribeAckAt = null;
    this.connectInFlight += 1;
    this.setState({
      status: "connecting",
      projectionReady: false,
      rendererTiming: this.sessionOpenRendererTiming,
    });
    try {
      const sessionId = parseConversationTopic(this.topic);
      if (sessionId && this.transport.getSessionLifecycle) {
        const lifecycle = await this.transport.getSessionLifecycle(sessionId);
        if (generation !== this.generation || this.closed) return;
        if (lifecycle) this.handleSessionLifecycle(lifecycle, true);
        if (this.state.lifecycle?.state === "stopping" || this.state.lifecycle?.state === "faulted")
          return;
      }
      const result = await this.transport.subscribe({
        topic: this.topic,
        base: snapshot ? { logEpoch: snapshot.logEpoch, seq: snapshot.seq } : undefined,
        ...(options.retryInitialization
          ? { retryInitialization: options.retryInitialization }
          : {}),
      });
      if (generation !== this.generation || this.closed) {
        // Expired generation: nobody consumes this subscription anymore, unsubscribe immediately.
        logger.lifecycle.warn("v4 conversation store connect ACK became stale", {
          event: "v4.conversation.store.connect.stale_ack",
          generation,
          currentGeneration: this.generation,
          module: "ui.v4.conversation_projection_store",
          status: "failed",
          subscriptionId: result.ack.subscriptionId,
          topic: this.topic,
        });
        void this.transport.unsubscribe(result.ack.subscriptionId);
        return;
      }
      // Root cause of the online fault.subscription.notOwned hang: connect() only calls
      // discardRecovery at initiation, and during the await window of the subscribe ACK the old subscription may still create a same-sub recovery;
      // while the host scope has already silently evicted the old subscription by ownershipKey at the new ACK remember(), so that recovery's
      // in-flight resync is bound to be rejected by notOwned. Discard the old recovery once the generation change succeeds - the new subscription's initial
      // atomically replaces the whole projection and the old recovery flow is meaningless; otherwise its late failure would turn the live new subscription into error.
      this.discardRecovery();
      this.runtimeRecycleRetryAttempt = 0;
      this.initialSubscribeAckAt = monotonicNow();
      this.setState({
        status: "live",
        subscriptionId: result.ack.subscriptionId,
        lastError: null,
        openTiming: result.ack.openTiming,
      });
      this.subscriptionHasAppliedBase = Boolean(
        snapshot && result.ack.mode === "resume" && result.ack.logEpoch === snapshot.logEpoch,
      );
      if (this.subscriptionHasAppliedBase) this.setState({ projectionReady: true });
      // The public result is already ACK-only; initial and online both go through notification.
      // subscriptionId must enter the store first, so that activate can synchronously release the own initial staged in the same read.
      this.awaitingInitial = {
        subscriptionId: result.ack.subscriptionId,
        mode: result.ack.mode,
      };
      this.transport.activate(result.ack.subscriptionId);
      logger.lifecycle.info("v4 conversation store connect completed", {
        durationMs: roundedDuration(subscribeStartedAt, monotonicNow()),
        event: "v4.conversation.store.connect.completed",
        generation,
        logEpoch: result.ack.logEpoch,
        mode: result.ack.mode,
        module: "ui.v4.conversation_projection_store",
        status: "completed",
        subscriptionId: result.ack.subscriptionId,
        topic: this.topic,
      });
    } catch (error) {
      if (generation !== this.generation || this.closed) return;
      const message = error instanceof Error ? error.message : String(error);
      this.awaitingInitial = null;
      this.subscriptionHasAppliedBase = false;
      if (
        message.includes("fault.subscription.initialFrameStagingOverflow") &&
        !options.initialOverflowRetry
      ) {
        // Before the ACK the physical batch is already incomplete and no active same-sub exists yet; only a fresh
        // subscribe can force a snapshot. At most one automatic retry, to avoid a retry storm from an abnormal peer.
        await this.connect({ forceSnapshot: true, initialOverflowRetry: true });
        return;
      }
      if (this.scheduleRuntimeRecycleRetry(error, generation)) {
        logger.lifecycle.warn("v4 conversation store connect retry scheduled", {
          durationMs: roundedDuration(subscribeStartedAt, monotonicNow()),
          errorMessage: message,
          event: "v4.conversation.store.connect.retry_scheduled",
          generation,
          module: "ui.v4.conversation_projection_store",
          status: "retrying",
          topic: this.topic,
        });
        logger.warn(`[v4-store] subscribe ${this.topic} was interrupted by a runtime generation change, backing off and reconnecting: ${message}`);
        return;
      }
      logger.lifecycle.warn("v4 conversation store connect failed", {
        durationMs: roundedDuration(subscribeStartedAt, monotonicNow()),
        errorMessage: message,
        event: "v4.conversation.store.connect.failed",
        generation,
        module: "ui.v4.conversation_projection_store",
        status: "failed",
        topic: this.topic,
      });
      logger.warn(`[v4-store] subscribe ${this.topic} failed: ${message}`);
      this.setState({ status: "error", lastError: message });
    } finally {
      this.connectInFlight -= 1;
      // An old subscribe may arrive late after stopping; when starting/ready has already arrived, continue with one new subscription.
      if (
        generation !== this.generation &&
        !this.closed &&
        this.connectInFlight === 0 &&
        !this.state.subscriptionId &&
        (this.state.lifecycle?.state === "starting" || this.state.lifecycle?.state === "ready")
      ) {
        void this.connect({ forceSnapshot: true });
      }
    }
  }

  private clearRuntimeRecycleRetry(): void {
    if (this.runtimeRecycleRetryTimer === null) return;
    clearTimeout(this.runtimeRecycleRetryTimer);
    this.runtimeRecycleRetryTimer = null;
  }

  /**
   * A subscribe failure caused by a runtime generation change: stay connecting and reconnect with bounded backoff.
   * Returning true means this failure has been taken over, and the caller should not fall into error again.
   */
  private scheduleRuntimeRecycleRetry(error: unknown, generation: number): boolean {
    if (!isRuntimeRecycleError(error)) return false;
    return this.scheduleRuntimeRecycleReconnect(generation);
  }

  /**
   * Bounded backoff reconnect. Resubscribing goes start-if-needed (sparkAgentService.subscribeConversationV4),
   * and can itself bring up the lazily started runtime - this is the only self-healing path when available never arrives.
   * Returning true means taken over, and the caller should not fall into error again.
   */
  private scheduleRuntimeRecycleReconnect(generation: number): boolean {
    if (this.closed) return false;
    const delayMs = RUNTIME_RECYCLE_RETRY_DELAYS_MS[this.runtimeRecycleRetryAttempt];
    if (delayMs === undefined) return false;
    this.runtimeRecycleRetryAttempt += 1;
    this.clearRuntimeRecycleRetry();
    // Keep the old snapshot: the projection is not polluted during the generation change, and a successful reconnect replaces it atomically.
    this.setState({ status: "connecting" });
    this.runtimeRecycleRetryTimer = setTimeout(() => {
      this.runtimeRecycleRetryTimer = null;
      if (this.closed || generation !== this.generation) return;
      void this.connect();
    }, delayMs);
    return true;
  }

  /** On the spot at workspace-dispose: the old runtime is dead, the new one does not exist yet, and resubscribing is not allowed. */
  private handleRuntimeUnavailable(): void {
    if (this.closed) return;
    this.clearRuntimeRecycleRetry();
    this.discardRecovery();
    this.awaitingInitial = null;
    this.subscriptionHasAppliedBase = false;
    this.generation += 1;
    // The old subscriptionId belongs to a dead runtime and must not be unsubscribed again (the host-side owner is already invalid).
    this.setState({
      status: "connecting",
      subscriptionId: null,
      editPresentation: null,
      lifecycle: undefined,
      projectionReady: false,
    });
    // One cannot just go dormant waiting for available: the agent starts lazily, and when nobody brings it up after dispose that signal never arrives,
    // and the panel would spin forever. The backoff reconnect itself brings up the runtime; if available arrives first, reset the counter and reconnect immediately.
    if (this.scheduleRuntimeRecycleReconnect(this.generation)) return;
    // Backoff quota exhausted (the runtime is repeatedly reclaimed): must fall into error to expose the "Reconnect" entry,
    // otherwise connecting without a timer is a permanent spinner, without even a manual retry.
    this.setState({ status: "error", lastError: RUNTIME_RECYCLED_ERROR });
  }

  /** The new runtime is ready: same meaning as onRuntimeRestart, resubscribe with the original watermark. */
  private handleRuntimeAvailable(): void {
    if (this.closed) return;
    this.clearRuntimeRecycleRetry();
    this.runtimeRecycleRetryAttempt = 0;
    if (this.connectInFlight > 0) {
      // A cold-start spawn broadcasts available before the first subscribe ACK
      // returns. If connect were run again immediately here, the server would replace the old subscription by the same connection/topic;
      // the old ACK would then be unsubscribed by the local generation guard, the first-frame handoff would have a race, and the panel might never get a snapshot.
      // The currently in-flight connect is already responsible for completing this startup, and no repeated resubscribe is needed.
      return;
    }
    this.handleRuntimeRestart("runtimeRestart");
  }

  /** The manual retry entry after a subscription failure (where the pane-level "Reconnect" button lands). */
  retry(): Promise<void> {
    this.clearRuntimeRecycleRetry();
    this.runtimeRecycleRetryAttempt = 0;
    const initialization = this.state.snapshot?.runtimeInitialization;
    return this.connect(
      initialization?.status === "failed" ? { retryInitialization: initialization.attemptId } : {},
    );
  }

  /** The epoch/entity authority of a row command/query is invalid; reuse same-sub recovery to converge. */
  recoverFromStaleAuthority(): void {
    this.requestRecovery(false, { reason: "staleAuthority" });
  }

  /** The SessionDataLayer frame routing entry. */
  handleFrame(
    frame: ConversationTopicFrame,
    delivery?: { deliveryKind: TopicFrameDeliveryKind },
  ): void {
    if (this.closed) return;
    // Generation guard: late frames of an old subscription are dropped directly.
    if (frame.subscriptionId !== this.state.subscriptionId) return;
    const awaitingInitial =
      this.awaitingInitial?.subscriptionId === frame.subscriptionId ? this.awaitingInitial : null;
    const deliveryKind = delivery?.deliveryKind ?? "online";
    const frameReceivedAt = monotonicNow();
    // RPC timing cannot prove what a frame is for. Only an initial marked by the publisher consumes
    // awaitingInitial; recovery must clear this state first, to avoid a recovery gap being misjudged as an
    // original subscribe gap and switching to a new subId. A late online duplicate must not consume any gate.
    const initial = deliveryKind === "initial" ? awaitingInitial : null;
    if (initial || (deliveryKind === "recovery" && awaitingInitial)) {
      this.awaitingInitial = null;
    }
    if (deliveryKind === "online" && this.recovery && frame.payload.kind === "snapshot") {
      // The online overflow snapshot is itself a complete authoritative state and can establish an applied base; but it does not pose as a
      // recovery delivery, and the flight still waits for its own recovery frame/ACK to close.
      this.applyFrame(frame, { subscribeMode: null, recovery: false, online: true });
      return;
    }
    if (deliveryKind === "online" && this.recovery) {
      // An online after the recovery reservation may arrive in the same read as the ACK; after the recovery
      // logical frame has been applied, seeing a non-duplicate online, a successor flight must be opened again when the ACK closes.
      if (frame.toSeq > (this.state.snapshot?.seq ?? 0)) {
        this.recovery.postRecoveryGapPending ||= this.recovery.validFrameSeen;
      }
      return;
    }
    if (frame.payload.kind === "deltas" && !this.subscriptionHasAppliedBase) {
      // ACK(snapshot) does not constitute an applied base; after an initial is lost, even if the numeric fromSeq happens
      // to match the old projection, a new-epoch delta must not be spliced onto the old state.
      this.requestRecovery(deliveryKind === "recovery", { reason: "deltasWithoutBase" });
      return;
    }
    this.applyFrame(frame, {
      subscribeMode: initial?.mode ?? null,
      recovery: deliveryKind === "recovery",
      online: deliveryKind === "online",
      frameReceivedAt,
    });
  }

  private applyFrame(
    frame: ConversationTopicFrame,
    context: {
      subscribeMode: "snapshot" | "resume" | null;
      recovery: boolean;
      online: boolean;
      frameReceivedAt?: number;
    },
  ): void {
    if (frame.payload.kind === "snapshot") {
      const hadAppliedBase = this.subscriptionHasAppliedBase;
      const snapshot = this.shareSnapshotRows(frame.payload.snapshot);
      logSubagentProjectionTransition(this.topic, this.state.snapshot, snapshot, "snapshot");
      // Rule 1: replace as a whole, throw away everything in hand for the new (row objects reuse old references by value, the semantics is still whole replacement).
      this.setState({
        snapshot,
        projectionReady: true,
        planDirectoryRevision: this.state.planDirectoryRevision + 1,
        // After a whole snapshot replacement the real-user query set may have changed, so the terminal-state cache must be invalidated.
        turnNavigatorDirectoryRevision: this.state.turnNavigatorDirectoryRevision + 1,
      });
      this.subscriptionHasAppliedBase = true;
      this.reconcileOptimistic(snapshot);
      this.reconcileAcceptedInputProjection(snapshot);
      // Bug cause: when the initial is lost, the publisher allows a complete online snapshot to establish the first
      // applied base; the persistent transition inside it may predate this subscription, and must not pose as a real-time new event.
      // The first frame only seeds the observation baseline, and only later online transitions notify the pane.
      this.observeModelTransition(snapshot, context.online && hadAppliedBase);
      if (context.subscribeMode !== null && context.frameReceivedAt !== undefined) {
        const snapshotAppliedAt = monotonicNow();
        this.sessionOpenRendererTiming = {
          ...this.sessionOpenRendererTiming,
          ...(this.initialSubscribeAckAt === null
            ? {}
            : {
                initialFrameTransportMs: roundedDuration(
                  this.initialSubscribeAckAt,
                  context.frameReceivedAt,
                ),
              }),
          rendererSnapshotApplyMs: roundedDuration(context.frameReceivedAt, snapshotAppliedAt),
          snapshotAppliedAt,
        };
        this.setState({ rendererTiming: this.sessionOpenRendererTiming });
      }
      if (context.recovery) this.markRecoveryFrameSeen();
      return;
    }
    const current = this.state.snapshot;
    // Rule 2a: a late/duplicate logical frame is always silently dropped. If it is an aligned post-ACK
    // recovery `(N,N]`, only the flight is closed, and it is not applied again.
    if (current && frame.toSeq <= current.seq) {
      if (context.recovery) this.markRecoveryFrameSeen();
      return;
    }
    if (!current || frame.fromSeq !== current.seq) {
      // Rule 2: do not guess on a gap. The state itself is still a consistent projection at the moment seq=current.seq (this frame did not touch it),
      // so base is still valid - resubscribing lets the server decide between continuation and a full copy; if the gap happens on the subscribe
      // resume continuation frame (the server already decided once and it still does not connect), drop base and force a snapshot to prevent a loop.
      logger.warn(
        `[v4-store] ${this.topic} frame gap fromSeq=${frame.fromSeq} local=${current?.seq ?? "none"}, resubscribing`,
      );
      if (context.subscribeMode !== null) {
        // If the resume initial of a fresh subscribe still has a gap, the generation-change subscription forces a snapshot; the online/recovery gap of an active
        // subscription stays same-sub.
        void this.connect({ forceSnapshot: true });
      } else {
        this.requestRecovery(context.recovery, { reason: "applyGap" });
      }
      return;
    }
    const applied = applyConversationDeltas(current, frame.payload.deltas);
    // seq is the snapshot-aligned watermark (R-03), and after a delta frame is applied it advances to the right endpoint of the frame.
    const next = this.shareDeltaRows({ ...applied, seq: frame.toSeq }, frame.payload.deltas);
    // Register the partition before setState: when subscribers read the new rows in the same notification, the partition is already ready.
    advanceConversationRowsPartition(current.rows.window, next.rows.window, frame.payload.deltas);
    logSubagentProjectionTransition(this.topic, current, next, "deltas");
    const removedFromRowId = frame.payload.deltas.reduce<number | null>(
      (earliest, delta) =>
        delta.op === "row.removed"
          ? Math.min(earliest ?? delta.fromRowId, delta.fromRowId)
          : earliest,
      null,
    );
    this.setState({
      snapshot: next,
      // row.removed has given an authoritative truncation boundary, so the old branch plan in the cached catalog can be deleted synchronously;
      // the full query keeps being responsible for filling back early plans that lie outside the wire tail but still belong to the current branch.
      ...(removedFromRowId === null
        ? {}
        : {
            sessionPlans: this.state.sessionPlans.filter((row) => row.rowId < removedFromRowId),
          }),
      ...(shouldInvalidatePlanDirectory(frame)
        ? { planDirectoryRevision: this.state.planDirectoryRevision + 1 }
        : {}),
      // Real-user query addition/removal (row.appended/row.upserted hitting a realUser userInput,
      // or the row.removed truncation branch) increments the navigation catalog revision, invalidating the terminal-state cache and allowing a re-probe.
      ...(shouldInvalidateTurnNavigatorDirectory(frame)
        ? {
            turnNavigatorDirectoryRevision: this.state.turnNavigatorDirectoryRevision + 1,
          }
        : {}),
    });
    this.subscriptionHasAppliedBase = true;
    this.reconcileOptimistic(next);
    this.reconcileAcceptedInputProjection(next);
    this.observeModelTransition(next, context.online);
    if (context.online && !context.recovery) getLocalTtftObserver()?.projected(frame);
    if (context.recovery) this.markRecoveryFrameSeen();
    for (const listener of this.liveDeltaListeners) listener(frame.payload.deltas);
  }

  /**
   * Bug cause: all rows of a whole snapshot are newly deserialized objects, and when historical snapshots are retained by a closure chain each holds
   * its own set of large strings (hundreds of copies of the same inputText). Here rows / sub-values that are equal by value are swapped back to the old references in the pool.
   */
  /** History rows pulled back by rows/range share with old rows still alive in the pool (common when scrolling up after a cold open). */
  private shareRows(rows: readonly ConversationRow[]): ConversationRow[] {
    return rows.map((row) => this.rowPool.shareRow(this.topic, row));
  }

  private shareSnapshotRows(snapshot: ConversationSnapshot): ConversationSnapshot {
    const window = this.rowPool.shareWindow(
      this.topic,
      snapshot.rows.window,
      this.state.snapshot?.rows.window,
    );
    return window === snapshot.rows.window
      ? snapshot
      : { ...snapshot, rows: { ...snapshot.rows, window } };
  }

  /** New rows of row.upserted / row.appended are shared; row.delta only registers, to avoid deep comparison on every streaming frame. */
  private shareDeltaRows(
    snapshot: ConversationSnapshot,
    deltas: readonly ConversationDelta[],
  ): ConversationSnapshot {
    const shareIds = new Set<number>();
    const rememberIds = new Set<number>();
    for (const delta of deltas) {
      if (delta.op === "row.upserted" || delta.op === "row.appended") shareIds.add(delta.row.rowId);
      else if (delta.op === "row.delta") rememberIds.add(delta.rowId);
    }
    if (shareIds.size === 0 && rememberIds.size === 0) return snapshot;
    // When the same rowId is both upserted and delta-ed, sharing prevails (consistent with the priority of the original if / else if).
    for (const rowId of shareIds) rememberIds.delete(rowId);
    // Root cause of the bug: it used to forEach the whole window on every frame to find the few rows hit by the delta, so in a long session every frame scanned all history.
    // Sharing between rows does not affect each other (the pool is keyed by topic + rowId), and rowId is unique within the window, so scan once from the tail,
    // and stop once all targets are found; streaming hits are almost all in the tail. When a target is not in the window it degrades to a whole-window scan, same as before.
    const rows = snapshot.rows.window;
    let window: ConversationRow[] | null = null;
    let remaining = shareIds.size + rememberIds.size;
    for (let index = rows.length - 1; index >= 0 && remaining > 0; index -= 1) {
      const row = rows[index]!;
      if (shareIds.has(row.rowId)) {
        remaining -= 1;
        const shared = this.rowPool.shareRow(this.topic, row);
        if (shared !== row) {
          window ??= [...rows];
          window[index] = shared;
        }
      } else if (rememberIds.has(row.rowId)) {
        remaining -= 1;
        this.rowPool.remember(this.topic, row);
      }
    }
    return window === null ? snapshot : { ...snapshot, rows: { ...snapshot.rows, window } };
  }

  private observeModelTransition(snapshot: ConversationSnapshot, online: boolean): void {
    const transition = snapshot.modelTransition;
    const eventId = transition?.eventId ?? null;
    if (eventId === this.observedModelTransitionEventId) return;
    // A persistent transition is replayed with the initial/recovery snapshot; if the ID were recorded only at toast time,
    // a later ordinary online snapshot would mistake the old fallback for a new event. All valid frames update the observation baseline,
    // and only the first real-time online transition notifies the current client.
    this.observedModelTransitionEventId = eventId;
    if (!online || !transition) return;
    for (const listener of this.modelTransitionListeners) listener(transition);
  }

  /** Physical assembly fault: the old projection stays visible, and single-flight recovery runs on the active sub. */
  handleAssemblyFault(
    subscriptionId: string,
    deliveryKind?: TopicFrameDeliveryKind,
    reasonCode?: string,
  ): void {
    if (this.closed || subscriptionId !== this.state.subscriptionId) return;
    if (
      this.awaitingInitial?.subscriptionId === subscriptionId &&
      (deliveryKind === "initial" || deliveryKind === "recovery" || deliveryKind === undefined)
    ) {
      this.awaitingInitial = null;
    }
    // A deterministic content failure does not enter the transient ladder (04-sync closed rule 11): resume would only re-deliver the same batch of deltas,
    // which would be rejected again; deliveryKind does not change the conclusion either - this side cannot understand this content. The only thing that can produce different bytes is
    // a forced snapshot, so jump straight to it, and if it is rejected for content again stop there, rather than burning the subscription on retries that are bound to fail.
    if (isDeterministicContentFault(reasonCode)) {
      this.requestRecovery(true, { contentFault: true, reason: "contentFault" });
      return;
    }
    // A missing/forged deliveryKind arrives as an undefined typed fault; if a recovery is already in flight,
    // it must fail closed/escalate, and a bad recovery must not be treated as an ordinary burst and waited on forever.
    const recoveryFault =
      deliveryKind === "recovery" || (deliveryKind === undefined && this.recovery !== null);
    if (deliveryKind === "online" && this.recovery) {
      this.recovery.postRecoveryGapPending ||= this.recovery.validFrameSeen;
      return;
    }
    this.requestRecovery(recoveryFault, { reason: "assemblyFault" });
  }

  private requestRecovery(
    recoveryEvent = false,
    options: { contentFault?: boolean; reason?: RecoveryReason } = {},
  ): void {
    if (this.closed) return;
    const subscriptionId = this.state.subscriptionId;
    if (!subscriptionId) {
      void this.connect({ forceSnapshot: true });
      return;
    }
    const contentFault = options.contentFault === true;
    const existing = this.recovery;
    if (existing) {
      // Once a content failure has appeared in this flight, the terminal state belongs to the content failure: a later transient fault should not wash it clean.
      if (contentFault) existing.contentFault = true;
      if (!recoveryEvent) return;
      if (existing.forceSnapshot) {
        this.failRecovery("fault.subscription.recoveryFailed");
        return;
      }
      // A recovery logical/fault may precede the ACK Promise continuation; remember the escalation intent,
      // and force a snapshot right after ACK=resume. An ordinary burst gap does not set this marker.
      if (existing.requestInFlight || !existing.ackReceived) {
        existing.upgradePending = true;
        return;
      }
      if (existing.ackMode === "resume") this.issueRecovery(existing, true);
      else this.failRecovery("fault.subscription.recoveryFailed");
      return;
    }
    const recovery = {
      subscriptionId,
      requestInFlight: false,
      ackReceived: false,
      validFrameSeen: false,
      upgradePending: false,
      ackMode: null,
      forceSnapshot: false,
      postRecoveryGapPending: false,
      frameDeadline: null,
      contentFault,
    };
    this.recovery = recovery;
    // The cause of every recovery flight must be attributable. Previously none of the six entry points recorded it, so troubleshooting could only see one
    // resync, unable to tell content rejection, authority invalidation or an apply gap apart - on 2026-11-03 when investigating
    // contentRejected it was stuck exactly at this step. reason comes from the call site, and is not inferred back from state.
    logger.lifecycle.warn("v4 conversation store recovery started", {
      contentFault,
      event: "v4.conversation.store.recovery.started",
      generation: this.generation,
      module: "ui.v4.conversation_projection_store",
      reason: options.reason ?? "unspecified",
      status: "recovering",
      topic: this.topic,
    });
    // A content failure skips the resume tier and forces a snapshot directly; a transient failure still tries resume first on the original ladder.
    this.issueRecovery(recovery, contentFault);
  }

  private issueRecovery(
    recovery: NonNullable<ConversationProjectionStore["recovery"]>,
    forceSnapshot: boolean,
  ): void {
    this.clearRecoveryDeadline(recovery);
    const snapshot = this.state.snapshot;
    const effectiveForceSnapshot = forceSnapshot || !this.subscriptionHasAppliedBase;
    recovery.requestInFlight = true;
    recovery.ackReceived = false;
    recovery.ackMode = null;
    recovery.upgradePending = false;
    recovery.validFrameSeen = false;
    recovery.forceSnapshot = effectiveForceSnapshot;
    recovery.postRecoveryGapPending = false;
    void this.transport
      .resync({
        subscriptionId: recovery.subscriptionId,
        base:
          this.subscriptionHasAppliedBase && snapshot
            ? { logEpoch: snapshot.logEpoch, seq: snapshot.seq }
            : null,
        ...(effectiveForceSnapshot ? { forceSnapshot: true } : {}),
      })
      .then((result) => {
        if (this.closed || this.recovery !== recovery) return;
        if (result.ack.subscriptionId !== recovery.subscriptionId) {
          throw new Error("fault.subscription.resyncGenerationMismatch");
        }
        recovery.requestInFlight = false;
        recovery.ackReceived = true;
        recovery.ackMode = result.ack.mode;
        this.settleRecovery(recovery);
      })
      .catch((error) => {
        if (this.closed || this.recovery !== recovery) return;
        this.clearRecoveryDeadline(recovery);
        this.recovery = null;
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(`[v4-store] resync ${this.topic} failed: ${message}`);
        if (message.includes("fault.subscription.notOwned")) {
          // Production incident: notOwned means some layer no longer recognizes this subscription's
          // ownership (state divergence such as scope generation-change silent eviction or a misplaced unsubscribe), which is a deterministic invalidation
          // rather than a transient fault; stopping at error and waiting for a manual reconnect would leave the session permanently stuck. The local snapshot is still a consistent
          // projection, so a fresh subscribe with the current watermark lets the server decide resume/snapshot (04-sync rule 3),
          // completing self-healing. Special-case only notOwned, to avoid a reconnect storm caused by transient errors.
          void this.connect();
          return;
        }
        this.setState({ status: "error", lastError: message });
      });
  }

  private markRecoveryFrameSeen(): void {
    const recovery = this.recovery;
    if (!recovery) return;
    recovery.validFrameSeen = true;
    this.settleRecovery(recovery);
  }

  private settleRecovery(recovery: NonNullable<ConversationProjectionStore["recovery"]>): void {
    if (this.recovery !== recovery || !recovery.ackReceived || recovery.requestInFlight) return;
    if (recovery.upgradePending) {
      this.clearRecoveryDeadline(recovery);
      if (!recovery.forceSnapshot && recovery.ackMode === "resume") {
        this.issueRecovery(recovery, true);
      } else {
        this.failRecovery("fault.subscription.recoveryFailed");
      }
      return;
    }
    if (recovery.validFrameSeen) {
      this.clearRecoveryDeadline(recovery);
      if (recovery.postRecoveryGapPending) {
        this.issueRecovery(recovery, false);
      } else {
        this.recovery = null;
      }
      return;
    }
    if (recovery.frameDeadline) return;
    recovery.frameDeadline = setTimeout(() => {
      recovery.frameDeadline = null;
      if (this.closed || this.recovery !== recovery || recovery.validFrameSeen) return;
      if (!recovery.forceSnapshot) this.issueRecovery(recovery, true);
      else
        this.failRecovery("fault.subscription.recoveryFrameTimedOut", { contentEligible: false });
    }, PROTOCOL_V4_LIMITS.logicalFrameAssemblyTimeoutMs);
  }

  private clearRecoveryDeadline(
    recovery: NonNullable<ConversationProjectionStore["recovery"]>,
  ): void {
    if (!recovery.frameDeadline) return;
    clearTimeout(recovery.frameDeadline);
    recovery.frameDeadline = null;
  }

  private discardRecovery(): void {
    if (this.recovery) this.clearRecoveryDeadline(this.recovery);
    this.recovery = null;
  }

  /**
   * `contentEligible: false` is for the **timeout** terminal state: a deadline that did not get the recovery frame is a transport symptom, and even if this
   * flight was started by a content failure it should not be relabeled contentRejected - that would also cancel a retry that still makes sense.
   */
  private failRecovery(reasonCode: string, options: { contentEligible?: boolean } = {}): void {
    if (!this.recovery) return;
    // A deterministic content failure and a transport failure must be distinguishable: a reconnect will not improve the former, and when telemetry aggregates by code it should not read a
    // version mismatch as network jitter (see wire-fault.ts for the reasonCode vocabulary).
    const contentFault = this.recovery.contentFault && options.contentEligible !== false;
    const code = contentFault ? SUBSCRIPTION_CONTENT_REJECTED : reasonCode;
    this.discardRecovery();
    // This is the only record of a subscription reaching a terminal state, and what the user sees then is a whole error panel rather than the body. It used to use
    // logger.warn, which is a no-op in production builds, so when a packaged build had an incident the log had neither the rejection nor the terminal state.
    // Go through the lifecycle channel to keep it; the fields are isomorphic with other lifecycle logs in the same file, making aggregation by event easy.
    logger.lifecycle.warn("v4 conversation store recovery fail-closed", {
      contentFault,
      event: "v4.conversation.store.recovery.fail_closed",
      generation: this.generation,
      module: "ui.v4.conversation_projection_store",
      reasonCode: code,
      status: "error",
      topic: this.topic,
    });
    this.setState({ status: "error", lastError: code });
  }

  private handleRuntimeRestart(reason?: "runtimeRestart" | "transportReplaced"): void {
    if (this.closed) return;
    // The transport has already invalidated the old ownership/assembler; the old transport/runtime subId must not be unsubscribed again,
    // subscribe fresh directly, keeping the old snapshot until the new snapshot atomically replaces it.
    this.generation += 1;
    this.discardRecovery();
    this.awaitingInitial = null;
    this.subscriptionHasAppliedBase = false;
    this.setState({
      status: "connecting",
      subscriptionId: null,
      lifecycle: undefined,
      projectionReady: false,
    });
    // A proxy handoff is not a CLI runtime restart; forcing a snapshot would replace the older rows the user has already loaded
    // back with the tail window. The handoff keeps a consistent projection watermark, and the server decides resume or snapshot by
    // logEpoch/seq; a real runtime restart still keeps the full subscribe.
    if (reason === "transportReplaced") void this.connect();
    else void this.connect({ forceSnapshot: true });
  }

  /**
   * loadOlder: use the first row of the window as a cursor to pull one window of older history rows upward and prepend them.
   * - single-flight: repeated calls while in flight are a no-op (loadingOlder guards against reentry);
   * - stale-read guard: results with atLogEpoch != the current snapshot epoch are dropped entirely (across a CLI restart);
   * - the merge is keyed by rowId: naturally consistent with the subscription stream's row.upserted/removed,
   *   and delta frames arriving while in flight are unaffected (they only touch rows >= the window's first row).
   */
  async loadOlder(limit: number = PROTOCOL_V4_LIMITS.snapshotTailWindowRows): Promise<void> {
    if (this.closed || this.state.loadingOlder) return;
    const snapshot = this.state.snapshot;
    if (!hasOlderRows(snapshot) || !snapshot) return;
    const sessionId = parseConversationTopic(this.topic);
    if (!sessionId) return;
    const beforeRowId = snapshot.rows.window[0]?.rowId;
    if (beforeRowId === undefined) return;
    this.setState({ loadingOlder: true });
    try {
      const result = await this.transport.rowsRange({
        sessionId,
        beforeRowId,
        limit,
      });
      if (this.closed) return;
      const current = this.state.snapshot;
      if (!current || result.atLogEpoch !== current.logEpoch) {
        logger.warn(
          `[v4-store] ${this.topic} rows/range epoch mismatch (${result.atLogEpoch}), dropping the whole batch`,
        );
        return;
      }
      // If the cursor becomes invalid while in flight (row.removed truncation / whole replacement by snapshot resync) -> the result is void,
      // to prevent reviving history rows the authoritative side has already removed; the next trigger pulls again by the new window.
      if (current.rows.window[0]?.rowId !== beforeRowId) return;
      const window = mergeOlderRows(current.rows.window, this.shareRows(result.rows));
      if (window === null) return;
      this.setState({
        snapshot: { ...current, rows: { ...current.rows, window } },
      });
    } catch (error) {
      // The query is read-only and resendable: a failure does not enter the error state, and is left for the next trigger to retry.
      logger.warn(
        `[v4-store] rowsRange ${this.topic} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      if (!this.closed) this.setState({ loadingOlder: false });
    }
  }

  /**
   * Full question catalog: along the existing rows/range cursor, fill in the current valid branch in one go.
   *
   * Question navigation used to scan the renderer's tail window directly, so a 1000-turn session showed only
   * the few dozen turns already loaded. Here pages are read up to the protocol limit, but only after all pages succeed is the snapshot swapped once,
   * avoiding rebuilding the timeline render units and two virtualizers every 200 rows.
   */
  async loadAllOlder(): Promise<ConversationTurnNavigatorHydrationResult> {
    const stale = (logEpoch = this.state.snapshot?.logEpoch ?? "unknown") => ({
      status: "stale" as const,
      logEpoch,
    });
    if (this.closed || this.state.loadingOlder) return stale();
    const snapshot = this.state.snapshot;
    if (!snapshot) return stale();
    // The terminal state must match both logEpoch and directoryRevision. logEpoch denotes the log generation,
    // not content being at rest - real-user query addition/removal increments the revision to invalidate the terminal state and allow a re-probe.
    const directoryRevision = this.state.turnNavigatorDirectoryRevision;
    if (
      this.turnNavigatorHydrationTerminal?.logEpoch === snapshot.logEpoch &&
      this.turnNavigatorHydrationTerminal.directoryRevision === directoryRevision
    ) {
      return this.turnNavigatorHydrationTerminal;
    }
    if (!hasOlderRows(snapshot)) return stale(snapshot.logEpoch);
    const sessionId = parseConversationTopic(this.topic);
    const initialBeforeRowId = snapshot.rows.window[0]?.rowId;
    if (!sessionId || initialBeforeRowId === undefined) return stale(snapshot.logEpoch);

    const initialLogEpoch = snapshot.logEpoch;
    const preserveIncompleteLeadingTurn = shouldAutoLoadIncompleteLeadingTurn(snapshot, false);
    const pages: ConversationRow[][] = [];
    let beforeRowId = initialBeforeRowId;
    let committed = false;
    this.setState({ loadingOlder: true });
    logger.debug("[v4-store] The full question outline started pulling history rows", {
      beforeRowId,
      loadedRows: snapshot.rows.window.length,
      sessionId,
      totalRows: snapshot.rows.totalCount,
    });

    try {
      while (true) {
        const result = await this.transport.rowsRange({
          sessionId,
          beforeRowId,
          limit: PROTOCOL_V4_LIMITS.rowsRangeMaxLimit,
        });
        if (this.closed) return stale(initialLogEpoch);
        const current = this.state.snapshot;
        if (
          !current ||
          result.atLogEpoch !== initialLogEpoch ||
          current.logEpoch !== initialLogEpoch ||
          current.rows.window[0]?.rowId !== initialBeforeRowId
        ) {
          logger.warn("[v4-store] The projection cursor became invalid while pulling the full question outline, dropping the whole batch", {
            currentBeforeRowId: current?.rows.window[0]?.rowId,
            expectedBeforeRowId: initialBeforeRowId,
            resultLogEpoch: result.atLogEpoch,
            sessionId,
          });
          return stale(initialLogEpoch);
        }

        const older = result.rows.filter((row) => row.rowId < beforeRowId);
        const nextBeforeRowId = older[0]?.rowId;
        if (nextBeforeRowId === undefined || nextBeforeRowId >= beforeRowId) {
          logger.warn("[v4-store] The full question outline rows/range did not advance the cursor, stopping the pull", {
            beforeRowId,
            hasMore: result.hasMore,
            sessionId,
          });
          return { status: "retryable-failure", logEpoch: initialLogEpoch };
        }
        pages.push(older);
        beforeRowId = nextBeforeRowId;
        if (!result.hasMore) break;
      }

      const current = this.state.snapshot;
      if (
        !current ||
        current.logEpoch !== initialLogEpoch ||
        current.rows.window[0]?.rowId !== initialBeforeRowId
      ) {
        return stale(initialLogEpoch);
      }
      const olderRows = [...pages].reverse().flat();
      const realUserQueryCount = [...olderRows, ...current.rows.window].reduce(
        (count, row) => (row.kind === "userInput" && row.origin === "realUser" ? count + 1 : count),
        0,
      );
      if (realUserQueryCount < 2) {
        if (preserveIncompleteLeadingTurn) {
          const window = mergeOlderRows(current.rows.window, this.shareRows(olderRows));
          if (window === null) return stale(initialLogEpoch);
          committed = true;
          this.setState({
            loadingOlder: false,
            snapshot: { ...current, rows: { ...current.rows, window } },
          });
          // The navigator has already obtained the authoritative rows needed to fill in the first turn, and must commit them before hiding the rail.
          logger.debug("[v4-store] The full question outline has fewer than two queries, keeping the rows filled in the first round", {
            loadedRows: window.length,
            pages: pages.length,
            sessionId,
          });
        }
        // The wire snapshot keeps only the last 60 rows, and 0/1 queries in the tail cannot prove
        // the full branch is also a single query. A wide screen must probe to the branch start; once fewer than two are confirmed, the probe pages are not merged,
        // to avoid keeping the full history resident in the renderer projection for a rail that will not be shown.
        logger.debug("[v4-store] The full question outline has fewer than two queries after the probe", {
          pages: pages.length,
          preservedIncompleteLeadingTurn: preserveIncompleteLeadingTurn,
          realUserQueryCount,
          sessionId,
        });
        const result = {
          status: "not-enough-queries" as const,
          logEpoch: initialLogEpoch,
          directoryRevision,
        };
        this.turnNavigatorHydrationTerminal = result;
        return result;
      }
      const window = mergeOlderRows(current.rows.window, this.shareRows(olderRows));
      if (window === null) return stale(initialLogEpoch);
      committed = true;
      this.setState({
        loadingOlder: false,
        snapshot: { ...current, rows: { ...current.rows, window } },
      });
      logger.debug("[v4-store] The full question outline history rows pull finished", {
        loadedRows: window.length,
        pages: pages.length,
        sessionId,
      });
      const result = {
        status: "hydrated" as const,
        logEpoch: initialLogEpoch,
        directoryRevision,
      };
      this.turnNavigatorHydrationTerminal = result;
      return result;
    } catch (error) {
      logger.warn(
        `[v4-store] Full question outline rowsRange ${this.topic} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { status: "retryable-failure", logEpoch: initialLogEpoch };
    } finally {
      if (!this.closed && !committed) this.setState({ loadingOlder: false });
    }
  }

  /**
   * Merge concurrent plan catalog queries by the local invalidation revision.
   * An old plan may predate the snapshot tail; meanwhile an edit/retry row.removed makes an in-flight
   * query expire immediately, so it must be checked against both revision + epoch, and an old branch plan must not be written back to the UI.
   */
  async refreshPlans(): Promise<void> {
    if (this.closed) return;
    if (this.planQueryInFlight) {
      this.planQueryPending = true;
      return;
    }
    const snapshot = this.state.snapshot;
    const sessionId = parseConversationTopic(this.topic);
    if (!snapshot || !sessionId) return;
    const requestedGeneration = this.generation;
    const requestedRevision = this.state.planDirectoryRevision;
    this.planQueryInFlight = true;
    this.setState({ plansLoading: true });
    try {
      const result = await this.transport.plans({ sessionId });
      if (this.closed) return;
      if (this.generation !== requestedGeneration) return;
      const current = this.state.snapshot;
      if (!current || current.logEpoch !== result.atLogEpoch) {
        return;
      }
      if (this.state.planDirectoryRevision !== requestedRevision) {
        this.planQueryPending = true;
        return;
      }
      this.setState({ sessionPlans: result.plans });
    } catch (error) {
      if (!this.closed) {
        logger.warn(
          `[v4-store] plans ${this.topic} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      this.planQueryInFlight = false;
      if (!this.closed) this.setState({ plansLoading: false });
      if (this.planQueryPending && !this.closed) {
        this.planQueryPending = false;
        void this.refreshPlans();
      }
    }
  }

  /** Register the overlay before the command goes upstream (for the pending/stopping display). */
  markCommandPending(command: OptimisticCommand): void {
    if (this.closed) return;
    const snapshot = this.state.snapshot;
    this.setState({
      optimisticCommands: [...this.state.optimisticCommands, command],
      ...(command.type === "editUserQuery" && snapshot
        ? {
            editPresentation: {
              commandId: command.commandId,
              logEpoch: snapshot.logEpoch,
              rows: snapshot.rows,
              errorAt: snapshot.control.lastError?.at ?? null,
            },
          }
        : {}),
    });
  }

  /** The ACK does not end the in-row submitting state; it is woken by authoritative input handoff, failure, or store close, with no time fallback. */
  waitForEditPresentation(commandId: string): Promise<void> {
    if (this.state.editPresentation?.commandId !== commandId) return Promise.resolve();
    return new Promise((resolve) => {
      const unsubscribe = this.subscribe(() => {
        if (this.state.editPresentation?.commandId === commandId) return;
        unsubscribe();
        resolve();
      });
    });
  }

  /**
   * After ACK accepted/duplicate, register an input command that "must be visible in the authoritative projection".
   *
   * The command RPC and the conversation topic are two independent paths; a gap can be discovered only by receiving a later
   * delta, and if the topic is completely silent after the ACK, the CLI keeps working but the UI never gets the user row.
   * No message is forged here; after a bounded window the existing same-sub recovery is reused; once the authoritative projection shows
   * a queue/user row, the watchdog closes immediately.
   */
  expectAcceptedInputProjection(commandId: string): void {
    if (this.closed || this.acceptedInputProjectionTimers.has(commandId)) return;
    const command = this.state.optimisticCommands.find((item) => item.commandId === commandId);
    if (!command || !requiresAcceptedInputProjection(command.type)) return;
    if (hasAcceptedInputProjection(this.state.snapshot, commandId)) {
      this.settleCommand(commandId);
      return;
    }
    const timer = setTimeout(() => {
      this.acceptedInputProjectionTimers.delete(commandId);
      if (
        this.closed ||
        !this.state.optimisticCommands.some((item) => item.commandId === commandId)
      ) {
        return;
      }
      if (hasAcceptedInputProjection(this.state.snapshot, commandId)) {
        this.settleCommand(commandId);
        return;
      }
      // Likewise originally a logger.warn that was a no-op in production builds: this is the only clue that "accepted input was not projected".
      logger.lifecycle.warn("v4 conversation store accepted input projection silent", {
        commandId,
        event: "v4.conversation.store.accepted_input.silent",
        module: "ui.v4.conversation_projection_store",
        topic: this.topic,
      });
      this.requestRecovery(false, { reason: "acceptedInputSilent" });
    }, ACCEPTED_INPUT_PROJECTION_GRACE_MS);
    this.acceptedInputProjectionTimers.set(commandId, timer);
  }

  private clearAcceptedInputProjectionWatch(commandId: string): void {
    const timer = this.acceptedInputProjectionTimers.get(commandId);
    if (timer !== undefined) clearTimeout(timer);
    this.acceptedInputProjectionTimers.delete(commandId);
  }

  /** Remove the overlay on local settlement such as a command being rejected/failing. */
  settleCommand(commandId: string): void {
    this.clearAcceptedInputProjectionWatch(commandId);
    const remaining = this.state.optimisticCommands.filter(
      (command) => command.commandId !== commandId,
    );
    if (remaining.length !== this.state.optimisticCommands.length) {
      this.setState({ optimisticCommands: remaining });
    }
  }

  // When the server projection shows the same commandId (the pendingCommands / userInput.sourceCommandId anchor), the authoritative side has taken over the display, and the overlay entry retires.
  private reconcileOptimistic(snapshot: ConversationSnapshot): void {
    if (this.state.optimisticCommands.length === 0) return;
    const acknowledged = new Set<string>(
      snapshot.pendingCommands.map((command) => command.commandId),
    );
    const inputProjectionIds = new Set<string>();
    for (const item of snapshot.queue.items) {
      inputProjectionIds.add(item.sourceCommandId);
    }
    for (const row of snapshot.rows.window) {
      if (row.kind === "userInput" && row.sourceCommandId) {
        acknowledged.add(row.sourceCommandId);
        if (row.origin === "realUser") inputProjectionIds.add(row.sourceCommandId);
      }
    }
    const remaining = this.state.optimisticCommands.filter((command) =>
      requiresAcceptedInputProjection(command.type)
        ? !inputProjectionIds.has(command.commandId)
        : !acknowledged.has(command.commandId),
    );
    if (remaining.length !== this.state.optimisticCommands.length) {
      this.setState({ optimisticCommands: remaining });
    }
  }

  private reconcileAcceptedInputProjection(snapshot: ConversationSnapshot): void {
    for (const commandId of this.acceptedInputProjectionTimers.keys()) {
      if (!hasAcceptedInputProjection(snapshot, commandId)) continue;
      this.clearAcceptedInputProjectionWatch(commandId);
      this.settleCommand(commandId);
    }
  }

  /** Memory diagnostic: the current rows.window row count; read-only. */
  countProjectionRows(): number {
    return this.state.snapshot?.rows.window.length ?? 0;
  }

  /** Unsubscribe and terminate this store (called only by SessionDataLayer). */
  async close(options?: { forget?: boolean }): Promise<void> {
    if (this.closed) return;
    liveProjectionStores.delete(this);
    const closeStartedAt = monotonicNow();
    logger.lifecycle.info("v4 conversation store close started", {
      event: "v4.conversation.store.close.started",
      generation: this.generation,
      module: "ui.v4.conversation_projection_store",
      status: "started",
      subscriptionId: this.state.subscriptionId,
      topic: this.topic,
    });
    this.closed = true;
    this.offSessionLifecycle?.();
    this.offAssemblyFault();
    this.offRuntimeRestart?.();
    this.offRuntimeLifecycle?.();
    this.clearRuntimeRecycleRetry();
    for (const timer of this.acceptedInputProjectionTimers.values()) clearTimeout(timer);
    this.acceptedInputProjectionTimers.clear();
    this.modelTransitionListeners.clear();
    this.discardRecovery();
    this.awaitingInitial = null;
    this.subscriptionHasAppliedBase = false;
    this.generation++;
    const { subscriptionId } = this.state;
    this.setState({
      ...(options?.forget ? INITIAL_STATE : {}),
      status: "closed",
      subscriptionId: null,
    });
    if (subscriptionId) {
      try {
        await this.transport.unsubscribe(subscriptionId);
      } catch (error) {
        logger.lifecycle.warn("v4 conversation store close unsubscribe failed", {
          durationMs: roundedDuration(closeStartedAt, monotonicNow()),
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "v4.conversation.store.close.unsubscribe_failed",
          module: "ui.v4.conversation_projection_store",
          status: "failed",
          subscriptionId,
          topic: this.topic,
        });
        logger.warn(`[v4-store] unsubscribe ${this.topic} failed (ignored): ${String(error)}`);
      }
    }
    logger.lifecycle.info("v4 conversation store close completed", {
      durationMs: roundedDuration(closeStartedAt, monotonicNow()),
      event: "v4.conversation.store.close.completed",
      module: "ui.v4.conversation_projection_store",
      status: "completed",
      topic: this.topic,
    });
  }
}
