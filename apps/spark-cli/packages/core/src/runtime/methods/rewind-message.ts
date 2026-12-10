/* eslint-disable max-lines -- the rewind message primitive and the cascade wrapper share conversation/workspace semantics; splitting risks changing the original /rewind behavior. */
import {
  RewindScope,
  RewindStrategy,
  SessionEventType,
  activeSessionMessages,
  createMessageId,
  evaluateRewindTarget,
  hydrateMessageHistoryFromSession,
  hydrateReadFileStateFromSession,
  parseWorkspaceCheckpointArtifact,
  selectActiveConversationBranch,
  traceContextToLogContext,
} from "../deps.js";
import type {
  CheckpointCreatedPayload,
  MessageId,
  MessageWithParts,
  SessionEvent,
  TraceContext,
  TurnId,
  WorkspaceCheckpointArtifact,
} from "../deps.js";
import {
  activeSuffixMessageIdsForRewind,
  buildMessageRewindEvaluationItems,
  createTurnCancelledError,
  formatUnavailableRewindResponse,
  formatWorkspaceRewindNoticeBody,
  getLatestActiveSessionMessageId,
  isHiddenReminderMessage,
  isTurnCancellationError,
  selectCheckpointForMessage,
  selectCheckpointsForMessages,
  throwIfTurnAborted,
} from "../helpers/index.js";
import type {
  ConversationRewindResult,
  WorkspaceRewindRestoredFile,
  WorkspaceRewindResult,
} from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { rebuildContextPrefix } from "./context-refresh.js";
import { mainTurnCacheHitAggregateFromMessages } from "./turn-model-step-usage.js";

export async function rewindToMessage(
  this: AgentRuntimeInternal,
  options: {
    abortSignal?: AbortSignal;
    events: SessionEvent[];
    scope: RewindScope;
    targetMessageId: MessageId;
    traceContext: TraceContext;
  },
): Promise<ConversationRewindResult | WorkspaceRewindResult> {
  if (options.scope === RewindScope.Workspace) {
    return this.rewindWorkspaceToMessage(options);
  }

  if (options.scope === RewindScope.Both) {
    const workspace = await this.rewindWorkspaceToMessage(options);
    if (workspace.strategy !== RewindStrategy.ActiveChain) {
      return workspace;
    }
    const conversation = await this.rewindConversationToMessage(options);
    return {
      ...conversation,
      response: `${workspace.response}\n${conversation.response}`,
    };
  }

  return this.rewindConversationToMessage(options);
}

export async function rewindCascadeToMessage(
  this: AgentRuntimeInternal,
  options: {
    abortSignal?: AbortSignal;
    events: SessionEvent[];
    scope: RewindScope;
    targetMessageId: MessageId;
    traceContext: TraceContext;
  },
): Promise<ConversationRewindResult | WorkspaceRewindResult> {
  if (options.scope === RewindScope.Workspace) {
    return rewindWorkspaceCascadeToMessage.call(this, options);
  }

  if (options.scope === RewindScope.Both) {
    const conversationPlan = await buildConversationRewindPlan.call(this, options);
    if (conversationPlan.kind === "unavailable") {
      return finishUnavailableConversationRewind.call(this, {
        evaluation: conversationPlan.evaluation,
        events: options.events,
        reason: conversationPlan.reason,
        rewindId: conversationPlan.rewindId,
        targetMessageId: options.targetMessageId,
        traceContext: options.traceContext,
      });
    }

    const workspace = await rewindWorkspaceCascadeToMessage.call(this, options);
    if (workspace.strategy !== RewindStrategy.ActiveChain) {
      return workspace;
    }
    const conversation = await applyConversationRewindPlan.call(this, {
      abortSignal: options.abortSignal,
      events: options.events,
      plan: conversationPlan,
      targetMessageId: options.targetMessageId,
      traceContext: options.traceContext,
    });
    return {
      ...conversation,
      response: `${workspace.response}\n${conversation.response}`,
    };
  }

  return this.rewindConversationToMessage(options);
}

