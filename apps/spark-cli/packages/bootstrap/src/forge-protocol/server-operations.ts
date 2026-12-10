import { isAbsolute, relative, resolve } from "node:path";
import { classifyLocalSessionDirectory } from "@spark/adapters/config";
import { resolveModelSelectionAtAdmission } from "../forge-protocol-v4/commands/input-admission.js";
import { subscribeSessionContextComposition } from "./context-composition/index.js";
import { startAiCommentWatchForSession } from "./ai-comment-watch.js";

import {
  isAuxiliarySessionKind,
  isReadonlyAgentSessionKind,
  OFF_PEAK_EXECUTION_TOOL_DENYLIST,
} from "@spark/shared";
/* eslint-disable max-lines -- Spark Protocol session/workspace methods share the same server context and snapshot helpers; kept centralized during the migration. */
import { observeSessionDebug } from "./session-debug.js";
import { createProtocolPluginDiscoveryPort } from "./plugin-discovery-port.js";
import {
  isTranscriptVisibleMessage,
  projectActiveSessionMessages,
} from "../active-transcript/index.js";
import {
  TASK_LIST_SESSION_TYPES,
  isTaskListSessionType,
} from "../forge-protocol-v4/task-list-session-membership.js";
import { resolveEffectiveBashShellSelection } from "@spark/adapters/exec";
import { inputIntentMetadata } from "../forge-protocol-v4/commands/input-intent.js";
import {
  MODEL_UNAVAILABLE_REASON_CODE,
  RUNTIME_MODEL_UNAVAILABLE_ERROR_CODE,
  resolveTurnModelAdmissionMessage,
} from "../forge-protocol-v4/commands/prompt-turn.js";
import { createModelExecutionContext } from "./model-execution.js";
import type { SendInputOptions } from "../app/types.js";
import { repairPersistedRemoteSessionPaths, type TurnAttachment } from "@spark/core";
import {
  CoreErrorType,
  SESSION_ENTRY_TARGET_COMPLETION_VERIFICATION,
  createMessageId,
  createPartId,
  createSessionId,
  createCoreError,
  type EventId,
  type ExecutionShellSelection,
  type MessageWithParts,
  type ModelSelection,
  type MessageId,
  type ModelId,
  type ModelProviderId,
  type QueryId,
  type SessionEvent,
  SessionEventType,
  type SessionId,
  type SessionInfo,
  type SessionTaskType,
  type CollaborationMode,
  type TargetCompletionVerificationPayload,
  type TraceId,
  type TurnBackgroundAttribution,
  type TurnId,
  type UsageStorePort,
  type WorkspaceId,
  WINDOWS_CMD_SHELL_DISPLAY_NAME,
} from "@spark/contracts";
import {
  subagentRuntimeConfigSchema,
  DEFAULT_SPARK_MODEL_CONTEXT_BUDGET_STRATEGY,
  SPARK_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS,
  forgeProtocolErrorCodes,
  forgeProtocolMethods,
  sparkSessionCancelBackgroundTaskParamsSchema,
  sparkSessionCompactParamsSchema,
  sparkSessionCloseParamsSchema,
  sparkSessionReleaseUnderDirectoryParamsSchema,
  sparkSessionCreateParamsSchema,
  sparkSessionEventsParamsSchema,
  sparkSessionForkParamsSchema,
  sparkSessionGoalParamsSchema,
  sparkSessionListParamsSchema,
  sparkSessionMessagesParamsSchema,
  sparkSessionReadParamsSchema,
  elideSessionSnapshotForIndex,
  sparkSessionRuntimePreferencesResultSchema,
  sparkSessionResumeParamsSchema,
  sparkSessionSendParamsSchema,
  sparkSessionSetModeParamsSchema,
  sparkSessionSetModelParamsSchema,
  sparkSessionSetThoughtLevelParamsSchema,
  sparkSessionStopParamsSchema,
  sparkSessionSubscribeParamsSchema,
  sparkSessionSubagentsParamsSchema,
  sparkTaskTokenUsageParamsSchema,
  sparkUsageStatsParamsSchema,
  sparkWorkspaceGenerateTextParamsSchema,
  getConversationMessageProjectionPolicy,
  isRemoteWorkspaceIdentity,
  parseRemoteWorkspaceIdentity,
  type AppToolSearchMode,
  type SparkAutomationBotDeliveryTarget,
  type SparkSessionCreateParams,
  type SparkDeliveryKind,
  type IntegratedTerminalShellSelection,
  type SparkSessionRuntimePreferencesScope,
  type SparkSessionRuntimePreferencesResult,
  type SparkModelContextBudgetStrategy,
  type ForgeProtocolTrace,
  type SparkSessionEvent,
  type SparkSessionHistoryTarget,
  type SparkSessionResumeParams,
  type SparkSessionPersistence,
  type SparkWorkspaceRef,
  type SparkStateUpdatedNotification,
} from "@spark/shared";
import {
  buildSessionSnapshot,
  buildWorkspaceRef,
  formatProtocolModelSelection,
  mapSessionEventForProtocol,
  mapSessionInfo,
  mapSnapshotMessages,
  resolveSessionContextUsage,
  shouldExposeSessionEventToProtocol,
} from "./mapper.js";
import { optionalModelSelectionFromString } from "./model-mapper.js";
import { resolveResumeWorkspaceRef } from "./workspace.js";
import {
  ProtocolRequestError,
  assertExpectedRevision,
  createProtocolLogger,
  createProtocolRootTraceContext,
  protocolTraceFromTraceContext,
  parseParams,
  requireSession,
  type ForgeProtocolAgentServerContext,
  type ForgeProtocolSessionRecord,
  type ForgeProtocolToolInputTransmissionState,
} from "./server-types.js";
import { createWorkspaceSparkApp } from "./workspace-model-runtime.js";
import { buildAppUsageSnapshot, resolveTzOffsetMs } from "./usage-stats-builder.js";
import { createProtocolInteractionBroker } from "./interaction-broker.js";
import { createProtocolAutomationPort } from "./automation-port.js";
import { createAppSessionControlBinding } from "../session-control/index.js";
import { createProtocolOffPeakPort } from "./offpeak-port.js";
import { createProtocolTopicResourcePort } from "./topic-resource-port.js";
import { createProtocolBrowserControlBroker } from "./browser-control-broker.js";
import { mapComputerUseOperationEvent } from "./computer-use-operation-event.js";
import { protocolMcpServersToRuntimeMcpConfig } from "./protocol-mcp-config.js";
import {
  getCliStorageRoot,
  getSubagentOutputRootDir,
  projectIdFromDirectory,
} from "../app/paths.js";
import { createConfig, resolvePath } from "@spark/adapters/config";
import {
  collectSubagentChildSessionIds,
  collectSubagentParentMessageIds,
  loadPreviousRuntimeRunMetadata,
  paginateEndedSubagents,
  projectSessionSubagents,
} from "./subagent-session-query.js";
import { runSessionModelConfigMutation } from "../forge-protocol-v4/model-config-mutation.js";
import { resolveDynamicWorkflowRuntimeGate } from "./dynamic-workflow-policy.js";
import {
  runWithSessionResidencyFinalization,
  getSessionLifecycle,
  closeSessionRuntime,
  deactivateSessionRecord,
  discardSessionRuntime,
  readSessionBusyState,
} from "./session-residency.js";

const PLAN_MODE_GOAL_CONTINUATION_SKIPPED_MESSAGE = "Plan mode 下已记录 goal，但不会自动继续。";
const SLOW_SNAPSHOT_LOG_THRESHOLD_MS = 1000;
const REMOTE_AUTOMATION_TOOL_NAMES = [
  "CronCreate",
  "CronList",
  "CronUpdate",
  "CronDelete",
  "CronPauseSelf",
] as const;

type ProtocolGoalTarget = NonNullable<
  Awaited<ReturnType<NonNullable<ForgeProtocolSessionRecord["app"]["readTarget"]>>>
>;

type SparkSessionRecordParams = (
  | SparkSessionCreateParams
  | (SparkSessionResumeParams & {
      mode?: SparkSessionCreateParams["mode"];
      model?: SparkSessionCreateParams["model"];
      parentSessionId?: SparkSessionCreateParams["parentSessionId"];
      thoughtLevel?: SparkSessionCreateParams["thoughtLevel"];
      // An automation session disables title regeneration at creation, while create/resume
      // share the record init function; the resume compatibility branch must also declare that policy field.
      titleGenerationEnabled?: SparkSessionCreateParams["titleGenerationEnabled"];
    })
) & { taskType?: SessionTaskType };

interface SessionStartupPreferences {
  /** Only capability responses from the current Host are accepted; old Hosts and standalone app-servers default to off. */
  appControlEnabled?: boolean;
  additionalDirectories?: readonly string[];
  subagentRuntimeConfigEnabled?: boolean;
  memoryEnabled: boolean;
  modelContextBudgetStrategy: SparkModelContextBudgetStrategy;
  nativeSearchEnhancementsEnabled: boolean;
  toolSearchMode: AppToolSearchMode;
  totalTokensReminderEnabled: boolean;
  /** Idea 2: watch the workspace for AI! / AI? editor comments and pick them up as user turns. Default off. */
  aiCommentWatchEnabled: boolean;
  agentAlwaysBackgroundEnabled: boolean;
  resolveInitialBashShellSelection: () => Promise<ExecutionShellSelection | undefined>;
}

type SessionStartupPreferencesSource =
  | { kind: "host" }
  | { kind: "inherit"; parent: ForgeProtocolSessionRecord };

function resolveSupportedAppThoughtLevel(
  app: Pick<ForgeProtocolSessionRecord["app"], "listThoughtLevels">,
  thoughtLevel: string | undefined,
): string | undefined {
  const normalizedThoughtLevel = thoughtLevel?.trim();
  if (!normalizedThoughtLevel) {
    return undefined;
  }
  const supportedLevels = app.listThoughtLevels();
  return supportedLevels.includes(normalizedThoughtLevel) ? normalizedThoughtLevel : undefined;
}

const DEFAULT_PROTOCOL_EVENT_SEQUENCE_KEY = "__default__";
const PROTOCOL_TOOL_INPUT_DELTA_BATCH_MAX_CHARS = 4 * 1024;
const PROTOCOL_TOOL_INPUT_DELTA_BATCH_MAX_INTERVAL_MS = 750;
const PROTOCOL_TEXT_STREAMING_DELTA_BATCH_MAX_CHARS = 2 * 1024;
const PROTOCOL_TEXT_STREAMING_DELTA_BATCH_MAX_INTERVAL_MS = 250;

type ProtocolStreamingDeltaKind = "reasoning_delta" | "text_delta" | "tool_input_delta";

interface ProtocolStreamingDeltaBatchInfo {
  batchKey: string;
  delta: string;
  kind: ProtocolStreamingDeltaKind;
  maxChars: number;
  shouldFlushFirstDelta: boolean;
  timestampMs: number;
}

interface ProtocolStreamingDeltaBatch {
  batchKey: string;
  delta: string;
  event: SessionEvent;
  kind: ProtocolStreamingDeltaKind;
  maxChars: number;
  startedAtMs: number;
  updatedAtMs: number;
}

interface LiveProtocolStreamingDeltaBatch {
  batch?: ProtocolStreamingDeltaBatch;
  flushedFirstDeltaBatchKeys: Set<string>;
  lastFlushAtByBatchKey: Map<string, number>;
}

const liveProtocolStreamingDeltaBatches = new WeakMap<
  ForgeProtocolSessionRecord,
  Map<string, LiveProtocolStreamingDeltaBatch>
>();

function protocolEventSequenceKey(deliveryKind?: SparkDeliveryKind): string {
  return deliveryKind ?? DEFAULT_PROTOCOL_EVENT_SEQUENCE_KEY;
}

function getProtocolEventSequenceState(
  record: ForgeProtocolSessionRecord,
  deliveryKind?: SparkDeliveryKind,
) {
  const key = protocolEventSequenceKey(deliveryKind);
  const existing = record.protocolEventSequences.get(key);
  if (existing) {
    return existing;
  }
  const created = {
    lastSeq: 0,
    seqBySourceEventKey: new Map<string, number>(),
  };
  record.protocolEventSequences.set(key, created);
  return created;
}

function getProtocolToolInputTransmissionState(
  record: ForgeProtocolSessionRecord,
  deliveryKind?: SparkDeliveryKind,
): ForgeProtocolToolInputTransmissionState {
  const key = protocolEventSequenceKey(deliveryKind);
  const existing = record.protocolToolInputTransmissions.get(key);
  if (existing) {
    return existing;
  }
  const created: ForgeProtocolToolInputTransmissionState = {
    streamedToolCallIdsWithInput: new Set(),
  };
  record.protocolToolInputTransmissions.set(key, created);
  return created;
}

function protocolSourceEventKey(event: SessionEvent): string {
  return event.sequenceNumber > 0 ? `seq:${event.sequenceNumber}` : `event:${String(event.id)}`;
}

