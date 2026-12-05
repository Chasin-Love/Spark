import type { ToolSearchDelivery } from "@spark/contracts";
import { OFF_PEAK_EXECUTION_TOOL_DENYLIST } from "@spark/shared";
import type {
  CompactPhase,
  CompactReason,
  MessageId,
  ModelStreamRecoveryStatus,
  Model,
  ModelSelection,
  OutputStylePromptConfig,
  SessionEvent,
  TraceContext,
  TraceId,
  TurnId,
} from "../deps.js";
import type { ActiveTurnSteeringState } from "../types.js";
import type { ModelToolContract, SubagentRunOptions } from "@spark/contracts";
import type { DrainedPendingInputDiagnostics, ModelExecutionContext } from "../types.js";
import type { TurnMachineImpl } from "../deps.js";
import type { RuntimeAttachmentEntry, RuntimeMessageEntry } from "../../agent/message-history.js";
import type { InputAttachmentCollectionReason } from "../helpers/total-tokens-budget.js";

export type PendingStreamRecoveryRequest = ModelStreamRecoveryStatus;

export const RAPID_REFILL_TOOL_TURN_THRESHOLD = 3;
export const MAX_CONSECUTIVE_RAPID_REFILLS = 3;
export const AUTOMATION_MUTATION_TOOL_NAMES = ["CronCreate", "CronUpdate", "CronDelete"] as const;
/** The execution-turn self-pause tool; visible only when the loop carries the Host-admission-injected automationId; not part of the mutation list.*/
export const AUTOMATION_SELF_PAUSE_TOOL_NAME = "CronPauseSelf";
const AUTOMATION_QUERY_ID_PREFIX = "automation-";
/**
 * Tools hidden from off-peak dispatch turns; OffPeakList stays read-only.
 * - OffPeakCreate: keeps an off-peak task from recursively spawning itself and scheduling forever.
 * - Workflow and dynamic execution entries: the standalone workflow runner is not yet in the off-peak ticket lifecycle.
 *
 * A standalone constant, never merged into AUTOMATION_MUTATION_TOOL_NAMES - the cron automation turn explicitly allows
 * OffPeakCreate (scheduled spawning of off-peak tasks), and mixing it in would make the automation turn wrongly deny.
 */
export const OFF_PEAK_MUTATION_TOOL_NAMES = OFF_PEAK_EXECUTION_TOOL_DENYLIST;
// An off-peak dispatch init-segment traceId has no fixed prefix; only the resume segment is `${offPeakTaskId}:resume:*`
// (starting with offpeak-); the prefix is only a resume fallback signal, and the primary signal must be the explicit offPeakTaskId.
const OFF_PEAK_QUERY_ID_PREFIX = "offpeak-";

export interface CompactLoopTracking {
  consecutiveRapidRefills: number;
  toolTurnsSinceCompact: number;
}

export interface RapidRefillDecision {
  consecutiveRapidRefills: number;
  shouldBlock: boolean;
  toolTurnsSinceCompact: number;
}

export type CompactAttemptOutcome = "skipped" | "compacted" | "failed";

export type AutoCompactOutcome = CompactAttemptOutcome | "rapid_refill_blocked";

export interface AutoCompactLoopContext {
  getAgentListingTools?: () => readonly { name: string }[];
  compactReason: CompactReason;
  modelStepIndex: number;
  phase: CompactPhase;
  rapidRefill: RapidRefillDecision;
  model: Model;
  turnRequestState: TurnRequestState;
  getContinuationTools?: () => readonly ModelToolContract[];
}

export interface ReactiveCompactLoopContext {
  agentListingTools?: readonly { name: string }[];
  activeEntries?: readonly RuntimeMessageEntry[];
  modelStepIndex: number;
  model: Model;
  rapidRefillCount: number;
  turnRequestState: TurnRequestState;
  getContinuationTools?: () => readonly ModelToolContract[];
}