export async function rewindWorkspaceToMessage(
  this: AgentRuntimeInternal,
  options: {
    abortSignal?: AbortSignal;
    events: SessionEvent[];
    scope: RewindScope;
    targetMessageId: MessageId;
    traceContext: TraceContext;
  },
): Promise<WorkspaceRewindResult> {
  const sessionEvents = await this.eventStore.getEvents(this.sessionId);
  const checkpoint = selectCheckpointForMessage(sessionEvents, options.targetMessageId);
  if (!checkpoint) {
    return this.finishUnavailableRewind({
      events: options.events,
      reason: "target_checkpoint_not_found",
      rewindId: `rewind_${crypto.randomUUID()}`,
      scope: options.scope,
      targetMessageId: options.targetMessageId,
      traceContext: options.traceContext,
    });
  }

  return this.rewindWorkspaceToCheckpoint({
    abortSignal: options.abortSignal,
    events: options.events,
    targetCheckpointId: checkpoint.checkpointId,
    traceContext: options.traceContext,
  });
}

async function rewindWorkspaceCascadeToMessage(
  this: AgentRuntimeInternal,
  options: {
    abortSignal?: AbortSignal;
    events: SessionEvent[];
    scope: RewindScope;
    targetMessageId: MessageId;
    traceContext: TraceContext;
  },
): Promise<WorkspaceRewindResult> {
  const sessionEvents = await this.eventStore.getEvents(this.sessionId);
  const activeMessages = await readActiveMessagesForWorkspaceRewind.call(this);
  const suffixMessageIds = activeSuffixMessageIdsForRewind(activeMessages, options.targetMessageId);
  const checkpoints = selectCheckpointsForMessages(
    sessionEvents,
    suffixMessageIds.length > 0 ? suffixMessageIds : [options.targetMessageId],
  );
  if (checkpoints.length === 0) {
    return this.finishUnavailableRewind({
      events: options.events,
      reason: "target_checkpoint_not_found",
      rewindId: `rewind_${crypto.randomUUID()}`,
      scope: options.scope,
      targetMessageId: options.targetMessageId,
      traceContext: options.traceContext,
    });
  }

  if (checkpoints.length === 1) {
    return this.rewindWorkspaceToCheckpoint({
      abortSignal: options.abortSignal,
      events: options.events,
      targetCheckpointId: checkpoints[0]!.checkpointId,
      traceContext: options.traceContext,
    });
  }

  return rewindWorkspaceToCheckpoints.call(this, {
    abortSignal: options.abortSignal,
    checkpoints,
    events: options.events,
    targetMessageId: options.targetMessageId,
    traceContext: options.traceContext,
  });
}

async function readActiveMessagesForWorkspaceRewind(
  this: AgentRuntimeInternal,
): Promise<MessageWithParts[]> {
  if (!this.sessionStore) return [];

  const session = await this.sessionStore.getSession(this.sessionId);
  const persistedMessages = await this.sessionStore.messages({
    sessionID: this.sessionId,
  });
  return activeSessionMessages(persistedMessages, {
    branchCutAfterMessageId: session?.revert?.branchCutAfterMessageID,
    rewindCreatedMessageId: session?.revert?.createdMessageID,
    rewindKeptMessageIds: session?.revert?.keptMessageIDs,
    rewindTargetMessageId: session?.revert?.targetMessageID,
  });
}