function assignProtocolEventSeq(
  record: ForgeProtocolSessionRecord,
  event: SessionEvent,
  deliveryKind?: SparkDeliveryKind,
): number {
  const state = getProtocolEventSequenceState(record, deliveryKind);
  const sourceEventKey = protocolSourceEventKey(event);
  const existing = state.seqBySourceEventKey.get(sourceEventKey);
  if (existing !== undefined) {
    return existing;
  }
  const nextSeq = state.lastSeq + 1;
  state.lastSeq = nextSeq;
  state.seqBySourceEventKey.set(sourceEventKey, nextSeq);
  return nextSeq;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function getLiveProtocolStreamingDeltaBatchState(
  record: ForgeProtocolSessionRecord,
  deliveryKind?: SparkDeliveryKind,
): LiveProtocolStreamingDeltaBatch {
  let byDeliveryKind = liveProtocolStreamingDeltaBatches.get(record);
  if (!byDeliveryKind) {
    byDeliveryKind = new Map();
    liveProtocolStreamingDeltaBatches.set(record, byDeliveryKind);
  }
  const key = protocolEventSequenceKey(deliveryKind);
  const existing = byDeliveryKind.get(key);
  if (existing) {
    return existing;
  }
  const created: LiveProtocolStreamingDeltaBatch = {
    flushedFirstDeltaBatchKeys: new Set(),
    lastFlushAtByBatchKey: new Map(),
  };
  byDeliveryKind.set(key, created);
  return created;
}

function buildProtocolStreamingDeltaBatchKey(params: {
  assistantMessageId?: string;
  inputId?: string;
  kind: ProtocolStreamingDeltaKind;
  partId?: string;
  parentToolUseId?: string;
  toolCallId?: string;
}): string {
  return [
    params.kind,
    params.assistantMessageId ?? "",
    params.inputId ?? "",
    params.partId ?? "",
    params.parentToolUseId ?? "",
    params.toolCallId ?? "",
  ].join(":");
}

function readProtocolStreamingParentToolUseId(
  payload: Record<string, unknown>,
): string | undefined {
  const direct = stringValue(payload.parentToolUseId) ?? stringValue(payload.parentToolCallId);
  if (direct) {
    return direct;
  }
  const meta = asRecord(payload._meta);
  const forge = asRecord(meta.forge);
  const claudeCode = asRecord(meta.claudeCode);
  return (
    stringValue(meta.parentToolUseId) ??
    stringValue(meta.parentToolCallId) ??
    stringValue(forge.parentToolUseId) ??
    stringValue(forge.parentToolCallId) ??
    stringValue(claudeCode.parentToolUseId) ??
    stringValue(claudeCode.parentToolCallId)
  );
}

function timestampMsForProtocolEvent(event: SessionEvent): number {
  const timestampMs = event.timestamp.getTime();
  return Number.isFinite(timestampMs) ? timestampMs : 0;
}

function readStreamingDeltaBatchableEvent(
  event: SessionEvent,
): ProtocolStreamingDeltaBatchInfo | null {
  if (event.type !== SessionEventType.ModelStreaming) {
    return null;
  }
  const payload = asRecord(event.payload);
  const kind = stringValue(payload.kind) as ProtocolStreamingDeltaKind | undefined;
  if (kind !== "tool_input_delta" && kind !== "text_delta" && kind !== "reasoning_delta") {
    return null;
  }
  const delta = stringValue(payload.delta);
  if (!delta) {
    return null;
  }
  const assistantMessageId = stringValue(payload.assistantMessageId);
  const inputId = stringValue(payload.inputId);
  const partId = stringValue(payload.partId);
  const parentToolUseId = readProtocolStreamingParentToolUseId(payload);
  const toolCallId = stringValue(payload.toolCallId);
  if (kind === "tool_input_delta" && !toolCallId) {
    return null;
  }
  return {
    batchKey: buildProtocolStreamingDeltaBatchKey({
      assistantMessageId,
      inputId,
      kind,
      partId,
      parentToolUseId,
      toolCallId,
    }),
    delta,
    kind,
    maxChars:
      kind === "tool_input_delta"
        ? PROTOCOL_TOOL_INPUT_DELTA_BATCH_MAX_CHARS
        : PROTOCOL_TEXT_STREAMING_DELTA_BATCH_MAX_CHARS,
    shouldFlushFirstDelta:
      kind === "text_delta" || kind === "reasoning_delta" || kind === "tool_input_delta",
    timestampMs: timestampMsForProtocolEvent(event),
  };
}

function mergeProtocolStreamingDeltaBatch(
  batch: ProtocolStreamingDeltaBatch | undefined,
  event: SessionEvent,
  deltaInfo: ProtocolStreamingDeltaBatchInfo,
): ProtocolStreamingDeltaBatch {
  if (!batch || batch.batchKey !== deltaInfo.batchKey) {
    return {
      batchKey: deltaInfo.batchKey,
      delta: deltaInfo.delta,
      event,
      kind: deltaInfo.kind,
      maxChars: deltaInfo.maxChars,
      startedAtMs: deltaInfo.timestampMs,
      updatedAtMs: deltaInfo.timestampMs,
    };
  }
  return {
    batchKey: deltaInfo.batchKey,
    delta: `${batch.delta}${deltaInfo.delta}`,
    event,
    kind: deltaInfo.kind,
    maxChars: deltaInfo.maxChars,
    startedAtMs: batch.startedAtMs,
    updatedAtMs: deltaInfo.timestampMs,
  };
}

function materializeProtocolStreamingDeltaBatch(batch: ProtocolStreamingDeltaBatch): SessionEvent {
  const payload = asRecord(batch.event.payload);
  return {
    ...batch.event,
    payload: {
      ...payload,
      delta: batch.delta,
    },
  };
}

function rememberProtocolStreamingDeltaBatchFlush(
  lastFlushAtByBatchKey: Map<string, number>,
  batch: ProtocolStreamingDeltaBatch,
): void {
  lastFlushAtByBatchKey.set(batch.batchKey, batch.updatedAtMs);
}

function shouldFlushProtocolStreamingDeltaBatchForInterval(
  batch: ProtocolStreamingDeltaBatch,
  lastFlushAtByBatchKey: Map<string, number>,
): boolean {
  const lastFlushAt = lastFlushAtByBatchKey.get(batch.batchKey);
  if (lastFlushAt === undefined) {
    return false;
  }
  // Streaming function calls of an active task cannot be emitted on a 4KB byte budget alone.
  // A single-line JSON argument would sit long at the protocol boundary, showing up as the tool card arguments no longer streaming.
  const maxIntervalMs =
    batch.kind === "tool_input_delta"
      ? PROTOCOL_TOOL_INPUT_DELTA_BATCH_MAX_INTERVAL_MS
      : PROTOCOL_TEXT_STREAMING_DELTA_BATCH_MAX_INTERVAL_MS;
  return batch.updatedAtMs - lastFlushAt >= maxIntervalMs;
}

function markStreamedToolInputIfPresent(
  mappedEvent: SparkSessionEvent,
  toolInputTransmissions: ForgeProtocolToolInputTransmissionState,
): void {
  if (mappedEvent.type !== "model.streaming") {
    return;
  }
  const payload = asRecord(mappedEvent.payload);
  if (payload.kind !== "tool_call" || !("input" in payload)) {
    return;
  }
  const toolCallId = stringValue(payload.toolCallId);
  if (!toolCallId) {
    return;
  }
  toolInputTransmissions.streamedToolCallIdsWithInput.add(toolCallId);
}

function omitDuplicateScheduledToolInput(
  event: SessionEvent,
  mappedEvent: SparkSessionEvent,
  toolInputTransmissions: ForgeProtocolToolInputTransmissionState,
): SparkSessionEvent {
  markStreamedToolInputIfPresent(mappedEvent, toolInputTransmissions);
  if (event.type !== SessionEventType.ToolCallScheduled || mappedEvent.type !== "tool.updated") {
    return mappedEvent;
  }
  const payload = asRecord(mappedEvent.payload);
  if (payload.kind !== "scheduled" || !("input" in payload)) {
    return mappedEvent;
  }
  const toolCallId = stringValue(payload.toolCallId);
  if (!toolCallId || !toolInputTransmissions.streamedToolCallIdsWithInput.has(toolCallId)) {
    return mappedEvent;
  }

  const nextPayload: Record<string, unknown> = { ...payload };
  const input = nextPayload.input;
  delete nextPayload.input;
  nextPayload.inputByteLength = measureJsonBytes(input);
  nextPayload.inputOmitted = true;
  nextPayload.inputRef = "model_stream";
  // Performance fix: the AI SDK tool_call already delivers the full input in model.streaming;
  // scheduled is only a lifecycle boundary, and re-carrying large Write/Edit arguments double-amplifies stdio and renderer.
  return {
    ...mappedEvent,
    payload: nextPayload,
  };
}

function mapProtocolPromptAttachments(
  attachments: unknown[] | undefined,
): TurnAttachment[] | undefined {
  const mapped = (attachments ?? [])
    .map(mapProtocolPromptAttachment)
    .filter((attachment): attachment is TurnAttachment => attachment !== undefined);
  return mapped.length > 0 ? mapped : undefined;
}

function mapProtocolPromptAttachment(attachment: unknown): TurnAttachment | undefined {
  const record = asRecord(attachment);
  const kind = stringValue(record.kind);
  const filename = stringValue(record.filename) ?? "attachment";
  const localPath = stringValue(record.localPath);
  const mimeType = stringValue(record.mimeType);
  const isPdf =
    kind === "pdf" || mimeType?.split(";", 1)[0]?.trim().toLowerCase() === "application/pdf";
  // GUI protocol attachments use kind/localPath/dataBase64, while the core runtime only recognizes type/path/content.
  // The semantic conversion happens here at the protocol boundary, avoiding leaking the renderer transport format into the agent internals.
  // Display metadata (filename/mimeType/sizeBytes) passes through the protocol boundary losslessly;
  // attachment display on the TurnStarted event and the v4 userInput row no longer relies on basename/extension inference.
  const displayMeta = {
    filename,
    ...(mimeType ? { mimeType } : {}),
    ...(typeof record.sizeBytes === "number" ? { sizeBytes: record.sizeBytes } : {}),
  };
  if (isPdf) {
    if (localPath) {
      return { path: localPath, type: "pdf", ...displayMeta };
    }
    const dataBase64 = stringValue(record.dataBase64);
    return dataBase64
      ? {
          content: `data:application/pdf;base64,${dataBase64}`,
          path: filename,
          type: "pdf",
          ...displayMeta,
        }
      : undefined;
  }
  if (kind === "image") {
    if (localPath) {
      return { path: localPath, type: "image", ...displayMeta };
    }
    const dataBase64 = stringValue(record.dataBase64);
    const mimeType = stringValue(record.mimeType) ?? "image/*";
    return dataBase64
      ? {
          content: `data:${mimeType};base64,${dataBase64}`,
          path: filename,
          type: "image",
          ...displayMeta,
        }
      : undefined;
  }

  // video: localPath zero-copy (the agent side reads the file for size validation); on Web, dataBase64 builds an inline data URL.
  if (kind === "video") {
    if (localPath) {
      return { path: localPath, type: "video", ...displayMeta };
    }
    const dataBase64 = stringValue(record.dataBase64);
    const mimeType = stringValue(record.mimeType) ?? "video/mp4";
    return dataBase64
      ? {
          content: `data:${mimeType};base64,${dataBase64}`,
          path: filename,
          type: "video",
          ...displayMeta,
        }
      : undefined;
  }

  if (kind === "file" || kind === "audio") {
    if (localPath) {
      return {
        path: localPath,
        ...(kind === "file" &&
        (stringValue(record.sourceKind) === "clipboard-text" ||
          stringValue(record.sourceKind) === "topic-history")
          ? { sourceKind: stringValue(record.sourceKind) as "clipboard-text" | "topic-history" }
          : {}),
        type: "file",
        ...displayMeta,
      };
    }
    const textContent = stringValue(record.textContent);
    if (textContent !== undefined) {
      return {
        content: textContent,
        path: filename,
        type: "file",
        ...displayMeta,
      };
    }
    const decoded = decodeTextProtocolAttachment(record);
    return decoded !== undefined
      ? { content: decoded, path: filename, type: "file", ...displayMeta }
      : undefined;
  }

  return undefined;
}

function decodeTextProtocolAttachment(record: Record<string, unknown>): string | undefined {
  const dataBase64 = stringValue(record.dataBase64);
  if (!dataBase64) return undefined;
  const sizeBytes = numberValue(record.sizeBytes);
  if (sizeBytes !== undefined && sizeBytes > 64 * 1024) return undefined;
  try {
    return Buffer.from(dataBase64, "base64").toString("utf8");
  } catch {
    return undefined;
  }
}

function shouldHideProtocolSessionEvent(
  record: ForgeProtocolSessionRecord,
  event: SessionEvent,
): boolean {
  const payload = asRecord(event.payload);
  const querySource = stringValue(payload.querySource);
  if (event.type === "model_request" && querySource === "session_title") {
    return true;
  }
  if (event.type === "model_network_status" && querySource === "session_title") {
    // The global suppress flag of title generation must not hide model_network_status:
    // a title-request retry would swallow the retry events of the concurrent main request, leaving the retry count invisible at the app input box corner.
    // The status event carries querySource, hiding only the title generation own network status.
    return true;
  }
  if (event.type === "model_complete" && querySource === "session_title") {
    return true;
  }
  return false;
}

function mapProtocolSessionEvent(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  event: SessionEvent,
  deliveryKind?: SparkDeliveryKind,
  options: {
    toolInputTransmissions?: ForgeProtocolToolInputTransmissionState;
  } = {},
): SparkSessionEvent | null {
  if (shouldHideProtocolSessionEvent(record, event)) {
    return null;
  }
  if (!shouldExposeSessionEventToProtocol(event)) {
    const payload = asRecord(event.payload);
    context.logger?.debug("Forge Protocol session event filtered", {
      event: "forge_protocol.session_event.filtered",
      eventId: String(event.id),
      module: "bootstrap.forge_protocol",
      payloadKind: stringValue(payload.kind),
      sessionEventSequenceNumber: event.sequenceNumber,
      sessionEventType: event.type,
      sessionId: String(event.sessionId),
      turnId: event.turnId ? String(event.turnId) : undefined,
    });
    return null;
  }
  // The eventStore sequenceNumber is an internal full ledger, including protocol-filtered
  // high-frequency model intermediate states like tool_input_delta. The Spark Protocol seq is the UI/replay recovery key
  // and must be re-numbered consecutively by "the event stream actually visible on the protocol", never exposing the internal sequenceNumber directly.
  // subagent mirror/live-only events with sequenceNumber=0 never entered the parent eventStore; they too must
  // be assigned independent seqs by eventId, not all reuse the same 0 mapping.
  const protocolSeq = assignProtocolEventSeq(record, event, deliveryKind);
  const mappedEvent = mapSessionEventForProtocol(event, deliveryKind, {
    seq: protocolSeq,
  });
  if (!mappedEvent) {
    return null;
  }
  return omitDuplicateScheduledToolInput(
    event,
    mappedEvent,
    options.toolInputTransmissions ?? getProtocolToolInputTransmissionState(record, deliveryKind),
  );
}

async function readProtocolSessionEvents(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  deliveryKind?: SparkDeliveryKind,
  options: { afterSeq?: number; limit?: number } = {},
): Promise<SparkSessionEvent[]> {
  const events = await record.eventStore.getEvents(record.app.sessionId as SessionId);
  const visibleEvents: SparkSessionEvent[] = [];
  const toolInputTransmissions: ForgeProtocolToolInputTransmissionState = {
    streamedToolCallIdsWithInput: new Set(),
  };
  let pendingStreamingDeltaBatch: ProtocolStreamingDeltaBatch | undefined;
  const flushedFirstDeltaBatchKeys = new Set<string>();
  const lastFlushAtByBatchKey = new Map<string, number>();
  const pushMappedEvent = (event: SessionEvent): void => {
    const mappedEvent = mapProtocolSessionEvent(context, record, event, deliveryKind, {
      toolInputTransmissions,
    });
    if (!mappedEvent) return;
    if (options.afterSeq !== undefined && mappedEvent.seq <= options.afterSeq) return;
    visibleEvents.push(mappedEvent);
  };
  const flushPendingStreamingDeltaBatch = (): void => {
    if (!pendingStreamingDeltaBatch) {
      return;
    }
    rememberProtocolStreamingDeltaBatchFlush(lastFlushAtByBatchKey, pendingStreamingDeltaBatch);
    pushMappedEvent(materializeProtocolStreamingDeltaBatch(pendingStreamingDeltaBatch));
    pendingStreamingDeltaBatch = undefined;
  };
  const resetPendingStreamingDeltaBatch = (): void => {
    flushPendingStreamingDeltaBatch();
    flushedFirstDeltaBatchKeys.clear();
    lastFlushAtByBatchKey.clear();
  };
  for (const event of events) {
    if (
      shouldHideProtocolSessionEvent(record, event) ||
      !shouldExposeSessionEventToProtocol(event)
    ) {
      resetPendingStreamingDeltaBatch();
      pushMappedEvent(event);
      continue;
    }
    const deltaInfo = readStreamingDeltaBatchableEvent(event);
    if (deltaInfo) {
      if (
        pendingStreamingDeltaBatch &&
        pendingStreamingDeltaBatch.batchKey !== deltaInfo.batchKey
      ) {
        flushPendingStreamingDeltaBatch();
      }
      pendingStreamingDeltaBatch = mergeProtocolStreamingDeltaBatch(
        pendingStreamingDeltaBatch,
        event,
        deltaInfo,
      );
      if (deltaInfo.shouldFlushFirstDelta && !flushedFirstDeltaBatchKeys.has(deltaInfo.batchKey)) {
        flushPendingStreamingDeltaBatch();
        flushedFirstDeltaBatchKeys.add(deltaInfo.batchKey);
        continue;
      }
      if (
        pendingStreamingDeltaBatch.delta.length >= pendingStreamingDeltaBatch.maxChars ||
        shouldFlushProtocolStreamingDeltaBatchForInterval(
          pendingStreamingDeltaBatch,
          lastFlushAtByBatchKey,
        )
      ) {
        flushPendingStreamingDeltaBatch();
      }
      continue;
    }
    resetPendingStreamingDeltaBatch();
    pushMappedEvent(event);
  }
  flushPendingStreamingDeltaBatch();
  return options.limit ? visibleEvents.slice(-options.limit) : visibleEvents;
}

async function getProtocolEventSeq(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  deliveryKind?: SparkDeliveryKind,
): Promise<number> {
  await readProtocolSessionEvents(context, record, deliveryKind);
  return getProtocolEventSequenceState(record, deliveryKind).lastSeq;
}

function logProtocolSessionEventSent(
  context: ForgeProtocolAgentServerContext,
  sourceEvent: SessionEvent,
  mappedEvent: SparkSessionEvent,
): void {
  const payload =
    typeof mappedEvent.payload === "object" && mappedEvent.payload !== null
      ? (mappedEvent.payload as Record<string, unknown>)
      : {};
  const protocolMessage = {
    method: "session/event",
    params: mappedEvent,
  };
  context.logger?.debug("Forge Protocol session event sent", {
    deliveryKind: mappedEvent.deliveryKind,
    event: "forge_protocol.session_event.sent",
    eventId: mappedEvent.eventId,
    method: "session/event",
    module: "bootstrap.forge_protocol",
    payloadKeys: Object.keys(payload).sort(),
    payloadKind: typeof payload.kind === "string" ? payload.kind : undefined,
    payloadSummary: summarizeProtocolPayload(payload),
    protocolMessageBytes: measureJsonBytes(protocolMessage),
    protocolPayloadBytes: measureJsonBytes(mappedEvent.payload),
    protocolEventType: mappedEvent.type,
    protocolSeq: mappedEvent.seq,
    sessionEventSequenceNumber: sourceEvent.sequenceNumber,
    sessionEventType: sourceEvent.type,
    sessionId: mappedEvent.sessionId,
    turnId: mappedEvent.turnId,
  });
}

function summarizeProtocolPayload(payload: Record<string, unknown>): Record<string, unknown> {
  const summary: Record<string, unknown> = {};
  copyStringFields(summary, payload, [
    "action",
    "anchorId",
    "assistantMessageId",
    "inputId",
    "kind",
    "queryId",
    "reason",
    "requestId",
    "resultPartId",
    "source",
    "status",
    "taskId",
    "terminalId",
    "toolCallId",
    "toolName",
  ]);
  copyBooleanFields(summary, payload, ["concurrentSafe", "destructive", "done", "readOnly"]);
  copyNumberFields(summary, payload, [
    "durationMs",
    "elapsedMs",
    "outputBytes",
    "stderrBytes",
    "stdoutBytes",
    "tokenCount",
    "toolCallCount",
  ]);
  copyByteLength(summary, payload, "content", "contentBytes");
  copyByteLength(summary, payload, "delta", "deltaBytes");
  copyByteLength(summary, payload, "input", "inputBytes");
  copyByteLength(summary, payload, "outputTail", "outputTailBytes");
  copyByteLength(summary, payload, "previousTarget", "previousTargetBytes");
  copyByteLength(summary, payload, "response", "responseBytes");
  copyByteLength(summary, payload, "result", "resultBytes");
  copyByteLength(summary, payload, "stderrTail", "stderrTailBytes");
  copyByteLength(summary, payload, "stdoutTail", "stdoutTailBytes");
  copyByteLength(summary, payload, "target", "targetBytes");
  copyObjectKeySummary(summary, payload, "input", "input");
  copyObjectKeySummary(summary, payload, "requestHeaders", "requestHeader");
  copyObjectKeySummary(summary, payload, "responseHeaders", "responseHeader");
  copyObjectKeySummary(summary, payload, "result", "result");
  copySmallObject(summary, payload, "usage");
  copyContextUsageBreakdownSummary(summary, payload);
  return summary;
}

function copyStringFields(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  keys: string[],
): void {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.length > 0) {
      target[key] = value;
    }
  }
}

function copyBooleanFields(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  keys: string[],
): void {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "boolean") {
      target[key] = value;
    }
  }
}

function copyNumberFields(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  keys: string[],
): void {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      target[key] = value;
    }
  }
}

function copyByteLength(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  sourceKey: string,
  targetKey: string,
): void {
  if (source[sourceKey] !== undefined) {
    target[targetKey] = measureJsonBytes(source[sourceKey]);
  }
}

function copyObjectKeySummary(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  sourceKey: string,
  targetPrefix: string,
): void {
  const value = source[sourceKey];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return;
  }
  const keys = Object.keys(value).sort();
  target[`${targetPrefix}KeyCount`] = keys.length;
  target[`${targetPrefix}Keys`] = keys.slice(0, 20);
}

function copySmallObject(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  sourceKey: string,
): void {
  const value = source[sourceKey];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return;
  }
  if (measureJsonBytes(value) <= 1024) {
    target[sourceKey] = value;
  }
}

function copyContextUsageBreakdownSummary(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): void {
  const value = source.contextUsageBreakdown;
  if (!Array.isArray(value)) {
    return;
  }
  target.contextUsageBreakdownCount = value.length;
  target.contextUsageBreakdownSources = value
    .map((item) => asRecord(item).source)
    .filter((source): source is string => typeof source === "string")
    .slice(0, 20);
}

function measureJsonBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "null", "utf8");
  } catch {
    return 0;
  }
}

function slugifyImportedSession(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  return slug.length > 0 ? slug : "imported-session";
}

function isImportedHistoryMessage(
  message: MessageWithParts,
  source: NonNullable<SparkSessionCreateParams["importedHistory"]>["source"],
): boolean {
  const messageId = String(message.info.id);
  if (/^msg_import_\d+$/u.test(messageId) || messageId.startsWith("msg_claude-import-")) {
    return true;
  }
  const messageMetadata = asRecord((message.info as unknown as { metadata?: unknown }).metadata);
  if (messageMetadata.migrationSource === source) {
    return true;
  }
  return message.parts.some((part) => {
    const partMetadata = asRecord((part as unknown as { metadata?: unknown }).metadata);
    return partMetadata.migrationSource === source;
  });
}

async function removePreviousImportedSessionHistory(params: {
  sessionStore: NonNullable<ForgeProtocolAgentServerContext["deps"]["sessionStore"]>;
  sessionId: SessionId;
  source: NonNullable<SparkSessionCreateParams["importedHistory"]>["source"];
}): Promise<number> {
  const existingMessages = await params.sessionStore.messages({
    sessionID: params.sessionId,
  });
  let removedCount = 0;
  for (const message of existingMessages) {
    if (!isImportedHistoryMessage(message, params.source)) {
      continue;
    }
    // Old import versions reused globally fixed IDs like msg_import_0/msg_import_1.
    // A second imported session would rebind the previous session messages over via the saveMessage upsert,
    // keeping the old time_created, ending in crossed messages, reversed order or an empty restore. Before re-importing, only
    // the current session migration messages are cleared, keeping the real messages the user went on to chat in the imported session.
    await params.sessionStore.removeMessage({
      sessionID: params.sessionId,
      messageID: message.info.id,
    });
    removedCount += 1;
  }
  return removedCount;
}

