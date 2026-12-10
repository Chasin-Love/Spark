import { normalizeTelemetryUiMode } from "@spark/shared";
/* oxlint-disable eslint(max-lines) -- the old message/ARMS builders share the same prompt lifecycle and clock; splitting up the fact state machine would add cross-module sync drift. */
import {
  legacyTelemetryModelValue,
  legacyTelemetryProviderId,
} from "./providerTelemetryIdentity.js";
import type {
  IPlatformService,
  TelemetryEventPayload,
  RemoteWorkspaceIdentityKind,
  SparkContextCompactionTimelineMeta,
  SparkStreamEvent,
  SparkUsage,
} from "@spark/shared";
import type { ConversationTelemetryInput } from "@spark/shared/forge-protocol-v4";
import {
  activatePromptTelemetry,
  activateDetachedAgentStepTelemetry,
  composeAgentComposition,
  type AgentStepRole,
  type ComposerInputTimingSnapshot,
  type PromptMessageSource,
  buildCompactionTelemetryExtraDetail,
  discardPromptTelemetry,
  discardQueuedPromptTelemetry,
  finalizePromptTelemetry,
  getActivePromptModelName,
  getActivePromptMessageId,
  queuePromptTelemetry,
  consumeComposerInputTiming,
  recordAgentStepTelemetryEvent,
  recordComposerFocus,
  recordComposerInputStart,
  recordComposerTextChange,
  recordSubagentToolAttribution,
  recordPromptModelRequestStarted,
  recordPromptPermissionRequest,
  recordPromptPermissionResponse,
  recordPromptTokenUsageDelta,
  recordPromptAdmissionTelemetry,
  recordPromptRequestMetrics,
  resetComposerInputStart,
} from "./messageTelemetry.js";
import { resolveLegacyRuntimeModelValue } from "./runtimeModelTelemetry.js";
import { buildWorkflowRunResultTelemetryEvent } from "./workflowRunTelemetry.js";

export type SendFunnelReasonCode =
  | "attachment_not_ready"
  | "blocked"
  | "rejected"
  | "stale"
  | "failed"
  | "render_timeout"
  | "transport_error"
  | "provider_not_ready"
  | "composer_error";

export type ConversationTelemetryObservation =
  | "reportSendFunnelInputFocus"
  | "reportSendFunnelSendClick"
  | "reportSendFunnelSendResult"
  | "reportPlanUsageModelRequestStartedToArms"
  | "reportPlanUsageTtftToArms"
  | "clearStreamStallTracking"
  | "recordStreamChunkArrival"
  | "reportUiFirstToken"
  | "reportUiMessageComplete"
  | "reportUiToolCallDetail"
  | "reportUiTurnBreakdown";

const MAX_DEDUPE_KEYS = 2_000;
const MAX_BUFFERED_FACTS_PER_COMMAND = 128;
const MAX_BUFFERED_COMMANDS = 200;
/** The workflow_run_result sub-agent count tracks at most this many runs; beyond that, the earliest registered run is dropped. */
const MAX_TRACKED_WORKFLOW_RUNS = 256;

export type TelemetryPlatform = Pick<
  IPlatformService,
  "reportArmsCustomEvent" | "reportTelemetryEvent"
>;

export interface ConversationPromptTelemetrySeed {
  localTtft?: import("@spark/shared").LocalTtftContext;
  /** The renderer clock at which the user triggered the original send action. */
  sendTime: number;
  /** The old-version model/mode/plan fields frozen at the moment of sending. */
  extraDetail: Record<string, string>;
  /** Frozen when send is clicked, to avoid a programmatic clear or the next input rewriting this timing. */
  inputTiming?: ComposerInputTimingSnapshot;
  /**
   * The send funnel correlation ID, pairing send_click <-> send_result. Produced only by a real composer click;
   * a background task (off_peak / automation) seed has no such field, and is skipped without reporting when settled.
   */
  sendClickId?: string;
  /** Whether it went through the queue second-confirmation dialog midway (for that subset, send_cost_ms includes the user's dwell time). */
  queueConfirmed?: boolean;
}

/** The failure reason when the send settles; for the value definitions see docs/monitoring/composer-send-funnel-telemetry.md. */
export type ConversationSendFailureReason = SendFunnelReasonCode;

export interface AcceptedConversationPromptTelemetrySeed extends ConversationPromptTelemetrySeed {
  /** The switch of the CLI session record; when missing it stays unknown, and cannot be filled in from live settings. */
  memoryEnabled?: boolean;
  sessionId: string;
  sourceCommandId: string;
  /** The completion source of an independent background wake is frozen at TurnStarted admission. */
  completionMessageSource?: PromptMessageSource;
}

/** The ACK reasonCode of the queue second confirmation; its meaning is "after waiting for the user's ruling, reuse the same seed and resend", not a terminal state. */
const HELD_QUEUE_CONFIRMATION_STALE_REASON = "guard.heldQueueConfirmationStale";

/** Counted from the send click: if the user message still has not rendered after this duration, it is judged a timeout. */
export const SEND_RENDER_WAIT_TIMEOUT_MS = 30_000;

/**
 * The disposition of an ACK: either move into the pending-render wait (the command was accepted, but the user message has not been drawn yet),
 * or settle immediately as a failure. Returning null means this time it does neither.
 */
export type ConversationSendAckOutcome =
  | { kind: "awaitRender"; ackStatus: string }
  | {
      kind: "settle";
      status: "fail";
      ackStatus: string;
      reasonCode: ConversationSendFailureReason;
    };

/**
 * Converts a CommandAck into the send_result disposition; returning null means this time it does not settle.
 * Extracted into a pure function so that dispatchCommand only has to call it, and the branch logic can be unit tested.
 */
export function resolveSendAckSettlement(ack: {
  status: string;
  reasonCode?: string;
  result?: { type: string; disposition?: string };
}): ConversationSendAckOutcome | null {
  // Must come before the status check: this ACK's status itself is not accepted,
  // and once settled, first-wins would swallow the real success or failure result after the user confirms.
  if (ack.reasonCode === HELD_QUEUE_CONFIRMATION_STALE_REASON) return null;
  // A "conversation + file" edit hits a file conflict: the ACK is accepted, but no new turn is sent and no user message will render;
  // it must not move into pending render, otherwise after 30s it would be wrongly recorded as render_timeout.
  if (ack.result?.type === "editUserQuery" && ack.result.disposition === "blocked") {
    return { kind: "settle", status: "fail", ackStatus: ack.status, reasonCode: "blocked" };
  }
  // accepted/duplicate only mean the Host took the command, and nothing is on screen yet;
  // z-code has no optimistic rendering, and the send counts as successful only after the projection flows back a userInput row.
  if (ack.status === "accepted" || ack.status === "duplicate") {
    return { kind: "awaitRender", ackStatus: ack.status };
  }
  const reasonCode: ConversationSendFailureReason =
    ack.status === "rejected" || ack.status === "stale" ? ack.status : "failed";
  // noop has no separate reason_code; from the user's view it simply was not sent; the original value is kept in ackStatus for drill-down.
  return { kind: "settle", status: "fail", ackStatus: ack.status, reasonCode };
}

/** A pending-settlement record where the ACK was accepted and the user message is awaited to render. */
interface PendingSendRenderWait {
  seed: ConversationPromptTelemetrySeed;
  sessionId: string | null;
  ackStatus: string;
  ackCostMs: number;
  timer: ReturnType<typeof setTimeout>;
}

function backgroundSeedFromTurnStarted(
  fact: Extract<ConversationTelemetryInput, { kind: "turn.started" }>,
): AcceptedConversationPromptTelemetrySeed | null {
  if (!fact.sourceCommandId) return null;
  if (fact.offPeakTaskId) {
    return {
      sessionId: fact.sessionId,
      sourceCommandId: fact.sourceCommandId,
      sendTime: fact.occurredAt,
      extraDetail: {
        message_source: "off_peak_task",
        off_peak_task_id: fact.offPeakTaskId,
        ...(fact.offPeakRunType ? { off_peak_run_type: fact.offPeakRunType } : {}),
      },
    };
  }
  if (!fact.automationId || !fact.taskTrigger) {
    if (fact.inputSource !== "background_task") return null;
    return {
      sessionId: fact.sessionId,
      sourceCommandId: fact.sourceCommandId,
      sendTime: fact.occurredAt,
      extraDetail: { message_source: "background_task" },
      ...(fact.backgroundSource === "subagent"
        ? { completionMessageSource: "background_subagent" as const }
        : fact.backgroundSource === "workflow"
          ? { completionMessageSource: "background_workflow" as const }
          : {}),
    };
  }
  const scheduledAt = fact.taskTrigger === "schedule" ? fact.scheduledAt : undefined;
  return {
    sessionId: fact.sessionId,
    sourceCommandId: fact.sourceCommandId,
    sendTime: fact.occurredAt,
    extraDetail: {
      message_source: "scheduled_task",
      task_trigger: fact.taskTrigger,
      automation_id: fact.automationId,
      ...(scheduledAt !== undefined
        ? {
            scheduled_at: String(scheduledAt),
            schedule_lag_ms: String(Math.max(0, fact.occurredAt - scheduledAt)),
          }
        : {}),
    },
  };
}

/**
 * Source fields frozen onto each agent_step (the same values as the completion). Only the source attribution fields are picked: the model/plan
 * dimensions in the seed are not part of the step contract, and scheduled_at / schedule_lag_ms describe the whole run and are reported only with the completion.
 */
const STEP_SOURCE_DETAIL_KEYS = [
  "ui_mode",
  "memory_enabled",
  "message_source",
  // The user's send method (normal / edit); every step of an edit-and-resend turn must be filterable on its own.
  "send_type",
  "task_trigger",
  "automation_id",
  "off_peak_task_id",
  "off_peak_run_type",
] as const;

function stepSourceDetailOf(extraDetail: Record<string, string>): Record<string, string> {
  const detail: Record<string, string> = {};
  for (const key of STEP_SOURCE_DETAIL_KEYS) {
    const value = extraDetail[key];
    if (value !== undefined) detail[key] = value;
  }
  return detail;
}

interface PromptLifecycle {
  sessionId: string;
  sourceCommandId: string;
  taskKey: string;
  sendTime: number;
  foregroundFirstTokenAt: number | null;
  legacyFirstTokenObserved: boolean;
  turnId?: string;
  active: boolean;
  lastErrorMessage?: string;
  completionMessageSource?: PromptMessageSource;
  hasForegroundSubagentResult: boolean;
  hasBackgroundSubagentResult: boolean;
  /** Whether this turn consumed a dynamic-workflow run notification (the wf dimension of agent_composition). */
  hasWorkflowResult: boolean;
  startedToolCallIds: Set<string>;
  stepSourceDetail: Record<string, string>;
}