async function rewindWorkspaceToCheckpoints(
  this: AgentRuntimeInternal,
  options: {
    abortSignal?: AbortSignal;
    checkpoints: CheckpointCreatedPayload[];
    events: SessionEvent[];
    targetMessageId: MessageId;
    traceContext: TraceContext;
  },
): Promise<WorkspaceRewindResult> {
  const baselineCheckpoint = options.checkpoints[0]!;
  const latestCheckpoint = options.checkpoints.at(-1)!;
  const rewindId = `rewind_${crypto.randomUUID()}`;

  if (!this.artifactStore || !this.fileSystemPort) {
    return this.finishUnavailableRewind({
      checkpoint: latestCheckpoint,
      events: options.events,
      reason: !this.artifactStore
        ? "artifact_store_not_configured"
        : "file_system_port_not_configured",
      rewindId,
      targetCheckpointId: latestCheckpoint.checkpointId,
      targetMessageId: options.targetMessageId,
      traceContext: options.traceContext,
    });
  }

  const evaluation = evaluateRewindTarget({
    checkpointAvailable: true,
    items: buildMessageRewindEvaluationItems(await readActiveMessagesForWorkspaceRewind.call(this)),
    scope: RewindScope.Workspace,
    targetMessageId: options.targetMessageId,
  });

  if (
    evaluation.strategy !== RewindStrategy.ActiveChain &&
    evaluation.strategy !== RewindStrategy.FileOnly
  ) {
    return this.finishUnavailableRewind({
      checkpoint: latestCheckpoint,
      evaluation,
      events: options.events,
      reason: evaluation.reason,
      rewindId,
      targetCheckpointId: latestCheckpoint.checkpointId,
      targetMessageId: options.targetMessageId,
      traceContext: options.traceContext,
    });
  }

  const checkpointsToRestore = [...options.checkpoints].reverse();
  const artifacts: Array<{
    checkpoint: CheckpointCreatedPayload;
    artifact: WorkspaceCheckpointArtifact;
  }> = [];
  for (const checkpoint of checkpointsToRestore) {
    throwIfTurnAborted(options.abortSignal);
    try {
      artifacts.push({
        checkpoint,
        artifact: await readWorkspaceCheckpointArtifact.call(this, {
          checkpoint,
          traceContext: options.traceContext,
          abortSignal: options.abortSignal,
        }),
      });
    } catch (error) {
      if (isTurnCancellationError(error, options.abortSignal)) {
        throw createTurnCancelledError(error);
      }
      this.logger?.warn("Workspace cascade rewind checkpoint read failed", {
        ...traceContextToLogContext(options.traceContext),
        checkpointId: checkpoint.checkpointId,
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "rewind.cascade.snapshot.read.failed",
        module: "core.runtime",
        snapshotRef: checkpoint.snapshotRef,
        status: "failed",
      });
      return this.finishUnavailableRewind({
        checkpoint,
        events: options.events,
        reason: "checkpoint_snapshot_unavailable",
        rewindId,
        targetCheckpointId: checkpoint.checkpointId,
        targetMessageId: options.targetMessageId,
        traceContext: options.traceContext,
      });
    }
  }

  const restoredFiles: WorkspaceRewindRestoredFile[] = [];
  for (const { artifact } of artifacts) {
    throwIfTurnAborted(options.abortSignal);
    // cascade is the external high-level interface for message-level undo in the UI. One message-level undo can span several
    // file-change checkpoints. Read every artifact fully first, then write files in reverse creation order; that way a
    // foreseeable failure like a missing/corrupt artifact cannot happen after the workspace is already half-rolled-back.
    restoredFiles.push(
      ...(await this.restoreWorkspaceCheckpointArtifact(
        artifact,
        options.traceContext,
        options.abortSignal,
      )),
    );
  }

  const createdMessageId = createMessageId();
  const noticeBody = `${formatWorkspaceRewindNoticeBody({
    checkpoint: baselineCheckpoint,
    evaluation,
    restoredFiles,
    rewindId,
  })}\nrestoredCheckpoints: ${options.checkpoints.length}`;
  await this.persistSyntheticUserNotice(createdMessageId, noticeBody, options.traceContext);
  this.messageHistory.addAttachment("rewind_notice", noticeBody);

  const event = this.createEvent(
    SessionEventType.RewindTriggered,
    {
      rewindId,
      scope: RewindScope.Workspace,
      strategy: evaluation.strategy,
      targetMessageId: options.targetMessageId,
      targetCheckpointId: baselineCheckpoint.checkpointId,
      compactBoundaryId: evaluation.compactBoundaryId,
      restoredSnapshotRef: baselineCheckpoint.snapshotRef,
      createdMessageId,
      reason: evaluation.reason,
    },
    options.traceContext,
  );
  await this.appendEvent(event, options.traceContext);
  options.events.push(event);

  const fileText = `${restoredFiles.length} file${restoredFiles.length === 1 ? "" : "s"}`;
  const checkpointText = `${options.checkpoints.length} checkpoint${options.checkpoints.length === 1 ? "" : "s"}`;
  const strategyText =
    evaluation.strategy === RewindStrategy.FileOnly
      ? " Workspace files were restored; conversation history stayed at the compacted context."
      : "";

  return {
    checkpoint: baselineCheckpoint,
    evaluation,
    restoredFiles,
    response: `Rewound workspace through ${checkpointText} to checkpoint ${baselineCheckpoint.checkpointId}: restored ${fileText}.${strategyText}`,
    rewindId,
    strategy: evaluation.strategy,
  };
}