export interface TurnRequestState {
  /** A candidate for this request; it becomes a history fact only when a valid assistant commits.*/
  toolSearchDelivery?: ToolSearchDelivery;
  entries: readonly RuntimeMessageEntry[];
  outputTokenContinuationCount: number;
}

export interface RegularTurnLoopState {
  offPeakExecutionId?: string;
  activeTurn?: ActiveTurnSteeringState;
  /** This turn's automation identity, passed explicitly by Host admission; cannot be inferred from persisted task metadata.*/
  automationId?: string;
  /** This turn's off-peak task identity, passed explicitly by Host admission; mutually exclusive with automationId; not inferred from persisted meta.*/
  offPeakTaskId?: string;
  /** After CronCreate hits the global cap, this user turn switches permanently to plain-text replies, and the model may not resume on its own.*/
  automationCreateLimitReached?: boolean;
  anomalyWarningsInjected: number;
  /** Whether this turn has consumed a background-result notification sourced from a subagent.*/
  backgroundSubagentResultConsumed: boolean;
  /** Whether this turn has consumed a background notification sourced from a workflow (dynamic-workflow run).*/
  workflowResultConsumed: boolean;
  compactTracking?: CompactLoopTracking;
  currentUserMessageId: MessageId;
  drainedSteerForNextRequest?: DrainedPendingInputDiagnostics;
  events: SessionEvent[];
  input: string;
  inputId?: string;
  modelResponse: string;
  /** The callable model fixed for this turn; config changes affect only Loops created later.*/
  model: Model;
  /** execution means the current Active Model cannot be rewritten by a guide in the same loop.*/
  modelSelectionScope?: "execution";
  /** This turn's degradation declaration for executing Selection; cleared once hit, and the model fallen back to is not degraded twice.*/
  selectionFallback?: ModelExecutionContext["selectionFallback"];
  /** A request-phase failure hit the fallback declaration with no fallback target available; TurnError attribution is published from this, and the Renderer voids the matching card.*/
  highspeedFallbackUnavailable?: boolean;
  /** The startup snapshot used only for accelerator-card expiry fallback; not used for off-peak ticket swaps.*/
  highspeedFallbackSelection?: ModelSelection;
  /** Core Server's foreground child Selection override; takes priority over profile and parent-model inheritance.*/
  subagentModelOverride?: SubagentRunOptions["modelOverride"];
  modelStepCount: number;
  /** The number of assistant/compact products the current query has successfully written into the provider-visible persisted history.*/
  historyRoundCount: number;
  completedRealToolResultBatch: boolean;
  /**
   * Record the reason when the next loop iteration should prepare the MCP snapshot and input attachments: turn start, after a complete tool batch, a guide following a text reply.
   * The reason is the only source: MCP snapshot refresh and notification take-out check whether it is true, and total_tokens_reminder decides from it whether to remind and restart the count.
   */
  normalInputPreparationPending: InputAttachmentCollectionReason | false;
  pluginReferenceInput?: string;
  /** This turn's UserPromptSubmit context, written at the end of the input-attachment batch on the first input-attachment collection.*/
  userPromptHookContext?: RuntimeAttachmentEntry;
  /** This turn was stopped while the tool batch was settling; the interruption marker uses the tool phase's wording.*/
  interruptedDuringToolBatch?: boolean;
  reactiveCompactAttemptedInCurrentModelStep: boolean;
  repeatedToolCallSignature?: string;
  repeatedToolCallStreakCount: number;
  pendingStreamRecoveryRequest?: PendingStreamRecoveryRequest;
  stopHookContinuationCount: number;
  /** The raw transcript start of the final successful product turn; assigned only when it is certain there will be no more continue.*/
  stableProductStartMessageId?: MessageId;
  /** The final successful assistant boundary; appears paired with stableProductStartMessageId.*/
  stableBoundaryAssistantMessageId?: MessageId;
  streamRecoveryRetryCount: number;
  tokenCount: number;
  toolCallCount: number;
  /** The current Turn's provider-local history; released directly when the Turn ends.*/
  turnRequestState: TurnRequestState;
  /** Tool names the current turn does not expose to the provider; the registry still keeps them for defense-in-depth checks at the execution boundary.*/
  pluginDiscoveryUi?: boolean;
  toolDisallowlist?: readonly string[];
  traceId: TraceId;
  turnAbortSignal: AbortSignal;
  turnId: TurnId;
  turnMachine: TurnMachineImpl;
  /** The provider-visible output style captured by the current Turn; does not indicate an explicit subagent model override.*/
  turnOutputStyle?: OutputStylePromptConfig;
  turnTraceContext: TraceContext;
  userMessageId: MessageId;
}