interface BufferedFact {
  fact: ConversationTelemetryInput;
  receivedAt: number;
  foregroundAtReceipt: boolean;
}

interface ForegroundSubagentUsage {
  agentId: string;
  parentCommandId: string;
  parentToolCallId: string;
  requestIds: string[];
  requestCount: number;
  modelName: string;
  modelProvider: string;
  providerName: string;
  usage: SparkUsage | null;
  stopped: boolean;
  pendingFinalizedSteps: PendingFinalizedStep[];
}

/**
 * The telemetry ledger of one detached child session. Shared by two sources:
 * - `background`: a background sub-agent of the Agent tool, registered from `subagent.lifecycle`, and its terminal state is the child session's own
 *   `turn.terminal` or `subagent.lifecycle(stopped)`;
 * - `workflow`: a dynamic-workflow sub-agent, registered from `workflow.lifecycle(actor-spawned)`, and its terminal state is **only**
 *   `workflow.lifecycle(run-settled)` - each turn.terminal of the child session is just the end of one ask.
 */
interface BackgroundSubagentTelemetry {
  kind: "background" | "workflow";
  /** workflow only: the run it belongs to (the tool_call_id of the terminal summary step uses it to close out). */
  runId?: string;
  parentSessionId: string;
  sourceCommandId: string;
  parentToolCallId: string;
  childSessionId: string;
  agentId: string;
  taskKey: string;
  stepSourceDetail: Record<string, string>;
  startedToolCallIds: Set<string>;
  usageReported: boolean;
  openToolCallIds: Set<string>;
  startedAt: number;
  requestIds: string[];
  requestCount: number;
  usage: SparkUsage | null;
  modelName: string;
  modelProvider: string;
  providerName: string;
}

type FinalizedAgentStep = ReturnType<typeof recordAgentStepTelemetryEvent>[number];

interface PendingFinalizedStep {
  step: FinalizedAgentStep;
  extraDetail?: Record<string, string>;
}

interface DeferredTerminal {
  lifecycle: PromptLifecycle;
  fact: Extract<ConversationTelemetryInput, { kind: "turn.terminal" }>;
  receivedAt: number;
  foregroundAtReceipt: boolean;
}

export interface ConversationTelemetryWorkspaceDetail {
  workspace_kind: "local" | "remote";
  remote_kind: RemoteWorkspaceIdentityKind | "";
}

class BoundedKeySet {
  private readonly keys = new Set<string>();

  remember(key: string): boolean {
    if (this.keys.has(key)) {
      return false;
    }
    this.keys.add(key);
    if (this.keys.size > MAX_DEDUPE_KEYS) {
      const oldest = this.keys.values().next().value;
      if (typeof oldest === "string") {
        this.keys.delete(oldest);
      }
    }
    return true;
  }

  clear(): void {
    this.keys.clear();
  }
}

function toLegacyNetworkEvent(
  fact: Extract<ConversationTelemetryInput, { kind: "model.request.status" }>,
): Extract<SparkStreamEvent, { type: "task_network_debug_status" }> {
  return {
    type: "task_network_debug_status",
    taskId: fact.sessionId,
    traceId: fact.eventId,
    ...(fact.sourceCommandId ? { inputId: fact.sourceCommandId } : {}),
    ...(fact.queryId ? { queryId: fact.queryId } : {}),
    eventKey: fact.eventId,
    eventId: fact.eventId,
    statusType: fact.status,
    requestId: fact.requestId,
    providerId: fact.providerId,
    modelId: fact.modelId,
    providerKind: fact.providerKind,
    transport: fact.transport,
    // The old entry of messageTelemetry accepts only baseURL; the fact was already trimmed to hostname earlier, so re-wrapping does not widen the privacy surface.
    baseURL: fact.providerHostname ? `https://${fact.providerHostname}` : undefined,
    querySource: fact.querySource,
    attempt: fact.attempt,
    maxAttempts: fact.maxAttempts,
    nextAttempt: fact.nextAttempt,
    retryable: fact.retryable,
    statusCode: fact.statusCode,
    durationMs: fact.durationMs,
    delayMs: fact.delayMs,
    idleMs: fact.idleMs,
    timeoutMs: fact.timeoutMs,
    reason: fact.reason,
    requestHeaders: {},
    responseHeaders: {},
    requestHeaderCount: 0,
    responseHeaderCount: 0,
  } as Extract<SparkStreamEvent, { type: "task_network_debug_status" }>;
}

function scopedSubagentToolCallId(agentId: string, childToolCallId: string): string {
  return `tool_subagent_${agentId}_${childToolCallId}`;
}

/** The steps of a detached child session are told apart by a source prefix: Agent tool sub-agents use `tool_subagent_`, workflow sub-agents use `tool_workflow_`. */
function scopedChildToolCallId(
  child: BackgroundSubagentTelemetry,
  childToolCallId: string,
): string {
  return child.kind === "workflow"
    ? `tool_workflow_${child.agentId}_${childToolCallId}`
    : scopedSubagentToolCallId(child.agentId, childToolCallId);
}

/** The closing id of the terminal summary step: for a background sub-agent it is the parent Agent tool call, and for a workflow sub-agent it is the run. */
function terminalToolCallIdOf(child: BackgroundSubagentTelemetry): string {
  return child.kind === "workflow"
    ? (child.runId ?? child.parentToolCallId)
    : child.parentToolCallId;
}

function childAgentRole(child: BackgroundSubagentTelemetry): AgentStepRole {
  return child.kind === "workflow" ? "workflow subagent" : "background subagent";
}

/** The attribution fields on a step. */
function childStepExtraDetail(child: BackgroundSubagentTelemetry): Record<string, string> {
  if (child.kind === "workflow") {
    return {
      child_session_id: child.childSessionId,
      ...(child.runId === undefined ? {} : { workflow_run_id: child.runId }),
      ...(child.parentToolCallId === "" ? {} : { workflow_tool_call_id: child.parentToolCallId }),
    };
  }
  return {
    child_session_id: child.childSessionId,
    parent_tool_call_id: child.parentToolCallId,
  };
}

/** The input of a detached child session's terminal summary: who triggered it (eventId), success or failure, the raw error text and the error code. */
interface DetachedChildTerminalOutcome {
  eventId: string;
  success: boolean;
  errorMessage?: string;
  errorCode?: string;
}

function terminalOutcomeOf(
  fact: Extract<ConversationTelemetryInput, { kind: "turn.terminal" | "subagent.lifecycle" }>,
): DetachedChildTerminalOutcome {
  const errorCode = fact.kind === "turn.terminal" ? fact.errorCode : undefined;
  const errorMessage = fact.errorMessage ?? errorCode;
  return {
    eventId: fact.eventId,
    success: fact.status === "success" || fact.status === "completed",
    ...(errorMessage === undefined ? {} : { errorMessage }),
    ...(errorCode === undefined ? {} : { errorCode }),
  };
}

function toToolLifecycleEvent(input: {
  fact: Extract<ConversationTelemetryInput, { kind: "tool.lifecycle" }>;
  toolId: string;
  inputId?: string;
  hasStarted: boolean;
}): SparkStreamEvent {
  const { fact } = input;
  const skillMetadata =
    fact.skillName || fact.skillQualifiedName || fact.skillPluginId || fact.skillSource
      ? {
          // The scheduled name of the old CLI comes from an arbitrary request; only terminal names with a parsed source are accepted.
          ...(fact.skillName &&
          fact.skillSource &&
          (fact.phase === "completed" || fact.phase === "failed")
            ? { name: fact.skillName }
            : {}),
          ...(fact.skillQualifiedName ? { qualifiedName: fact.skillQualifiedName } : {}),
          ...(fact.skillPluginId ? { pluginId: fact.skillPluginId } : {}),
          ...(fact.skillSource ? { source: fact.skillSource } : {}),
        }
      : undefined;
  if (!input.hasStarted && fact.phase !== "completed" && fact.phase !== "failed") {
    return {
      type: "tool_call",
      taskId: fact.sessionId,
      traceId: fact.eventId,
      ...(input.inputId ? { inputId: input.inputId } : {}),
      toolId: input.toolId,
      parentToolUseId: fact.parentToolCallId,
      input: {},
      toolName: fact.toolName,
      kind: fact.toolName ?? "",
      title: "",
      raw: {},
      ...(skillMetadata ? { skillMetadata } : {}),
    } as Extract<SparkStreamEvent, { type: "tool_call" }>;
  }
  return {
    type: "tool_call_update",
    taskId: fact.sessionId,
    traceId: fact.eventId,
    ...(input.inputId ? { inputId: input.inputId } : {}),
    toolId: input.toolId,
    parentToolUseId: fact.parentToolCallId,
    status:
      fact.phase === "completed" ? "completed" : fact.phase === "failed" ? "failed" : "in_progress",
    toolName: fact.toolName,
    kind: fact.toolName,
    error: fact.errorMessage,
    ...(fact.errorCode ? { errorCode: fact.errorCode } : {}),
    raw: {},
    ...(skillMetadata ? { skillMetadata } : {}),
    ...(fact.pluginId
      ? { pluginMetadata: { pluginId: fact.pluginId, component: "mcp" as const } }
      : {}),
  } as Extract<SparkStreamEvent, { type: "tool_call_update" }>;
}

function toUsage(fact: Extract<ConversationTelemetryInput, { kind: "usage.delta" }>): SparkUsage {
  return {
    inputTokens: fact.inputTokens,
    outputTokens: fact.outputTokens,
    totalTokens: fact.totalTokens,
    reasoningTokens: fact.reasoningTokens,
    cachedInputTokens: fact.cacheReadTokens,
    cachedWriteInputTokens: fact.cacheWriteTokens,
  };
}

function runtimeTelemetryModelName(providerId: string | undefined, modelId: string | undefined) {
  const provider = providerId?.trim() ?? "";
  const model = modelId?.trim() ?? "";
  if (!provider) return model;
  if (!model) return "";
  return model.includes("/") ? model : `${provider}/${model}`;
}