async function readWorkspaceCheckpointArtifact(
  this: AgentRuntimeInternal,
  options: {
    abortSignal?: AbortSignal;
    checkpoint: CheckpointCreatedPayload;
    traceContext: TraceContext;
  },
): Promise<WorkspaceCheckpointArtifact> {
  const read = await this.artifactStore!.readToolResultArtifact(
    {
      uri: options.checkpoint.snapshotRef,
      trace: options.traceContext,
    },
    { signal: options.abortSignal },
  );
  return parseWorkspaceCheckpointArtifact(JSON.parse(read.content));
}
type ConversationRewindPlan =
  | {
      // ConversationRewindResult.evaluation is an optional field of the outward result,
      // but an available plan has already passed active-chain validation, so the events persisted afterward must carry evaluation.
      evaluation: NonNullable<ConversationRewindResult["evaluation"]>;
      branchCutAfterMessageId: MessageId;
      branchGeneration: number;
      keptMessages: MessageWithParts[];
      kind: "available";
      persistedMessages: MessageWithParts[];
      removedTurnIds: string[];
      removedMessageIds: string[];
      rewindId: string;
    }
  | {
      evaluation?: NonNullable<ConversationRewindResult["evaluation"]>;
      kind: "unavailable";
      reason: string;
      rewindId: string;
    };

export async function rewindConversationToMessage(
  this: AgentRuntimeInternal,
  options: {
    abortSignal?: AbortSignal;
    events: SessionEvent[];
    scope?: RewindScope;
    targetMessageId: MessageId;
    traceContext: TraceContext;
  },
): Promise<ConversationRewindResult> {
  const plan = await buildConversationRewindPlan.call(this, {
    targetMessageId: options.targetMessageId,
    // Only pure conversation scope enables assistant-anchor backtracking (the v4 edit/retry path);
    // the explicit both/cascade flows keep strict target validation.
    remapAssistantAnchor: options.scope === undefined || options.scope === RewindScope.Conversation,
  });
  if (plan.kind === "unavailable") {
    return finishUnavailableConversationRewind.call(this, {
      evaluation: plan.evaluation,
      events: options.events,
      reason: plan.reason,
      rewindId: plan.rewindId,
      targetMessageId: options.targetMessageId,
      traceContext: options.traceContext,
    });
  }

  return applyConversationRewindPlan.call(this, {
    abortSignal: options.abortSignal,
    events: options.events,
    plan,
    targetMessageId: options.targetMessageId,
    traceContext: options.traceContext,
  });
}