export function isAutomationMutationRestrictedTurn(state: RegularTurnLoopState): boolean {
  if (state.automationId?.trim()) return true;
  if (state.turnTraceContext.queryId?.trim().startsWith(AUTOMATION_QUERY_ID_PREFIX)) return true;

  const disallowedTools = new Set(state.toolDisallowlist ?? []);
  // active/busy automation input merges the turn-scoped denylist into the current loop; even when the original
  // automationId is no longer the loop's first input, the same fact must keep reaching the handler execution boundary.
  return AUTOMATION_MUTATION_TOOL_NAMES.every((toolName) => disallowedTools.has(toolName));
}

/**
 * Whether this turn is an off-peak auto-dispatch turn (needs to deny OffPeakCreate). The triple signal is
 * isomorphic to isAutomationMutationRestrictedTurn: the explicit offPeakTaskId is the primary signal;
 * the resume-segment traceId prefix and the turn denylist are defense-in-depth fallbacks.
 */
export function isOffPeakCreateRestrictedTurn(state: RegularTurnLoopState): boolean {
  if (state.offPeakTaskId?.trim()) return true;
  if (state.turnTraceContext.queryId?.trim().startsWith(OFF_PEAK_QUERY_ID_PREFIX)) return true;

  // The fallback recognizes only the OffPeakCreate sentinel: an old host's dispatched denylist may not yet carry newly added tools.
  const disallowedTools = new Set(state.toolDisallowlist ?? []);
  return disallowedTools.has(OFF_PEAK_MUTATION_TOOL_NAMES[0]);
}

export function evaluateRapidRefill(
  tracking: CompactLoopTracking | undefined,
): RapidRefillDecision {
  const toolTurnsSinceCompact = tracking?.toolTurnsSinceCompact ?? 0;
  const consecutiveRapidRefills =
    tracking && toolTurnsSinceCompact < RAPID_REFILL_TOOL_TURN_THRESHOLD
      ? tracking.consecutiveRapidRefills + 1
      : 0;

  return {
    consecutiveRapidRefills,
    shouldBlock: consecutiveRapidRefills >= MAX_CONSECUTIVE_RAPID_REFILLS,
    toolTurnsSinceCompact,
  };
}

export function recordCompactSuccess(
  state: RegularTurnLoopState,
  decision: RapidRefillDecision,
): void {
  state.compactTracking = {
    consecutiveRapidRefills: decision.consecutiveRapidRefills,
    toolTurnsSinceCompact: 0,
  };
}

export function recordCompletedToolBatch(state: RegularTurnLoopState): void {
  state.normalInputPreparationPending = "tool_batch";
  // The old guard lived for the whole user turn and stayed used after a complete tool batch ended, so a later real overflow could not reactive-compact again.
  state.reactiveCompactAttemptedInCurrentModelStep = false;
  if (state.compactTracking) {
    state.compactTracking.toolTurnsSinceCompact += 1;
  }
}

export function recordModelHistoryRound(state: RegularTurnLoopState): void {
  // toolCallCount expands parallel tools by count and cannot express the turns the model actually wrote into history.
  // The call site reuses the existing modelStepCount commit boundary, additionally accumulating history turns without changing loop-control semantics.
  state.historyRoundCount += 1;
}

export function recordCompactHistoryRound(state: RegularTurnLoopState): void {
  // The compact summary is its own provider-visible persisted history, but not an ordinary model step, so it is accumulated once separately.
  state.historyRoundCount += 1;
}