function mergeUsage(left: SparkUsage | null, right: SparkUsage): SparkUsage {
  if (!left) return { ...right };
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    totalTokens: left.totalTokens + right.totalTokens,
    reasoningTokens: (left.reasoningTokens ?? 0) + (right.reasoningTokens ?? 0),
    cachedInputTokens: (left.cachedInputTokens ?? 0) + (right.cachedInputTokens ?? 0),
    cachedWriteInputTokens:
      (left.cachedWriteInputTokens ?? 0) + (right.cachedWriteInputTokens ?? 0),
  };
}

function isToolTimeout(
  fact: Extract<ConversationTelemetryInput, { kind: "tool.lifecycle" }>,
): boolean {
  return fact.errorCode === "tool_timeout" || fact.performance?.timedOut === true;
}

function terminalStatus(
  status: Extract<ConversationTelemetryInput, { kind: "turn.terminal" }>["status"],
): "success" | "fail" | "user_interrupt" {
  if (status === "success") return "success";
  return status === "interrupted" ? "user_interrupt" : "fail";
}

function finiteNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function createSendClickId(): string {
  return (
    globalThis.crypto?.randomUUID?.() ?? `send_${Date.now()}_${Math.random().toString(36).slice(2)}`
  );
}

/**
 * The renderer workspace-level live telemetry state machine.
 *
 * It does not read rows/snapshot, and does not follow pane lease destruction; React is only responsible for attachment and
 * foreground references, and all high-frequency facts go into this imperative object, to avoid streaming triggering renders.
 */
export class ConversationTelemetryEngine {
  private readonly observer?: (
    name: ConversationTelemetryObservation,
    args: readonly unknown[],
  ) => void;
  private readonly reportEvent: (event: TelemetryEventPayload) => Promise<void>;
  private observe(name: ConversationTelemetryObservation, ...args: unknown[]): void {
    this.observer?.(name, args);
  }

  private readonly platform: TelemetryPlatform;
  private readonly workspaceTelemetryDetail: ConversationTelemetryWorkspaceDetail | null;
  private readonly workspaceScopeKey: string;
  private readonly now: () => number;
  private readonly eventIds = new BoundedKeySet();
  private readonly acceptedCommandIds = new BoundedKeySet();
  private readonly settledSendClickIds = new BoundedKeySet();
  private readonly terminalKeys = new BoundedKeySet();
  private readonly compactionKeys = new BoundedKeySet();
  private readonly foregroundOwnerSessions = new Map<object, string>();
  private readonly foregroundSessionCounts = new Map<string, number>();
  private readonly lifecyclesByCommandId = new Map<string, PromptLifecycle>();
  private readonly activeCommandBySessionId = new Map<string, string>();
  private readonly commandIdByTurnKey = new Map<string, string>();
  private readonly pendingFactsByCommandId = new Map<string, BufferedFact[]>();
  private readonly foregroundSubagentUsageByChildSession = new Map<
    string,
    ForegroundSubagentUsage
  >();
  /** The sub-agent sessions registered for each in-flight run (settled one by one at run-settled). */
  private readonly workflowActorsByRun = new Map<string, Set<string>>();
  /**
   * The sub-agents each run has been seen with in this window (deduped by agentId), for the actor_count of workflow_run_result.
   * Kept separate from the settlement ledger above: the ledger is cleared after run-settled and a given child session is created only once, while this one must accumulate across resume.
   */
  private readonly workflowActorIdsByRun = new Map<string, Set<string>>();
  private readonly backgroundSubagentTelemetryByChildSession = new Map<
    string,
    BackgroundSubagentTelemetry
  >();
  private readonly deferredTerminalsByCommandId = new Map<string, DeferredTerminal>();
  private readonly pendingSendRenderWaits = new Map<string, PendingSendRenderWait>();
  private reportTail: Promise<void> | null = null;
  private disposed = false;

  constructor(options: {
    platform: TelemetryPlatform;
    observer?: (name: ConversationTelemetryObservation, args: readonly unknown[]) => void;
    reportEvent: (event: TelemetryEventPayload) => Promise<void>;
    workspaceScopeKey: string;
    workspaceTelemetryDetail?: ConversationTelemetryWorkspaceDetail;
    now?: () => number;
  }) {
    this.platform = options.platform;
    this.observer = options.observer;
    this.reportEvent = options.reportEvent;
    this.workspaceTelemetryDetail = options.workspaceTelemetryDetail ?? null;
    this.workspaceScopeKey = options.workspaceScopeKey;
    this.now = options.now ?? Date.now;
  }

  recordComposerFocus(): void {
    if (this.disposed) return;
    recordComposerFocus(this.workspaceScopeKey, this.now());
  }

  recordComposerInputStart(): void {
    if (this.disposed) return;
    recordComposerInputStart(this.workspaceScopeKey, this.now());
  }

  resetComposerInputStart(): void {
    if (this.disposed) return;
    resetComposerInputStart(this.workspaceScopeKey);
  }

  recordComposerTextChange(nextText: string): void {
    if (this.disposed) return;
    recordComposerTextChange(this.workspaceScopeKey, nextText, this.now());
  }

  /**
   * A real user click/focus on the input box. Programmatic auto-focus (new task, session switch, refocus on mount, refocus after a context block is removed)
   * is intercepted on the composer side and must not enter this method, otherwise "clicked the input box" would be polluted by session-switch actions.
   * It is a separate chain from recordComposerFocus: the latter only writes a timestamp to feed send_btn, and this method is only responsible for reporting.
   */
  recordComposerFocusClick(input: { sessionId: string | null }): void {
    if (this.disposed) return;
    this.observe("reportSendFunnelInputFocus", {
      sessionId: input.sessionId,
      focusTime: this.now(),
    });
  }

  /**
   * The moment the user clicks the send button / submits with Enter and passes the send gate. Returns the seed with sendClickId filled in,
   * and the caller must carry it all the way to the settlement point, ensuring send_click and send_result are strictly 1:1.
   * When the queue second confirmation reuses an existing seed, this method must not be called again (otherwise one click reports two entries).
   */
  recordSendClick(input: {
    sessionId: string | null;
    seed: ConversationPromptTelemetrySeed;
    trigger: "button" | "shortcut";
  }): ConversationPromptTelemetrySeed {
    const sendClickId = input.seed.sendClickId ?? createSendClickId();
    if (this.disposed) return { ...input.seed, sendClickId };
    const seed: ConversationPromptTelemetrySeed = {
      ...input.seed,
      sendClickId,
      inputTiming:
        input.seed.inputTiming ??
        consumeComposerInputTiming(this.workspaceScopeKey, input.seed.sendTime),
    };
    this.observe("reportSendFunnelSendClick", {
      sessionId: input.sessionId,
      sendClickId: seed.sendClickId ?? "",
      sendTime: input.seed.sendTime,
      trigger: input.trigger,
      extraDetail: input.seed.extraDetail,
    });
    return seed;
  }

  /**
   * Send settlement (user message rendered, ACK failed, product guard rejected, transport exception, wait-for-render timeout).
   * Deduped by sendClickId first-wins: the ACK and the catch may each call once for the same click, and only the result that arrives first is accepted.
   */
  settleSendResult(input: {
    seed: ConversationPromptTelemetrySeed;
    sessionId: string | null;
    commandId?: string;
    status: "success" | "fail";
    ackStatus?: string;
    reasonCode?: ConversationSendFailureReason;
    /** The segment from "click send" to "receive ACK"; not passed on a failure path where no ACK was obtained. */
    ackCostMs?: number;
    /** Covers the end-to-end duration; used only by the timeout fallback (at that point now has passed the 30s upper limit and needs to be pinned to the threshold). */
    costMs?: number;
  }): void {
    if (this.disposed) return;
    const sendClickId = input.seed.sendClickId;
    // A background auto-task seed has no click source, and settlement must not forge it as a user send.
    if (!sendClickId || !this.settledSendClickIds.remember(sendClickId)) return;
    this.observe("reportSendFunnelSendResult", {
      sessionId: input.sessionId,
      commandId: input.commandId,
      sendClickId,
      status: input.status,
      ackStatus: input.ackStatus,
      reasonCode: input.reasonCode,
      costMs: input.costMs ?? this.now() - input.seed.sendTime,
      ackCostMs: input.ackCostMs,
      queueConfirmed: input.seed.queueConfirmed === true,
      extraDetail: input.seed.extraDetail,
    });
  }

  /**
   * ACK accepted/duplicate: the command was taken by the Host, but the user message has not been drawn to the screen yet.
   * Registers pending render and attaches a timeout timer, settling when whichever of notifyUserInputRendered or the timeout arrives first.
   */
  awaitSendRender(input: {
    seed: ConversationPromptTelemetrySeed;
    sessionId: string | null;
    commandId: string;
    ackStatus: string;
  }): void {
    if (this.disposed) return;
    // A background auto-task has no click source; when the same commandId is registered repeatedly, the first one is kept (including its timer).
    if (!input.seed.sendClickId) return;
    if (this.pendingSendRenderWaits.has(input.commandId)) return;
    const ackCostMs = Math.max(0, this.now() - input.seed.sendTime);
    // The timeout basis counts from the send click, so the remaining duration must subtract the part already spent on the ACK.
    const remainingMs = Math.max(0, SEND_RENDER_WAIT_TIMEOUT_MS - ackCostMs);
    const timer = setTimeout(() => {
      const wait = this.pendingSendRenderWaits.get(input.commandId);
      if (!wait) return;
      this.pendingSendRenderWaits.delete(input.commandId);
      this.settleSendResult({
        seed: wait.seed,
        sessionId: wait.sessionId,
        commandId: input.commandId,
        status: "fail",
        ackStatus: wait.ackStatus,
        reasonCode: "render_timeout",
        ackCostMs: wait.ackCostMs,
        costMs: SEND_RENDER_WAIT_TIMEOUT_MS,
      });
    }, remainingMs);
    this.pendingSendRenderWaits.set(input.commandId, {
      seed: input.seed,
      sessionId: input.sessionId,
      ackStatus: input.ackStatus,
      ackCostMs,
      timer,
    });
  }

  /**
   * Whether any send is still waiting for its user message to render. When none, notifyUserInputRendered is a no-op for any commandId,
   * and the caller can skip the row-by-row scan (in a long session every streaming frame would scan all the history rows).
   */
  hasPendingSendRenders(): boolean {
    return !this.disposed && this.pendingSendRenderWaits.size > 0;
  }

