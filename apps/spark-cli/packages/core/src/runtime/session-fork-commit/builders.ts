import { randomUUID } from "node:crypto";
import {
  createModelId,
  createModelProviderId,
  type CreateSessionInput,
  type ModelSelection,
  type PermissionRuleset,
} from "@spark/contracts";
import type { ExecutionState } from "@spark/shared";
import { systemReminderRuntimeMetadata } from "../../agent/message-history.js";
import {
  CoreErrorType,
  createCoreError,
  createMessageId,
  createPartId,
  createToolCallId,
  createTurnId,
} from "../deps.js";
import type {
  SessionEntryInfo,
  MessageId,
  MessageWithParts,
  PartId,
  SessionGoal,
  SessionId,
  SessionInfo,
  TargetCompletionVerificationPayload,
} from "../deps.js";
import {
  emptyTokenUsageInfo,
  formatConversationForkNoticeBody,
  slugify,
} from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { readRuntimeExecutionState } from "../execution-state.js";
import { cloneModelSelection } from "../model-selection.js";
import { buildSyntheticUserNoticePartMetadata } from "../methods/synthetic-notice-metadata.js";
import type { StableConversationForkTargetCwd } from "../types.js";
import { activeSessionMessages } from "../../agent/session-history-hydrator.js";
import { parseEnvironmentAnnouncement } from "../../context/sections/env-info.js";
import { buildChildEnvironmentUpdate } from "../methods/context-refresh.js";
import { buildRuntimeReminderMessage } from "../methods/runtime-reminder-persistence.js";
import type { ForkIdentityInput, ForkIdentityMap } from "./contract.js";

/**
 * The Gen UI directory changes with the session id, and the history the child session copies holds the parent's directory.
 * Fix reason: it used to be announced only at the child session's next input-attachment collection; if the child session's first request was a new-turn notification (no collection),
 * the model wrote files by the parent's directory and they landed outside the child session's own directory. A fork now writes an environment update directly.
 * When forking to another cwd (a managed worktree), pass childCwd: the update also writes the new working directory and the directory is computed from it;
 * when the parent announcement has no directory, write it anyway when childCwd is present, or the child session's first request still sees the parent's working directory
 * (an unchanged cwd produces no working-directory line).
 */
export function buildForkEnvironmentUpdate(
  runtime: AgentRuntimeInternal,
  sourceMessages: readonly MessageWithParts[],
  childSessionId: SessionId,
  modelSelection: ModelSelection | undefined,
  childCwd?: string,
): MessageWithParts | undefined {
  // The baseline takes the child session's post-resume model view, the same comparison target as the child session's next announcement;
  // no backfill when the announcement predates the compression - the child session's next announcement sends the complete block.
  const announced = latestEnvironmentAnnouncement(activeSessionMessages([...sourceMessages]));
  if (!announced || (!announced.snapshot.visualizationDirectory && !childCwd)) return undefined;
  const entry = buildChildEnvironmentUpdate(
    runtime,
    announced.snapshot,
    childSessionId,
    announced.hasFullBlock,
    childCwd,
  );
  const record = entry && buildRuntimeReminderMessage(runtime, entry);
  if (!record) return undefined;
  return {
    info: {
      ...record.info,
      sessionID: childSessionId,
      ...(modelSelection ? { modelSelection: cloneModelSelection(modelSelection) } : {}),
    },
    parts: record.parts.map((part) => ({ ...part, sessionID: childSessionId })),
  };
}

/** A snapshot of the latest environment announcement in the messages; treated as absent when the latest one has no parseable metadata.*/
function latestEnvironmentAnnouncement(messages: readonly MessageWithParts[]) {
  let latest: ReturnType<typeof parseEnvironmentAnnouncement> | null = null;
  let hasFullBlock = false;
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== "text") continue;
      const runtimeMessage = part.metadata?.runtimeMessage as Record<string, unknown> | undefined;
      if (runtimeMessage?.source !== "environment") continue;
      latest = parseEnvironmentAnnouncement(runtimeMessage.environment);
      if (latest?.full) hasFullBlock = true;
    }
  }
  return latest ? { snapshot: latest.snapshot, hasFullBlock } : undefined;
}