async function persistImportedSessionHistory(params: {
  context: ForgeProtocolAgentServerContext;
  record: ForgeProtocolSessionRecord;
  sessionId: SessionId;
  createParams: SparkSessionCreateParams;
}): Promise<void> {
  const importedHistory = params.createParams.importedHistory;
  const sessionStore = params.context.deps.sessionStore;
  if (!importedHistory) return;
  if (!sessionStore) {
    throw new ProtocolRequestError(-32003, "Cannot import session history without session store");
  }

  const workspace = params.record.workspace;
  const workspaceIdentity = workspace.workspaceIdentity?.trim();
  const now = Date.now();
  const createdAt =
    importedHistory.createdAt ??
    (importedHistory.source === "claudeCode"
      ? importedHistory.messages[0]?.timestamp
      : undefined) ??
    now;
  const updatedAt =
    importedHistory.source === "claudeCode"
      ? (importedHistory.updatedAt ?? importedHistory.messages.at(-1)?.timestamp ?? createdAt)
      : createdAt;
  // A historical import runs no model; with no binding, message content is kept, and the current selection must not be required nor a message source faked.
  const currentModel = optionalModelSelectionFromString(params.record.app.getModel());
  const providerId = currentModel?.providerId as ModelProviderId | undefined;
  const modelId = currentModel?.modelId as ModelId | undefined;

  if (importedHistory.source === "sharedContext") {
    if (!sessionStore.commitSharedContextImportBundle) {
      throw new ProtocolRequestError(
        -32003,
        "Shared context import requires atomic session storage",
      );
    }
    const messageId = createMessageId(`${params.sessionId}_shared_context`);
    const importedAt = importedHistory.createdAt ?? now;
    const contextId =
      importedHistory.provenance.contextId ?? `legacy-shared-context-${params.sessionId}`;
    const contextStatus = importedHistory.provenance.status ?? "pending";
    await sessionStore.commitSharedContextImportBundle({
      session: {
        id: params.sessionId,
        projectID: projectIdFromDirectory(workspace.workspacePath),
        workspaceID: workspaceIdentity as WorkspaceId | undefined,
        traceID: params.record.traceContext.traceId,
        slug: slugifyImportedSession(params.sessionId),
        directory: workspace.workspacePath,
        path: workspace.workspacePath,
        title: importedHistory.title,
        titleSource: "custom",
        version: params.context.deps.version ?? "0.0.0",
        permission: { mode: params.record.app.getMode() },
        time: { created: importedAt, updated: importedAt },
      },
      contextMessage: {
        info: {
          id: messageId,
          sessionID: params.sessionId,
          role: "user",
          time: { created: importedAt },
          agent: "spark-agent",
          // Merging new share imports still reused the old model field, referencing a dead variable and losing the unbound semantics.
          // It shares the structured selection contract with normal imports; an import does not require the model to be executable.
          ...(currentModel ? { modelSelection: currentModel } : {}),
          synthetic: true,
          source: "shared_context",
          visibility: "model-only",
          semantics: {
            origin: "import",
            kind: "shared_context",
            source: "conversation_share",
            uiVisibility: "hidden",
            providerVisibility: "visible",
            transcriptVisibility: "visible",
          },
          metadata: {
            shareId: importedHistory.provenance.shareId,
            contextId,
            sharedContextStatus: contextStatus,
          },
        },
        parts: [
          {
            id: createPartId(`${params.sessionId}_shared_context_text`),
            sessionID: params.sessionId,
            messageID: messageId,
            type: "text",
            text: importedHistory.markdown,
            time: { start: importedAt, end: importedAt },
            metadata: { sharedContext: true },
          },
        ],
      },
      provenance: {
        // session_entry.id is the whole-database primary key (a same-class fix in sqlite-session-store.ts
        // fork command fact), while the old template carried only shareId. Importing the same share into a second
        // workspace: the (shareCode, workspaceKey) dedup missed, the markers each sat in their own
        // workspace without conflict, and saveSessionEntry on conflict(id) rebound the first session
        // provenance to the new session, the old session shared-context record silently gone.
        // Verified: every read goes by (session_id, type) + data.contextId, none looks up by id,
        // so old and new ids coexist safely and no data migration is needed.
        id: `v4_shared_context_import:${params.sessionId}:${importedHistory.provenance.shareId}`,
        sessionID: params.sessionId,
        type: "v4/shared_context_import",
        time: { created: importedAt, updated: importedAt },
        data: {
          ...importedHistory.provenance,
          contextId,
          status: contextStatus,
        },
      },
    });
    return;
  }

  await sessionStore.createSession({
    id: params.sessionId,
    projectID: projectIdFromDirectory(workspace.workspacePath),
    // An imported session resumes right after creation; the current identity must be persisted first, or the restore degrades to path isolation.
    workspaceID: workspaceIdentity as WorkspaceId | undefined,
    traceID: params.record.traceContext.traceId,
    slug: slugifyImportedSession(params.sessionId),
    directory: workspace.workspacePath,
    path: workspace.workspacePath,
    title: importedHistory.title?.trim() || "Imported session",
    titleSource: "custom",
    version: params.context.deps.version ?? "0.0.0",
    permission: {
      mode: params.record.app.getMode(),
    },
    time: {
      created: createdAt,
      updated: Math.max(createdAt, updatedAt),
    },
  });

  const removedMessageCount = await removePreviousImportedSessionHistory({
    sessionStore,
    sessionId: params.sessionId,
    source: importedHistory.source,
  });
  let lastUserMessageId: MessageId | undefined;
  let lastImportedMessageTimestamp = createdAt - 1;
  for (const [index, message] of importedHistory.messages.entries()) {
    const rawTimestamp = message.timestamp ?? createdAt + index;

    // sessionStore reads messages ordered by time_created; if the assistant time is earlier than the user,
    // the UI shows the imported session as assistant on top, user below. The import boundary trusts array order,
    // converging timestamps to monotonically increasing only before writing, keeping message content and roles unchanged.
    const timestamp =
      rawTimestamp > lastImportedMessageTimestamp ? rawTimestamp : lastImportedMessageTimestamp + 1;
    lastImportedMessageTimestamp = timestamp;
    const messageId = createMessageId(`${params.sessionId}_import_${index}`);
    if (message.role === "user") {
      lastUserMessageId = messageId;
      await sessionStore.saveMessage({
        id: messageId,
        sessionID: params.sessionId,
        role: "user",
        time: { created: timestamp },
        agent: "spark-agent",
        ...(currentModel ? { modelSelection: currentModel } : {}),
        metadata: { migrationSource: importedHistory.source },
      });
    } else {
      await sessionStore.saveMessage({
        id: messageId,
        sessionID: params.sessionId,
        role: "assistant",
        time: { created: timestamp, completed: timestamp },
        parentID:
          lastUserMessageId ?? createMessageId(`${params.sessionId}_import_parent_${index}`),
        ...(currentModel ? { modelId, providerId } : {}),
        mode: params.record.app.getMode(),
        agent: "spark-agent",
        path: {
          cwd: workspace.workspacePath,
          root: workspace.workspacePath,
        },
        cost: 0,
        tokens: {
          input: 0,
          output: 0,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
        finish: "stop",
      });
    }
    await sessionStore.savePart({
      id: createPartId(`${params.sessionId}_import_${index}_text`),
      sessionID: params.sessionId,
      messageID: messageId,
      type: "text",
      text: message.content,
      time: { start: timestamp, end: timestamp },
      metadata: { migrationSource: importedHistory.source },
    });
  }

  params.context.logger?.info("Forge Protocol imported history persisted", {
    event: "forge_protocol.session_import.persisted",
    messageCount: importedHistory.messages.length,
    module: "bootstrap.forge_protocol",
    removedMessageCount,
    sessionId: params.sessionId,
    source: importedHistory.source,
    workspaceKey: workspace.workspaceKey,
    workspacePath: workspace.workspacePath,
  });
}

export async function createSession(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  trace?: ForgeProtocolTrace,
) {
  return createSessionWithProjection(context, rawParams, trace, async (record) => {
    const result = await snapshotWithDiagnostics(context, record);
    return {
      value: result.snapshot,
      phaseDurationsMs: result.phaseDurationsMs,
      messageCount: result.snapshot.messages.length,
    };
  });
}

/** V4 creation needs only the record; do not force-parsing an empty model for the discarded legacy snapshot. */
export async function createSessionRecordForV4(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
) {
  return createSessionWithProjection(context, rawParams, undefined, async (record) => ({
    value: { sessionId: record.app.sessionId },
  }));
}

async function createSessionWithProjection<T>(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  trace: ForgeProtocolTrace | undefined,
  project: (
    record: ForgeProtocolSessionRecord,
  ) => Promise<{ value: T; phaseDurationsMs?: SnapshotPhaseDurationsMs; messageCount?: number }>,
): Promise<T> {
  const params = parseParams(sparkSessionCreateParamsSchema, rawParams);
  const sessionId = (params.sessionId ?? createSessionId()) as SessionId;
  const claims = (context.sessionCreationIds ??= new Set<string>());
  // A Host reservation decides only identity and attribution; it cannot override a session the CLI already has, soft-deleted or is creating.
  // The ID is occupied before any await, preventing native and V4 concurrently materializing the same runtime.
  if (context.sessions.has(sessionId) || claims.has(sessionId))
    throw new ProtocolRequestError(-32602, "sessionId already exists");
  claims.add(sessionId);
  try {
    if (await context.deps.sessionStore?.getSession(sessionId))
      throw new ProtocolRequestError(-32602, "sessionId already exists");
    let result!: T;
    await getSessionLifecycle(context).initialize(
      sessionId,
      async () => {
        result = await materializeCreatedSession(context, { ...params, sessionId }, trace, project);
      },
      params.workspace,
      "create",
    );
    return result;
  } finally {
    claims.delete(sessionId);
  }
}

async function materializeCreatedSession<T>(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  trace: ForgeProtocolTrace | undefined,
  project: (
    record: ForgeProtocolSessionRecord,
  ) => Promise<{ value: T; phaseDurationsMs?: SnapshotPhaseDurationsMs; messageCount?: number }>,
): Promise<T> {
  const params = parseParams(sparkSessionCreateParamsSchema, rawParams);
  const startedAt = Date.now();
  const sessionId = params.sessionId! as SessionId;
  const workspace = params.workspace;
  context.logger?.info("Forge Protocol session/create started", {
    event: "forge_protocol.session_create.started",
    hasInitialModel: params.model !== undefined,
    hasInitialThoughtLevel: params.thoughtLevel !== undefined,
    inboundTraceId: trace?.traceId,
    module: "bootstrap.forge_protocol",
    persistence: params.persistence,
    sessionId,
    status: "started",
    workspaceKey: workspace.workspaceKey,
    workspacePath: workspace.workspacePath,
  });
  const recordStartedAt = Date.now();
  const record = await materializeSessionRecord(
    context,
    { ...params, workspace },
    sessionId,
    false,
    { kind: "host" },
    trace,
  );
  const recordCreateDurationMs = Date.now() - recordStartedAt;
  context.assertServing?.();
  let setInitialModelDurationMs: number | undefined;
  let setInitialThoughtLevelDurationMs: number | undefined;
  let snapshotDurationMs = 0;
  let snapshotPhaseDurationsMs: SnapshotPhaseDurationsMs | undefined;
  const initialModel = params.model;
  const initialThoughtLevel = params.thoughtLevel;
  try {
    await runSessionModelConfigMutation(record.app, async () => {
      if (initialModel) {
        const setInitialModelStartedAt = Date.now();
        await record.app.setModel(formatProtocolModelSelection(initialModel));
        setInitialModelDurationMs = Date.now() - setInitialModelStartedAt;
        record.stateRevision++;
      }
      const supportedInitialThoughtLevel = resolveSupportedAppThoughtLevel(
        record.app,
        initialThoughtLevel,
      );
      if (supportedInitialThoughtLevel) {
        // The app has taken over default model/thinking-depth persistence; session/create passes thoughtLevel explicitly.
        // Workspace Preferences must be read persisted: reading only Agent memory loses the user last choice after a restart.
        const setInitialThoughtLevelStartedAt = Date.now();
        await record.app.setThoughtLevel(supportedInitialThoughtLevel);
        setInitialThoughtLevelDurationMs = Date.now() - setInitialThoughtLevelStartedAt;
        record.stateRevision++;
      } else if (initialThoughtLevel) {
        // The workspace default thoughtLevel may come from the previous model. When a new session inherits another model,
        // an unsupported level must not be forced onto the runtime, or creation would throw Unsupported reasoning effort.
        context.logger?.warn("Forge Protocol session/create skipped unsupported thought level", {
          event: "forge_protocol.session_create.thought_level_skipped",
          module: "bootstrap.forge_protocol",
          requestedThoughtLevel: initialThoughtLevel,
          sessionId,
          supportedThoughtLevels: record.app.listThoughtLevels(),
          workspaceKey: workspace.workspaceKey,
          workspacePath: workspace.workspacePath,
        });
      }
    });
    if (params.importedHistory) {
      // Historical imports used to write only the legacy snapshot; taskId was not a real protocol sessionId,
      // and setModel/sendPrompt hit a nonexistent runtime. Here history is written into sessionStore and resumed at creation,
      // making the import result a continuable, model-switchable Spark session from the first moment.
      await persistImportedSessionHistory({
        context,
        record,
        sessionId,
        createParams: params,
      });
      await record.app.resume();
      record.stateRevision++;
    }
    const snapshotStartedAt = Date.now();
    const createdSnapshotResult = await project(record);
    const createdSnapshot = createdSnapshotResult.value;
    snapshotPhaseDurationsMs = createdSnapshotResult.phaseDurationsMs;
    snapshotDurationMs = Date.now() - snapshotStartedAt;
    context.logger?.info("Forge Protocol session/create completed", {
      durationMs: Date.now() - startedAt,
      event: "forge_protocol.session_create.completed",
      hasInitialModel: initialModel !== undefined,
      hasInitialThoughtLevel: initialThoughtLevel !== undefined,
      messageCount: createdSnapshotResult.messageCount,
      module: "bootstrap.forge_protocol",
      persistence: params.persistence,
      recordCreateDurationMs,
      rootTraceId: record.traceContext.traceId,
      sessionId,
      setInitialModelDurationMs,
      setInitialThoughtLevelDurationMs,
      snapshotPhaseDurationsMs,
      snapshotDurationMs,
      status: "completed",
      workspaceKey: workspace.workspaceKey,
      workspacePath: workspace.workspacePath,
    });
    context.assertServing?.();
    return createdSnapshot;
  } catch (error) {
    context.logger?.warn("Forge Protocol session/create failed", {
      durationMs: Date.now() - startedAt,
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "forge_protocol.session_create.failed",
      module: "bootstrap.forge_protocol",
      persistence: params.persistence,
      recordCreateDurationMs,
      rootTraceId: record.traceContext.traceId,
      sessionId,
      setInitialModelDurationMs,
      setInitialThoughtLevelDurationMs,
      snapshotPhaseDurationsMs,
      snapshotDurationMs,
      status: "failed",
      workspaceKey: workspace.workspaceKey,
      workspacePath: workspace.workspacePath,
    });
    // A failed create keeps no temporary projection; a historical projection whose restore fails is managed by the gateway itself.
    context.v4Gateway?.disposeSession(sessionId);
    // The lifecycle owner uniformly cleans up half-initialized instances; a close failure must not be swallowed to allow creating again.
    throw error;
  }
}

export interface ActivatedSessionForResume {
  record: ForgeProtocolSessionRecord;
  knownSession?: SessionInfo;
  /** Only for starting this V4 hydration; never written into the record or a cross-request cache. */
  persistedMessages?: MessageWithParts[];
}

/** Only tear down the record of this failure; persistent history and the gateway publisher are not deleted. */
export async function discardFailedSessionResume(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
  record: ForgeProtocolSessionRecord,
): Promise<void> {
  if (context.sessions.get(sessionId) !== record) return;
  await discardSessionRuntime(context, sessionId);
}

/**
 * Restore only the session runtime lifecycle, materializing no protocol representation.
 *
 * V4 cold subscribe used to reuse resumeSession; although the return value was discarded outright, a full legacy snapshot
 * was still built for a large history. Runtime activation and the legacy representation are two responsibilities; here the original
 * ordering and side effects before the snapshot are kept, letting V4 hydrate afterwards with its own durable projection.
 */
export async function activateSessionForResume(
  context: ForgeProtocolAgentServerContext,
  params: SparkSessionResumeParams,
  options: { reusePersistedMessages?: boolean; persistedMessages?: MessageWithParts[] } = {},
): Promise<ActivatedSessionForResume> {
  let activated: ActivatedSessionForResume | undefined;
  await getSessionLifecycle(context).initialize(
    params.sessionId,
    async () => {
      activated = await activateSessionRuntime(context, params, options);
    },
    params.workspace,
  );
  const record = activated?.record ?? context.sessions.get(params.sessionId);
  if (!record) throw new Error("Session runtime unavailable after initialization");
  return activated ?? { record };
}

/** The init execution face exclusive to the lifecycle owner; outside restores must call activateSessionForResume. */
export async function activateSessionRuntime(
  context: ForgeProtocolAgentServerContext,
  params: SparkSessionResumeParams,
  options: { reusePersistedMessages?: boolean; persistedMessages?: MessageWithParts[] } = {},
): Promise<ActivatedSessionForResume> {
  const resumeStartedAt = Date.now();
  const activeBeforeWait = context.sessions.has(params.sessionId);
  context.logger?.debug("Forge Protocol session resume started", {
    activeBeforeWait,
    event: "forge_protocol.session.resume_started",
    hasSessionStore: Boolean(context.deps.sessionStore),
    module: "bootstrap.forge_protocol",
    sessionId: params.sessionId,
  });
  const existing = context.sessions.get(params.sessionId);
  if (existing) {
    return { record: existing };
  }
  let session = await getPersistedSession(context, params.sessionId);
  if (!session || session.time.deleted !== undefined) {
    // Diagnostics: cold restore reaches here only when the persisted record is also missing; the error text alone cannot tell it from
    // readSession "runtime not yet active", so both layers of state and the wait elapsed are persisted.
    context.logger?.warn("Forge Protocol session resume found no persisted record", {
      activeBeforeWait,
      activeSessionCount: context.sessions.size,
      durationMs: Math.max(0, Date.now() - resumeStartedAt),
      event: "forge_protocol.session.resume_persisted_missing",
      hasSessionStore: Boolean(context.deps.sessionStore),
      module: "bootstrap.forge_protocol",
      sessionId: params.sessionId,
    });
    throw new ProtocolRequestError(
      forgeProtocolErrorCodes.sessionUnavailable,
      `Session not found: ${params.sessionId}`,
    );
  }
  session = await repairLegacyRemoteSessionWorkspaceForResume(context, session);
  // A V4 historical-session cold subscribe passing only sessionId rebuilds from storage: if a remote session rebuilt its workspace from the directory alone,
  // identity would degrade to a path key and miss the provider registry isolated by workspaceID.
  // When the Host carries a local workspace, only its identity is taken; the execution path still uses the stored cwd (managed-worktree tasks).
  const workspace = resolveResumeWorkspaceRef(params.workspace, {
    ...(session.workspaceID ? { workspaceID: String(session.workspaceID) } : {}),
    ...(session.path ? { path: session.path } : {}),
    directory: session.directory,
  });
  let persistedMessages =
    options.persistedMessages ?? (await readPersistedSessionMessages(context, params.sessionId));
  const mode = derivePersistedSessionMode(persistedMessages);
  // A resume request carries no shell settings; cold restore reads the current settings from the Host through the app resume entry.
  const record = await materializeSessionRecord(
    context,
    {
      ...params,
      mode,
      // The model is restored only by the App one-way migration/current entry; a selection must not be pre-constructed from messages or a caller hint.
      model: undefined,
      ...(session.parentID ? { parentSessionId: String(session.parentID) } : {}),
      // resume once dropped the persisted taskType and createRecord fell back to the default
      // "interactive". Resumed workflow_child / subagent_child sessions then passed the
      // isTaskListSessionType filter and leaked into sessions-index via getSessionWorkspaceId,
      // growing fake "workflow actor actor#N@k" tasks in the desktop task list, and the task-index syncer
      // kept issuing session/resume to them. The fork path has always carried taskType; this path must carry it too.
      taskType: session.taskType,
      workspace,
    },
    params.sessionId as SessionId,
    true,
    { kind: "host" },
    session.traceID ? { traceId: session.traceID } : undefined,
  );
  // createRecord hardwired createdAt/updatedAt to Date.now() - resuming an old session
  // made sessions-index treat it as just-created (with the pre-hydration empty title, the sidebar
  // showed the original session gone and a "new task just now" appearing). The restore path backfills the store real times.
  if (session.time?.created) record.createdAt = session.time.created;
  if (session.time?.updated) record.updatedAt = session.time.updated;
  record.lastOutcome = session.lastOutcome;
  context.assertServing?.();
  const resumeResult = await runSessionModelConfigMutation(record.app, async () => {
    const result = options.reusePersistedMessages
      ? await record.app.resume({ persistedMessages })
      : await record.app.resume();
    // Keep the cold-restore original selection for projection and input-admission revalidation; an unavailable model is not bound to the Runtime directly.
    record.restoredModelSelection = result.modelSelection;
    return result;
  });
  if (options.reusePersistedMessages && resumeResult.persistedMessagesReloadRequired) {
    persistedMessages = await readPersistedSessionMessages(context, params.sessionId);
  }
  context.logger?.info("Forge Protocol session resume completed", {
    activeSessionCount: context.sessions.size,
    durationMs: Math.max(0, Date.now() - resumeStartedAt),
    event: "forge_protocol.session.resume_completed",
    module: "bootstrap.forge_protocol",
    persistedMessageCount: persistedMessages.length,
    sessionId: params.sessionId,
    traceId: record.traceContext.traceId,
  });
  context.assertServing?.();
  return {
    knownSession: session,
    record,
    ...(options.reusePersistedMessages ? { persistedMessages } : {}),
  };
}

export async function resumeSession(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionResumeParamsSchema, rawParams);
  const activated = await activateSessionForResume(context, params);
  return await snapshot(context, activated.record, activated.knownSession);
}

async function repairLegacyRemoteSessionWorkspaceForResume(
  context: ForgeProtocolAgentServerContext,
  session: SessionInfo,
): Promise<SessionInfo> {
  const legacyRemote = resolveLegacyRemoteSessionWorkspace(context, session);
  if (!legacyRemote || !context.deps.sessionStore?.repairLegacyRemoteSessionWorkspace)
    return session;
  const legacyWorkspaceDirectory = session.path ?? session.directory;

  const repaired = await context.deps.sessionStore.repairLegacyRemoteSessionWorkspace({
    sessionID: session.id,
    projectID: projectIdFromDirectory(legacyRemote.workspacePath),
    legacyWorkspaceDirectory,
    workspaceID: legacyRemote.workspaceIdentity,
    workspacePath: legacyRemote.workspacePath,
  });
  // After the atomic fix returned false, the runtime was still materialized with the old directory/path, ending with tools
  // executing in the wrong cwd. The original persisted facts must be read here; an in-memory path fix on an existing identity must not masquerade as persisted.
  const refreshed = await context.deps.sessionStore.getSession(session.id);
  const repairPersisted =
    refreshed?.workspaceID === legacyRemote.workspaceIdentity &&
    refreshed.directory === legacyRemote.workspacePath &&
    refreshed.path === legacyRemote.workspacePath;
  if (!repairPersisted) {
    context.logger?.warn("legacy remote session workspace repair was not persisted", {
      event: "forge_protocol.session_resume.legacy_remote_workspace_repair_rejected",
      legacyWorkspaceDirectory,
      legacyWorkspaceIdentity: legacyRemote.workspaceIdentity,
      module: "bootstrap.forge_protocol",
      repaired,
      sessionId: session.id,
      workspacePath: legacyRemote.workspacePath,
    });
    throw createCoreError(
      CoreErrorType.SessionCorrupted,
      "Legacy remote session workspace repair was not persisted",
      {
        context: {
          directory: refreshed?.directory ?? session.directory,
          path: refreshed?.path ?? session.path,
          reason: "legacy_remote_session_workspace_repair_rejected",
          sessionId: session.id,
          workspaceIdentity: legacyRemote.workspaceIdentity,
        },
        recoverable: true,
      },
    );
  }
  if (repaired) {
    context.logger?.info("legacy remote session workspace repaired", {
      event: "forge_protocol.session_resume.legacy_remote_workspace_repaired",
      legacyWorkspaceDirectory,
      legacyWorkspaceIdentity: legacyRemote.workspaceIdentity,
      module: "bootstrap.forge_protocol",
      sessionId: session.id,
      workspacePath: legacyRemote.workspacePath,
    });
  }
  // Core resumeFromStore re-reads the database; a NULL identity fix must be persisted first, not only change the bootstrap in-memory value.
  return refreshed;
}

/** The pre-check and the atomic fix share the exact recognition rule; recognition itself is read-only and must not rewrite history early. */
function resolveLegacyRemoteSessionWorkspace(
  context: ForgeProtocolAgentServerContext,
  session: SessionInfo,
) {
  const directory = session.path ?? session.directory;
  return !session.workspaceID && session.directory === directory
    ? resolveLegacyRemoteWorkspace(context, directory)
    : null;
}

function resolveLegacyRemoteWorkspace(
  context: ForgeProtocolAgentServerContext,
  legacyWorkspaceDirectory: string,
): { workspaceIdentity: WorkspaceId; workspacePath: string } | null {
  const currentWorkspacePath = context.deps.cwd ?? process.cwd();
  const direct = parseRemoteWorkspaceIdentity(legacyWorkspaceDirectory);
  if (direct?.kind === "wsl" && direct.workspacePath === currentWorkspacePath) {
    return {
      workspaceIdentity: legacyWorkspaceDirectory as WorkspaceId,
      workspacePath: direct.workspacePath,
    };
  }

  const identityPrefix = currentWorkspacePath === "/" ? "/" : `${currentWorkspacePath}/`;
  if (!legacyWorkspaceDirectory.startsWith(identityPrefix)) return null;
  const embeddedIdentity = legacyWorkspaceDirectory.slice(identityPrefix.length);
  const embedded = parseRemoteWorkspaceIdentity(embeddedIdentity);
  if (
    embedded?.kind !== "wsl" ||
    `${identityPrefix}${embeddedIdentity}` !== legacyWorkspaceDirectory ||
    embedded.workspacePath !== currentWorkspacePath
  ) {
    return null;
  }

  // Only the exact shape assembled directly from the current app-server cwd is accepted; no fuzzy search for a remote: prefix in arbitrary paths.
  return {
    workspaceIdentity: embeddedIdentity as WorkspaceId,
    workspacePath: embedded.workspacePath,
  };
}