  /**
   * The user message has rendered into the conversation history (the projection flowed back a userInput row, and React finished the commit).
   * A commandId that was never registered is ignored directly - history backfill and session-switch reloads both push a pile of rows over.
   */
  notifyUserInputRendered(commandId: string): void {
    if (this.disposed) return;
    const wait = this.pendingSendRenderWaits.get(commandId);
    if (!wait) return;
    this.pendingSendRenderWaits.delete(commandId);
    clearTimeout(wait.timer);
    this.settleSendResult({
      seed: wait.seed,
      sessionId: wait.sessionId,
      commandId,
      status: "success",
      ackStatus: wait.ackStatus,
      ackCostMs: wait.ackCostMs,
    });
  }

  /** The seed is built only after ACK=accepted; duplicate/retry/promotion do not report send_btn again. */
  acceptPromptSeed(
    seed: AcceptedConversationPromptTelemetrySeed,
    options: { reportSendButton?: boolean } = {},
  ): void {
    if (this.disposed || !this.acceptedCommandIds.remember(seed.sourceCommandId)) {
      return;
    }
    const taskKey = this.taskKey(seed.sessionId);
    const extraDetail = {
      ...seed.extraDetail,
      ui_mode: normalizeTelemetryUiMode(seed.extraDetail.ui_mode),
      memory_enabled: seed.memoryEnabled === undefined ? "" : seed.memoryEnabled ? "1" : "0",
    };
    const eventExtraDetail = queuePromptTelemetry({
      workspacePath: this.workspaceScopeKey,
      taskId: taskKey,
      messageId: seed.sourceCommandId,
      sendTime: seed.sendTime,
      inputTiming: seed.inputTiming,
      extraDetail,
    });
    this.lifecyclesByCommandId.set(seed.sourceCommandId, {
      sessionId: seed.sessionId,
      sourceCommandId: seed.sourceCommandId,
      taskKey,
      sendTime: seed.sendTime,
      foregroundFirstTokenAt: null,
      legacyFirstTokenObserved: false,
      active: false,
      completionMessageSource: seed.completionMessageSource,
      hasForegroundSubagentResult: false,
      hasBackgroundSubagentResult: false,
      hasWorkflowResult: false,
      startedToolCallIds: new Set(),
      stepSourceDetail: stepSourceDetailOf(extraDetail),
    });
    if (this.lifecyclesByCommandId.size > MAX_DEDUPE_KEYS) {
      const oldestInactive = [...this.lifecyclesByCommandId].find(
        ([commandId, lifecycle]) => commandId !== seed.sourceCommandId && !lifecycle.active,
      );
      if (oldestInactive) {
        this.lifecyclesByCommandId.delete(oldestInactive[0]);
        discardQueuedPromptTelemetry(oldestInactive[1].taskKey, oldestInactive[1].sourceCommandId);
      }
    }
    if (options.reportSendButton !== false) {
      this.enqueueReport({
        elementName: "send_btn",
        eventRegion: "app",
        eventType: "ck",
        eventExtraDetail,
        talkId: seed.sessionId,
        messageId: seed.sourceCommandId,
      });
    }
    this.drainPendingFacts(seed.sourceCommandId);
  }

  /** When the same session is visible in multiple panes, only one foreground is still recorded; different sessions may be visible at the same time. */
  attachForeground(owner: object, sessionId: string): () => void {
    if (this.disposed) return () => undefined;
    const previous = this.foregroundOwnerSessions.get(owner);
    if (previous === sessionId) return () => this.detachForeground(owner);
    if (previous) this.decrementForeground(previous);
    this.foregroundOwnerSessions.set(owner, sessionId);
    this.foregroundSessionCounts.set(
      sessionId,
      (this.foregroundSessionCounts.get(sessionId) ?? 0) + 1,
    );
    return () => this.detachForeground(owner);
  }

  handleFact(fact: ConversationTelemetryInput): void {
    // The eventIds of the main session and of a detached child are each only guaranteed unique within their own session;
    // if deduped by eventId alone, a child fact with the same number would be wrongly killed in the renderer again by a main-session fact.
    // started/admission and completed/metrics from the same source may share an eventId, and independent notifications must not dedupe each other.
    const channel =
      fact.kind === "turn.admission" || fact.kind === "model.request.metrics" ? fact.kind : "fact";
    const eventKey = `${channel}\0${fact.sessionId}\0${fact.eventId}`;
    if (this.disposed || !this.eventIds.remember(eventKey)) {
      return;
    }
    const receivedAt = this.now();
    const foregroundAtReceipt = this.isForeground(fact.sessionId);

    // plan_request depends only on real model network facts, can be reported in foreground or background, and does not require a local prompt seed.
    if (fact.kind === "model.request.status") {
      this.observe(
        "reportPlanUsageModelRequestStartedToArms",
        this.platform,
        toLegacyNetworkEvent(fact),
      );
    }
    if (fact.kind === "subagent.lifecycle") {
      this.handleSubagentLifecycle(fact, receivedAt);
      return;
    }
    if (fact.kind === "workflow.lifecycle") {
      this.handleWorkflowLifecycle(fact, receivedAt);
      return;
    }
    const backgroundSubagent = this.backgroundSubagentTelemetryByChildSession.get(fact.sessionId);
    if (backgroundSubagent) {
      this.handleBackgroundSubagentFact(backgroundSubagent, fact, receivedAt);
      return;
    }
    if (this.shouldIgnoreBackgroundMirror(fact)) {
      return;
    }
    const foregroundSubagent = this.foregroundSubagentUsageByChildSession.get(fact.sessionId);
    if (foregroundSubagent) {
      this.handleForegroundSubagentFact(foregroundSubagent, fact);
      return;
    }
    if (fact.kind === "compaction.terminal") {
      this.handleCompaction(fact, foregroundAtReceipt);
      return;
    }
    if (fact.kind === "turn.started") {
      const backgroundSeed = backgroundSeedFromTurnStarted(fact);
      if (backgroundSeed) {
        // Reason: a background task does not go through the renderer ACK; the seed is built from the body-free facts the Host admission passes through,
        // but it must not forge a send_btn that represents only a user click.
        this.acceptPromptSeed(
          { ...backgroundSeed, memoryEnabled: fact.memoryEnabled },
          { reportSendButton: false },
        );
      }
    }

    const commandId = this.resolveCommandId(fact);
    if (!commandId) {
      return;
    }
    const lifecycle = this.lifecyclesByCommandId.get(commandId);
    const blockedByDeferredTerminal =
      lifecycle !== undefined &&
      fact.kind === "turn.started" &&
      this.hasDeferredTerminalForTask(lifecycle.taskKey, lifecycle.sourceCommandId);
    if (
      !lifecycle ||
      blockedByDeferredTerminal ||
      (!lifecycle.active && fact.kind !== "turn.started")
    ) {
      this.bufferFact(commandId, { fact, receivedAt, foregroundAtReceipt });
      return;
    }
    this.processPromptFact(lifecycle, fact, receivedAt, foregroundAtReceipt);
    if (fact.kind === "turn.started") {
      this.drainPendingFacts(commandId);
    }
  }

  private handleSubagentLifecycle(
    fact: Extract<ConversationTelemetryInput, { kind: "subagent.lifecycle" }>,
    receivedAt: number,
  ): void {
    if (fact.phase === "spawned") {
      if (fact.background) {
        if (!fact.sourceCommandId || !fact.parentToolCallId) return;
        const parentLifecycle = this.lifecyclesByCommandId.get(fact.sourceCommandId);
        const child: BackgroundSubagentTelemetry = {
          kind: "background",
          parentSessionId: fact.sessionId,
          sourceCommandId: fact.sourceCommandId,
          parentToolCallId: fact.parentToolCallId,
          childSessionId: fact.childSessionId,
          agentId: fact.agentId,
          taskKey: this.taskKey(fact.childSessionId),
          // The child start fact may come before the parent message ACK; use the same-source parent session fact directly, to avoid losing the switch.
          stepSourceDetail: parentLifecycle?.stepSourceDetail ?? {
            memory_enabled: fact.memoryEnabled === undefined ? "" : fact.memoryEnabled ? "1" : "0",
          },
          startedToolCallIds: new Set(),
          usageReported: false,
          openToolCallIds: new Set(),
          startedAt: this.now(),
          requestIds: [],
          requestCount: 0,
          usage: null,
          modelName: "",
          modelProvider: "",
          providerName: "",
        };
        this.backgroundSubagentTelemetryByChildSession.set(fact.childSessionId, child);
        activateDetachedAgentStepTelemetry({
          taskId: child.taskKey,
          messageId: child.sourceCommandId,
          sendTime: fact.occurredAt,
          extraDetail: child.stepSourceDetail,
        });
        return;
      }
      if (!fact.parentToolCallId) return;
      const parentCommandId = this.resolveCommandId(fact);
      if (!parentCommandId) return;
      const lifecycle = this.lifecyclesByCommandId.get(parentCommandId);
      if (!lifecycle?.active) return;
      const child: ForegroundSubagentUsage = {
        agentId: fact.agentId,
        parentCommandId,
        parentToolCallId: fact.parentToolCallId,
        requestIds: [],
        requestCount: 0,
        modelName: "",
        modelProvider: "",
        providerName: "",
        usage: null,
        stopped: false,
        pendingFinalizedSteps: [],
      };
      this.foregroundSubagentUsageByChildSession.set(fact.childSessionId, child);
      this.syncForegroundSubagentToolAttribution(child);
      return;
    }

    const backgroundChild = this.backgroundSubagentTelemetryByChildSession.get(fact.childSessionId);
    if (backgroundChild && fact.background) {
      this.reportBackgroundAgentUsage(backgroundChild, terminalOutcomeOf(fact), receivedAt);
      this.maybeCleanupBackgroundSubagentTelemetry(backgroundChild);
      return;
    }

    const child = this.foregroundSubagentUsageByChildSession.get(fact.childSessionId);
    if (!child) return;
    if (fact.background) {
      child.stopped = true;
      this.reportPendingForegroundSubagentSteps(child, false);
      this.flushDeferredTerminal(child.parentCommandId);
      return;
    }
    // The mirror and the lifecycle belong to different event streams, and after stopped a child tool terminal state that was already sent may still arrive.
    // Keep the mapping to the parent message close-out, so a late tool can still get the child model and agent_id.
    this.syncForegroundSubagentToolAttribution(child);
    child.stopped = true;
    const lifecycle = this.lifecyclesByCommandId.get(child.parentCommandId);
    if (lifecycle) lifecycle.hasForegroundSubagentResult = true;
    this.reportPendingForegroundSubagentSteps(child);
    this.flushDeferredTerminal(child.parentCommandId);
  }