export function stableForkError(message: string, context: Record<string, unknown> = {}): Error {
  return createCoreError(CoreErrorType.InvalidStateTransition, message, {
    context,
    recoverable: true,
  });
}

export function buildForkedSessionInput(
  runtime: AgentRuntimeInternal,
  parentSession: SessionInfo,
  forkedSessionId: SessionId,
  kind: "fork" | "selection_side_chat" = "fork",
  targetCwd?: StableConversationForkTargetCwd,
): CreateSessionInput {
  const now = Date.now();
  // Forking to a managed worktree under the same workspace: only the cwd changes, the workspaceID follows the parent (empty locally),
  // and the session still belongs to the project by workspace key. projectID is derived by bootstrap from the mapped source repo path,
  // consistent with a newly created worktree session; session-level allow rules bind to the parent cwd and do not carry into the new directory.
  const placement = targetCwd
    ? {
        projectID: targetCwd.projectID,
        directory: targetCwd.directory,
        path: targetCwd.directory,
        permission: migrateForkPermissionToWorkspace(parentSession.permission),
      }
    : {
        projectID: parentSession.projectID,
        directory: parentSession.directory,
        path: parentSession.path,
        permission: parentSession.permission,
      };
  return {
    id: forkedSessionId,
    projectID: placement.projectID,
    workspaceID: parentSession.workspaceID,
    parentID: runtime.sessionId,
    traceID: runtime.rootTraceContext.traceId,
    taskType: kind,
    slug: `${slugify(parentSession.slug)}-${kind}-${now.toString(36)}`.slice(0, 120),
    directory: placement.directory,
    path: placement.path,
    // Only the trailing number of the parent title increments, avoiding prefix stacking across consecutive forks; same-parent forks may share a name, with no store count.
    title:
      kind === "selection_side_chat"
        ? "Selection side chat"
        : parentSession.title.replace(
            /(?:\((\d+)\))?$/,
            (_suffix, number: string | undefined) => `(${BigInt(number ?? 1) + 1n})`,
          ),
    titleSource: "generated",
    version: parentSession.version,
    permission: placement.permission,
    time: {
      created: now,
      updated: now,
    },
  };
}

/**
 * The session permission migration rules when forking to another cwd (managed worktree).
 * A session-level ruleset exists only on `scope: "session"` tasks; its allow rules precipitate from the user's 'always allow',
 * with ruleContent taken from the tool input (absolute paths of file_path/path, commands relative to the parent cwd) - bound to the parent directory.
 * - allow: not inherited across directories; the child session re-confirms in the new directory;
 * - deny/ask: only ever tighten permissions, kept verbatim so a directory-changing fork never loosens them;
 * - mode/scope/version and other non-rule fields are path-independent and kept verbatim.
 */
export function migrateForkPermissionToWorkspace(
  permission: PermissionRuleset | undefined,
): PermissionRuleset | undefined {
  if (!permission || !("allow" in permission)) return permission;
  const { allow: _pathBoundAllowRules, ...rest } = permission;
  return rest;
}