/**
 * Whether a local session directory belongs to the workspace (docs/git/worktree.md section 9.3 attribution). Cold restore / activation validation and
 * the local cold list, sessionsIndex/reconcile share this one function; copies must not diverge:
 * - the same real directory as the workspace (including case differences);
 * - cwd is a managed worktree, the strict resolver mapping back to that real directory;
 * - cwd is a deleted managed worktree (the filesystem cannot prove it) - only then the projectID persisted at creation is the fallback.
 * Fix reason: cold restore once string-compared the resolver result (realpath, on-disk true case) against the workspace key (preserving the user-entered
 * case); a case difference or a deleted worktree reported project.session-lineage-invalid.
 * projectID is a lossy slug and different projects can collide ("my project" vs "my-project"); it cannot serve as a general attribution
 * proof, or a session of another project could execute under the current key (MR !3520 review CR-01).
 */
export async function isLocalSessionDirectoryInWorkspace(
  context: Pick<ForgeProtocolAgentServerContext, "deps">,
  session: { directory: string; projectID?: string },
  workspacePath: string,
): Promise<boolean> {
  if (session.directory === workspacePath) return true;
  const relation = await classifyLocalSessionDirectory({
    directory: session.directory,
    workspacePath,
    ...(context.deps.env ? { env: context.deps.env } : {}),
  });
  if (relation === "same" || relation === "worktree") return true;
  return (
    relation === "removed-worktree" &&
    session.projectID !== undefined &&
    session.projectID === projectIdFromDirectory(workspacePath)
  );
}

async function isSameSessionWorkspacePath(
  context: ForgeProtocolAgentServerContext,
  storedPath: string,
  workspace: SparkWorkspaceRef,
  projectID?: string,
): Promise<boolean> {
  if (
    storedPath === workspace.workspacePath ||
    (isAbsolute(storedPath) &&
      isAbsolute(workspace.workspacePath) &&
      resolve(storedPath) === resolve(workspace.workspacePath))
  )
    return true;
  if (workspace.workspaceIdentity?.trim() || workspace.workspaceKey.startsWith("remote:"))
    return false;
  // A managed worktree cwd does not equal the project workspace; a local workspace key is the project directory. The stored cwd and
  // the requested execution path must both prove project membership by the unified attribution rule; attribution validation must not be dropped
  // nor arbitrary different directories treated as legal cold-restore/activation requests.
  return (
    (await isLocalSessionDirectoryInWorkspace(
      context,
      { directory: storedPath, ...(projectID ? { projectID } : {}) },
      workspace.workspaceKey,
    )) &&
    (await isLocalSessionDirectoryInWorkspace(
      context,
      { directory: workspace.workspacePath },
      workspace.workspaceKey,
    ))
  );
}

async function resolvePersistedDirectorySession(
  context: ForgeProtocolAgentServerContext,
  session: SessionInfo,
  workspace: SparkWorkspaceRef,
  resolveOwner: boolean,
): Promise<SessionInfo | null> {
  const expectedKey = workspace.workspaceIdentity?.trim() || workspace.workspacePath;
  const visited = new Set<string>();
  let current: SessionInfo | null = session;
  while (current && current.time.deleted === undefined && !visited.has(current.id)) {
    visited.add(current.id);
    // Old WSL records must first have attribution interpreted by the original fix rules, or the new pre-check would block data that was recoverable.
    const legacy = resolveLegacyRemoteSessionWorkspace(context, current);
    const identity = current.workspaceID?.trim() || legacy?.workspaceIdentity;
    const path = legacy?.workspacePath ?? (current.path || current.directory);
    const key = identity || path;
    const auxiliary = isAuxiliarySessionKind(current.taskType);
    // An old root once persisted a normalized cwd; tolerated only when lexically equivalent to an absolute path of the target OS, the identity key is never rewritten.
    const samePath = await isSameSessionWorkspacePath(context, path, workspace, current.projectID);
    const sameIdentity =
      key === expectedKey || (!identity && !workspace.workspaceIdentity?.trim() && samePath);
    if (samePath && sameIdentity && (!resolveOwner || !auxiliary)) return current;
    // A historical child execution cwd cannot override the full parent chain; explicit identity, missing parent, deletion and cycles still cannot cross attribution.
    if (!auxiliary || !current.parentID || (identity && (!sameIdentity || !samePath))) return null;
    current = (await context.deps.sessionStore?.getSession(current.parentID)) ?? null;
  }
  return null;
}

/** Validate existing-session attribution before activation; restart must call it before releasing the old instance. */
export async function validateSessionActivationWorkspace(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
  workspace?: SparkWorkspaceRef,
): Promise<void> {
  if (!workspace) return; // Legacy protocol calls still get their context from the persisted record.
  const active = context.sessions.get(sessionId);
  if (active) {
    // Equal keys do not guarantee equal explicit identity; validate field by field like in-flight operations, so a wrong request cannot close the original instance.
    if (
      active.workspace.workspaceKey !== workspace.workspaceKey ||
      !(await isSameSessionWorkspacePath(context, active.workspace.workspacePath, workspace)) ||
      active.workspace.workspaceIdentity !== workspace.workspaceIdentity ||
      active.workspace.remoteSessionId !== workspace.remoteSessionId
    )
      throw new Error("project.session-lineage-invalid");
    return;
  }
  const session = await getPersistedSession(context, sessionId);
  if (
    !session ||
    !(await resolvePersistedDirectorySession(
      context,
      session,
      workspace,
      context.sessionDirectorySourceEnabled === true,
    ))
  )
    throw new Error("project.session-lineage-invalid");
}

export async function listSessions(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionListParamsSchema, rawParams ?? {});
  const store = context.deps.sessionStore;
  // An explicit-ID query reads only the persisted identity, for the Host to repair old indexes; runtime must not be activated just to recognize a child.
  const candidates = params.sessionIds
    ? await Promise.all(params.sessionIds.map((id) => store?.getSession(id as SessionId) ?? null))
    : store
      ? await store.listSessions({
          directory: params.workspace?.workspacePath,
          limit: params.limit ?? 50,
          taskTypes: [...TASK_LIST_SESSION_TYPES],
        })
      : [];
  const scoped = await Promise.all(
    candidates.map(async (session) => {
      if (!session || session.time.deleted !== undefined) return null;
      const includeDirectorySource = Boolean(
        params.sessionIds && context.sessionDirectorySourceEnabled,
      );
      const source = params.workspace
        ? await resolvePersistedDirectorySession(
            context,
            session,
            params.workspace,
            includeDirectorySource,
          )
        : session;
      if (!source) return null;
      return {
        session,
        directorySessionId:
          includeDirectorySource && params.workspace ? String(source.id) : undefined,
      };
    }),
  );
  const stored = scoped.filter((entry) => entry !== null);
  const storedIds = new Set(stored.map(({ session }) => String(session.id)));
  const sessions = stored.map(({ session, directorySessionId }) => ({
    ...mapSessionInfo({
      session,
      workspace:
        params.workspace ?? buildWorkspaceRef({ workspacePath: session.path ?? session.directory }),
    }),
    ...(directorySessionId ? { directorySessionId } : {}),
  }));
  if (params.sessionIds) return { sessions };
  for (const record of context.sessions.values()) {
    if (record.persistence === "deferred") continue;
    if (!isTaskListSessionType(record.taskType)) continue;
    if (storedIds.has(record.app.sessionId)) continue;
    if (params.workspace && params.workspace.workspaceKey !== record.workspace.workspaceKey)
      continue;
    sessions.push(
      mapSessionInfo({
        app: record.app,
        workspace: record.workspace,
        taskType: record.taskType,
        parentSessionId: record.parentSessionId,
      }),
    );
  }
  return { sessions };
}

export async function listSessionSubagents(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  persistedMessages?: MessageWithParts[],
  includeAllEnded = false,
) {
  const params = parseParams(sparkSessionSubagentsParamsSchema, rawParams ?? {});
  const store = context.deps.sessionStore;
  const liveParent = context.sessions.get(params.sessionId);
  if (!store) {
    return {
      parentMessageIdsByChildId: undefined as Record<string, string[]> | undefined,
      revision: liveParent?.stateRevision ?? 0,
      childSessionIds: [],
      running: [],
      ended: { total: 0, items: [] },
    };
  }

  const parentSession = await store.getSession(params.sessionId as SessionId);
  if (!parentSession) {
    // Diagnostics: hydrate reuses subtask seed reads; if the task index or an old ACP task left an invalid ID,
    // "persisted record not found" gets wrapped as v4.hydrate here, so the call stage must be logged instead of only the error text.
    context.logger?.warn("Forge Protocol session subagents has no persisted parent", {
      activeSessionCount: context.sessions.size,
      activeSession: Boolean(liveParent),
      event: "forge_protocol.session.persisted_missing",
      module: "bootstrap.forge_protocol",
      operation: "session_subagents",
      sessionId: params.sessionId,
    });
    throw new ProtocolRequestError(
      forgeProtocolErrorCodes.sessionUnavailable,
      `Session not found: ${params.sessionId}`,
    );
  }
  const messages = persistedMessages ?? (await store.messages({ sessionID: parentSession.id }));
  const parentEvents = liveParent
    ? await liveParent.eventStore.getEvents(parentSession.id).catch(() => [])
    : [];
  const childSessionIds = collectSubagentChildSessionIds(parentSession, messages, parentEvents);
  const childEntries = await Promise.all(
    childSessionIds.map(async (childSessionId) => {
      const childSession = await store.getSession(childSessionId as SessionId);
      if (!childSession || childSession.taskType !== "subagent_child") return null;
      const childMessages = await store.messages({
        sessionID: childSession.id,
      });
      const liveChild = context.sessions.get(childSessionId);
      const childProjection = liveChild
        ? await liveChild.app.runtime.getProjection().catch(() => undefined)
        : undefined;
      return { childMessages, childProjection, childSession, childSessionId };
    }),
  );
  const persistedChildren = childEntries.filter(
    (entry): entry is NonNullable<typeof entry> => entry !== null,
  );
  const parentProjection = liveParent
    ? await liveParent.app.runtime.getProjection().catch(() => undefined)
    : undefined;
  const runtimeStartedAt = performance.timeOrigin;
  const previousRuntimeRunMetadata = await loadPreviousRuntimeRunMetadata({
    parentSession,
    messages,
    parentEvents,
    runtimeStartedAt,
    // Same directory rule as the create-app write; config is parsed only when the launch ACK carries no output_file.
    resolveOutputRootDir: () => {
      try {
        const configResult = createConfig({
          env: context.deps.env,
          workingDirectory: parentSession.directory,
        });
        return getSubagentOutputRootDir(
          getCliStorageRoot(resolvePath(configResult.config.storage.dir)),
        );
      } catch {
        return undefined;
      }
    },
  }).catch(() => new Map());
  const projection = projectSessionSubagents({
    revision: liveParent?.stateRevision ?? parentSession.time.updated,
    parentSession,
    messages,
    childSessionsById: new Map(
      persistedChildren.map((entry) => [entry.childSessionId, entry.childSession]),
    ),
    childMessagesById: new Map(
      persistedChildren.map((entry) => [entry.childSessionId, entry.childMessages]),
    ),
    childProjectionsById: new Map(
      persistedChildren.flatMap((entry) =>
        entry.childProjection ? [[entry.childSessionId, entry.childProjection]] : [],
      ),
    ),
    ...(parentProjection ? { parentProjection } : {}),
    ...(parentEvents.length > 0 ? { parentEvents } : {}),
    runtimeStartedAt,
    previousRuntimeRunMetadata,
  });
  const ended = paginateEndedSubagents(projection.ended, {
    cursor: params.endedCursor,
    limit: params.endedLimit,
  });
  return {
    ...(includeAllEnded
      ? {
          parentMessageIdsByChildId: collectSubagentParentMessageIds(
            parentSession,
            messages,
            parentEvents,
          ),
        }
      : {}),
    revision: projection.revision,
    childSessionIds: persistedChildren.map((entry) => entry.childSessionId),
    running: projection.running,
    ended: {
      total: projection.ended.length,
      items: includeAllEnded ? projection.ended : ended.items,
      ...(!includeAllEnded && ended.nextCursor ? { nextCursor: ended.nextCursor } : {}),
    },
  };
}

const APP_USAGE_RANGE_DAYS: Record<string, number> = { "7d": 7, "30d": 30 };

export async function getUsageStats(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkUsageStatsParamsSchema, rawParams ?? {});
  const timeZone = params.timeZone ?? "UTC";
  const until = Date.now();
  const tzOffsetMs = resolveTzOffsetMs(timeZone, until);
  const rangeDays = APP_USAGE_RANGE_DAYS[params.range] ?? 30;
  const since = params.range === "all" ? 0 : until - rangeDays * 86_400_000;
  const buildOptions = {
    range: params.range,
    timeZone,
    tzOffsetMs,
    generatedAt: until,
    since,
    until,
  };

  // SessionStorePort and UsageStorePort are separate interfaces, but the actual store implements both;
  // access the read-only aggregation methods with the core/usage-observability runtime narrowing.
  const usageStore = context.deps.sessionStore as Partial<UsageStorePort> | undefined;
  if (!usageStore?.queryAppUsage) {
    // No usage store (should not happen): return an empty snapshot instead of throwing, so the UI can show an empty state.
    return buildAppUsageSnapshot(
      {
        totals: {
          totalTokens: 0,
          inputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          cacheCreationTokens: 0,
          cacheReadTokens: 0,
          modelRequestCount: 0,
          modelErrorCount: 0,
          avgTimeToFirstTokenMs: null,
        },
        turnTotals: {
          totalSessions: 0,
          totalTurns: 0,
          avgTurnDurationMs: null,
          longestSessionMs: 0,
        },
        toolTotals: { toolCallCount: 0, toolErrorCount: 0 },
        models: [],
        tools: [],
        days: [],
        dayModels: [],
      },
      buildOptions,
    );
  }

  const result = await usageStore.queryAppUsage({ since, until, tzOffsetMs });
  return buildAppUsageSnapshot(result, buildOptions);
}

export async function readSession(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionReadParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId, {
    deliveryKind: params.deliveryKind,
    operation: "session_read",
  });
  record.deliveryKind = params.deliveryKind ?? record.deliveryKind;
  const result = await snapshot(context, record, undefined, {
    contentProfile: params.contentProfile,
    messageLimit: params.messageLimit,
    modelAvailability: "current",
  });
  // A task-index resync needs only title/search text/visibility/status; a single full-history row can reach ~15MB and saturate host stdio;
  // bodies not involved in derivation are trimmed at read; input/metadata are kept until todo computation finishes, then the final protocol trim runs.
  return params.contentProfile === "index" ? elideSessionSnapshotForIndex(result) : result;
}

/**
 * The narrow read of V4 cold-restore usage: reuses the legacy snapshot meter computation but maps no full protocol snapshot.
 */
export async function readSessionContextUsage(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
  persistedMessages?: MessageWithParts[],
) {
  const record = context.sessions.get(sessionId);
  if (!record) return undefined;
  const [resolvedPersistedMessages, session, events] = await Promise.all([
    persistedMessages ?? readSessionMessages(context, record),
    getPersistedSession(context, sessionId),
    record.eventStore.getEvents(sessionId as SessionId),
  ]);
  // Keep the legacy buildSessionSnapshot read order: pin the persistent facts first, then read the runtime
  // projection. A first subscribe during a run, coinciding with ModelComplete/rewind, must not pull the projection
  // ahead into a parallel phase by the narrow read, creating a new cross-water-level combination.
  const projection = await record.app.runtime.getProjection();
  const messages = projectActiveSessionMessages(
    resolvedPersistedMessages,
    session,
    events.filter((event) => event.type === SessionEventType.RewindTriggered),
  );
  return resolveSessionContextUsage({
    messages,
    persistedContextUsageBreakdownEvents: events,
    projection,
  });
}

export async function readMessages(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionMessagesParamsSchema, rawParams);
  // Bug root cause: forward serves only session-control ReadSession, but this required a session unconditionally; a cold session (one the user
  // only referenced via #sess and never opened) had no active record and threw sessionUnavailable, which the Host compressed into
  // "App control failed"; the summary view of the same reference needs no runtime, so it read fine while the body could not.
  // Spec 0.9: forward cold-reads from the session store when the record is missing, same baseline as a standalone CLI;
  // backward (desktop paged history) keeps its original behavior, still requiring an active record.
  const record =
    params.direction === "forward"
      ? context.sessions.get(params.sessionId)
      : requireSession(context, params.sessionId);
  const allMessages = record
    ? await readForwardVisibleMessages(context, record, params.direction)
    : await readColdVisibleMessages(context, params.sessionId);
  const afterMessageIndex = params.afterMessageId
    ? allMessages.findIndex((message) => String(message.info.id) === params.afterMessageId)
    : -1;
  // The forward cursor must hit; when not found (a rewind between two pages, say), error out instead of re-reading from the start and duplicating pages.
  if (params.direction === "forward" && params.afterMessageId && afterMessageIndex < 0)
    throw createCoreError(CoreErrorType.InvalidInput, "Message cursor is no longer available", {
      recoverable: true,
    });
  const messages = afterMessageIndex >= 0 ? allMessages.slice(afterMessageIndex + 1) : allMessages;
  // The App pages backward from the earliest message; if tail-truncation remained, the limit+1 probe would skip the first page and the messages after the cursor.
  // Only an explicit forward switches to taking the head; other consumers keep using the original recent-history window.
  const page =
    params.direction === "forward"
      ? messages.slice(0, params.limit)
      : limitMessages(messages, params.limit);
  // A cold read has no runtime to backfill data URLs for historical images; the forge-artifact:// references are kept (a hydrate failure keeps the original value too).
  // Both sides of ReadSession take only text parts; backfilling would only bloat the result (see the 32 KiB scene in spec 0.4).
  return {
    // The Core id/sessionID/messageID used to be returned directly; real clients with strict wire schemas therefore rejected whole pages of history.
    // Shares the full mapping with session/read, keeping media backfill and tool display metadata, and keeps filtering Agent-restore-only fields.
    messages: await mapSnapshotMessages(
      record?.app ?? {
        readToolResultArtifact: () => {
          throw new Error("Cold session read does not hydrate artifacts");
        },
      },
      page,
    ),
  };
}

async function readForwardVisibleMessages(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  direction: "forward" | "backward" | undefined,
): Promise<MessageWithParts[]> {
  const activeMessages = await readActiveSessionMessages(context, record);
  // forward serves only session-control ReadSession. Runtime reminders, environment info and interrupt markers at staging also land
  // as hidden user messages; without filtering first they would be returned as the user own words, and the paging limit and cursor would land on hidden messages.
  return direction === "forward"
    ? activeMessages.filter(isTranscriptVisibleMessage)
    : activeMessages;
}

/**
 * The active branch of a cold session: no active runtime means no in-memory rewind events; project by session.revert only,
 * same baseline as the standalone CLI readVisibleMessages. The read restores no runtime, claims no owner and changes no CLI fact.
 */
async function readColdVisibleMessages(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
): Promise<MessageWithParts[]> {
  const sessionStore = context.deps.sessionStore;
  const session = sessionStore ? await getPersistedSession(context, sessionId) : null;
  if (!sessionStore || !session || session.time.deleted)
    throw new ProtocolRequestError(
      forgeProtocolErrorCodes.sessionUnavailable,
      `Session is not available: ${sessionId}`,
    );
  const messages = await sessionStore.messages({ sessionID: sessionId as SessionId });
  return projectActiveSessionMessages(messages, session, []).filter(isTranscriptVisibleMessage);
}

export async function readEvents(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionEventsParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId);
  return {
    events: await readProtocolSessionEvents(context, record, record.deliveryKind, {
      afterSeq: params.afterSeq,
      limit: params.limit,
    }),
  };
}

export async function subscribeSession(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkSessionSubscribeParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId);
  record.deliveryKind = params.deliveryKind;
  // Compatibility guard: the old replayable stream has no unsubscribe RPC. Only a real subscribe is recorded here,
  // never reusing the deliveryKind that session/read writes, so an ordinary read cannot block resident reclamation forever.
  record.legacyStreamSubscribed = true;
  const events =
    params.afterSeq === undefined
      ? []
      : await readProtocolSessionEvents(context, record, record.deliveryKind, {
          afterSeq: params.afterSeq,
        });
  return {
    eventSeq: await getProtocolEventSeq(context, record, record.deliveryKind),
    events,
    sessionId: params.sessionId,
    snapshot: params.includeSnapshot
      ? await snapshot(context, record, undefined, {
          modelAvailability: "current",
        })
      : undefined,
  };
}

