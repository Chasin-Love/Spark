import { normalizeGenUiInput } from "@spark/core";
import { PERMISSION_FULL_ACCESS_OPTION_ID } from "@spark/shared/zcode-protocol-v4";
// ProductProjection - the CLI authoritative projection second reducer.
// Input: the CLI event log (SessionEvent, the authoritative fact source); output: ConversationDelta[].
// Snapshot advance reuses the protocol-spec apply (applyConversationDeltas) - byte-identical projection evolution and delta stream
// is a construction guarantee, cross-validated by golden tests with independent replay.
//
// Coverage: session/turn lifecycle, streaming text/thinking, the tool-call state machine,
// permission interaction, the turn-steer queue, usage, error states, late terminal rejection,
// compact marker, the goal state machine, fork marker. The transport shell (TopicFrame/subscribe) comes in later slices.
import { pluginInstallRequestPayloadSchema } from "@spark/shared/zcode-protocol-v4";
import type {
  AssistantFeedbackUpdatedPayload,
  HighspeedMetricsUpdatedPayload,
  CompactLifecyclePayload,
  DynamicWorkflowRunProgressPayload,
  HookRunLifecyclePayload,
  ModelCompletePayload,
  ModelNetworkStatusPayload,
  ModelSelectedPayload,
  TurnExecutionModelFallbackPayload,
  ModelStreamingPayload,
  ModelUsage,
  PermissionDeniedPayload,
  PermissionRequestedPayload,
  PermissionResolvedPayload,
  PluginUiAppToolCallRequestedPayload,
  PluginUiResourceListChangedPayload,
  PluginUiResourceUpdatedPayload,
  SessionEvent,
  SessionForkedPayload,
  WorktreeCreatedPayload,
  SessionInputPromotedPayload,
  StreamRecoveryRetryStartedPayload,
  StreamRecoveryStartedPayload,
  StreamingToolLedgerPayload,
  TargetChangedPayload,
  TargetCompletionVerificationPayload,
  ToolCallErrorPayload,
  ToolCallProgressPayload,
  ToolCallResultPayload,
  ToolCallScheduledPayload,
  ToolCallStartedPayload,
  ToolResultDisplayPayload,
  TurnCompletePayload,
  TurnErrorPayload,
  TurnInputIntentMetadata,
  TurnSteerDeliveryChangedPayload,
  TurnSteerDiscardedPayload,
  TurnSteerDispatchChangedPayload,
  TurnSteerDrainedPayload,
  TurnSteerEditLockChangedPayload,
  TurnSteerQueuedPayload,
  UserInputAutoResolutionUpdatedPayload,
  WorkspaceHookAdmissionUpdatedPayload,
  WorkspaceMcpAdmissionUpdatedPayload,
  WorkspaceHookReviewRequestedPayload,
  WorkspaceHookReviewSettledPayload,
  WorkspaceHookReviewSupersededPayload,
} from "@spark/contracts";
import {
  DEFERRED_TOOL_CALL_NAME,
  AMEND_WORKFLOW_TOOL_NAME,
  CREATE_WORKFLOW_TOOL_NAME,
  CoreErrorType,
  ModelErrorCode,
  SessionEventType,
  getModelUsageContextTokens,
} from "@spark/contracts";
import {
  clearSettledOutputPreviews,
  projectToolActivity,
} from "./product-projection-bash-progress.js";
// The single source of review monotonicity adjudication; the projection only implements the "apply policy" (advance/no_current accepted,
// the rest ignored; cleared on cross-flow events like onSessionResumed).
// (Changed to directly import the monotonicity subpath; the discovery barrel re-export
// fails to resolve in the packages/ui Desktop build chain, and the App would not open after restart.)
import {
  WORKFLOW_REFINE_PERMISSION_OPTION_ID,
  SPARK_FILE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS,
  extractPlanStepsFromToolInput,
  extractPlanStepsFromToolOutput,
  isHighspeedProviderId,
  isSparkFileStreamingToolInputPreviewTool,
  isSparkModelRetryRecoveryProgressPayload,
  parseSparkBackgroundTaskNotifications,
  resolveSparkBackgroundTaskControlKind,
  sparkBackgroundTaskNotificationToolUpdateStatus,
  type SparkParsedBackgroundTaskNotification,
} from "@spark/shared";
import { verdictWorkspaceHookReviewRequest } from "@spark/shared/workspace-hook-review-monotonicity";
import type {
  ApiRetryState,
  AssistantTextRow,
  BackgroundWorkSummary,
  ConversationDelta,
  ConversationRow,
  ConversationRowTarget,
  ConversationSnapshot,
  CuaAppIdentity,
  GoalState,
  HookExecutionProjection,
  HookInvocationRow,
  MutableConversationSnapshotAccumulator,
  PendingInteraction,
  QueueItem,
  ReasoningRow,
  RowActions,
  RunningSubagentSummary,
  SessionControl,
  SessionUsageState,
  StatePatch,
  SubagentProjectionState,
  SubagentRow,
  TimelineMarkerPayload,
  TimelineMarkerRow,
  ToolCallDisplay,
  ToolCallRow,
  TurnHeaderRow,
  TurnWorkSegment,
  UserInputQuestionPayload,
  UserInputRow,
  WorkflowRunProgressEnvelope,
} from "@spark/shared/zcode-protocol-v4";
import {
  PROTOCOL_V4_LIMITS,
  applyConversationDeltas,
  applyConversationDeltasMutable,
  createMutableConversationSnapshotAccumulator,
  diffWorkflowRunsState,
  reduceWorkflowRunsState,
  workspaceHookReviewRequestPayloadSchema,
} from "@spark/shared/zcode-protocol-v4";
import {
  SESSION_ALLOW_PERMISSION_OPTION_KIND,
  buildProtocolPermissionOptions,
} from "../permission-options.js";
import { shouldHideInvalidToolCallFromProduct } from "../tool-call-product-visibility.js";
import {
  parseListAppsSnapshot,
  readOfficialCuaAction,
  resolveCuaAppIdentity,
} from "./cua-app-snapshot.js";
import {
  normalizeConversationEvent,
  type CanonicalAssistantSegmentFact,
  type CanonicalConversationFact,
  type CanonicalModelStream,
  type CanonicalOpenSegmentIdentity,
  type CanonicalUserIntentFact,
  type ConversationNormalizationDiagnostic,
} from "./event-normalizer.js";
import {
  MCP_ELICITATION_INTERACTION,
  MCP_ELICITATION_TOOL_NAME,
  mcpElicitationQuestions,
} from "./mcp-elicitation.js";
import {
  buildToolOutput,
  buildTurnHeaderRow,
  mapCompactMarkerOrigin,
  mapCompactMarkerStatus,
  mapGoalStatus,
  mapTurnResultToHeaderState,
  userInputSubmittedConfig,
} from "./projection-rows.js";
import {
  HYDRATION_TRACE_ID,
  availabilityContextOf,
  computeAvailability,
  computeInputRouting,
  createInitialConversationSnapshot,
  deltaBumpsRevision,
} from "./projection-state.js";

type HookInvocationRowContent = Omit<
  HookInvocationRow,
  | "actions"
  | "createdAt"
  | "createdAtSeq"
  | "entityId"
  | "productTurnId"
  | "rowId"
  | "turnId"
  | "visibility"
>;

interface PendingSessionHookInvocation {
  firstEvent: SessionEvent;
  content: HookInvocationRowContent;
}

const HOOK_SCRIPT_RUNNERS = new Set([
  "bash",
  "bun",
  "deno",
  "node",
  "node.exe",
  "powershell",
  "pwsh",
  "python",
  "python3",
  "ruby",
  "sh",
  "zsh",
]);
const USER_PROMPT_HOOK_BLOCK_ERROR_TYPE = "hooks_prompt_block";

function unquoteHookDisplayToken(token: string): string {
  if (token.startsWith('"') && token.endsWith('"')) {
    try {
      return JSON.parse(token) as string;
    } catch {
      return token.slice(1, -1);
    }
  }
  if (token.startsWith("'") && token.endsWith("'")) return token.slice(1, -1);
  return token;
}

function hookCommandLabel(commandDisplay: string): string | undefined {
  const tokens = commandDisplay.match(/"(?:\\.|[^"])*"|'[^']*'|\S+/gu) ?? [];
  const executableToken = tokens[0];
  if (!executableToken) return undefined;
  const executable = unquoteHookDisplayToken(executableToken).split(/[\\/]/u).at(-1);
  if (!executable) return undefined;
  const scriptToken = tokens[1];
  if (!HOOK_SCRIPT_RUNNERS.has(executable.toLowerCase()) || !scriptToken) return executable;
  const script = unquoteHookDisplayToken(scriptToken);
  if (!script || script.startsWith("-")) return executable;
  const scriptName = script.split(/[\\/]/u).at(-1);
  return scriptName ? `${executable} · ${scriptName}` : executable;
}

function hookExecutionDisplayName(
  descriptor: NonNullable<HookRunLifecyclePayload["descriptor"]>,
  hookIndex: number,
): string {
  const executable = hookCommandLabel(descriptor.commandDisplay);
  return (
    descriptor.statusMessage?.trim() ||
    (descriptor.pluginName && executable
      ? `${descriptor.pluginName} · ${executable}`
      : descriptor.pluginName || executable) ||
    `Hook #${hookIndex + 1}`
  );
}

/**
 * config seed: the initial value injected from the runtime truth at projection initialization/cold recovery.
 * Relation to the event write path (ModelSelected / SessionModeChanged): the seed only fills fields "events have not
 * touched yet" - the log replay value always wins ("the final value follows the log").
 */
export interface SessionConfigSeed {
  permissionGrant?: { interactionId: string };
  planEnabled?: boolean;
  modelSelection?: ModelSelectedPayload["modelSelection"];
  provider?: string;
  model?: string;
  thought?: string;
  thoughtLevels?: readonly string[];
  mode?: string;
}

export interface SessionUsageSeed {
  contextWindow: Omit<NonNullable<SessionUsageState["contextWindow"]>, "maxTokens"> & {
    maxTokens: number | null;
  };
  cumulative?: Partial<SessionUsageState["cumulative"]>;
}

interface ContextWindowProjectionState {
  maxTokens: number | null;
  touchedByEvent: boolean;
  usedTokens: number;
}

export interface SessionSubagentsSeed {
  parentMessageIdsByChildId?: Readonly<Record<string, readonly string[]>>;
  revision: number;
  childSessionIds: string[];
  running: RunningSubagentSummary[];
  ended?: NonNullable<SubagentProjectionState["ended"]>;
}

const SUBAGENT_ENDED_PREVIEW_LIMIT = 100;
const SUBAGENT_SUMMARY_PREVIEW_CHARS = 4096;
const SUBAGENT_TITLE_PREVIEW_CHARS = 256;
const SUBAGENT_TYPE_PREVIEW_CHARS = 128;

// The end result is a display preview, not a history catalog; full long results of old sessions once blew up the 16 MiB logical frame.
// live and cold seed share the capacity bound; the complete result stays in the child session.
function boundEndedSubagentPreviews(
  items: NonNullable<SubagentProjectionState["ended"]>,
): NonNullable<SubagentProjectionState["ended"]> {
  return items
    .sort(
      (left, right) =>
        (right.endedAt ?? 0) - (left.endedAt ?? 0) ||
        right.childSessionId.localeCompare(left.childSessionId),
    )
    .slice(0, SUBAGENT_ENDED_PREVIEW_LIMIT)
    .map((item) => ({
      ...item,
      title: item.title.slice(0, SUBAGENT_TITLE_PREVIEW_CHARS),
      subagentType: item.subagentType.slice(0, SUBAGENT_TYPE_PREVIEW_CHARS),
      ...(item.summary === undefined
        ? {}
        : { summary: item.summary.slice(0, SUBAGENT_SUMMARY_PREVIEW_CHARS) }),
    }));
}

export interface StableForkCandidate {
  productTurnId: string;
  transcriptTurnId: string;
  startMessageId: string | null;
  boundaryMessageId: string;
}

function cloneSparseModelSelection(
  selection: ModelSelectedPayload["modelSelection"],
): ModelSelectedPayload["modelSelection"] {
  return {
    providerId: selection.providerId,
    modelId: selection.modelId,
    ...(selection.options ? { options: { ...selection.options } } : {}),
  };
}

function sameSparseModelSelection(
  left: ModelSelectedPayload["modelSelection"] | undefined,
  right: ModelSelectedPayload["modelSelection"] | undefined,
): boolean {
  if (!left || !right) return left === right;
  return (
    left.providerId === right.providerId &&
    left.modelId === right.modelId &&
    left.options?.reasoningLevel === right.options?.reasoningLevel
  );
}

export type StableForkCandidateResolution =
  | { ok: true; candidate: StableForkCandidate }
  | {
      ok: false;
      reasonCode:
        | "guard.forkAssistantOnly"
        | "guard.forkTargetNotStable"
        | "guard.forkTargetAmbiguous"
        | "guard.compactOperationLock";
    };

export interface ConversationEditTarget {
  entityId: string;
  productTurnId: string;
  transcriptMessageId: string;
  coveredByStableCompact: boolean;
  intent: {
    inputOrigin?: "desktop" | "mobile";
    genUiContext?: import("@spark/contracts").TurnInputIntentMetadata["genUiContext"];
    conversationQuotes?: import("@spark/contracts").TurnInputIntentMetadata["conversationQuotes"];
    botGroupSource?: CanonicalUserIntentFact["botGroupSource"];
    kind: "sendText" | "sendGoalCommand";
    text: string;
    sourceCommandId?: string;
    clientId?: string;
    attachments?: CanonicalUserIntentFact["attachments"];
    queueItemId?: string;
    admissionSeq?: number;
    admittedAt?: number;
    requestedDelivery?: "auto" | "startNow" | "queue" | "guide";
    admittedDelivery?: "startNow" | "queue" | "guide";
    fallbackReasonCode?: string;
    modelSelection?: TurnInputIntentMetadata["modelSelection"];
    mode?: TurnInputIntentMetadata["mode"];
    planEnabled?: boolean;
    provenance?: CanonicalUserIntentFact["provenance"];
  };
}

export type ConversationRowTargetAction =
  | "forkAssistant"
  | "editUserQuery"
  | "retryTurn"
  | "applyFileRewind"
  | "fileChanges"
  | "fileRewindPreview"
  | "setAssistantFeedback"
  | "setHighspeedMetrics";

export type ConversationRowTargetResolution =
  | {
      ok: true;
      action: ConversationRowTargetAction;
      row: ConversationRow;
      editTarget?: ConversationEditTarget;
      messageId?: string;
      messageIds?: string[];
    }
  | {
      ok: false;
      status: "stale" | "rejected";
      reasonCode: "proto.staleTarget" | "guard.actionUnavailable";
    };

// Old events have no retryable field; keep the historical UI retryable semantics, but new events must respect an explicit false.
const LEGACY_TURN_ERROR_RECOVERABLE_FALLBACK = true;

function modelRetryReasonCode(
  reason: Extract<ModelNetworkStatusPayload, { type: "model_retry_scheduled" }>["reason"],
): string {
  switch (reason) {
    case "rate_limited":
      return "fault.provider.rateLimited";
    // off-peak queuing (429/3105) is semantically "the upstream asks us to wait"; the UI files it under the rate-limit recoverable form.
    case "offpeak_queued":
      return "fault.provider.rateLimited";
    case "provider_overloaded":
    case "server_error":
      return "fault.provider.serverError";
    case "timeout":
      return "fault.network.timeout";
    case "stream_idle_timeout":
      return "fault.network.sseStalled";
    case "stale_connection":
      return "fault.network.sseDisconnected";
    case "network_error":
      return "fault.network.unreachable";
    case "auth_refresh":
    case "reasoning_signature_repair":
      return "fault.provider.requestFailed";
  }
}

function streamRecoveryReasonCode(
  failureKind: StreamRecoveryStartedPayload["failureKind"],
): string {
  switch (failureKind) {
    case "provider_timeout":
      return "fault.network.timeout";
    case "provider_network_error":
      return "fault.network.unreachable";
    case "provider_stream_error":
      return "fault.network.sseDisconnected";
    case "provider_turn_failed":
    case "unknown":
      return "fault.provider.requestFailed";
  }
}