export function createForkIdentityMap(options: ForkIdentityInput): ForkIdentityMap {
  const messageIds = new Map<MessageId, MessageId>();
  const partIds = new Map<PartId, PartId>();
  const turnIds = new Map<string, string>();
  const productTurnIds = new Map<string, string>();
  const targetIds = new Map<string, string>();
  const verifierEntryIds = new Map<string, string>();
  const verificationIds = new Map<string, string>();
  const toolCallIds = new Map<string, string>();
  const noticeHiddenMessageId = createMessageId();
  const notice = {
    hiddenMessageId: noticeHiddenMessageId,
    hiddenPartId: createPartId(),
    messageId: createMessageId(),
    partId: createPartId(),
    turnId: createTurnId(),
    productTurnId: String(noticeHiddenMessageId),
  };
  const addTurn = (id: unknown) => {
    if (typeof id === "string" && id && !turnIds.has(id)) {
      turnIds.set(id, String(createTurnId()));
    }
  };
  const addProductTurn = (id: unknown) => {
    if (typeof id !== "string" || !id || productTurnIds.has(id)) return;
    const messageId = messageIds.get(id as MessageId);
    productTurnIds.set(id, String(messageId ?? createTurnId()));
  };

  for (const message of options.messages) {
    messageIds.set(message.info.id, createMessageId());
    for (const part of message.parts) {
      partIds.set(part.id, createPartId());
      if (part.type === "tool") {
        toolCallIds.set(part.callID, String(createToolCallId()));
        if (part.state.status === "completed") {
          for (const attachment of part.state.attachments ?? []) {
            partIds.set(attachment.id, createPartId());
          }
        }
      }
    }
  }
  for (const message of options.messages) {
    addTurn(message.info.anchor?.turnId);
    addProductTurn(message.info.anchor?.productTurnId);
    for (const part of message.parts) {
      if (part.type === "timeline") {
        addTurn(part.anchorTurnId);
        if (part.timelineType === "goal_verification") {
          if (!targetIds.has(part.targetId)) {
            targetIds.set(part.targetId, `fork_target_${randomUUID()}`);
          }
          if (!verificationIds.has(part.verificationId)) {
            verificationIds.set(part.verificationId, `fork_verify_${randomUUID()}`);
          }
        }
      }
      if (part.type === "compaction") addTurn(part.compactBoundary?.turnId);
    }
  }
  for (const goal of options.goalSnapshots) {
    if (!targetIds.has(goal.targetID)) {
      targetIds.set(goal.targetID, `fork_target_${randomUUID()}`);
    }
  }
  for (const entry of options.entries) {
    verifierEntryIds.set(entry.id, `fork_goal_verify_${randomUUID()}`);
    const payload = asRecord(asRecord(entry.data).payload);
    if (
      typeof payload.verificationId === "string" &&
      !verificationIds.has(payload.verificationId)
    ) {
      verificationIds.set(payload.verificationId, `fork_verify_${randomUUID()}`);
    }
    addTurn(payload.anchorTurnId);
  }
  return {
    parentSessionId: options.parentSessionId,
    childSessionId: options.childSessionId,
    messageIds,
    partIds,
    turnIds,
    productTurnIds,
    targetIds,
    verifierEntryIds,
    verificationIds,
    toolCallIds,
    notice,
  };
}

function mapForkIdentity(map: ReadonlyMap<string, string>, id: string, field: string): string {
  const mapped = map.get(id);
  if (!mapped) throw stableForkError(`Stable fork cannot remap ${field}`, { id });
  return mapped;
}

export function remapGoalForFork(goal: SessionGoal, identities: ForkIdentityMap): SessionGoal {
  return {
    ...goal,
    sessionID: identities.childSessionId,
    targetID: mapForkIdentity(identities.targetIds, goal.targetID, "goal target"),
    activeInputId: null,
    activeRunStartedAtMs: null,
    activeRunLastSeenAtMs: null,
  };
}