export async function sendPrompt(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionSendParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId);
  // The legacy input entry must keep the subagent read-only too, never bypassing V4 user-input admission.
  if (isReadonlyAgentSessionKind(record.taskType)) {
    throw new ProtocolRequestError(-32010, "Subagent sessions are read-only", {
      reasonCode: "guard.subagentReadOnly",
    });
  }
  assertExpectedRevision(record, params.expectedRevision);
  assertExpectedProviderRevision(context, record, params.expectedProviderRevision);
  if (record.activeAbortController) {
    context.logger?.warn("Forge Protocol session/send rejected: active prompt exists", {
      inputId: params.inputId,
      queryId: params.queryId,
      sessionId: params.sessionId,
      textLength: params.content.length,
      workspacePath: record.workspace.workspacePath,
    });
    throw new ProtocolRequestError(-32010, "A prompt is already running for this session");
  }
  if (record.restoreWarning) {
    throw new ProtocolRequestError(-32031, record.restoreWarning.message, {
      code: record.restoreWarning.type,
      sessionId: record.app.sessionId,
      workspace: record.workspace,
    });
  }
  // The legacy protocol entry has no V4 preflight; attachment-carrying phone remote-control / Bot input still goes here and must share the same model admission.
  assertLegacyTurnModelAvailable(record, {
    selection:
      params.modelSelection ??
      record.app.runtime.getSessionModelSelection() ??
      record.restoredModelSelection,
    modelExecution: params.modelExecution,
  });
  if (record.persistence === "deferred") {
    // A draft session before the first send enters neither sqlite; only when the user truly sends the first message
    // is it promoted to a normal session, letting later list/syncer/task index treat it as a real task.
    record.persistence = "immediate";
  }
  const abortController = new AbortController();
  record.activeAbortController = abortController;
  context.logger?.info("Forge Protocol session/send accepted", {
    attachmentCount: params.attachments?.length ?? 0,
    inputId: params.inputId,
    queryId: params.queryId,
    sessionId: params.sessionId,
    textLength: params.content.length,
    workspacePath: record.workspace.workspacePath,
  });
  const inputId = params.inputId ?? (params.modelSelection ? crypto.randomUUID() : undefined);
  // The legacy attachment payload also pins this selection through the same canonical intent, without changing Session first. Here it only borrows the
  // shared metadata constructor (not the V4 ACK/replay entry); without V4 admission the sequence stays the existing 0.
  const admittedModelSelection = resolveModelSelectionAtAdmission(
    record.app.runtime.getSessionModelSelection(),
    params,
  );
  const intent =
    admittedModelSelection && inputId
      ? inputIntentMetadata(
          {
            commandId: inputId,
            clientId: "legacy-session-send",
            sessionId: params.sessionId,
            type: "sendText",
            payload: {},
            issuedAt: Date.now(),
          },
          {
            text: params.content,
            requestedDelivery: "startNow",
            modelSelection: admittedModelSelection,
          },
        )
      : undefined;
  void runWithSessionResidencyFinalization(record, () =>
    runPromptTurnInBackground(context, record, {
      abortController,
      attachments: params.attachments,
      browserAmbientContext: params.browserAmbientContext,
      inputId,
      intent,
      modelExecution: params.modelExecution
        ? createModelExecutionContext(params.modelExecution)
        : undefined,
      queryId: (params.queryId ?? inputId) as QueryId | undefined,
      content: params.content,
      ...(params.automationId
        ? { automationId: params.automationId }
        : params.offPeakTaskId
          ? {
              offPeakTaskId: params.offPeakTaskId,
              ...(params.offPeakRunType ? { offPeakRunType: params.offPeakRunType } : {}),
            }
          : {}),
      toolDenylist: params.toolDenylist,
      botDeliveryTarget: params.botDeliveryTarget,
    }),
  ).catch(() => {
    // Background-turn errors are reported degraded through the status/event stream; here is the backstop against an unhandled rejection in the protocol process.
  });
  // session/send is only the protocol request "submit user input"; it cannot synchronously wait for the whole model round to complete.
  // Waiting for the first token or the whole round synchronously would trigger the host timeout on requests over 30s and block later session/resume, list and other protocol messages.
  // Here the input is ACKed on receipt, and the background turn keeps pushing progress through session event/state.updated.
  return afterPromptAccepted(context, record, "prompt_started");
}

export async function compactSession(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionCompactParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId);
  assertExpectedRevision(record, params.expectedRevision);
  const activeTurn = record.app.runtime.getActiveTurnInfo();
  if (activeTurn?.kind === "compact") {
    // A repeated `/compact` is a context-maintenance request for the same session; one arriving mid-compaction is dropped outright,
    // never entering the normal prompt/steer queue and never rendering as a failed compaction banner.
    return {
      response: "",
      snapshot: await snapshot(context, record, undefined, {
        modelAvailability: "current",
      }),
      compact: {
        state: "already_running" as const,
        ...(params.inputId ? { inputId: params.inputId } : {}),
      },
    };
  }
  ensureNoActiveTurn(record, "Cannot compact while a prompt is running");
  if (record.restoreWarning) {
    throw new ProtocolRequestError(-32031, record.restoreWarning.message, {
      code: record.restoreWarning.type,
      sessionId: record.app.sessionId,
      workspace: record.workspace,
    });
  }
  assertLegacyTurnModelAvailable(record, {
    selection: record.app.runtime.getSessionModelSelection() ?? record.restoredModelSelection,
  });
  const instructions = params.instructions?.trim();
  const command = instructions ? `/compact ${instructions}` : "/compact";
  const abortController = new AbortController();
  // The real model request of compact runs in the background, but Stop still interrupts it through record.activeAbortController.
  // If the controller were not registered here, the compacting model request would keep running to its natural end.
  record.activeAbortController = abortController;
  void runWithSessionResidencyFinalization(record, () =>
    runCompactTurnInBackground(context, record, {
      abortController,
      command,
      inputId: params.inputId,
    }),
  ).catch(() => {
    // Background compact errors are reported degraded through the compact timeline/state.updated; here is the backstop against unhandled rejection.
  });
  record.stateRevision++;
  record.updatedAt = Date.now();
  const acceptedSnapshot = await snapshot(context, record, undefined, {
    modelAvailability: "current",
  });
  emitStateUpdated(context, record, "compact_started", { status: "running" });
  return {
    response: "",
    snapshot: acceptedSnapshot,
    compact: {
      state: "accepted" as const,
      ...(params.inputId ? { inputId: params.inputId } : {}),
    },
  };
}

async function runCompactTurnInBackground(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  params: {
    abortController: AbortController;
    command: string;
    inputId?: string;
  },
): Promise<void> {
  const startedAt = Date.now();
  let mutationReason = "session_compacted";
  context.logger?.info("Forge Protocol background compact started", {
    inputId: params.inputId,
    sessionId: record.app.sessionId,
    workspacePath: record.workspace.workspacePath,
  });
  try {
    await record.app.submitPrompt(params.command, {
      abortSignal: params.abortController.signal,
      inputId: params.inputId,
    });
    context.logger?.info("Forge Protocol background compact completed", {
      durationMs: Date.now() - startedAt,
      inputId: params.inputId,
      sessionId: record.app.sessionId,
      workspacePath: record.workspace.workspacePath,
    });
  } catch (error) {
    mutationReason = params.abortController.signal.aborted
      ? "session_compact_cancelled"
      : "session_compact_failed";
    context.logger?.warn("Forge Protocol background compact failed", {
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
      inputId: params.inputId,
      sessionId: record.app.sessionId,
      workspacePath: record.workspace.workspacePath,
    });
  } finally {
    if (record.activeAbortController === params.abortController) {
      // After compact ends, the active lock must be released before broadcasting state, or a queued prompt
      // or a later `/compact` would briefly hit the old controller at the ready boundary.
      record.activeAbortController = undefined;
    }
  }
  await afterStateMutation(context, record, mutationReason);
}

export async function goalSession(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionGoalParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId);
  assertExpectedRevision(record, params.expectedRevision);
  // /goal is a goal-state write, not a normal prompt; except pause, executing it mid-run would bypass the frontend queue and pollute the current turn.
  // pause is the control-face command for the user to explicitly stop an active goal; it must be able to interrupt the current assistant turn or verifier.
  const goalPauseMayInterruptActiveTurn = params.action === "pause";
  if (!goalPauseMayInterruptActiveTurn) {
    ensureNoActiveTurn(record, "Cannot manage goals while a prompt is running");
  }

  if (
    !record.app.readTarget ||
    !record.app.setTarget ||
    !record.app.updateTargetStatus ||
    !record.app.clearTarget
  ) {
    return {
      response: "Goal management is not available in this client.",
      snapshot: await snapshot(context, record),
      startedTurn: false,
    };
  }

  if (params.action === "show") {
    return {
      response: formatGoalSummary(await record.app.readTarget()),
      snapshot: await snapshot(context, record),
      startedTurn: false,
    };
  }

  if (params.action === "pause") {
    const activeAbortController = record.activeAbortController;
    const target = await record.app.updateTargetStatus("paused");
    if (target && activeAbortController) {
      context.logger?.info("Forge Protocol goal pause aborting active turn", {
        inputId: params.inputId,
        sessionId: params.sessionId,
        targetId: target.targetID,
        workspacePath: record.workspace.workspacePath,
      });
      activeAbortController.abort(new Error("Forge Protocol goal paused"));
    }
    const snapshotAfterGoal = await afterStateMutation(context, record, "goal_paused");
    return {
      // pause is a state-control action, and the UI already reflects the result through the goal panel and runtime convergence;
      // returning "Goal paused Objective..." would render as a meaningless assistant bubble and re-expose the goal body.
      response: target ? "" : "No goal to pause.",
      snapshot: snapshotAfterGoal,
      startedTurn: false,
    };
  }

  if (params.action === "resume") {
    if (!(await record.app.readTarget())) {
      return {
        response: "No goal to resume.",
        snapshot: await snapshot(context, record),
        startedTurn: false,
      };
    }
    // Bug root cause: model admission once sat in the continuation phase; the goal state had already changed to active while the request failed with modelUnavailable,
    // the caller treated it as a failure while the goal had changed, and nothing was broadcast. Admission must precede any goal write (same order as V4 resumeGoal).
    const continuation = resolveLegacyGoalContinuation(record);
    assertLegacyGoalModelAvailable(record, continuation);
    const target = await record.app.updateTargetStatus("active");
    if (!target) {
      return {
        response: "No goal to resume.",
        snapshot: await snapshot(context, record),
        startedTurn: false,
      };
    }
    return await continueGoalAfterChange(context, record, {
      continuation,
      inputId: params.inputId,
      reason: "goal_resumed",
      target,
      title: "Goal resumed",
    });
  }

  if (params.action === "clear") {
    const cleared = await record.app.clearTarget();
    const snapshotAfterGoal = await afterStateMutation(context, record, "goal_cleared");
    return {
      response: cleared ? "Goal cleared." : "No goal to clear.",
      snapshot: snapshotAfterGoal,
      startedTurn: false,
    };
  }

  const objective = params.objective?.trim() ?? "";
  if (objective.length === 0) {
    return {
      response:
        params.action === "replace"
          ? "Usage: /goal replace <objective>"
          : "Usage: /goal <objective>",
      snapshot: await snapshot(context, record),
      startedTurn: false,
    };
  }

  // `/goal <new goal>` in the App input box is a new goal the user explicitly submitted; with an existing goal, demanding
  // replace would leave the user believing the goal changed while the database kept the old one. Here a repeated set is converged to replace semantics.
  const replacesExistingGoal =
    params.action === "replace" || Boolean(await record.app.readTarget());

  // Same as resume: a set / replace that will continue the run does model admission first, then writes the goal; on failure goal and history stay as they were.
  const continuation = resolveLegacyGoalContinuation(record);
  assertLegacyGoalModelAvailable(record, continuation);
  const target = await record.app.setTarget({ objective, status: "active" });
  return await continueGoalAfterChange(context, record, {
    continuation,
    inputId: params.inputId,
    reason: replacesExistingGoal ? "goal_replaced" : "goal_set",
    target,
    title: "Goal active",
  });
}

export async function forkSession(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionForkParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId);
  assertExpectedRevision(record, params.expectedRevision);
  ensureNoActiveTurn(record, "Cannot fork while a prompt is running");
  const forkTarget = await resolveForkTarget(context, record, params.target);
  const parentMode = record.app.getMode();
  const parentModel = record.app.getModel();
  const parentThoughtLevel = record.app.getThoughtLevel();
  const fork = await record.app.forkFromCheckpoint({
    targetCheckpointId: forkTarget.targetCheckpointId,
    targetMessageId: forkTarget.targetMessageId,
  });
  return await registerForkedSession(context, record, fork, {
    runtimeConfig: {
      mode: parentMode,
      model: parentModel,
      thoughtLevel: parentThoughtLevel,
    },
    inheritLatestTarget: true,
  });
}

/**
 * After the core copy completes, only the child record is registered. A V4 running fork reuses this host lifecycle
 * but never enters the forkSession active-turn guard / workspace fork; runtimeConfig can be pinned at the fork point.
 */
export async function registerForkedSession(
  ...args: Parameters<typeof registerForkedSessionRuntime>
) {
  const [context, record, fork] = args;
  let result: Awaited<ReturnType<typeof registerForkedSessionRuntime>> | undefined;
  await getSessionLifecycle(context).initialize(
    fork.forkedSessionId,
    async () => {
      result = await registerForkedSessionRuntime(...args);
    },
    record.workspace,
  );
  if (!result) throw new Error("Fork runtime already initialized");
  return result;
}

async function registerForkedSessionRuntime(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  fork: Awaited<ReturnType<ForgeProtocolSessionRecord["app"]["forkFromCheckpoint"]>>,
  options: {
    runtimeConfig: {
      mode: CollaborationMode;
      model: string;
      thoughtLevel?: string;
      followupMode?: "queue" | "guide";
    };
    inheritLatestTarget: boolean;
  },
) {
  const parentMode = options.runtimeConfig.mode;
  const parentModel = options.runtimeConfig.model;
  const parentThoughtLevel = options.runtimeConfig.thoughtLevel;
  const parentFollowupMode = options.runtimeConfig.followupMode;
  const forkedSession = await getPersistedSession(context, fork.forkedSessionId);
  if (!forkedSession) {
    throw new Error(`Persisted child session not found: ${fork.forkedSessionId}`);
  }
  const forkRecord = await materializeSessionRecord(
    context,
    {
      sessionId: fork.forkedSessionId,
      mode: parentMode,
      // Copying history is allowed with no bound parent session too; no default model may be chosen nor an empty string parsed for the fork.
      model: optionalModelSelectionFromString(parentModel),
      ...(fork.parentSessionId ? { parentSessionId: fork.parentSessionId } : {}),
      taskType: forkedSession.taskType,
      // The child session belongs to the parent session workspace; the execution path takes the child persisted cwd. Forking into a managed worktree
      // makes the two differ (docs/git/worktree.md section 8.2); under a normal fork it equals the parent path.
      workspace: resolveResumeWorkspaceRef(record.workspace, {
        ...(forkedSession.path ? { path: forkedSession.path } : {}),
        directory: forkedSession.directory,
      }),
    },
    fork.forkedSessionId as SessionId,
    true,
    { kind: "inherit", parent: record },
  );
  context.assertServing?.();
  await runSessionModelConfigMutation(forkRecord.app, async () => {
    // A fork is a branch of the parent runtime state; copying only messages would restore the new record from workspace defaults,
    // and the forked current model/mode would be overridden by the latest defaults. Parent session settings are explicitly inherited here before resume.
    if (forkRecord.app.getMode() !== parentMode) {
      await forkRecord.app.setMode(parentMode);
      forkRecord.stateRevision++;
    }
    if (parentModel && forkRecord.app.getModel() !== parentModel) {
      await forkRecord.app.setModel(parentModel);
      forkRecord.stateRevision++;
    }
    if (parentThoughtLevel && forkRecord.app.getThoughtLevel() !== parentThoughtLevel) {
      await forkRecord.app.setThoughtLevel(parentThoughtLevel);
      forkRecord.stateRevision++;
    }
    if (parentFollowupMode && parentFollowupMode !== "queue") {
      await forkRecord.app.setFollowupMode(parentFollowupMode);
      forkRecord.stateRevision++;
    }
  });
  if (options.inheritLatestTarget) {
    await inheritForkedSessionTarget(context, record, forkRecord, fork.forkedSessionId);
  }
  await forkRecord.app.resume();
  context.assertServing?.();
  return {
    forkedSessionId: fork.forkedSessionId,
    parentSessionId: fork.parentSessionId,
    targetMessageId: fork.targetMessageId,
    targetCheckpointId: fork.targetCheckpointId,
    response: fork.response,
    snapshot: await snapshot(context, forkRecord, forkedSession),
  };
}

async function inheritForkedSessionTarget(
  context: ForgeProtocolAgentServerContext,
  parentRecord: ForgeProtocolSessionRecord,
  forkRecord: ForgeProtocolSessionRecord,
  forkedSessionId: string,
) {
  const parentTarget = await parentRecord.app.readTarget();
  if (!parentTarget || !context.deps.sessionStore) {
    return;
  }
  const existingChildTarget = await context.deps.sessionStore.readTarget({
    sessionID: forkedSessionId as SessionId,
  });
  if (existingChildTarget) {
    return;
  }
  if (!context.deps.sessionStore.cloneTargetForFork) {
    return;
  }

  // core fork now copies goal state; bootstrap keeps only the backstop for old app/fake app.
  // setTarget must not create a new targetId, or the verifier timeline would detach from the copied transcript.
  await context.deps.sessionStore.cloneTargetForFork({
    sessionID: forkedSessionId as SessionId,
    source: parentTarget,
    status: parentTarget.status,
  });
  forkRecord.stateRevision++;
  forkRecord.updatedAt = Date.now();
}

async function runPromptTurnInBackground(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  params: {
    abortController: AbortController;
    intent?: SendInputOptions["intent"];
    modelExecution?: SendInputOptions["modelExecution"];
    attachments?: unknown[];
    browserAmbientContext?: {
      tabCount: number;
      currentUrl?: string;
    };
    inputId?: string;
    queryId?: QueryId;
    content: string;
    toolDenylist?: readonly string[];
    botDeliveryTarget?: SparkAutomationBotDeliveryTarget;
  } & TurnBackgroundAttribution,
): Promise<void> {
  const startedAt = Date.now();
  context.logger?.info("Forge Protocol background turn started", {
    inputId: params.inputId,
    queryId: params.queryId,
    sessionId: record.app.sessionId,
    textLength: params.content.length,
    workspacePath: record.workspace.workspacePath,
  });
  let mutationReason = "prompt_completed";
  const previousAutomationId = record.activeAutomationId;
  const previousOffPeakTaskId = record.activeOffPeakTaskId;
  const previousBotDeliveryTarget = record.activeBotDeliveryTarget;
  const activeAutomationId = resolvePromptTurnAutomationId(params);
  const activeOffPeakTaskId = resolvePromptTurnOffPeakTaskId(params);
  const turnToolDisallowlist = buildPromptTurnToolDisallowlist(
    params,
    activeAutomationId,
    activeOffPeakTaskId,
  );
  if (activeAutomationId) {
    // An automation identity is accepted only when explicitly injected by Host scheduled dispatch. inputId is a caller-controlled tracing field
    // and cannot restore a permission identity, or an ordinary user turn could forge the pause target of CronPauseSelf.
    record.activeAutomationId = activeAutomationId;
  }
  if (activeOffPeakTaskId) {
    // The same-type backstop marker of an off-peak dispatch turn, for offpeak-port to refuse recursive OffPeakCreate.
    record.activeOffPeakTaskId = activeOffPeakTaskId;
  }
  record.activeBotDeliveryTarget = params.botDeliveryTarget;
  try {
    const admission = await record.app.sendInput(
      {
        attachments: mapProtocolPromptAttachments(params.attachments),
        text: params.content,
      },
      {
        abortSignal: params.abortController.signal,
        intent: params.intent,
        modelExecution: params.modelExecution,
        browserAmbientContext: params.browserAmbientContext,
        inputId: params.inputId,
        queryId: params.queryId,
        // Only the task identity explicitly injected by the Host is passed through; inputId is for tracing and idempotency only.
        ...(activeAutomationId
          ? { automationId: activeAutomationId }
          : activeOffPeakTaskId
            ? {
                offPeakTaskId: activeOffPeakTaskId,
                ...(params.offPeakRunType ? { offPeakRunType: params.offPeakRunType } : {}),
              }
            : {}),
        // legacy session/send may also reuse the active runtime; a port-only refusal would still let the model see
        // CronCreate and possibly switch to CronDelete after a failure. Later inputs of the automation turn and the cron task session
        // are both removed from this round provider tool face directly.
        ...(turnToolDisallowlist ? { toolDisallowlist: turnToolDisallowlist } : {}),
      },
    );
    // Admission is not the end of the whole round. Cleaning up early would lose the automation attribution and the Stop controller;
    // the ACK has already returned via session/send, and the background releases this round resources only after the real completion.
    if (admission.kind === "rejected") {
      throw new ProtocolRequestError(-32010, `Prompt admission rejected: ${admission.reason}`);
    }
    if (admission.kind === "started_turn") await admission.completion;
    context.logger?.info("Forge Protocol background turn completed", {
      durationMs: Date.now() - startedAt,
      inputId: params.inputId,
      queryId: params.queryId,
      sessionId: record.app.sessionId,
      workspacePath: record.workspace.workspacePath,
    });
  } catch (error) {
    mutationReason = "prompt_failed";
    context.logger?.warn("Forge Protocol background turn failed", {
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
      inputId: params.inputId,
      sessionId: record.app.sessionId,
      workspacePath: record.workspace.workspacePath,
    });
  } finally {
    if (record.activeAbortController === params.abortController) {
      // prompt_completed/prompt_failed are the ready boundary of the downstream host queue.
      // The active lock must be released before broadcasting state, or a phone client draining right after ready would be
      // refused by session/send as "A prompt is already running for this session".
      record.activeAbortController = undefined;
      context.logger?.info("Forge Protocol background turn cleared active controller", {
        durationMs: Date.now() - startedAt,
        inputId: params.inputId,
        sessionId: record.app.sessionId,
        workspacePath: record.workspace.workspacePath,
      });
    }
    record.activeAutomationId = previousAutomationId;
    record.activeOffPeakTaskId = previousOffPeakTaskId;
    // Bug reason: a legacy record is reused across turns; the Bot address must be restored, or a scheduled task created by a later ordinary UI turn
    // would wrongly inherit the previous Bot round session.
    record.activeBotDeliveryTarget = previousBotDeliveryTarget;
  }
  await afterStateMutation(context, record, mutationReason);
}