function positiveInteger(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function nonNegativeInteger(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

interface FileToolInputPreviewState {
  lastPublishedAt: number | null;
  pendingAppend: string;
}

interface HighspeedToolInterval {
  startedAt: number;
  endedAt?: number;
}

type TurnModelBaseline =
  | { kind: "silentInitial" }
  | { kind: "sourceLess" }
  | { kind: "known"; provider: string; model: string; thought: string };

// The declarations below must precede ProductProjection: class field initializers and methods use them; placed after the class, once the module
// instantiates at evaluation time (like a circular import), they would be accessed before declaration and throw ReferenceError.
type RowActionEntry = readonly [key: keyof RowActions, value: RowActions[keyof RowActions]];
/** Key-values written when an action turns on (in write order); all these keys are deleted when it turns off. */
type RowActionGroup = readonly RowActionEntry[];
/** All action groups of one row kind, positionally matching the on/off arguments of nextRowActions. */
type RowActionGroups = readonly [RowActionGroup] | readonly [RowActionGroup, RowActionGroup];

// The actions of each row kind are defined only here: the fast equality check and the slow-path write read the same grouping, so they cannot disagree. The group and in-group key
// order is the write order, deciding the JSON key order of actions; changing the order changes production output.
const TURN_HEADER_ACTION_GROUPS: RowActionGroups = [[["canRewindFiles", true]]];
const USER_INPUT_ACTION_GROUPS: RowActionGroups = [
  [
    ["canEdit", true],
    ["editDisposition", "rewind"],
  ],
];
/** On/off order: canRetry, canFork. */
const ASSISTANT_TEXT_ACTION_GROUPS: RowActionGroups = [[["canRetry", true]], [["canFork", true]]];
const ROW_ACTIONS_UNCHANGED = Symbol("rowActionsUnchanged");

/**
 * Computes the new actions of a row by group on/off; returns ROW_ACTIONS_UNCHANGED when unchanged.
 *
 * Fast equality first, returning directly only when the result is provably unchanged (no object allocation):
 * - no actions before: all groups off (the slow path yields an empty object, normalized to undefined).
 * - actions before: at least one group on (result non-empty), the keys of on groups exist with equal values (assigning the same value does not change key order),
 *   the keys of off groups do not exist (delete does not change the object).
 * Other cases (like deleting a key, or the original object carrying empty-value keys) take the slow path: same spread as the original implementation, per-group set/delete,
 * empty-object normalization and JSON comparison.
 */
function nextRowActions(
  actions: RowActions | undefined,
  groups: RowActionGroups,
  firstOn: boolean,
  secondOn = false,
): RowActions | undefined | typeof ROW_ACTIONS_UNCHANGED {
  // With only one group, secondOn is ignored, so a surplus on/off argument cannot affect equality.
  const anyOn = firstOn || (groups.length > 1 && secondOn);
  if (actions === undefined) {
    if (!anyOn) return ROW_ACTIONS_UNCHANGED;
  } else if (anyOn && groupsAlreadyApplied(actions, groups, firstOn, secondOn)) {
    return ROW_ACTIONS_UNCHANGED;
  }
  const next: Record<string, unknown> = { ...actions };
  for (let index = 0; index < groups.length; index += 1) {
    const on = index === 0 ? firstOn : secondOn;
    for (const [key, value] of groups[index]!) {
      if (on) next[key] = value;
      else delete next[key];
    }
  }
  const result = Object.keys(next).length > 0 ? (next as RowActions) : undefined;
  return JSON.stringify(result) === JSON.stringify(actions) ? ROW_ACTIONS_UNCHANGED : result;
}

function groupsAlreadyApplied(
  actions: RowActions,
  groups: RowActionGroups,
  firstOn: boolean,
  secondOn: boolean,
): boolean {
  for (let index = 0; index < groups.length; index += 1) {
    const on = index === 0 ? firstOn : secondOn;
    for (const [key, value] of groups[index]!) {
      if (
        on ? !Object.hasOwn(actions, key) || actions[key] !== value : Object.hasOwn(actions, key)
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * A Map supporting single-layer transaction rollback, for the ProductProjection atomic event path to share large side tables
 * (docs/v4-refactor/02-projection.md "Atomic event transaction").
 *
 * Performance root cause: the atomic path copied all side tables of the candidate projection per event, and the per-row tables grow linearly with history,
 * costing about 1.7ms per tool event on copying at 10800 rows. Changed to the candidate sharing these tables with the current instance, recording only the
 * pre-write state on the shared instance: undo on reject/throw, discard the record on accept.
 *
 * Rollback must restore iteration order too: rowIdForMessageId etc. take the first match by insertion order. Adding keys and rewriting values of existing keys
 * do not change the relative order of existing keys, so undoing by record works; deleting a key that existed before the transaction (or clear) makes a later reinsert
 * sort to the end, so on the first such delete the complete content at transaction start is restored and saved, and rollback restores the whole table.
 *
 * Only set / delete / clear are intercepted. Value objects are not copied, same as the original shallow copy: callers may only replace values wholesale, not
 * mutate value objects in place.
 */
export class TransactionalMap<K, V> extends Map<K, V> {
  /** null when no transaction is open; key -> whether it existed before the first in-transaction write, and the old value. */
  #firstWrites: Map<K, { existed: boolean; value: V | undefined }> | null = null;
  /** The transaction-start state saved on the first delete of a pre-transaction key; after saving, per-key recording stops. */
  #startState: Map<K, V> | null = null;

  constructor(entries?: Iterable<readonly [K, V]> | null) {
    // entries are not handed to super: the Map constructor calls the overridden set while the private fields are not yet initialized.
    super();
    if (entries) for (const [key, value] of entries) super.set(key, value);
  }

  beginTransaction(): void {
    if (this.#firstWrites !== null) throw new Error("TransactionalMap: transaction already open");
    this.#firstWrites = new Map();
    this.#startState = null;
  }

  commitTransaction(): void {
    this.#firstWrites = null;
    this.#startState = null;
  }

  rollbackTransaction(): void {
    const firstWrites = this.#firstWrites;
    const startState = this.#startState;
    this.#firstWrites = null;
    this.#startState = null;
    if (startState !== null) {
      super.clear();
      for (const [key, value] of startState) super.set(key, value);
      return;
    }
    if (firstWrites === null) return;
    for (const [key, write] of firstWrites) {
      if (write.existed) super.set(key, write.value as V);
      else super.delete(key);
    }
  }

  override set(key: K, value: V): this {
    const firstWrites = this.#firstWrites;
    if (firstWrites !== null && this.#startState === null && !firstWrites.has(key)) {
      firstWrites.set(key, { existed: super.has(key), value: super.get(key) });
    }
    return super.set(key, value);
  }

  override delete(key: K): boolean {
    const firstWrites = this.#firstWrites;
    if (firstWrites !== null && this.#startState === null && super.has(key)) {
      // Keys added in this transaction do not affect the order of existing keys when deleted, so rollback just deletes them again; the rest are pre-transaction keys.
      if (firstWrites.get(key)?.existed !== false) this.#saveStartState(firstWrites);
    }
    return super.delete(key);
  }

  override clear(): void {
    const firstWrites = this.#firstWrites;
    if (firstWrites !== null && this.#startState === null && super.size > 0) {
      this.#saveStartState(firstWrites);
    }
    super.clear();
  }

  #saveStartState(firstWrites: ReadonlyMap<K, { existed: boolean; value: V | undefined }>): void {
    // Up to here only key additions and existing-key rewrites happened, and the relative order of existing keys is unchanged; undoing these two write classes yields the start state.
    const start = new Map<K, V>(this);
    for (const [key, write] of firstWrites) {
      if (write.existed) start.set(key, write.value as V);
      else start.delete(key);
    }
    this.#startState = start;
  }
}

/**
 * Commits or rolls back each shared large side table at the end of an atomic event.
 *
 * Each table in its own try: when one table rollback throws, the rest roll back as usual, and every transaction closes (rollbackTransaction closes the transaction
 * before restoring content), so no leftover transaction makes every later event report "transaction already open" and the projection unusable from then on. The throwing
 * table content may be only partly restored, so after handling, the error is rethrown uniformly for the caller to treat as a projection failure; the original error of
 * reduce or accept is included too, for diagnosis.
 */
function settleTransactions(
  transactions: readonly TransactionalMap<unknown, unknown>[],
  accepted: boolean,
  failure: { error: unknown } | null,
): void {
  const errors: unknown[] = [];
  for (const map of transactions) {
    try {
      if (accepted) map.commitTransaction();
      else map.rollbackTransaction();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 0) return;
  if (failure) errors.push(failure.error);
  throw new AggregateError(errors, "ProductProjection atomic event settle failed");
}

/**
 * Shares one large side table inside the atomic transaction: when already a TransactionalMap, opens the transaction and shares the same instance.
 *
 * When not a TransactionalMap, copies once the original way; the candidate gets a transactionalizable copy, and the current instance switches to it after commit.
 * The normal path never reaches here: rewind rebuild and cold recovery both produce TransactionalMaps directly, and the regression test asserts this per event.
 * It is kept so that when this invariant breaks, the behavior degrades to a full copy (only slower), instead of sharing an unrollbackable plain Map.
 */
function shareForTransaction<K, V>(
  map: Map<K, V>,
  transactions: TransactionalMap<unknown, unknown>[],
): Map<K, V> {
  if (!(map instanceof TransactionalMap)) return new TransactionalMap(map);
  map.beginTransaction();
  transactions.push(map as TransactionalMap<unknown, unknown>);
  return map;
}

export class ProductProjection {
  private snapshot: ConversationSnapshot;
  // The reducer internal rowId lookup must stay in sync with rows.window; cold recovery used to scan the whole table per find,
  // degrading worse with more tool/turn end states. Normal reduction maintains it incrementally; only rewind rebuilds.
  private rowIndexById: Map<number, number> = new TransactionalMap<number, number>();
  private hydrationAccumulator: MutableConversationSnapshotAccumulator | null = null;
  private nextRowId = 1;
  private streamingTextRowId: number | null = null;
  private streamingReasoningRowId: number | null = null;
  // output-token Continue is request-level recovery within the same product turn and must not leak into a new body row.
  // Only the last text row satisfying the length/zero-tool/visual-adjacency conditions is kept here; any real boundary clears it.
  private outputContinuationTextRowId: number | null = null;
  // No main-model step has appeared since the last drained guide: later guides of the same drain merge into the work segment it opened.
  private guideDrainOpen = false;
  private toolRowIdByCallId: Map<string, number> = new TransactionalMap<string, number>();
  private latestListAppsSnapshot = new Map<number, CuaAppIdentity>();
  // The snapshot is authoritative; this Set is only a derived index for the TurnComplete missing-terminal fallback, avoiding a full-table scan per turn.
  private openForegroundToolCallIds = new Set<string>();
  private fileToolInputPreviewByCallId = new Map<string, FileToolInputPreviewState>();
  private liveSubagentStopControlByChildId = new Map<
    string,
    { taskId: string; executionId: string }
  >();
  private subagentRowIdByAgentId = new Map<string, number>();
  // The completion count cannot take the bounded preview; identity, end state, watermark and persistence source are kept, committed with the projection transaction and rebuilt from authoritative facts.
  private subagentOutcomeByChildId: Map<
    string,
    { status: string; endedAt: number; parentMessageIds?: readonly string[] }
  > = new TransactionalMap();
  private workflowOutcomeByRunId: Map<
    string,
    { status: string; sequence: number; replayedSequence?: number }
  > = new TransactionalMap();
  private workflowChildSessionIds: Map<string, true> = new TransactionalMap();
  private completedActivityTotal = 0;

  private hookRowIdByInvocationId = new Map<string, number>();
  // resume SessionStart has no turnId; kept in the CLI projection first, assigned rowId/turnId when the next real user-intent
  // TurnStarted arrives. No session-hooks:* synthetic turn may be constructed.
  private pendingSessionHookInvocations = new Map<string, PendingSessionHookInvocation>();
  // After rewind, the terminal of an async Hook may still arrive late; keep the invocation tombstone, so the deleted old branch
  // is not re-appended by the terminal-only compatibility path for lack of the original row.
  private rewoundHookInvocationIds = new Set<string>();
  // A cold-recovery transcript may contain a ghost child published by an old version whose persistence later failed. After the store seed it
  // must be excluded continuously, not just covered by one snapshot; otherwise the next unrelated event re-materializes it from a history row.
  private invalidSubagentChildSessionIds = new Set<string>();
  // rowId -> authoritative messageId side table. The command payloads of forkAssistant/editUserQuery locate by rowId,
  // but old fork/rewind operations use messageId (the history target) - the bridge layer translates through this table.
  // Not entering the row schema (clients only send rowId; messageId is a server-internal anchor, kept out to avoid polluting the frozen row structure).
  private messageIdByRowId: Map<number, string> = new TransactionalMap<number, string>();
  // After Continue reuses the rowId, the action anchor advances to the last assistant message; the old partial messageId
  // must still hit the same row, for compact coverage, rewind and whole-turn file-fact recovery.
  private outputContinuationRowIdByMessageId = new Map<string, number>();
  private entityIdByRowId: Map<number, string> = new TransactionalMap<number, string>();
  // The canonical command target addresses only by stable entity identity; rowId is only a
  // transient lookup of this materialization, changing across refresh/replay without changing the target identity.
  private editTargetByEntityId: Map<string, ConversationEditTarget> = new TransactionalMap<
    string,
    ConversationEditTarget
  >();
  private currentEditableEntityId: string | null = null;
  private stableCompactCoverageBoundaryRowId: number | null = null;
  private turnHeaderRowIdByTurnId: Map<string, number> = new TransactionalMap<string, number>();
  private compactMarkerRowIdByOperationId = new Map<string, number>();
  // goal verify boundary identity = targetId_goalIteration
  // (verificationId is only an attempt alias - a retry of the same iteration carries a new verificationId,
  // and the old implementation keying by verificationId would grow a second marker).
  private goalVerifyMarkerRowIdByLifecycleKey = new Map<string, number>();
  // queue drain cuts out a new product turn within the same runtimeTurn.
  // runtimeTurnId -> current productTurnId mapping; later events passing turnIdOf
  // file into the latest productTurn. steer (guide) cuts no turn, inlining the current turn.
  private productTurnIdByRuntimeTurnId: Map<string, string> = new TransactionalMap<
    string,
    string
  >();
  private runtimeTurnIdByProductTurnId: Map<string, string> = new TransactionalMap<
    string,
    string
  >();
  private productTurnSplitOrdinalByRuntimeTurnId = new Map<string, number>();
  private currentProductTurnStartedAtMs: number | null = null;
  // The real elapsed time Highspeed share needs is aggregated from CLI events, avoiding split-data loss after the renderer leaves.
  private highspeedModelDurationByTurnId = new Map<string, number>();
  private highspeedToolIntervalsByTurnId = new Map<string, Map<string, HighspeedToolInterval>>();
  // Delivery-semantics side table: recorded at TurnSteerQueued by event payload (or followupMode fallback),
  // deciding cut-turn vs inline at drain; once the ledger lands, the ledger prevails.
  private deliveryByPendingInputId = new Map<string, "guide" | "queue">();
  private currentTurnId: string | null = null;
  // Whether the current runtime turn was established by a model-only TurnStarted (manual /compact,
  // goal continuation and other maintenance turns). The pending of a SessionStart digest must not close onto a maintenance
  // turn; it must wait for the next user-visible real turn.
  private currentTurnStartedModelOnly = false;
  // With contextWindow=null the protocol exposes neither the denominator nor the used amount, but the reducer still keeps the latest context usage,
  // so that when the registry later restores the known capacity, usage is rebuilt atomically instead of wrongly zeroed.
  private contextWindowState: ContextWindowProjectionState = {
    maxTokens: null,
    touchedByEvent: false,
    usedTokens: 0,
  };
  // The modelChange marker is generated "at the start of the next turn".
  // silentInitial keeps a normal Main first turn silent; sourceLess means an explicit empty->X; known keeps the previous turn
  // actually used provider/model. thought is only recorded with the baseline, triggering no model-identity change.
  private lastTurnModel: TurnModelBaseline = { kind: "silentInitial" };
  // New worktree session: WorktreeCreated arrives before the first turn, stashed until the first TurnStarted lands the row at the turn top
  // (docs/git/worktree.md section 6.6.4). With existing turns (a fork child session) it lands directly at the current turn tail.
  private pendingWorktreeCreated: { event: SessionEvent; payload: WorktreeCreatedPayload } | null =
    null;
  // Seed guard: config blocks touched by events (the authoritative log) no longer accept seed overwrite.
  private configModelTouchedByEvent = false;
  // Old ModelSelected carries no capability set; the independent guard lets the runtime seed backfill old logs,
  // while preventing later seeds from overwriting model capabilities a new event already published atomically.
  private configThoughtLevelsTouchedByEvent = false;
  private configModeTouchedByEvent = false;
  // assistant conservation: the count of body streams rejected outside the run period (the gateway marks stale by this).
  private droppedContentStreamEventCount = 0;
  // The read-time legacy fallback must be observable; otherwise, with fields missing after normalizing, it still degrades to "visible but unaddressable".
  private normalizationDiagnostics: ConversationNormalizationDiagnostic[] = [];

  constructor(sessionId: string, logEpoch: string) {
    this.snapshot = {
      ...createInitialConversationSnapshot(sessionId, logEpoch),
      completedActivityCount: 0,
    };
  }

  getSnapshot(): ConversationSnapshot {
    return this.snapshot;
  }

  /** The lifecycle state is independent of the run phase; updates must advance the watermark, so an old base misses no gate. */
  setRuntimeInitialization(
    state: NonNullable<ConversationSnapshot["runtimeInitialization"]>,
    minimumSeq = this.snapshot.seq + 1,
    minimumRevision = this.snapshot.revision + 1,
  ): void {
    this.snapshot = {
      ...this.snapshot,
      runtimeInitialization: state,
      seq: Math.max(this.snapshot.seq, minimumSeq),
      revision: Math.max(this.snapshot.revision, minimumRevision),
    };
  }

  /** The current fact of the original admission owner; changes no CAS revision and is no cold-start recovery queue. */
  setPendingCommands(
    pendingCommands: ConversationSnapshot["pendingCommands"],
    minimumSeq = 0,
  ): ConversationDelta[] {
    this.snapshot = {
      ...this.snapshot,
      pendingCommands,
      seq: Math.max(this.snapshot.seq + 1, minimumSeq),
    };
    return [{ op: "state.updated", patch: { pendingCommands } }];
  }

  /** assistant conservation: the count of rejected body-stream events (>0 = the projection may miss segments, needing re-hydration). */
  getDroppedContentStreamEventCount(): number {
    return this.droppedContentStreamEventCount;
  }

  getNormalizationDiagnostics(): readonly ConversationNormalizationDiagnostic[] {
    return this.normalizationDiagnostics;
  }

  /**
   * Whether this is an append to an already-open streaming row: if yes, returns the appended text for delta estimation (empty string during file-tool throttling), otherwise returns
   * null. Two consumers: the publisher bounded-delta estimation (null takes the candidate-snapshot exact check), and
   * the applyEventInternal actions materialization admission (docs/v4-refactor/02-projection.md "The materialization
   * timing of command actions"). Loosening this check must satisfy the latter constraint too.
   */
  establishedStreamingAppend(event: SessionEvent): string | null {
    if (event.type !== SessionEventType.ModelStreaming || !this.isRunning()) return null;
    const payload = event.payload as ModelStreamingPayload;
    if (payload.kind === "text_delta" && this.streamingTextRowId !== null) return payload.delta;
    if (payload.kind === "reasoning_delta" && this.streamingReasoningRowId !== null) {
      return payload.delta;
    }
    if (
      payload.kind === "tool_input_delta" &&
      this.toolRowIdByCallId.has(String(payload.toolCallId))
    ) {
      const state = this.fileToolInputPreviewByCallId.get(String(payload.toolCallId));
      if (state) {
        if (
          state.lastPublishedAt !== null &&
          this.ms(event) - state.lastPublishedAt <
            SPARK_FILE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS
        ) {
          return "";
        }
        // The upper-bound estimate must include the accumulated in-window suffix; counting only the current delta underestimates the next wire snapshot.
        return `${state.pendingAppend}${payload.delta}`;
      }
      return payload.delta;
    }
    return null;
  }

  /**
   * config seed injection.
   *
   * The initial snapshot config once hardcoded empty provider/model +
   * mode="build", while ModelSelected only followed switchModelConfig, and SessionCreated deliberately
   * produced no delta - the runtime truth (startup default model/project-persisted mode/last selection of a history session) never
   * entered the projection. Consequences: (1) the new-session model selector showed empty; (2) with project-persisted mode=yolo the UI showed
   * build, and clicking yolo hit the handler same-value no-op (judged against the runtime truth), so the UI could never converge -
   * breaking the CAS invariant "revision unchanged <=> no state change".
   *
   * Why fixed this way: the seed changes snapshot.config directly, producing no delta and incrementing no revision/seq -
   * the draft "no visible delta" adjudication stays intact; event-touched blocks are skipped (when the replay order
   * is after the seed, the log value wins). Idempotent: callable repeatedly after ensurePublisher / hydration.
   */
  seedConfig(seed: SessionConfigSeed): void {
    const config = { ...this.snapshot.config };
    let changed = false;
    if (!config.permissionGrant && seed.permissionGrant) {
      config.permissionGrant = seed.permissionGrant;
      changed = true;
    }
    if (!this.configModelTouchedByEvent) {
      if (
        Object.hasOwn(seed, "modelSelection") &&
        !sameSparseModelSelection(config.modelSelection, seed.modelSelection)
      ) {
        // A recovered empty selection also has explicit semantics and must not keep the old selection of historical events just because it is falsy.
        config.modelSelection = seed.modelSelection
          ? cloneSparseModelSelection(seed.modelSelection)
          : undefined;
        changed = true;
      }
      if (seed.provider !== undefined && config.provider !== seed.provider) {
        config.provider = seed.provider;
        changed = true;
      }
      if (seed.model !== undefined && config.model !== seed.model) {
        config.model = seed.model;
        changed = true;
      }
      if (seed.thought !== undefined && config.thought !== seed.thought) {
        config.thought = seed.thought;
        changed = true;
      }
    }
    const seedThoughtLevels = seed.thoughtLevels;
    if (
      !this.configThoughtLevelsTouchedByEvent &&
      seedThoughtLevels !== undefined &&
      (config.thoughtLevels.length !== seedThoughtLevels.length ||
        config.thoughtLevels.some((value, index) => value !== seedThoughtLevels[index]))
    ) {
      config.thoughtLevels = [...seedThoughtLevels];
      changed = true;
    }
    if (!this.configModeTouchedByEvent && seed.mode && config.mode !== seed.mode) {
      config.mode = seed.mode;
      changed = true;
    }
    if (
      !this.configModeTouchedByEvent &&
      seed.planEnabled !== undefined &&
      config.planEnabled !== seed.planEnabled
    ) {
      config.planEnabled = seed.planEnabled;
      changed = true;
    }
    if (changed) {
      this.snapshot = { ...this.snapshot, config };
    }
  }

  /**
   * The read-only seed of the import-share-context source.
   *
   * shared_context is a provider-only message and must not materialize into a user bubble; the source mark goes down
   * through a snapshot additive field, for Desktop to show the persistent hint after opening the new session. The field
   * belongs to no conversation rows and increments no revision/seq, avoiding forging a conversation turn.
   */
  seedSharedContextImport(
    source: ConversationSnapshot["sharedContextImport"] | null | undefined,
  ): void {
    const title = source?.title.trim();
    if (!title) return;
    if (
      this.snapshot.sharedContextImport?.title === title &&
      (source as { contextId?: string }).contextId ===
        (this.snapshot.sharedContextImport as { contextId?: string }).contextId &&
      (source as { status?: string }).status ===
        (this.snapshot.sharedContextImport as { status?: string }).status
    ) {
      return;
    }
    this.snapshot = {
      ...this.snapshot,
      sharedContextImport: {
        ...source,
        title,
      },
    };
  }

  seedUsage(seed: SessionUsageSeed): void {
    const current = this.snapshot.usage;
    const currentContextWindow = current.contextWindow;
    if (currentContextWindow) {
      this.contextWindowState.usedTokens = currentContextWindow.usedTokens;
    }
    // Unknown capacity still has internal usage facts; a late recovery seed must not overwrite the real ModelComplete/Compact watermark.
    if (this.contextWindowState.usedTokens > 0) {
      return;
    }
    const seededContextWindow = seed.contextWindow;
    if (!Number.isFinite(seededContextWindow.usedTokens) || seededContextWindow.usedTokens <= 0) {
      return;
    }
    const cumulative = {
      inputTokens: seed.cumulative?.inputTokens ?? current.cumulative.inputTokens,
      outputTokens: seed.cumulative?.outputTokens ?? current.cumulative.outputTokens,
      cacheReadTokens: seed.cumulative?.cacheReadTokens ?? current.cumulative.cacheReadTokens,
      cacheWriteTokens: seed.cumulative?.cacheWriteTokens ?? current.cumulative.cacheWriteTokens,
    };
    if (this.contextWindowState.touchedByEvent) {
      // Same-class guard: an explicit ModelSelected.contextWindow (including null) is the log-authoritative capacity,
      // and the hydration seed may only backfill more accurate token facts, never overwrite maxTokens or re-show null.
      this.contextWindowState.usedTokens = seededContextWindow.usedTokens;
      this.snapshot = {
        ...this.snapshot,
        usage: {
          contextWindow: currentContextWindow
            ? {
                ...currentContextWindow,
                usedTokens: seededContextWindow.usedTokens,
              }
            : null,
          cumulative,
        },
      };
      return;
    }
    if (
      seededContextWindow.maxTokens !== null &&
      (!Number.isFinite(seededContextWindow.maxTokens) || seededContextWindow.maxTokens <= 0)
    ) {
      return;
    }

    // Synthesized history events carry only a zero-usage placeholder; the seed backfills the real watermark, unknown capacity not blocking internal token retention.
    this.contextWindowState.usedTokens = seededContextWindow.usedTokens;
    this.contextWindowState.maxTokens = seededContextWindow.maxTokens;
    this.snapshot = {
      ...this.snapshot,
      usage: {
        contextWindow:
          seededContextWindow.maxTokens === null
            ? null
            : { ...seededContextWindow, maxTokens: seededContextWindow.maxTokens },
        cumulative,
      },
    };
  }

  /** A full journal digest only fills gaps / updates the watermark, never overwriting newer live facts. */
  seedWorkflowActivityHistory(
    seed: import("@spark/contracts").DynamicWorkflowActivityHistory | null,
  ): void {
    // A read failure must not disguise bounded replay as complete history; a new seed can lift the unknown state.
    this.snapshot = { ...this.snapshot, completedActivityCount: seed === null ? null : 0 };
    if (seed === null) return;
    for (const item of seed.runs) {
      const prior = this.workflowOutcomeByRunId.get(item.runId);
      if (!prior || item.sequence > prior.sequence) {
        this.setWorkflowOutcome(item.runId, {
          ...prior,
          status: item.status,
          sequence: item.sequence,
        });
      }
    }
    for (const childId of seed.childSessionIds) this.markWorkflowChild(childId);
    this.snapshot = { ...this.snapshot, completedActivityCount: this.countCompletedActivities() };
  }

  /**
   * The subagent store-verified seed of cold recovery. The transcript can restore visible rows, but only the session
   * store can prove a child persisted as subagent_child; so before the candidate publisher publishes,
   * this seed replaces the manifest wholesale, and ghost children left by old versions must not enter the UI authoritative state.
   */
  seedSubagents(seed: SessionSubagentsSeed): void {
    const childSessionIds = [...new Set(seed.childSessionIds)];
    const allowed = new Set(childSessionIds);
    this.invalidSubagentChildSessionIds = new Set(
      this.snapshot.rows.window.flatMap((row) =>
        row.kind === "subagent" && row.childSessionId && !allowed.has(row.childSessionId)
          ? [row.childSessionId]
          : [],
      ),
    );
    const running = seed.running
      .filter((item) => allowed.has(item.childSessionId))
      .map((item) => {
        const { stopControl: _stopControl, ...display } = item;
        return display;
      });
    const runningIds = new Set(running.map((item) => item.childSessionId));
    const endedById = new Map(
      (this.snapshot.subagents?.ended ?? []).map((item) => [item.childSessionId, item]),
    );
    // The new SendMessage end state is not inside the parent-session Agent tool part; backfilled by querying the same persisted child.
    for (const item of seed.ended ?? []) {
      const prior = endedById.get(item.childSessionId);
      if (!prior || (item.endedAt ?? 0) > (prior.endedAt ?? 0))
        endedById.set(item.childSessionId, item);
    }
    this.subagentOutcomeByChildId = new TransactionalMap(
      childSessionIds.map((childSessionId) => {
        const item = endedById.get(childSessionId);
        return [
          childSessionId,
          {
            status: runningIds.has(childSessionId) ? "running" : (item?.status ?? "lost"),
            endedAt: runningIds.has(childSessionId) ? 0 : (item?.endedAt ?? 0),
            ...(seed.parentMessageIdsByChildId?.[childSessionId]
              ? { parentMessageIds: [...seed.parentMessageIdsByChildId[childSessionId]] }
              : {}),
          },
        ];
      }),
    );
    const dismissed = this.snapshot.activitySummaryDismissed;
    // Cold recovery replays input first, then backfills the catalog; an old child absent from the replay must also file into history, never reviving this-turn results.
    const archivedSeedIds = (seed.ended ?? [])
      .filter(
        (item) =>
          dismissed &&
          allowed.has(item.childSessionId) &&
          !runningIds.has(item.childSessionId) &&
          (item.endedAt ?? 0) <= dismissed.at,
      )
      .map((item) => item.childSessionId);
    this.snapshot = {
      ...this.snapshot,
      ...(dismissed && archivedSeedIds.length > 0
        ? {
            activitySummaryDismissed: {
              ...dismissed,
              subagentIds: [...new Set([...dismissed.subagentIds, ...archivedSeedIds])],
            },
          }
        : {}),
      subagents: {
        // A non-empty cold manifest must start at least from 1; the renderer uses 0 to tell authoritative state not yet established,
        // otherwise an old session stateRevision=0 would make the child tab invalidation sync permanently skipped.
        revision: Math.max(childSessionIds.length > 0 ? 1 : 0, Math.floor(seed.revision)),
        childSessionIds,
        running,
        endedTotal: Math.max(0, childSessionIds.length - running.length),
        // Cold recovery replays end events first, then validates the persisted catalog; a wholesale replacement once dropped valid ended digests.
        // Only children legal and not re-run are kept; in-session end records stay visible.
        ended: boundEndedSubagentPreviews(
          [...endedById.values()].filter(
            (item) => allowed.has(item.childSessionId) && !runningIds.has(item.childSessionId),
          ),
        ),
      },
    };
    this.completedActivityTotal = this.recountCompletedActivities();
    this.snapshot = { ...this.snapshot, completedActivityCount: this.countCompletedActivities() };
  }

  /**
   * rowId -> authoritative messageId. When the bridge layer executes forkAssistant/editUserQuery it translates the command payload
   * internal rowId into the messageId core needs. An unknown rowId (a non-assistant/user row,
   * or a late one) returns null, and the bridge layer answers rejected accordingly.
   */
  getMessageIdForRow(rowId: number): string | null {
    return this.messageIdByRowId.get(rowId) ?? null;
  }

  getEntityIdForRow(rowId: number): string | null {
    return this.entityIdByRowId.get(rowId) ?? null;
  }

  resolveEditTarget(rowId: number): ConversationEditTarget | null {
    if (!this.isLatestEditableUserRow(rowId)) return null;
    const entityId = this.entityIdByRowId.get(rowId);
    return entityId ? this.resolveEditTargetByEntityId(entityId) : null;
  }

  resolveEditTargetByEntityId(entityId: string): ConversationEditTarget | null {
    if (entityId !== this.currentEditableEntityId) return null;
    const target = this.editTargetByEntityId.get(entityId);
    return target ? { ...target, intent: { ...target.intent } } : null;
  }

  /**
   * The sole resolver of V3 row actions. The display rowId and the stable entityId must both hit the current projection;
   * action availability reads directly from the row.actions generated by the same materialization; handler/preview
   * must never recompute by position, phase or text on their own.
   */
  resolveRowActionTarget(
    target: ConversationRowTarget,
    action: ConversationRowTargetAction,
  ): ConversationRowTargetResolution {
    const row = this.findRow(target.rowId);
    if (!row || this.entityIdByRowId.get(target.rowId) !== target.entityId) {
      return { ok: false, status: "stale", reasonCode: "proto.staleTarget" };
    }
    if (action === "editUserQuery") {
      const editTarget = this.resolveEditTargetByEntityId(target.entityId);
      if (row.actions?.canEdit !== true || !row.actions.editDisposition || !editTarget) {
        return {
          ok: false,
          status: "rejected",
          reasonCode: "guard.actionUnavailable",
        };
      }
      return { ok: true, action, row, editTarget };
    }
    if (action === "retryTurn") {
      const messageId = this.messageIdByRowId.get(row.rowId);
      const userRow = this.snapshot.rows.window.find(
        (candidate) =>
          candidate.turnId === row.turnId &&
          candidate.kind === "userInput" &&
          candidate.origin === "realUser",
      );
      const userEntityId = userRow ? this.entityIdByRowId.get(userRow.rowId) : undefined;
      const editTarget = userEntityId ? this.editTargetByEntityId.get(userEntityId) : undefined;
      if (row.actions?.canRetry !== true || !messageId || !editTarget) {
        return {
          ok: false,
          status: "rejected",
          reasonCode: "guard.actionUnavailable",
        };
      }
      return { ok: true, action, row, messageId, editTarget };
    }
    if (action === "forkAssistant") {
      const messageId = this.messageIdByRowId.get(row.rowId);
      // Row-level eligibility and the session lock are delivered separately (02-projection "Session lock and row-level eligibility"); here the AND of both is taken.
      if (row.actions?.canFork !== true || !this.snapshot.availability.fork.allowed || !messageId) {
        return {
          ok: false,
          status: "rejected",
          reasonCode: "guard.actionUnavailable",
        };
      }
      return { ok: true, action, row, messageId };
    }
    if (action === "setAssistantFeedback") {
      const messageId = this.messageIdByRowId.get(row.rowId);
      if (row.kind !== "assistantText" || !messageId) {
        return {
          ok: false,
          status: "rejected",
          reasonCode: "guard.actionUnavailable",
        };
      }
      return { ok: true, action, row, messageId };
    }
    if (action === "setHighspeedMetrics") {
      const messageId = this.messageIdByRowId.get(row.rowId);
      if (row.kind !== "userInput" || !row.highspeed || !messageId) {
        return {
          ok: false,
          status: "rejected",
          reasonCode: "guard.actionUnavailable",
        };
      }
      return { ok: true, action, row, messageId };
    }
    if (row.kind !== "turnHeader") {
      return {
        ok: false,
        status: "rejected",
        reasonCode: "guard.actionUnavailable",
      };
    }
    if (
      (action === "applyFileRewind" || action === "fileRewindPreview") &&
      (!row.fileChanges ||
        row.actions?.canRewindFiles !== true ||
        // The CLI own snapshot always carries rewindFiles; the schema optional only lets clients stay compatible with old CLIs.
        this.snapshot.availability.rewindFiles?.allowed !== true)
    ) {
      return {
        ok: false,
        status: "rejected",
        reasonCode: "guard.actionUnavailable",
      };
    }
    return {
      ok: true,
      action,
      row,
      messageIds: this.getMessageIdsForTurnRow(row.rowId),
    };
  }

  /**
   * File-digest undo enters by turn rowId; the server resolves all messageIds within the same product turn,
   * covering multi-segment assistants / multiple checkpoints; the UI exposes no internal messageId.
   */
  getMessageIdsForTurnRow(rowId: number): string[] {
    const row = this.findRow(rowId);
    if (!row) return [];
    const messageIds = new Set<string>();
    const runtimeTurnId = this.runtimeTurnIdByProductTurnId.get(row.turnId);
    // Bug cause: a model-only turn generates no visible userInput row, and scanning rows only would miss the
    // hidden user messageId the checkpoint uses. When the new turn has a persisted message, productTurnId
    // is that messageId; with it as the exact anchor, the runtime-turn fallback range needs no widening.
    if (runtimeTurnId && runtimeTurnId !== row.turnId) {
      messageIds.add(row.turnId);
    }
    for (const candidate of this.snapshot.rows.window) {
      if (candidate.turnId !== row.turnId) continue;
      const messageId = this.messageIdByRowId.get(candidate.rowId);
      if (messageId) messageIds.add(messageId);
    }
    for (const [messageId, continuationRowId] of this.outputContinuationRowIdByMessageId) {
      const continuationRow = this.findRow(continuationRowId);
      if (continuationRow?.turnId === row.turnId) messageIds.add(messageId);
    }
    return [...messageIds];
  }

  /**
   * core-side strict validation:
   * whether the rowId is the last assistantText segment of its owning productTurn. The UI (after flattening) already exposes
   * the fork entry only on the last segment; this is the defense gate - the raw command surface/old clients must not fork a middle segment.
   */
  isLatestAssistantSegmentRow(rowId: number): boolean {
    const row = this.findRow(rowId);
    if (row?.kind !== "assistantText") return false;
    for (let index = this.snapshot.rows.window.length - 1; index >= 0; index -= 1) {
      const candidate = this.snapshot.rows.window[index]!;
      if (candidate.kind === "assistantText" && candidate.turnId === row.turnId) {
        return candidate.rowId === rowId;
      }
    }
    return false;
  }

  /**
   * The synchronous projection gate of a running fork: only row/product-turn and message boundaries are resolved here; the full
   * orderedMessageIds are completed by the host from the session-store authoritative order, and the anchor persisted.
   */
  resolveStableForkCandidate(rowId: number): StableForkCandidateResolution {
    if (this.snapshot.control.activeWorks.some((work) => work.kind === "compact")) {
      return { ok: false, reasonCode: "guard.compactOperationLock" };
    }
    const row = this.findRow(rowId);
    if (row?.kind !== "assistantText") {
      return { ok: false, reasonCode: "guard.forkAssistantOnly" };
    }
    const headerRowId = this.turnHeaderRowIdByTurnId.get(row.turnId);
    const header = headerRowId === undefined ? undefined : this.findRow(headerRowId);
    if (
      row.state !== "complete" ||
      row.actions?.canFork !== true ||
      header?.kind !== "turnHeader" ||
      header.state !== "completedSuccess" ||
      !this.isLatestAssistantSegmentRow(rowId)
    ) {
      return { ok: false, reasonCode: "guard.forkTargetNotStable" };
    }
    const boundaryMessageId = this.messageIdByRowId.get(rowId);
    if (!boundaryMessageId) {
      return { ok: false, reasonCode: "guard.forkTargetAmbiguous" };
    }
    const startMessageId =
      this.snapshot.rows.window
        .filter((candidate) => candidate.turnId === row.turnId && candidate.kind === "userInput")
        .map((candidate) => this.messageIdByRowId.get(candidate.rowId))
        .find((messageId): messageId is string => Boolean(messageId)) ?? null;
    return {
      ok: true,
      candidate: {
        productTurnId: row.turnId,
        transcriptTurnId: this.runtimeTurnIdByProductTurnId.get(row.turnId) ?? row.turnId,
        startMessageId,
        boundaryMessageId,
      },
    };
  }

  /** latestAssistantRetryOnly: retry may only point at the timeline-latest assistantText with a realUser cause. */
  isLatestRetryAssistantRow(rowId: number): boolean {
    const row = this.findRow(rowId);
    return Boolean(
      row?.kind === "assistantText" &&
      row.actions?.canRetry === true &&
      this.messageIdByRowId.has(rowId),
    );
  }

  /** latestQueryEditOnly: only the last realUser userInput row in the current projection is editable. */
  isLatestEditableUserRow(rowId: number): boolean {
    const row = this.findRow(rowId);
    return Boolean(
      row?.kind === "userInput" &&
      row.origin === "realUser" &&
      row.actions?.canEdit === true &&
      this.messageIdByRowId.has(rowId),
    );
  }

  /** rowId -> product turnId (the command layer running edit looks back at the store when there is no assistant anchor). */
  getTurnIdForRow(rowId: number): string | null {
    return this.findRow(rowId)?.turnId ?? null;
  }

  /** Applies one authoritative event, returning the delta sequence it produced (possibly empty). */
  applyEvent(event: SessionEvent): ConversationDelta[] {
    return this.applyEventInternal(event, true);
  }

  /**
   * The cold-recovery batch path is only allowed on the not-yet-published candidate projection. After begin, rows.window
   * advances in place, avoiding copying the growing array per event; the publisher does not adopt the candidate before full validation passes.
   */
  beginHydrationReplay(): void {
    if (this.hydrationAccumulator) throw new Error("hydration replay already active");
    // Cold recovery can only rebuild display; historical spawns cannot re-grant the stop capability of in-memory execution.
    this.liveSubagentStopControlByChildId.clear();
    this.hydrationAccumulator = createMutableConversationSnapshotAccumulator(this.snapshot);
    this.snapshot = this.hydrationAccumulator.snapshot;
    this.rowIndexById = this.hydrationAccumulator.rowIndexById;
  }

  applyHydrationEvent(event: SessionEvent): ConversationDelta[] {
    if (!this.hydrationAccumulator) throw new Error("hydration replay is not active");
    return this.applyEventInternal(event, false);
  }

  /**
   * Converges the command actions deferred during the batch onto the current snapshot. actions are derived
   * materialization of the same reducer, incrementing no revision on their own; the structure/guard events triggering their change are already booked.
   */
  completeHydrationReplay(): ConversationDelta[] {
    if (!this.hydrationAccumulator) throw new Error("hydration replay is not active");
    const deltas = this.materializeCommandRowActions([]);
    applyConversationDeltasMutable(this.hydrationAccumulator, deltas);
    this.hydrationAccumulator = null;
    // During batch replay, rowIndexById and the accumulator share one plain Map (mutable apply edits it directly). After the batch it switches to
    // TransactionalMap, keeping "outside hydration, shared tables are always TransactionalMaps" (02-projection "Atomic event transaction").
    this.rowIndexById = new TransactionalMap(this.rowIndexById);
    return deltas;
  }

  private applyEventInternal(
    event: SessionEvent,
    materializeActions: boolean,
  ): ConversationDelta[] {
    if (event.type === SessionEventType.SubagentSpawned) {
      const childSessionId = this.stringPayload(
        event.payload as Record<string, unknown>,
        "childSessionId",
      );
      // A live spawn already passed the core persist-before-publish gate; if it is the legal resume of an old ghost,
      // its eligibility is restored by the new event. During hydration the seed has not yet built the exclusion set, so no historical reference is let through wrongly.
      if (childSessionId) this.invalidSubagentChildSessionIds.delete(childSessionId);
    }
    const runtimeTurnId = String(event.turnId ?? this.currentTurnId ?? "turn-unknown");
    const productTurnId =
      event.type === SessionEventType.TurnStarted
        ? undefined
        : (this.productTurnIdByRuntimeTurnId.get(runtimeTurnId) ?? runtimeTurnId);
    // Taken before reduction, judging "append to an open streaming row" on the same state as the publisher fast path (ingest).
    const streamingAppend = materializeActions && this.establishedStreamingAppend(event) !== null;
    const firstNewRowId = this.nextRowId;
    const reduced =
      event.type === SessionEventType.AssistantFeedbackUpdated
        ? this.onAssistantFeedbackUpdated(event)
        : event.type === SessionEventType.HighspeedMetricsUpdated
          ? this.onHighspeedMetricsUpdated(event)
          : event.type === SessionEventType.TurnExecutionModelFallback
            ? this.onTurnExecutionModelFallback(event)
            : (() => {
                const fact = normalizeConversationEvent(event, {
                  productTurnId,
                  openAssistantSegments: this.openAssistantSegments(),
                });
                this.normalizationDiagnostics.push(...fact.diagnostics);
                return this.reduce(fact);
              })();
    // The previous-turn end details collapse only when the real input is admitted; the authoritative records and run items stay, for catalogs and cold recovery.
    // Goal/Todo are session-resident state, not changing with the Activity display phase.
    const hasNewUserInput = reduced.some(
      (delta) =>
        (delta.op === "row.upserted" || delta.op === "row.appended") &&
        delta.row.kind === "userInput" &&
        delta.row.origin === "realUser" &&
        delta.row.rowId >= firstNewRowId,
    );
    if (hasNewUserInput) {
      const runningChildren = new Set(
        this.snapshot.subagents?.running.map((item) => item.childSessionId),
      );
      reduced.push({
        op: "state.updated",
        patch: {
          activitySummaryDismissed: {
            at: this.ms(event),
            workIds: this.snapshot.backgroundWorks
              .filter((work) => work.status !== "running")
              .map((work) => work.workId),
            subagentIds: (this.snapshot.subagents?.childSessionIds ?? []).filter(
              (id) => !runningChildren.has(id),
            ),
            workflowRunIds: (this.snapshot.workflowRuns?.runs ?? [])
              .filter((run) => run.status !== "running" && run.status !== "pending")
              .map((run) => run.runId),
          },
        },
      });
    }
    // The child lifecycle also modifies the persisted-identity validation/stop-control side tables; a duplicate row may produce no delta, but a legal spawn
    // must still lift the cold-seed ghost exclusion, so judging by visible-row change alone is not enough.
    const rewind = event.payload as {
      scope?: string;
      branchGeneration?: number;
      branchCutAfterMessageId?: string;
      removedMessageIds?: string[];
    };
    const removedMessageIds =
      event.type === SessionEventType.RewindTriggered &&
      (rewind.scope === "conversation" || rewind.scope === "both") &&
      rewind.branchGeneration !== undefined &&
      rewind.branchCutAfterMessageId !== undefined
        ? rewind.removedMessageIds
        : undefined;
    const subagentDeltas =
      removedMessageIds !== undefined ||
      event.type === SessionEventType.SubagentSpawned ||
      event.type === SessionEventType.SubagentStopped ||
      this.shouldMaterializeSubagentProjection(reduced)
        ? this.materializeSubagentProjection(reduced, removedMessageIds)
        : [];
    // Admission precedes TurnStarted; removed only when the same reduction transaction already has an execution/queue fact or a clear failure,
    // never backfilling pending after the ACK, or a fast completion would leave a permanent ghost entry.
    const payload = event.payload as {
      inputId?: string;
      sourceCommandId?: string;
      intent?: { sourceCommandId?: string };
    };
    const pendingCommandId =
      payload.inputId ?? payload.sourceCommandId ?? payload.intent?.sourceCommandId;
    const resolvesPending =
      event.type === SessionEventType.TurnStarted ||
      event.type === SessionEventType.TurnSteerQueued ||
      event.type === SessionEventType.TurnError ||
      event.type === SessionEventType.TurnComplete ||
      event.type === SessionEventType.CompactStarted ||
      event.type === SessionEventType.CompactCompleted ||
      event.type === SessionEventType.CompactFailed;
    const pendingCommands =
      resolvesPending && pendingCommandId
        ? this.snapshot.pendingCommands.filter((command) => command.commandId !== pendingCommandId)
        : this.snapshot.pendingCommands;
    const pendingDeltas: ConversationDelta[] =
      pendingCommands.length !== this.snapshot.pendingCommands.length
        ? [{ op: "state.updated", patch: { pendingCommands } }]
        : [];
    const reducedWithSubagents = [...reduced, ...subagentDeltas, ...pendingDeltas];
    // row, command target and actions must belong to the same materialization transaction.
    // The old implementation maintained only the side-map/latest-row check, with UI actions inferred elsewhere, so cold/tool-only/failed
    // turns showed "entry visible but target unresolvable", and old entries were not revoked when a new target appeared.
    const deltas =
      materializeActions &&
      this.shouldMaterializeCommandRowActions(streamingAppend, reducedWithSubagents)
        ? [...reducedWithSubagents, ...this.materializeCommandRowActions(reducedWithSubagents)]
        : reducedWithSubagents;
    // The result of a child outside the preview also changes the full count; whether the bounded preview changed cannot decide publishing.
    // Derived scalars read at constant cost, committed or rolled back with the index in the current candidate transaction.
    const completedActivityCount = this.countCompletedActivities();
    if (completedActivityCount !== this.snapshot.completedActivityCount) {
      deltas.push({ op: "state.updated", patch: { completedActivityCount } });
    }
    const finalDeltas = this.attachRevision(clearSettledOutputPreviews(deltas));
    if (this.hydrationAccumulator) {
      applyConversationDeltasMutable(this.hydrationAccumulator, finalDeltas);
      this.snapshot.seq = event.sequenceNumber;
    } else {
      const previousRowsLength = this.snapshot.rows.window.length;
      this.snapshot = {
        ...applyConversationDeltas(this.snapshot, finalDeltas),
        seq: event.sequenceNumber,
      };
      this.updateRowIndexAfterImmutableApply(previousRowsLength, finalDeltas);
    }
    this.updateToolIndexesAfterDeltas(finalDeltas);
    return finalDeltas;
  }

  /**
   * Reduces the event on an independent candidate projection, committing atomically only after validation passes.
   *
   * When the projection exceeds the logical frame assembly limit, modifying the current instance first and waiting for
   * the wire encoder to fail would leave the authoritative in-memory state permanently stuck at "cannot send snapshot". On rejection, accept throw or
   * reduction throw, all state of the current instance (including the large side tables shared with the candidate) stays unchanged, and clients can still recover
   * from the last transportable snapshot.
   *
   * `accept` also gets the deltas this event **actually produced**: some event classes can give a reliable upper bound from the delta byte count alone,
   * without serializing the whole candidate snapshot again (the publisher ingest fast path). What is passed is the actual
   * output, not a rehearsal, precisely because rehearsal cannot estimate exactly - the projection stacks subagent mirroring and command
   * actions materialization on top of the reducer, and missing one entry loosens the 16MiB gate.
   *
   * The eight side tables growing by row/turn and the three full activity indexes are no longer copied; the candidate shares them with the current instance, opening a transaction
   * on the shared instance (TransactionalMap): rolled back on rejection, accept throw or reduction throw, committed on accept; per-table handling in
   * settleTransactions. The effect equals copying: after a rejection, content and iteration order of these tables on the current instance stay unchanged. Other fields are copied
   * as before, among which hook invocations, subagents, compact/goal markers and the diagnostics array also grow with history but are usually small.
   *
   * Constraint: accept may only read the passed snapshot and deltas, never call this projection query methods (findRow,
   * resolveRowActionTarget, etc.). While accept runs, the shared large side tables already carry the candidate writes, but the current instance snapshot is still
   * the old one - the two disagree. If accept read the projection, its judgment would rest on a mixed old-new state, and could be wrong
   * whether it finally returns true or false.
   */
  applyEventAtomically(
    event: SessionEvent,
    accept: (snapshot: ConversationSnapshot, deltas: readonly ConversationDelta[]) => boolean,
  ): ConversationDelta[] | null {
    const transactions: TransactionalMap<unknown, unknown>[] = [];
    let accepted = false;
    let failure: { error: unknown } | null = null;
    try {
      const candidate = this.cloneProjection(transactions);
      const deltas = candidate.applyEvent(event);
      if (!accept(candidate.snapshot, deltas)) return null;
      this.adoptProjection(candidate);
      accepted = true;
      return deltas;
    } catch (error) {
      failure = { error };
      throw error;
    } finally {
      settleTransactions(transactions, accepted, failure);
    }
  }

  private cloneProjection(transactions: TransactionalMap<unknown, unknown>[]): ProductProjection {
    const share = <K, V>(map: Map<K, V>): Map<K, V> => shareForTransaction(map, transactions);
    const clone = Object.create(ProductProjection.prototype) as ProductProjection;
    clone.snapshot = this.snapshot;
    clone.rowIndexById = share(this.rowIndexById);
    clone.hydrationAccumulator = null;
    clone.nextRowId = this.nextRowId;
    clone.streamingTextRowId = this.streamingTextRowId;
    clone.streamingReasoningRowId = this.streamingReasoningRowId;
    clone.outputContinuationTextRowId = this.outputContinuationTextRowId;
    clone.guideDrainOpen = this.guideDrainOpen;
    clone.toolRowIdByCallId = share(this.toolRowIdByCallId);
    // Live publishing goes through the atomic clone per event; missing that side table would lose a successful list_apps snapshot at commit.
    clone.latestListAppsSnapshot = new Map(this.latestListAppsSnapshot);
    clone.openForegroundToolCallIds = new Set(this.openForegroundToolCallIds);
    clone.fileToolInputPreviewByCallId = new Map(
      [...this.fileToolInputPreviewByCallId].map(([toolCallId, state]) => [
        toolCallId,
        { ...state },
      ]),
    );
    clone.subagentRowIdByAgentId = new Map(this.subagentRowIdByAgentId);
    clone.subagentOutcomeByChildId = share(this.subagentOutcomeByChildId);
    clone.workflowOutcomeByRunId = share(this.workflowOutcomeByRunId);
    clone.workflowChildSessionIds = share(this.workflowChildSessionIds);
    clone.completedActivityTotal = this.completedActivityTotal;
    clone.liveSubagentStopControlByChildId = new Map(this.liveSubagentStopControlByChildId);
    clone.hookRowIdByInvocationId = new Map(this.hookRowIdByInvocationId);
    clone.pendingSessionHookInvocations = new Map(
      [...this.pendingSessionHookInvocations].map(([invocationId, pending]) => [
        invocationId,
        {
          firstEvent: pending.firstEvent,
          content: {
            ...pending.content,
            executions: pending.content.executions.map((execution) => ({ ...execution })),
          },
        },
      ]),
    );
    clone.rewoundHookInvocationIds = new Set(this.rewoundHookInvocationIds);
    clone.invalidSubagentChildSessionIds = new Set(this.invalidSubagentChildSessionIds);
    clone.messageIdByRowId = share(this.messageIdByRowId);
    clone.outputContinuationRowIdByMessageId = new Map(this.outputContinuationRowIdByMessageId);
    clone.entityIdByRowId = share(this.entityIdByRowId);
    clone.editTargetByEntityId = share(this.editTargetByEntityId);
    clone.currentEditableEntityId = this.currentEditableEntityId;
    clone.stableCompactCoverageBoundaryRowId = this.stableCompactCoverageBoundaryRowId;
    clone.turnHeaderRowIdByTurnId = share(this.turnHeaderRowIdByTurnId);
    clone.compactMarkerRowIdByOperationId = new Map(this.compactMarkerRowIdByOperationId);
    clone.goalVerifyMarkerRowIdByLifecycleKey = new Map(this.goalVerifyMarkerRowIdByLifecycleKey);
    clone.productTurnIdByRuntimeTurnId = share(this.productTurnIdByRuntimeTurnId);
    clone.runtimeTurnIdByProductTurnId = share(this.runtimeTurnIdByProductTurnId);
    clone.productTurnSplitOrdinalByRuntimeTurnId = new Map(
      this.productTurnSplitOrdinalByRuntimeTurnId,
    );
    clone.currentProductTurnStartedAtMs = this.currentProductTurnStartedAtMs;
    clone.highspeedModelDurationByTurnId = new Map(this.highspeedModelDurationByTurnId);
    clone.highspeedToolIntervalsByTurnId = new Map(
      [...this.highspeedToolIntervalsByTurnId].map(([turnId, intervals]) => [
        turnId,
        new Map([...intervals].map(([toolCallId, interval]) => [toolCallId, { ...interval }])),
      ]),
    );
    clone.deliveryByPendingInputId = new Map(this.deliveryByPendingInputId);
    clone.currentTurnId = this.currentTurnId;
    clone.currentTurnStartedModelOnly = this.currentTurnStartedModelOnly;
    clone.contextWindowState = { ...this.contextWindowState };
    clone.lastTurnModel = { ...this.lastTurnModel };
    clone.pendingWorktreeCreated = this.pendingWorktreeCreated;
    clone.configModelTouchedByEvent = this.configModelTouchedByEvent;
    clone.configThoughtLevelsTouchedByEvent = this.configThoughtLevelsTouchedByEvent;
    clone.configModeTouchedByEvent = this.configModeTouchedByEvent;
    clone.droppedContentStreamEventCount = this.droppedContentStreamEventCount;
    clone.normalizationDiagnostics = [...this.normalizationDiagnostics];
    return clone;
  }

  private adoptProjection(candidate: ProductProjection): void {
    this.snapshot = candidate.snapshot;
    this.rowIndexById = candidate.rowIndexById;
    this.hydrationAccumulator = null;
    this.nextRowId = candidate.nextRowId;
    this.streamingTextRowId = candidate.streamingTextRowId;
    this.streamingReasoningRowId = candidate.streamingReasoningRowId;
    this.outputContinuationTextRowId = candidate.outputContinuationTextRowId;
    this.guideDrainOpen = candidate.guideDrainOpen;
    this.toolRowIdByCallId = candidate.toolRowIdByCallId;
    this.latestListAppsSnapshot = candidate.latestListAppsSnapshot;
    this.openForegroundToolCallIds = candidate.openForegroundToolCallIds;
    this.fileToolInputPreviewByCallId = candidate.fileToolInputPreviewByCallId;
    this.subagentRowIdByAgentId = candidate.subagentRowIdByAgentId;
    this.subagentOutcomeByChildId = candidate.subagentOutcomeByChildId;
    this.workflowOutcomeByRunId = candidate.workflowOutcomeByRunId;
    this.workflowChildSessionIds = candidate.workflowChildSessionIds;
    this.completedActivityTotal = candidate.completedActivityTotal;
    this.liveSubagentStopControlByChildId = candidate.liveSubagentStopControlByChildId;
    this.hookRowIdByInvocationId = candidate.hookRowIdByInvocationId;
    this.pendingSessionHookInvocations = candidate.pendingSessionHookInvocations;
    this.rewoundHookInvocationIds = candidate.rewoundHookInvocationIds;
    this.invalidSubagentChildSessionIds = candidate.invalidSubagentChildSessionIds;
    this.messageIdByRowId = candidate.messageIdByRowId;
    this.outputContinuationRowIdByMessageId = candidate.outputContinuationRowIdByMessageId;
    this.entityIdByRowId = candidate.entityIdByRowId;
    this.editTargetByEntityId = candidate.editTargetByEntityId;
    this.currentEditableEntityId = candidate.currentEditableEntityId;
    this.stableCompactCoverageBoundaryRowId = candidate.stableCompactCoverageBoundaryRowId;
    this.turnHeaderRowIdByTurnId = candidate.turnHeaderRowIdByTurnId;
    this.compactMarkerRowIdByOperationId = candidate.compactMarkerRowIdByOperationId;
    this.goalVerifyMarkerRowIdByLifecycleKey = candidate.goalVerifyMarkerRowIdByLifecycleKey;
    this.productTurnIdByRuntimeTurnId = candidate.productTurnIdByRuntimeTurnId;
    this.runtimeTurnIdByProductTurnId = candidate.runtimeTurnIdByProductTurnId;
    this.productTurnSplitOrdinalByRuntimeTurnId = candidate.productTurnSplitOrdinalByRuntimeTurnId;
    this.currentProductTurnStartedAtMs = candidate.currentProductTurnStartedAtMs;
    this.highspeedModelDurationByTurnId = candidate.highspeedModelDurationByTurnId;
    this.highspeedToolIntervalsByTurnId = candidate.highspeedToolIntervalsByTurnId;
    this.deliveryByPendingInputId = candidate.deliveryByPendingInputId;
    this.currentTurnId = candidate.currentTurnId;
    this.currentTurnStartedModelOnly = candidate.currentTurnStartedModelOnly;
    this.contextWindowState = candidate.contextWindowState;
    this.lastTurnModel = candidate.lastTurnModel;
    this.pendingWorktreeCreated = candidate.pendingWorktreeCreated;
    this.configModelTouchedByEvent = candidate.configModelTouchedByEvent;
    this.configThoughtLevelsTouchedByEvent = candidate.configThoughtLevelsTouchedByEvent;
    this.configModeTouchedByEvent = candidate.configModeTouchedByEvent;
    this.droppedContentStreamEventCount = candidate.droppedContentStreamEventCount;
    this.normalizationDiagnostics = candidate.normalizationDiagnostics;
  }

  /**
   * The actions materialization admission of live events (docs/v4-refactor/02-projection.md "The materialization timing of command actions").
   *
   * Performance root cause: every token materialized actions over the whole window (building the all-row Map, reverse scan, per-row JSON compare), so in long sessions
   * streaming output cost per CLI event grew linearly with history (over 1ms per event at 8000 rows).
   *
   * Materialization reads: the prospective row kind, state, turn, userInput.origin, rowId order and existing actions,
   * the turnHeader fileChanges.state, the control phase and activeWorks, goal.status, queue and
   * pendingInteractions, and the messageIdByRowId / entityIdByRowId / editTargetByEntityId /
   * turnHeaderRowIdByTurnId side tables; outputs row actions, availability and writes currentEditableEntityId.
   * row.delta only appends text fields, and the streaming append path writes none of these side tables, so when this event reduces to all row.delta
   * (or empty), the materialization result must be empty and the editable target unchanged.
   * A streaming append may also carry other deltas (the state.updated clearing apiRetry, subagent deltas); then materialize as usual.
   *
   * Premise: actions are already consistent with the current state before the event arrives. Other live events all materialize; cold batch converges once at the end;
   * a new reducer that only produces row.delta but rewrites the inputs above, or a writer that rewrites those inputs outside events, must materialize itself.
   */
  private shouldMaterializeCommandRowActions(
    streamingAppend: boolean,
    reduced: readonly ConversationDelta[],
  ): boolean {
    return !streamingAppend || reduced.some((delta) => delta.op !== "row.delta");
  }

  /**
   * Atomically generates row actions and session availability from the prospective rows after this event reduction.
   * action=true must imply the command layer can resolve a persistent message target under the same revision; when the latest target
   * changes, both the old and new rows are upserted, so clients need no positional inference.
   *
   * The fork / file-undo session locks (compact, active work, pending interaction) are written only into
   * availability, not into canFork / canRewindFiles. Performance root cause: with locks written on rows, every turn start/end and
   * compact start/end had to send one row.upserted per history row; a long session (8100 rows) cost
   * 150-330ms per reduction, and exceeded the subscriber buffer cap, degrading to snapshot resend (02-projection "Session lock and row-level eligibility").
   *
   * The function name follows the old name from when it only produced row actions. Now it also produces availability; not renamed for now, to avoid disturbing
   * the regression assertions in product-projection-streaming-actions.test.ts that observe materialization by method name.
   *
   * Performance root cause: whole-window materialization built a rowId Map of all rows per event, scanned from the start for this-turn user rows, and per row
   * spread actions with two JSON.stringify comparisons; Node synthesized replay of 10800 rows while running cost about 4.6ms per pass
   * (02-projection). Now one forward scan collects the turnHeader, the per-turn latest assistant and the retry-needed this-turn
   * first realUser row; per row nextRowActions first proves unchanged, and only on failing that takes the old spread + JSON compare,
   * so the output is byte-identical with the original implementation.
   */
  private materializeCommandRowActions(reduced: ConversationDelta[]): ConversationDelta[] {
    const prospective = applyConversationDeltas(this.snapshot, reduced);
    const rows = prospective.rows.window;
    const availabilityContext = availabilityContextOf(prospective);
    const compactActive = availabilityContext.compacting;
    const completionBlockingActive = availabilityContext.activeWorkCount > 0;
    let latestEditable: ConversationRow | undefined;
    let latestAssistant: AssistantTextRow | undefined;
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index]!;
      if (
        !latestEditable &&
        !compactActive &&
        row.kind === "userInput" &&
        row.origin === "realUser"
      ) {
        latestEditable = row;
      }
      if (!latestAssistant && row.kind === "assistantText") {
        latestAssistant = row;
      }
      if (latestEditable && latestAssistant) break;
    }
    // The retry precondition does not depend on the forward scan below. When satisfied, the forward scan also finds the this-turn first realUser row:
    // same order and same condition as the original rows.find, same result, saving one full-window scan.
    const retryCandidate =
      !completionBlockingActive &&
      latestAssistant?.state === "complete" &&
      this.messageIdByRowId.has(latestAssistant.rowId)
        ? latestAssistant
        : undefined;
    const retryTurnId = retryCandidate?.turnId;
    // The header is only looked up by rowId through turnHeaderRowIdByTurnId; the original all-row Map used only this one row kind.
    const headerByRowId = new Map<number, TurnHeaderRow>();
    const latestAssistantRowIdByTurn = new Map<string, number>();
    let canonicalUserRow: ConversationRow | undefined;
    for (const row of rows) {
      if (row.kind === "turnHeader") {
        headerByRowId.set(row.rowId, row);
        continue;
      }
      if (row.kind === "userInput") {
        if (
          canonicalUserRow === undefined &&
          row.turnId === retryTurnId &&
          row.origin === "realUser"
        ) {
          canonicalUserRow = row;
        }
        continue;
      }
      if (row.kind !== "assistantText") continue;
      const current = latestAssistantRowIdByTurn.get(row.turnId);
      if (current === undefined || row.rowId > current) {
        latestAssistantRowIdByTurn.set(row.turnId, row.rowId);
      }
    }
    const headerOfTurn = (turnId: string): TurnHeaderRow | undefined => {
      const headerId = this.turnHeaderRowIdByTurnId.get(turnId);
      return headerId === undefined ? undefined : headerByRowId.get(headerId);
    };
    // The old logic picked retry by "the latest complete assistant", so the background-result
    // synthetic turn would wrongly gain the entry; filtering synthetic only in the find condition would skip the
    // latest background assistant and revive the retry of an earlier real-user turn. Here the timeline-latest assistant must be locked first,
    // then the same-turn realUser canonical cause validated, so an ordinary retry never rolls back across turns.
    const latestRetryable = (() => {
      if (!retryCandidate) return undefined;
      const header = headerOfTurn(retryCandidate.turnId);
      if (header === undefined || header.state === "running") return undefined;
      const canonicalUserEntityId = canonicalUserRow
        ? this.entityIdByRowId.get(canonicalUserRow.rowId)
        : undefined;
      if (!canonicalUserEntityId || !this.editTargetByEntityId.has(canonicalUserEntityId)) {
        return undefined;
      }
      return retryCandidate;
    })();
    const latestEditableEntityId =
      latestEditable === undefined
        ? null
        : (this.entityIdByRowId.get(latestEditable.rowId) ?? null);
    // The edit action and the command resolver must share the canonical target authority. The drain branch used to only
    // register messageId, so the UI showed Edit, but submission was always rejected by the resolver as actionUnavailable.
    const latestEditableRowId =
      latestEditable &&
      latestEditableEntityId &&
      this.messageIdByRowId.has(latestEditable.rowId) &&
      this.editTargetByEntityId.has(latestEditableEntityId)
        ? latestEditable.rowId
        : null;
    // The entity target history table keeps old records; revoking the row action alone cannot stop
    // a direct entityId lookup from bypassing the latest-only semantics. The current editable authority and actions update in the same
    // materialization; the resolver no longer scans rows and no longer treats rowId as a canonical key.
    this.currentEditableEntityId = latestEditableRowId === null ? null : latestEditableEntityId;
    const latestRetryableRowId = latestRetryable?.rowId ?? null;
    const deltas: ConversationDelta[] = [];

    for (const row of rows) {
      let nextActions: RowActions | undefined | typeof ROW_ACTIONS_UNCHANGED;
      if (row.kind === "turnHeader") {
        nextActions = nextRowActions(
          row.actions,
          TURN_HEADER_ACTION_GROUPS,
          row.state !== "running" && row.fileChanges?.state === "active",
        );
      } else if (row.kind === "userInput") {
        nextActions = nextRowActions(
          row.actions,
          USER_INPUT_ACTION_GROUPS,
          row.rowId === latestEditableRowId,
        );
      } else if (row.kind === "assistantText") {
        const header = headerOfTurn(row.turnId);
        const canFork =
          row.state === "complete" &&
          header?.state === "completedSuccess" &&
          latestAssistantRowIdByTurn.get(row.turnId) === row.rowId &&
          this.messageIdByRowId.has(row.rowId);
        nextActions = nextRowActions(
          row.actions,
          ASSISTANT_TEXT_ACTION_GROUPS,
          row.rowId === latestRetryableRowId,
          canFork,
        );
      } else {
        continue;
      }
      if (nextActions === ROW_ACTIONS_UNCHANGED) continue;
      const nextRow: ConversationRow = { ...row, actions: nextActions };
      if (!nextActions) delete nextRow.actions;
      deltas.push({ op: "row.upserted", row: nextRow });
    }
    const availability = computeAvailability(availabilityContext);
    if (JSON.stringify(availability) !== JSON.stringify(prospective.availability)) {
      deltas.push({ op: "state.updated", patch: { availability } });
    }
    return deltas;
  }

  // revision advance: any structural delta in this event -> revision +1,
  // and the carrying rule requires the deltas to include state.updated.revision.
  private attachRevision(deltas: ConversationDelta[]): ConversationDelta[] {
    if (!deltas.some(deltaBumpsRevision)) return deltas;
    const revision = this.snapshot.revision + 1;
    const last = deltas[deltas.length - 1];
    if (last?.op === "state.updated") {
      return [...deltas.slice(0, -1), { op: "state.updated", patch: { ...last.patch, revision } }];
    }
    return [...deltas, { op: "state.updated", patch: { revision } }];
  }

  private reduce(fact: CanonicalConversationFact): ConversationDelta[] {
    const event = fact.event;
    switch (event.type) {
      case SessionEventType.SessionCreated:
        return this.onSessionCreated(event);
      case SessionEventType.SessionResumed:
        return this.onSessionResumed(event);
      case SessionEventType.SessionTitleUpdated:
        return this.onSessionTitleUpdated(event);
      case SessionEventType.TurnStarted:
        if (fact.semanticKind !== "userIntent") return [];
        return [
          ...this.onTurnStarted(fact),
          // model-only maintenance turns (manual /compact, goal continuation) are not qualified
          // to carry the SessionStart digest; pending holds until the next user-visible real turn.
          ...(this.currentTurnStartedModelOnly
            ? []
            : this.flushPendingSessionHookInvocations(fact.productTurnId)),
        ];
      case SessionEventType.ModelStreaming: {
        if (fact.semanticKind !== "assistantSegment") return [];
        this.guideDrainOpen = false;
        const shouldClearApiRetry =
          this.acceptsActiveModelEvent(event) &&
          isSparkModelRetryRecoveryProgressPayload(
            event.payload as unknown as Record<string, unknown>,
          );
        const streamingDeltas = this.onModelStreaming(fact);
        return shouldClearApiRetry
          ? [...streamingDeltas, ...this.setApiRetry(null)]
          : streamingDeltas;
      }
      case SessionEventType.ModelNetworkStatus:
        return this.onModelNetworkStatus(event);
      case SessionEventType.StreamRecoveryStarted:
        return this.onStreamRecoveryStarted(event);
      case SessionEventType.StreamRecoveryTailDiscarded:
        return this.onStreamRecoveryTailDiscarded(event);
      case SessionEventType.StreamRecoveryRetryStarted:
        return this.onStreamRecoveryRetryStarted(event);
      case SessionEventType.ModelSelected:
        return this.onModelSelected(event);
      case SessionEventType.ModelComplete:
        return this.onModelComplete(event);
      case SessionEventType.ToolCallScheduled:
        return this.onToolCallScheduled(event);
      case SessionEventType.StreamingToolLedgerUpdated:
        return this.onStreamingToolIdentity(event);
      case SessionEventType.ToolCallStarted:
        return this.onToolCallActivity(event);
      case SessionEventType.ToolCallProgress:
        return this.onToolCallProgress(event);
      case SessionEventType.ToolCallResult:
        return this.onToolCallResult(event);
      case SessionEventType.ToolCallError:
        return this.onToolCallError(event);
      case SessionEventType.PermissionRequested:
        return this.onPermissionRequested(event);
      case SessionEventType.PluginInstallRequested:
        return this.onPluginInstallRequested(event);
      case SessionEventType.PluginInstallResolved:
        return this.acceptsActiveModelEvent(event)
          ? this.settlePermission(
              String((event.payload as { toolCallId: string }).toolCallId),
              "running",
            )
          : [];
      case SessionEventType.PermissionResolved:
        return this.onPermissionResolved(event);
      case SessionEventType.PermissionDenied:
        return this.onPermissionDenied(event);
      case SessionEventType.PluginUiResourceUpdated: {
        // live-only, no snapshot change; the renderer dispatches to sandbox instances by subscribers.
        const payload = event.payload as PluginUiResourceUpdatedPayload;
        return [
          {
            op: "pluginUi.resourceUpdated",
            pluginId: payload.pluginId,
            serverName: payload.serverName,
            uri: payload.uri,
            subscribers: payload.subscribers,
          },
        ];
      }
      case SessionEventType.PluginUiResourceListChanged: {
        const payload = event.payload as PluginUiResourceListChangedPayload;
        return [
          {
            op: "pluginUi.resourceListChanged",
            pluginId: payload.pluginId,
            serverName: payload.serverName,
            subscribers: payload.subscribers,
          },
        ];
      }
      case SessionEventType.PluginUiInstanceClosed: {
        const payload = event.payload as PluginUiResourceListChangedPayload;
        return [{ op: "pluginUi.instanceClosed", ...payload }];
      }
      case SessionEventType.PluginUiAppToolCallRequested: {
        // App-Provided Tools mailbox: live-only, delivered to the sole instance among subscribers.
        const payload = event.payload as PluginUiAppToolCallRequestedPayload;
        return [
          {
            op: "pluginUi.appToolCall",
            activity: payload.activity,
            ...(payload.cancelled ? { cancelled: true } : {}),
            pluginId: payload.pluginId,
            serverName: payload.serverName,
            subscribers: payload.subscribers,
            callId: payload.callId,
            toolName: payload.toolName,
            arguments: payload.arguments,
          },
        ];
      }
      case SessionEventType.UserInputAutoResolutionUpdated:
        return this.onUserInputAutoResolutionUpdated(event);
      case SessionEventType.WorkspaceHookReviewRequested:
        return this.onWorkspaceHookReviewRequested(event);
      case SessionEventType.WorkspaceHookReviewSettled:
        return this.onWorkspaceHookReviewSettled(event);
      case SessionEventType.WorkspaceHookReviewSuperseded:
        return this.onWorkspaceHookReviewSuperseded(event);
      case SessionEventType.WorkspaceHookAdmissionUpdated:
        return this.onWorkspaceHookAdmissionUpdated(event);
      case SessionEventType.WorkspaceMcpAdmissionUpdated: {
        const payload = event.payload as WorkspaceMcpAdmissionUpdatedPayload;
        const workspaceMcpAdmission = payload.pendingCount > 0 ? payload : null;
        return [{ op: "state.updated", patch: { workspaceMcpAdmission } }];
      }
      case SessionEventType.HookRunStarted:
      case SessionEventType.HookRunProgress:
      case SessionEventType.HookRunCompleted:
      case SessionEventType.HookRunFailed:
      case SessionEventType.HookRunBlocked:
        return this.onHookRunLifecycle(event);
      case SessionEventType.TurnSteerQueued:
        return this.onTurnSteerQueued(event);
      case SessionEventType.TurnSteerDeliveryChanged:
        return this.onTurnSteerDeliveryChanged(event);
      case SessionEventType.TurnSteerDispatchChanged:
        return this.onTurnSteerDispatchChanged(event);
      case SessionEventType.TurnSteerEditLockChanged:
        return this.onTurnSteerEditLockChanged(event);
      case SessionEventType.TurnSteerDrained:
        return this.onTurnSteerDrained(event);
      case SessionEventType.TurnSteerDiscarded:
        return this.onTurnSteerDiscarded(event);
      case SessionEventType.SessionInputPromoted:
        return this.onSessionInputPromoted(event);
      case SessionEventType.TurnSteerReordered:
        return this.onTurnSteerReordered(event);
      case SessionEventType.QueueAutoDrainChanged:
        return this.onQueueAutoDrainChanged(event);
      case SessionEventType.FollowupModeChanged:
        return this.onFollowupModeChanged(event);
      case SessionEventType.SessionModeChanged:
        return this.onSessionModeChanged(event);
      case SessionEventType.TurnComplete:
        return this.onTurnComplete(event);
      case SessionEventType.TurnError:
        return this.onTurnError(event);
      case SessionEventType.CompactStarted:
      case SessionEventType.CompactCompleted:
      case SessionEventType.CompactFailed:
        return this.onCompactLifecycle(event);
      case SessionEventType.TargetChanged:
        return this.onTargetChanged(event);
      case SessionEventType.TargetCompletionVerification:
        return this.onTargetVerification(event);
      case SessionEventType.SessionForked:
        return this.onSessionForked(event);
      case SessionEventType.WorktreeCreated:
        return this.onWorktreeCreated(event);
      case SessionEventType.RewindTriggered:
        return this.onRewindTriggered(event);
      case SessionEventType.BackgroundTaskStarted:
      case SessionEventType.BackgroundTaskUpdated:
      case SessionEventType.BackgroundTaskCompleted:
        return this.onBackgroundTaskLifecycle(event);
      case SessionEventType.DynamicWorkflowRunProgress:
        return this.onDynamicWorkflowRunProgress(event);
      case SessionEventType.SubagentSpawned:
        return this.onSubagentSpawned(event);
      case SessionEventType.SubagentMessage:
        return this.onSubagentMessage(event);
      case SessionEventType.SubagentStopped:
        return this.onSubagentStopped(event);
      default:
        return [];
    }
  }

  /** A persisted started-only Hook cannot still be running after a real runtime resume. */
  private onSessionResumed(event: SessionEvent): ConversationDelta[] {
    const endedAt = this.ms(event);
    const deltas: ConversationDelta[] = [];
    // A session Hook not yet settled before a Runtime epoch switch must not attach to the next turn of the new epoch;
    // the new Runtime regenerates its own resume SessionStart lifecycle.
    this.pendingSessionHookInvocations.clear();
    for (const row of this.snapshot.rows.window) {
      if (row.kind !== "hookInvocation" || row.state !== "running") continue;
      const executions = row.executions.map(
        (execution): HookExecutionProjection =>
          execution.state === "running"
            ? {
                ...execution,
                state: "failed",
                outcome: "cancelled",
                endedAt,
                durationMs: Math.max(0, endedAt - execution.startedAt),
              }
            : execution,
      );
      deltas.push({
        op: "row.upserted",
        row: {
          ...row,
          state: "failed",
          executions,
          endedAt,
          durationMs: Math.max(0, endedAt - row.startedAt),
        },
      });
    }
    const pendingInteractions = this.snapshot.pendingInteractions.filter(
      (interaction) =>
        interaction.payload.kind !== "workspaceHookReview" &&
        interaction.payload.kind !== "pluginInstall",
    );
    if (pendingInteractions.length !== this.snapshot.pendingInteractions.length) {
      // reviewFlowId/generation are monotonic only within one Runtime controller.
      // After a Runtime restart, old Requested entries are replayed first, while the new flow starts again from generation=1;
      // SessionResumed is an explicit new-Runtime-epoch boundary, so reviews the old Runtime can no longer resolve must be retired first.
      deltas.push({ op: "state.updated", patch: { pendingInteractions } });
    }
    // Soft gate: after resume, activate re-reports the admission state.
    // Set null on epoch cleanup, so the old Runtime hint bar does not linger until the new Runtime takes over.
    if (this.snapshot.workspaceHookAdmission !== null) {
      deltas.push({ op: "state.updated", patch: { workspaceHookAdmission: null } });
    }
    // A cold-recovered old hint is not a current authorization fact; show it after the new gate re-reads.
    if (this.snapshot.workspaceMcpAdmission) {
      deltas.push({ op: "state.updated", patch: { workspaceMcpAdmission: null } });
    }
    return deltas;
  }

  private onHookRunLifecycle(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as HookRunLifecyclePayload;
    const hookInvocationId = payload.hookInvocationId;
    const hookCount = payload.hookCount;
    if (
      !hookInvocationId ||
      !payload.hookRunId ||
      !Number.isInteger(hookCount) ||
      (hookCount ?? 0) <= 0 ||
      !Number.isInteger(payload.hookIndex) ||
      payload.hookIndex < 0
    ) {
      return [];
    }
    if (this.rewoundHookInvocationIds.has(hookInvocationId)) return [];

    const rowId = this.hookRowIdByInvocationId.get(hookInvocationId);
    const existing = rowId === undefined ? undefined : this.findRow(rowId);
    const existingRow = existing?.kind === "hookInvocation" ? existing : undefined;
    const pending = this.pendingSessionHookInvocations.get(hookInvocationId);
    const previousExecutions = existingRow?.executions ?? pending?.content.executions ?? [];
    const previousExecution = previousExecutions.find(
      (execution) => execution.hookRunId === payload.hookRunId,
    );
    const descriptor = payload.descriptor;
    if (
      !previousExecution &&
      (descriptor?.clientVisible !== true || descriptor.sourceKind === "internal")
    ) {
      return [];
    }
    const state = this.hookExecutionState(event.type);
    const startedAt =
      typeof payload.startedAt === "number" && Number.isFinite(payload.startedAt)
        ? payload.startedAt
        : (previousExecution?.startedAt ?? this.ms(event));
    const endedAt = state === "running" ? undefined : this.ms(event);
    const durationMs =
      typeof payload.durationMs === "number" && Number.isFinite(payload.durationMs)
        ? Math.max(0, payload.durationMs)
        : endedAt === undefined
          ? undefined
          : Math.max(0, endedAt - startedAt);
    const outcome = this.hookExecutionOutcome(event.type, payload.outcome);
    const didExecute =
      previousExecution?.didExecute === true || event.type === SessionEventType.HookRunStarted;
    const sourceKind = previousExecution?.sourceKind ?? descriptor?.sourceKind;
    if (sourceKind === undefined || sourceKind === "internal") return [];
    const blockReason = payload.blockReason ?? previousExecution?.blockReason;
    const execution: HookExecutionProjection = {
      hookRunId: String(payload.hookRunId),
      hookIndex: payload.hookIndex,
      didExecute,
      state,
      ...(outcome ? { outcome } : {}),
      ...(blockReason ? { blockReason } : {}),
      startedAt,
      ...(endedAt !== undefined ? { endedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      displayName:
        previousExecution?.displayName ??
        (descriptor
          ? hookExecutionDisplayName(descriptor, payload.hookIndex)
          : `Hook #${payload.hookIndex + 1}`),
      sourceKind,
      ...(previousExecution?.pluginName || descriptor?.pluginName
        ? { pluginName: previousExecution?.pluginName ?? descriptor?.pluginName }
        : {}),
      ...(payload.toolName || previousExecution?.toolName
        ? { toolName: payload.toolName ?? previousExecution?.toolName }
        : {}),
    };
    const byRunId = new Map(
      previousExecutions.map((candidate) => [candidate.hookRunId, candidate]),
    );
    byRunId.set(execution.hookRunId, execution);
    const executions = [...byRunId.values()].toSorted(
      (left, right) => left.hookIndex - right.hookIndex,
    );
    const rowState = this.hookInvocationState(executions, hookCount as number);
    const invocationStartedAt = Math.min(...executions.map((candidate) => candidate.startedAt));
    const invocationEndedAt =
      rowState === "running"
        ? undefined
        : Math.max(...executions.map((candidate) => candidate.endedAt ?? candidate.startedAt));

    const content: HookInvocationRowContent = {
      kind: "hookInvocation",
      hookInvocationId,
      hookEventName: payload.hookEventName,
      hookCount: hookCount as number,
      state: rowState,
      startedAt: invocationStartedAt,
      ...(invocationEndedAt !== undefined
        ? {
            endedAt: invocationEndedAt,
            durationMs: Math.max(0, invocationEndedAt - invocationStartedAt),
          }
        : {}),
      lane: this.hookInvocationLane(payload.hookEventName),
      ...(payload.toolCallId ? { anchorToolCallId: String(payload.toolCallId) } : {}),
      executions,
    };

    if (existingRow) {
      const blockErrorDelta = this.hookBlockErrorDelta(event, payload, didExecute, blockReason);
      return [
        {
          op: "row.upserted",
          row: {
            ...existingRow,
            ...content,
          },
        },
        ...(blockErrorDelta ? [blockErrorDelta] : []),
      ];
    }

    if (
      pending ||
      !event.turnId ||
      // Maintenance-turn exclusion belongs only to SessionStart - when the first input is /compact,
      // the SessionStart Hook arrives carrying the compact turnId; it cannot hang directly, entering pending first to wait for
      // a real turn. model-only != maintenance turn: background_task / subagent_message /
      // goal continuation turns are also model-only, but they are agent turns that really run tools,
      // and their PreToolUse/PostToolUse/Stop must hang directly onto the original turn by event.turnId (aligned with cold
      // merge attribution), or they would be swallowed by pending and wrongly piled onto the next user turn.
      (payload.hookEventName === "SessionStart" &&
        (this.currentTurnId === null || this.currentTurnStartedModelOnly))
    ) {
      // Although the startup SessionStart may already carry the runtime turnId, the TurnStarted has not yet established the
      // runtimeTurnId -> productTurnId mapping; appending early would split it into an independent footer.
      this.pendingSessionHookInvocations.set(hookInvocationId, {
        firstEvent: pending?.firstEvent ?? event,
        content,
      });
      return [];
    }

    const turnId = this.turnIdOf(event);
    const rowBase = this.rowBase(event, turnId, hookInvocationId);
    const row: HookInvocationRow = {
      ...rowBase,
      ...content,
    };
    this.hookRowIdByInvocationId.set(hookInvocationId, row.rowId);
    const blockErrorDelta = this.hookBlockErrorDelta(event, payload, didExecute, blockReason);
    return [{ op: "row.appended", row }, ...(blockErrorDelta ? [blockErrorDelta] : [])];
  }

  /**
   * The UserPromptSubmit executed block is a visible error of the current input, but not a task failure.
   * Projecting it to the transient lastError lets ChatErrorBanner show the reason directly; the next-turn TurnStarted
   * cleans it by the existing lifecycle. admission-only blocks and tool-boundary blocks still stay only in the Hook digest.
   */
  private hookBlockErrorDelta(
    event: SessionEvent,
    payload: HookRunLifecyclePayload,
    didExecute: boolean,
    blockReason: string | undefined,
  ): ConversationDelta | null {
    if (
      event.type !== SessionEventType.HookRunBlocked ||
      payload.hookEventName !== "UserPromptSubmit" ||
      !didExecute ||
      !blockReason
    ) {
      return null;
    }
    const diagnosticMessage = [payload.stderrPreview, payload.errorMessage, payload.stdoutPreview]
      .map((value) => value?.trim())
      .find((value) => value && value !== blockReason);
    const displayReason = diagnosticMessage ?? blockReason;
    const message =
      displayReason === USER_PROMPT_HOOK_BLOCK_ERROR_TYPE
        ? USER_PROMPT_HOOK_BLOCK_ERROR_TYPE
        : `${USER_PROMPT_HOOK_BLOCK_ERROR_TYPE}: ${displayReason}`;
    const detail = [
      `Hook block reason: ${blockReason}`,
      ...(diagnosticMessage ? [`Hook error: ${diagnosticMessage}`] : []),
    ].join("\n");
    return {
      op: "state.updated",
      patch: this.controlPatch({
        lastError: {
          code: "fault.runtime.hookBlocked",
          message,
          recoverable: false,
          at: this.ms(event),
          source: "runtime",
          traceId: String(event.traceId),
          ...(detail ? { detail } : {}),
          attribution: {
            source: "runtime",
            reason: "hook_blocked",
          },
        },
      }),
    };
  }

  private flushPendingSessionHookInvocations(turnId: string): ConversationDelta[] {
    if (this.pendingSessionHookInvocations.size === 0) return [];
    const deltas: ConversationDelta[] = [];
    for (const [hookInvocationId, pending] of this.pendingSessionHookInvocations) {
      const row: HookInvocationRow = {
        ...this.rowBase(pending.firstEvent, turnId, hookInvocationId),
        ...pending.content,
      };
      this.hookRowIdByInvocationId.set(hookInvocationId, row.rowId);
      deltas.push({ op: "row.appended", row });
    }
    this.pendingSessionHookInvocations.clear();
    return deltas;
  }

  private hookExecutionState(eventType: SessionEvent["type"]): HookExecutionProjection["state"] {
    if (eventType === SessionEventType.HookRunFailed) return "failed";
    if (
      eventType === SessionEventType.HookRunCompleted ||
      eventType === SessionEventType.HookRunBlocked
    ) {
      return "completed";
    }
    return "running";
  }

  private hookExecutionOutcome(
    eventType: SessionEvent["type"],
    outcome: HookRunLifecyclePayload["outcome"],
  ): HookExecutionProjection["outcome"] {
    if (outcome) return outcome;
    if (eventType === SessionEventType.HookRunCompleted) return "success";
    if (eventType === SessionEventType.HookRunBlocked) return "blocked";
    if (eventType === SessionEventType.HookRunFailed) return "failed";
    return undefined;
  }

  private hookInvocationState(
    executions: readonly HookExecutionProjection[],
    hookCount: number,
  ): HookInvocationRow["state"] {
    if (
      executions.length < hookCount ||
      executions.some((execution) => execution.state === "running")
    ) {
      return "running";
    }
    return executions.some((execution) => execution.state === "failed") ? "failed" : "completed";
  }

  private hookInvocationLane(
    eventName: HookRunLifecyclePayload["hookEventName"],
  ): HookInvocationRow["lane"] {
    if (eventName === "PreToolUse" || eventName === "PermissionRequest") return "toolBefore";
    if (eventName === "PostToolUse" || eventName === "PostToolUseFailure") return "toolAfter";
    return "assistantWork";
  }

  /**
   * The live-projection truncation of rewind/edit/retry (the
   * `row.removed(from target)` of editUserQuery/retryTurn). RewindTriggered carries targetMessageId -> look up rowId ->
   * remove the whole segment from the first row of that row owning turn (the turnHeader), letting live subscribers see the truncation immediately,
   * and the later editRerun new turn appends through the existing event path. The truncated transcript of cold subscription/refresh
   * is rebuilt by the transcript-synthesis hydration fallback.
   * When the messageId lookup fails (the user row has no messageId yet, or arrives late), return empty, never deleting wrongly.
   */
  private onRewindTriggered(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as {
      targetMessageId?: string;
      scope?: string;
      branchCutAfterMessageId?: string;
      branchGeneration?: number;
      createdMessageId?: string;
      reason?: string;
    };
    if (payload.scope === "workspace" && payload.reason === "file_summary_rewind") {
      const targetMessageId = payload.targetMessageId;
      if (!targetMessageId) return [];
      const targetRowId = this.rowIdForMessageId(targetMessageId);
      if (targetRowId === null) return [];
      const targetRow = this.findRow(targetRowId);
      if (!targetRow) return [];
      const headerRowId = this.turnHeaderRowIdByTurnId.get(targetRow.turnId);
      const headerRow = headerRowId !== undefined ? this.findRow(headerRowId) : undefined;
      if (headerRow?.kind !== "turnHeader" || !headerRow.fileChanges) return [];
      return [
        {
          op: "row.upserted",
          row: {
            ...headerRow,
            fileChanges: {
              ...headerRow.fileChanges,
              state: "reverted",
            },
          },
        },
      ];
    }
    // The new semantics only consume committed conversation rewinds with branchGeneration/cut; createdMessageId
    // is only for old-transcript compatibility. Failure/conflict emits no event, so no fake UI truncation is manufactured.
    const applied =
      (payload.branchGeneration !== undefined && payload.branchCutAfterMessageId !== undefined) ||
      payload.createdMessageId !== undefined;
    if ((payload.scope !== "conversation" && payload.scope !== "both") || !applied) return [];
    const targetMessageId = payload.targetMessageId;
    if (!targetMessageId) return [];
    const targetRowId = this.rowIdForMessageId(targetMessageId);
    if (targetRowId === null) return [];
    const targetRow = this.findRow(targetRowId);
    if (!targetRow) return [];
    // Removes from the first row of that row owning turn (the whole turn segment replaced by rewind/edit/retry).
    const turnHeaderRowId = this.turnHeaderRowIdByTurnId.get(targetRow.turnId) ?? targetRowId;
    const fromRowId = Math.min(turnHeaderRowId, targetRowId);
    // Cleans the messageId/tool indexes of removed rows, avoiding dangling mappings.
    for (const [rowId] of this.messageIdByRowId) {
      if (rowId >= fromRowId) this.messageIdByRowId.delete(rowId);
    }
    for (const [messageId, rowId] of this.outputContinuationRowIdByMessageId) {
      if (rowId >= fromRowId) this.outputContinuationRowIdByMessageId.delete(messageId);
    }
    for (const [rowId, entityId] of this.entityIdByRowId) {
      if (rowId >= fromRowId) {
        this.entityIdByRowId.delete(rowId);
        this.editTargetByEntityId.delete(entityId);
      }
    }
    for (const [hookInvocationId, rowId] of this.hookRowIdByInvocationId) {
      if (rowId >= fromRowId) {
        this.rewoundHookInvocationIds.add(hookInvocationId);
        this.hookRowIdByInvocationId.delete(hookInvocationId);
      }
    }
    return [{ op: "row.removed", fromRowId }];
  }

  /** messageId -> rowId reverse lookup (the reverse linear scan of messageIdByRowId; rows are bounded, no extra index needed). */
  private rowIdForMessageId(messageId: string): number | null {
    const continuationRowId = this.outputContinuationRowIdByMessageId.get(messageId);
    if (continuationRowId !== undefined) return continuationRowId;
    for (const [rowId, mid] of this.messageIdByRowId) {
      if (mid === messageId) return rowId;
    }
    return null;
  }

  /**
   * Any rowId -> the rewind anchor messageId of its owning turn. New live/cold user rows should
   * carry the persisted user messageId directly; same-turn assistant is kept only as an old-event compatibility fallback.
   * `canEdit` must not rely on that fallback; it must be driven by the exact target of the user row itself.
   */
  getTurnRewindAnchor(rowId: number): string | null {
    return this.rewindAnchorForRows(this.snapshot.rows.window, rowId);
  }

  private rewindAnchorForRows(rows: readonly ConversationRow[], rowId: number): string | null {
    const row = rows.find((candidate) => candidate.rowId === rowId);
    if (!row) return null;
    const turnId = row.turnId;
    for (const [candidateRowId, messageId] of this.messageIdByRowId) {
      const candidate = rows.find((item) => item.rowId === candidateRowId);
      if (candidate && candidate.turnId === turnId) return messageId;
    }
    return null;
  }

  /**
   * The display identity and command identity of a real-user row must be registered atomically.
   * TurnSteerDrained once wrote only messageId/entityId, missing the edit target,
   * so the UI action and the editUserQuery resolver drew opposite conclusions on the same row.
   */
  private registerCanonicalUserRowTarget(
    rowId: number,
    entityId: string,
    editTarget?: ConversationEditTarget,
  ): void {
    this.entityIdByRowId.set(rowId, entityId);
    if (!editTarget) return;
    this.messageIdByRowId.set(rowId, editTarget.transcriptMessageId);
    this.editTargetByEntityId.set(entityId, editTarget);
  }

  // -- Lifecycle --

  private onSessionCreated(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as { contextWindow?: number };
    this.contextWindowState.maxTokens = payload.contextWindow ?? null;
    // draft semantics: the session entity exists, no rows; phase stays draft, no visible delta.
    return [];
  }

  // renameSession / auto title: SessionTitleUpdated(title, source) -> update meta.
  // custom (user rename) has the highest priority; once custom it is never overridden by generated (consistent with core titleSource).
  private onSessionTitleUpdated(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as {
      title?: string;
      source?: string;
    };
    const title = payload.title ?? "";
    // core titleSource has 4 values (default/first_input/generated/custom); the projection meta normalizes to
    // default/generated/custom (first_input folds into generated: both are "not user-explicit").
    const source: "default" | "generated" | "custom" =
      payload.source === "custom"
        ? "custom"
        : payload.source === "default"
          ? "default"
          : "generated";
    const prev = this.snapshot.meta;
    if (prev.titleSource === "custom" && source === "generated") return [];
    if (prev.title === title && prev.titleSource === source) return [];
    return [
      {
        op: "state.updated",
        patch: { meta: { title, titleSource: source } },
      },
    ];
  }

  private onTurnStarted(fact: CanonicalUserIntentFact): ConversationDelta[] {
    const event = fact.event;
    const runtimeTurnId = fact.runtimeTurnId;
    const turnId = fact.productTurnId;
    this.currentTurnId = runtimeTurnId;
    this.currentTurnStartedModelOnly = fact.visibility === "modelOnly";
    // New runtimeTurn: the product turn mapping resets (1:1), the work-time baseline = this turn start.
    this.productTurnIdByRuntimeTurnId.delete(runtimeTurnId);
    if (turnId !== runtimeTurnId) this.productTurnIdByRuntimeTurnId.set(runtimeTurnId, turnId);
    this.runtimeTurnIdByProductTurnId.set(turnId, runtimeTurnId);
    this.productTurnSplitOrdinalByRuntimeTurnId.delete(runtimeTurnId);
    this.currentProductTurnStartedAtMs = this.ms(event);
    this.streamingTextRowId = null;
    this.streamingReasoningRowId = null;
    this.outputContinuationTextRowId = null;
    this.guideDrainOpen = false;

    // The ToolCallResult of a background Agent is only a launch ACK; close the tool row as
    // success first; the real end state of the child Agent later only opens a new turn as a model-only task-notification.
    // V4 used to not consume this authoritative fact by tool-use-id, so after a 429 the card stayed completed forever.
    const deltas: ConversationDelta[] = this.applyBackgroundTaskNotification(fact);
    const sharedContextRef = fact.sharedContextRefs?.[0];
    if (
      sharedContextRef &&
      this.snapshot.sharedContextImport &&
      "contextId" in this.snapshot.sharedContextImport &&
      this.snapshot.sharedContextImport.contextId === sharedContextRef.context_id &&
      (this.snapshot.sharedContextImport.status === "pending" ||
        this.snapshot.sharedContextImport.status === "reserved")
    ) {
      const sharedContextImport = {
        ...this.snapshot.sharedContextImport,
        status: "attached" as const,
      };
      this.snapshot = { ...this.snapshot, sharedContextImport };
      deltas.push({ op: "state.updated", patch: { sharedContextImport } });
    }
    // Marker timing: only when
    // the provider/model identity actually used this turn differs from the previous turn, is a
    // modelChange marker landed before the turnHeader. A normal first turn silentInitial produces no marker; an explicit sourceLess boundary
    // generates the "now using" marker. A thinking-depth change only updates config.thought, not the model identity.
    // Bug background: the old implementation landed the marker at onModelSelected (the switch action), so a draft-state prewarmed session
    // switching the model once would hang a [modelChange] above the first message.
    if (this.pendingWorktreeCreated) {
      const pending = this.pendingWorktreeCreated;
      this.pendingWorktreeCreated = null;
      deltas.push({
        op: "row.appended",
        row: this.worktreeCreatedRow(pending.event, turnId, pending.payload, "lightBoundary"),
      });
    }
    const config = this.snapshot.config;
    const hasModel = config.provider !== "" && config.model !== "";
    if (hasModel && this.lastTurnModel.kind === "sourceLess") {
      deltas.push({
        op: "row.appended",
        row: {
          ...this.rowBase(
            event,
            turnId,
            `model-initial:${turnId}:${config.provider}/${config.model}`,
          ),
          kind: "timelineMarker",
          lane: "lightBoundary",
          marker: {
            type: "modelChange",
            toProvider: config.provider,
            toModel: config.model,
            toThought: config.thought,
          },
        },
      });
    } else if (
      hasModel &&
      this.lastTurnModel.kind === "known" &&
      (this.lastTurnModel.provider !== config.provider || this.lastTurnModel.model !== config.model)
    ) {
      deltas.push({
        op: "row.appended",
        row: {
          ...this.rowBase(
            event,
            turnId,
            `model-change:${turnId}:${this.lastTurnModel.provider}/${this.lastTurnModel.model}->${config.provider}/${config.model}`,
          ),
          kind: "timelineMarker",
          // The lane is adjudicated by the projection (the UI must not infer placement semantics from the marker type on its own).
          lane: "lightBoundary",
          marker: {
            type: "modelChange",
            fromProvider: this.lastTurnModel.provider,
            fromModel: this.lastTurnModel.model,
            toProvider: config.provider,
            toModel: config.model,
            toThought: config.thought,
          },
        },
      });
    }
    if (hasModel) {
      this.lastTurnModel = {
        kind: "known",
        provider: config.provider,
        model: config.model,
        thought: config.thought,
      };
    }
    const headerBase = this.rowBase(event, turnId, turnId);
    const header: TurnHeaderRow = {
      ...headerBase,
      kind: "turnHeader",
      origin: fact.turnHeaderOrigin,
      executionKind: fact.executionKind,
      ...(fact.sourceCommandId ? { sourceCommandId: fact.sourceCommandId } : {}),
      ...(fact.originMeta ? { originMeta: fact.originMeta } : {}),
      ...(fact.workflowLaunch ? { workflowLaunch: fact.workflowLaunch } : {}),
      state: "running",
      startedAt: headerBase.createdAt,
    };
    this.turnHeaderRowIdByTurnId.set(turnId, header.rowId);
    deltas.push({ op: "row.appended", row: header });

    // model-only input (goal continuation etc.) produces no visible userInput row.
    if (fact.visibility === "visible") {
      const rowBase = this.rowBase(event, turnId, fact.entityId);
      const rootSourceCommandId = fact.provenance?.sourceCommandId ?? fact.sourceCommandId;
      const attachments = fact.attachments?.map((attachment, index) => ({
        ...attachment,
        ref: attachment.ref ?? `turn-attachment/${rowBase.rowId}/${index}`,
      }));
      const row: UserInputRow = {
        ...rowBase,
        kind: "userInput",
        text:
          fact.conversationQuotes || fact.botGroupSource
            ? (fact.intentText ?? fact.input)
            : fact.input,
        origin: fact.origin,
        ...(fact.sourceCommandId ? { sourceCommandId: fact.sourceCommandId } : {}),
        ...(rootSourceCommandId ? { rootSourceCommandId } : {}),
        ...(fact.inputOrigin ? { inputOrigin: fact.inputOrigin } : {}),
        ...(fact.conversationQuotes ? { conversationQuotes: fact.conversationQuotes } : {}),
        ...userInputSubmittedConfig(fact),
        ...(fact.botGroupSource ? { botGroupSource: fact.botGroupSource } : {}),
        ...(fact.clientId ? { clientId: fact.clientId } : {}),
        ...(fact.highspeed ? { highspeed: fact.highspeed } : {}),
        ...(fact.workflowLaunch ? { workflowLaunch: fact.workflowLaunch } : {}),
        ...(fact.epilogueStart === undefined ? {} : { epilogueStart: fact.epilogueStart }),
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(fact.source ? { source: fact.source } : {}),
      };
      // The workspace checkpoint takes the user messageId as targetMessageId.
      // An ordinary TurnStarted must also register the internal anchor of the userInput row, or the file-digest query
      // can only find the assistant messageId, and the expanded list would miss this turn checkpoint.
      this.registerCanonicalUserRowTarget(
        row.rowId,
        fact.entityId,
        fact.transcriptMessageId
          ? {
              entityId: fact.entityId,
              productTurnId: fact.productTurnId,
              transcriptMessageId: fact.transcriptMessageId,
              coveredByStableCompact: false,
              intent: {
                kind: fact.intentKind,
                text: fact.intentText,
                genUiContext: fact.genUiContext,
                ...(fact.sourceCommandId ? { sourceCommandId: fact.sourceCommandId } : {}),
                ...(fact.inputOrigin ? { inputOrigin: fact.inputOrigin } : {}),
                ...(fact.conversationQuotes ? { conversationQuotes: fact.conversationQuotes } : {}),
                ...(fact.botGroupSource ? { botGroupSource: fact.botGroupSource } : {}),
                ...(fact.clientId ? { clientId: fact.clientId } : {}),
                ...(fact.attachments ? { attachments: fact.attachments } : {}),
                ...(fact.queueItemId ? { queueItemId: fact.queueItemId } : {}),
                ...(fact.admissionSeq !== undefined ? { admissionSeq: fact.admissionSeq } : {}),
                ...(fact.admittedAt !== undefined ? { admittedAt: fact.admittedAt } : {}),
                ...(fact.requestedDelivery ? { requestedDelivery: fact.requestedDelivery } : {}),
                ...(fact.admittedDelivery ? { admittedDelivery: fact.admittedDelivery } : {}),
                ...(fact.fallbackReasonCode ? { fallbackReasonCode: fact.fallbackReasonCode } : {}),
                ...(fact.modelSelection ? { modelSelection: fact.modelSelection } : {}),
                ...(fact.mode ? { mode: fact.mode } : {}),
                ...(fact.planEnabled !== undefined ? { planEnabled: fact.planEnabled } : {}),
                ...(fact.provenance ? { provenance: fact.provenance } : {}),
              },
            }
          : undefined,
      );
      deltas.push({
        op: "row.appended",
        row,
      });
    }

    if (fact.executionKind === "agent") {
      deltas.push({
        op: "state.updated",
        patch: this.controlPatch({
          phase: "running",
          sessionEnded: false,
          canStop: true,
          stopState: "stoppable",
          stopTargetKind: "assistant",
          activeWorks: [
            {
              kind: fact.origin === "goalContinuation" ? "goalContinuation" : "primaryTurn",
              ...(fact.foregroundExecutionId
                ? { foregroundExecutionId: fact.foregroundExecutionId }
                : {}),
              // Auto-interrupt must be associated with the actually executing input, never guessed by the client from the last message.
              ...(fact.sourceCommandId ? { sourceCommandId: fact.sourceCommandId } : {}),
              startedAt: this.ms(event),
            },
          ],
          // After a new turn is accepted, the old error is no longer a current fact (same adjudication as the old reducer).
          lastError: null,
          apiRetry: null,
        }),
      });
    }
    // The visible /goal query establishes the live timeline identity with a controlOnly turn,
    // but the real execution belongs to the immediately following goalContinuation. If the control turn also advanced running, the consecutive chain
    // would briefly generate a second activeWorks, and the recovered projection would show a forged work lifecycle.
    return deltas;
  }

  private applyBackgroundTaskNotification(fact: CanonicalUserIntentFact): ConversationDelta[] {
    // End state and failure text prefer the structured result of this-turn originMeta, never parsing the summary text.
    // Each notification of a merged turn updates its own tool row.
    return parseSparkBackgroundTaskNotifications(fact.input, fact.originMeta).flatMap((parsed) =>
      this.applyBackgroundTaskNotificationBlock(fact, parsed),
    );
  }

  private applyBackgroundTaskNotificationBlock(
    fact: CanonicalUserIntentFact,
    parsed: SparkParsedBackgroundTaskNotification,
  ): ConversationDelta[] {
    const row = this.findToolRow(parsed.toolUseId);
    if (!row) return [];

    const notificationStatus = sparkBackgroundTaskNotificationToolUpdateStatus(
      parsed.notification.status,
    );
    const status: ToolCallRow["status"] =
      notificationStatus === "failed"
        ? "error"
        : notificationStatus === "stopped"
          ? "cancelled"
          : "success";
    const content =
      parsed.notification.result ?? parsed.notification.summary ?? parsed.notification.error;
    const next: ToolCallRow = {
      ...row,
      status,
      ...(content
        ? {
            output: buildToolOutput({ success: status === "success", content }, parsed.toolUseId),
          }
        : {}),
      endedAt: this.ms(fact.event),
    };
    if (status === "error") {
      next.error = {
        code: "fault.runtime.backgroundTaskFailed",
        message: parsed.notification.error ?? content ?? "Background task failed.",
      };
    } else {
      delete next.error;
    }
    return [{ op: "row.upserted", row: next }];
  }

  private onTurnComplete(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as TurnCompletePayload;
    this.outputContinuationTextRowId = null;
    const headerState = mapTurnResultToHeaderState(payload.resultType);
    const header = this.turnHeaderForEvent(event);
    if (header?.executionKind === "controlOnly") {
      // controlOnly has no Agent work time; especially duration=0 must not go down to old UIs, which would format
      // 0 seconds as "worked 1 second" for readability. Here only the visible turn closes; session control is untouched -
      // except the draft exit (see leaveDraftAfterControlOnlyTurn).
      const deltas = [
        ...this.upsertTurnHeader(event, headerState, undefined, payload.historyRoundCount),
        ...this.leaveDraftAfterControlOnlyTurn(
          payload.resultType === "success" ? "completedSuccess" : "completedInterrupted",
        ),
      ];
      this.currentTurnId = null;
      // After the turn closes, the model-only mark lapses with it, avoiding influence on the next attribution check.
      this.currentTurnStartedModelOnly = false;
      return deltas;
    }
    const phase: SessionControl["phase"] =
      payload.resultType === "success"
        ? "completedSuccess"
        : payload.resultType === "cancelled"
          ? "completedInterrupted"
          : "error";
    const streamClose = payload.resultType === "success" ? "complete" : "interrupted";
    const activeMs = this.activeMsForCompletion(event, payload.duration);

    // stopPausesActiveGoalTarget: when stop acts on any foreground work,
    // an active/verifying goal is forced into paused, waiting for an explicit resumeGoal.
    const goal = this.snapshot.goal;
    const pausedGoal: GoalState | undefined =
      payload.resultType === "cancelled" &&
      (goal?.status === "active" || goal?.status === "verifying")
        ? { ...goal, status: "paused" }
        : undefined;

    // stopKeepsQueueAndDisablesAutoDrain (stop effect): after interrupt the queue is kept as-is
    // and not auto-consumed -> a paused queue forms; pauseReason only explains the reason for the UI, not joining routing adjudication.
    const heldQueue =
      payload.resultType === "cancelled" &&
      payload.preserveQueueAutoDrainOnCancel !== true &&
      this.snapshot.queue.items.length > 0 &&
      (this.snapshot.queue.autoDrain || this.snapshot.queue.pauseReason !== "stopped")
        ? {
            ...this.snapshot.queue,
            autoDrain: false,
            pauseReason: "stopped" as const,
          }
        : undefined;

    const deltas: ConversationDelta[] = [
      ...this.closeStreamingRows(streamClose),
      // The turn end state also closes in-flight foreground tool rows (the closing invariant: an inputText stream filtered by the profile
      // must be implied by the unfilterable row.upserted, see profiles.ts).
      ...this.closeOpenToolRows(event, payload.resultType === "cancelled" ? "cancelled" : "error"),
      ...this.upsertTurnHeader(
        event,
        headerState,
        activeMs,
        payload.historyRoundCount,
        this.highspeedTimingForTurn(this.turnIdOf(event), activeMs),
      ),
      ...(payload.resultType === "success" ? this.markStableForkAssistant(event) : []),
      {
        op: "state.updated",
        patch: this.controlPatch(
          {
            phase,
            sessionEnded: phase !== "error",
            canStop: false,
            stopState: "idle",
            stopTargetKind: "unknown",
            activeWorks: [],
            // The old V4 reducer did not consume ModelNetworkStatus; after adding the projection, if a turn
            // enters its end state directly without cleanup, "reconnecting" would linger into the next turn.
            apiRetry: null,
          },
          pausedGoal,
          heldQueue,
        ),
      },
    ];
    this.currentTurnId = null;
    // After the turn closes, the model-only mark lapses with it, avoiding influence on the next attribution check.
    this.currentTurnStartedModelOnly = false;
    return deltas;
  }

  /**
   * draft has only one exit: the first turn closing. The phase `draft` definition is "pure in-memory, never had real content, gone on CLI
   * restart"; once a controlOnly turn closes, the session already has a piece of persisted visible history, and calling it draft again would
   * contradict cold recovery - the store seed would give it a terminal phase while the live projection stayed at draft. A hub-launched
   * session has only one controlOnly start turn, the live projection phase stays draft, so the sessions-index digest is dropped as draft by the task-index
   * syncer, and the sidebar waits for a restart to appear. So controlOnly closing advances phase only while the **session is still draft**
   * (success -> completedSuccess, cancel -> completedInterrupted, failure -> error); a control turn on a non-draft session
   * still never touches session control (the goal visible query turn must not forge running / work time, see onTurnStarted).
   */
  private leaveDraftAfterControlOnlyTurn(
    phase: Exclude<SessionControl["phase"], "draft" | "prewarming" | "running">,
  ): ConversationDelta[] {
    if (this.snapshot.control.phase !== "draft") return [];
    return [
      {
        op: "state.updated",
        patch: this.controlPatch({
          phase,
          sessionEnded: phase !== "error",
          canStop: false,
          stopState: "idle",
          stopTargetKind: "unknown",
          activeWorks: [],
        }),
      },
    ];
  }

  private onTurnError(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as TurnErrorPayload;
    this.outputContinuationTextRowId = null;
    if (this.turnHeaderForEvent(event)?.executionKind === "controlOnly") {
      const deltas = [
        ...this.upsertTurnHeader(event, "failed"),
        ...this.leaveDraftAfterControlOnlyTurn("error"),
      ];
      this.currentTurnId = null;
      // After the turn closes, the model-only mark lapses with it, avoiding influence on the next attribution check.
      this.currentTurnStartedModelOnly = false;
      return deltas;
    }
    // TurnError ends the current turn,
    // not an already accepted future input. The old reducer had no terminal queue patch, so core, to
    // prevent dangling after an error, could only send TurnSteerDiscarded first, losing user messages; now the existing queue
    // converts as-is into error-paused, waiting for an explicit setAutoDrain(true) to resume FIFO.
    const heldQueue =
      this.snapshot.queue.items.length > 0
        ? {
            ...this.snapshot.queue,
            autoDrain: false,
            pauseReason: "error" as const,
          }
        : undefined;
    return [
      ...this.closeStreamingRows("interrupted"),
      ...this.closeOpenToolRows(event, "error"),
      ...this.upsertTurnHeader(
        event,
        "failed",
        undefined,
        undefined,
        this.highspeedTimingForTurn(this.turnIdOf(event)),
      ),
      {
        op: "state.updated",
        patch: this.controlPatch(
          {
            phase: "error",
            sessionEnded: false,
            canStop: false,
            stopState: "idle",
            stopTargetKind: "unknown",
            activeWorks: [],
            // The event side carries no fault.* classification yet; pass the error type through first, refine the mapping once classification lands.
            lastError: {
              code: payload.error.code ?? payload.error.type ?? "fault.runtime.unknown",
              message: payload.error.message,
              recoverable: payload.error.retryable ?? LEGACY_TURN_ERROR_RECOVERABLE_FALLBACK,
              at: this.ms(event),
              // The old projection wrote every TurnError as runtime, losing the provider/network facts the adapter already recognized.
              source: payload.error.attribution?.source ?? "runtime",
              traceId: String(event.traceId),
              ...(payload.error.detail ? { detail: payload.error.detail } : {}),
              ...(payload.error.underlyingErrorMessage
                ? { underlyingErrorMessage: payload.error.underlyingErrorMessage }
                : {}),
              ...(payload.error.underlyingErrorDetail
                ? { underlyingErrorDetail: payload.error.underlyingErrorDetail }
                : {}),
              ...(payload.error.attribution ? { attribution: payload.error.attribution } : {}),
            },
            // Same as onTurnComplete: the end state is the fallback cleanup boundary of the retry lifecycle.
            apiRetry: null,
          },
          undefined,
          heldQueue,
        ),
      },
    ];
  }

  // -- Streaming output --

  private onModelNetworkStatus(event: SessionEvent): ConversationDelta[] {
    if (!this.acceptsActiveModelEvent(event)) return [];
    const payload = event.payload as ModelNetworkStatusPayload;
    if (
      (payload.querySource === undefined || payload.querySource === "main_turn") &&
      (payload.type === "model_request_completed" || payload.type === "model_request_failed") &&
      // Acceleration cards split into multiple hidden Providers by family (zai/bigmodel), no longer comparable with a single constant,
      // or a BigModel-account acceleration turn would be judged a normal turn and the saved time always 0.
      isHighspeedProviderId(payload.providerId) &&
      payload.durationMs !== undefined
    ) {
      // Bug root cause: after a mixed-Turn card expired it switched to a normal provider, and the old logic also accumulated the normal-model
      // retries/timeouts into Highspeed modelDurationMs, inflating saved time by the high-speed multiplier to hours.
      const turnId = this.turnIdOf(event);
      this.highspeedModelDurationByTurnId.set(
        turnId,
        (this.highspeedModelDurationByTurnId.get(turnId) ?? 0) + Math.max(0, payload.durationMs),
      );
    }
    switch (payload.type) {
      case "model_retry_scheduled": {
        const attempt = positiveInteger(payload.attempt, 1);
        const maxAttempts = Math.max(
          positiveInteger(payload.maxAttempts, attempt + 1),
          attempt + 1,
        );
        return this.setApiRetry({
          attempt,
          maxAttempts,
          nextRetryAt: this.ms(event) + nonNegativeInteger(payload.delayMs, 0),
          reasonCode:
            payload.errorCode === ModelErrorCode.ModelRequestVerificationConfigNetwork
              ? ModelErrorCode.ModelRequestVerificationConfigNetwork
              : modelRetryReasonCode(payload.reason),
        });
      }
      case "model_request_started":
        if (payload.streamRecovery) {
          return this.setApiRetry(
            this.streamRecoveryApiRetry(
              payload.streamRecovery.retryNumber,
              payload.streamRecovery.maxRetries,
              this.ms(event),
              this.snapshot.control.apiRetry?.reasonCode ?? "fault.network.sseDisconnected",
            ),
          );
        }
        // adapter attempt=2+ only says the retry request was sent, not that the connection recovered;
        // keep the current state, clean on the first valid text/reasoning/tool progress, avoiding label flicker.
        return positiveInteger(payload.attempt, 1) <= 1 ? this.setApiRetry(null) : [];
      case "model_request_completed":
        return this.setApiRetry(null);
      case "model_request_failed":
        return payload.retryable ? [] : this.setApiRetry(null);
      case "model_stream_stalled":
      case "model_first_provider_event":
      case "model_first_content":
      case "model_first_text":
      // The two ends of admission waiting are runtime observations, not UI states:
      // not mapped to retry/waiting labels.
      case "model_request_queued":
      case "model_request_admitted":
      case "model_request_observation":
        return [];
    }
  }

  private onStreamRecoveryStarted(event: SessionEvent): ConversationDelta[] {
    if (!this.acceptsActiveModelEvent(event)) return [];
    const payload = event.payload as StreamRecoveryStartedPayload;
    return this.setApiRetry(
      this.streamRecoveryApiRetry(
        payload.retryNumber,
        payload.maxRetries,
        this.ms(event),
        streamRecoveryReasonCode(payload.failureKind),
      ),
    );
  }

  private onStreamRecoveryTailDiscarded(event: SessionEvent): ConversationDelta[] {
    if (!this.acceptsActiveModelEvent(event)) return [];
    // Bug cause: Core already cut the failed assistant attempt with tail_discarded, but the old V4 projection ignored the event,
    // so the next reasoning/text arrival would wrongly close the old row as complete. Here it must be marked interrupted first,
    // letting the recovery stream open a new row with the new assistant identity, so the UI does not look like one continuous complete output.
    // Bug cause: tool rows opened by tool_input_start at stream-break but never finalized by tool_call also belong to
    // the voided tail - core synthesizes end states only for committed tools, so nobody closes these rows; the recovery request would open
    // another row with a new toolCallId, and the UI would show two "writing workflow" cards side by side. Committed (running /
    // pendingApproval) rows are not in this class; their end states are published by the executor itself.
    return [
      ...this.closeStreamingRows("interrupted"),
      ...this.closeOpenToolRows(event, "cancelled", (row) => row.status === "inputStreaming"),
    ];
  }

  private onStreamRecoveryRetryStarted(event: SessionEvent): ConversationDelta[] {
    if (!this.acceptsActiveModelEvent(event)) return [];
    const payload = event.payload as StreamRecoveryRetryStartedPayload;
    return this.setApiRetry(
      this.streamRecoveryApiRetry(
        payload.retryNumber,
        payload.maxRetries,
        this.ms(event),
        this.snapshot.control.apiRetry?.reasonCode ?? "fault.network.sseDisconnected",
      ),
    );
  }

  private streamRecoveryApiRetry(
    retryNumber: number,
    maxRetriesValue: number,
    nextRetryAt: number,
    reasonCode: string,
  ): ApiRetryState {
    const attempt = positiveInteger(retryNumber, 1);
    const maxRetries = Math.max(positiveInteger(maxRetriesValue, attempt), attempt);
    return {
      attempt,
      maxAttempts: maxRetries + 1,
      nextRetryAt,
      reasonCode,
    };
  }

  private setApiRetry(apiRetry: ApiRetryState | null): ConversationDelta[] {
    const current = this.snapshot.control.apiRetry;
    if (
      current === apiRetry ||
      (current !== null &&
        apiRetry !== null &&
        current.attempt === apiRetry.attempt &&
        current.maxAttempts === apiRetry.maxAttempts &&
        current.nextRetryAt === apiRetry.nextRetryAt &&
        current.reasonCode === apiRetry.reasonCode)
    ) {
      return [];
    }
    return [
      {
        op: "state.updated",
        patch: this.controlPatch({ apiRetry }),
      },
    ];
  }

  private acceptsActiveModelEvent(event: SessionEvent): boolean {
    if (!this.isRunning()) return false;
    // After stop/a new turn, old requests may arrive late; session-level state alone would let the old-turn
    // retry/progress cover the current input bar. When the current runtime turn is known, isolate by turnId.
    return (
      this.currentTurnId === null ||
      event.turnId === undefined ||
      String(event.turnId) === this.currentTurnId
    );
  }

  private onModelStreaming(fact: CanonicalAssistantSegmentFact): ConversationDelta[] {
    const event = fact.event;
    // Late end states never revive: streaming events arriving outside the run period are all rejected.
    // assistant conservation: rejecting a body-class event is not harmless dropping - when the projection is built later than
    // TurnStarted (publisher created mid-subscription), the whole reply would silently disappear until refresh
    // (the live vector of "the whole reply disappears"). The count is exposed to the gateway: mark stale,
    // and the next subscription forces re-hydration to backfill from persisted facts.
    if (!this.isRunning()) {
      const dropped = fact.stream;
      if (
        dropped.kind === "text_start" ||
        dropped.kind === "text_delta" ||
        dropped.kind === "reasoning_start" ||
        dropped.kind === "reasoning_delta"
      ) {
        this.droppedContentStreamEventCount += 1;
      }
      return [];
    }
    const payload = fact.stream;
    switch (payload.kind) {
      case "text_start":
        return this.openTextRow(event, fact);
      case "text_delta": {
        const open = this.streamingTextRowId === null ? this.openTextRow(event, fact) : [];
        return [
          ...open,
          {
            op: "row.delta",
            rowId: this.streamingTextRowId as number,
            path: "text",
            append: payload.delta,
          },
        ];
      }
      case "text_end":
        return this.closeTextRow("complete");
      case "reasoning_start":
        return this.openReasoningRow(event, fact);
      case "reasoning_delta": {
        const open =
          this.streamingReasoningRowId === null ? this.openReasoningRow(event, fact) : [];
        return [
          ...open,
          {
            op: "row.delta",
            rowId: this.streamingReasoningRowId as number,
            path: "text",
            append: payload.delta,
          },
        ];
      }
      case "reasoning_end":
        return this.closeReasoningRow();
      case "tool_input_start":
        return this.openToolRow(event, payload, fact.entityId);
      case "tool_input_delta": {
        return this.appendStreamingToolInput(event, payload);
      }
      case "tool_input_end":
        return this.flushStreamingToolInput(String(payload.toolCallId ?? ""));
      case "tool_call":
        return this.finalizeStreamingToolInput(event, payload);
      default:
        return [];
    }
  }

  private openTextRow(
    event: SessionEvent,
    fact: CanonicalAssistantSegmentFact,
  ): ConversationDelta[] {
    const close = this.closeTextRow("complete");
    const continuationRowId = this.outputContinuationTextRowId;
    this.outputContinuationTextRowId = null;
    const continuationRow =
      continuationRowId === null ? undefined : this.findRow(continuationRowId);
    const currentTurnId = this.turnIdOf(event);
    const lastVisibleRow = this.snapshot.rows.window.at(-1);
    if (
      continuationRow?.kind === "assistantText" &&
      continuationRow.turnId === currentTurnId &&
      lastVisibleRow?.rowId === continuationRow.rowId
    ) {
      // The runtime output-token Continue creates a new
      // assistantMessageId per provider request; the old projection thus split one sentence into history partial + turn-tail body. length
      // already gives exact eligibility on ModelComplete; here only the adjacent same-turn text row is reopened,
      // letting external continuous/replayable clients observe only one steadily growing assistant.
      const {
        actions: _actions,
        assistantResponseId: _assistantResponseId,
        feedback: _feedback,
        ...continuedBase
      } = continuationRow;
      const row: AssistantTextRow = {
        ...continuedBase,
        entityId: fact.entityId,
        ...(fact.stream.assistantResponseId
          ? { assistantResponseId: fact.stream.assistantResponseId }
          : {}),
        state: "streaming",
      };
      this.streamingTextRowId = row.rowId;
      this.entityIdByRowId.set(row.rowId, fact.entityId);
      const previousMessageId = this.messageIdByRowId.get(row.rowId);
      if (previousMessageId) {
        this.outputContinuationRowIdByMessageId.set(previousMessageId, row.rowId);
      }
      if (fact.transcriptMessageId) {
        this.messageIdByRowId.set(row.rowId, fact.transcriptMessageId);
      }
      return [...close, { op: "row.upserted", row }];
    }

    // Invariant: a non-output-token-Continue new segment must have a new rowId; existing streaming rows close first.
    const row: AssistantTextRow = {
      ...this.rowBase(event, this.turnIdOf(event), fact.entityId),
      kind: "assistantText",
      ...(fact.stream.assistantResponseId
        ? { assistantResponseId: fact.stream.assistantResponseId }
        : {}),
      text: "",
      state: "streaming",
    };
    this.streamingTextRowId = row.rowId;
    this.entityIdByRowId.set(row.rowId, fact.entityId);
    // forkAssistant anchor: assistant row -> authoritative messageId (carried by the provider stream first frame).
    if (fact.transcriptMessageId) {
      this.messageIdByRowId.set(row.rowId, fact.transcriptMessageId);
    }
    return [...close, { op: "row.appended", row }];
  }

  private closeTextRow(state: "complete" | "interrupted"): ConversationDelta[] {
    if (this.streamingTextRowId === null) return [];
    const row = this.findRow(this.streamingTextRowId);
    this.streamingTextRowId = null;
    if (row?.kind !== "assistantText") return [];
    return [{ op: "row.upserted", row: { ...row, state } }];
  }

  private onAssistantFeedbackUpdated(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as AssistantFeedbackUpdatedPayload;
    // When one message has multiple text blocks, live and cold recovery both use one row per block; the UI reads feedback from the last text row,
    // so writing to the first row would hide feedback with multiple rows (docs/chat/assistant-latest-part-actions.md).
    const row = this.snapshot.rows.window.findLast(
      (candidate): candidate is AssistantTextRow =>
        candidate.kind === "assistantText" && candidate.entityId === payload.entityId,
    );
    if (!row) return [];
    if (payload.feedback === null) {
      if (row.feedback === undefined) return [];
      const { feedback: _removedFeedback, ...withoutFeedback } = row;
      return [{ op: "row.upserted", row: withoutFeedback }];
    }
    if (row.feedback === payload.feedback) return [];
    return [{ op: "row.upserted", row: { ...row, feedback: payload.feedback } }];
  }

  private onHighspeedMetricsUpdated(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as HighspeedMetricsUpdatedPayload;
    const row = this.snapshot.rows.window.find(
      (candidate): candidate is UserInputRow =>
        candidate.kind === "userInput" && candidate.entityId === payload.entityId,
    );
    if (!row) return [];
    // Bug root cause: the end-state metrics update used to replace row.highspeed wholesale. The payload comes from the transcript raw metadata + elapsed fields,
    // lacking the fallbackAt the live projection just wrote via TurnExecutionModelFallback; the field the degradation Toast depends on was cleared,
    // and live disagreed with cold/replay results. The metrics update is an incremental supplement: field-level merge, add-only (spec section 5).
    return [
      {
        op: "row.upserted",
        row: { ...row, highspeed: { ...row.highspeed, ...payload.highspeed } },
      },
    ];
  }

  private onTurnExecutionModelFallback(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as TurnExecutionModelFallbackPayload;
    // Bug root cause: fallback voids the current assistant attempt, but the old projection only updated input-row metadata, leaving the old-model
    // text/reasoning rows in streaming; when the original model resumed, these contents would be wrongly marked complete, or even
    // spliced directly into the same row without text_start. Unfinalized tool input likewise never receives tool_call and must close with the voided attempt.
    // Tools already committed to execution are not handled here; they are closed by the core tool_abandoned event.
    const discardedStreamDeltas = this.acceptsActiveModelEvent(event)
      ? [
          ...this.closeStreamingRows("interrupted"),
          ...this.closeOpenToolRows(event, "cancelled", (row) => row.status === "inputStreaming"),
        ]
      : [];
    // Card expiry and other acceleration-request failures project onto the same acceleration input row: fallbackAt triggers the one-shot hint,
    // and fallbackReason lets the Renderer tell the "card expired" copy from the "acceleration service unavailable" copy.
    const turnId = this.turnIdOf(event);
    const row = this.snapshot.rows.window.find(
      (candidate): candidate is UserInputRow =>
        candidate.kind === "userInput" &&
        // Bug root cause: cold hydration rebuilds the product turnId, so the runtime turnId can no longer
        // associate the persisted input; inputId/sourceCommandId are the recovery-stable identities.
        (candidate.turnId === turnId ||
          (payload.inputId !== undefined && candidate.sourceCommandId === payload.inputId)) &&
        candidate.highspeed !== undefined,
    );
    if (!row?.highspeed) return discardedStreamDeltas;
    return [
      ...discardedStreamDeltas,
      {
        op: "row.upserted",
        row: {
          ...row,
          highspeed: {
            ...row.highspeed,
            fallbackAt: event.timestamp.getTime(),
            fallbackReason: payload.reason,
          },
        },
      },
    ];
  }

  private openReasoningRow(
    event: SessionEvent,
    fact: CanonicalAssistantSegmentFact,
  ): ConversationDelta[] {
    const close = this.closeReasoningRow();
    const row: ReasoningRow = {
      ...this.rowBase(event, this.turnIdOf(event), fact.entityId),
      kind: "reasoning",
      // Bug cause: the canonical stream already carries the assistant response identity, but the old projection kept it only on body and tool rows,
      // so the UI could not deterministically file reasoning of the same response into the CUA Group.
      ...(fact.stream.assistantResponseId
        ? { assistantResponseId: fact.stream.assistantResponseId }
        : {}),
      text: "",
      state: "streaming",
    };
    this.streamingReasoningRowId = row.rowId;
    this.entityIdByRowId.set(row.rowId, fact.entityId);
    return [...close, { op: "row.appended", row }];
  }

  private closeReasoningRow(state: "complete" | "interrupted" = "complete"): ConversationDelta[] {
    if (this.streamingReasoningRowId === null) return [];
    const row = this.findRow(this.streamingReasoningRowId);
    this.streamingReasoningRowId = null;
    if (row?.kind !== "reasoning") return [];
    return [{ op: "row.upserted", row: { ...row, state } }];
  }

  private closeStreamingRows(state: "complete" | "interrupted"): ConversationDelta[] {
    return [...this.closeTextRow(state), ...this.closeReasoningRow(state)];
  }

  // The turn end state closes all foreground non-terminal tool rows (late end states never reviving is guaranteed by the isRunning gate);
  // `only` lets stream recovery close only the unfinalized part.
  private closeOpenToolRows(
    event: SessionEvent,
    status: "cancelled" | "error",
    only?: (row: ToolCallRow) => boolean,
  ): ConversationDelta[] {
    if (this.openForegroundToolCallIds.size === 0) return [];
    const openRows: ToolCallRow[] = [];
    for (const toolCallId of this.openForegroundToolCallIds) {
      const row = this.findToolRow(toolCallId);
      // A derived index must not become a second authoritative state; always re-check against the current snapshot row before closing.
      if (!row || !this.isOpenForegroundToolRow(row)) continue;
      if (only && !only(row)) continue;
      openRows.push(row);
    }
    if (openRows.length === 0) return [];
    // The Set insertion order may change with late reopen; rowId increases monotonically, so after sorting the old timeline delta order holds.
    if (openRows.length > 1) {
      openRows.sort((left, right) => left.rowId - right.rowId);
    }
    const deltas: ConversationDelta[] = [];
    const closedToolCallIds = new Set<string>();
    for (const row of openRows) {
      const next: ToolCallRow = {
        ...row,
        status,
        inputText: `${row.inputText ?? ""}${this.takePendingStreamingToolInput(row.toolCallId)}`,
        endedAt: this.ms(event),
      };
      delete next.approvalInteractionId;
      if (status === "error") {
        // On early executor exit or missing events, the old projection closed tools only on the stop path;
        // a success/error turn would leave running rows, misjudged by the UI as thinking after the cold snapshot lost the header.
        next.error = {
          code: "fault.runtime.toolLifecycleIncomplete",
          message: "Tool call ended without a terminal event.",
        };
      } else {
        delete next.error;
      }
      closedToolCallIds.add(row.toolCallId);
      deltas.push({ op: "row.upserted", row: next });
    }

    const pendingInteractions = this.snapshot.pendingInteractions.filter(
      (interaction) =>
        !(
          (interaction.payload.kind === "permission" ||
            interaction.payload.kind === "userInput" ||
            interaction.payload.kind === "pluginInstall") &&
          typeof interaction.payload.toolCallId === "string" &&
          closedToolCallIds.has(interaction.payload.toolCallId)
        ),
    );
    if (pendingInteractions.length !== this.snapshot.pendingInteractions.length) {
      deltas.push({ op: "state.updated", patch: { pendingInteractions } });
    }
    return deltas;
  }

  private isOpenForegroundToolRow(row: ToolCallRow): boolean {
    return (
      row.backgrounded !== true &&
      (row.status === "inputStreaming" ||
        row.status === "pendingApproval" ||
        row.status === "running")
    );
  }

  private updateToolIndexesAfterDeltas(deltas: readonly ConversationDelta[]): void {
    for (const delta of deltas) {
      if (delta.op === "row.appended" || delta.op === "row.upserted") {
        if (delta.row.kind !== "toolCall") continue;
        if (this.isOpenForegroundToolRow(delta.row)) {
          this.openForegroundToolCallIds.add(delta.row.toolCallId);
        } else {
          this.openForegroundToolCallIds.delete(delta.row.toolCallId);
        }
        continue;
      }
      if (delta.op !== "row.removed") continue;
      for (const [toolCallId, rowId] of this.toolRowIdByCallId) {
        if (rowId < delta.fromRowId) continue;
        // Bug cause: rewind used to delete only rows/message indexes, and the old toolCallId still blocked the new branch
        // from reopening a streaming tool with the same id; the open tracker would also keep rows that no longer exist.
        this.toolRowIdByCallId.delete(toolCallId);
        this.openForegroundToolCallIds.delete(toolCallId);
        this.fileToolInputPreviewByCallId.delete(toolCallId);
      }
      this.pruneRemovedSubagentIndexes();
    }
  }

  private pruneRemovedSubagentIndexes(): void {
    for (const [agentId, rowId] of this.subagentRowIdByAgentId) {
      if (this.findRow(rowId)?.kind === "subagent") continue;
      // Bug cause: rewind only rebuilt rowIndex, and old agent aliases would still be enumerated by every later subagent
      // materialization. Clean once by the authoritative snapshot only after row.removed has applied,
      // avoiding growth with deleted history in long sessions; ordinary events never scan that index.
      this.subagentRowIdByAgentId.delete(agentId);
    }
  }

  // -- tool call state machine --

  private openToolRow(
    event: SessionEvent,
    payload: CanonicalModelStream,
    entityId?: string,
  ): ConversationDelta[] {
    const toolCallId = String(payload.toolCallId ?? "");
    if (
      toolCallId === "" ||
      shouldHideInvalidToolCallFromProduct(payload.toolName) ||
      this.toolRowIdByCallId.has(toolCallId)
    ) {
      return [];
    }
    const row: ToolCallRow = {
      ...this.rowBase(event, this.turnIdOf(event), toolCallId),
      kind: "toolCall",
      ...(payload.assistantResponseId ? { assistantResponseId: payload.assistantResponseId } : {}),
      toolCallId,
      toolName: payload.toolName ?? "",
      status: "inputStreaming",
      inputText: "",
    };
    this.toolRowIdByCallId.set(toolCallId, row.rowId);
    if (isSparkFileStreamingToolInputPreviewTool(row.toolName)) {
      this.fileToolInputPreviewByCallId.set(toolCallId, {
        lastPublishedAt: null,
        pendingAppend: "",
      });
    }
    if (entityId) this.entityIdByRowId.set(row.rowId, entityId);
    return [{ op: "row.appended", row }];
  }

  private appendStreamingToolInput(
    event: SessionEvent,
    payload: CanonicalModelStream,
  ): ConversationDelta[] {
    const toolCallId = String(payload.toolCallId ?? "");
    const rowId = this.toolRowIdByCallId.get(toolCallId);
    if (rowId === undefined || this.findToolRow(toolCallId)?.input !== undefined) return [];
    const state = this.fileToolInputPreviewByCallId.get(toolCallId);
    if (!state) {
      return [{ op: "row.delta", rowId, path: "inputText", append: payload.delta }];
    }

    state.pendingAppend += payload.delta;
    const now = this.ms(event);
    if (
      state.lastPublishedAt !== null &&
      now - state.lastPublishedAt < SPARK_FILE_STREAMING_TOOL_INPUT_PREVIEW_MIN_INTERVAL_MS
    ) {
      return [];
    }

    const append = state.pendingAppend;
    state.pendingAppend = "";
    state.lastPublishedAt = now;
    return append === "" ? [] : [{ op: "row.delta", rowId, path: "inputText", append }];
  }

  private flushStreamingToolInput(toolCallId: string): ConversationDelta[] {
    const append = this.takePendingStreamingToolInput(toolCallId);
    if (append === "") return [];
    const rowId = this.toolRowIdByCallId.get(toolCallId);
    return rowId === undefined ? [] : [{ op: "row.delta", rowId, path: "inputText", append }];
  }

  private takePendingStreamingToolInput(toolCallId: string): string {
    const state = this.fileToolInputPreviewByCallId.get(toolCallId);
    this.fileToolInputPreviewByCallId.delete(toolCallId);
    return state?.pendingAppend ?? "";
  }

  private finalizeStreamingToolInput(
    event: SessionEvent,
    payload: CanonicalModelStream,
  ): ConversationDelta[] {
    const toolCallId = String(payload.toolCallId ?? "");
    if (toolCallId === "") return [];
    this.fileToolInputPreviewByCallId.delete(toolCallId);
    if (shouldHideInvalidToolCallFromProduct(payload.toolName)) return [];
    const inputText = stringifyToolInput(payload.input);
    const existing = this.findToolRow(toolCallId);
    // scheduled or a complete tool_call has finalized the input; a late raw stream must not overwrite the execution identity.
    if (existing?.input !== undefined) return [];
    if (existing) {
      return [
        {
          op: "row.upserted",
          row: {
            ...existing,
            ...(payload.assistantResponseId
              ? { assistantResponseId: payload.assistantResponseId }
              : {}),
            toolName: existing.toolName || payload.toolName || "",
            inputText,
            input: payload.input,
          },
        },
      ];
    }

    const row: ToolCallRow = {
      ...this.rowBase(event, this.turnIdOf(event), toolCallId),
      kind: "toolCall",
      ...(payload.assistantResponseId ? { assistantResponseId: payload.assistantResponseId } : {}),
      toolCallId,
      toolName: payload.toolName ?? "",
      status: "inputStreaming",
      inputText,
      input: payload.input,
    };
    this.toolRowIdByCallId.set(toolCallId, row.rowId);
    return [{ op: "row.appended", row }];
  }

  private onStreamingToolIdentity(event: SessionEvent): ConversationDelta[] {
    if (this.isMirroredSubagentToolEvent(event) || !this.acceptsActiveModelEvent(event)) return [];
    const payload = event.payload as StreamingToolLedgerPayload;
    if (
      payload.status !== "tool_call_closed" ||
      payload.input === undefined ||
      payload.toolName === DEFERRED_TOOL_CALL_NAME ||
      shouldHideInvalidToolCallFromProduct(payload.toolName)
    )
      return [];
    const row = this.findToolRow(String(payload.toolCallId));
    if (row?.toolName !== DEFERRED_TOOL_CALL_NAME) return [];
    // Stream-break recovery may commit a tool error directly without scheduled; the target identity takes the call Core already closed,
    // only backfilling the wrapper row, triggering no business updates like the scheduled Todo, and resetting no existing state or error.
    return [
      {
        op: "row.upserted",
        row: {
          ...row,
          toolName: payload.toolName,
          input: payload.input,
          inputText: stringifyToolInput(payload.input),
        },
      },
    ];
  }

  private onToolCallScheduled(event: SessionEvent): ConversationDelta[] {
    if (this.isMirroredSubagentToolEvent(event) || !this.isRunning()) return [];
    const payload = event.payload as ToolCallScheduledPayload;
    const toolCallId = String(payload.toolCallId);
    this.fileToolInputPreviewByCallId.delete(toolCallId);
    if (shouldHideInvalidToolCallFromProduct(payload.toolName)) return [];
    const inputText = stringifyToolInput(payload.input);
    const cuaAction = readOfficialCuaAction(payload.toolName);
    const cuaApp =
      cuaAction && cuaAction !== "list_apps"
        ? resolveCuaAppIdentity(payload.input, this.latestListAppsSnapshot)
        : undefined;
    const existing = this.findToolRow(toolCallId);
    const planDeltas = this.todoPlanDeltas(
      event,
      extractPlanStepsFromToolInput({
        title: payload.toolName,
        kind: payload.toolName,
        input: payload.input,
      }),
    );
    if (existing) {
      // replayable filters row.delta(inputText), so the final upsert must carry the full inputText.
      // Otherwise disconnect recovery would only see the structured input, losing the input-text end state of the v4 row.
      return [
        {
          op: "row.upserted",
          row: {
            ...existing,
            toolName: payload.toolName,
            ...(payload.assistantMessageId
              ? { assistantResponseId: String(payload.assistantMessageId) }
              : {}),
            inputText,
            input: payload.input,
            ...(cuaApp ? { cuaApp } : {}),
            ...(payload.display?.kind === "mcp_tool" ? { display: payload.display } : {}),
          },
        },
        ...planDeltas,
      ];
    }
    const row: ToolCallRow = {
      ...this.rowBase(event, this.turnIdOf(event), toolCallId),
      kind: "toolCall",
      ...(payload.assistantMessageId
        ? { assistantResponseId: String(payload.assistantMessageId) }
        : {}),
      toolCallId,
      toolName: payload.toolName,
      status: "inputStreaming",
      inputText,
      input: payload.input,
      ...(cuaApp ? { cuaApp } : {}),
      ...(payload.display?.kind === "mcp_tool" ? { display: payload.display } : {}),
    };
    this.toolRowIdByCallId.set(toolCallId, row.rowId);
    return [{ op: "row.appended", row }, ...planDeltas];
  }

  private onToolCallActivity(event: SessionEvent): ConversationDelta[] {
    if (this.isMirroredSubagentToolEvent(event) || !this.isRunning()) return [];
    const payload = event.payload as ToolCallStartedPayload;
    this.recordHighspeedToolStarted(
      this.turnIdOf(event),
      String(payload.toolCallId),
      this.ms(event),
    );
    const row = this.findToolRow(String(payload.toolCallId));
    if (!row) return [];
    return projectToolActivity(event, row);
  }

  /**
   * MCP `notifications/progress` (A8) -> the progress on the row. Written only while running:
   * a progress notification arriving late after the end state must not relight a success/error row; bash stdout byte progress is not consumed here.
   */
  private onToolCallProgress(event: SessionEvent): ConversationDelta[] {
    if (this.isMirroredSubagentToolEvent(event) || !this.isRunning()) return [];
    const payload = event.payload as ToolCallProgressPayload;
    const row = this.findToolRow(String(payload.toolCallId));
    if (!row || row.status !== "running") return [];
    // Both branches share ToolCallProgress: the Bash tail window and the MCP percentage must project separately, avoiding mutual overwrite after merging.
    if (row.toolName === "Bash") return projectToolActivity(event, row);
    const total =
      typeof payload.total === "number" && Number.isFinite(payload.total) && payload.total > 0
        ? payload.total
        : undefined;
    const fraction =
      total !== undefined &&
      typeof payload.progress === "number" &&
      Number.isFinite(payload.progress)
        ? Math.min(1, Math.max(0, payload.progress / total))
        : undefined;
    const message =
      typeof payload.message === "string" && payload.message.trim().length > 0
        ? payload.message.trim().slice(0, 200)
        : undefined;
    if (fraction === undefined && message === undefined && total === undefined) return [];
    return [
      {
        op: "row.upserted",
        row: {
          ...row,
          progress: {
            ...(fraction !== undefined ? { fraction } : {}),
            ...(total !== undefined ? { total } : {}),
            ...(message !== undefined ? { message } : {}),
            updatedAt: this.ms(event),
          },
        },
      },
    ];
  }

  private onToolCallResult(event: SessionEvent): ConversationDelta[] {
    if (this.isMirroredSubagentToolEvent(event) || !this.isRunning()) return [];
    const payload = event.payload as ToolCallResultPayload;
    const toolCallId = String(payload.toolCallId);
    this.recordHighspeedToolEnded(
      this.turnIdOf(event),
      toolCallId,
      this.ms(event),
      payload.duration,
    );
    const row = this.findToolRow(toolCallId);
    if (!row) return [];
    const success = payload.result.success;
    if (success && readOfficialCuaAction(row.toolName) === "list_apps") {
      // The digest identity must come from the success fact the Agent already observed; a failure result must not clear the old snapshot.
      const snapshot = parseListAppsSnapshot(payload.result.content, payload.result.display);
      if (snapshot) this.latestListAppsSnapshot = snapshot;
    }
    const display = toProtocolToolCallDisplay(payload.result.display);
    const next: ToolCallRow = {
      ...row,
      status: success ? "success" : "error",
      // The end state clears the running progress (R7).
      progress: undefined,
      output: buildToolOutput(payload.result, toolCallId),
      ...(display ? { display } : {}),
      endedAt: this.ms(event),
    };
    if (!success) {
      next.error = {
        code: payload.result.error?.type ?? "fault.runtime.toolFailed",
        message: payload.result.error?.message ?? "Tool execution failed.",
      };
    }
    const planDeltas = success
      ? this.todoPlanDeltas(
          event,
          extractPlanStepsFromToolOutput({
            title: row.toolName,
            kind: row.toolName,
            output: payload.result.content,
          }),
        )
      : [];
    return [{ op: "row.upserted", row: next }, ...planDeltas];
  }

  /**
   * TodoWrite projects both the live plan and the current goal iteration.
   * Before V4 only the tool row was kept, and the top-right digest could not rebuild per-turn action/status after live/cold recovery.
   * Turns advance only by the verifier boundary; TodoWrite only updates the currently open turn, never adding a turn on its own.
   */
  private todoPlanDeltas(
    event: SessionEvent,
    steps: ReturnType<typeof extractPlanStepsFromToolInput>,
  ): ConversationDelta[] {
    if (!steps) return [];
    const items = steps.map((step, index) => ({
      id: step.id || `todo-${index + 1}`,
      content: step.title,
      status:
        step.status === "in_progress"
          ? ("inProgress" as const)
          : step.status === "completed"
            ? ("completed" as const)
            : ("pending" as const),
    }));
    const updatedAt = this.ms(event);
    const goal = this.snapshot.goal;
    if (!goal) {
      return [{ op: "state.updated", patch: { plan: { items, updatedAt } } }];
    }

    const iteration =
      goal.status === "verifying" || goal.status === "verified" || goal.status === "failed"
        ? Math.max(1, goal.iteration)
        : Math.max(1, goal.iteration + 1);
    const iterations = [
      ...goal.iterations.filter((entry) => entry.iteration !== iteration),
      { iteration, items, updatedAt },
    ].sort((left, right) => left.iteration - right.iteration);
    return [
      {
        op: "state.updated",
        patch: {
          goal: { ...goal, iterations },
          plan: { items, updatedAt },
        },
      },
    ];
  }

  private onToolCallError(event: SessionEvent): ConversationDelta[] {
    if (this.isMirroredSubagentToolEvent(event) || !this.isRunning()) return [];
    const payload = event.payload as ToolCallErrorPayload;
    this.recordHighspeedToolEnded(this.turnIdOf(event), String(payload.toolCallId), this.ms(event));
    const row = this.findToolRow(String(payload.toolCallId));
    if (!row) return [];
    const cancelled =
      payload.error.type === CoreErrorType.ToolCancelled || payload.error.code === "TOOL_CANCELLED";
    return [
      {
        op: "row.upserted",
        row: {
          ...row,
          // Stop produces tool_cancelled first, then a cancelled turn; if the tool
          // end state were written as error first, the later turn reducer closing only running rows could not correct it to stopped.
          status: cancelled ? "cancelled" : "error",
          progress: undefined,
          ...(cancelled
            ? { error: undefined }
            : { error: { code: payload.error.type, message: payload.error.message } }),
          endedAt: this.ms(event),
        },
      },
    ];
  }

  // -- Permission interaction (blocking interaction -> state) --

  private onPluginInstallRequested(event: SessionEvent): ConversationDelta[] {
    // The async catalog-resolution/confirmation tail of an old turn must not overwrite the interaction projection of a new turn.
    if (!this.acceptsActiveModelEvent(event)) return [];
    const payload = event.payload as { interactionId: string; request: unknown };
    const request = pluginInstallRequestPayloadSchema.parse(payload.request);
    const row = this.findToolRow(request.toolCallId);
    const interaction: PendingInteraction = {
      interactionId: payload.interactionId,
      kind: "pluginInstall",
      anchorRowId: row?.rowId ?? null,
      createdAt: this.ms(event),
      payload: request,
    };
    return [
      ...(row
        ? [
            {
              op: "row.upserted" as const,
              row: {
                ...row,
                status: "pendingApproval" as const,
                approvalInteractionId: interaction.interactionId,
              },
            },
          ]
        : []),
      {
        op: "state.updated",
        patch: {
          pendingInteractions: [
            ...this.snapshot.pendingInteractions.filter(
              (item) => item.interactionId !== interaction.interactionId,
            ),
            interaction,
          ],
        },
      },
    ];
  }

  private onPermissionRequested(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as PermissionRequestedPayload;
    const toolCallId = String(payload.toolCallId);
    const interactionId = payload.requestId ?? `perm-${toolCallId}`;
    const interaction = this.createPendingInteractionFromPermissionEvent(
      event,
      payload,
      toolCallId,
      interactionId,
    );
    const deltas: ConversationDelta[] = [];
    const row = this.findToolRow(toolCallId);
    if (row) {
      deltas.push({
        op: "row.upserted",
        row: {
          ...row,
          status: "pendingApproval",
          approvalInteractionId: interactionId,
        },
      });
    }
    deltas.push({
      op: "state.updated",
      patch: {
        pendingInteractions: [...this.snapshot.pendingInteractions, interaction],
      },
    });
    return deltas;
  }

  private createPendingInteractionFromPermissionEvent(
    event: SessionEvent,
    payload: PermissionRequestedPayload,
    toolCallId: string,
    interactionId: string,
  ): PendingInteraction {
    if (isAskUserQuestionToolName(payload.toolName)) {
      // The permission_requested of AskUserQuestion is only a runtime waiting state;
      // the v4 UI needs structured questions to backfill answers, not an Allow/Deny permission popup.
      return {
        interactionId,
        kind: "userInput",
        anchorRowId: this.toolRowIdByCallId.get(toolCallId) ?? null,
        createdAt: this.ms(event),
        payload: {
          kind: "userInput",
          prompt: payload.reason,
          freeText: true,
          toolCallId,
          toolName: payload.toolName,
          traceId: event.traceId,
          input: payload.input,
          schema: { toolName: payload.toolName },
          questions: readAskUserQuestionPayloadQuestions(payload.input),
          ...(payload.origin ? { origin: payload.origin } : {}),
        },
      };
    }
    if (payload.toolName === MCP_ELICITATION_TOOL_NAME) {
      // MCP elicitation: requestedSchema -> structured questions,
      // same mapping as the broker, and the v4 UI reuses ElicitationDialog.
      const elicitation = isPlainRecord(payload.input) ? payload.input : {};
      return {
        interactionId,
        kind: "userInput",
        anchorRowId: this.toolRowIdByCallId.get(toolCallId) ?? null,
        createdAt: this.ms(event),
        payload: {
          kind: "userInput",
          prompt: payload.reason,
          freeText: true,
          toolCallId,
          toolName: payload.toolName,
          traceId: event.traceId,
          input: payload.input,
          schema: {
            interaction: MCP_ELICITATION_INTERACTION,
            serverName: elicitation.serverName,
            requestedSchema: elicitation.requestedSchema,
          },
          questions: mcpElicitationQuestions(payload.reason, elicitation.requestedSchema),
          ...(payload.origin ? { origin: payload.origin } : {}),
        },
      };
    }
    if (isExitPlanModeToolName(payload.toolName)) {
      // ExitPlanMode reuses the userInput/elicitation channel to carry plan-approval feedback;
      // an ordinary permission payload cannot express the business semantics of approve/custom feedback.
      return {
        interactionId,
        kind: "userInput",
        anchorRowId: this.toolRowIdByCallId.get(toolCallId) ?? null,
        createdAt: this.ms(event),
        payload: {
          kind: "userInput",
          prompt: payload.reason,
          freeText: true,
          toolCallId,
          toolName: payload.toolName,
          traceId: event.traceId,
          input: payload.input,
          schema: { interaction: "plan_approval", toolName: payload.toolName },
          questions: [createExitPlanModeApprovalQuestion(payload.reason)],
          ...(payload.origin ? { origin: payload.origin } : {}),
        },
      };
    }
    const askDisplay = toProtocolToolCallDisplay(payload.display);
    return {
      interactionId,
      kind: "permission",
      anchorRowId: this.toolRowIdByCallId.get(toolCallId) ?? null,
      createdAt: this.ms(event),
      payload: {
        kind: "permission",
        toolCallId,
        toolName: payload.toolName,
        summary: payload.reason,
        detail: payload.input,
        freeText: true,
        ...(payload.fullAccessSupported === true && !payload.origin && !payload.optionsPolicy
          ? payload.approvalMode === "user-once"
            ? { modeSwitch: "fullAccessOnly" as const }
            : {
                modeSwitch: "choose" as const,
                fullAccessOption: {
                  optionId: PERMISSION_FULL_ACCESS_OPTION_ID,
                  label: "Full access",
                  kind: "custom" as const,
                  response: {
                    decision: "deny" as const,
                    reason: "Full access requires V4 approval",
                  },
                },
              }
          : {}),
        ...(payload.origin ? { origin: payload.origin } : {}),
        ...(askDisplay ? { display: askDisplay } : {}),
        options: [
          ...buildProtocolPermissionOptions({
            approvalMode: payload.approvalMode,
            input: payload.input,
            suggestedPermissionUpdates: payload.suggestedPermissionUpdates,
            ...(payload.optionsPolicy ? { optionsPolicy: payload.optionsPolicy } : {}),
            toolName: payload.toolName,
          }).map((option) => ({
            optionId:
              option.kind === "allow_once"
                ? "allowOnce"
                : option.kind === "allow_always"
                  ? "allowAlways"
                  : option.optionId,
            label: option.name,
            // The session-no-confirm kind maps to allowAlways in the closed set (same ordering slot / style as always allow),
            // and the optionId stays allowSession - the broker hits it precisely by it, the GUI localizes by name.
            kind:
              option.kind === "allow_once"
                ? ("allowOnce" as const)
                : option.kind === "allow_always" ||
                    option.kind === SESSION_ALLOW_PERMISSION_OPTION_KIND
                  ? ("allowAlways" as const)
                  : ("deny" as const),
            response: option.response,
          })),
          // workflow Refine is only delivered on v4 (the legacy option list deliberately excludes it, see the session-mapper comment).
          // A static response is an ordinary deny: any consumer not recognizing that
          // optionId (a reply without freeText) degrades to rejection; feedback escalation only happens in
          // the interaction-broker special-case for freeText.
          ...(payload.toolName === CREATE_WORKFLOW_TOOL_NAME ||
          payload.toolName === AMEND_WORKFLOW_TOOL_NAME
            ? [
                {
                  optionId: WORKFLOW_REFINE_PERMISSION_OPTION_ID,
                  label: "Refine",
                  kind: "custom" as const,
                  response: { decision: "deny" as const, reason: "Denied" },
                },
              ]
            : []),
        ],
      },
    };
  }

  private onPermissionResolved(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as PermissionResolvedPayload;
    return this.settlePermission(
      String(payload.toolCallId),
      payload.decision === "deny" ? "cancelled" : "running",
    );
  }

  private onPermissionDenied(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as PermissionDeniedPayload;
    return this.settlePermission(String(payload.toolCallId), "cancelled");
  }

  private onWorkspaceHookReviewRequested(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as WorkspaceHookReviewRequestedPayload;
    const request = workspaceHookReviewRequestPayloadSchema.parse(payload.request);
    const current = this.snapshot.pendingInteractions.find(
      (item) => item.payload.kind === "workspaceHookReview",
    );
    if (current?.payload.kind === "workspaceHookReview") {
      const verdict = verdictWorkspaceHookReviewRequest(current.payload, request);
      // A cross-flow takeover is only allowed after onSessionResumed has cleared the old review (the epoch apply policy lives in
      // onSessionResumed); no other stale/replay/conflict may overwrite or extend the current authority.
      if (verdict !== "same_flow_advance") {
        return [];
      }
    }
    const interaction: PendingInteraction = {
      interactionId: request.interactionId,
      kind: "workspaceHookReview",
      anchorRowId: null,
      createdAt: request.createdAt,
      payload: request,
    };
    // A higher generation of the same flow is the only legal replacement; a cross-flow takeover after a Runtime restart must first pass
    // SessionResumed clearing the old authority. Still replaced atomically here, so no historical abnormal state leaves multiple reviews.
    const pendingInteractions = this.snapshot.pendingInteractions.filter(
      (item) => item.payload.kind !== "workspaceHookReview",
    );
    pendingInteractions.push(interaction);
    return [{ op: "state.updated", patch: { pendingInteractions } }];
  }

  private onWorkspaceHookReviewSettled(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as WorkspaceHookReviewSettledPayload;
    return this.removeWorkspaceHookReview(payload.interactionId);
  }

  private onWorkspaceHookReviewSuperseded(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as WorkspaceHookReviewSupersededPayload;
    return this.removeWorkspaceHookReview(payload.interactionId);
  }

  private removeWorkspaceHookReview(interactionId: string): ConversationDelta[] {
    const pendingInteractions = this.snapshot.pendingInteractions.filter(
      (item) =>
        !(item.payload.kind === "workspaceHookReview" && item.interactionId === interactionId),
    );
    return pendingInteractions.length === this.snapshot.pendingInteractions.length
      ? []
      : [{ op: "state.updated", patch: { pendingInteractions } }];
  }

  /**
   * Soft gate: handles the WorkspaceHookAdmissionUpdated event.
   *
   * pendingCount > 0 -> write snapshot.workspaceHookAdmission (the hint bar appears);
   * pendingCount === 0 -> set null (the hint bar disappears).
   */
  private onWorkspaceHookAdmissionUpdated(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as WorkspaceHookAdmissionUpdatedPayload;
    const workspaceHookAdmission =
      payload.pendingCount === 0
        ? null
        : {
            pendingCount: payload.pendingCount,
            bundleDigest: payload.bundleDigest,
            ...(payload.workspaceIdentity ? { workspaceIdentity: payload.workspaceIdentity } : {}),
          };
    return [{ op: "state.updated", patch: { workspaceHookAdmission } }];
  }

  private onUserInputAutoResolutionUpdated(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as UserInputAutoResolutionUpdatedPayload;
    let changed = false;
    const pendingInteractions = this.snapshot.pendingInteractions.map((interaction) => {
      if (
        interaction.interactionId !== payload.interactionId ||
        interaction.payload.kind !== "userInput"
      ) {
        return interaction;
      }
      changed = true;
      return {
        ...interaction,
        autoResolution: payload.autoResolution,
      };
    });
    return changed ? [{ op: "state.updated", patch: { pendingInteractions } }] : [];
  }

  private settlePermission(toolCallId: string, status: ToolCallRow["status"]): ConversationDelta[] {
    const deltas: ConversationDelta[] = [];
    const row = this.findToolRow(toolCallId);
    if (row) {
      const next: ToolCallRow = { ...row, status };
      delete next.approvalInteractionId;
      deltas.push({ op: "row.upserted", row: next });
    }
    const remaining = this.snapshot.pendingInteractions.filter(
      (item) =>
        !(
          (item.payload.kind === "permission" ||
            item.payload.kind === "userInput" ||
            item.payload.kind === "pluginInstall") &&
          item.payload.toolCallId === toolCallId
        ),
    );
    if (remaining.length !== this.snapshot.pendingInteractions.length) {
      deltas.push({
        op: "state.updated",
        patch: { pendingInteractions: remaining },
      });
    }
    return deltas;
  }

  // -- turn-steer queue --

  private onTurnSteerQueued(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as TurnSteerQueuedPayload;
    const queueItemId = payload.intent?.queueItemId ?? payload.pendingInputId;
    const existingIndex = this.snapshot.queue.items.findIndex(
      (item) => item.queueItemId === queueItemId,
    );
    const existing = existingIndex >= 0 ? this.snapshot.queue.items[existingIndex] : undefined;
    // The admittedDelivery of a queued event can only be queue/guide. If startNow is read from an early or corrupted event,
    // the actual queue delivery must prevail; the projection must not claim the input started immediately.
    const admittedDelivery: "queue" | "guide" =
      payload.intent?.admittedDelivery === "queue" || payload.intent?.admittedDelivery === "guide"
        ? payload.intent.admittedDelivery
        : (payload.delivery ??
          (existing?.delivery.admitted === "queue" || existing?.delivery.admitted === "guide"
            ? existing.delivery.admitted
            : this.snapshot.config.followupMode === "guide"
              ? "guide"
              : "queue"));
    const requestedDelivery =
      payload.intent?.requestedDelivery ?? existing?.delivery.requested ?? admittedDelivery;
    const fallbackReasonCode =
      payload.intent?.fallbackReasonCode ?? existing?.delivery.fallbackReasonCode;
    // Bug root cause: the queue projection once dropped intent.highspeed, so both auto and manual promotion misjudged a valid card as absent.
    const highspeed = payload.intent?.highspeed ?? existing?.highspeed;
    const nextItem: QueueItem = {
      queueItemId,
      kind:
        payload.intent?.kind === "compact" || payload.commandKind === "compact"
          ? ("compact" as const)
          : payload.intent?.kind === "sendGoalCommand" || payload.commandKind === "sendGoalCommand"
            ? ("sendGoalCommand" as const)
            : (existing?.kind ?? ("sendText" as const)),
      ...normalizeGenUiInput(payload.input, payload.intent?.genUiContext ?? existing?.genUiContext),
      sourceCommandId:
        payload.intent?.sourceCommandId ??
        existing?.sourceCommandId ??
        payload.inputId ??
        payload.pendingInputId,
      clientId: payload.intent?.clientId ?? existing?.clientId ?? "cli",
      attachments: payload.intent?.attachmentRefs ?? existing?.attachments ?? [],
      ...((payload.intent?.source ?? existing?.source)
        ? { source: payload.intent?.source ?? existing?.source }
        : {}),
      // QueueItem is also the input of promotion execution, not just UI display; a dropped field makes the new Turn inherit old permissions/model.
      // Old body-edit events may have no intent; only the original fact of the same item can be kept, never reading the current Session to backfill.
      modelSelection: payload.intent?.modelSelection ?? existing?.modelSelection,
      mode: payload.intent?.mode ?? existing?.mode,
      planEnabled: payload.intent?.planEnabled ?? existing?.planEnabled,
      sharedContextRefs: payload.intent?.sharedContextRefs ?? existing?.sharedContextRefs,
      provenance: payload.intent?.provenance ?? existing?.provenance,
      // Both queue events and in-place edits must keep the trusted access source, never dropping the sender at UI projection time.
      ...((payload.intent?.inputOrigin ?? existing?.inputOrigin)
        ? { inputOrigin: payload.intent?.inputOrigin ?? existing?.inputOrigin }
        : {}),
      ...((payload.intent?.conversationQuotes ?? existing?.conversationQuotes)
        ? { conversationQuotes: payload.intent?.conversationQuotes ?? existing?.conversationQuotes }
        : {}),
      ...((payload.intent?.botGroupSource ?? existing?.botGroupSource)
        ? { botGroupSource: payload.intent?.botGroupSource ?? existing?.botGroupSource }
        : {}),
      delivery: {
        requested: requestedDelivery,
        admitted: admittedDelivery,
        ...(fallbackReasonCode ? { fallbackReasonCode } : {}),
      },
      order: {
        admissionSeq:
          payload.intent?.admissionSeq ?? existing?.order.admissionSeq ?? event.sequenceNumber,
        queuePosition:
          payload.intent?.queuePosition ??
          existing?.order.queuePosition ??
          Math.max(0, (payload.queueLength ?? 1) - 1),
      },
      steer:
        !payload.intent && !payload.delivery && existing
          ? existing.steer
          : fallbackReasonCode
            ? { state: "fellBack", reasonCode: fallbackReasonCode }
            : admittedDelivery === "guide"
              ? { state: "steering" }
              : { state: "notRequested" },
      dispatch: { state: "queued" },
      ...(highspeed ? { highspeed } : {}),
      // The edit lock is adjudicated by an independent event; resending queued under the same id (like a permission batch rewrite) must not unlock it in passing.
      ...(existing?.editLock ? { editLock: existing.editLock } : {}),
      automationId: payload.automationId ?? existing?.automationId,
      ...(payload.toolDisallowlist ? { toolDisallowlist: [...payload.toolDisallowlist] } : {}),
      admittedAt: payload.intent?.admittedAt ?? existing?.admittedAt ?? this.ms(event),
    };
    // Delivery-semantics side table: when the payload does not carry it (old runtime events), fall back to the current followupMode.
    this.deliveryByPendingInputId.set(payload.pendingInputId, admittedDelivery);
    // Same-id edits stay in place; filter+append would move the item to the queue tail, breaking queueContentIndependence.
    const items =
      existingIndex >= 0
        ? this.snapshot.queue.items.map((item, index) =>
            index === existingIndex ? nextItem : item,
          )
        : [...this.snapshot.queue.items, nextItem];
    return [
      {
        op: "state.updated",
        patch: this.queuePatch({ ...this.snapshot.queue, items }),
      },
    ];
  }

  private onTurnSteerDispatchChanged(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as TurnSteerDispatchChangedPayload;
    if (
      !this.snapshot.queue.items.some(
        (candidate) => candidate.queueItemId === payload.pendingInputId,
      )
    ) {
      return [];
    }
    const dispatch =
      payload.state === "queued"
        ? ({ state: "queued" } as const)
        : ({
            state: payload.state,
            reservationId: payload.reservationId,
          } as const);
    return [
      {
        op: "state.updated",
        patch: this.queuePatch({
          ...this.snapshot.queue,
          items: this.snapshot.queue.items.map((candidate) =>
            candidate.queueItemId === payload.pendingInputId
              ? { ...candidate, dispatch }
              : candidate,
          ),
        }),
      },
    ];
  }

  private onTurnSteerEditLockChanged(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as TurnSteerEditLockChangedPayload;
    if (!this.snapshot.queue.items.some((item) => item.queueItemId === payload.pendingInputId)) {
      return [];
    }
    return [
      {
        op: "state.updated",
        patch: this.queuePatch({
          ...this.snapshot.queue,
          items: this.snapshot.queue.items.map((item) => {
            if (item.queueItemId !== payload.pendingInputId) return item;
            const { editLock: _released, ...unlocked } = item;
            return payload.editLock ? { ...unlocked, editLock: { ...payload.editLock } } : unlocked;
          }),
        }),
      },
    ];
  }

  private onTurnSteerDeliveryChanged(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as TurnSteerDeliveryChangedPayload;
    const queueItemId = payload.intent?.queueItemId ?? payload.pendingInputId;
    if (!this.snapshot.queue.items.some((item) => item.queueItemId === queueItemId)) {
      return [];
    }
    this.deliveryByPendingInputId.set(payload.pendingInputId, payload.admittedDelivery);
    return [
      {
        op: "state.updated",
        patch: this.queuePatch({
          ...this.snapshot.queue,
          items: this.snapshot.queue.items.map((item) =>
            item.queueItemId === queueItemId
              ? {
                  ...item,
                  delivery: {
                    requested: payload.requestedDelivery,
                    admitted: payload.admittedDelivery,
                    fallbackReasonCode: payload.fallbackReasonCode,
                  },
                  steer: {
                    state: "fellBack",
                    reasonCode: payload.fallbackReasonCode,
                  },
                }
              : item,
          ),
        }),
      },
    ];
  }

  private onTurnSteerDrained(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as TurnSteerDrainedPayload;
    const runtimeTurnId = String(
      payload.targetTurnId ?? event.turnId ?? this.currentTurnId ?? "turn-unknown",
    );
    // Drain facts prefer their own text/messageId (drainedInputs),
    // and the projection no longer relies on the in-memory queue state for text - the old implementation silently continued when the queue item was not found,
    // and the user input never entered history after disappearing from the queue. Old events (no drainedInputs) fall back to table lookup.
    const items =
      payload.drainedInputs ??
      payload.pendingInputIds.flatMap((pendingInputId, index) => {
        const queueItem = this.snapshot.queue.items.find(
          (candidate) => candidate.queueItemId === pendingInputId,
        );
        if (!queueItem) return [];
        const intent: TurnInputIntentMetadata = {
          sourceCommandId: queueItem.sourceCommandId,
          queueItemId: queueItem.queueItemId,
          clientId: queueItem.clientId,
          kind: queueItem.kind,
          text: queueItem.text,
          ...(queueItem.modelSelection ? { modelSelection: queueItem.modelSelection } : {}),
          ...(queueItem.mode ? { mode: queueItem.mode } : {}),
          ...(queueItem.planEnabled !== undefined ? { planEnabled: queueItem.planEnabled } : {}),
          admissionSeq: queueItem.order.admissionSeq,
          admittedAt: queueItem.admittedAt,
          requestedDelivery: queueItem.delivery.requested,
          admittedDelivery: queueItem.delivery.admitted,
          queuePosition: queueItem.order.queuePosition,
          ...(queueItem.delivery.fallbackReasonCode
            ? { fallbackReasonCode: queueItem.delivery.fallbackReasonCode }
            : {}),
          attachmentRefs: queueItem.attachments,
          genUiContext: queueItem.genUiContext,
        };
        return [
          {
            pendingInputId,
            messageId: payload.injectedMessageIds?.[index],
            text: queueItem.text,
            delivery: this.deliveryByPendingInputId.get(pendingInputId),
            intent,
          },
        ];
      });

    const deltas: ConversationDelta[] = [];
    // Multiple guides drained at once (with no main-model step in between) open a work segment only via the first one; the rest merge in.
    // Reason for the fix: originally every drained guide opened a work segment. The runtime now drains all
    // waiting guides at one boundary in FIFO, and opening a segment per guide would split one drain into many segments. Changed to judging the boundary by model step: live closes by the main-model stream events and
    // ModelComplete, cold closes by the start event synthesized per assistant message, both sides getting the same work segment.
    for (const item of items) {
      const normalizedInput = normalizeGenUiInput(item.text, item.intent?.genUiContext);
      const delivery =
        item.delivery ?? this.deliveryByPendingInputId.get(item.pendingInputId) ?? "queue";
      // queue consumption = product turn boundary (one turn per item: closing the previous segment
      // header, opening a new turnHeader, later assistant filing into the new turn); guide steer inlines the current turn.
      if (delivery === "queue") {
        deltas.push(
          ...this.splitProductTurn(
            event,
            runtimeTurnId,
            item.messageId ? String(item.messageId) : undefined,
          ),
        );
      }
      const messageId = item.messageId ? String(item.messageId) : null;
      const entityId = messageId ?? item.pendingInputId;
      const productTurnId = this.turnIdOf(event);
      const rootSourceCommandId =
        item.intent?.provenance?.sourceCommandId ?? item.intent?.sourceCommandId;
      const row = {
        ...this.rowBase(event, productTurnId, entityId),
        kind: "userInput" as const,
        text:
          item.intent?.conversationQuotes || item.intent?.botGroupSource
            ? normalizeGenUiInput(item.intent.text ?? item.text, item.intent.genUiContext).text
            : normalizedInput.text,
        origin: "realUser" as const,
        ...(delivery === "guide" ? { guided: true as const } : {}),
        ...(item.intent?.sourceCommandId ? { sourceCommandId: item.intent.sourceCommandId } : {}),
        ...(rootSourceCommandId ? { rootSourceCommandId } : {}),
        ...(item.intent?.inputOrigin ? { inputOrigin: item.intent.inputOrigin } : {}),
        ...(item.intent?.conversationQuotes
          ? { conversationQuotes: item.intent.conversationQuotes }
          : {}),
        ...(item.intent?.botGroupSource ? { botGroupSource: item.intent.botGroupSource } : {}),
        // Bug root cause: the real-user row of a queue/guide drain is editable too, and once missed projecting the submit config, so on edit it was treated as
        // an old message inheriting the current toolbar, and rerun would silently switch model/permissions (MR 3454 review CR-01). Shares the projection with TurnStarted.
        ...userInputSubmittedConfig(item.intent),
        ...(item.intent?.clientId ? { clientId: item.intent.clientId } : {}),
        ...(item.intent?.highspeed ? { highspeed: item.intent.highspeed } : {}),
        ...(item.intent?.attachmentRefs?.length ? { attachments: item.intent.attachmentRefs } : {}),
        ...(item.intent?.source ? { source: item.intent.source } : {}),
      };
      // The real-user row after queue/guide consumption shares the full canonical target with an ordinary TurnStarted;
      // old events missing messageId stay display-only, exposing no unexecutable edit action.
      this.registerCanonicalUserRowTarget(
        row.rowId,
        entityId,
        messageId && item.intent?.kind !== "compact"
          ? {
              entityId,
              productTurnId,
              transcriptMessageId: messageId,
              coveredByStableCompact: false,
              intent: {
                kind: item.intent?.kind === "sendGoalCommand" ? "sendGoalCommand" : "sendText",
                text: normalizeGenUiInput(item.intent?.text ?? item.text, item.intent?.genUiContext)
                  .text,
                genUiContext: normalizedInput.genUiContext,
                ...(item.intent?.sourceCommandId
                  ? { sourceCommandId: item.intent.sourceCommandId }
                  : {}),
                ...(item.intent?.inputOrigin ? { inputOrigin: item.intent.inputOrigin } : {}),
                ...(item.intent?.conversationQuotes
                  ? { conversationQuotes: item.intent.conversationQuotes }
                  : {}),
                ...(item.intent?.botGroupSource
                  ? { botGroupSource: item.intent.botGroupSource }
                  : {}),
                ...(item.intent?.clientId ? { clientId: item.intent.clientId } : {}),
                ...(item.intent?.attachmentRefs ? { attachments: item.intent.attachmentRefs } : {}),
                ...(item.intent?.queueItemId ? { queueItemId: item.intent.queueItemId } : {}),
                ...(item.intent?.admissionSeq !== undefined
                  ? { admissionSeq: item.intent.admissionSeq }
                  : {}),
                ...(item.intent?.admittedAt !== undefined
                  ? { admittedAt: item.intent.admittedAt }
                  : {}),
                ...(item.intent?.requestedDelivery
                  ? { requestedDelivery: item.intent.requestedDelivery }
                  : {}),
                ...(item.intent?.admittedDelivery
                  ? { admittedDelivery: item.intent.admittedDelivery }
                  : {}),
                ...(item.intent?.fallbackReasonCode
                  ? { fallbackReasonCode: item.intent.fallbackReasonCode }
                  : {}),
                ...(item.intent?.modelSelection
                  ? { modelSelection: item.intent.modelSelection }
                  : {}),
                ...(item.intent?.mode ? { mode: item.intent.mode } : {}),
                ...(item.intent?.planEnabled !== undefined
                  ? { planEnabled: item.intent.planEnabled }
                  : {}),
                ...(item.intent?.provenance ? { provenance: item.intent.provenance } : {}),
              },
            }
          : undefined,
      );
      if (delivery === "guide" && !this.guideDrainOpen) {
        deltas.push(...this.openGuidedWorkSegment(event, row.entityId ?? item.pendingInputId));
      }
      deltas.push({ op: "row.appended", row });
      this.guideDrainOpen = delivery === "guide";
      this.deliveryByPendingInputId.delete(item.pendingInputId);
    }
    return [...deltas, ...this.removeQueueItems(payload.pendingInputIds)];
  }

  /**
   * queue drain boundary = product turn boundary (within the same runtimeTurn).
   * Closes the header of the previous productTurn (work time split by boundaries, the sum = total work time),
   * maps runtimeTurnId -> new productTurnId, opens a new turnHeader.
   */
  private splitProductTurn(
    event: SessionEvent,
    runtimeTurnId: string,
    promotedUserMessageId?: string,
  ): ConversationDelta[] {
    const deltas: ConversationDelta[] = [];
    const previousProductTurnId =
      this.productTurnIdByRuntimeTurnId.get(runtimeTurnId) ?? runtimeTurnId;
    const headerRowId = this.turnHeaderRowIdByTurnId.get(previousProductTurnId);
    const headerRow = headerRowId !== undefined ? this.findRow(headerRowId) : undefined;
    if (headerRow?.kind === "turnHeader") {
      const endedAt = this.ms(event);
      deltas.push({
        op: "row.upserted",
        row: {
          ...headerRow,
          state: "completedSuccess",
          endedAt,
          activeMs: Math.max(
            0,
            endedAt - (this.currentProductTurnStartedAtMs ?? headerRow.startedAt),
          ),
          ...(headerRow.workSegments
            ? {
                workSegments: this.completeWorkSegments(headerRow.workSegments, endedAt),
              }
            : {}),
        },
      });
    }
    const ordinal = (this.productTurnSplitOrdinalByRuntimeTurnId.get(runtimeTurnId) ?? 0) + 1;
    this.productTurnSplitOrdinalByRuntimeTurnId.set(runtimeTurnId, ordinal);
    // The old implementation built productTurnId from runtimeTurnId + an in-process ordinal;
    // cold hydration would switch to hydrate-turn-N, so the same queue input could not keep identity across recovery.
    // promotion already produced a persistent user messageId, and the new product turn must use that authoritative identity directly;
    // the ordinal fallback is kept only when a legacy drain lacks messageId.
    const productTurnId = promotedUserMessageId ?? `${runtimeTurnId}~q${ordinal}`;
    this.productTurnIdByRuntimeTurnId.set(runtimeTurnId, productTurnId);
    this.runtimeTurnIdByProductTurnId.set(productTurnId, runtimeTurnId);
    this.currentProductTurnStartedAtMs = this.ms(event);
    const header = buildTurnHeaderRow(this.rowBase(event, productTurnId, productTurnId), {
      turnNumber: 0,
      input: "",
    });
    this.turnHeaderRowIdByTurnId.set(productTurnId, header.rowId);
    deltas.push({ op: "row.appended", row: header });
    return deltas;
  }

  // Work time splits by boundaries: for a runtimeTurn cut by drains, the last productTurn work time
  // = from the last boundary to completion, no longer using the whole runtime duration (or the two segments would sum beyond the real duration).
  private activeMsForCompletion(event: SessionEvent, runtimeDuration?: number): number | undefined {
    const runtimeTurnId = String(event.turnId ?? this.currentTurnId ?? "turn-unknown");
    // A stable user messageId mapping does not mean a queue drain split happened; only when the split ordinal
    // exists is the last-segment work time computed by boundary time. Otherwise cold synthesized events span very little display time
    // and would wrongly overwrite the whole-turn duration the transcript already computed.
    if (!this.productTurnSplitOrdinalByRuntimeTurnId.has(runtimeTurnId)) return runtimeDuration;
    if (this.currentProductTurnStartedAtMs === null) return runtimeDuration;
    return Math.max(0, this.ms(event) - this.currentProductTurnStartedAtMs);
  }

  private onTurnSteerDiscarded(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as TurnSteerDiscardedPayload;
    return this.removeQueueItems(payload.pendingInputIds);
  }

  private onSessionInputPromoted(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as SessionInputPromotedPayload;
    // After sendQueuedNow starts successfully, the explicit TurnSteerDiscarded(promoted)
    // may be lost at the process/link boundary, leaving a permanent promoting ghost item in the UI.
    // SessionInputPromoted is produced only after the user message + session_input commit in the same transaction,
    // so it is the durable commit signal that can safely remove the queue projection.
    return this.removeQueueItems([payload.pendingInputId]);
  }

  /** v4 queue reorder: reorders queue rows by orderedPendingInputIds (unlisted items keep their relative order appended). */
  private onTurnSteerReordered(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as { orderedPendingInputIds?: string[] };
    const order = payload.orderedPendingInputIds ?? [];
    const byId = new Map(this.snapshot.queue.items.map((item) => [item.queueItemId, item]));
    const ordered = order
      .map((id) => byId.get(id))
      .filter((item): item is (typeof this.snapshot.queue.items)[number] => item !== undefined);
    // Items not appearing in the order (loss protection) are appended keeping their original relative order.
    const orderedIds = new Set(order);
    const rest = this.snapshot.queue.items.filter((item) => !orderedIds.has(item.queueItemId));
    const reordered = [...ordered, ...rest];
    const items = reordered.map((item, index) =>
      item.order.queuePosition === index
        ? item
        : { ...item, order: { ...item.order, queuePosition: index } },
    );
    // No order change, no delta (idempotent).
    if (
      items.length === this.snapshot.queue.items.length &&
      items.every((item, index) => item === this.snapshot.queue.items[index])
    ) {
      return [];
    }
    return [
      {
        op: "state.updated",
        patch: this.queuePatch({ ...this.snapshot.queue, items }),
      },
    ];
  }

  // setAutoDrain: the queue.autoDrain authorization bit flips. autoDrain affects the held derivation
  // (heldQueueInputRequiresChoice) and area-A availability -> recomputed uniformly via queuePatch.
  private onQueueAutoDrainChanged(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as { autoDrain?: boolean };
    const autoDrain = payload.autoDrain ?? true;
    if (
      this.snapshot.queue.autoDrain === autoDrain &&
      (autoDrain || this.snapshot.queue.pauseReason === "manual")
    ) {
      return [];
    }
    const queue = { ...this.snapshot.queue, autoDrain };
    if (autoDrain) {
      delete queue.pauseReason;
    } else {
      queue.pauseReason = "manual";
    }
    return [
      {
        op: "state.updated",
        patch: this.queuePatch(queue),
      },
    ];
  }

  // setFollowupMode: config.followupMode flips. followupMode is, while running,
  // the routing authorization bit of enqueue vs guide (computeInputRouting) -> after the config change, inputRouting is recomputed in sync.
  private onFollowupModeChanged(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as { mode?: "queue" | "guide" };
    const mode: "queue" | "guide" = payload.mode === "guide" ? "guide" : "queue";
    if (this.snapshot.config.followupMode === mode) return [];
    const nextConfig: ConversationSnapshot["config"] = {
      ...this.snapshot.config,
      followupMode: mode,
    };
    const context = availabilityContextOf(this.snapshot);
    return [
      {
        op: "state.updated",
        patch: {
          config: nextConfig,
          inputRouting: computeInputRouting(context, mode),
        },
      },
    ];
  }

  /**
   * switchCollaborationMode：SessionModeChanged → config.mode。
   * Event sources cover the command surface (source=command) and the plan-tool path (enterPlanMode/exitPlanMode,
   * source=tool) - both paths share this projection, so the UI mode selector also follows tool-driven mode switches.
   */
  private onSessionModeChanged(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as {
      mode?: string;
      planEnabled?: boolean;
      source?: string;
      toolCallId?: string;
      permissionGrant?: { interactionId: string; queueItemIds: string[] };
    };
    const mode = typeof payload.mode === "string" ? payload.mode : "";
    // Once a log event has touched mode, the seed no longer overwrites (a same-value return also counts as a touch - the log has the authoritative value).
    if (mode) this.configModeTouchedByEvent = true;
    if (!mode) return [];
    const planEnabled = payload.planEnabled ?? mode === "plan";
    const planTransition =
      payload.source === "tool" && payload.toolCallId
        ? { toolCallId: payload.toolCallId, planEnabled }
        : this.snapshot.config.planTransition;
    if (
      this.snapshot.config.mode === mode &&
      this.snapshot.config.planEnabled === planEnabled &&
      planTransition === this.snapshot.config.planTransition &&
      !payload.permissionGrant
    )
      return [];
    return [
      {
        op: "state.updated",
        patch: {
          ...(payload.permissionGrant && (mode === "guarded" || mode === "yolo")
            ? this.queuePatch({
                ...this.snapshot.queue,
                items: this.snapshot.queue.items.map((item) =>
                  payload.permissionGrant!.queueItemIds.includes(item.queueItemId)
                    ? { ...item, mode }
                    : item,
                ),
              })
            : {}),
          config: {
            ...this.snapshot.config,
            mode,
            planEnabled,
            planTransition,
            ...(payload.permissionGrant
              ? { permissionGrant: { interactionId: payload.permissionGrant.interactionId } }
              : {}),
          },
        },
      },
    ];
  }

  /**
   * Subagent row and digest projection materialize within the same event transaction.
   * The old UI queried session/subagents separately after spawn; with 7 concurrent children, if the query happened to land
   * before the last session persisted, it would permanently cache 6 until the Session switched and re-queried. Now the renderer
   * only consumes the complete state committed here with the row; the event/query dual clock no longer exists.
   */
  private shouldMaterializeSubagentProjection(reduced: readonly ConversationDelta[]): boolean {
    // Bug cause: only the batch filtered by real input; live text/tool streams also re-materialized all child history repeatedly.
    // All three paths share the same dependency check; unrelated rows and Workflow progress change neither child rows nor execution/permission state.
    let backgroundWorks = this.snapshot.backgroundWorks;
    let pendingInteractions = this.snapshot.pendingInteractions;
    for (const delta of reduced) {
      switch (delta.op) {
        case "row.appended":
        case "row.upserted":
          if (delta.row.kind === "subagent" || this.findRow(delta.row.rowId)?.kind === "subagent") {
            return true;
          }
          break;
        case "row.delta":
          if (this.findRow(delta.rowId)?.kind === "subagent") return true;
          break;
        case "row.removed":
          // A suffix deletion may also remove subagent rows; no extra pre-scan of rows for the check.
          return true;
        case "state.updated":
          if (delta.patch.pendingInteractions !== undefined)
            pendingInteractions = delta.patch.pendingInteractions;
          if (delta.patch.backgroundWorks !== undefined)
            backgroundWorks = delta.patch.backgroundWorks;
          break;
        case "pluginUi.resourceUpdated":
        case "pluginUi.resourceListChanged":
        case "pluginUi.instanceClosed":
        case "pluginUi.appToolCall":
        // Non-row op: only touches the workflowRuns state key, no intersection with the inputs of subagent row projection.
        case "workflowRun.updated":
        case "workflowRun.removed":
          break;
        default: {
          const exhaustiveDelta: never = delta;
          return exhaustiveDelta;
        }
      }
    }
    // Ordinary approvals change no child waiting state; the full history index must not be scanned for a main-agent approval.
    if (pendingInteractions !== this.snapshot.pendingInteractions) {
      const before = this.waitingSubagentChildIds(this.snapshot.pendingInteractions);
      const after = this.waitingSubagentChildIds(pendingInteractions);
      if (before.size !== after.size || [...before].some((id) => !after.has(id))) return true;
    }
    if (backgroundWorks === this.snapshot.backgroundWorks) return false;
    // Bash also updates the background list, but the child digest depends only on the blocked-identity set; a list change is not a dependency change.
    const before = this.blockedSubagentChildIds(this.snapshot.backgroundWorks);
    const after = this.blockedSubagentChildIds(backgroundWorks);
    return before.size !== after.size || [...before].some((id) => !after.has(id));
  }

  private waitingSubagentChildIds(interactions: readonly PendingInteraction[]): Set<string> {
    return new Set(
      interactions.flatMap((interaction) => {
        // Interactions like hook review have no origin and must not be misjudged as child approvals.
        const origin = "origin" in interaction.payload ? interaction.payload.origin : undefined;
        return origin?.kind === "subagent" ? [origin.childSessionId] : [];
      }),
    );
  }

  private blockedSubagentChildIds(works: readonly BackgroundWorkSummary[]): Set<string> {
    return new Set(
      works.flatMap((work) =>
        work.kind === "subagent" && work.status === "running" && work.blocked && work.childSessionId
          ? [work.childSessionId]
          : [],
      ),
    );
  }

  private materializeSubagentProjection(
    reduced: readonly ConversationDelta[],
    removedMessageIds?: readonly string[],
  ): ConversationDelta[] {
    let previous: SubagentProjectionState = this.snapshot.subagents ?? {
      revision: 0,
      childSessionIds: [],
      running: [],
      endedTotal: 0,
    };
    // Reads the authoritative child-session state of this transaction.
    for (const delta of reduced) {
      if (delta.op !== "state.updated") continue;
      if (delta.patch.subagents !== undefined) previous = delta.patch.subagents;
    }
    const previousRunningById = new Map(
      previous.running.map((item) => [item.childSessionId, item]),
    );
    // Indexes the previous digest by identity, avoiding a scan of the ended list per child.
    const previousEndedById = new Map(
      (previous.ended ?? []).map((item) => [item.childSessionId, item]),
    );
    const latestRowByChildId = new Map<string, SubagentRow>();
    const collectSubagentRow = (row: SubagentRow | null): void => {
      if (row?.childSessionId && !this.invalidSubagentChildSessionIds.has(row.childSessionId)) {
        latestRowByChildId.set(row.childSessionId, row);
      }
    };
    // Performance root cause: the old implementation first copied the full rows array, then scanned all ordinary conversation rows.
    // subagentRowIdByAgentId is already the derived index for reducer lookups; here dedup by rowId, and restore
    // the current timeline order through rowIndexById; after row.removed applies, stale aliases are cleaned.
    const currentRowIds = new Set(this.subagentRowIdByAgentId.values());
    for (const delta of reduced) {
      if (delta.op === "row.upserted") {
        if (delta.row.kind === "subagent" || this.findRow(delta.row.rowId)?.kind === "subagent") {
          currentRowIds.add(delta.row.rowId);
        }
      } else if (delta.op === "row.delta" && this.findRow(delta.rowId)?.kind === "subagent") {
        currentRowIds.add(delta.rowId);
      }
    }
    const currentRows: Array<{ rowIndex: number; row: ConversationRow }> = [];
    for (const rowId of currentRowIds) {
      const rowIndex = this.rowIndexById.get(rowId);
      const row = rowIndex === undefined ? undefined : this.snapshot.rows.window[rowIndex];
      if (rowIndex !== undefined && row !== undefined) currentRows.push({ rowIndex, row });
    }
    currentRows.sort((left, right) => left.rowIndex - right.rowIndex);
    for (const { row } of currentRows) {
      collectSubagentRow(this.prospectiveSubagentRow(row, reduced, 0));
    }
    for (let index = 0; index < reduced.length; index += 1) {
      const delta = reduced[index]!;
      if (delta.op !== "row.appended") continue;
      collectSubagentRow(this.prospectiveSubagentRow(delta.row, reduced, index + 1));
    }

    let pendingInteractions = this.snapshot.pendingInteractions;
    let backgroundWorks = this.snapshot.backgroundWorks;
    for (const delta of reduced) {
      if (delta.op !== "state.updated") continue;
      if (delta.patch.pendingInteractions !== undefined) {
        pendingInteractions = delta.patch.pendingInteractions;
      }
      if (delta.patch.backgroundWorks !== undefined) {
        backgroundWorks = delta.patch.backgroundWorks;
      }
    }
    const waitingChildIds = this.waitingSubagentChildIds(pendingInteractions);
    const blockedChildIds = this.blockedSubagentChildIds(backgroundWorks);

    // The rollback old logic treated "no projection row" as identity revoked, wrongly deleting earlier persisted success entries.
    // Only rows/sources explicitly removed are revoked; while the same child still has kept sources, counting continues.
    const removedFrom = reduced.reduce(
      (from, delta) => (delta.op === "row.removed" ? Math.min(from, delta.fromRowId) : from),
      Infinity,
    );
    const revokedChildIds = new Set(
      removedFrom === Infinity
        ? []
        : this.snapshot.rows.window.flatMap((row) =>
            row.rowId >= removedFrom && row.kind === "subagent" && row.childSessionId
              ? [row.childSessionId]
              : [],
          ),
    );
    const removedMessages = new Set(removedMessageIds);
    if (removedFrom !== Infinity || removedMessageIds !== undefined) {
      for (const [childId, outcome] of this.subagentOutcomeByChildId) {
        if (!outcome.parentMessageIds?.length) continue;
        const remaining = outcome.parentMessageIds.filter((id) => !removedMessages.has(id));
        if (remaining.length !== outcome.parentMessageIds.length) {
          this.subagentOutcomeByChildId.set(childId, { ...outcome, parentMessageIds: remaining });
        }
        if (remaining.length > 0) revokedChildIds.delete(childId);
        else revokedChildIds.add(childId);
      }
    }
    for (const childId of latestRowByChildId.keys()) revokedChildIds.delete(childId);
    const retainedEnded = (previous.ended ?? []).filter(
      (item) =>
        !latestRowByChildId.has(item.childSessionId) &&
        !revokedChildIds.has(item.childSessionId) &&
        !this.invalidSubagentChildSessionIds.has(item.childSessionId),
    );
    const childSessionIds = [
      ...new Set([
        ...latestRowByChildId.keys(),
        ...previous.childSessionIds.filter(
          (id) => !revokedChildIds.has(id) && !this.invalidSubagentChildSessionIds.has(id),
        ),
      ]),
    ];
    for (const childId of this.liveSubagentStopControlByChildId.keys()) {
      if (
        !latestRowByChildId.has(childId) ||
        latestRowByChildId.get(childId)?.status !== "running"
      ) {
        this.liveSubagentStopControlByChildId.delete(childId);
      }
    }
    const running: RunningSubagentSummary[] = [];
    for (const [childSessionId, row] of latestRowByChildId) {
      if (row.status !== "running") continue;
      const previousItem = previousRunningById.get(childSessionId);
      const title = previousItem?.title || row.summaryText.trim() || row.subagentType;
      running.push({
        childSessionId,
        ...(this.liveSubagentStopControlByChildId.get(childSessionId)
          ? { stopControl: this.liveSubagentStopControlByChildId.get(childSessionId) }
          : {}),
        agentId: row.entityId,
        ...(row.parentToolCallId ? { toolCallId: row.parentToolCallId } : {}),
        subagentType: row.subagentType,
        title,
        status: waitingChildIds.has(childSessionId)
          ? "waiting"
          : blockedChildIds.has(childSessionId)
            ? "blocked"
            : "running",
        ...(row.startedAt !== undefined ? { startedAt: row.startedAt } : {}),
      });
    }
    running.sort(
      (left, right) =>
        (right.startedAt ?? 0) - (left.startedAt ?? 0) ||
        right.childSessionId.localeCompare(left.childSessionId),
    );
    const endedTotal = childSessionIds.length - running.length;
    const ended = [...latestRowByChildId.entries()].flatMap(([childSessionId, row]) => {
      if (row.status === "running") return [];
      const prior =
        previousRunningById.get(childSessionId) ?? previousEndedById.get(childSessionId);
      // A cold-recovered persisted child result may postdate the parent-session first Agent row; unrelated events must not degrade it.
      const priorEnded = previousEndedById.get(childSessionId);
      if (priorEnded && (priorEnded.endedAt ?? 0) > (row.endedAt ?? 0)) return [priorEnded];
      return [
        {
          childSessionId,
          agentId: row.entityId,
          subagentType: row.subagentType,
          title: prior?.title || row.subagentType,
          summary: row.summaryText,
          status: row.status,
          ...(row.startedAt !== undefined ? { startedAt: row.startedAt } : {}),
          ...(row.endedAt !== undefined ? { endedAt: row.endedAt } : {}),
        },
      ];
    });
    const allowedChildIds = new Set(childSessionIds);
    for (const childId of this.subagentOutcomeByChildId.keys()) {
      if (!allowedChildIds.has(childId)) this.setSubagentOutcome(childId, undefined);
    }
    // Recovery only changes the result, not removing the identity; deleting an existing key would trigger the transaction Map whole-table order backup.
    // Use a non-terminal point update to revoke the success contribution; the identity cleanup of a real rollback still takes the delete path above.
    for (const item of running)
      this.setSubagentOutcome(item.childSessionId, { status: "running", endedAt: 0 });
    for (const item of ended) {
      const prior = this.subagentOutcomeByChildId.get(item.childSessionId);
      if (!prior || (item.endedAt ?? 0) >= prior.endedAt) {
        this.setSubagentOutcome(item.childSessionId, {
          status: item.status,
          endedAt: item.endedAt ?? 0,
        });
      }
    }
    const semanticState = {
      childSessionIds,
      running,
      endedTotal,
      ended: boundEndedSubagentPreviews([...ended, ...retainedEnded]),
    };
    const dismissed = this.snapshot.activitySummaryDismissed;
    const resumedIds = new Set(running.map((item) => item.childSessionId));
    const visibilityDeltas: ConversationDelta[] = dismissed?.subagentIds.some((id) =>
      resumedIds.has(id),
    )
      ? [
          {
            op: "state.updated",
            patch: {
              activitySummaryDismissed: {
                ...dismissed,
                subagentIds: dismissed.subagentIds.filter((id) => !resumedIds.has(id)),
              },
            },
          },
        ]
      : [];
    if (
      JSON.stringify(semanticState) ===
      JSON.stringify({
        childSessionIds: previous.childSessionIds,
        running: previous.running,
        endedTotal: previous.endedTotal,
        ended: previous.ended ?? [],
      })
    ) {
      return visibilityDeltas;
    }
    return [
      ...visibilityDeltas,
      {
        op: "state.updated",
        patch: {
          subagents: {
            revision: previous.revision + 1,
            ...semanticState,
          },
        },
      },
    ];
  }

  private prospectiveSubagentRow(
    row: ConversationRow,
    reduced: readonly ConversationDelta[],
    startIndex: number,
  ): SubagentRow | null {
    let prospective: ConversationRow | null = row;
    for (let index = startIndex; index < reduced.length && prospective; index += 1) {
      const delta = reduced[index]!;
      switch (delta.op) {
        case "row.appended":
        case "state.updated":
        case "pluginUi.resourceUpdated":
        case "pluginUi.resourceListChanged":
        case "pluginUi.instanceClosed":
        case "pluginUi.appToolCall":
        // Non-row op: cannot change the prospective form of this row.
        case "workflowRun.updated":
        case "workflowRun.removed":
          break;
        case "row.upserted":
          if (delta.row.rowId === prospective.rowId) prospective = delta.row;
          break;
        case "row.delta":
          if (
            delta.rowId === prospective.rowId &&
            delta.path === "summaryText" &&
            prospective.kind === "subagent"
          ) {
            prospective = {
              ...prospective,
              summaryText: prospective.summaryText + delta.append,
            };
          }
          break;
        case "row.removed":
          if (prospective.rowId >= delta.fromRowId) prospective = null;
          break;
        default: {
          const exhaustiveDelta: never = delta;
          return exhaustiveDelta;
        }
      }
    }
    return prospective?.kind === "subagent" ? prospective : null;
  }

  // -- subagent row mirroring --
  // schema/UI already have the subagent row, but the old reducer did not consume Subagent* events;
  // even with synthesized events, cold hydration could not restore the drill-down row. Here live/cold share the same state machine.

  private onSubagentSpawned(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as Record<string, unknown>;
    const agentId = this.subagentAgentId(payload, event);
    const existing = this.findSubagentLifecycleRow(agentId, payload, event);
    if (existing) this.subagentRowIdByAgentId.set(agentId, existing.rowId);
    const childSessionId = this.stringPayload(payload, "childSessionId");
    const taskId = this.stringPayload(payload, "taskId");
    const executionId = this.stringPayload(payload, "executionId");
    if (childSessionId) {
      if (!this.hydrationAccumulator && taskId && executionId) {
        this.liveSubagentStopControlByChildId.set(childSessionId, { taskId, executionId });
      } else {
        this.liveSubagentStopControlByChildId.delete(childSessionId);
      }
    }
    const parentToolCallId = this.stringPayload(payload, "parentToolCallId");
    const resumedBackgroundWork = this.resumedSubagentBackgroundWorkDelta(
      event,
      payload,
      agentId,
      childSessionId,
    );
    if (
      existing?.status === "running" &&
      (!childSessionId || childSessionId === existing.childSessionId) &&
      (!parentToolCallId || parentToolCallId === existing.parentToolCallId) &&
      (payload.background !== true || existing.backgrounded === true)
    ) {
      return resumedBackgroundWork ? [resumedBackgroundWork] : [];
    }
    if (existing) {
      const row: SubagentRow = {
        ...existing,
        status: "running",
        summaryText:
          this.stringPayload(payload, "description") ??
          this.stringPayload(payload, "prompt") ??
          existing.summaryText,
        // The resume event carries the SendMessage call id, but parentToolCallId is the row creation anchor;
        // an existing anchor must not be overwritten as a lifecycle field, or the UI can no longer associate the original Agent row.
        ...(!existing.parentToolCallId && parentToolCallId ? { parentToolCallId } : {}),
        ...(childSessionId ? { childSessionId } : {}),
        ...(payload.background === true ? { backgrounded: true as const } : {}),
        ...(payload.background === true ? { workId: agentId } : {}),
        startedAt: this.ms(event),
      };
      delete row.endedAt;
      return [
        { op: "row.upserted", row },
        ...(resumedBackgroundWork ? [resumedBackgroundWork] : []),
      ];
    }
    const row: SubagentRow = {
      ...this.rowBase(event, this.turnIdOf(event), agentId),
      kind: "subagent",
      ...(this.stringPayload(payload, "parentToolCallId")
        ? { parentToolCallId: this.stringPayload(payload, "parentToolCallId") }
        : {}),
      subagentType: this.stringPayload(payload, "agentType") ?? "subagent",
      status: "running",
      summaryText:
        this.stringPayload(payload, "description") ??
        this.stringPayload(payload, "summaryText") ??
        this.stringPayload(payload, "prompt") ??
        "",
      ...(this.stringPayload(payload, "childSessionId")
        ? { childSessionId: this.stringPayload(payload, "childSessionId") }
        : {}),
      ...(payload.background === true ? { backgrounded: true as const } : {}),
      ...(payload.background === true ? { workId: agentId } : {}),
      startedAt: this.ms(event),
    };
    this.subagentRowIdByAgentId.set(agentId, row.rowId);
    return [{ op: "row.appended", row }, ...(resumedBackgroundWork ? [resumedBackgroundWork] : [])];
  }

  private resumedSubagentBackgroundWorkDelta(
    event: SessionEvent,
    payload: Record<string, unknown>,
    agentId: string,
    childSessionId: string | undefined,
  ): ConversationDelta | undefined {
    if (payload.background !== true || payload.resumed !== true || !childSessionId) {
      return undefined;
    }

    // SendMessage resume enters the subagent port directly, not passing the Agent tool executor,
    // so it produces no tracker BackgroundTaskStarted. SubagentSpawned is already the single start fact,
    // and here the cancellable work is backfilled within the same V4 transaction, avoiding a second failable event.
    const previous = this.snapshot.backgroundWorks;
    const existing = previous.find((work) => work.workId === agentId);
    const title =
      this.stringPayload(payload, "description") ??
      this.stringPayload(payload, "prompt") ??
      existing?.title ??
      agentId;
    if (
      existing?.status === "running" &&
      existing.kind === "subagent" &&
      existing.title === title &&
      existing.childSessionId === childSessionId &&
      existing.cancellable === true
    ) {
      return undefined;
    }
    const next: BackgroundWorkSummary = {
      workId: agentId,
      kind: "subagent",
      title,
      status: "running",
      startedAt: this.ms(event),
      cancellable: true,
      anchorRowId: existing?.anchorRowId ?? null,
      childSessionId,
    };
    const backgroundWorks = existing
      ? previous.map((work) => (work.workId === agentId ? next : work))
      : [...previous, next];
    return { op: "state.updated", patch: { backgroundWorks } };
  }

  private onSubagentMessage(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as Record<string, unknown>;
    const row = this.findSubagentRow(this.subagentAgentId(payload, event));
    const append =
      this.stringPayload(payload, "summaryText") ??
      this.stringPayload(payload, "text") ??
      this.stringPayload(payload, "message");
    if (!row || !append) return [];
    return [{ op: "row.delta", rowId: row.rowId, path: "summaryText", append }];
  }

  private onSubagentStopped(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as Record<string, unknown>;
    const agentId = this.subagentAgentId(payload, event);
    const existing = this.findSubagentLifecycleRow(agentId, payload, event);
    const stoppedChildSessionId =
      this.stringPayload(payload, "childSessionId") ?? existing?.childSessionId;
    const executionId = this.stringPayload(payload, "executionId");
    const liveControl = stoppedChildSessionId
      ? this.liveSubagentStopControlByChildId.get(stoppedChildSessionId)
      : undefined;
    // The same child reuses the row after resume; the late end state of the old execution must not clear the control capability of the new execution.
    if (executionId && liveControl && executionId !== liveControl.executionId) return [];
    if (stoppedChildSessionId) this.liveSubagentStopControlByChildId.delete(stoppedChildSessionId);
    const parentToolCallId = this.stringPayload(payload, "parentToolCallId");
    const status = this.mapSubagentStatus(this.stringPayload(payload, "status"));
    const summaryText =
      this.stringPayload(payload, "summaryText") ??
      this.stringPayload(payload, "result") ??
      this.stringPayload(payload, "error") ??
      this.stringPayload(payload, "description") ??
      existing?.summaryText ??
      "";
    const row: SubagentRow = existing
      ? {
          ...existing,
          status,
          summaryText,
          endedAt: this.ms(event),
          // The end state of a resumed child also belongs to the original Agent row, backfilled only when the old row lacks the anchor.
          ...(!existing.parentToolCallId && parentToolCallId ? { parentToolCallId } : {}),
          ...(this.stringPayload(payload, "childSessionId")
            ? { childSessionId: this.stringPayload(payload, "childSessionId") }
            : {}),
        }
      : {
          ...this.rowBase(event, this.turnIdOf(event), agentId),
          kind: "subagent",
          ...(this.stringPayload(payload, "parentToolCallId")
            ? {
                parentToolCallId: this.stringPayload(payload, "parentToolCallId"),
              }
            : {}),
          subagentType: this.stringPayload(payload, "agentType") ?? "subagent",
          status,
          summaryText,
          ...(this.stringPayload(payload, "childSessionId")
            ? { childSessionId: this.stringPayload(payload, "childSessionId") }
            : {}),
          ...(payload.background === true ? { backgrounded: true as const } : {}),
          ...(payload.background === true ? { workId: agentId } : {}),
          endedAt: this.ms(event),
        };
    this.subagentRowIdByAgentId.set(agentId, row.rowId);
    return [{ op: existing ? "row.upserted" : "row.appended", row }];
  }

  // cancelBackgroundWork: the background-task lifecycle (BackgroundTaskStarted/Updated/Completed)
  // -> maintains snapshot.backgroundWorks (the background work surface renders from it + the cancel entry).
  // taskId equals workId, no translation needed; status normalizes to the summary 4-value closed enum.
  private onBackgroundTaskLifecycle(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as {
      taskId?: string;
      toolName?: string;
      taskKind?: string;
      command?: string;
      description?: string;
      status?: string;
      cancellable?: boolean;
      blocked?: boolean;
      childSessionId?: string;
      outputTail?: string;
      stderrTail?: string;
    };
    const workId = payload.taskId;
    if (!workId) return [];
    const prev = this.snapshot.backgroundWorks;
    const existing = prev.find((work) => work.workId === workId);
    const legacyKind = resolveSparkBackgroundTaskControlKind(payload);
    // New events use the runtime explicit taskKind; old events uniformly go through the shared resolver,
    // no more scattered Agent/Task/subagent string branches inside the reducer.
    // "workflow" is a workflow run (previously mislabeled bash); the legacy resolver has no matching value, because
    // the legacy `Workflow` tool deliberately still files as bash - the two are different things, and sharing a category would mix them in the panel.
    const kind: BackgroundWorkSummary["kind"] =
      payload.taskKind === "subagent"
        ? "subagent"
        : payload.taskKind === "bash"
          ? "bash"
          : payload.taskKind === "workflow"
            ? "workflow"
            : legacyKind === "agent"
              ? "subagent"
              : legacyKind === "bash"
                ? "bash"
                : (existing?.kind ?? "bash");
    // Event status (running/completed/failed/timed_out/cancelled/spawn_error/lost)
    // → summary status（running/resultPending/failed/cancelled）。
    const rawStatus = payload.status ?? "running";
    const status: "running" | "resultPending" | "failed" | "cancelled" =
      rawStatus === "running"
        ? "running"
        : rawStatus === "cancelled"
          ? "cancelled"
          : rawStatus === "completed"
            ? "resultPending"
            : "failed";
    const title =
      payload.description?.trim() ||
      payload.command?.trim() ||
      existing?.title ||
      payload.toolName ||
      workId;
    const next: BackgroundWorkSummary = {
      ...(status !== "running" && (payload.stderrTail || payload.outputTail)
        ? { resultSummary: (payload.stderrTail || payload.outputTail)!.slice(-4096) }
        : {}),
      workId,
      kind,
      title,
      status,
      startedAt: existing?.startedAt ?? this.ms(event),
      ...(status === "running" ? {} : { endedAt: this.ms(event) }),
      ...(typeof payload.cancellable === "boolean"
        ? { cancellable: payload.cancellable }
        : existing?.cancellable !== undefined
          ? { cancellable: existing.cancellable }
          : {}),
      ...(typeof payload.blocked === "boolean"
        ? { blocked: payload.blocked }
        : existing?.blocked !== undefined
          ? { blocked: existing.blocked }
          : {}),
      anchorRowId: existing?.anchorRowId ?? null,
      ...(payload.childSessionId
        ? { childSessionId: payload.childSessionId }
        : existing?.childSessionId
          ? { childSessionId: existing.childSessionId }
          : {}),
    };
    // Idempotent: no content change, no delta.
    if (
      existing &&
      existing.status === next.status &&
      existing.title === next.title &&
      existing.kind === next.kind &&
      existing.cancellable === next.cancellable &&
      existing.blocked === next.blocked &&
      existing.childSessionId === next.childSessionId &&
      existing.resultSummary === next.resultSummary
    ) {
      return [];
    }
    const backgroundWorks = existing
      ? prev.map((work) => (work.workId === workId ? next : work))
      : [...prev, next];
    return [
      {
        op: "state.updated",
        patch: {
          backgroundWorks,
          ...(status === "running" &&
          this.snapshot.activitySummaryDismissed?.workIds.includes(workId)
            ? {
                activitySummaryDismissed: {
                  ...this.snapshot.activitySummaryDismissed,
                  workIds: this.snapshot.activitySummaryDismissed.workIds.filter(
                    (id) => id !== workId,
                  ),
                },
              }
            : {}),
        },
      },
    ];
  }

  // Bug cause: every atomic progress copied and re-counted the full history, so cost grew linearly in long sessions.
  // Reuse the transaction index, updating the scalar only by identity-contribution change; on candidate rejection the scalar is not adopted, and the index rolls back with the original transaction.
  private setSubagentOutcome(
    childId: string,
    outcome: { status: string; endedAt: number } | undefined,
  ): void {
    const prior = this.subagentOutcomeByChildId.get(childId);
    // Related permission/execution state may require a digest rebuild, but an unchanged outcome should create no transaction write again.
    if (prior?.status === outcome?.status && prior?.endedAt === outcome?.endedAt) return;
    if (!this.workflowChildSessionIds.has(childId)) {
      this.completedActivityTotal +=
        Number(outcome?.status === "success") - Number(prior?.status === "success");
    }
    if (outcome) this.subagentOutcomeByChildId.set(childId, { ...prior, ...outcome });
    else this.subagentOutcomeByChildId.delete(childId);
  }

  private setWorkflowOutcome(
    runId: string,
    outcome: { status: string; sequence: number; replayedSequence?: number },
  ): void {
    this.completedActivityTotal +=
      Number(outcome.status === "completed") -
      Number(this.workflowOutcomeByRunId.get(runId)?.status === "completed");
    this.workflowOutcomeByRunId.set(runId, outcome);
  }

  private markWorkflowChild(childId: string): void {
    if (this.workflowChildSessionIds.has(childId)) return;
    if (this.subagentOutcomeByChildId.get(childId)?.status === "success")
      this.completedActivityTotal--;
    this.workflowChildSessionIds.set(childId, true);
  }

  private countCompletedActivities(): number | null {
    return this.snapshot.completedActivityCount === null ? null : this.completedActivityTotal;
  }

  /** Batch rebuild after a full child-seed replacement; not called on the per-event path. */
  private recountCompletedActivities(): number {
    let count = 0;
    for (const [childId, outcome] of this.subagentOutcomeByChildId) {
      if (outcome.status === "success" && !this.workflowChildSessionIds.has(childId)) count++;
    }
    for (const outcome of this.workflowOutcomeByRunId.values()) {
      if (outcome.status === "completed") count++;
    }
    return count;
  }

  // -- dwf live run state: DynamicWorkflowRunProgress -> workflowRuns state key --
  // One engine RunEvent, one session event, reduced into the authoritative state of key-level wholesale replacement. Through the reducer, not a side channel,
  // so persisted, replayable, cold-recovery free (precedent: the subagents key).
  //
  // The reduction body lives in the @spark/shared workflow-runs-reducer (co-located with the state schema): the TUI mirror must use
  // the same reduction; two copies in two places are two clocks (docs/dynamic-workflow/launch.md "The inline card").
  // Only the impure part of the projection stays here - taking the payload from the event envelope, and emitting the old-new state difference as key-level deltas.
  private onDynamicWorkflowRunProgress(event: SessionEvent): ConversationDelta[] {
    // First convert to the contracts bounded payload, then assign to the shared structured input: this assignment line is the compile-time gate of "no shape drift
    // between the two sides" (shared must not depend back on contracts, so the input type can only be structurally defined).
    const envelope: WorkflowRunProgressEnvelope =
      event.payload as DynamicWorkflowRunProgressPayload;
    const synthetic =
      (event.payload as DynamicWorkflowRunProgressPayload).syntheticSettlement === true;
    const known = envelope.runId ? this.workflowOutcomeByRunId.get(envelope.runId) : undefined;
    const prior = this.snapshot.workflowRuns;
    // The journal digest watermark only protects counts; only the watermark of actually consumed events may reject buffer replay.
    if (
      known?.replayedSequence !== undefined &&
      (synthetic
        ? (envelope.sequence ?? 0) < known.replayedSequence
        : (envelope.sequence ?? 0) <= known.replayedSequence)
    )
      return [];
    const workflowRuns = reduceWorkflowRunsState(prior, envelope);
    // null = no semantic change (invalid event or a replay of the same event): no delta, revision not raised.
    if (workflowRuns === null) return [];
    // Emit the **difference**, not the whole key: one engine event touches one node; a whole-key resend is O(N) bytes per event, O(N^2)
    // over a whole run (the workflow-runs-delta.ts file header accounts how this becomes node bounds and UI freezes).
    // `applyAll(prior, diff(prior, next))` being **byte-identical** with next is a contract pinned by property tests,
    // so after applyEventInternal applies this delta sequence back, this.snapshot.workflowRuns is still next.
    const deltas = diffWorkflowRunsState(prior, workflowRuns);
    const dismissed = this.snapshot.activitySummaryDismissed;
    const run = workflowRuns.runs.find((item) => item.runId === envelope.runId);
    if (run) {
      const advancesOutcome =
        !known ||
        (envelope.sequence ?? 0) > known.sequence ||
        (synthetic && (envelope.sequence ?? 0) === known.sequence);
      this.setWorkflowOutcome(run.runId, {
        // Auxiliary events after preview eviction must not change an existing success back to pending; only lifecycle events count.
        status:
          advancesOutcome &&
          (!known || envelope.eventType === "run-started" || envelope.eventType === "run-settled")
            ? run.status
            : known!.status,
        sequence: synthetic
          ? (known?.sequence ?? -1)
          : Math.max(known?.sequence ?? -1, envelope.sequence ?? 0),
        replayedSequence: synthetic ? known?.replayedSequence : (envelope.sequence ?? 0),
      });
      for (const actor of run.actors) {
        if (actor.sessionId) this.markWorkflowChild(actor.sessionId);
      }
      if (envelope.actorSessionId) this.markWorkflowChild(envelope.actorSessionId);
    }
    // Resume reuses the runId: not revoking the old cleared mark would hide the new-round end result too.
    // Only valid run updates are processed, avoiding duplicate old events reviving history results, and keeping the boundaries of other activities.
    if (
      (run?.status === "running" || run?.status === "pending") &&
      dismissed?.workflowRunIds.includes(run.runId)
    ) {
      deltas.push({
        op: "state.updated",
        patch: {
          activitySummaryDismissed: {
            ...dismissed,
            workflowRunIds: dismissed.workflowRunIds.filter((id) => id !== run.runId),
          },
        },
      });
    }
    return deltas;
  }

  private removeQueueItems(ids: readonly string[]): ConversationDelta[] {
    const idSet = new Set(ids);
    for (const id of ids) this.deliveryByPendingInputId.delete(id);
    const items = this.snapshot.queue.items
      .filter((item) => !idSet.has(item.queueItemId))
      .map((item, index) =>
        item.order.queuePosition === index
          ? item
          : { ...item, order: { ...item.order, queuePosition: index } },
      );
    if (items.length === this.snapshot.queue.items.length) return [];
    return [
      {
        op: "state.updated",
        patch: this.queuePatch({ ...this.snapshot.queue, items }),
      },
    ];
  }

  // ── config / usage ──

  private onModelSelected(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as ModelSelectedPayload;
    // Bug cause: after storing the fresh child identity as pending side state, the atomic projection clone/adopt
    // missed copying that field, and the real-time marker disappeared. An explicit null reuses the model baseline to express empty->X,
    // and the shared projection no longer recognizes the Subagent identity; later selections only update config, not overwriting the previous-turn actual model.
    if (payload.previousModelSelection === null) {
      this.lastTurnModel = { kind: "sourceLess" };
    }
    const prev = this.snapshot.config;
    const provider = payload.modelSelection.providerId;
    const model = payload.modelSelection.modelId;
    const thought =
      payload.effectiveReasoningLevel ?? payload.modelSelection.options?.reasoningLevel ?? "";
    const modelSelection = cloneSparseModelSelection(payload.modelSelection);
    const thoughtLevels = payload.supportedThoughtLevels
      ? [...payload.supportedThoughtLevels]
      : prev.thoughtLevels;
    const contextWindow =
      payload.contextWindow === null
        ? null
        : payload.contextWindow !== undefined
          ? positiveInteger(payload.contextWindow, 0) || undefined
          : undefined;
    // Bug cause: old events only updated config, so although the runtime had switched to the new model, the historical usage maxTokens
    // stayed at the source model until the next ModelComplete accidentally calibrated. The window belongs to the applied model capability
    // and must commit in the same ModelSelected; usedTokens still keeps the historical context fact.
    if (contextWindow !== undefined) {
      this.contextWindowState.touchedByEvent = true;
      this.contextWindowState.maxTokens =
        contextWindow !== null && contextWindow > 0 ? contextWindow : null;
    }
    const previousContextWindow = this.snapshot.usage.contextWindow;
    if (previousContextWindow) {
      this.contextWindowState.usedTokens = previousContextWindow.usedTokens;
    }
    const contextWindowChanged =
      contextWindow !== undefined &&
      (contextWindow === null
        ? previousContextWindow !== null
        : previousContextWindow === null || previousContextWindow.maxTokens !== contextWindow);
    // Once a log event has touched the model selection, the seed no longer overwrites (a same-value return also counts as a touch).
    // The cold-recovery synthesized ModelSelected (HYDRATION_TRACE_ID) is the exception: it only rebuilds the historical selection
    // from message facts for the modelChange marker, not an authoritative selection action; after replay, seedConfig
    // still closes on the runtime truth (the last/draft selection already written back by resume).
    if (String(event.traceId) !== HYDRATION_TRACE_ID) {
      this.configModelTouchedByEvent = true;
      if (payload.supportedThoughtLevels !== undefined) {
        this.configThoughtLevelsTouchedByEvent = true;
      }
    }
    // A selection event only updates config; no modelChange marker lands at selection time -
    // the switch action is an intent; the marker is adjudicated by onTurnStarted as "different from the previous-turn actual selection"
    // (see the comment and Bug background there).
    const configChanged = !(
      prev.provider === provider &&
      prev.model === model &&
      sameSparseModelSelection(prev.modelSelection, modelSelection) &&
      prev.thought === thought &&
      prev.thoughtLevels.length === thoughtLevels.length &&
      prev.thoughtLevels.every((value, index) => value === thoughtLevels[index])
    );
    const modelTransition =
      payload.origin === "registryFallback" &&
      payload.previousModelSelection != null &&
      (payload.previousModelSelection.providerId !== provider ||
        payload.previousModelSelection.modelId !== model)
        ? {
            eventId: String(event.id),
            origin: payload.origin,
            from: {
              provider: payload.previousModelSelection.providerId,
              model: payload.previousModelSelection.modelId,
            },
            to: { provider, model },
          }
        : undefined;
    if (!configChanged && !contextWindowChanged && modelTransition === undefined) {
      return [];
    }
    return [
      {
        op: "state.updated",
        patch: {
          ...(configChanged
            ? { config: { ...prev, modelSelection, provider, model, thought, thoughtLevels } }
            : {}),
          // Bug cause: projecting only config lost the "triggered by registry fallback" source,
          // so the renderer could not safely tell an auto-recovery from an explicit/historical switch. Keep the event ID and the from/to identities;
          // the concrete toast is still triggered only by the client at the real-time online delivery boundary.
          ...(modelTransition ? { modelTransition } : {}),
          ...(contextWindowChanged
            ? {
                usage: {
                  ...this.snapshot.usage,
                  // Bug cause: null is the authoritative event of the registry clearing the explicit window, so the whole
                  // usage.contextWindow must be cleared; only a missing field keeps the old-event compatibility semantics.
                  contextWindow:
                    contextWindow === null
                      ? null
                      : previousContextWindow
                        ? { ...previousContextWindow, maxTokens: contextWindow }
                        : {
                            usedTokens: this.contextWindowState.usedTokens,
                            maxTokens: contextWindow,
                            autoCompactThresholdTokens: null,
                          },
                },
              }
            : {}),
        },
      },
    ];
  }

  private onModelComplete(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as ModelCompletePayload;
    const retryClearDeltas = this.acceptsActiveModelEvent(event) ? this.setApiRetry(null) : [];
    // Same adjudication as the old reducer: only a main-session round trip can overwrite the context watermark.
    const isMainTurn =
      payload.querySource !== undefined
        ? payload.querySource === "main_turn"
        : payload.stopReason !== "tool_internal";
    if (isMainTurn) {
      this.outputContinuationTextRowId = null;
      this.guideDrainOpen = false;
    }
    if (
      isMainTurn &&
      payload.stopReason?.trim().toLowerCase() === "length" &&
      payload.toolCallCount === 0
    ) {
      const lastVisibleRow = this.snapshot.rows.window.at(-1);
      if (
        lastVisibleRow?.kind === "assistantText" &&
        lastVisibleRow.turnId === this.turnIdOf(event) &&
        lastVisibleRow.state === "complete"
      ) {
        this.outputContinuationTextRowId = lastVisibleRow.rowId;
      }
    }
    // The usage of a subagent ModelComplete is still not the main-session watermark, but the
    // fileChanges it carries are the workspace facts of the child session itself and must project independently onto the child turn header.
    const supportsFileChangeSummary = isMainTurn || payload.querySource === "subagent";
    const usage = payload.usage as ModelUsage;
    const deltas: ConversationDelta[] = [];
    const turnId = this.turnIdOf(event);
    const headerRowId = this.turnHeaderRowIdByTurnId.get(turnId);
    const headerRow = headerRowId !== undefined ? this.findRow(headerRowId) : undefined;
    if (headerRow?.kind === "turnHeader") {
      const fileChanges =
        supportsFileChangeSummary && payload.fileChanges && payload.fileChanges.files > 0
          ? {
              fileChanges: {
                additions: payload.fileChanges.additions,
                deletions: payload.fileChanges.deletions,
                files: payload.fileChanges.files,
                // Bug root cause: this condition object is later spread-merged with headerRow, and TS widens the literal to
                // string, so the pre-CLI-start build could not satisfy the TurnFileChangeSummary contract.
                state: "active" as const,
              },
            }
          : {};
      if (isMainTurn || "fileChanges" in fileChanges) {
        deltas.push({
          op: "row.upserted",
          row: {
            ...headerRow,
            ...fileChanges,
            // Bug root cause: the Renderer timing of observing the running snapshot is unreliable, continuous can merge updates,
            // and replayable may recover directly into an end state. Per-Turn tokens must accumulate in the authoritative event projection.
            ...(isMainTurn
              ? { outputTokens: (headerRow.outputTokens ?? 0) + (usage.outputTokens ?? 0) }
              : {}),
          },
        });
      }
    }
    if (!isMainTurn) return [...deltas, ...retryClearDeltas];
    const usedTokens = getModelUsageContextTokens(usage) ?? 0;
    this.contextWindowState.usedTokens = usedTokens;
    const maxTokens = payload.contextWindow ?? this.contextWindowState.maxTokens;
    const cumulative = this.snapshot.usage.cumulative;
    deltas.push({
      op: "state.updated",
      patch: {
        usage: {
          // Bug cause: when the registry had explicitly cleared the window, a ModelComplete missing contextWindow
          // used to rebuild the object with 0, breaking the unknown-capacity semantics. tokens keep updating in the side state and the cumulative value.
          contextWindow:
            maxTokens === null
              ? null
              : {
                  usedTokens,
                  maxTokens,
                  autoCompactThresholdTokens:
                    this.snapshot.usage.contextWindow?.autoCompactThresholdTokens ?? null,
                  ...(payload.cacheHit ? { cache: payload.cacheHit } : {}),
                  ...(payload.contextUsageBreakdown && payload.contextUsageBreakdown.length > 0
                    ? { breakdown: payload.contextUsageBreakdown }
                    : {}),
                },
          cumulative: {
            inputTokens: cumulative.inputTokens + (usage.inputTokens ?? 0),
            outputTokens: cumulative.outputTokens + (usage.outputTokens ?? 0),
            cacheReadTokens: cumulative.cacheReadTokens + (usage.cacheReadTokens ?? 0),
            cacheWriteTokens: cumulative.cacheWriteTokens + (usage.cacheWriteTokens ?? 0),
          },
        },
      },
    });
    // ModelComplete is the success fallback when the network completed event is missing; it must not leave a retry hint dangling.
    deltas.push(...retryClearDeltas);
    return deltas;
  }

  // -- compact marker (the compact command effect) --
  // One operationId occupies the same marker row for the whole lifecycle: running -> success/failed/noop/cancelled.
  // Attribution: the marker lands at the row tail at event-arrival time, zero attribution logic on the client.

  private onCompactLifecycle(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as CompactLifecyclePayload & {
      anchorMessageId?: string;
      tailStartMessageId?: string;
    };
    const existingRowId = this.compactMarkerRowIdByOperationId.get(payload.operationId);
    const existingRow = existingRowId !== undefined ? this.findRow(existingRowId) : undefined;
    const prev =
      existingRow?.kind === "timelineMarker" && existingRow.marker.type === "compact"
        ? existingRow.marker
        : undefined;

    const status = mapCompactMarkerStatus(payload.status);
    if (status === "success") {
      const coverageMessageId = payload.tailStartMessageId ?? payload.anchorMessageId;
      const coverageRowId = coverageMessageId ? this.rowIdForMessageId(coverageMessageId) : null;
      if (coverageRowId !== null) {
        this.stableCompactCoverageBoundaryRowId = Math.max(
          this.stableCompactCoverageBoundaryRowId ?? 0,
          coverageRowId,
        );
        for (const [rowId, entityId] of this.entityIdByRowId) {
          if (rowId > this.stableCompactCoverageBoundaryRowId) continue;
          const target = this.editTargetByEntityId.get(entityId);
          if (target && !target.coveredByStableCompact) {
            this.editTargetByEntityId.set(entityId, {
              ...target,
              coveredByStableCompact: true,
            });
          }
        }
      }
    }
    const tokensAfter =
      payload.truePostCompactTokenCount ?? payload.postCompactTokenCount ?? prev?.tokensAfter;
    const marker: TimelineMarkerPayload = {
      type: "compact",
      origin: prev?.origin ?? mapCompactMarkerOrigin(payload.trigger),
      status,
      // Only end-state events carry the token count; upsert keeps the known values (retry does not zero).
      ...(payload.preCompactTokenCount !== undefined || prev?.tokensBefore !== undefined
        ? { tokensBefore: payload.preCompactTokenCount ?? prev?.tokensBefore }
        : {}),
      ...(tokensAfter !== undefined ? { tokensAfter } : {}),
      // The summary full text is pulled by ref (same as toolOutput/get); summaryMessageId is the placeholder.
      ...(payload.summaryMessageId !== undefined || prev?.summaryRef
        ? {
            summaryRef:
              payload.summaryMessageId !== undefined
                ? String(payload.summaryMessageId)
                : prev?.summaryRef,
          }
        : {}),
    };

    const deltas: ConversationDelta[] = [];
    if (existingRow?.kind === "timelineMarker") {
      deltas.push({
        op: "row.upserted",
        row: {
          ...existingRow,
          marker,
          ...(payload.sourceCommandId ? { sourceCommandId: payload.sourceCommandId } : {}),
        },
      });
    } else {
      const row: TimelineMarkerRow = {
        ...this.rowBase(event, this.turnIdOf(event), String(payload.operationId)),
        kind: "timelineMarker",
        lane: "assistantWork",
        marker,
        ...(payload.sourceCommandId ? { sourceCommandId: payload.sourceCommandId } : {}),
      };
      this.compactMarkerRowIdByOperationId.set(payload.operationId, row.rowId);
      deltas.push({ op: "row.appended", row });
    }

    // compacting enters and leaves activeWorks (guard same-source derivation: compactOperationLock /
    // compactingAcceptsFutureInput is driven by this, aligned with formal-proof evaluateCompacting).
    const otherWorks = this.snapshot.control.activeWorks.filter((work) => work.kind !== "compact");
    if (status === "running") {
      deltas.push({
        op: "state.updated",
        patch: this.controlPatch({
          activeWorks: [...otherWorks, { kind: "compact", startedAt: this.ms(event) }],
          canStop: true,
          stopState: "stoppable",
          stopTargetKind: otherWorks.length > 0 ? "mixed" : "compact",
        }),
      });
    } else {
      deltas.push({
        op: "state.updated",
        patch: this.controlPatch({
          activeWorks: otherWorks,
          ...(otherWorks.length === 0
            ? {
                canStop: false,
                stopState: "idle" as const,
                stopTargetKind: "unknown" as const,
              }
            : {}),
        }),
      });
    }

    // compact success -> the context watermark falls back immediately (usage.contextWindow updates).
    if (status === "success" && tokensAfter !== undefined) {
      this.contextWindowState.usedTokens = tokensAfter;
      const maxTokens =
        this.snapshot.usage.contextWindow?.maxTokens ?? this.contextWindowState.maxTokens;
      deltas.push({
        op: "state.updated",
        patch: {
          usage: {
            ...this.snapshot.usage,
            contextWindow:
              maxTokens === null
                ? null
                : {
                    usedTokens: tokensAfter,
                    maxTokens,
                    autoCompactThresholdTokens:
                      this.snapshot.usage.contextWindow?.autoCompactThresholdTokens ?? null,
                  },
          },
        },
      });
    }
    return deltas;
  }

  // -- goal state machine --

  private onTargetChanged(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as TargetChangedPayload;
    switch (payload.action) {
      case "set": {
        if (!payload.target) return [];
        // New goal: iteration/verifications reset to zero.
        // goalSet is stateOnly - producing no timeline row (the old implementation
        // goalSet marker was an invisible row "entering window rendering null", polluting the turn-grouping check),
        // and goal display belongs to the goal panel/status area.
        const goal: GoalState = {
          targetId: payload.target.targetID,
          objective: payload.target.objective,
          summaryTitle: payload.target.summaryTitle,
          timeUsedSeconds: payload.target.timeUsedSeconds,
          activeRunStartedAtMs: payload.target.activeRunStartedAtMs ?? null,
          status: mapGoalStatus(payload.target.status),
          iteration: 0,
          verifications: [],
          iterations: [],
        };
        return [{ op: "state.updated", patch: { goal } }];
      }
      case "cleared": {
        if (!this.snapshot.goal) return [];
        return [{ op: "state.updated", patch: { goal: null } }];
      }
      default: {
        // status_updated / run_started / run_finished / usage_accounted / summary_updated：
        // Synchronously refresh timing and the digest title. The old implementation compared only status, swallowing run-accounting changes over 1 second
        // and summaryTitle updates, making the UI inconsistent before and after refresh.
        const goal = this.snapshot.goal;
        if (!goal || !payload.target) return [];
        const nextGoal: GoalState = {
          ...goal,
          targetId: payload.target.targetID,
          objective: payload.target.objective,
          summaryTitle: payload.target.summaryTitle,
          timeUsedSeconds: payload.target.timeUsedSeconds,
          activeRunStartedAtMs: payload.target.activeRunStartedAtMs ?? null,
          status: mapGoalStatus(payload.target.status),
        };
        if (
          nextGoal.targetId === goal.targetId &&
          nextGoal.objective === goal.objective &&
          nextGoal.summaryTitle === goal.summaryTitle &&
          nextGoal.timeUsedSeconds === goal.timeUsedSeconds &&
          nextGoal.activeRunStartedAtMs === goal.activeRunStartedAtMs &&
          nextGoal.status === goal.status
        ) {
          return [];
        }
        return [{ op: "state.updated", patch: { goal: nextGoal } }];
      }
    }
  }

  private onTargetVerification(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as TargetCompletionVerificationPayload;
    const goal = this.snapshot.goal;
    // The goal verify boundary does not depend on the goal state being present.
    // The cold-recovery synthesized event stream has no TargetChanged -> goal is null, and the old implementation dropped the whole
    // verification fact here, so the goalVerify marker disappeared after refresh. Now the marker
    // is always generated/always updated; the goal state patch still takes effect only while goal is present.

    if (payload.status === "started") {
      const iteration = payload.goalIteration ?? (goal ? goal.iteration + 1 : 1);
      const lifecycleKey = this.goalVerifyLifecycleKey(payload, iteration);
      const verifyingGoal = goal ? { ...goal, status: "verifying" as const, iteration } : undefined;
      const otherWorks = this.snapshot.control.activeWorks.filter(
        (work) => work.kind !== "goalVerifier",
      );
      const controlDelta: ConversationDelta = {
        op: "state.updated",
        patch: this.controlPatch(
          {
            phase: "running",
            sessionEnded: false,
            activeWorks: [
              ...otherWorks,
              {
                kind: "goalVerifier",
                ...(payload.foregroundExecutionId
                  ? { foregroundExecutionId: payload.foregroundExecutionId }
                  : {}),
                startedAt: this.ms(event),
              },
            ],
            canStop: true,
            stopState: "stoppable",
            stopTargetKind: otherWorks.length > 0 ? ("mixed" as const) : ("goalVerifier" as const),
            lastError: null,
            apiRetry: null,
          },
          verifyingGoal,
        ),
      };
      // GV-identity: a retry of the same targetId+iteration (new verificationId) reuses the same marker
      // row back to running, growing no second marker.
      const existingRowId = this.goalVerifyMarkerRowIdByLifecycleKey.get(lifecycleKey);
      const existingRow = existingRowId !== undefined ? this.findRow(existingRowId) : undefined;
      if (existingRow?.kind === "timelineMarker") {
        return [
          {
            op: "row.upserted",
            row: {
              ...existingRow,
              marker: { type: "goalVerify", iteration, outcome: "running" },
            },
          },
          controlDelta,
        ];
      }
      const row: TimelineMarkerRow = {
        ...this.rowBase(event, this.goalVerifyTurnId(payload, event), lifecycleKey),
        kind: "timelineMarker",
        lane: "turnTailBoundary",
        marker: { type: "goalVerify", iteration, outcome: "running" },
      };
      this.goalVerifyMarkerRowIdByLifecycleKey.set(lifecycleKey, row.rowId);
      return [{ op: "row.appended", row }, controlDelta];
    }

    // End states: completed (pass/notSatisfied are valid conclusions) / failed_closed (the verification process failed)
    // / cancelled (stopped: the process produced no conclusion -> marker=failed(detail=cancelled), goal back to paused).
    const iteration = payload.goalIteration ?? goal?.iteration ?? 1;
    const outcome: "pass" | "notSatisfied" | "failed" =
      payload.status === "completed"
        ? payload.verification?.passed
          ? "pass"
          : "notSatisfied"
        : "failed";
    const goalStatus: GoalState["status"] =
      payload.status === "cancelled"
        ? "paused"
        : payload.status === "failed_closed"
          ? "failed"
          : outcome === "pass"
            ? "verified"
            : "notSatisfied";

    const deltas: ConversationDelta[] = [];
    const lifecycleKey = this.goalVerifyLifecycleKey(payload, iteration);
    const markerRowId = this.goalVerifyMarkerRowIdByLifecycleKey.get(lifecycleKey);
    let anchorRowId: number | null = null;
    const markerRow = markerRowId !== undefined ? this.findRow(markerRowId) : undefined;
    const terminalMarker: TimelineMarkerPayload = {
      type: "goalVerify",
      iteration,
      outcome,
      ...(payload.status === "cancelled"
        ? { detail: "cancelled" }
        : payload.verification?.reason
          ? { detail: payload.verification.reason }
          : {}),
    };
    if (markerRow?.kind === "timelineMarker") {
      anchorRowId = markerRow.rowId;
      deltas.push({
        op: "row.upserted",
        row: { ...markerRow, marker: terminalMarker },
      });
    } else {
      // GV-terminal-only: the boundary upserts by lifecycleKey - any lifecycle
      // event arriving first can create the entity. The old implementation dropped the whole end state when it found no started marker (triggered by
      // end states arriving after cold recovery, or started events dropping frames).
      const row: TimelineMarkerRow = {
        ...this.rowBase(event, this.goalVerifyTurnId(payload, event), lifecycleKey),
        kind: "timelineMarker",
        lane: "turnTailBoundary",
        marker: terminalMarker,
      };
      this.goalVerifyMarkerRowIdByLifecycleKey.set(lifecycleKey, row.rowId);
      anchorRowId = row.rowId;
      deltas.push({ op: "row.appended", row });
    }

    const hadGoalVerifierWork = this.snapshot.control.activeWorks.some(
      (work) => work.kind === "goalVerifier",
    );
    const shouldPatchControl = hadGoalVerifierWork || this.snapshot.goal?.status === "verifying";
    const otherWorks = this.snapshot.control.activeWorks.filter(
      (work) => work.kind !== "goalVerifier",
    );
    const terminalPhase: SessionControl["phase"] =
      payload.status === "cancelled"
        ? "completedInterrupted"
        : payload.status === "failed_closed"
          ? "error"
          : "completedSuccess";
    const heldQueue =
      payload.status === "cancelled" &&
      payload.preserveQueueAutoDrainOnCancel !== true &&
      this.snapshot.queue.items.length > 0
        ? {
            ...this.snapshot.queue,
            autoDrain: false,
            pauseReason: "stopped" as const,
          }
        : undefined;

    // goal absent (cold-recovery synthesized stream): the marker row must still be kept; only when the current live control
    // is indeed in verifier work is the control closed, avoiding terminal-only historical facts pushing a draft
    // cold-recovery snapshot wrongly into completed.
    if (!goal) {
      if (!shouldPatchControl) return deltas;
      deltas.push({
        op: "state.updated",
        patch: this.controlPatch(
          {
            phase: terminalPhase,
            sessionEnded: terminalPhase !== "error",
            activeWorks: otherWorks,
            ...(otherWorks.length === 0
              ? {
                  canStop: false,
                  stopState: "idle" as const,
                  stopTargetKind: "unknown" as const,
                }
              : {
                  stopTargetKind: "mixed" as const,
                }),
          },
          undefined,
          heldQueue,
        ),
      });
      return deltas;
    }

    // verifications only record conclusions (cancelled is no conclusion, not entering the digest); the latest N entries.
    const verifications =
      payload.status === "cancelled"
        ? goal.verifications
        : [
            ...goal.verifications,
            {
              iteration,
              outcome,
              at: this.ms(event),
              anchorRowId,
              ...(payload.verification?.reason ? { reason: payload.verification.reason } : {}),
              ...(payload.verification?.nextAction
                ? { nextAction: payload.verification.nextAction }
                : {}),
            },
          ].slice(-PROTOCOL_V4_LIMITS.goalVerificationsRetained);

    const nextGoal = {
      ...goal,
      status: goalStatus,
      iteration,
      verifications,
    };
    deltas.push({
      op: "state.updated",
      patch: shouldPatchControl
        ? this.controlPatch(
            {
              phase: terminalPhase,
              sessionEnded: terminalPhase !== "error",
              activeWorks: otherWorks,
              ...(otherWorks.length === 0
                ? {
                    canStop: false,
                    stopState: "idle" as const,
                    stopTargetKind: "unknown" as const,
                  }
                : {
                    stopTargetKind: "mixed" as const,
                  }),
            },
            nextGoal,
            heldQueue,
          )
        : { goal: nextGoal },
    });
    return deltas;
  }

  /** goal verify boundary identity: targetId_goalIteration. */
  private goalVerifyLifecycleKey(
    payload: TargetCompletionVerificationPayload,
    iteration: number,
  ): string {
    return payload.targetId ? `${payload.targetId}_${iteration}` : payload.verificationId;
  }

  // Placement: prefer anchorAssistantMessageId (resolves to the owning turn of an already-rendered
  // row - after fork copy it is the remapped child local id); second choice anchorTurnId
  // (must be a known turn; an unknown id must not be used as turnId - or ghost turn groups grow,
  // the pre-fork parent runtime turnId being typical); last, fall back to event attribution.
  private goalVerifyTurnId(
    payload: TargetCompletionVerificationPayload,
    event: SessionEvent,
  ): string {
    const anchorMessageId = payload.anchorAssistantMessageId
      ? String(payload.anchorAssistantMessageId)
      : null;
    if (anchorMessageId) {
      const rowId = this.rowIdForMessageId(anchorMessageId);
      const row = rowId !== null ? this.findRow(rowId) : undefined;
      if (row) return row.turnId;
    }
    const anchorTurnId = payload.anchorTurnId ? String(payload.anchorTurnId) : null;
    if (anchorTurnId) {
      const mapped = this.productTurnIdByRuntimeTurnId.get(anchorTurnId) ?? anchorTurnId;
      if (this.turnHeaderRowIdByTurnId.has(mapped)) return mapped;
    }
    return this.turnIdOf(event);
  }

  // -- fork marker (the forkAssistant command effect) --

  private onSessionForked(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as SessionForkedPayload;
    const isParent = String(payload.originalSessionId) === this.snapshot.sessionId;
    if (isParent) {
      // The parent timeline shows no forkCreated - the fork relation is only reflected in the sessions
      // tree/list. The old implementation produced a row anchored by the nextRowId-1 approximation, rendered null by the UI
      // (an invisible row polluting turn grouping); the child-head forkNotice stays unchanged.
      return [];
    }
    // child-head forkNotice (forkTimelineIsBoundary): the event payload carries no
    // parent-side rowId, so 0 is the placeholder; the transcript anchor -> rowId mapping is completed with the transport shell.
    const row: TimelineMarkerRow = {
      ...this.rowBase(
        event,
        this.turnIdOf(event),
        `fork:${String(payload.originalSessionId)}:${String(payload.targetMessageId ?? "unknown")}`,
      ),
      kind: "timelineMarker",
      lane: "turnTailBoundary",
      marker: {
        type: "forkNotice",
        parentSessionId: String(payload.originalSessionId),
        parentRowId: 0,
      },
    };
    return [{ op: "row.appended", row }];
  }

  // -- worktree marker (the managed worktree creation result, docs/git/worktree.md section 6.6.4) --

  private onWorktreeCreated(event: SessionEvent): ConversationDelta[] {
    const payload = event.payload as WorktreeCreatedPayload;
    if (this.turnHeaderRowIdByTurnId.size === 0) {
      this.pendingWorktreeCreated = { event, payload };
      return [];
    }
    return [
      {
        op: "row.appended",
        row: this.worktreeCreatedRow(event, this.turnIdOf(event), payload, "turnTailBoundary"),
      },
    ];
  }

  private worktreeCreatedRow(
    event: SessionEvent,
    turnId: string,
    payload: WorktreeCreatedPayload,
    lane: "lightBoundary" | "turnTailBoundary",
  ): TimelineMarkerRow {
    return {
      ...this.rowBase(event, turnId, `worktree-created:${payload.path}`),
      kind: "timelineMarker",
      lane,
      marker: {
        type: "worktreeCreated",
        path: payload.path,
        sha: payload.sha,
        ref: payload.ref,
        output: payload.output,
      },
    };
  }

  // -- Internal tools --

  // goal passed undefined = do not touch goal; passed null/object = replaced with this patch.
  // queue passed undefined = do not touch queue; the held derivation (heldQueueInputRequiresChoice) depends on
  // queue.items.length + autoDrain, so inputRouting is recomputed in sync on control/queue change.
  // availability is not computed here: it derives from the full state after this-event reduction at materialization time (materializeCommandRowActions).
  private controlPatch(
    control: Partial<SessionControl>,
    goal?: GoalState | null,
    queue?: ConversationSnapshot["queue"],
  ): StatePatch {
    const next: SessionControl = { ...this.snapshot.control, ...control };
    const context = availabilityContextOf({
      control: next,
      goal: goal === undefined ? this.snapshot.goal : goal,
      queue: queue ?? this.snapshot.queue,
      pendingInteractions: this.snapshot.pendingInteractions,
    });
    return {
      control: next,
      ...(goal === undefined ? {} : { goal }),
      ...(queue === undefined ? {} : { queue }),
      inputRouting: computeInputRouting(context, this.snapshot.config.followupMode),
    };
  }

  // The patch for a queue-only change: queue length/autoDrain affect the held derivation -> inputRouting recomputed in sync.
  private queuePatch(queue: ConversationSnapshot["queue"]): StatePatch {
    const context = availabilityContextOf({ ...this.snapshot, queue });
    return {
      queue,
      inputRouting: computeInputRouting(context, this.snapshot.config.followupMode),
    };
  }

  private upsertTurnHeader(
    event: SessionEvent,
    state: "completedSuccess" | "completedInterrupted" | "failed",
    activeMs?: number,
    historyRoundCount?: number,
    highspeedTiming?: {
      modelDurationMs: number;
      toolDurationMs: number;
      otherDurationMs: number;
    },
  ): ConversationDelta[] {
    const row = this.turnHeaderForEvent(event);
    if (!row) return [];
    const endedAt = this.ms(event);
    return [
      {
        op: "row.upserted",
        row: {
          ...row,
          state,
          endedAt,
          ...(activeMs !== undefined ? { activeMs } : {}),
          ...highspeedTiming,
          ...(historyRoundCount !== undefined ? { historyRoundCount } : {}),
          ...(row.workSegments
            ? {
                workSegments: this.completeWorkSegments(row.workSegments, endedAt),
              }
            : {}),
        },
      },
    ];
  }

  private recordHighspeedToolStarted(turnId: string, toolCallId: string, startedAt: number): void {
    const intervals = this.highspeedToolIntervalsByTurnId.get(turnId) ?? new Map();
    intervals.set(toolCallId, { startedAt });
    this.highspeedToolIntervalsByTurnId.set(turnId, intervals);
  }

  private recordHighspeedToolEnded(
    turnId: string,
    toolCallId: string,
    endedAt: number,
    durationMs?: number,
  ): void {
    const intervals = this.highspeedToolIntervalsByTurnId.get(turnId) ?? new Map();
    const existing = intervals.get(toolCallId);
    const startedAt = existing?.startedAt ?? Math.max(0, endedAt - Math.max(0, durationMs ?? 0));
    intervals.set(toolCallId, {
      startedAt,
      endedAt: Math.max(
        startedAt,
        existing && durationMs !== undefined ? startedAt + durationMs : endedAt,
      ),
    });
    this.highspeedToolIntervalsByTurnId.set(turnId, intervals);
  }

  private highspeedTimingForTurn(
    turnId: string,
    activeMs?: number,
  ): { modelDurationMs: number; toolDurationMs: number; otherDurationMs: number } | undefined {
    const modelDurationMs = this.highspeedModelDurationByTurnId.get(turnId);
    const intervals = this.highspeedToolIntervalsByTurnId.get(turnId);
    if (modelDurationMs === undefined && intervals === undefined) return undefined;
    const sorted = [...(intervals?.values() ?? [])]
      .filter((interval) => interval.endedAt !== undefined)
      .sort((left, right) => left.startedAt - right.startedAt);
    let toolDurationMs = 0;
    let unionEnd = -1;
    for (const interval of sorted) {
      const start = Math.max(0, interval.startedAt);
      const end = Math.max(start, interval.endedAt ?? start);
      if (start > unionEnd) toolDurationMs += end - start;
      else if (end > unionEnd) toolDurationMs += end - unionEnd;
      unionEnd = Math.max(unionEnd, end);
    }
    const model = Math.max(0, modelDurationMs ?? 0);
    const otherDurationMs = Math.max(
      0,
      (activeMs ?? model + toolDurationMs) - model - toolDurationMs,
    );
    this.highspeedModelDurationByTurnId.delete(turnId);
    this.highspeedToolIntervalsByTurnId.delete(turnId);
    return { modelDurationMs: model, toolDurationMs, otherDurationMs };
  }

  private openGuidedWorkSegment(event: SessionEvent, triggerEntityId: string): ConversationDelta[] {
    const row = this.turnHeaderForEvent(event);
    if (!row || row.executionKind === "controlOnly") return [];
    const startedAt = this.ms(event);
    const existingSegments: TurnWorkSegment[] = row.workSegments ?? [
      {
        segmentId: `${row.turnId}:initial`,
        startedAt: row.startedAt,
      },
    ];
    // The old UI kept only one collapsed state per product turn, so an accepted guide could only
    // insert as an ordinary row, unable to restore an independent work area. Segment boundaries must be recorded by the CLI; React cannot guess from adjacent rows.
    const workSegments = [
      ...this.completeWorkSegments(existingSegments, startedAt),
      {
        segmentId: triggerEntityId,
        triggerEntityId,
        startedAt,
      },
    ];
    return [{ op: "row.upserted", row: { ...row, workSegments } }];
  }

  private completeWorkSegments(
    segments: readonly TurnWorkSegment[],
    endedAt: number,
  ): TurnWorkSegment[] {
    return segments.map((segment, index) =>
      index === segments.length - 1 && segment.endedAt === undefined
        ? {
            ...segment,
            endedAt,
            activeMs: Math.max(0, endedAt - segment.startedAt),
          }
        : segment,
    );
  }

  private turnHeaderForEvent(event: SessionEvent): TurnHeaderRow | undefined {
    const rowId = this.turnHeaderRowIdByTurnId.get(this.turnIdOf(event));
    if (rowId === undefined) return undefined;
    const row = this.findRow(rowId);
    return row?.kind === "turnHeader" ? row : undefined;
  }

  private markStableForkAssistant(event: SessionEvent): ConversationDelta[] {
    const turnId = this.turnIdOf(event);
    const rows = this.snapshot.rows.window;
    const headerRowId = this.turnHeaderRowIdByTurnId.get(turnId);
    const headerIndex = headerRowId === undefined ? undefined : this.rowIndexById.get(headerRowId);
    const startIndex = headerIndex === undefined ? 0 : headerIndex + 1;
    let row: AssistantTextRow | undefined;
    // Performance root cause: the old implementation copied and reversed the full history rows per successful turn, accumulating into
    // roughly O(turns * rows) allocation and scanning in cold recovery. Rows of the current turn only appear after their own header.
    for (let index = rows.length - 1; index >= startIndex; index -= 1) {
      const candidate = rows[index];
      if (candidate?.kind !== "assistantText" || candidate.turnId !== turnId) continue;
      row = candidate;
      break;
    }
    if (!row || !this.messageIdByRowId.has(row.rowId)) return [];
    return [
      {
        op: "row.upserted",
        row: {
          ...row,
          state: "complete",
          actions: { ...row.actions, canFork: true },
        },
      },
    ];
  }

  private isRunning(): boolean {
    const phase = this.snapshot.control.phase;
    return phase === "running" || phase === "prewarming";
  }

  private isMirroredSubagentToolEvent(event: SessionEvent): boolean {
    const payload = event.payload as unknown as Record<string, unknown>;
    // Bug cause: the child tool lifecycle mirrors to the parent runtime, but it is not a tool fact of the parent session.
    // V4 used to treat the mirror as an ordinary ToolCallRow, so the main timeline showed the child Read/Bash,
    // and the replayable snapshot carried the dirty row too. The full tool history should only materialize from the child topic.
    return payload.source === "subagent";
  }

  private openAssistantSegments(): Partial<
    Record<"text" | "reasoning", CanonicalOpenSegmentIdentity>
  > {
    const segments: Partial<Record<"text" | "reasoning", CanonicalOpenSegmentIdentity>> = {};
    const text = this.openSegmentIdentity(this.streamingTextRowId);
    const reasoning = this.openSegmentIdentity(this.streamingReasoningRowId);
    if (text) segments.text = text;
    if (reasoning) segments.reasoning = reasoning;
    return segments;
  }

  private openSegmentIdentity(rowId: number | null): CanonicalOpenSegmentIdentity | null {
    if (rowId === null) return null;
    const entityId = this.entityIdByRowId.get(rowId);
    if (!entityId) return null;
    return {
      entityId,
      transcriptMessageId: this.messageIdByRowId.get(rowId) ?? null,
    };
  }

  private rowBase(event: SessionEvent, turnId: string, entityId = String(event.id)) {
    const rowId = this.nextRowId++;
    this.entityIdByRowId.set(rowId, entityId);
    return {
      rowId,
      turnId,
      entityId,
      productTurnId: turnId,
      visibility: "visible" as const,
      createdAt: this.ms(event),
      createdAtSeq: event.sequenceNumber,
    };
  }

  private turnIdOf(event: SessionEvent): string {
    const runtimeTurnId = String(event.turnId ?? this.currentTurnId ?? "turn-unknown");
    // After a queue drain cuts the turn, later event rows of the same runtimeTurn file into the latest productTurn.
    return this.productTurnIdByRuntimeTurnId.get(runtimeTurnId) ?? runtimeTurnId;
  }

  private ms(event: SessionEvent): number {
    return event.timestamp.getTime();
  }

  private findRow(rowId: number): ConversationRow | undefined {
    const index = this.rowIndexById.get(rowId);
    return index === undefined ? undefined : this.snapshot.rows.window[index];
  }

  private updateRowIndexAfterImmutableApply(
    previousRowsLength: number,
    deltas: readonly ConversationDelta[],
  ): void {
    if (deltas.some((delta) => delta.op === "row.removed")) {
      // Rebuilt indexes use TransactionalMap directly: later atomic events share it, instead of falling back to a plain Map and copying again.
      this.rowIndexById = new TransactionalMap<number, number>(
        this.snapshot.rows.window.map((row, index) => [row.rowId, index]),
      );
      return;
    }
    let nextIndex = previousRowsLength;
    for (const delta of deltas) {
      if (delta.op !== "row.appended") continue;
      this.rowIndexById.set(delta.row.rowId, nextIndex);
      nextIndex += 1;
    }
  }

  private findToolRow(toolCallId: string): ToolCallRow | undefined {
    const rowId = this.toolRowIdByCallId.get(toolCallId);
    if (rowId === undefined) return undefined;
    const row = this.findRow(rowId);
    return row?.kind === "toolCall" ? row : undefined;
  }

  private findSubagentRow(agentId: string): SubagentRow | undefined {
    const rowId = this.subagentRowIdByAgentId.get(agentId);
    if (rowId === undefined) return undefined;
    const row = this.findRow(rowId);
    return row?.kind === "subagent" ? row : undefined;
  }

  private findSubagentLifecycleRow(
    agentId: string,
    payload: Record<string, unknown>,
    event: SessionEvent,
  ): SubagentRow | undefined {
    const exact = this.findSubagentRow(agentId);
    if (exact) return exact;

    const parentToolCallId = this.stringPayload(payload, "parentToolCallId");
    if (!parentToolCallId) return undefined;
    const turnId = this.turnIdOf(event);
    // Late-subscription hydration cannot recover the real agentId from the text tool output of a background Agent,
    // so it first synthesizes a SubagentRow with toolCallId. The later live lifecycle carries the real agentId,
    // and the old logic would append a second row, the UI letting the synthesized row without childSessionId preempt the pairing. The parent tool call
    // is a stable unique identity within the same turn; here the real event merges back into the synthesized row and backfills childSessionId.
    return this.snapshot.rows.window.find(
      (row): row is SubagentRow =>
        row.kind === "subagent" &&
        row.turnId === turnId &&
        row.parentToolCallId === parentToolCallId,
    );
  }

  private subagentAgentId(payload: Record<string, unknown>, event: SessionEvent): string {
    return (
      this.stringPayload(payload, "agentId") ??
      this.stringPayload(payload, "childSessionId") ??
      this.stringPayload(payload, "parentToolCallId") ??
      `subagent-${event.sequenceNumber}`
    );
  }

  private stringPayload(payload: Record<string, unknown>, key: string): string | undefined {
    const value = payload[key];
    return typeof value === "string" && value.length > 0 ? value : undefined;
  }

  private mapSubagentStatus(status: string | undefined): SubagentRow["status"] {
    switch (status) {
      case "completed":
      case "success":
        return "success";
      case "cancelled":
      case "stopped":
        return "cancelled";
      default:
        return "failed";
    }
  }
}

function isAskUserQuestionToolName(value: string | undefined): boolean {
  return value === "AskUserQuestion";
}

/**
 * Narrows the core tool display into the few kinds the v4 protocol can carry.
 *
 * This whitelist used to be an inline judgment written separately at every projection site; when the
 * create_workflow display was introduced, one copy was missed, so the live projection dropped the whole graph while the hydration path did not filter,
 * and the desktop only saw it after a reload. Converged into one predicate, all projection sites share the same list.
 */
function toProtocolToolCallDisplay(
  display: ToolResultDisplayPayload | undefined,
): ToolCallDisplay | undefined {
  if (!display) return undefined;
  switch (display.kind) {
    case "node_repl_images":
    case "task_output":
    case "respond_to_coordinator":
    case "mcp_tool":
    case "create_workflow":
    // The five display kinds of observation-class workflow tools - the shared toolCallDisplaySchema already added the
    // members in sync; only after passing here can the UI get the structured payload on row.display.
    case "get_workflow_run":
    case "list_workflow_runs":
    case "eval_workflow_snippet":
    case "saved_workflow_list":
    case "list_models":
    // The resume card of ResumeWorkflowRun.
    case "resume_workflow_run":
      return display;
    default:
      return undefined;
  }
}

function stringifyToolInput(input: unknown): string {
  try {
    return JSON.stringify(input ?? {}) ?? "{}";
  } catch {
    return "{}";
  }
}

function isExitPlanModeToolName(value: string | undefined): boolean {
  return value === "ExitPlanMode";
}

function createExitPlanModeApprovalQuestion(reason: string): UserInputQuestionPayload {
  return {
    question: reason,
    header: "Plan",
    options: [
      {
        value: "approve",
        label: "Approve",
        description: "Exit plan mode and start implementation.",
      },
    ],
  };
}

function readAskUserQuestionPayloadQuestions(input: unknown): UserInputQuestionPayload[] {
  const rawQuestions = readRawAskUserQuestions(input);
  return rawQuestions
    .map(normalizeAskUserQuestionPayloadQuestion)
    .filter((question): question is UserInputQuestionPayload => question !== null);
}

function readRawAskUserQuestions(input: unknown): unknown[] {
  if (!isPlainRecord(input)) {
    return [];
  }
  if (Array.isArray(input.questions)) {
    return input.questions;
  }
  return typeof input.question === "string" && Array.isArray(input.options) ? [input] : [];
}

function normalizeAskUserQuestionPayloadQuestion(value: unknown): UserInputQuestionPayload | null {
  if (!isPlainRecord(value)) {
    return null;
  }
  const question = nonEmptyString(value.question);
  const header = nonEmptyString(value.header) ?? question;
  const rawOptions = Array.isArray(value.options) ? value.options : [];
  const options = rawOptions
    .map(normalizeAskUserQuestionPayloadOption)
    .filter((option): option is UserInputQuestionPayload["options"][number] => option !== null);
  if (!question || !header || options.length === 0) {
    return null;
  }
  return {
    question,
    header,
    options,
    ...(value.multiSelect === true ? { multiSelect: true } : {}),
  };
}

function normalizeAskUserQuestionPayloadOption(
  value: unknown,
): UserInputQuestionPayload["options"][number] | null {
  if (!isPlainRecord(value)) {
    return null;
  }
  const label = nonEmptyString(value.label) ?? nonEmptyString(value.value);
  const optionValue = nonEmptyString(value.value) ?? label;
  if (!label || !optionValue) {
    return null;
  }
  return {
    value: optionValue,
    label,
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    ...(typeof value.preview === "string" ? { preview: value.preview } : {}),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