export function cloneVerifierEntryForAtomicFork(
  entry: SessionEntryInfo,
  identities: ForkIdentityMap,
): { entry: SessionEntryInfo; payload: TargetCompletionVerificationPayload } {
  const data = asRecord(entry.data);
  const payload = asRecord(data.payload);
  if (typeof payload.targetId !== "string" || typeof payload.verificationId !== "string") {
    throw stableForkError("Stable fork verifier entry has invalid identity", { entryId: entry.id });
  }
  const clonedPayload: Record<string, unknown> = {
    ...payload,
    targetId: mapForkIdentity(identities.targetIds, payload.targetId, "verifier target"),
    verificationId: mapForkIdentity(
      identities.verificationIds,
      payload.verificationId,
      "verification id",
    ),
  };
  if (typeof payload.anchorAssistantMessageId === "string") {
    clonedPayload.anchorAssistantMessageId = mapForkIdentity(
      identities.messageIds,
      payload.anchorAssistantMessageId,
      "verifier assistant anchor",
    );
  }
  if (typeof payload.anchorTurnId === "string") {
    clonedPayload.anchorTurnId = mapForkIdentity(
      identities.turnIds,
      payload.anchorTurnId,
      "verifier turn anchor",
    );
  }
  const nextEntryId = mapForkIdentity(identities.verifierEntryIds, entry.id, "verifier entry");
  const nextPayload = clonedPayload as unknown as TargetCompletionVerificationPayload;
  return {
    entry: {
      ...entry,
      id: nextEntryId,
      sessionID: identities.childSessionId,
      data: {
        ...data,
        eventId: randomUUID(),
        payload: nextPayload,
        forkOrigin: {
          entryId: entry.id,
          eventId: data.eventId,
          verificationId: payload.verificationId,
        },
      },
    },
    payload: nextPayload,
  };
}

export function buildAtomicForkNotice(
  runtime: AgentRuntimeInternal,
  options: {
    identities: ForkIdentityMap;
    modelSelection?: ModelSelection;
    executionState?: ExecutionState;
    sourceCommandId: string;
    targetMessageId: MessageId;
    /** When forking to a managed worktree, appends "worktree created" after the fork separator marker (section 8.2).*/
    targetCwd?: StableConversationForkTargetCwd;
  },
): MessageWithParts[] {
  const created = Date.now();
  const {
    hiddenMessageId: hiddenId,
    hiddenPartId,
    messageId: noticeId,
    partId: noticePartId,
    turnId: noticeTurnId,
    productTurnId,
  } = options.identities.notice;
  const anchorMessageId = options.identities.messageIds.get(options.targetMessageId) ?? hiddenId;
  const anchor = {
    turnId: noticeTurnId,
    productTurnId,
    orderedMessageIds: [hiddenId, noticeId],
    boundaryMessageId: noticeId,
  };
  const forkOrigin = {
    parentSessionId: runtime.sessionId,
    targetMessageId: options.targetMessageId,
  };
  const runtimeSelection = runtime.getSessionModelSelection();
  const modelSelection = options.modelSelection ?? runtimeSelection;
  return [
    {
      info: {
        id: hiddenId,
        sessionID: options.identities.childSessionId,
        role: "user",
        time: { created },
        agent: runtime.config.agentName ?? "spark-agent",
        modelSelection: modelSelection && cloneModelSelection(modelSelection),
        synthetic: true,
        source: "fork",
        visibility: "model-only",
        semantics: {
          origin: "system",
          kind: "fork_notice",
          uiVisibility: "hidden",
          providerVisibility: "visible",
          transcriptVisibility: "hidden",
        },
        anchor,
        metadata: { forkOrigin },
      },
      parts: [
        {
          id: hiddenPartId,
          sessionID: options.identities.childSessionId,
          messageID: hiddenId,
          type: "text",
          text: formatConversationForkNoticeBody(forkOrigin),
          synthetic: true,
          time: { start: created, end: created },
          // hydrate reads part metadata only; an independent source keeps the fork boundary and does not change the checkpoint's MCS behavior.
          metadata: buildSyntheticUserNoticePartMetadata("fork", "model-only", {
            forkOrigin,
            runtimeMessage: systemReminderRuntimeMetadata("conversation_fork"),
          }),
        },
      ],
    },
    {
      info: {
        id: noticeId,
        sessionID: options.identities.childSessionId,
        role: "assistant",
        time: { created, completed: created },
        parentID: hiddenId,
        modelId: modelSelection && createModelId(modelSelection.modelId),
        providerId: modelSelection && createModelProviderId(modelSelection.providerId),
        ...(modelSelection?.options?.reasoningLevel
          ? { reasoningLevel: modelSelection.options.reasoningLevel }
          : {}),
        // The branch hint is itself part of the new branch's history and must stay consistent with the branch's persisted state.
        ...(options.executionState ?? readRuntimeExecutionState(runtime)),
        agent: runtime.config.agentName ?? "spark-agent",
        path: { cwd: runtime.workingDirectory, root: runtime.workspaceRoot },
        cost: 0,
        tokens: emptyTokenUsageInfo(),
        finish: "completed",
        semantics: {
          origin: "system",
          kind: "timeline_event",
          uiVisibility: "visible",
          providerVisibility: "hidden",
          transcriptVisibility: "visible",
        },
        anchor,
        metadata: { forkOrigin },
      },
      parts: [
        {
          id: noticePartId,
          sessionID: options.identities.childSessionId,
          messageID: noticeId,
          type: "timeline",
          timelineType: "session_fork",
          display: "separator",
          status: "completed",
          anchorMessageId,
          anchorTurnId: noticeTurnId,
          sourceCommandId: options.sourceCommandId,
          parentSessionId: runtime.sessionId,
          targetMessageId: options.targetMessageId,
          restoredFileCount: 0,
          time: { start: created, end: created },
        },
        ...(options.targetCwd
          ? [
              {
                id: createPartId(`${String(noticePartId)}_worktree`),
                sessionID: options.identities.childSessionId,
                messageID: noticeId,
                type: "timeline" as const,
                timelineType: "worktree_creation" as const,
                display: "worklog" as const,
                status: "completed" as const,
                anchorMessageId,
                anchorTurnId: noticeTurnId,
                worktreeCreation: { ...options.targetCwd.worktreeCreation },
                time: { start: created, end: created },
              },
            ]
          : []),
      ],
    },
  ];
}