async function buildConversationRewindPlan(
  this: AgentRuntimeInternal,
  options: {
    targetMessageId: MessageId;
    /**
     * The assistant-anchor backtrack mapping switch: enabled only for pure conversation scope (v4 editUserQuery/retryTurn's
     * `/rewind conversation <assistantMessageId>`); the explicit cascade/both TUI
     * flows keep strict user-prompt target validation (precheck reject; no implicit widening of the rollback range).
     */
    remapAssistantAnchor?: boolean;
  },
): Promise<ConversationRewindPlan> {
  const rewindId = `rewind_${crypto.randomUUID()}`;
  if (!this.sessionStore) {
    return {
      kind: "unavailable",
      reason: "conversation_rewind_requires_session_store",
      rewindId,
    };
  }

  const session = await this.sessionStore.getSession(this.sessionId);
  const persistedMessages = await this.sessionStore.messages({
    sessionID: this.sessionId,
  });
  // The rewind target can sit before the current compact boundary. Locating the edit target may only
  // apply the append-only branch cut; the compact scope serves provider history only and must not hide the target early.
  const activeMessages = selectActiveConversationBranch(persistedMessages, {
    branchCutAfterMessageId: session?.revert?.branchCutAfterMessageID,
    rewindCreatedMessageId: session?.revert?.createdMessageID,
    rewindKeptMessageIds: session?.revert?.keptMessageIDs,
    rewindTargetMessageId: session?.revert?.targetMessageID,
  });
  const requestedIndex = activeMessages.findIndex(
    (message) => message.info.id === options.targetMessageId,
  );
  // v4 editUserQuery/retryTurn uses the same turn's assistant messageId as the rewind anchor,
  // because the user row has no stable messageId. Backtracking that anchor to its turn's user prompt
  // lets both the persisted messages and the runtime history truncate from that prompt, so an edit rerun or cold recovery cannot bring the old branch back.
  let targetIndex = requestedIndex;
  if (
    options.remapAssistantAnchor === true &&
    requestedIndex >= 0 &&
    !isRewindableUserPrompt(activeMessages[requestedIndex]!)
  ) {
    targetIndex = -1;
    for (let index = requestedIndex - 1; index >= 0; index -= 1) {
      if (isRewindableUserPrompt(activeMessages[index]!)) {
        targetIndex = index;
        break;
      }
    }
  }
  const effectiveTargetMessageId =
    targetIndex >= 0 ? activeMessages[targetIndex]!.info.id : options.targetMessageId;
  const evaluation = evaluateRewindTarget({
    items: buildMessageRewindEvaluationItems(activeMessages),
    scope: RewindScope.Conversation,
    targetMessageId: effectiveTargetMessageId,
  });

  if (evaluation.strategy !== RewindStrategy.ActiveChain || targetIndex < 0) {
    return {
      evaluation,
      kind: "unavailable",
      reason:
        targetIndex < 0
          ? requestedIndex < 0
            ? "target_message_not_found"
            : "target_message_is_not_user_prompt"
          : evaluation.reason,
      rewindId,
    };
  }

  const targetMessage = activeMessages[targetIndex]!;
  if (!isRewindableUserPrompt(targetMessage)) {
    // The strict path (remapAssistantAnchor off): a non-user-prompt target stays a precheck reject.
    return {
      evaluation,
      kind: "unavailable",
      reason: "target_message_is_not_user_prompt",
      rewindId,
    };
  }

  return {
    evaluation,
    branchCutAfterMessageId: persistedMessages.at(-1)!.info.id as MessageId,
    branchGeneration: (session?.revert?.branchGeneration ?? 0) + 1,
    keptMessages: activeMessages.slice(0, targetIndex),
    kind: "available",
    persistedMessages,
    removedMessageIds: activeMessages.slice(targetIndex).map((message) => String(message.info.id)),
    removedTurnIds: activeMessages
      .slice(targetIndex)
      .flatMap((message) =>
        message.info.anchor?.turnId ? [String(message.info.anchor.turnId)] : [],
      ),
    rewindId,
  };
}