function resolveSessionToolDenylist(
  params: Pick<SparkSessionCreateParams, "toolDenylist">,
  workspace: SparkWorkspaceRef,
): readonly string[] | undefined {
  const tools = new Set(params.toolDenylist ?? []);
  if (workspace.workspaceIdentity && isRemoteWorkspaceIdentity(workspace.workspaceIdentity)) {
    // Bug reason: remote sessions such as SSH/WSL/Docker/Server were still injected with automationPort, registering Cron tools on the remote;
    // a remote workspace has no reliable trigger boundary of a local scheduler, so they must be uniformly disabled at session init,
    // not left to UI or prompt-text constraints alone.
    for (const toolName of REMOTE_AUTOMATION_TOOL_NAMES) {
      tools.add(toolName);
    }
  }
  return tools.size > 0 ? [...tools] : undefined;
}

function buildPromptTurnToolDisallowlist(
  params: {
    automationId?: string;
    offPeakTaskId?: string;
    inputId?: string;
    toolDenylist?: readonly string[];
  },
  activeAutomationId = params.automationId,
  activeOffPeakTaskId = params.offPeakTaskId,
): readonly string[] | undefined {
  const tools = new Set(params.toolDenylist ?? []);
  if (activeAutomationId) tools.add("CronCreate");
  // An off-peak dispatch turn hides OffPeakCreate (preventing recursive self-derivation); OffPeakList stays read-only.
  // Note an automation round does not add OffPeakCreate - cron rounds let it through (scheduled derivation of off-peak tasks).
  // SendMessage / Workflow are hidden the same way, same value as V4 prompt-turn and core turn-loop-state.
  if (activeOffPeakTaskId) {
    for (const toolName of OFF_PEAK_EXECUTION_TOOL_DENYLIST) tools.add(toolName);
  }
  return tools.size > 0 ? [...tools] : undefined;
}

function resolvePromptTurnAutomationId(params: { automationId?: string }): string | undefined {
  // Bug reason: inputId can be specified by the session/send caller; a tracing field must not be promoted to an authorization identity.
  return params.automationId?.trim() || undefined;
}

function resolvePromptTurnOffPeakTaskId(params: {
  offPeakTaskId?: string;
  inputId?: string;
}): string | undefined {
  const explicit = params.offPeakTaskId?.trim();
  if (explicit) return explicit;
  // Backstop: a continuation dispatch inputId looks like `offpeak-<uuid>:resume:<uuid>` (the first traceId segment has no fixed prefix,
  // the main signal must be an explicit offPeakTaskId).
  const inputId = params.inputId?.trim();
  if (!inputId?.startsWith("offpeak-")) return undefined;
  const separatorIndex = inputId.indexOf(":");
  const offPeakTaskId = separatorIndex >= 0 ? inputId.slice(0, separatorIndex) : inputId;
  return offPeakTaskId.length > "offpeak-".length ? offPeakTaskId : undefined;
}

interface LegacyGoalContinuation {
  isPlanMode: boolean;
  /** continueActiveTarget is a mandatory App capability; whether it can continue depends only on the current mode and whether a turn is already active. */
  canContinue: boolean;
}

function resolveLegacyGoalContinuation(
  record: ForgeProtocolSessionRecord,
): LegacyGoalContinuation {
  const isPlanMode = record.app.runtime.getPlanEnabled?.() ?? record.app.getMode?.() === "plan";
  return { isPlanMode, canContinue: !isPlanMode && !record.activeAbortController };
}

/** Only a goal command that will continue the run needs the session model; in Plan mode or with an active turn, only the goal is written, no admission. */
function assertLegacyGoalModelAvailable(
  record: ForgeProtocolSessionRecord,
  continuation: LegacyGoalContinuation,
): void {
  if (!continuation.canContinue) return;
  assertLegacyTurnModelAvailable(record, {
    selection: record.app.runtime.getSessionModelSelection() ?? record.restoredModelSelection,
  });
}

async function continueGoalAfterChange(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  params: {
    /** The continuation decision and model admission already done before the goal write; not re-decided here, avoiding two different conclusions before and after the write. */
    continuation: LegacyGoalContinuation;
    inputId?: string;
    reason: string;
    target: ProtocolGoalTarget;
    title: string;
  },
) {
  const response = formatGoalChanged(params.title, params.target);
  const { isPlanMode, canContinue } = params.continuation;

  if (canContinue) {
    const abortController = new AbortController();
    record.activeAbortController = abortController;
    void runWithSessionResidencyFinalization(record, () =>
      runGoalContinuationInBackground(context, record, {
        abortController,
        inputId: params.inputId,
      }),
    ).catch(() => {
      // A background goal-continuation failure is reported degraded through the status/event stream; here is the backstop against unhandled rejection.
    });
  }

  const snapshotAfterGoal = await afterStateMutation(context, record, params.reason);
  return {
    response: isPlanMode ? appendPlanModeGoalContinuationNote(response) : response,
    snapshot: snapshotAfterGoal,
    startedTurn: canContinue,
  };
}

async function runGoalContinuationInBackground(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  params: {
    abortController: AbortController;
    inputId?: string;
  },
): Promise<void> {
  let mutationReason = "goal_continuation_completed";
  try {
    await record.app.continueActiveTarget?.({
      abortSignal: params.abortController.signal,
      inputId: params.inputId,
    });
  } catch {
    mutationReason = "goal_continuation_failed";
  } finally {
    if (record.activeAbortController === params.abortController) {
      // The active lock should be released right after the continuation itself ends; snapshot/command discovery is only a later broadcast,
      // and holding the lock would misjudge consecutive `/goal` commands as an already-active turn.
      record.activeAbortController = undefined;
    }
  }
  await afterStateMutation(context, record, mutationReason);
}

export async function stopSession(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionStopParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId);
  const hadActivePrompt = Boolean(record.activeAbortController);
  let pausedTarget: ProtocolGoalTarget | null = null;
  context.logger?.info("Forge Protocol session/stop received", {
    hadActivePrompt,
    sessionId: params.sessionId,
    workspacePath: record.workspace.workspacePath,
  });
  if (hadActivePrompt) {
    pausedTarget = await pauseActiveGoalForSessionStop(context, record, {
      sessionId: params.sessionId,
    });
  }
  record.activeAbortController?.abort(new Error("Forge Protocol session stopped"));
  if (pausedTarget) {
    await afterStateMutation(context, record, "session_stop_goal_paused");
  }
  return {};
}

async function pauseActiveGoalForSessionStop(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  params: { sessionId: string },
): Promise<ProtocolGoalTarget | null> {
  if (!record.app.readTarget || !record.app.updateTargetStatus) {
    return null;
  }
  const target = await record.app.readTarget();
  if (!target || target.status !== "active") {
    return null;
  }

  try {
    // When Stop only aborts the controller, a goal verifier that misses the abort in time
    // would keep the active goal while the queue still holds stopRequested, leaving later queues unable to drain.
    const pausedTarget = await record.app.updateTargetStatus("paused");
    if (pausedTarget) {
      context.logger?.info("Forge Protocol session/stop paused active goal", {
        sessionId: params.sessionId,
        targetId: pausedTarget.targetID,
        workspacePath: record.workspace.workspacePath,
      });
    }
    return pausedTarget;
  } catch (error) {
    context.logger?.warn("Forge Protocol session/stop failed to pause active goal", {
      error: error instanceof Error ? error.message : String(error),
      sessionId: params.sessionId,
      targetId: target.targetID,
      workspacePath: record.workspace.workspacePath,
    });
    return null;
  }
}

export async function cancelBackgroundTask(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkSessionCancelBackgroundTaskParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId);
  context.logger?.info("Forge Protocol session/cancelBackgroundTask received", {
    sessionId: params.sessionId,
    taskId: params.taskId,
    workspacePath: record.workspace.workspacePath,
  });

  if (!record.app.cancelBackgroundTask) {
    throw new ProtocolRequestError(
      -32031,
      "Background task cancellation is not supported by this session runtime",
      {
        sessionId: params.sessionId,
        taskId: params.taskId,
      },
    );
  }

  const result = await record.app.cancelBackgroundTask(params.taskId);
  // A background bash cancellation is a run-state change and does not pass the normal prompt terminal state.
  // state.updated is sent right after the cancel, letting desktop continuous and phone replayable each refresh their projection at their own snapshot boundary.
  await afterStateMutation(context, record, "background_task_cancelled");
  return result;
}

export async function setModel(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionSetModelParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId);
  assertExpectedRevision(record, params.expectedRevision);
  await runSessionModelConfigMutation(record.app, async () => {
    // A full Session config command must not lose reasoning through an identity string; the shared setter validates/saves atomically.
    await record.app.setModel(params.model);
  });
  return await afterStateMutation(context, record, "model_changed");
}

export async function setThoughtLevel(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkSessionSetThoughtLevelParamsSchema, rawParams);
  if (!params.thoughtLevel) {
    throw new ProtocolRequestError(-32602, "thoughtLevel is required");
  }
  const thoughtLevel = params.thoughtLevel;
  const record = requireSession(context, params.sessionId);
  assertExpectedRevision(record, params.expectedRevision);
  await runSessionModelConfigMutation(record.app, async () => {
    await record.app.setThoughtLevel(thoughtLevel);
  });
  return await afterStateMutation(context, record, "thought_level_changed");
}

export async function setMode(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionSetModeParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId);
  assertExpectedRevision(record, params.expectedRevision);
  await record.app.setMode(params.mode);
  return await afterStateMutation(context, record, "mode_changed");
}

export async function closeSession(context: ForgeProtocolAgentServerContext, rawParams: unknown) {
  const params = parseParams(sparkSessionCloseParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId);
  if (!shouldCloseSessionForExpectedPersistence(record.persistence, params.expectedPersistence)) {
    // Connection switching and a cross-end first send may race. session/send promotes the deferred to
    // immediate first; a conditional close must be decided atomically on the Agent record, never trusting the renderer stale snapshot.
    return { closed: false };
  }
  await closeSessionRuntime(context, params.sessionId);
  return { closed: true };
}

/**
 * Unload all resident sessions whose cwd sits inside directory (used before the Host deletes a managed worktree, docs/git/worktree.md section 8.3).
 * Session selection and busy/idle both trust this process resident table (including same-directory fork children the Host mirror has not synced);
 * when any session is busy, none is unloaded. No await sits between the judgment and the start of unloading; later new commands are blocked by the Host delete lease.
 * Only resident deactivation; no persistent session is deleted and no session.removed is emitted.
 */
export async function releaseSessionsUnderDirectory(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkSessionReleaseUnderDirectoryParamsSchema, rawParams);
  const sessionIds = [...context.sessions]
    .filter(([, record]) => isPathWithin(params.directory, record.workspace.workspacePath))
    .map(([sessionId]) => sessionId);
  const busy = sessionIds.filter(
    (sessionId) => readSessionBusyState(context, sessionId) === "busy",
  );
  if (busy.length > 0) return { released: [], busy };
  for (const sessionId of sessionIds) await deactivateSessionRecord(context, sessionId);
  return { released: sessionIds, busy: [] };
}

