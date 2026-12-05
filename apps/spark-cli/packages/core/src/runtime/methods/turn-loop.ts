import {
  appendRequestAnnouncements,
  appendRuntimeContextAnnouncements,
  appendRuntimeSkillsAnnouncement,
  persistAnnouncements,
} from "./context-refresh.js";
import { getTurnTools } from "./turn-tool-visibility.js";
import { refreshOffPeakTurnAfterTakeover } from "../off-peak/turn.js";
import { appendRuntimeAgentListing } from "../helpers/agent-listing.js";
import { beginLocalTurnPreparation } from "@spark/contracts";
import { createLiveToolSearchContext, latchMcpServerWait } from "./mcp.js";
import { buildToolSearchAnnouncement } from "../../tool/search/exposure.js";
import {
  CompactPhase,
  CompactReason,
  createMessageId,
  traceContextToLogContext,
  TurnMachineImpl,
} from "../deps.js";
import {
  buildRuntimeModeReminderBodyForTask,
  buildPlanModeExitReminderBody,
  buildRuntimeOutputStyleReminderBody,
  buildTodoReminderBody,
  buildSilentTurnReminderBody,
  prepareRuntimeProviderRequest,
  createCompactRapidRefillError,
  throwIfTurnAborted,
  shouldBuildTodoReminder,
} from "../helpers/index.js";
import {
  isRuntimeAttachmentEntry,
  systemReminderAttachmentEntry,
  todoReminderRuntimeMetadata,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { runModelBackedTurnStep } from "./turn-model-step.js";
import { latestContextTokens, querySourceForTask } from "./turn-model-step-usage.js";
import { inputRoleOf, isRealUserPrompt } from "../helpers/provider-entry-origins.js";
import {
  consumeTotalTokensBudget,
  decideTotalTokensReminder,
  reanchorTotalTokensBudget,
  type InputAttachmentCollectionReason,
} from "../helpers/total-tokens-budget.js";
import { formatTotalTokensReminder } from "../../context/total-tokens.js";
import {
  evaluateRapidRefill,
  isAutomationMutationRestrictedTurn,
  isOffPeakCreateRestrictedTurn,
  MAX_CONSECUTIVE_RAPID_REFILLS,
  RAPID_REFILL_TOOL_TURN_THRESHOLD,
  recordCompactHistoryRound,
  recordCompactSuccess,
} from "./turn-loop-state.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { consumeSettledProjectMemoryRecall } from "../helpers/project-memory-recall.js";
import { consumePendingProjectMemoryUpdate } from "../helpers/project-memory-dream.js";
import { ACTIVE_PROJECT_MEMORY_RETRIEVAL_BRANCH } from "../../memory/project-memory-retrieval-branch.js";
import {
  appendTurnRequestEntries,
  commitTurnRequestEntries,
} from "./turn-output-token-continuation.js";
import { recordSessionFeatureFromToolSearchExposure } from "../session-features/contract.js";
import { recordPromptSnapshot } from "../helpers/prompt-snapshot.js";

export async function runRegularTurnLoop(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  while (true) {
    throwIfTurnAborted(state.turnAbortSignal);
    refreshOffPeakTurnAfterTakeover(this, state);
    const outputTokenRecoveryActive = state.turnRequestState.outputTokenContinuationCount > 0;
    // guide allows only a complete tool result batch to set this one-shot diagnostic; an ordinary queue is not
    // consumed at the model roundtrip start, so a future turn is not wrongly merged into the current product turn.
    const drainedSteerForNextRequest = state.drainedSteerForNextRequest;
    state.drainedSteerForNextRequest = undefined;

    // Notifications are taken out only before a request carrying new input: after a complete tool batch, or a guide following a text reply - the same timing as input attachments.
    // Fix reason: when taken out on every iteration, requests that resend the same input - Stop hook rerun, stream retry, degradation - also got notifications inserted;
    // so at all other times notifications stay in the queue and a new round opens after this one ends.
    if (
      state.normalInputPreparationPending &&
      state.modelStepCount > 0 &&
      !outputTokenRecoveryActive
    ) {
      const drainedRuntimeCommands = await this.drainPendingRuntimeCommandsForActiveLoop();
      state.backgroundSubagentResultConsumed ||=
        drainedRuntimeCommands.backgroundSubagentResultConsumed;
      state.workflowResultConsumed ||= drainedRuntimeCommands.workflowResultConsumed;
      appendTurnRequestEntries(state.turnRequestState, drainedRuntimeCommands.runtimeEntries);
      if (drainedRuntimeCommands.drained > 0) {
        state.repeatedToolCallSignature = undefined;
        state.repeatedToolCallStreakCount = 0;
      }
    }

    const finishMcp = beginLocalTurnPreparation(state.turnTraceContext, "mcp");
    // Only a normal new request applies the latest MCP list; recovery requests like stream retry, admission retry and continuation reuse the original request's tool list.
    const mcpToolListRefreshed = state.normalInputPreparationPending;
    // An automated task (automation / off-peak) has no human interaction, so it waits for startup to finish even when the session policy is background.
    const mcpBackground =
      this.mcpStartupPolicy === "background" &&
      !isAutomationMutationRestrictedTurn(state) &&
      !isOffPeakCreateRestrictedTurn(state);
    if (mcpToolListRefreshed) {
      const view = await this.initializeMcp(state.turnTraceContext, { background: mcpBackground });
      if (state.pluginReferenceInput !== undefined) {
        const input = state.pluginReferenceInput;
        state.pluginReferenceInput = undefined;
        await this.injectPluginReferenceReminderFromTurn(
          input,
          state.turnTraceContext,
          state.turnRequestState,
          view,
          state.toolDisallowlist,
        );
      }
    }
    finishMcp();
    throwIfTurnAborted(state.turnAbortSignal);
    const finishTools = beginLocalTurnPreparation(state.turnTraceContext, "tools");
    const tools = getTurnTools(this, state);
    finishTools();

    // Input attachments run before compaction: items produced by this turn's input or the previous tool batch belong to the history compaction
    // preserves or summarizes. Collection happens only on new input (turn start, after a complete tool batch, a guide following a text reply);
    // a new-turn notification's first request skips it.
    // Stop hook rerun, model degradation, stream recovery, Start Plan queued retry, context-overflow recovery and off-peak ticket swap
    // all resend the same input and are not collected: each collection would add one more non-deduped attachment such as output_style.
    const collectionReason = state.normalInputPreparationPending;
    if (collectionReason) {
      state.normalInputPreparationPending = false;
      // Collection only appends attachments, and the latest non-attachment entry does not change during collection; checked once, shared by the skip rule and the budget reminder.
      const latestMessage = state.turnRequestState.entries.findLast(
        (entry) => !isRuntimeAttachmentEntry(entry),
      );
      if (!isNewTurnInput(latestMessage)) {
        // Whether the input triggering collection came from the user: after a plain-text reply, look at the guide taken out this time (history metadata is unreliable,
        // see isUserSteer); otherwise look at the latest input.
        const fromUser =
          collectionReason === "text_guide"
            ? drainedSteerForNextRequest?.userSteered === true
            : latestMessage !== undefined && isRealUserPrompt(latestMessage);
        await collectInputAttachments(this, state, tools, collectionReason, fromUser);
      }
    }

    if (state.completedRealToolResultBatch && !outputTokenRecoveryActive) {
      state.completedRealToolResultBatch = false;
      // memory prefetch is ordered after input attachments.
      const recallEntry = consumeSettledProjectMemoryRecall(
        this,
        ACTIVE_PROJECT_MEMORY_RETRIEVAL_BRANCH,
      );
      appendTurnRequestEntries(state.turnRequestState, recallEntry ? [recallEntry] : []);
    }

    const compactPhase =
      state.modelStepCount === 0 ? CompactPhase.PreRequest : CompactPhase.MidTurn;
    await this.microcompactIfNeeded(state.turnTraceContext, state.events, state.turnAbortSignal, {
      model: state.model,
      modelStepIndex: state.modelStepCount,
      phase: compactPhase,
      turnRequestState: state.turnRequestState,
    });
    throwIfTurnAborted(state.turnAbortSignal);

    const rapidRefill = evaluateRapidRefill(state.compactTracking);
    const autoCompactOutcome = await this.autoCompactIfNeeded(
      state.turnTraceContext,
      state.events,
      state.turnAbortSignal,
      {
        getAgentListingTools: () => tools,
        compactReason: CompactReason.ContextLimit,
        modelStepIndex: state.modelStepCount,
        phase: compactPhase,
        rapidRefill,
        model: state.model,
        turnRequestState: state.turnRequestState,
        getContinuationTools: () => getTurnTools(this, state),
      },
    );
    if (autoCompactOutcome === "rapid_refill_blocked") {
      throw createCompactRapidRefillError({
        consecutiveRapidRefills: rapidRefill.consecutiveRapidRefills,
        maxConsecutiveRapidRefills: MAX_CONSECUTIVE_RAPID_REFILLS,
        toolTurnThreshold: RAPID_REFILL_TOOL_TURN_THRESHOLD,
        toolTurnsSinceCompact: rapidRefill.toolTurnsSinceCompact,
      });
    }
    if (autoCompactOutcome === "compacted") {
      recordCompactSuccess(state, rapidRefill);
      recordCompactHistoryRound(state);
    }
    throwIfTurnAborted(state.turnAbortSignal);

    // Pre-request announcements run after compaction,
    // unaffected by the input-attachment skip rule; deduped against history by type, usually empty.
    await appendRequestAnnouncements(
      this,
      state.turnRequestState,
      state.turnTraceContext,
      state.turnAbortSignal,
    );
    const requestEntries = [...state.turnRequestState.entries];
    const prepared = prepareRuntimeProviderRequest(this, {
      model: state.model,
      tools,
      registry: this.getToolRegistry(),
      entries: requestEntries,
      applyCacheControl: true,
    });
    // When the main session has no usable prompt snapshot, system is recorded by this request's prefix.
    await recordPromptSnapshot(this, {
      model: state.model,
      modelSelectionScope: state.modelSelectionScope,
      entries: requestEntries,
      traceContext: state.turnTraceContext,
    });
    Object.assign(
      prepared.toolSearch,
      createLiveToolSearchContext(this, state, prepared.toolSearch),
    );
    latchMcpServerWait(this, prepared.request.tools);
    this.logger?.debug("ToolSearch request exposure", {
      event: "tool.search.exposure",
      enabled: prepared.toolSearch.enabled,
      mode: prepared.toolSearch.mode,
      reason: prepared.reason,
      catalogSize: prepared.toolSearch.catalog.length,
      schemaCount: prepared.request.tools.length,
    });
    // The capability tag takes the effective mode of this main-loop request and is stamped before the model call so this request carries it. Request preparation itself writes no state,
    // so the caller stamps it; the request preparation of compact, goal validation and Memory does not pass through here.
    recordSessionFeatureFromToolSearchExposure.call(
      this,
      prepared.toolSearch,
      state.turnTraceContext,
    );
    // Fix reason: the provider-visible user ordering projection changes where the final latest user lands,
    // so cache-control must be set uniformly after the projection, keeping raw synthetic entries from grabbing the cache anchor.
    const providerProjection = prepared.projection;
    const { messages } = prepared.request;
    state.turnMachine = new TurnMachineImpl(
      state.turnMachine.startModelRequest(
        `${state.model.providerId}/${state.model.modelId}`,
        messages,
      ),
    );

    // The production package needs to know whether the Turn has crossed the provider boundary; only request metadata is recorded here,
    // not the prompt, message content or streaming chunks, to avoid leaking content and to bound log volume.
    this.logger?.info("Model request started", {
      ...traceContextToLogContext(state.turnTraceContext),
      event: "model.request.started",
      module: "core.runtime",
      status: "started",
      messageCount: messages.length,
      iteration: state.toolCallCount === 0 ? 0 : Math.ceil(state.toolCallCount / 10),
    });

    state.turnRequestState.toolSearchDelivery = prepared.delivery;
    const result = await runModelBackedTurnStep.call(this, state, {
      drainedSteerForNextRequest,
      latestRealUserMessageIndex: providerProjection.diagnostics.latestRealUserMessageIndex,
      messages,
      sourceEntries: providerProjection.sourceEntries,
      originEntries: providerProjection.originEntries,
      requestEntries,
      tools: prepared.request.tools,
      toolSearch: prepared.toolSearch,
    });

    if (result === "break") {
      break;
    }
  }
}

/**
 * For turns opened by a new-turn notification or a peer message, the first request does not collect input attachments.
 * Pre-request announcements are unaffected: they run as usual and bubble ahead of the notification at projection. Judged from history alone, so
 * they stay consistent after resume/fork/rewind; after a tool call the last entry becomes a tool result and later requests collect as usual.
 */
function isNewTurnInput(latestMessage: RuntimeMessageEntry | undefined): boolean {
  return latestMessage !== undefined && inputRoleOf(latestMessage) === "new_turn";
}

/**
 * Input-attachment collection, executed in a fixed order; each item keeps its own trigger condition.
 * Everything is written to history, so the prefix does not change after resume. The todo reminder commits before persisting; the rest persist successfully before committing.
 */
async function collectInputAttachments(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  tools: ReturnType<typeof getTurnTools>,
  reason: InputAttachmentCollectionReason,
  fromUser: boolean,
): Promise<void> {
  await appendRuntimeContextAnnouncements(
    runtime,
    state.turnRequestState,
    state.model,
    state.turnOutputStyle,
    state.turnTraceContext,
    state.turnAbortSignal,
  );
  // The ToolSearch announcement (deferred-tools delta) goes after the model and before the agent listing.
  await appendToolSearchAnnouncement(runtime, state, tools);
  await appendRuntimeAgentListing(runtime, state.turnRequestState, tools, state.turnTraceContext);
  await appendRuntimeSkillsAnnouncement(
    runtime,
    state.turnRequestState,
    tools,
    state.turnTraceContext,
  );
  // Background agents interrupted when the previous runtime exited: only recorded at recovery, persisted and delivered with the next turn (no turn is opened just for them).
  const previousRuntimeAgentNotice = runtime.pendingPreviousRuntimeAgentNotice;
  if (previousRuntimeAgentNotice) {
    await persistAnnouncements(
      runtime,
      state.turnRequestState,
      [systemReminderAttachmentEntry("task_status", previousRuntimeAgentNotice)],
      state.turnTraceContext,
    );
    runtime.pendingPreviousRuntimeAgentNotice = undefined;
  }
  // The exit reminder is derived from history (no exit reminder after the latest plan reminder); the in-memory flag is only an extra trigger.
  // Fix reason: looking only at the in-memory flag loses it after cold recovery, and the plan-mode exit reminder is never sent.
  if (
    !runtime.getPlanEnabled() &&
    (runtime.needsPlanModeExitReminder || isPlanModeExitPending(state.turnRequestState.entries))
  ) {
    await persistAnnouncements(
      runtime,
      state.turnRequestState,
      [systemReminderAttachmentEntry("plan_mode_exit", buildPlanModeExitReminderBody())],
      state.turnTraceContext,
    );
    runtime.needsPlanModeExitReminder = false;
  }
  const runtimeModeReminderBody = buildRuntimeModeReminderBodyForTask(
    state.turnRequestState.entries,
    {
      mode: runtime.getMode(),
      planEnabled: runtime.getPlanEnabled(),
      taskType: runtime.config.taskType,
      tools,
    },
  );
  if (runtimeModeReminderBody) {
    // Memory-only writes would lose the reminder and the counting boundary on cold recovery; the dynamic announcements' persistence and hydration are reused.
    await persistAnnouncements(
      runtime,
      state.turnRequestState,
      [systemReminderAttachmentEntry("runtime_mode", runtimeModeReminderBody)],
      state.turnTraceContext,
    );
  }
  if (
    tools.some((tool) => tool.name === "TodoWrite") &&
    shouldBuildTodoReminder(state.turnRequestState.entries)
  ) {
    const currentTodos = await runtime.readSessionTodosForContext(state.turnTraceContext);
    const reminderBody = buildTodoReminderBody(currentTodos);
    commitTurnRequestEntries(runtime, state.turnRequestState, [
      systemReminderAttachmentEntry("todo_reminder", reminderBody),
    ]);
    await runtime.persistSyntheticUserNoticeForSession({
      messageID: createMessageId(),
      metadata: { runtimeMessage: todoReminderRuntimeMetadata() },
      sessionId: runtime.sessionId,
      source: "todo_reminder",
      text: reminderBody,
      traceContext: state.turnTraceContext,
    });
  }
  const silentReminderBody =
    state.modelStepCount > 0 && querySourceForTask(runtime.config.taskType) === "main_turn"
      ? buildSilentTurnReminderBody(state.turnRequestState.entries, runtime.now().getTime())
      : null;
  if (silentReminderBody) {
    // History is the only source of the verdict; persist before committing, so a failure does not leave a false already-reminded flag.
    // The entry and the persisted row share one timestamp, so after cold recovery the next countdown starts from the same point.
    await persistAnnouncements(
      runtime,
      state.turnRequestState,
      [systemReminderAttachmentEntry("silent_turn_reminder", silentReminderBody)],
      state.turnTraceContext,
    );
  }
  await appendTotalTokensReminder(runtime, state, reason, fromUser);
  // (2026-09-12): the old 'inject the plugin_ui_state reminder at turn start' has been deleted; information a plugin gives the model
  // always goes through ui/update-model-context.
  // output_style is produced on every collection and is not deduped. Fix reason: when sent only on the first step and not persisted to the session,
  // the request after a tool batch lacked it, and the prefix after resume changed too.
  const outputStyleReminderBody = buildRuntimeOutputStyleReminderBody(state.turnOutputStyle);
  // Dream may finish during this turn's first model request; every collection checks and puts the one-shot update into the immediately following request.
  // Fix reason: as an entry belonging to a single request, later requests lacked it, so request prefixes within one session varied.
  const pendingMemoryUpdate = runtime.pendingMemoryUpdate;
  const memoryUpdate = consumePendingProjectMemoryUpdate(runtime);
  try {
    await persistAnnouncements(
      runtime,
      state.turnRequestState,
      [
        ...(outputStyleReminderBody
          ? [systemReminderAttachmentEntry("output_style", outputStyleReminderBody)]
          : []),
        ...(memoryUpdate ? [memoryUpdate] : []),
      ],
      state.turnTraceContext,
    );
  } catch (error) {
    // Fix reason: the update used to be taken out before the write, so a failed write lost the one-shot update forever.
    // Put it back for the next collection to send; if Dream produced a newer version meanwhile, keep the new one.
    runtime.pendingMemoryUpdate ??= pendingMemoryUpdate;
    throw error;
  }
  // UserPromptSubmit's context is the last item of this turn's input-attachment batch, before the pre-request announcements; written only on this turn's first collection.
  // A new-turn notification skips the first collection, but such turns do not run UserPromptSubmit, so it is not delayed.
  if (state.userPromptHookContext) {
    await persistAnnouncements(
      runtime,
      state.turnRequestState,
      [state.userPromptHookContext],
      state.turnTraceContext,
    );
    state.userPromptHookContext = undefined;
  }
}

/**
 * Token-budget countdown: the value comes from the runtime counter and the latest assistant message carrying usage.
 * Persist first, then commit and update the counter; on a failed write the counter keeps its value and the error bubbles up. Nothing is produced while the switch is off.
 */
async function appendTotalTokensReminder(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  reason: InputAttachmentCollectionReason,
  fromUser: boolean,
): Promise<void> {
  if (runtime.config.totalTokensReminder?.enabled !== true) return;
  const entries = state.turnRequestState.entries;
  const decision = decideTotalTokensReminder({
    reason,
    mainSession: querySourceForTask(runtime.config.taskType) === "main_turn",
    fromUser,
  });
  if (!decision.emit) return;
  const context = latestContextTokens(entries);
  const budget = decision.reanchor
    ? reanchorTotalTokensBudget(runtime.totalTokensBudget, context)
    : runtime.totalTokensBudget;
  const consumed = consumeTotalTokensBudget(budget, context);
  await persistAnnouncements(
    runtime,
    state.turnRequestState,
    [
      systemReminderAttachmentEntry(
        "total_tokens_reminder",
        formatTotalTokensReminder(consumed.remaining),
      ),
    ],
    state.turnTraceContext,
  );
  runtime.totalTokensBudget = consumed.state;
}

async function appendToolSearchAnnouncement(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  tools: ReturnType<typeof getTurnTools>,
): Promise<void> {
  const announcement = buildToolSearchAnnouncement({
    model: state.model,
    mode: runtime.config.toolSearch?.mode,
    tools,
    registry: runtime.getToolRegistry(),
    entries: state.turnRequestState.entries,
    mcp: runtime.mcpServerStatusFacts,
  });
  // The announcement body and the delta facts must be persisted together first; otherwise fork/resume would treat already-announced tools as first-seen again.
  await persistAnnouncements(
    runtime,
    state.turnRequestState,
    announcement ? [announcement] : [],
    state.turnTraceContext,
    state.model,
  );
}

function isPlanModeExitPending(entries: readonly RuntimeMessageEntry[]): boolean {
  const latest = entries.findLast(
    (entry) =>
      isRuntimeAttachmentEntry(entry) &&
      (entry.metadata.source === "runtime_mode" || entry.metadata.source === "plan_mode_exit"),
  );
  return latest?.metadata?.source === "runtime_mode";
}