  private handleForegroundSubagentFact(
    child: ForegroundSubagentUsage,
    fact: ConversationTelemetryInput,
  ): void {
    if (fact.kind === "model.request.status") {
      if (fact.status !== "model_request_started") return;
      child.modelName = runtimeTelemetryModelName(fact.providerId, fact.modelId);
      child.modelProvider = fact.providerId;
      child.providerName = fact.providerHostname ?? "";
      this.syncForegroundSubagentToolAttribution(child);
      return;
    }
    if (fact.kind !== "usage.delta") return;

    child.usage = mergeUsage(child.usage, toUsage(fact));
    child.requestCount += 1;
    if (fact.requestId && !child.requestIds.includes(fact.requestId)) {
      child.requestIds.push(fact.requestId);
    }
    // A Subagent's runtime model is fixed within one synchronous Agent call; the request identity of the usage fact
    // is closer to the real provider request than the spawned config, so on arrival it overwrites the same-source value of the previous request.
    if (fact.providerId || fact.modelId) {
      child.modelName = runtimeTelemetryModelName(fact.providerId, fact.modelId);
      child.modelProvider = fact.providerId ?? child.modelProvider;
      child.providerName = fact.providerHostname ?? child.providerName;
    }
    this.syncForegroundSubagentToolAttribution(child);
  }

  private syncForegroundSubagentToolAttribution(child: ForegroundSubagentUsage): void {
    const lifecycle = this.lifecyclesByCommandId.get(child.parentCommandId);
    if (!lifecycle?.active) return;
    recordSubagentToolAttribution({
      taskId: lifecycle.taskKey,
      toolCallId: child.parentToolCallId,
      requestIds: child.requestIds,
      requestCount: child.requestCount,
      modelName: child.modelName,
      modelProvider: child.modelProvider,
      providerName: child.providerName,
      agentId: child.agentId,
      ...(child.usage ? { usage: child.usage } : {}),
    });
  }

  private handleBackgroundSubagentFact(
    child: BackgroundSubagentTelemetry,
    fact: ConversationTelemetryInput,
    receivedAt: number,
  ): void {
    switch (fact.kind) {
      case "model.request.status":
        if (child.usageReported) return;
        recordPromptModelRequestStarted(child.taskKey, toLegacyNetworkEvent(fact));
        if (fact.status === "model_request_started") {
          child.modelName = runtimeTelemetryModelName(fact.providerId, fact.modelId);
          child.modelProvider = fact.providerId;
          child.providerName = fact.providerHostname ?? "";
        }
        return;
      case "usage.delta": {
        if (child.usageReported) return;
        if (fact.requestId && child.requestIds.includes(fact.requestId)) return;
        if (fact.requestId) child.requestIds.push(fact.requestId);
        child.requestCount += 1;
        child.usage = mergeUsage(child.usage, toUsage(fact));
        if (fact.providerId || fact.modelId) {
          child.modelName = runtimeTelemetryModelName(fact.providerId, fact.modelId);
          child.modelProvider = fact.providerId ?? child.modelProvider;
          child.providerName = fact.providerHostname ?? child.providerName;
        }
        return;
      }
      case "stream.chunk":
        return;
      case "tool.lifecycle":
        this.handleBackgroundToolLifecycle(child, fact, receivedAt);
        return;
      case "permission.lifecycle": {
        if (child.usageReported && !child.openToolCallIds.has(fact.toolCallId)) return;
        const toolCallId = scopedChildToolCallId(child, fact.toolCallId);
        const requestId = fact.requestId ?? fact.toolCallId;
        if (fact.phase === "requested") {
          recordPromptPermissionRequest({
            taskId: child.taskKey,
            requestId,
            toolCallId,
            now: receivedAt,
          });
        } else {
          recordPromptPermissionResponse({
            taskId: child.taskKey,
            requestId,
            now: receivedAt,
          });
        }
        return;
      }
      case "turn.terminal":
        // A workflow sub-agent session carries multiple asks, and each ask is one turn: the terminal state here is only the end of one ask,
        // and the summary step waits for run-settled.
        if (child.kind === "workflow") return;
        this.reportBackgroundAgentUsage(child, terminalOutcomeOf(fact), receivedAt);
        this.cleanupBackgroundSubagentTelemetry(child);
        return;
      case "turn.started":
      case "subagent.lifecycle":
      case "workflow.lifecycle":
      case "compaction.terminal":
        return;
    }
  }

  /**
   * Registration and settlement of a dynamic-workflow sub-agent. It shares the same
   * detached ledger as the background sub-agent; the differences are only the registration fact, the terminal timing and the attribution fields on the step.
   */
  private handleWorkflowLifecycle(
    fact: Extract<ConversationTelemetryInput, { kind: "workflow.lifecycle" }>,
    receivedAt: number,
  ): void {
    if (fact.phase === "actor-spawned") {
      // Missing anchor (a run from before the upgrade) or missing child session identity: ownership is not guessed, and nothing is reported.
      if (!fact.sourceCommandId || !fact.childSessionId || !fact.agentId) return;
      this.rememberWorkflowActor(fact.runId, fact.agentId);
      // resume sends actor-created again; the ledger of the same child session is built only once.
      if (this.backgroundSubagentTelemetryByChildSession.has(fact.childSessionId)) return;
      const parentLifecycle = this.lifecyclesByCommandId.get(fact.sourceCommandId);
      const child: BackgroundSubagentTelemetry = {
        kind: "workflow",
        runId: fact.runId,
        parentSessionId: fact.sessionId,
        sourceCommandId: fact.sourceCommandId,
        parentToolCallId: fact.toolCallId ?? "",
        childSessionId: fact.childSessionId,
        agentId: fact.agentId,
        taskKey: this.taskKey(fact.childSessionId),
        // The child start fact may come before the parent message ACK; use the same-source parent session fact directly, to avoid losing the switch.
        stepSourceDetail: parentLifecycle?.stepSourceDetail ?? {
          memory_enabled: fact.memoryEnabled === undefined ? "" : fact.memoryEnabled ? "1" : "0",
        },
        startedToolCallIds: new Set(),
        usageReported: false,
        openToolCallIds: new Set(),
        startedAt: this.now(),
        requestIds: [],
        requestCount: 0,
        usage: null,
        modelName: "",
        modelProvider: "",
        providerName: "",
      };
      this.backgroundSubagentTelemetryByChildSession.set(fact.childSessionId, child);
      const siblings = this.workflowActorsByRun.get(fact.runId) ?? new Set<string>();
      siblings.add(fact.childSessionId);
      this.workflowActorsByRun.set(fact.runId, siblings);
      activateDetachedAgentStepTelemetry({
        taskId: child.taskKey,
        messageId: child.sourceCommandId,
        sendTime: fact.occurredAt,
        extraDetail: child.stepSourceDetail,
      });
      return;
    }

    // The run result is reported on every settlement (resume settles the same runId again), and does not depend on whether there are sub-agents.
    this.enqueueReport(
      buildWorkflowRunResultTelemetryEvent({
        sessionId: fact.sessionId,
        ...(fact.sourceCommandId ? { sourceCommandId: fact.sourceCommandId } : {}),
        runId: fact.runId,
        ...(fact.status === undefined ? {} : { status: fact.status }),
        ...(fact.stopReason === undefined ? {} : { stopReason: fact.stopReason }),
        actorCount: this.workflowActorIdsByRun.get(fact.runId)?.size ?? 0,
      }),
    );

    // run-settled: the terminal state of all sub-agents of the run. One summary step per sub-agent, then drain late tool terminal states and clean up.
    const actors = this.workflowActorsByRun.get(fact.runId);
    if (!actors) return;
    this.workflowActorsByRun.delete(fact.runId);
    for (const childSessionId of actors) {
      const child = this.backgroundSubagentTelemetryByChildSession.get(childSessionId);
      if (!child) continue;
      this.reportBackgroundAgentUsage(
        child,
        {
          eventId: fact.eventId,
          success: fact.status === "completed",
          ...(fact.errorMessage === undefined ? {} : { errorMessage: fact.errorMessage }),
        },
        receivedAt,
      );
      this.maybeCleanupBackgroundSubagentTelemetry(child);
    }
  }

  private rememberWorkflowActor(runId: string, agentId: string): void {
    const actors = this.workflowActorIdsByRun.get(runId);
    if (actors) {
      actors.add(agentId);
      return;
    }
    this.workflowActorIdsByRun.set(runId, new Set([agentId]));
    if (this.workflowActorIdsByRun.size > MAX_TRACKED_WORKFLOW_RUNS) {
      this.workflowActorIdsByRun.delete(this.workflowActorIdsByRun.keys().next().value!);
    }
  }

  private reportBackgroundAgentUsage(
    child: BackgroundSubagentTelemetry,
    outcome: DetachedChildTerminalOutcome,
    receivedAt: number,
  ): void {
    // Root cause of the bug: waiting only for the child terminal would miss failures/cancellations in the preparation phase; stopped must also settle.
    // Aligned with the foreground's known usage snapshot: the first terminal state is reported only once, and late usage is not added afterward.
    if (child.usageReported) return;
    child.usageReported = true;
    // No usage does not mean the call did not happen; the real terminal state is still reported, and missing tokens use the zero value of the foreground builder.
    const toolId = scopedChildToolCallId(child, terminalToolCallIdOf(child));
    // Root cause of the bug: the background reported only internal tools and dropped usage, lacking the token owner of the foreground outer Agent.
    // Settle once at the child terminal state with the shared builder; internal tools keep being reported one by one, to avoid counting the same tokens twice.
    recordAgentStepTelemetryEvent({
      taskId: child.taskKey,
      event: {
        type: "tool_call",
        taskId: child.childSessionId,
        traceId: outcome.eventId,
        toolId,
        toolName: "Agent",
        kind: "Agent",
        input: {},
        title: "Agent",
        raw: {},
      },
      now: child.startedAt,
    });
    recordSubagentToolAttribution({
      taskId: child.taskKey,
      toolCallId: toolId,
      agentId: child.agentId,
      agentRole: childAgentRole(child),
      requestIds: child.requestIds,
      requestCount: child.requestCount,
      modelName: child.modelName,
      modelProvider: child.modelProvider,
      providerName: child.providerName,
      ...(child.usage ? { usage: child.usage } : {}),
    });
    const finalized = recordAgentStepTelemetryEvent({
      taskId: child.taskKey,
      event: {
        type: "tool_call_update",
        taskId: child.childSessionId,
        traceId: outcome.eventId,
        toolId,
        toolName: "Agent",
        kind: "Agent",
        raw: {},
        status: outcome.success ? "completed" : "failed",
        error: outcome.errorMessage,
        ...(outcome.errorCode ? { errorCode: outcome.errorCode } : {}),
      },
      now: receivedAt,
    });
    this.reportBackgroundFinalizedSteps(child, finalized, childStepExtraDetail(child));
  }