function isPathWithin(parent: string, candidate: string): boolean {
  const rel = relative(resolve(parent), resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function shouldCloseSessionForExpectedPersistence(
  currentPersistence: SparkSessionPersistence,
  expectedPersistence?: SparkSessionPersistence,
): boolean {
  return expectedPersistence === undefined || currentPersistence === expectedPersistence;
}

export async function generateWorkspaceText(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
) {
  const params = parseParams(sparkWorkspaceGenerateTextParamsSchema, rawParams);
  const active = Array.from(context.sessions.values()).find(
    (record) => record.workspace.workspaceKey === params.workspace.workspaceKey,
  );
  const input = {
    selection: params.selection,
    ...(params.prompt ? { prompt: params.prompt } : {}),
    ...(params.messages ? { messages: params.messages } : {}),
    ...(params.tools
      ? {
          tools: params.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        }
      : {}),
    querySource: params.querySource,
    ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
  };
  const app =
    active?.app ??
    (await createWorkspaceSparkApp(context, params.workspace, {
      env: context.deps.env,
      eventStore: context.deps.createSessionEventStore("workspace-generate-text"),
      runtimeConfig: {
        workingDirectory: params.workspace.workspacePath,
      },
      sessionStore: context.deps.sessionStore,
      version: context.deps.version,
    }));

  try {
    const result = await app.generateWorkspaceText(input, { abortSignal });
    return {
      text: result.text,
      selection: result.selection,
      finishReason: result.finishReason,
      ...(result.usage ? { usage: result.usage } : {}),
      ...(result.toolCalls ? { toolCalls: result.toolCalls } : {}),
    };
  } finally {
    if (!active) {
      await app.close?.();
    }
  }
}

function ensureNoActiveTurn(record: ForgeProtocolSessionRecord, message: string): void {
  if (!record.activeAbortController) {
    return;
  }
  throw new ProtocolRequestError(-32010, message);
}

function appendPlanModeGoalContinuationNote(response: string): string {
  return `${response}\n\n${PLAN_MODE_GOAL_CONTINUATION_SKIPPED_MESSAGE}`;
}

function formatGoalSummary(target: ProtocolGoalTarget | null): string {
  if (!target) {
    return "No goal is set. Use /goal <objective> to set one.";
  }

  return formatGoalChanged(`Goal ${target.status}`, target);
}

function formatGoalChanged(title: string, target: ProtocolGoalTarget): string {
  const lines = [title, `Objective: ${target.objective}`];
  if (target.tokensUsed !== undefined || target.tokenBudget !== undefined) {
    const budget =
      target.tokenBudget === null || target.tokenBudget === undefined
        ? "none"
        : target.tokenBudget.toString();
    lines.push(`Usage: ${target.tokensUsed ?? 0} tokens / ${budget}`);
  }
  if (target.timeUsedSeconds !== undefined) {
    lines.push(`Time: ${target.timeUsedSeconds} seconds`);
  }
  return lines.join("\n");
}

function assertExpectedProviderRevision(
  _context: ForgeProtocolAgentServerContext,
  _record: ForgeProtocolSessionRecord,
  expectedProviderRevision: string | undefined,
): void {
  // Compatible with old client fields. The Provider revision is managed by the process Registry itself and no longer accepts Host CAS.
  void expectedProviderRevision;
}

/**
 * Model admission of the legacy protocol entries (session/send, session/compact, goal continuation): the decision shares
 * prompt-turn resolveTurnModelAdmissionMessage with V4 preflight (including the execution-scope downgrade declaration rule),
 * a refusal reuses the restoreWarning -32031 envelope and carries a stable code / reasonCode.
 * The Renderer localizes it to a model-unavailable-please-reselect message, never showing Registry internal wording.
 */
function assertLegacyTurnModelAvailable(
  record: ForgeProtocolSessionRecord,
  admission: Parameters<typeof resolveTurnModelAdmissionMessage>[1],
): void {
  const message = resolveTurnModelAdmissionMessage(record, admission);
  if (!message) return;
  throw new ProtocolRequestError(-32031, message, {
    code: RUNTIME_MODEL_UNAVAILABLE_ERROR_CODE,
    reasonCode: MODEL_UNAVAILABLE_REASON_CODE,
    sessionId: record.app.sessionId,
    workspace: record.workspace,
  });
}

async function resolveForkTarget(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  target: SparkSessionHistoryTarget,
): Promise<{ targetCheckpointId?: string; targetMessageId?: string }> {
  if (target.kind === "latestCheckpoint") {
    return {};
  }
  if (target.kind === "checkpoint") {
    return { targetCheckpointId: target.checkpointId };
  }
  if (target.kind === "message") {
    return { targetMessageId: target.messageId };
  }
  return {
    targetMessageId: await resolveTurnMessageId(context, record, target.turnIndex, "assistant"),
  };
}

async function resolveTurnMessageId(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  turnIndex: number,
  role: "assistant" | "user",
): Promise<MessageId> {
  const messages = (await readActiveSessionMessages(context, record)).filter(
    isUserVisibleSessionMessage,
  );
  let currentTurn = -1;
  let lastAssistantForTargetTurn: MessageId | undefined;
  for (const message of messages) {
    if (message.info.role === "user") {
      if (role === "assistant" && currentTurn === turnIndex && lastAssistantForTargetTurn) {
        // The fork/rewind legacy turn target is "the assistant of the target round",
        // not "still in the target round when the scan reaches the end of history". Hitting the next user cleared the found
        // assistant, so only the last round could fork; synthetic users such as a compact summary or a fork notice
        // then demoted the last round to non-last. Return the stable target before leaving the target round.
        return lastAssistantForTargetTurn;
      }
      currentTurn += 1;
      if (role === "user" && currentTurn === turnIndex) {
        return message.info.id as MessageId;
      }
      continue;
    }
    if (message.info.role === "assistant" && currentTurn === turnIndex) {
      lastAssistantForTargetTurn = message.info.id as MessageId;
    }
  }
  if (role === "assistant" && lastAssistantForTargetTurn) {
    return lastAssistantForTargetTurn;
  }
  throw new ProtocolRequestError(
    forgeProtocolErrorCodes.sessionUnavailable,
    `Cannot resolve ${role} message for turnIndex=${turnIndex}`,
  );
}

export async function getTaskTokenUsage(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkTaskTokenUsageParamsSchema, rawParams ?? {});
  const usageStore = context.deps.sessionStore as Partial<UsageStorePort> | undefined;
  if (!usageStore?.queryTaskUsage) {
    return {
      sessionId: params.sessionId,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      modelRequestCount: 0,
      modelErrorCount: 0,
      inputBaselineBySource: {},
    };
  }

  const usage = await usageStore.queryTaskUsage({
    sessionID: params.sessionId as SessionId,
  });
  return {
    sessionId: params.sessionId,
    totalTokens: usage.totalTokens,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    cacheReadTokens: usage.cacheReadTokens,
    modelRequestCount: usage.modelRequestCount,
    modelErrorCount: usage.modelErrorCount,
    inputBaselineBySource: usage.inputBaselineBySource,
  };
}

/**
 * The pure-config event set: changes only session selection (model/collaboration mode), not user message activity.
 * These events do not bump record.updatedAt (= sessions-index lastActivityAt),
 * avoiding config operations driving sidebar reordering by activity time.
 * - ModelSelected / SessionModeChanged: pure config changes (switch model/switch mode).
 * - FollowupModeChanged: opening a session auto-syncs the queue/guide preference; this is config and must not refresh history activity time.
 * - SessionTitleUpdated: the title is session metadata; cold restore re-emits a title event for the v4 projection,
 *   which must not mark a historical task as just-active and push it to the top of the list.
 * - SessionResumed: opening/restoring a session is a read, not activity. The cold-restore path just backfilled
 *   record.updatedAt with the store real time (see the note inside the resumeSession op);
 *   if a resume event then reset it to Date.now(), opening/refreshing a task would push it to the top and reorder the whole list.
 * - WorkspaceHookAdmissionUpdated / WorkspaceMcpAdmissionUpdated: an admission-hint refresh is not user activity;
 *   missing the blacklist, the admission-state event after SessionResumed would show a historical task as just now.
 * - HookRun*: the hook lifecycle is an internal execution detail of turn/session; a normal turn already has message/tool
 *   activity events updating the time, and a cold-restore SessionStart hook must not manufacture a user activity by itself.
 */
function isNonActivitySessionEvent(event: SessionEvent): boolean {
  return (
    event.type === SessionEventType.ModelSelected ||
    event.type === SessionEventType.SessionModeChanged ||
    event.type === SessionEventType.FollowupModeChanged ||
    event.type === SessionEventType.SessionTitleUpdated ||
    event.type === SessionEventType.SessionResumed ||
    event.type === SessionEventType.WorkspaceHookAdmissionUpdated ||
    event.type === SessionEventType.WorkspaceMcpAdmissionUpdated ||
    event.type === SessionEventType.HookRunStarted ||
    event.type === SessionEventType.HookRunProgress ||
    event.type === SessionEventType.HookRunCompleted ||
    event.type === SessionEventType.HookRunFailed ||
    event.type === SessionEventType.HookRunBlocked
  );
}

/**
 * `record.persistence` is the protocol-side mirror of the runtime "session persisted" fact: deferred = draft (kept out of session/list,
 * out of sessions-index, reclaimable by a conditional close with expectedPersistence="deferred"). The first-send path promotes
 * early at the accepted moment (the close race needs an atomic decision, see startPromptTurn / admission), but **any** path first persisted
 * through runtime must move the session out of draft - a hub-started session is persisted by runtime and walks a controlOnly
 * start turn, has no first send, its record stays deferred, sessions-index skips it as draft, and the sidebar never shows it.
 * So at the single entry of the event stream, align once with the runtime fact: after persisting, runtime necessarily emits at least one event
 * (SessionTitleUpdated first_input), and the ingest right after it pushes the session into sessions-index.
 * A test-stub runtime may lack this method (`as never`); absent means no alignment.
 */
function reconcileRecordPersistence(record: ForgeProtocolSessionRecord): void {
  if (record.persistence !== "deferred") return;
  if (record.app.runtime?.isSessionPersisted?.() === true) record.persistence = "immediate";
}

export function onSessionEvent(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  event: SessionEvent,
): void {
  const computerUseOperationEvent = mapComputerUseOperationEvent(event);
  if (computerUseOperationEvent) {
    try {
      // The desktop v4 main chain has no legacy session/event deliveryKind subscription; the top hint can no longer
      // rely on that old gating; here only content-free lifecycle metadata is sent, parallel with the v4 projection, neither blocking the other.
      context.notify({
        method: forgeProtocolMethods.computerUseOperationEvent,
        params: computerUseOperationEvent,
      });
      // This notify used to log only on throws, leaving the success path traceless, so "the agent never sent"
      // could not be told from "sent but the host silently dropped it". The CLI own jsonl collects debug level, enough to close the loop to the source.
      context.logger?.debug("Computer Use operation lifecycle notification sent", {
        event: "forge_protocol.computer-use.operation-event.sent",
        eventId: computerUseOperationEvent.eventId,
        sessionId: computerUseOperationEvent.sessionId,
        kind: computerUseOperationEvent.kind,
        turnId:
          "turnId" in computerUseOperationEvent ? computerUseOperationEvent.turnId : undefined,
      });
    } catch (error) {
      context.logger?.warn("Computer Use operation lifecycle notification failed", {
        error: error instanceof Error ? error.message : String(error),
        event: "forge_protocol.computer-use.operation-event.failed",
        eventId: computerUseOperationEvent.eventId,
        sessionId: computerUseOperationEvent.sessionId,
        turnId:
          "turnId" in computerUseOperationEvent ? computerUseOperationEvent.turnId : undefined,
      });
    }
  }
  if (String(event.sessionId) !== record.app.sessionId) {
    // The subagent runtime reuses the parent runtime external event sink, but a raw child event
    // still belongs to the child session. Ingesting unconditionally with the parent record id would freeze the child topic once opened
    // and could wrongly bump the parent task activity time. Here events must first be routed by their own sessionId
    // and returned; a parent mirror event itself carries the parent sessionId and keeps walking the existing chain below.
    context.v4Gateway?.ingestDetachedLiveSession(
      String(event.sessionId),
      event,
      record.app.sessionId,
    );
    return;
  }
  // record.updatedAt is the lastActivityAt fact source of sessions-index (v4-bridge
  // getSessionIndexMeta), and the UI sidebar sorts by it. Pure config/restore/title metadata events are not user session activity;
  // the earlier indiscriminate bump let "switch a model / open a task" push a task to the top and reorder the whole list.
  // core persists the result before publishing the terminal state; the list reuses the same fact instead of guessing results from a trimmed body window.
  if (event.type === SessionEventType.TurnComplete || event.type === SessionEventType.TurnError) {
    const payload = event.payload as { resultType?: string };
    record.lastOutcome =
      event.type === SessionEventType.TurnError
        ? "error"
        : payload.resultType === "cancelled"
          ? "interrupted"
          : "completed";
  }
  const nonActivityEvent = isNonActivitySessionEvent(event);
  if (event.type === SessionEventType.ModelSelected) {
    // The restore candidate serves projection and input admission while unbound; once a new selection takes effect, a later clear must not resurrect the old candidate.
    delete record.restoredModelSelection;
  }
  if (!nonActivityEvent) {
    record.updatedAt = Date.now();
  }
  reconcileRecordPersistence(record);
  // The debug side channel needs no chat subscription; it sits before the deliveryKind check, so diagnostics do not cut off again after a legacy subscription exits.
  observeSessionDebug(record, event);
  // The v4 channel: authoritative events feed the v4 projection/publisher unconditionally - a v4 subscription does not rely on the legacy protocol
  // deliveryKind subscription state, and frame pacing is scheduled by the gateway per subscriber profile.
  context.v4Gateway?.ingest(record.app.sessionId, event);
  if (!record.deliveryKind) return;
  const deltaInfo = readStreamingDeltaBatchableEvent(event);
  if (deltaInfo && !shouldHideProtocolSessionEvent(record, event)) {
    const batchState = getLiveProtocolStreamingDeltaBatchState(record, record.deliveryKind);
    if (batchState.batch && batchState.batch.batchKey !== deltaInfo.batchKey) {
      flushLiveProtocolStreamingDeltaBatch(context, record, record.deliveryKind);
    }
    batchState.batch = mergeProtocolStreamingDeltaBatch(batchState.batch, event, deltaInfo);
    if (
      deltaInfo.shouldFlushFirstDelta &&
      !batchState.flushedFirstDeltaBatchKeys.has(deltaInfo.batchKey)
    ) {
      flushLiveProtocolStreamingDeltaBatch(context, record, record.deliveryKind);
      batchState.flushedFirstDeltaBatchKeys.add(deltaInfo.batchKey);
      return;
    }
    if (
      batchState.batch.delta.length >= batchState.batch.maxChars ||
      shouldFlushProtocolStreamingDeltaBatchForInterval(
        batchState.batch,
        batchState.lastFlushAtByBatchKey,
      )
    ) {
      flushLiveProtocolStreamingDeltaBatch(context, record, record.deliveryKind);
    }
    return;
  }

  resetLiveProtocolStreamingDeltaBatch(context, record, record.deliveryKind);
  sendProtocolSessionEvent(context, record, event, record.deliveryKind);
}

function flushLiveProtocolStreamingDeltaBatch(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  deliveryKind?: SparkDeliveryKind,
): void {
  const batchState = getLiveProtocolStreamingDeltaBatchState(record, deliveryKind);
  if (!batchState.batch) {
    return;
  }
  rememberProtocolStreamingDeltaBatchFlush(batchState.lastFlushAtByBatchKey, batchState.batch);
  const event = materializeProtocolStreamingDeltaBatch(batchState.batch);
  batchState.batch = undefined;
  // Performance fix: the provider slices Write/Edit input and reasoning/text output into many very small deltas.
  // At the protocol boundary, adjacent diffs are merged by a deterministic byte budget; the renderer still appends by delta but is no longer woken by every small packet.
  // Text feel uses SessionEvent.timestamp for low-frequency flush, never a live setTimeout, or replay could not reproduce the boundary.
  sendProtocolSessionEvent(context, record, event, deliveryKind);
}

function resetLiveProtocolStreamingDeltaBatch(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  deliveryKind?: SparkDeliveryKind,
): void {
  const batchState = getLiveProtocolStreamingDeltaBatchState(record, deliveryKind);
  flushLiveProtocolStreamingDeltaBatch(context, record, deliveryKind);
  batchState.flushedFirstDeltaBatchKeys.clear();
  batchState.lastFlushAtByBatchKey.clear();
}

function sendProtocolSessionEvent(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  event: SessionEvent,
  deliveryKind?: SparkDeliveryKind,
): void {
  const mappedEvent = mapProtocolSessionEvent(context, record, event, deliveryKind);
  if (!mappedEvent) return;
  context.notify({
    method: "session/event",
    params: mappedEvent,
  });
  logProtocolSessionEventSent(context, event, mappedEvent);
}

function integratedTerminalShellToExecutionSelection(
  selection: IntegratedTerminalShellSelection | undefined,
): ExecutionShellSelection | undefined {
  if (!selection || selection.mode === "auto") {
    return undefined;
  }
  return {
    display: {
      name: selection.dialect === "git-bash" ? "Git Bash" : WINDOWS_CMD_SHELL_DISPLAY_NAME,
    },
    dialect: selection.dialect,
    id: selection.id,
    label: selection.label,
    path: selection.path,
    source: "user-config",
  };
}

async function resolveProtocolBashShellSelection(
  context: ForgeProtocolAgentServerContext,
  selection: IntegratedTerminalShellSelection | undefined,
): Promise<ExecutionShellSelection> {
  const configuredSelection = integratedTerminalShellToExecutionSelection(selection);
  return (
    await resolveEffectiveBashShellSelection({
      env: context.deps.env ?? process.env,
      override: configuredSelection,
      platform: context.deps.platform ?? process.platform,
    })
  ).selection;
}

async function requestSessionRuntimePreferences(
  context: ForgeProtocolAgentServerContext,
  sessionId: SessionId,
  scope: SparkSessionRuntimePreferencesScope,
  trace?: ForgeProtocolTrace,
  directorySessionId?: string,
  workspace?: SparkWorkspaceRef,
): Promise<SparkSessionRuntimePreferencesResult> {
  const startedAt = Date.now();
  // ForgeProtocolTrace.traceId is a protocol-layer string; LogContext needs a branded TraceId,
  // converged by assertion per this file existing convention, avoiding repeated conversion at every log construction.
  const traceId = trace?.traceId as TraceId | undefined;
  context.logger?.debug("Forge Protocol runtime preferences request started", {
    event: "forge_protocol.runtime_preferences.request_started",
    module: "bootstrap.forge_protocol",
    scope,
    sessionId,
    traceId,
  });
  try {
    const result = await context.requestClient(
      forgeProtocolMethods.sessionRequestRuntimePreferences,
      {
        sessionId,
        scope,
        ...(directorySessionId ? { directorySessionId } : {}),
        ...(context.sessionWorkspaceRoutingEnabled && workspace ? { workspace } : {}),
      },
      sparkSessionRuntimePreferencesResultSchema,
      {
        timeoutMs: SPARK_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS,
        ...(trace ? { trace } : {}),
      },
    );
    context.logger?.debug("Forge Protocol runtime preferences response received", {
      durationMs: Math.max(0, Date.now() - startedAt),
      event: "forge_protocol.runtime_preferences.response_received",
      module: "bootstrap.forge_protocol",
      scope,
      sessionId,
      traceId,
    });
    return result;
  } catch (error) {
    const errorCode = error instanceof ProtocolRequestError ? error.code : undefined;
    const errorMessage = error instanceof Error ? error.message : String(error);
    const diagnostic = {
      durationMs: Math.max(0, Date.now() - startedAt),
      errorCode,
      errorMessage,
      event: "forge_protocol.runtime_preferences.request_failed",
      module: "bootstrap.forge_protocol",
      scope,
      sessionId,
      traceId,
    };
    if (errorCode === -32022) {
      // Diagnostics: a preference request timeout happens before runtime registration; session/scope are logged to tell
      // "Host never received/replied" from "another stage failed during restore".
      context.logger?.warn("Forge Protocol runtime preferences request timed out", diagnostic);
    } else if (errorCode !== -32601 && errorCode !== -32020) {
      context.logger?.warn("Forge Protocol runtime preferences request failed", diagnostic);
    } else {
      context.logger?.debug(
        "Forge Protocol runtime preferences compatibility fallback",
        diagnostic,
      );
    }
    if (error instanceof ProtocolRequestError && (error.code === -32601 || error.code === -32020)) {
      // Compatible with old-Host or Host-less pure CLI creation paths; Memory follows the product default off,
      // enhanced search keeps its original default on, and other protocol/transport errors still block runtime creation.
      return {
        askUserQuestionAutoResolutionEnabled: false,
        memoryEnabled: false,
        modelContextBudgetStrategy: DEFAULT_SPARK_MODEL_CONTEXT_BUDGET_STRATEGY,
        nativeSearchEnhancementsEnabled: true,
        toolSearchMode: "off",
        totalTokensReminderEnabled: false,
        aiCommentWatchEnabled: false,
        // An old Host does not know this switch; default on per the product default.
        agentAlwaysBackgroundEnabled: true,
      };
    }
    throw error;
  }
}

async function resolveSessionStartupPreferences(
  context: ForgeProtocolAgentServerContext,
  sessionId: SessionId,
  source: SessionStartupPreferencesSource,
  trace?: ForgeProtocolTrace,
  directorySessionId?: string,
  workspace?: SparkWorkspaceRef,
): Promise<SessionStartupPreferences> {
  if (source.kind === "inherit") {
    const inheritedShellSelection = source.parent.app.runtime.getSessionShellSelection();
    return {
      appControlEnabled: source.parent.appControlEnabled === true,
      memoryEnabled: source.parent.memoryEnabled,
      subagentRuntimeConfigEnabled: source.parent.subagentRuntimeConfigEnabled,
      modelContextBudgetStrategy: DEFAULT_SPARK_MODEL_CONTEXT_BUDGET_STRATEGY,
      nativeSearchEnhancementsEnabled: source.parent.nativeSearchEnhancementsEnabled,
      toolSearchMode: source.parent.toolSearchMode,
      totalTokensReminderEnabled: source.parent.totalTokensReminderEnabled,
      // A child session never starts its own watcher; the root session's watcher already covers the workspace.
      aiCommentWatchEnabled: false,
      agentAlwaysBackgroundEnabled: source.parent.agentAlwaysBackgroundEnabled,
      resolveInitialBashShellSelection: async () => inheritedShellSelection,
    };
  }

  const runtimePreferences = await requestSessionRuntimePreferences(
    context,
    sessionId,
    "runtime-materialization",
    trace,
    directorySessionId,
    workspace,
  );
  // Must be applied before the session runtime can emit its first question; the close path waits for any existing snooze persistence to finish.
  await context.v4Interactions.initializeAskUserQuestionAutoResolutionEnabled(
    runtimePreferences.askUserQuestionAutoResolutionEnabled,
  );
  return {
    appControlEnabled: runtimePreferences.appControlEnabled === true,
    additionalDirectories: runtimePreferences.additionalDirectories,
    subagentRuntimeConfigEnabled: runtimePreferences.subagentRuntimeConfigEnabled,
    memoryEnabled: runtimePreferences.memoryEnabled,
    modelContextBudgetStrategy: DEFAULT_SPARK_MODEL_CONTEXT_BUDGET_STRATEGY,
    nativeSearchEnhancementsEnabled: runtimePreferences.nativeSearchEnhancementsEnabled,
    toolSearchMode: runtimePreferences.toolSearchMode,
    totalTokensReminderEnabled: runtimePreferences.totalTokensReminderEnabled,
    aiCommentWatchEnabled: runtimePreferences.aiCommentWatchEnabled === true,
    agentAlwaysBackgroundEnabled: runtimePreferences.agentAlwaysBackgroundEnabled,
    resolveInitialBashShellSelection: async () => {
      const executionPreferences = await requestSessionRuntimePreferences(
        context,
        sessionId,
        "user-execution",
        trace,
        undefined,
        workspace,
      );
      return resolveProtocolBashShellSelection(
        context,
        executionPreferences.integratedTerminalShell,
      );
    },
  };
}

async function materializeSessionRecord(
  context: ForgeProtocolAgentServerContext,
  params: SparkSessionRecordParams,
  sessionId: SessionId,
  resume: boolean,
  source: SessionStartupPreferencesSource,
  trace?: ForgeProtocolTrace,
): Promise<ForgeProtocolSessionRecord> {
  // Register cross-process residency first, then materialize asynchronously; a permanent delete and a new runtime must not cross the same SQLite barrier.
  await context.deps.sessionStore?.registerSessionRuntime?.(sessionId);
  try {
    let directorySessionId: string | undefined;
    if (source.kind === "host" && context.sessionDirectorySourceEnabled) {
      directorySessionId = sessionId;
      if (resume) {
        const session = await getPersistedSession(context, sessionId);
        const workspace =
          params.workspace ??
          buildWorkspaceRef({ workspacePath: context.deps.cwd ?? process.cwd() });
        const directorySession = session
          ? await resolvePersistedDirectorySession(context, session, workspace, true)
          : null;
        if (!directorySession) throw new Error("project.session-lineage-invalid");
        directorySessionId = directorySession.id;
      }
    }
    // Cold restore once queried the project with a child as the main task. The reverse request now carries the persisted attribution, avoiding the Host issuing
    // session/list queued after the current restore request, a mutual wait; the original sessionId and write target are unchanged.
    const startupPreferences = await resolveSessionStartupPreferences(
      context,
      sessionId,
      source,
      trace,
      directorySessionId,
      params.workspace ?? buildWorkspaceRef({ workspacePath: context.deps.cwd ?? process.cwd() }),
    );
    return await createRecord(context, params, sessionId, resume, startupPreferences, trace);
  } catch (error) {
    await context.deps.sessionStore?.unregisterSessionRuntime?.(sessionId);
    throw error;
  }
}

async function createRecord(
  context: ForgeProtocolAgentServerContext,
  params: SparkSessionRecordParams,
  sessionId: SessionId,
  resume: boolean,
  startupPreferences: SessionStartupPreferences,
  trace?: ForgeProtocolTrace,
): Promise<ForgeProtocolSessionRecord> {
  const workspace =
    "workspace" in params && params.workspace
      ? params.workspace
      : buildWorkspaceRef({ workspacePath: context.deps.cwd ?? process.cwd() });
  const eventStore = context.deps.createSessionEventStore(sessionId);
  const traceContext = createProtocolRootTraceContext(sessionId, trace);
  const initialModel = "model" in params ? params.model : undefined;
  const parentSessionId =
    "parentSessionId" in params && params.parentSessionId
      ? (params.parentSessionId as SessionId)
      : undefined;
  const taskType = params.taskType ?? "interactive";
  const runtimeMcp = protocolMcpServersToRuntimeMcpConfig(params.mcpServers);
  context.logger?.info("Forge Protocol createRecord MCP config", {
    event: "forge_protocol.create_record.mcp_config",
    rootTraceId: traceContext.traceId,
    inboundTraceId: trace?.traceId,
    paramMcpServerCount: params.mcpServers?.length ?? 0,
    runtimeHasMcpConfig: Boolean(runtimeMcp),
    runtimeMcpServerCount: Object.keys(runtimeMcp?.servers ?? {}).length,
    sessionId,
    workspaceKey: workspace.workspaceKey,
    workspacePath: workspace.workspacePath,
  });
  // automation-port needs to read the live model/mode/thought of "this session"; the record is built only after the app.
  // A mutable holder does the lazy binding: by the time CronCreate calls create() inside a turn, the record is long ready.
  let ownSessionRecord: ForgeProtocolSessionRecord | undefined;
  const app = await createWorkspaceSparkApp(context, workspace, {
    env: context.deps.env,
    eventStore,
    resume,
    additionalDirectories: params.additionalDirectories ?? startupPreferences.additionalDirectories,
    runtimeConfig: {
      mode: "mode" in params ? params.mode : undefined,
      modelSelection: "model" in params ? toRuntimeModelSelection(initialModel) : undefined,
      parentSessionId,
      taskType,
      // The dynamic-workflow gray-release gate (docs/dynamic-workflow/launch.md "Gray release" "On demand: activation"):
      // the same read pattern as offPeakPort - this create/resume params win; when absent, read the workspace-level
      // conclusion the Host synced to the process. The values and the must-be-explicit-boolean reason live in resolveDynamicWorkflowRuntimeGate.
      ...resolveDynamicWorkflowRuntimeGate(
        {
          dynamicWorkflowEnabled:
            "dynamicWorkflowEnabled" in params ? params.dynamicWorkflowEnabled : undefined,
          dynamicWorkflowMode:
            "dynamicWorkflowMode" in params ? params.dynamicWorkflowMode : undefined,
        },
        context.appRuntimePreferences,
      ),
      // Fix reason: the protocol-side tool allow/deny list is a session-level security boundary and must enter runtimeConfig;
      // prompt-text constraint alone is not enough, or built-in tools and dynamic MCP tools could still cross the call surface.
      toolAllowlist: "toolAllowlist" in params ? params.toolAllowlist : undefined,
      toolDisallowlist: resolveSessionToolDenylist(params, workspace),
      nativeSearchEnhancementsEnabled: startupPreferences.nativeSearchEnhancementsEnabled,
      toolSearch: { mode: startupPreferences.toolSearchMode },
      totalTokensReminder: { enabled: startupPreferences.totalTokensReminderEnabled },
      // Whether the Agent always runs in the background (07-subagent.md "Spark current implementation"); bootstrap keeps the remaining fields when merging subagents.
      subagents: { alwaysBackground: startupPreferences.agentAlwaysBackgroundEnabled },
      modelContextBudgetStrategy: startupPreferences.modelContextBudgetStrategy,
      // Memory Settings is the master switch beyond the existing CLI features.memory/use. The override is written
      // only when off, avoiding an on value back-overriding the user existing CLI disable config.
      ...(startupPreferences.memoryEnabled ? {} : { memory: { enabled: false } }),
      // desktop-continuous session/create has the UI pre-resolve the enabled MCP of ~/.spark/.agents,
      // but the protocol app-server itself never reads the UI/main-side MCP store; createRecord used to not inject
      // params.mcpServers into runtimeConfig, so logs showed runtimeHasMcpConfig=false and tools never started.
      // MCP is runtime startup config, so it must be written into runtimeConfig.mcp once at the session create/restore boundary.
      ...(runtimeMcp ? { mcp: runtimeMcp } : {}),
      // Previously only the TUI path (tui-prompt-handler) injected titleGeneration,
      // and sessions created by the Spark Protocol app-server (desktop/web/mobile) did not pass it, so
      // shouldAttemptSessionTitleGeneration `if (!config.titleGeneration) return false`
      // always hit, the title-generation model request never fired, and the sidebar title stayed on the first_input user query.
      // Here a default-on config is supplied; whether to actually generate is still gated by runtime on parent/taskType/turnNumber.
      // An automation execution session explicitly disables re-naming, avoiding answer content overwriting the original user query title.
      titleGeneration: params.titleGenerationEnabled === false ? { enabled: false } : {},
      workingDirectory: workspace.workspacePath,
      // Identity isolation and path execution are separate: core writes identity only into session.workspace_id,
      // workingDirectory stays the actual path on the remote machine; a local workspace stays undefined.
      workspaceIdentity: workspace.workspaceIdentity as WorkspaceId | undefined,
    },
    // The Spark Protocol app-server previously injected no awaitable interaction broker,
    // so core could only default-refuse on permission / AskUserQuestion and the UI never received the blocking request.
    // Here the blocking interaction is converted into a server-to-client JSON-RPC request, and the app releases the runtime through response.
    permissionBroker: createProtocolInteractionBroker(context),
    // A fork parentID records historical provenance and is still an independent root session; lineage must not be inherited as subagent permissions.
    ...(startupPreferences.appControlEnabled === true &&
    (taskType === "fork" ||
      (!parentSessionId && (taskType === "interactive" || taskType === "workflow_parent")))
      ? {
          sessionControl: createAppSessionControlBinding({
            requestClient: context.requestClient.bind(context),
            sessionId,
            workspacePath: workspace.workspacePath,
            workspaceIdentity: workspace.workspaceIdentity,
          }),
        }
      : {}),
    automationPort: createProtocolAutomationPort(context, () => ownSessionRecord),
    topicResourcePort: createProtocolTopicResourcePort(context),
    // Capability is attributed per input, not to the first connection that created/restored the record. Deferred catalog init; old ends and headless do not read the plugin store.
    ...(!isReadonlyAgentSessionKind(taskType)
      ? {
          pluginDiscoveryPort: (() => {
            let port: ReturnType<typeof createProtocolPluginDiscoveryPort> | undefined;
            const current = () =>
              (port ??= createProtocolPluginDiscoveryPort(
                context,
                workspace,
                sessionId,
                context.deps.pluginActivationPort,
                () => ownSessionRecord,
              ));
            return {
              search: (input, request) => current().search(input, request),
              suggest: (input, request) => current().suggest(input, request),
            };
          })(),
        }
      : {}),
    // Only tool faces the Host has opened are wired in; nothing is injected by default. The current async factory is reused,
    // the old deferred ModelAdapter/Registry overlay is not restored, and Session Selection is unchanged.
    ...(("offPeakToolEnabled" in params && params.offPeakToolEnabled === true) ||
    context.appRuntimePreferences.offPeakToolEnabled === true
      ? { offPeakPort: createProtocolOffPeakPort(context, () => ownSessionRecord) }
      : {}),
    resolveInitialBashShellSelection: startupPreferences.resolveInitialBashShellSelection,
    // Fix: remote used to be excluded by workspace identity, so a remote Host could not attach even with a snapshot, and a pushed subagent needed a new task to work.
    // Whether to wire in depends only on the capabilities declared by the Host holding this stdio.
    ...(startupPreferences.subagentRuntimeConfigEnabled
      ? {
          readSubagentRuntimeConfig: async ({ signal, traceContext }) => {
            signal.throwIfAborted();
            const result = await context.requestClient(
              forgeProtocolMethods.subagentsReadRuntimeConfig,
              { sessionId, ...(context.sessionWorkspaceRoutingEnabled ? { workspace } : {}) },
              subagentRuntimeConfigSchema,
              {
                signal,
                timeoutMs: SPARK_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS,
                trace: { traceId: traceContext.traceId },
              },
            );
            signal.throwIfAborted();
            return result;
          },
        }
      : {}),
    // browser-use: agent.browsers.* turns commands into interaction/browserExecute reverse requests through here.
    browserControlPort: createProtocolBrowserControlBroker(context),
    // The protocol server is the trusted Desktop/Web/Mobile Host; the gray-release switch is injected explicitly here,
    // never read from workspace/project config or environment variables, and when off it can still roll back to hard block by deleting that field.
    workspaceHookTrustEnabled: true,
    // The session-less Settings Trust once bypassed managed policy; the session Runtime and
    // workspace RPC must share the same Host-held provider, never each creating a default policy.
    workspaceHookPolicyProvider: context.deps.workspaceHookPolicyProvider,
    workspaceHookReviewHost: {
      taskId: sessionId,
      runId: `workspace-hook-run:${sessionId}:${crypto.randomUUID()}`,
      workspaceLabel:
        workspace.workspacePath.split(/[\\/]/u).filter(Boolean).at(-1) ?? workspace.workspacePath,
      ...(workspace.remoteSessionId ? { remoteSessionId: workspace.remoteSessionId } : {}),
    },
    sessionId,
    sessionStore: context.deps.sessionStore,
    traceContext,
    version: context.deps.version,
    modelIoFullRetentionEnabled: context.appRuntimePreferences.modelIoFullRetentionEnabled,
    modelIoRecordingEnabled: context.appRuntimePreferences.modelIoRecordingEnabled,
    gitContextSharingEnabled: context.appRuntimePreferences.gitContextSharingEnabled,
  });
  const now = Date.now();
  const record: ForgeProtocolSessionRecord = {
    app,
    appControlEnabled: startupPreferences.appControlEnabled === true,
    createdAt: now,
    eventStore,
    memoryEnabled: startupPreferences.memoryEnabled,
    subagentRuntimeConfigEnabled: startupPreferences.subagentRuntimeConfigEnabled,
    modelContextBudgetStrategy: startupPreferences.modelContextBudgetStrategy,
    nativeSearchEnhancementsEnabled: startupPreferences.nativeSearchEnhancementsEnabled,
    toolSearchMode: startupPreferences.toolSearchMode,
    totalTokensReminderEnabled: startupPreferences.totalTokensReminderEnabled,
    agentAlwaysBackgroundEnabled: startupPreferences.agentAlwaysBackgroundEnabled,
    ...(parentSessionId ? { parentSessionId } : {}),
    persistence: "persistence" in params ? (params.persistence ?? "immediate") : "immediate",
    protocolEventSequences: new Map(),
    protocolToolInputTransmissions: new Map(),
    stateRevision: 0,
    taskType,
    traceContext,
    updatedAt: now,
    workspace,
  };
  // Once materialized, the app is handed to the lifecycle execution face. A subscription-wiring throw must still find and release it.
  context.sessions.set(sessionId, record);
  context.assertServing?.();
  let subscribed = true;
  let unsubscribeSessionEvents = () => {};
  let unsubscribeContextComposition = () => {};
  record.unsubscribe = () => {
    subscribed = false;
    unsubscribeSessionEvents();
    unsubscribeContextComposition();
  };
  unsubscribeSessionEvents = app.runtime.subscribeEvents({
    // Callbacks queued before unsubscribe may still arrive late and must not pollute a same-name session projection after a restart.
    onSessionEvent: (event) => {
      if (subscribed) onSessionEvent(context, record, event);
    },
  });
  unsubscribeContextComposition = subscribeSessionContextComposition(
    context,
    sessionId,
    app.runtime,
  );
  // Bound to the owning session, for automation-port to read this session live model/mode/thought.
  ownSessionRecord = record;
  // Idea 2: AI comment watch (Settings toggle, default off). One watcher per workspace root; stopped when the
  // session record is released (session-residency).
  if (startupPreferences.aiCommentWatchEnabled) {
    startAiCommentWatchForSession({ context, sessionId, root: workspace.workspacePath });
  }
  return record;
}

async function readPersistedSessionMessages(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
): Promise<MessageWithParts[]> {
  return await (context.deps.sessionStore?.messages({
    sessionID: sessionId as SessionId,
  }) ?? []);
}

function derivePersistedSessionMode(
  messages: readonly MessageWithParts[],
): SparkSessionCreateParams["mode"] | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const info = messages[index]?.info;
    if (info?.role === "assistant" && isSparkSessionMode(info.mode)) return info.mode;
  }
  return undefined;
}