async function applyConversationRewindPlan(
  this: AgentRuntimeInternal,
  options: {
    abortSignal?: AbortSignal;
    events: SessionEvent[];
    plan: Extract<ConversationRewindPlan, { kind: "available" }>;
    targetMessageId: MessageId;
    traceContext: TraceContext;
  },
): Promise<ConversationRewindResult> {
  throwIfTurnAborted(options.abortSignal);
  const {
    branchCutAfterMessageId,
    branchGeneration,
    evaluation,
    keptMessages,
    persistedMessages,
    removedTurnIds,
    removedMessageIds,
    rewindId,
  } = options.plan;
  await cancelRemovedBranchBackgroundTasks.call(this, {
    removedTurnIds,
    traceContext: options.traceContext,
  });
  await this.sessionStore!.setRevert({
    sessionID: this.sessionId,
    revert: {
      // Saving only target/created cannot restore the old rewind prefix after consecutive edits or a restart.
      // keptMessageIDs stores the preserved prefix of the active branch from before this rewind, keeping old branches from resurfacing.
      keptMessageIDs: keptMessages.map((message) => message.info.id as MessageId),
      branchCutAfterMessageID: branchCutAfterMessageId,
      branchGeneration,
      messageID: keptMessages.at(-1)?.info.id ?? options.targetMessageId,
      kind: "conversation_rewind",
      scope: RewindScope.Conversation,
      targetMessageID: options.targetMessageId,
    },
  });
  this.branchGeneration = branchGeneration;
  this.runtimeTaskRegistry.setActiveBranchGeneration?.(branchGeneration);

  await rebuildConversationDerivedState.call(this, {
    branchCutAfterMessageId,
    keptMessageIds: keptMessages.map((message) => message.info.id as MessageId),
    persistedMessages,
    targetMessageId: options.targetMessageId,
    traceContext: options.traceContext,
  });

  const event = this.createEvent(
    SessionEventType.RewindTriggered,
    {
      rewindId,
      scope: RewindScope.Conversation,
      strategy: evaluation.strategy,
      targetMessageId: options.targetMessageId,
      compactBoundaryId: evaluation.compactBoundaryId,
      branchCutAfterMessageId,
      branchGeneration,
      // The full child identity may have no projection row; the committed branch's actual suffix proves which sources were revoked.
      removedMessageIds,
      reason: evaluation.reason,
    },
    options.traceContext,
  );
  await this.appendEvent(event, options.traceContext);
  options.events.push(event);

  this.logger?.info("Conversation rewind applied", {
    ...traceContextToLogContext(options.traceContext),
    event: "rewind.conversation.completed",
    keptMessageCount: keptMessages.length,
    branchGeneration,
    module: "core.runtime",
    status: "completed",
    targetMessageId: options.targetMessageId,
  });

  return {
    evaluation,
    keptMessageCount: keptMessages.length,
    response: `Rewound conversation to before message ${options.targetMessageId}.`,
    rewindId,
    strategy: evaluation.strategy,
    targetMessageId: options.targetMessageId,
  };
}

async function cancelRemovedBranchBackgroundTasks(
  this: AgentRuntimeInternal,
  options: { removedTurnIds: string[]; traceContext: TraceContext },
): Promise<void> {
  const removed = new Set(options.removedTurnIds);
  if (removed.size === 0) return;
  const tasks = Object.values(this.runtimeTaskRegistry.all()).filter(
    (task) =>
      task.branchGeneration === this.branchGeneration &&
      task.turnId !== undefined &&
      removed.has(String(task.turnId)) &&
      task.status === "running",
  );
  for (const task of tasks) {
    const result = await this.stopBackgroundTask(task.taskId, {
      traceContext: options.traceContext,
    });
    if (!result.ok) {
      // fail closed: when the old branch's background work cannot be confirmed stopped, do not commit the branch cut and do not touch the workspace.
      throw new Error(`rewind background task cancellation failed: ${task.taskId}`);
    }
  }
}