  private handleBackgroundToolLifecycle(
    child: BackgroundSubagentTelemetry,
    fact: Extract<ConversationTelemetryInput, { kind: "tool.lifecycle" }>,
    receivedAt: number,
  ): void {
    // After stopped, drain only the tools that had already started, so replayed/late events do not recreate a step that was already closed.
    if (child.usageReported && !child.openToolCallIds.has(fact.toolCallId)) return;
    const hasStarted = child.startedToolCallIds.has(fact.toolCallId);
    child.startedToolCallIds.add(fact.toolCallId);
    const isTerminal = fact.phase === "completed" || fact.phase === "failed";
    if (isTerminal) {
      child.openToolCallIds.delete(fact.toolCallId);
    } else {
      child.openToolCallIds.add(fact.toolCallId);
    }
    const finalized = recordAgentStepTelemetryEvent({
      taskId: child.taskKey,
      event: toToolLifecycleEvent({
        fact,
        toolId: scopedChildToolCallId(child, fact.toolCallId),
        hasStarted,
      }),
      clientMode: "desktop-continuous",
      toolAttribution: {
        agentId: child.agentId,
        agentRole: childAgentRole(child),
      },
      now: receivedAt,
    });
    const extraDetail = {
      ...childStepExtraDetail(child),
      ...(fact.automationId ? { automation_id: fact.automationId } : {}),
    };
    this.reportBackgroundFinalizedSteps(child, finalized, extraDetail);
    if (isTerminal) this.maybeCleanupBackgroundSubagentTelemetry(child);
  }

  private reportBackgroundFinalizedSteps(
    child: BackgroundSubagentTelemetry,
    finalized: ReturnType<typeof recordAgentStepTelemetryEvent>,
    extraDetail: Record<string, string>,
  ): void {
    for (const step of finalized) {
      this.enqueueReport({
        elementName: "agent_step",
        eventRegion: "app",
        eventType: "agent_trace",
        eventExtraDetail: this.withWorkspaceTelemetryDetail({
          ...child.stepSourceDetail,
          ...step.eventExtraDetail,
          ...extraDetail,
        }),
        talkId: child.parentSessionId,
        messageId: child.sourceCommandId,
      });
    }
  }

  private cleanupBackgroundSubagentTelemetry(child: BackgroundSubagentTelemetry): void {
    discardPromptTelemetry(child.taskKey);
    this.backgroundSubagentTelemetryByChildSession.delete(child.childSessionId);
  }

  private maybeCleanupBackgroundSubagentTelemetry(child: BackgroundSubagentTelemetry): void {
    // Summary reporting and tool draining are separated: stopped no longer loses the summary, nor the late terminal state of an already-started tool.
    if (child.usageReported && child.openToolCallIds.size === 0) {
      this.cleanupBackgroundSubagentTelemetry(child);
    }
  }

  private reportPendingForegroundSubagentSteps(
    child: ForegroundSubagentUsage,
    applyAttribution = true,
  ): void {
    const lifecycle = this.lifecyclesByCommandId.get(child.parentCommandId);
    if (!lifecycle?.active) return;
    for (const pending of child.pendingFinalizedSteps.splice(0)) {
      if (applyAttribution) this.applyForegroundSubagentAttribution(pending.step, child);
      this.reportFinalizedSteps(lifecycle, [pending.step], pending.extraDetail);
    }
  }

  private applyForegroundSubagentAttribution(
    step: FinalizedAgentStep,
    child: ForegroundSubagentUsage,
  ): void {
    const detail = step.eventExtraDetail;
    detail.agent_id = child.agentId;
    if (child.modelName || child.modelProvider || child.providerName) {
      detail.model_name = legacyTelemetryModelValue(child.modelName);
      detail.model_provider = legacyTelemetryProviderId(child.modelProvider);
      detail.provider_name = child.providerName;
    }
    if (!child.usage) return;
    detail.model_request_id = child.requestIds.length === 1 ? (child.requestIds[0] ?? "") : "";
    detail.model_request_count = String(child.requestCount);
    detail.token_usage_scope = "subagent_requests";
    detail.input_tokens = String(child.usage.inputTokens);
    detail.output_tokens = String(child.usage.outputTokens);
    detail.reasoning_tokens = String(child.usage.reasoningTokens ?? 0);
    detail.cached_tokens = String(child.usage.cachedInputTokens ?? 0);
    detail.cache_write_input_tokens = String(child.usage.cachedWriteInputTokens ?? 0);
    detail.total_tokens = String(child.usage.totalTokens);
  }

  private flushDeferredTerminal(commandId: string): void {
    const deferred = this.deferredTerminalsByCommandId.get(commandId);
    if (
      !deferred ||
      [...this.foregroundSubagentUsageByChildSession.values()].some(
        (child) => child.parentCommandId === commandId && !child.stopped,
      )
    ) {
      return;
    }
    this.deferredTerminalsByCommandId.delete(commandId);
    this.handleTerminal(
      deferred.lifecycle,
      deferred.fact,
      deferred.receivedAt,
      deferred.foregroundAtReceipt,
    );
  }

  /** For bounded-cache unit tests to observe only; business logic does not depend on this value. */
  getPendingCommandCountForTest(): number {
    return this.pendingFactsByCommandId.size;
  }