function isSparkSessionMode(
  value: unknown,
): value is NonNullable<SparkSessionCreateParams["mode"]> {
  return (
    value === "plan" ||
    value === "build" ||
    value === "edit" ||
    value === "yolo" ||
    value === "guarded" ||
    value === "auto"
  );
}

function toRuntimeModelSelection(
  model: SparkSessionCreateParams["model"],
): ModelSelection | undefined {
  if (!model) return undefined;
  return {
    modelId: model.modelId,
    providerId: model.providerId,
    ...(model.options ? { options: model.options } : {}),
  };
}

interface SnapshotPhaseDurationsMs {
  contextUsageBreakdownEvents: number;
  eventSeq: number;
  goalVerificationEvents: number;
  persistedMessages: number;
  persistedSession: number;
  rewindEvents: number;
  target: number;
  todos: number;
  buildSnapshot: number;
}

interface SnapshotWithDiagnostics {
  snapshot: Awaited<ReturnType<typeof buildSessionSnapshot>>;
  phaseDurationsMs: SnapshotPhaseDurationsMs;
}

async function snapshot(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  knownSession?: SessionInfo | null,
  options: {
    contentProfile?: "full" | "index";
    messageLimit?: number;
    modelAvailability?: "all" | "current";
  } = {},
) {
  return (await snapshotWithDiagnostics(context, record, knownSession, options)).snapshot;
}

async function snapshotWithDiagnostics(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  knownSession?: SessionInfo | null,
  options: {
    contentProfile?: "full" | "index";
    messageLimit?: number;
    modelAvailability?: "all" | "current";
  } = {},
): Promise<SnapshotWithDiagnostics> {
  const snapshotStartedAt = Date.now();
  const phaseDurationsMs: SnapshotPhaseDurationsMs = {
    contextUsageBreakdownEvents: 0,
    eventSeq: 0,
    goalVerificationEvents: 0,
    persistedMessages: 0,
    persistedSession: 0,
    rewindEvents: 0,
    target: 0,
    todos: 0,
    buildSnapshot: 0,
  };
  const measureSnapshotPhase = async <T>(
    phase: keyof Omit<SnapshotPhaseDurationsMs, "buildSnapshot">,
    read: () => Promise<T>,
  ): Promise<T> => {
    const phaseStartedAt = Date.now();
    try {
      return await read();
    } finally {
      phaseDurationsMs[phase] = Date.now() - phaseStartedAt;
    }
  };
  const [
    eventSeq,
    persistedMessages,
    session,
    rewindEvents,
    persistedTarget,
    persistedTodos,
    persistedGoalVerificationEvents,
    persistedContextUsageBreakdownEvents,
  ] = await Promise.all([
    measureSnapshotPhase("eventSeq", () =>
      getProtocolEventSeq(context, record, record.deliveryKind),
    ),
    measureSnapshotPhase("persistedMessages", () =>
      readSessionMessages(context, record, options.contentProfile),
    ),
    knownSession === undefined
      ? measureSnapshotPhase("persistedSession", () =>
          getPersistedSession(context, record.app.sessionId),
        )
      : knownSession,
    measureSnapshotPhase("rewindEvents", () => readSessionRewindEvents(record)),
    measureSnapshotPhase("target", () => readSnapshotTarget(context, record)),
    measureSnapshotPhase("todos", () => readSnapshotTodos(context, record)),
    measureSnapshotPhase("goalVerificationEvents", () =>
      readSessionTargetCompletionVerificationEvents(context, record),
    ),
    measureSnapshotPhase("contextUsageBreakdownEvents", () =>
      readSessionContextUsageBreakdownEvents(record),
    ),
  ]);
  const messages = projectActiveSessionMessages(persistedMessages, session, rewindEvents);
  const buildStartedAt = Date.now();
  const builtSnapshot = await buildSessionSnapshot({
    app: record.app,
    deliveryKind: record.deliveryKind,
    eventSeq,
    fallbackCreatedAt: record.createdAt,
    fallbackUpdatedAt: record.updatedAt,
    lastError: record.restoreWarning,
    messages: limitMessages(messages, options.messageLimit),
    modelAvailability: options.modelAvailability,
    persistedContextUsageBreakdownEvents,
    persistedGoalVerificationEvents,
    session,
    slashCommandOptions: {
      pluginPreparation: context.deps?.pluginPreparation,
      pluginDiscovery: context.deps?.pluginDiscovery,
      workspaceIdentity: record.workspace.workspaceIdentity,
      remoteSessionId: record.workspace.remoteSessionId,
      // The session snapshot `/` directory and workspace presentation must give the same gray-release conclusion,
      // or the sidebar panel would still show `workflow` in the off state.
      dynamicWorkflowEnabled: context.appRuntimePreferences.dynamicWorkflowEnabled,
      env: context.deps.env,
      logger: context.logger,
    },
    stateRevision: record.stateRevision,
    target: persistedTarget,
    todos: persistedTodos,
    workspace: record.workspace,
  });
  phaseDurationsMs.buildSnapshot = Date.now() - buildStartedAt;
  const totalDurationMs = Date.now() - snapshotStartedAt;
  if (totalDurationMs >= SLOW_SNAPSHOT_LOG_THRESHOLD_MS) {
    // In SSH scenarios the slowness concentrates in the session snapshot, but old logs only had total elapsed.
    // Past the threshold, per-subphase timing is logged, telling sqlite waits, message reads and projection builds apart.
    context.logger?.warn("Forge Protocol session snapshot slow", {
      durationMs: totalDurationMs,
      event: "forge_protocol.session_snapshot.slow",
      messageCount: messages.length,
      module: "bootstrap.forge_protocol",
      phaseDurationsMs,
      sessionId: record.app.sessionId,
      status: "completed",
      workspaceKey: record.workspace.workspaceKey,
      workspacePath: record.workspace.workspacePath,
    });
  }
  return { snapshot: builtSnapshot, phaseDurationsMs };
}

async function readSnapshotTarget(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
) {
  try {
    return await record.app.readTarget();
  } catch (error) {
    // goal is the persisted business state of session_target; a snapshot restore failure must not be silently swallowed,
    // or the UI would believe the historical session has no goal. Here the runtime projection is kept and a protocol-layer log is written.
    context.logger?.warn("Failed to read persisted session goal for protocol snapshot", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "forge_protocol.snapshot.target_read_failed",
      sessionId: record.app.sessionId,
    });
    return undefined;
  }
}

async function readSnapshotTodos(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
) {
  try {
    return await record.app.readTodos();
  } catch (error) {
    // todo is the authoritative short-term plan in the DB; if the restore read fails, the UI needs a clear log,
    // while the protocol snapshot can still restore the first screen from message history.
    context.logger?.warn("Failed to read persisted session todos for protocol snapshot", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "forge_protocol.snapshot.todos_read_failed",
      sessionId: record.app.sessionId,
    });
    return [];
  }
}

async function readSessionTargetCompletionVerificationEvents(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
): Promise<SessionEvent[]> {
  const sessionStore = context.deps.sessionStore;
  if (!sessionStore?.sessionEntries) {
    return [];
  }
  try {
    const entries = await sessionStore.sessionEntries({
      sessionID: record.app.sessionId as SessionId,
      type: SESSION_ENTRY_TARGET_COMPLETION_VERIFICATION,
    });
    return entries
      .map((entry, index) =>
        sessionEntryToTargetCompletionVerificationEvent(entry, record.app.sessionId, index),
      )
      .filter((event): event is SessionEvent => event !== null);
  } catch (error) {
    // The goal verifier timeline is the persisted fact of UI rounds; a read failure must not affect
    // session main restore, but a log must be left, or a missing grouping after cold start is very hard to debug.
    context.logger?.warn("Failed to read persisted goal verification entries", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "forge_protocol.snapshot.goal_verification_entries_read_failed",
      sessionId: record.app.sessionId,
    });
    return [];
  }
}

function sessionEntryToTargetCompletionVerificationEvent(
  entry: {
    id: string;
    sessionID: SessionId;
    time: { created: number; updated: number };
    data: unknown;
  },
  fallbackSessionId: string,
  index: number,
): SessionEvent | null {
  const data = asRecord(entry.data);
  const payload = readTargetCompletionVerificationPayload(data.payload);
  if (!payload) {
    return null;
  }
  const eventId = stringValue(data.eventId) ?? entry.id;
  const traceId = stringValue(data.traceId) ?? "trace_restored_goal_verification";
  const turnId = stringValue(data.turnId);
  return {
    id: eventId as EventId,
    payload,
    sequenceNumber: numberValue(data.sequenceNumber) ?? index + 1,
    sessionId: (entry.sessionID ?? fallbackSessionId) as SessionId,
    timestamp: new Date(entry.time.updated || entry.time.created),
    traceId: traceId as TraceId,
    ...(turnId ? { turnId: turnId as TurnId } : {}),
    type: SessionEventType.TargetCompletionVerification,
  };
}

function readTargetCompletionVerificationPayload(
  value: unknown,
): TargetCompletionVerificationPayload | null {
  const record = asRecord(value);
  const targetId = stringValue(record.targetId);
  const verificationId = stringValue(record.verificationId);
  const status = stringValue(record.status);
  if (!targetId || !verificationId || !isTargetCompletionVerificationStatus(status)) {
    return null;
  }
  const verification = asGoalCompletionVerification(record.verification);
  const goalIteration = numberValue(record.goalIteration);
  const anchorAssistantMessageId = stringValue(record.anchorAssistantMessageId);
  const anchorTurnId = stringValue(record.anchorTurnId);
  return {
    targetId,
    verificationId,
    status,
    ...(verification ? { verification } : {}),
    ...(goalIteration ? { goalIteration } : {}),
    ...(anchorAssistantMessageId
      ? { anchorAssistantMessageId: anchorAssistantMessageId as MessageId }
      : {}),
    ...(anchorTurnId ? { anchorTurnId: anchorTurnId as TurnId } : {}),
  };
}

function isTargetCompletionVerificationStatus(
  status: string | undefined,
): status is TargetCompletionVerificationPayload["status"] {
  return (
    status === "started" ||
    status === "completed" ||
    status === "failed_closed" ||
    status === "cancelled"
  );
}

function asGoalCompletionVerification(
  value: unknown,
): TargetCompletionVerificationPayload["verification"] | undefined {
  const record = asRecord(value);
  if (typeof record.passed !== "boolean") {
    return undefined;
  }
  const reason = stringValue(record.reason);
  if (!reason) {
    return undefined;
  }
  return {
    nextAction: stringValue(record.nextAction),
    passed: record.passed,
    reason,
  };
}

function limitMessages<T>(messages: T[], limit?: number): T[] {
  return limit && limit > 0 ? messages.slice(-limit) : messages;
}

async function readSessionMessages(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  contentProfile?: "full" | "index",
) {
  if (!context.deps.sessionStore) return [];
  return await context.deps.sessionStore.messages({
    sessionID: record.app.sessionId as SessionId,
    ...(contentProfile ? { contentProfile } : {}),
  });
}

async function readSessionContextUsageBreakdownEvents(
  record: ForgeProtocolSessionRecord,
): Promise<SessionEvent[]> {
  const events = await record.eventStore.getEvents(record.app.sessionId as SessionId);
  return events.filter((event) => event.type === SessionEventType.ModelComplete);
}

async function readActiveSessionMessages(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
): Promise<MessageWithParts[]> {
  const [messages, session, rewindEvents] = await Promise.all([
    readSessionMessages(context, record),
    getPersistedSession(context, record.app.sessionId),
    readSessionRewindEvents(record),
  ]);
  return projectActiveSessionMessages(messages, session, rewindEvents);
}

async function readSessionRewindEvents(
  record: ForgeProtocolSessionRecord,
): Promise<SessionEvent[]> {
  const events = await record.eventStore.getEvents(record.app.sessionId as SessionId);
  return events.filter((event) => event.type === SessionEventType.RewindTriggered);
}

function isUserVisibleSessionMessage(message: MessageWithParts): boolean {
  if (message.info.role !== "user") {
    return true;
  }
  const policy = getConversationMessageProjectionPolicy(message);
  return policy === "realUserInput" || policy === "timelineOnly";
}

async function getPersistedSession(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
): Promise<SessionInfo | null> {
  const sessionStore = context.deps.sessionStore;
  if (!sessionStore) return null;
  const session = await sessionStore.getSession(sessionId as SessionId);
  if (!session) return null;
  // Protocol cold restore creates the runtime with session.path first; old-version identity/cwd mixed-write data must be cleaned before materialization.
  return await repairPersistedRemoteSessionPaths(sessionStore, session, {
    onPersistenceFailure: (error) => {
      context.logger?.warn("Session path repair persistence failed; using in-memory repair", {
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "forge_protocol.session.path_repair.persist_failed",
        sessionId,
      });
    },
  });
}

/**
 * The pure-config mutation reason: changes only session selection, not user activity.
 * Same ruling as isConfigOnlySessionEvent - record.updatedAt is the fact source of sessions-index
 * lastActivityAt / snapshot.session.updatedAt (the task-index sort time);
 * switching model/thinking depth/mode must not push a task to the top of the list.
 */
const CONFIG_ONLY_MUTATION_REASONS = new Set([
  "model_changed",
  "thought_level_changed",
  "mode_changed",
]);

export async function afterStateMutation(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  reason: string,
) {
  record.stateRevision++;
  const configOnlyMutation = CONFIG_ONLY_MUTATION_REASONS.has(reason);
  if (!configOnlyMutation) {
    record.updatedAt = Date.now();
  }
  const stateSnapshot = await snapshot(context, record, undefined, {
    modelAvailability: "current",
  });
  emitStateUpdated(context, record, reason, stateSnapshot.settings);
  return stateSnapshot;
}

function afterPromptAccepted(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  reason: string,
) {
  record.stateRevision++;
  record.updatedAt = Date.now();
  emitStateUpdated(context, record, reason, { status: "running" });
  return {
    accepted: true as const,
    sessionId: record.app.sessionId,
    stateRevision: record.stateRevision,
  };
}

function emitStateUpdated(
  context: ForgeProtocolAgentServerContext,
  record: ForgeProtocolSessionRecord,
  reason: string,
  patch: unknown,
): void {
  const notification: SparkStateUpdatedNotification = {
    patch,
    reason,
    revision: record.stateRevision,
    scope: "session",
    sessionId: record.app.sessionId,
    type: "state.updated",
    workspace: record.workspace,
  };
  context.notify({ method: "state.updated", params: notification });
}