async function finishUnavailableConversationRewind(
  this: AgentRuntimeInternal,
  options: {
    evaluation?: NonNullable<ConversationRewindResult["evaluation"]>;
    events: SessionEvent[];
    reason: string;
    rewindId: string;
    targetMessageId: MessageId;
    traceContext: TraceContext;
  },
): Promise<ConversationRewindResult> {
  // A failure/conflict is not an already-committed branch cut, so no RewindTriggered may be forged.
  // Otherwise the live projection trims the UI while the store/provider history still keeps the old branch.
  return {
    evaluation: options.evaluation,
    keptMessageCount: 0,
    response: formatUnavailableRewindResponse(options.reason, undefined, options.targetMessageId),
    rewindId: options.rewindId,
    strategy: options.evaluation?.strategy ?? RewindStrategy.Unavailable,
    targetMessageId: options.targetMessageId,
  };
}

async function rebuildConversationDerivedState(
  this: AgentRuntimeInternal,
  options: {
    branchCutAfterMessageId: MessageId;
    keptMessageIds: MessageId[];
    persistedMessages: MessageWithParts[];
    targetMessageId: MessageId;
    traceContext: TraceContext;
  },
): Promise<void> {
  const branchOptions = {
    branchCutAfterMessageId: options.branchCutAfterMessageId,
    rewindKeptMessageIds: options.keptMessageIds,
    rewindTargetMessageId: options.targetMessageId,
  };

  // Branch rebuild, so compact/microcompact/read cache and provider usage cannot leak the old branch.
  this.messageHistory.reset();
  await hydrateMessageHistoryFromSession({
    artifactStore: this.artifactStore,
    history: this.messageHistory,
    messages: options.persistedMessages,
    ...branchOptions,
  });
  await hydrateReadFileStateFromSession({
    messages: options.persistedMessages,
    readFileState: this.readFileState,
    // rewind does not reload context: the MEMORY.md record written at session start is kept.
    retainContextSeeds: true,
    workingDirectory: this.workingDirectory,
    workspaceRoot: this.workspaceRoot,
    ...branchOptions,
  });
  rebuildContextPrefix(this);
  this.injectTargetStateIntoMessageHistory(
    await this.readSessionTargetForContext(options.traceContext),
  );

  const activeMessages = activeSessionMessages(options.persistedMessages, branchOptions);
  const timelineActiveMessages = activeSessionMessages(options.persistedMessages, {
    ...branchOptions,
    includeCompactPreservedSegment: false,
  });
  const latestAssistant = [...timelineActiveMessages]
    .reverse()
    .find((message) => message.info.role === "assistant");
  this.latestConversationMessageId = getLatestActiveSessionMessageId(timelineActiveMessages);
  this.latestAssistantMessageId = latestAssistant?.info.id;
  this.latestAssistantTurnId = latestAssistant?.info.anchor?.turnId as TurnId | undefined;
  this.lastAssistantCompletedAtMs =
    latestAssistant && "completed" in latestAssistant.info.time
      ? latestAssistant.info.time.completed
      : undefined;
  this.messageHistory.setCacheMiss();
  this.mainTurnCacheHitAggregate = mainTurnCacheHitAggregateFromMessages({
    activeMessages,
    persistedMessages: options.persistedMessages,
  });
  this.turnNumber = activeMessages.filter(isRewindableUserPrompt).length;
  this.currentTurnFileChanges = new Map();
  this.autoCompactConsecutiveFailures = 0;
}

// Fix reason: a hidden reminder sits between the user input and the assistant. The assistant-anchor backtrack stopped on it, leaving the old input in history;
// turnNumber also counted it as a turn, making cold recovery one larger than live. It is not a conversation message, and both places now skip it.
function isRewindableUserPrompt(message: MessageWithParts): boolean {
  return message.info.role === "user" && !message.info.summary && !isHiddenReminderMessage(message);
}