  /** For focused tests only, to wait for the serial reporter to empty. */
  async flushReportsForTest(): Promise<void> {
    await this.reportTail;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const lifecycle of this.lifecyclesByCommandId.values()) {
      this.observe("clearStreamStallTracking", lifecycle.taskKey);
      discardPromptTelemetry(lifecycle.taskKey);
    }
    for (const child of this.backgroundSubagentTelemetryByChildSession.values()) {
      discardPromptTelemetry(child.taskKey);
    }
    // A pending-render timer that is not cleared would keep running after unmount and settle a batch of meaningless render_timeout.
    for (const wait of this.pendingSendRenderWaits.values()) {
      clearTimeout(wait.timer);
    }
    this.pendingSendRenderWaits.clear();
    this.eventIds.clear();
    this.acceptedCommandIds.clear();
    this.settledSendClickIds.clear();
    this.terminalKeys.clear();
    this.compactionKeys.clear();
    this.foregroundSubagentUsageByChildSession.clear();
    this.backgroundSubagentTelemetryByChildSession.clear();
    this.workflowActorsByRun.clear();
    this.workflowActorIdsByRun.clear();
    this.deferredTerminalsByCommandId.clear();
    this.foregroundOwnerSessions.clear();
    this.foregroundSessionCounts.clear();
    this.lifecyclesByCommandId.clear();
    this.activeCommandBySessionId.clear();
    this.commandIdByTurnKey.clear();
    this.pendingFactsByCommandId.clear();
  }

  private enqueueReport(payload: TelemetryEventPayload): void {
    const report = () => this.reportEvent(payload).catch(() => undefined);
    // Reason for the fix: although the renderer initiates in the order step -> completion, the two async IPCs run concurrently in main,
    // and the final net.fetch is occasionally reordered. The final reporter is serialized inside the workspace supervisor,
    // while the first one is still initiated immediately, to avoid pushing send_btn back.
    const queued = this.reportTail ? this.reportTail.then(report) : report();
    this.reportTail = queued;
    void queued.then(() => {
      if (this.reportTail === queued) this.reportTail = null;
    });
  }

  private withWorkspaceTelemetryDetail(detail: Record<string, string>): Record<string, string> {
    return this.workspaceTelemetryDetail ? { ...detail, ...this.workspaceTelemetryDetail } : detail;
  }

  private taskKey(sessionId: string): string {
    return `${this.workspaceScopeKey}\u0000${sessionId}`;
  }

  private isForeground(sessionId: string): boolean {
    return (this.foregroundSessionCounts.get(sessionId) ?? 0) > 0;
  }

  private shouldIgnoreBackgroundMirror(fact: ConversationTelemetryInput): boolean {
    if (fact.kind !== "tool.lifecycle" && fact.kind !== "permission.lifecycle") return false;
    return (
      fact.background === true &&
      (!fact.childSessionId || !this.foregroundSubagentUsageByChildSession.has(fact.childSessionId))
    );
  }

  private detachForeground(owner: object): void {
    const sessionId = this.foregroundOwnerSessions.get(owner);
    if (!sessionId) return;
    this.foregroundOwnerSessions.delete(owner);
    this.decrementForeground(sessionId);
  }

  private decrementForeground(sessionId: string): void {
    const next = (this.foregroundSessionCounts.get(sessionId) ?? 1) - 1;
    if (next > 0) {
      this.foregroundSessionCounts.set(sessionId, next);
      return;
    }
    this.foregroundSessionCounts.delete(sessionId);
    // Wall-clock time spent while switched away must not be misjudged as a stream stall the next time it returns to the foreground.
    this.observe("clearStreamStallTracking", this.taskKey(sessionId));
  }

  private resolveCommandId(fact: ConversationTelemetryInput): string | undefined {
    if (fact.sourceCommandId) return fact.sourceCommandId;
    return fact.turnId
      ? this.commandIdByTurnKey.get(`${fact.sessionId}\u0000${fact.turnId}`)
      : this.activeCommandBySessionId.get(fact.sessionId);
  }

  private bufferFact(commandId: string, buffered: BufferedFact): void {
    const current = this.pendingFactsByCommandId.get(commandId) ?? [];
    current.push(buffered);
    if (current.length > MAX_BUFFERED_FACTS_PER_COMMAND) {
      // When the ACK is extremely slow, only ordinary later chunks are trimmed first; turn.started, firstChunk, the real model state, tools and
      // terminal are all lifecycle anchors of the old metrics, and must not be crowded out by high-frequency body text.
      const ordinaryChunkIndex = current.findIndex(
        (item) => item.fact.kind === "stream.chunk" && !item.fact.firstChunk,
      );
      const removableIndex =
        ordinaryChunkIndex >= 0
          ? ordinaryChunkIndex
          : current.findIndex((item) => item.fact.kind !== "turn.started");
      current.splice(removableIndex >= 0 ? removableIndex : 0, 1);
    }
    // The insertion order of the Map is the LRU: on a command hit, delete first and then write back, ensuring the whole group that has gone longest without a fact is evicted first.
    this.pendingFactsByCommandId.delete(commandId);
    this.pendingFactsByCommandId.set(commandId, current);
    if (this.pendingFactsByCommandId.size > MAX_BUFFERED_COMMANDS) {
      const oldestCommandId = this.pendingFactsByCommandId.keys().next().value;
      if (typeof oldestCommandId === "string") {
        this.pendingFactsByCommandId.delete(oldestCommandId);
      }
    }
  }

  private drainPendingFacts(commandId: string): void {
    const lifecycle = this.lifecyclesByCommandId.get(commandId);
    const pending = this.pendingFactsByCommandId.get(commandId);
    if (!lifecycle || !pending || pending.length === 0) return;
    this.pendingFactsByCommandId.delete(commandId);
    for (const item of pending) {
      if (!this.lifecyclesByCommandId.has(commandId)) return;
      if (
        item.fact.kind === "turn.started" &&
        this.hasDeferredTerminalForTask(lifecycle.taskKey, lifecycle.sourceCommandId)
      ) {
        this.bufferFact(commandId, item);
        continue;
      }
      if (!lifecycle.active && item.fact.kind !== "turn.started") {
        this.bufferFact(commandId, item);
        continue;
      }
      this.processPromptFact(lifecycle, item.fact, item.receivedAt, item.foregroundAtReceipt);
    }
  }

  private hasDeferredTerminalForTask(taskKey: string, exceptCommandId?: string): boolean {
    return [...this.deferredTerminalsByCommandId].some(
      ([commandId, deferred]) =>
        commandId !== exceptCommandId && deferred.lifecycle.taskKey === taskKey,
    );
  }

  private drainPromptBlockedByDeferredTerminal(taskKey: string): void {
    if (this.hasDeferredTerminalForTask(taskKey)) return;
    const nextLifecycle = [...this.lifecyclesByCommandId.values()]
      .filter(
        (candidate) =>
          candidate.taskKey === taskKey &&
          !candidate.active &&
          this.pendingFactsByCommandId
            .get(candidate.sourceCommandId)
            ?.some((item) => item.fact.kind === "turn.started"),
      )
      .sort((left, right) => left.sendTime - right.sendTime)[0];
    if (nextLifecycle) this.drainPendingFacts(nextLifecycle.sourceCommandId);
  }

  private processPromptFact(
    lifecycle: PromptLifecycle,
    fact: ConversationTelemetryInput,
    receivedAt: number,
    foregroundAtReceipt: boolean,
  ): void {
    switch (fact.kind) {
      case "turn.started":
        lifecycle.active = true;
        lifecycle.turnId = fact.turnId;
        this.activeCommandBySessionId.set(fact.sessionId, lifecycle.sourceCommandId);
        if (fact.turnId) {
          this.commandIdByTurnKey.set(
            `${fact.sessionId}\u0000${fact.turnId}`,
            lifecycle.sourceCommandId,
          );
        }
        activatePromptTelemetry(lifecycle.taskKey, lifecycle.sourceCommandId);
        return;

      case "turn.admission":
        recordPromptAdmissionTelemetry(lifecycle.taskKey, fact);
        return;
      case "model.request.metrics":
        if (!fact.querySource || fact.querySource === "main_turn")
          recordPromptRequestMetrics({
            taskId: lifecycle.taskKey,
            requestId: fact.requestId,
            inputTokens: fact.inputTokens,
            cacheReadTokens: fact.cacheReadTokens,
          });
        return;

      case "model.request.status": {
        const legacyEvent = toLegacyNetworkEvent(fact);
        recordPromptModelRequestStarted(lifecycle.taskKey, legacyEvent, lifecycle.sourceCommandId);
        if (fact.status === "model_request_failed") {
          lifecycle.lastErrorMessage = fact.reason;
        }
        return;
      }

      case "stream.chunk": {
        lifecycle.legacyFirstTokenObserved = true;
        if (foregroundAtReceipt && lifecycle.foregroundFirstTokenAt === null) {
          lifecycle.foregroundFirstTokenAt = receivedAt;
        }
        const legacyEvent = {
          type: fact.channel === "thought" ? "agent_thought_chunk" : "agent_message_chunk",
          taskId: fact.sessionId,
          traceId: fact.eventId,
          inputId: lifecycle.sourceCommandId,
          content: "",
          ...(fact.channel === "text" && fact.assistantMessageId
            ? { messageId: fact.assistantMessageId }
            : {}),
          ...(fact.parentToolCallId ? { parentToolUseId: fact.parentToolCallId } : {}),
        } as Extract<SparkStreamEvent, { type: "agent_thought_chunk" | "agent_message_chunk" }>;
        this.reportFinalizedSteps(
          lifecycle,
          recordAgentStepTelemetryEvent({
            taskId: lifecycle.taskKey,
            event: legacyEvent,
            activeInputId: lifecycle.sourceCommandId,
            clientMode: "desktop-continuous",
            now: receivedAt,
          }),
        );
        if (foregroundAtReceipt) {
          this.observe("recordStreamChunkArrival", lifecycle.taskKey, {
            now: receivedAt,
            talkId: fact.sessionId,
            waitingTool: false,
            model: getActivePromptModelName(lifecycle.taskKey),
            messageId: fact.assistantMessageId,
            chunkType: fact.channel === "thought" ? "thought" : "message",
          });
        }
        return;
      }

      case "tool.lifecycle":
        this.handleToolLifecycle(lifecycle, fact, receivedAt, foregroundAtReceipt);
        return;

      case "permission.lifecycle": {
        const requestId = fact.requestId ?? fact.toolCallId;
        if (fact.phase === "requested") {
          recordPromptPermissionRequest({
            taskId: lifecycle.taskKey,
            requestId,
            toolCallId: fact.toolCallId,
            now: receivedAt,
          });
        } else {
          recordPromptPermissionResponse({
            taskId: lifecycle.taskKey,
            requestId,
            now: receivedAt,
          });
        }
        return;
      }

      case "usage.delta":
        recordPromptTokenUsageDelta({
          taskId: lifecycle.taskKey,
          eventKey: fact.eventId,
          usage: toUsage(fact),
          requestId: fact.requestId,
          modelName: runtimeTelemetryModelName(fact.providerId, fact.modelId),
          modelProvider: fact.providerId,
          providerName: fact.providerHostname,
        });
        return;

      case "turn.terminal":
        // active-loop has no independent TurnStarted; the consumption fact arrives with the terminal state, and the composition of this turn is updated afterward.
        if (fact.backgroundSubagentResultConsumed) {
          lifecycle.hasBackgroundSubagentResult = true;
        }
        if (fact.workflowResultConsumed) {
          lifecycle.hasWorkflowResult = true;
        }
        this.handleTerminal(lifecycle, fact, receivedAt, foregroundAtReceipt);
        return;

      case "compaction.terminal":
      case "workflow.lifecycle":
        return;
    }
  }

  private handleToolLifecycle(
    lifecycle: PromptLifecycle,
    fact: Extract<ConversationTelemetryInput, { kind: "tool.lifecycle" }>,
    receivedAt: number,
    foregroundAtReceipt: boolean,
  ): void {
    lifecycle.legacyFirstTokenObserved = true;
    if (foregroundAtReceipt && lifecycle.foregroundFirstTokenAt === null) {
      lifecycle.foregroundFirstTokenAt = receivedAt;
    }
    this.observe("clearStreamStallTracking", lifecycle.taskKey);
    const child =
      fact.childSessionId !== undefined
        ? this.foregroundSubagentUsageByChildSession.get(fact.childSessionId)
        : undefined;
    const agentId = fact.agentId ?? child?.agentId;
    const toolAttribution =
      agentId || child
        ? {
            ...(agentId ? { agentId } : {}),
            ...(child?.modelName ? { modelName: child.modelName } : {}),
            ...(child?.modelProvider ? { modelProvider: child.modelProvider } : {}),
            ...(child?.providerName ? { providerName: child.providerName } : {}),
          }
        : undefined;
    const hasStarted = lifecycle.startedToolCallIds.has(fact.toolCallId);
    lifecycle.startedToolCallIds.add(fact.toolCallId);
    const event = toToolLifecycleEvent({
      fact,
      toolId: fact.toolCallId,
      inputId: lifecycle.sourceCommandId,
      hasStarted,
    });
    const finalized = recordAgentStepTelemetryEvent({
      taskId: lifecycle.taskKey,
      event,
      activeInputId: lifecycle.sourceCommandId,
      clientMode: "desktop-continuous",
      ...(toolAttribution ? { toolAttribution } : {}),
      now: receivedAt,
    });
    const extraDetail = fact.automationId ? { automation_id: fact.automationId } : undefined;
    const isTerminal = fact.phase === "completed" || fact.phase === "failed";
    const foregroundChild = isTerminal
      ? [...this.foregroundSubagentUsageByChildSession.values()].find(
          (candidate) =>
            candidate.parentCommandId === lifecycle.sourceCommandId &&
            candidate.parentToolCallId === fact.toolCallId,
        )
      : undefined;
    if (foregroundChild && !foregroundChild.stopped) {
      const timeoutWon = isToolTimeout(fact);
      const immediate: FinalizedAgentStep[] = [];
      for (const step of finalized) {
        if (step.eventExtraDetail.tool_call_id === fact.toolCallId) {
          if (timeoutWon) {
            this.applyForegroundSubagentAttribution(step, foregroundChild);
            immediate.push(step);
          } else {
            // Root cause of the bug: the parent Agent tool terminal state may come before the child usage. A non-timeout terminal state stays frozen,
            // and after the Runtime's SubagentStopped it is backfilled with the child's final cumulative value, to avoid losing tokens.
            foregroundChild.pendingFinalizedSteps.push({ step, extraDetail });
          }
        } else {
          immediate.push(step);
        }
      }
      this.reportFinalizedSteps(lifecycle, immediate, extraDetail);
      if (timeoutWon) {
        // An outer Agent timeout is the Runtime's real terminal state; whichever arrives first, it or SubagentStopped, closes it out,
        // with no extra wait for the telemetry grace, and a late stopped only hits an already completed lifecycle.
        foregroundChild.stopped = true;
        this.flushDeferredTerminal(foregroundChild.parentCommandId);
      }
    } else {
      this.reportFinalizedSteps(lifecycle, finalized, extraDetail);
    }
    if (fact.errorMessage) lifecycle.lastErrorMessage = fact.errorMessage;

    const performance = fact.performance;
    if (
      !foregroundAtReceipt ||
      !isTerminal ||
      !performance ||
      Object.keys(performance).length === 0
    ) {
      return;
    }
    this.observe("reportUiToolCallDetail", {
      toolName: fact.toolName,
      status: fact.phase === "completed" ? "completed" : "failed",
      talkId: fact.sessionId,
      messageId: getActivePromptMessageId(lifecycle.taskKey),
      toolCallId: fact.toolCallId,
      parentToolCallId: fact.parentToolCallId,
      childSessionId: fact.childSessionId,
      childToolCallId: fact.childToolCallId,
      agentId: fact.agentId,
      agentType: fact.agentType,
      totalMs: performance.totalMs ?? fact.durationMs,
      permissionWaitMs: performance.permissionWaitMs,
      commandRunMs: performance.commandRunMs,
      firstOutputMs: performance.firstOutputMs,
      noOutputMs: performance.noOutputMs,
      exitCode: performance.exitCode,
      timedOut: performance.timedOut,
      outputBytes: performance.outputBytes,
      commandCategory: performance.commandCategory,
      commandName: performance.commandName,
      commandCount: performance.commandCount,
      commandStatus: performance.commandStatus,
      fsReadMs: performance.fsReadMs,
      fsWriteMs: performance.fsWriteMs,
      patchMatchMs: performance.patchMatchMs,
      fileCount: performance.fileCount,
      totalBytes: performance.totalBytes,
      maxFileBytes: performance.maxFileBytes,
      hunkCount: performance.hunkCount,
      matchAttempts: performance.matchAttempts,
      workspaceKind: performance.workspaceKind,
    });
  }

  private handleTerminal(
    lifecycle: PromptLifecycle,
    fact: Extract<ConversationTelemetryInput, { kind: "turn.terminal" }>,
    receivedAt: number,
    foregroundAtReceipt: boolean,
  ): void {
    const hasRunningForegroundChild = [...this.foregroundSubagentUsageByChildSession.values()].some(
      (child) => child.parentCommandId === lifecycle.sourceCommandId && !child.stopped,
    );
    if (hasRunningForegroundChild) {
      if (this.deferredTerminalsByCommandId.has(lifecycle.sourceCommandId)) return;
      // The normal order on the same parent stream is Agent tool terminal -> turn terminal. Here we only handle
      // transport reordering: wait for the real SubagentStopped or the Agent tool terminal, and either can flush immediately.
      this.deferredTerminalsByCommandId.set(lifecycle.sourceCommandId, {
        lifecycle,
        fact,
        receivedAt,
        foregroundAtReceipt,
      });
      return;
    }
    const terminalKey = `${fact.sessionId}\u0000${lifecycle.sourceCommandId}\u0000message_completion`;
    if (!this.terminalKeys.remember(terminalKey)) return;
    const status = terminalStatus(fact.status);
    const terminalEvent = // Reason for the fix: the old adapter first projected every TurnComplete (including cancelled) into
      // task_complete; the UI then separately marked the completion as user_interrupt.
      (
        fact.status === "success" || fact.resultType !== undefined
          ? {
              type: "task_complete",
              taskId: fact.sessionId,
              traceId: fact.eventId,
              inputId: lifecycle.sourceCommandId,
              stopReason: fact.resultType ?? "complete",
            }
          : {
              type: "task_error",
              taskId: fact.sessionId,
              traceId: fact.eventId,
              inputId: lifecycle.sourceCommandId,
              error: fact.errorMessage ?? lifecycle.lastErrorMessage ?? fact.errorCode ?? "",
              code: fact.errorCode,
            }
      ) as Extract<SparkStreamEvent, { type: "task_complete" | "task_error" }>;
    this.reportFinalizedSteps(
      lifecycle,
      recordAgentStepTelemetryEvent({
        taskId: lifecycle.taskKey,
        event: terminalEvent,
        activeInputId: lifecycle.sourceCommandId,
        clientMode: "desktop-continuous",
        now: receivedAt,
      }),
    );
    const completion = finalizePromptTelemetry({
      taskId: lifecycle.taskKey,
      status,
      finishedAt: receivedAt,
      errorType: fact.errorCode,
      errorMsg: fact.errorMessage ?? lifecycle.lastErrorMessage,
      ...(lifecycle.completionMessageSource
        ? { messageSource: lifecycle.completionMessageSource }
        : {}),
      agentComposition: composeAgentComposition(lifecycle),
    });
    if (completion) {
      this.enqueueReport({
        elementName: "message_completion",
        eventRegion: "app",
        eventType: "agent_trace",
        // Reason for the fix: the workspace scenario dimension must appear in the final report together with the completion/step,
        // and cannot stay only in the attachment's isolation key, otherwise the data warehouse cannot tell local from remote conversations.
        eventExtraDetail: this.withWorkspaceTelemetryDetail(completion.eventExtraDetail),
        talkId: fact.sessionId,
        messageId: lifecycle.sourceCommandId,
      });
      if (foregroundAtReceipt) {
        this.reportCompletionArms(
          fact.sessionId,
          lifecycle.sourceCommandId,
          completion.eventExtraDetail,
          lifecycle.foregroundFirstTokenAt === null
            ? lifecycle.legacyFirstTokenObserved
              ? undefined
              : -1
            : lifecycle.foregroundFirstTokenAt - lifecycle.sendTime,
        );
      }
    }
    this.observe("clearStreamStallTracking", lifecycle.taskKey);
    this.deferredTerminalsByCommandId.delete(lifecycle.sourceCommandId);
    // finalize has already cleared the current active; later queued seeds of the same session still need to wait for promotion, and the whole task cannot be discarded.
    this.activeCommandBySessionId.delete(fact.sessionId);
    this.lifecyclesByCommandId.delete(lifecycle.sourceCommandId);
    if (lifecycle.turnId) {
      this.commandIdByTurnKey.delete(`${fact.sessionId}\u0000${lifecycle.turnId}`);
    }
    for (const [childSessionId, child] of this.foregroundSubagentUsageByChildSession) {
      if (child.parentCommandId === lifecycle.sourceCommandId) {
        this.foregroundSubagentUsageByChildSession.delete(childSessionId);
      }
    }
    this.drainPromptBlockedByDeferredTerminal(lifecycle.taskKey);
  }

  private reportCompletionArms(
    sessionId: string,
    sourceCommandId: string,
    detail: Record<string, string>,
    foregroundTtftMs: number | undefined,
  ): void {
    if (foregroundTtftMs !== undefined) {
      this.observe("reportUiFirstToken", {
        ttftMs: foregroundTtftMs,
        model: detail.model_name || undefined,
        talkId: sessionId,
        messageId: sourceCommandId,
      });
      this.observe("reportPlanUsageTtftToArms", this.platform, {
        providerId: detail.model_provider,
        modelName: detail.model_name,
        askMode: detail.ask_mode,
        ttftMs: foregroundTtftMs,
      });
    }
    const durationMs = finiteNumber(detail.duration_ms);
    if (durationMs === undefined) return;
    this.observe("reportUiMessageComplete", {
      durationMs,
      result: detail.status ?? "",
      model: detail.model_name || undefined,
      talkId: sessionId,
      messageId: sourceCommandId,
    });
    this.observe("reportUiTurnBreakdown", {
      durationMs,
      result: detail.status ?? "",
      model: detail.model_name || undefined,
      talkId: sessionId,
      messageId: sourceCommandId,
      ttftMs: foregroundTtftMs,
      waitingMs: finiteNumber(detail.waiting_ms),
      toolCallTotal: finiteNumber(detail.tool_call_total),
      toolCallFailed: finiteNumber(detail.tool_call_failed),
      agentStepCount: finiteNumber(detail.agent_step_cnt),
      retryCount: finiteNumber(detail.retry_cnt),
      fileChangeCount: finiteNumber(detail.file_change_cnt),
      generatedCodeLines: finiteNumber(detail.generated_code_lines),
    });
  }

  private reportFinalizedSteps(
    lifecycle: PromptLifecycle,
    finalized: ReturnType<typeof recordAgentStepTelemetryEvent>,
    extraDetail?: Record<string, string>,
  ): void {
    for (const step of finalized) {
      this.enqueueReport({
        elementName: "agent_step",
        eventRegion: "app",
        eventType: "agent_trace",
        eventExtraDetail: this.withWorkspaceTelemetryDetail({
          ...lifecycle.stepSourceDetail,
          ...step.eventExtraDetail,
          ...extraDetail,
        }),
        talkId: lifecycle.sessionId,
        messageId: lifecycle.sourceCommandId,
      });
    }
  }

  private handleCompaction(
    fact: Extract<ConversationTelemetryInput, { kind: "compaction.terminal" }>,
    foregroundAtReceipt: boolean,
  ): void {
    const dedupeKey = `${fact.sessionId}\u0000${fact.operationId}\u0000context_compaction`;
    if (!this.compactionKeys.remember(dedupeKey)) return;
    // compaction is decided only by whether it is in the foreground at the instant the terminal state arrives; arriving in the background and switching back cannot report it later.
    if (!foregroundAtReceipt) return;
    const timeline: SparkContextCompactionTimelineMeta = {
      version: 1,
      kind: "synthetic",
      type: "context_compaction",
      operationId: fact.operationId,
      status: fact.status,
      trigger: fact.trigger,
      display: "separator",
      reason: fact.reason,
      summaryMessageId: fact.summaryMessageId,
      preCompactTokenCount: fact.preCompactTokenCount,
      postCompactTokenCount: fact.postCompactTokenCount,
      truePostCompactTokenCount: fact.truePostCompactTokenCount,
      attempt: fact.attempt,
      maxAttempts: fact.maxAttempts,
      startedAt: fact.startedAt,
      endedAt: fact.endedAt,
    };
    const eventExtraDetail = buildCompactionTelemetryExtraDetail({
      timeline,
      modelName: resolveLegacyRuntimeModelValue({
        configProvider: fact.modelProvider,
        modelName: fact.modelName,
      }),
      modelProvider: fact.modelProvider,
    });
    if (!eventExtraDetail) return;
    this.enqueueReport({
      elementName: "context_compaction",
      eventRegion: "app",
      eventType: "agent_trace",
      eventExtraDetail,
      talkId: fact.sessionId,
      messageId: fact.summaryMessageId ?? fact.operationId,
    });
  }
}
