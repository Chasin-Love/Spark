import type { ModelToolContract } from "@spark/contracts";
import { SEND_MESSAGE_TOOL_NAME } from "@spark/contracts";
import { buildToolSearchAnnouncement } from "../../tool/search/exposure.js";
import { buildCompactTaskStatusEntries } from "../helpers/compact-task-status.js";
import { canReadBackgroundOutputFile } from "../../tool/executor/background-task-output.js";
import {
  prepareRuntimeProviderRequest,
  shouldUseMidConversationSystem,
} from "../helpers/runtime-provider-request-messages.js";
import {
  collectDiscoveredTools,
  compactDiscoveryMetadata,
  compactToolSearchDelivery,
} from "../../tool/search/history.js";
import { collectRuntimeAgentListing } from "../helpers/agent-listing.js";
import {
  CompactPhase,
  CompactReason,
  CompactTrigger,
  CompactTimelineStatus,
  SessionEventType,
  createChildTraceContext,
  isCoreError,
  createMessageId,
  createPartId,
  traceContextToLogContext,
  buildCompactPrompt,
  buildCompactSummaryMessage,
  buildManualCompactBoundary,
  createCompactBoundaryId,
  getAutoCompactOutputReserveTokens,
  getUsageTotalTokens,
} from "../deps.js";
import type { SessionEvent, TraceContext } from "../deps.js";
import {
  defaultCompactPhaseForTrigger,
  defaultCompactReasonForTrigger,
  countCompactPreservedRuntimeMessages,
  buildPostCompactRuntimeEntries,
  compactFailureReasonFromError,
  estimateRuntimeEntryTokens,
  getRuntimeEntriesToSummarize,
  hasEnoughRuntimeEntriesToCompact,
  selectCompactEntries,
  selectCompactEntriesAfterPromptTooLong,
  selectCompactEntriesForInitialPromptTooLong,
  throwIfTurnAborted,
  isTurnCancellationError,
  isModelContextExceededError,
  isModelMediaTooLargeError,
  logMediaBudgetProjection,
  logMediaCapabilityProjection,
  truncateCompactSummaryRequestEntriesAfterPromptTooLong,
  projectCompactMediaForRetry,
  projectMessagesForModelMediaPolicy,
  logCompactMediaRetryProjection,
  readApprovedPlanFileReferenceEntry,
  replaceReadFileStateAfterCompact,
  restorePostCompactFiles,
  buildRuntimeModeReminderBodyForTask,
  hasFullRuntimeModeReminder,
} from "../helpers/index.js";
import {
  buildCompactLeadingAnnouncements,
  collectSkillsListing,
  rebuildContextPrefix,
  resolveSessionContextAnnouncement,
  restateContextAfterCompact,
} from "./context-refresh.js";
import type { CompactTimelineContext, RuntimeModelTextResult } from "../types.js";
import type { Model } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { CompactAttemptOutcome } from "./turn-loop-state.js";
import {
  legacySyntheticRuntimeMetadata,
  systemReminderAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import { selectPersistedCompactTail } from "../helpers/compact-preservation.js";
import {
  createCompactContextExceededFinishError,
  createCompactPromptTooLongError,
  formatCompactSummaryOrThrow,
  persistCompactTimelineEvent,
  warnCompactSummaryOutputLimit,
} from "./compact-active-helpers.js";
import { runCompactSummaryModelRequest } from "./compact-summary-model-request.js";
import { resolveAutoCompactPolicyConfig } from "./model-token-limits.js";
import { createRefreshRuntimeHeadersBeforeModelAttempt } from "./model-runtime-headers.js";
import { recordModelUsageFact } from "./usage-observability.js";
import { resetProjectMemoryRecall } from "../helpers/project-memory-recall.js";
import { createRuntimeModel } from "./runtime-model.js";
import { supersedeContextComposition } from "../context-composition/state.js";
import { preserveCanonicalContextPrefix } from "./turn-output-token-continuation.js";
import {
  applyRereadInstructionSources,
  buildRereadInstructionContext,
  rereadInstructionSources,
} from "./context.js";
import { setReadFileStateEntry } from "../../tool/read-file-state.js";
import { clearPromptSnapshot } from "../helpers/prompt-snapshot.js";
import { discardPendingSessionStartContext, runCompactSessionStartHooks } from "./hooks.js";

const AUTO_COMPACT_MAX_ATTEMPTS = 3;

export async function compactActiveConversation(
  this: AgentRuntimeInternal,
  customInstructions: string | undefined,
  turnTraceContext: TraceContext,
  events: SessionEvent[],
  options: {
    abortSignal?: AbortSignal;
    compactContextTelemetry?: {
      inputTokens: number;
      policyContextWindowTokens: number;
      thresholdTokens?: number;
      tokenSource: "estimate" | "provider_usage";
    };
    autoCompactThreshold?: number;
    compactReason?: CompactReason;
    initialPromptTooLongCause?: unknown;
    phase?: CompactPhase;
    sourceCommandId?: string;
    trigger?: CompactTrigger;
    model?: Model;
    agentListingTools?: readonly { name: string }[];
    activeEntries?: readonly RuntimeMessageEntry[];
    getContinuationTools?: () => readonly ModelToolContract[];
  } = {},
): Promise<{
  displayText: string;
  entries: readonly RuntimeMessageEntry[];
  outcome: Extract<CompactAttemptOutcome, "compacted" | "skipped">;
  tokenCount: number;
}> {
  const trigger = options.trigger ?? CompactTrigger.Manual;
  const phase = options.phase ?? defaultCompactPhaseForTrigger(trigger);
  const compactTelemetry = this.agentTelemetry.compaction({
    trigger,
    phase,
    maxAttempts: AUTO_COMPACT_MAX_ATTEMPTS,
    modelMode: this.config.modelStreaming === "off" ? "non_streaming" : "streaming",
    policyContextWindowTokens: options.compactContextTelemetry?.policyContextWindowTokens,
    thresholdTokens: options.compactContextTelemetry?.thresholdTokens,
    tokenSource: options.compactContextTelemetry?.tokenSource,
    traceContext: turnTraceContext,
  });
  if (options.compactContextTelemetry) {
    // Auto reuses the policy decision, Reactive reuses the overflow path's activeMessages; other triggers do no extra projection.
    compactTelemetry.setInputTokens(options.compactContextTelemetry.inputTokens);
  }
  return compactTelemetry.run(async () => {
    try {
      const result = await compactActiveConversationImpl.call(
        this,
        customInstructions,
        turnTraceContext,
        events,
        options,
      );
      compactTelemetry.setOutputTokens(result.tokenCount);
      compactTelemetry.finishCompleted();
      return result;
    } catch (error) {
      if (isTurnCancellationError(error, options.abortSignal)) {
        compactTelemetry.finishCancelled("abort_signal");
      } else {
        compactTelemetry.finishFailed("unhandled", "unknown", error);
      }
      throw error;
    }
  });
}

async function compactActiveConversationImpl(
  this: AgentRuntimeInternal,
  customInstructions: string | undefined,
  turnTraceContext: TraceContext,
  events: SessionEvent[],
  options: {
    abortSignal?: AbortSignal;
    compactContextTelemetry?: {
      inputTokens: number;
      policyContextWindowTokens: number;
      thresholdTokens?: number;
      tokenSource: "estimate" | "provider_usage";
    };
    autoCompactThreshold?: number;
    compactReason?: CompactReason;
    initialPromptTooLongCause?: unknown;
    phase?: CompactPhase;
    sourceCommandId?: string;
    trigger?: CompactTrigger;
    model?: Model;
    agentListingTools?: readonly { name: string }[];
    activeEntries?: readonly RuntimeMessageEntry[];
    getContinuationTools?: () => readonly ModelToolContract[];
  } = {},
): Promise<{
  displayText: string;
  entries: readonly RuntimeMessageEntry[];
  outcome: Extract<CompactAttemptOutcome, "compacted" | "skipped">;
  tokenCount: number;
}> {
  throwIfTurnAborted(options.abortSignal);
  const trigger = options.trigger ?? CompactTrigger.Manual;
  const phase = options.phase ?? defaultCompactPhaseForTrigger(trigger);
  const compactReason = options.compactReason ?? defaultCompactReasonForTrigger(trigger);
  const compactModel =
    options.model ??
    createRuntimeModel(this, {
      selection: this.getSessionModelSelection(),
    });
  // Active compact keeps this shallow member snapshot across several awaits; it relies on the RuntimeMessageEntry
  // immutability convention. selection, provider render and the final replace each create their own copies;
  // in-place modification of the entries/messages/content shared inside activeEntries during compact is forbidden.
  const activeEntries = [
    ...(options.activeEntries ?? this.messageHistory.borrowReadOnlyRuntimeEntries()),
  ];
  const useMidConversationSystem = shouldUseMidConversationSystem(this.config, compactModel);
  const initialSelection = selectInitialCompactEntriesForActiveConversation({
    activeEntries,
    initialPromptTooLongCause: options.initialPromptTooLongCause,
    trigger,
    useMidConversationSystem,
  });
  let currentSelection = initialSelection;
  let preservedEntries = currentSelection.preservedEntries;
  const initialEntriesForSummary = currentSelection.entriesForSummary;
  let entriesForSummary = initialEntriesForSummary;
  let entriesToSummarize = getRuntimeEntriesToSummarize(entriesForSummary);
  const preCompactTokenCount = estimateRuntimeEntryTokens(activeEntries, {
    useMidConversationSystem,
  });
  const maxAttempts = trigger === CompactTrigger.Auto ? AUTO_COMPACT_MAX_ATTEMPTS : 1;
  let attempt = 1;
  const compactTimeline: CompactTimelineContext = {
    operationId: `cmp_${crypto.randomUUID()}`,
    messageId: createMessageId(),
    partId: createPartId(),
    trigger,
    phase,
    compactReason,
    ...(options.sourceCommandId ? { sourceCommandId: options.sourceCommandId } : {}),
    startedAt: Date.now(),
    preCompactTokenCount,
  };

  if (!hasEnoughRuntimeEntriesToCompact(entriesForSummary)) {
    const skippedPayload = this.buildCompactTimelinePayload(compactTimeline, {
      endedAt: Date.now(),
      replace: true,
      status: CompactTimelineStatus.Skipped,
    });
    // Right after a compression, or with too little history, /compact is a healthy no-op and must not surface as a system failure.
    // The upper layer's quick-backfill tracker can record only a real boundary, so skipped must be returned explicitly.
    await persistCompactTimelineEvent(
      this,
      SessionEventType.CompactCompleted,
      skippedPayload,
      turnTraceContext,
      events,
    );
    return {
      displayText: "Context is up to date; no compression needed",
      entries: activeEntries,
      outcome: "skipped",
      tokenCount: preCompactTokenCount,
    };
  }

  const compactStartedPayload = this.buildCompactTimelinePayload(compactTimeline, {
    ...(maxAttempts > 1 ? { attempt, maxAttempts } : {}),
    status: CompactTimelineStatus.Started,
  });
  await persistCompactTimelineEvent(
    this,
    SessionEventType.CompactStarted,
    compactStartedPayload,
    turnTraceContext,
    events,
  );
  // Auto/overflow compression resends existing input and must not consume an ability snapshot the background has since updated.
  if (trigger === CompactTrigger.Manual) await this.initializeMcp(turnTraceContext);
  throwIfTurnAborted(options.abortSignal);
  // The same tool catalog as the main loop (including this turn's deny rules), projected by the same request-preparation entry.
  // Fix reason: when the summary request picked its own tools (only ToolSearch-related ones, or an empty list past 100),
  // the tools section differed from the main loop's and the whole summary request missed the main loop's prefix cache.
  const compactCandidates = options.getContinuationTools?.() ?? this.getTools(compactModel);
  const registry = this.getToolRegistry();

  while (true) {
    try {
      const lastSummarizedMessageId = this.latestConversationMessageId;
      const modelTraceContext = createChildTraceContext(turnTraceContext, {
        attributes: {
          model: `${compactModel.providerId}/${compactModel.modelId}`,
          querySource: "compact",
        },
      });
      const compactPrompt = buildCompactPrompt(customInstructions);
      let result: RuntimeModelTextResult;
      let compactPromptTooLongAttempts = 0;
      let stripMediaForSummary = false;
      const reselectEntriesAfterPromptTooLong = (cause: unknown): boolean => {
        const reselected = selectCompactEntriesAfterPromptTooLong({
          currentGroupsPreserved: currentSelection.groupsPreserved,
          entries: activeEntries,
          promptTooLongCause: cause,
          trigger,
          useMidConversationSystem,
        });
        if (!reselected) return false;

        compactPromptTooLongAttempts += 1;
        currentSelection = reselected;
        preservedEntries = reselected.preservedEntries;
        entriesForSummary = reselected.entriesForSummary;
        entriesToSummarize = getRuntimeEntriesToSummarize(entriesForSummary);
        return true;
      };
      const truncateEntriesAfterPromptTooLong = (cause: unknown): boolean => {
        if (!canUseCompactSummaryTruncationFallback(trigger)) return false;

        const truncated = truncateCompactSummaryRequestEntriesAfterPromptTooLong({
          attempt: compactPromptTooLongAttempts,
          cause,
          entriesForSummary,
          logger: this.logger,
          traceContext: modelTraceContext,
          useMidConversationSystem,
        });
        if (!truncated) return false;

        compactPromptTooLongAttempts += 1;
        entriesForSummary = truncated;
        entriesToSummarize = getRuntimeEntriesToSummarize(entriesForSummary);
        return true;
      };

      while (true) {
        const prepared = prepareRuntimeProviderRequest(this, {
          model: compactModel,
          tools: compactCandidates,
          registry,
          // Discovered tools are counted by this request's messages: tools discovered only in the preserved segment are not sent.
          entries: entriesForSummary,
          prompt: compactPrompt,
          applyCacheControl: true,
          skipCacheWrite: true,
        });
        const requestMessages = prepared.request.messages;
        // Compact used to run only the capability projection, missing the aggregate
        // media budget ordinary turns share; it now goes through the model media policy uniformly, so the summary request cannot bypass the global request cap.
        const mediaPolicyProjection = projectMessagesForModelMediaPolicy(
          requestMessages,
          compactModel.properties.inputFormat,
        );
        logMediaCapabilityProjection(
          this.logger,
          modelTraceContext,
          mediaPolicyProjection.capabilityProjection,
          {
            event: "compact.request.media_capability_projection",
            message: "Compact request media capability projection",
            model: `${compactModel.providerId}/${compactModel.modelId}`,
          },
        );
        logMediaBudgetProjection(
          this.logger,
          modelTraceContext,
          mediaPolicyProjection.mediaBudgetProjection,
          {
            event: "compact.request.media_projection",
            message: "Compact request media budget projection",
          },
        );
        let projectedRequestMessages = mediaPolicyProjection.messages;
        if (stripMediaForSummary) {
          // Reusing the generic media-budget copy would pollute the summary's provider-visible content.
          const mediaProjection = projectCompactMediaForRetry(projectedRequestMessages);
          projectedRequestMessages = mediaProjection.messages;
          logCompactMediaRetryProjection(this.logger, modelTraceContext, mediaProjection);
        }

        const modelRequestEvent = this.createEvent(
          SessionEventType.ModelRequest,
          {
            messages: projectedRequestMessages,
            providerId: String(compactModel.providerId),
            modelId: String(compactModel.modelId),
            querySource: "compact",
            toolCount: prepared.request.tools.length,
            compactPromptTooLongRetry: compactPromptTooLongAttempts,
          },
          modelTraceContext,
        );
        await this.appendEvent(modelRequestEvent, modelTraceContext);
        events.push(modelRequestEvent);
        const modelStartedAt = Date.now();
        const networkEventStartIndex = events.length;
        const compactSummaryMaxOutputTokens = capCompactSummaryMaxOutputTokens(this, compactModel);
        using statusSink = this.createModelStatusSink(modelTraceContext, events);
        const compactModelRequest = {
          abortSignal: options.abortSignal,
          maxOutputTokens: compactSummaryMaxOutputTokens,
          messages: projectedRequestMessages,
          metadata: traceContextToLogContext(modelTraceContext),
          modelCall: {
            attributes: {
              compactionOuterAttempt: attempt,
              compactionTrigger: trigger,
            },
            operation: "context_compaction" as const,
            operationId: compactTimeline.operationId,
          },
          statusSink,
          // compact's first real provider event ends SSE retry eligibility; a hidden partial can still be dropped for an HTTP fallback
          // before the content block commits, and after block end no replay is allowed.
          preserveProviderStreamBoundaries: true,
          traceContext: modelTraceContext,
          tools: prepared.request.tools,
          toolSearchEnabled: prepared.request.toolSearchEnabled,
          refreshRuntimeHeadersBeforeAttempt: createRefreshRuntimeHeadersBeforeModelAttempt(this, {
            abortSignal: options.abortSignal,
            model: compactModel,
            traceContext: modelTraceContext,
          }),
        };

        try {
          result = await runCompactSummaryModelRequest({
            logger: this.logger,
            model: compactModel,
            request: compactModelRequest,
          });
        } catch (error) {
          await recordModelUsageFact(this, {
            attemptIndex: compactPromptTooLongAttempts,
            error,
            events,
            model: compactModel,
            networkEventStartIndex,
            querySource: "compact",
            startedAt: modelStartedAt,
            status: isTurnCancellationError(error, options.abortSignal) ? "cancelled" : "error",
            traceContext: modelTraceContext,
          });
          if (isTurnCancellationError(error, options.abortSignal)) {
            throw error;
          }
          if (isModelMediaTooLargeError(error) && !stripMediaForSummary) {
            stripMediaForSummary = true;
            this.logger?.info(
              "Compact summary hit media-size error; retrying with stripped media",
              {
                ...traceContextToLogContext(modelTraceContext),
                errorMessage: error instanceof Error ? error.message : String(error),
                event: "compact.request.media_too_large.retry",
                module: "core.runtime",
              },
            );
            continue;
          }
          if (isModelContextExceededError(error)) {
            if (reselectEntriesAfterPromptTooLong(error)) continue;
            if (truncateEntriesAfterPromptTooLong(error)) continue;
            throw createCompactPromptTooLongError({
              attempt: compactPromptTooLongAttempts,
              cause: error,
              preCompactTokenCount,
            });
          }
          throw error;
        }

        await recordModelUsageFact(this, {
          attemptIndex: compactPromptTooLongAttempts,
          events,
          model: compactModel,
          networkEventStartIndex,
          querySource: "compact",
          result,
          startedAt: modelStartedAt,
          status: "completed",
          toolCallCount: this.extractToolCallsFromResult(result).length,
          traceContext: modelTraceContext,
        });
        const contextError = createCompactContextExceededFinishError(result);
        if (contextError) {
          // A compact summary can also return an over-window finishReason instead of throwing;
          // it must enter the same recent-preserve reselection logic first, so the finishReason path does not lose context.
          if (reselectEntriesAfterPromptTooLong(contextError)) continue;
          if (truncateEntriesAfterPromptTooLong(contextError)) continue;
          throw createCompactPromptTooLongError({
            attempt: compactPromptTooLongAttempts,
            cause: contextError,
            preCompactTokenCount,
          });
        }
        warnCompactSummaryOutputLimit(this, result, {
          maxOutputTokens: compactSummaryMaxOutputTokens,
          traceContext: modelTraceContext,
          trigger,
        });
        break;
      }

      const summary = formatCompactSummaryOrThrow(this, result, modelTraceContext);
      const persistedSummary = summary;
      // Fix reason: file restoration once used the view cached in the read state, which could restore old content or fragments; it now re-reads the current file.
      // The plan file, restored files and instruction files are independent and read in parallel.
      const [planFileReferenceEntry, fileRestore, instructionReread] = await Promise.all([
        this.fileSystemPort
          ? readApprovedPlanFileReferenceEntry({
              abortSignal: options.abortSignal,
              fileSystemPort: this.fileSystemPort,
              sessionId: this.sessionId,
              traceContext: modelTraceContext,
              workspaceRoot: this.workspaceRoot,
            })
          : undefined,
        restorePostCompactFiles(this, {
          abortSignal: options.abortSignal,
          preservedEntries,
          traceContext: modelTraceContext,
        }),
        rereadInstructionSources(this, modelTraceContext, options.abortSignal),
      ]);
      // Bug root cause: after compact dropped the old announcements it used to rely on the next request to fill them in, and a pure Continue gets no normal collection chance.
      // Rebuild from the preserved history after the cancellation check, using the continuing execution's scope, not the summary's candidate tools.
      throwIfTurnAborted(options.abortSignal);
      // The re-read instruction content is used only for the whole announcement before the summary; it is handed to the runtime after compact persists.
      const rereadInstructionContext = instructionReread
        ? buildRereadInstructionContext(this, instructionReread, compactModel)
        : undefined;
      const preCompactDiscoveredTools = collectDiscoveredTools(activeEntries);
      const discovery = compactDiscoveryMetadata({
        boundaryId: createCompactBoundaryId(),
        preCompactDiscoveredTools: [...preCompactDiscoveredTools],
      });
      // The new checkpoint is not yet committed; the announcement uses the same candidate classification, so tools about to be promoted are not re-announced as to-load.
      const toolSearchDelivery = compactToolSearchDelivery(
        activeEntries,
        preservedEntries,
        (name) => registry.get(name) !== undefined,
      );
      const deliveryCarrier = {
        message: { role: "user" as const, content: "" },
        toolSearchDelivery,
      };
      const toolAnnouncement = buildToolSearchAnnouncement(
        {
          model: compactModel,
          mode: this.config.toolSearch?.mode,
          tools: options.getContinuationTools?.() ?? this.getTools(compactModel),
          registry,
          entries: [...preservedEntries, deliveryCarrier],
          mcp: this.mcpServerStatusFacts,
        },
        preCompactDiscoveredTools,
      );
      const agentListingEntry = collectRuntimeAgentListing(
        this,
        preservedEntries,
        options.agentListingTools ?? this.getTools(options.model ?? compactModel),
      );
      const skillsListingEntry = collectSkillsListing(
        this,
        preservedEntries,
        options.agentListingTools ?? this.getTools(options.model ?? compactModel),
      );
      // With a non-empty preserved segment, pre-request announcements go before the summary (minus the sources the preserved segment already has), and Git is re-read for the current directory;
      // with an empty preserved segment the next request's pre-request announcements append at the end, and Git is read then too.
      const leadingReminderEntries =
        preservedEntries.length > 0
          ? buildCompactLeadingAnnouncements(
              this,
              preservedEntries,
              await resolveSessionContextAnnouncement(
                this,
                preservedEntries,
                "compaction",
                modelTraceContext,
                options.abortSignal,
              ),
              rereadInstructionContext,
            )
          : [];
      // In plan mode, compaction resends the complete plan reminder.
      // Fix reason: input attachments and auto/reactive compaction happen in the same loop, and collection runs before compaction;
      // the preserved segment may already carry this collection's complete reminder, and an unconditional resend would produce two complete reminders and count one extra cycle.
      // When the preserved segment has only the short reminder, the complete explanation has been summarized away and must still be resent.
      // Fix reason: this once ignored child sessions, so a child session got the main session's five-phase reminder after its compact; it now shares the selection logic with in-turn collection.
      const planModeReminderBody = hasFullRuntimeModeReminder(preservedEntries)
        ? null
        : buildRuntimeModeReminderBodyForTask([], {
            mode: this.getMode(),
            planEnabled: this.getPlanEnabled(),
            taskType: this.config.taskType,
            tools: compactCandidates,
          });
      const compactSessionStart = await runCompactSessionStartHooks(
        this,
        preservedEntries,
        turnTraceContext,
        options.abortSignal,
        compactModel,
      );
      // The hook runner treats cancellation as a single hook failure and does not throw; cancellation must be checked again after the hooks return,
      // otherwise pressing stop during the hook run still lets compaction commit.
      throwIfTurnAborted(options.abortSignal);
      // Background task status: read this runtime's registry once after the summary returns; tasks that finish later arrive via the notification queue.
      const continuationToolNames = (
        options.agentListingTools ?? this.getTools(options.model ?? compactModel)
      ).map((tool) => tool.name);
      const taskStatusEntries = buildCompactTaskStatusEntries({
        branchGeneration: this.branchGeneration,
        canContinueAgent: continuationToolNames.includes(SEND_MESSAGE_TOOL_NAME),
        canReadOutputFile: canReadBackgroundOutputFile(continuationToolNames),
        now: this.now(),
        tasks: Object.values(this.runtimeTaskRegistry.all()),
      });
      // Compaction attachment order: file restoration -> task status -> plan file -> plan reminder -> ToolSearch announcement
      // -> agent listing -> skill list -> environment -> model -> output style -> reply language -> compact SessionStart context.
      // Fix reason: the agent listing was ordered before file restoration - the wrong order.
      const postCompactReminderEntries = [
        ...fileRestore.entries,
        ...taskStatusEntries,
        ...(planFileReferenceEntry ? [planFileReferenceEntry] : []),
        ...(planModeReminderBody
          ? [systemReminderAttachmentEntry("runtime_mode", planModeReminderBody)]
          : []),
        ...(toolAnnouncement ? [toolAnnouncement] : []),
        ...(agentListingEntry ? [agentListingEntry] : []),
        ...(skillsListingEntry ? [skillsListingEntry] : []),
        ...restateContextAfterCompact(this, activeEntries, preservedEntries),
        ...(compactSessionStart.entry ? [compactSessionStart.entry] : []),
      ];

      const modelCompleteEvent = this.createEvent(
        SessionEventType.ModelComplete,
        {
          content: summary,
          stopReason: result.finishReason,
          usage: result.usage,
          querySource: "compact",
          toolCallCount: 0,
        },
        modelTraceContext,
      );
      await this.appendEvent(modelCompleteEvent, modelTraceContext);
      events.push(modelCompleteEvent);

      const summaryMessageId = createMessageId();
      const summaryMessageContent = buildCompactSummaryMessage(persistedSummary, {
        // Same verdict as the pre-summary pre-request announcements: the preserved segment is non-empty.
        preservedMessagesKept: preservedEntries.length > 0,
        suppressFollowup: true,
      });
      const preservation = this.sessionStore
        ? await selectPersistedCompactTail({
            sessionStore: this.sessionStore,
            sessionId: this.sessionId,
            groupsPreserved: currentSelection.groupsPreserved,
            summaryMessageId,
          })
        : { keptMessageCount: countCompactPreservedRuntimeMessages(preservedEntries) };
      // Newly written records (pre-request announcements, summary, compaction attachments) share one timestamp with their live entries;
      // preserved-segment entries keep their original times. Silent reminders count by entry time, and cold recovery reads back the same time as live.
      const compactCreated = this.now().getTime();
      const withCompactTime = (entries: readonly RuntimeMessageEntry[]) =>
        entries.map((entry) => ({ ...entry, time: compactCreated }));
      const leadingEntries = withCompactTime(leadingReminderEntries);
      const postCompactAttachmentEntries = withCompactTime(postCompactReminderEntries);
      const summaryEntry = {
        message: { role: "user" as const, content: summaryMessageContent },
        metadata: { ...legacySyntheticRuntimeMetadata(), compactBoundary: discovery },
        ...(toolSearchDelivery ? { toolSearchDelivery } : {}),
        time: compactCreated,
      };
      const postCompactEntries = buildPostCompactRuntimeEntries(activeEntries, summaryEntry, {
        leadingReminderEntries: leadingEntries,
        postCompactReminderEntries: postCompactAttachmentEntries,
        preservedEntries,
      });
      const truePostCompactTokenCount = estimateRuntimeEntryTokens(postCompactEntries, {
        useMidConversationSystem,
      });
      const providerPostCompactTokenCount = getUsageTotalTokens(result.usage);
      const compactBoundary = buildManualCompactBoundary({
        ...discovery,
        autoCompactThreshold: options.autoCompactThreshold,
        compactReason,
        customInstructions,
        lastSummarizedMessageId,
        phase,
        postCompactTokenCount: providerPostCompactTokenCount,
        preCompactTokenCount,
        summarizedMessageCount: entriesToSummarize.length,
        summaryMessageId,
        traceContext: turnTraceContext,
        trigger,
        ...(currentSelection.groupsPreserved > 0
          ? {
              keptMessageCount: preservation.keptMessageCount,
            }
          : {}),
        preservedSegment: preservation.preservedSegment,
        truePostCompactTokenCount,
        willRetriggerNextTurn:
          options.autoCompactThreshold !== undefined
            ? truePostCompactTokenCount >= options.autoCompactThreshold
            : undefined,
      });

      // The discovery checkpoint is saved atomically with the summary; the Runtime history is replaced only after persistence succeeds.
      await this.persistCompactSummary(
        summaryMessageId,
        summaryMessageContent,
        persistedSummary,
        compactBoundary,
        modelTraceContext,
        {
          created: compactCreated,
          model: compactModel,
          operationId: compactTimeline.operationId,
          leadingReminderEntries: leadingEntries,
          postCompactReminderEntries: postCompactAttachmentEntries,
          toolSearchDelivery,
        },
      );

      const compactBoundaryEvent = this.createEvent(
        SessionEventType.CompactBoundary,
        compactBoundary,
        turnTraceContext,
      );
      await this.appendEvent(compactBoundaryEvent, turnTraceContext);
      events.push(compactBoundaryEvent);

      const compactCompletedPayload = this.buildCompactTimelinePayload(compactTimeline, {
        ...(maxAttempts > 1 ? { attempt, maxAttempts } : {}),
        boundaryId: compactBoundary.boundaryId,
        endedAt: Date.now(),
        postCompactTokenCount: providerPostCompactTokenCount,
        replace: true,
        status: CompactTimelineStatus.Completed,
        summaryMessageId,
        tailStartMessageId: lastSummarizedMessageId,
        truePostCompactTokenCount,
      });
      await persistCompactTimelineEvent(
        this,
        SessionEventType.CompactCompleted,
        compactCompletedPayload,
        turnTraceContext,
        events,
      );

      // Compaction committed: when compact has a result it replaces an uncommitted startup / resume result; with no result the old one is kept and committed by the next turn as usual.
      if (compactSessionStart.hasContext) discardPendingSessionStartContext(this);
      this.latestConversationMessageId = summaryMessageId;
      this.messageHistory.replaceMessages(
        options.activeEntries
          ? preserveCanonicalContextPrefix(
              this.messageHistory.borrowReadOnlyRuntimeEntries(),
              postCompactEntries,
            )
          : postCompactEntries,
      );
      replaceReadFileStateAfterCompact(this.readFileState, fileRestore.readFileStateEntries);
      if (instructionReread) {
        applyRereadInstructionSources(this, instructionReread, compactModel);
        // MEMORY.md's read state stays consistent with the index the runtime holds; it must be written after the wholesale replace above.
        if (instructionReread.memoryIndex) {
          setReadFileStateEntry(
            this.readFileState,
            instructionReread.memoryIndex.readFileStateEntry,
          );
        }
      }
      resetProjectMemoryRecall(this);
      // The post-compaction window reassembles system from current code: the prompt snapshot is cleared, and the history plus this turn's
      // request prefix are rebuilt, with the next main-loop request recording anew. Without the rebuild the old system would be recorded as the new snapshot.
      const entries = (await clearPromptSnapshot(this, turnTraceContext))
        ? rebuildContextPrefix(this, {
            model: compactModel,
            turnRequestEntries: postCompactEntries,
          })
        : postCompactEntries;
      supersedeContextComposition(this, "compact");

      return {
        displayText: "Compacted",
        entries,
        outcome: "compacted",
        tokenCount: providerPostCompactTokenCount,
      };
    } catch (error) {
      if (
        trigger === CompactTrigger.Auto &&
        attempt < maxAttempts &&
        !isTurnCancellationError(error, options.abortSignal) &&
        isAutoCompactRetryableError(error)
      ) {
        attempt += 1;
        const retryPayload = this.buildCompactTimelinePayload(compactTimeline, {
          attempt,
          maxAttempts,
          reason: compactFailureReasonFromError(error),
          status: CompactTimelineStatus.Retrying,
        });
        // An intermediate failure of auto compact must not be persisted early as a failed bar.
        // retrying is published on the same operation here, and final failed is written only when the 3rd attempt still fails.
        await persistCompactTimelineEvent(
          this,
          SessionEventType.CompactStarted,
          retryPayload,
          turnTraceContext,
          events,
        );
        this.logger?.warn("Auto compact retrying", {
          ...traceContextToLogContext(turnTraceContext),
          attempt,
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "compact.auto.retrying",
          maxAttempts,
          module: "core.runtime",
          timelineStatus: CompactTimelineStatus.Retrying,
        });
        currentSelection = initialSelection;
        preservedEntries = currentSelection.preservedEntries;
        entriesForSummary = initialEntriesForSummary;
        entriesToSummarize = getRuntimeEntriesToSummarize(entriesForSummary);
        continue;
      }
      await this.finishCompactTimelineFailure({
        abortSignal: options.abortSignal,
        attempt,
        error,
        events,
        maxAttempts: maxAttempts > 1 ? maxAttempts : undefined,
        timeline: compactTimeline,
        traceContext: turnTraceContext,
      });
      throw error;
    }
  }
}

function isAutoCompactRetryableError(error: unknown): boolean {
  return isCoreError(error) ? error.retryable : true;
}

function canUseCompactSummaryTruncationFallback(trigger: CompactTrigger): boolean {
  return trigger !== CompactTrigger.Auto && trigger !== CompactTrigger.Reactive;
}

function selectInitialCompactEntriesForActiveConversation(input: {
  activeEntries: readonly RuntimeMessageEntry[];
  initialPromptTooLongCause?: unknown;
  trigger: CompactTrigger;
  useMidConversationSystem?: boolean;
}) {
  const baseSelection = selectCompactEntries({
    entries: input.activeEntries,
    trigger: input.trigger,
  });
  if (input.initialPromptTooLongCause === undefined) {
    return baseSelection;
  }

  return (
    selectCompactEntriesForInitialPromptTooLong({
      entries: input.activeEntries,
      promptTooLongCause: input.initialPromptTooLongCause,
      trigger: input.trigger,
      useMidConversationSystem: input.useMidConversationSystem,
    }) ?? baseSelection
  );
}

function capCompactSummaryMaxOutputTokens(runtime: AgentRuntimeInternal, model: Model): number {
  // Fix reason: the summary used to be hard-capped at 20K with reasoning and <analysis> squeezed inside, so large-window sessions were often truncated by length.
  // Now it takes the Auto Compact reserve directly: at trigger time exactly this part of the window is left for the summary, and large windows scale it up by window proportion.
  // Remaining window is not estimated from usage: when retrying after truncating old turns or stripping media, the leftover old usage is stale and the cap would be miscomputed.
  return getAutoCompactOutputReserveTokens(resolveAutoCompactPolicyConfig(runtime, model));
}