const SELECTION_SIDE_CHAT_BOUNDARY = [
  "The preceding conversation was inherited from the parent task for reference only.",
  "Do not continue the parent's active work automatically; answer only new questions sent in this side chat.",
  "Modify the workspace only when the user explicitly asks you to do so in this side chat.",
].join(" ");

export function buildSelectionSideChatBoundary(
  runtime: AgentRuntimeInternal,
  childSessionId: SessionId,
  modelSelection: ModelSelection | undefined,
): MessageWithParts {
  const created = Date.now();
  const messageId = createMessageId();
  const turnId = createTurnId();
  return {
    info: {
      id: messageId,
      sessionID: childSessionId,
      role: "user",
      time: { created },
      agent: runtime.config.agentName ?? "spark-agent",
      modelSelection: modelSelection && cloneModelSelection(modelSelection),
      synthetic: true,
      source: "selection_side_chat",
      visibility: "model-only",
      semantics: {
        origin: "system",
        kind: "system_reminder",
        source: "selection_side_chat",
        uiVisibility: "hidden",
        providerVisibility: "visible",
        transcriptVisibility: "hidden",
      },
      anchor: {
        turnId,
        productTurnId: String(messageId),
        orderedMessageIds: [messageId],
        boundaryMessageId: messageId,
        origin: "synthetic",
      },
    },
    parts: [
      {
        id: createPartId(),
        sessionID: childSessionId,
        messageID: messageId,
        type: "text",
        text: SELECTION_SIDE_CHAT_BOUNDARY,
        synthetic: true,
        time: { start: created, end: created },
        // hydrate reads part metadata; writing only info.source would degrade it to ordinary user text.
        metadata: buildSyntheticUserNoticePartMetadata(
          "selection_side_chat",
          "model-only",
          undefined,
        ),
      },
    ],
  };
}

export function withoutSelectionSideChatGoalBoundary(message: MessageWithParts): MessageWithParts {
  const anchor = message.info.anchor;
  if (!anchor?.goalBoundary) return message;
  const anchorWithoutGoalBoundary = { ...anchor };
  delete anchorWithoutGoalBoundary.goalBoundary;
  return {
    ...message,
    info: {
      ...message.info,
      anchor: anchorWithoutGoalBoundary,
    },
  };
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
