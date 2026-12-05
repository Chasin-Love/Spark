import type { RuntimeInputPresentation, ToolSearchDelivery } from "@spark/contracts";
import { createModelId, createModelProviderId } from "@spark/contracts";
import { SessionEventType, createPartId, traceContextToLogContext } from "../deps.js";
import { withConversationQuotes } from "../helpers/conversation-quotes.js";
import type {
  EnvInfo,
  MessageId,
  MessageInfo,
  MessagePart,
  MessageVisibility,
  Model,
  ModelTextContentBlock,
  SessionId,
  SessionProjection,
  SessionStorePort,
  TraceContext,
  SyntheticUserMessageSource,
  TurnInputIntentMetadata,
  TurnExecutionKind,
} from "../deps.js";
import {
  emptyTokenUsageInfo,
  isHiddenReminderMessage,
  toTokenUsageInfo,
} from "../helpers/index.js";
import type { ResolvedTurnAttachment } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  buildSyntheticUserNoticeMessageMetadata,
  buildSyntheticUserNoticePartMetadata,
  buildSyntheticUserNoticeSemantics,
} from "./synthetic-notice-metadata.js";
import { buildPersistedConversationInputIntent } from "./input-intent-persistence.js";
import { buildProjectionAnchor, mapSyntheticSourceToAnchorOrigin } from "./projection-anchor.js";

export async function persistUserPrompt(
  this: AgentRuntimeInternal,
  messageID: MessageId,
  input: string,
  attachments: ResolvedTurnAttachment[] | undefined,
  traceContext: TraceContext,
  options?: {
    /**
     * The input injected by drain lands the delivery semantics in a persistent fact (metadata.turnSteerDelivery),
     * and cold resume restores the split of "queue = independent round / guide = inline in current round" from it, consistent with the live structure.
     */
    steerDelivery?: "guide" | "queue";
    inputPresentation?: RuntimeInputPresentation;
    /**
     * (promotion atomicity): when a ledger id is given and the store supports it, setting the ledger to promoted
     * goes in the same transaction as the message/parts persistence, eliminating the orphan window of "queue consumed but no user message in the transcript"
     * (the old drain had no transaction across stores).
     */
    sessionInputId?: string;
    /** V4 command idempotency anchor; must come from CLI admission, and a new id must not be swapped in at drain time. */
    sourceCommandId?: string;
    clientId?: string;
    intent?: TurnInputIntentMetadata;
    /** The execution semantics needed by cold resume; it cannot exist only in the live TurnStarted. */
    executionKind?: TurnExecutionKind;
    /** The start of the engine-appended text; likewise stored for cold resume. */
    epilogueStart?: number;
  },
): Promise<void> {
  this.latestConversationMessageId = messageID;
  if (!this.sessionStore) return;

  const created = Date.now();
  const tools = Object.fromEntries(this.getTools().map((tool) => [tool.name, true]));
  const conversationInputIntent = buildPersistedConversationInputIntent(
    input,
    options?.intent,
    "drained",
  );
  const message: Parameters<SessionStorePort["saveMessage"]>[0] = {
    id: messageID,
    sessionID: this.sessionId,
    role: "user",
    time: {
      created,
    },
    agent: this.config.agentName ?? "spark-agent",
    modelSelection: this.getSessionModelSelection(),
    contextSnapshot: buildPersistedContextSnapshot(this.config.envInfo),
    semantics: {
      origin: "real_user",
      kind: "user_prompt",
      uiVisibility: "visible",
      providerVisibility: "visible",
      transcriptVisibility: "visible",
    },
    anchor: buildProjectionAnchor(
      traceContext,
      "realUser",
      options?.intent?.sourceCommandId ?? options?.sourceCommandId,
    ),
    system: this.config.systemPrompt,
    tools,
    ...(options?.inputPresentation ||
    options?.steerDelivery ||
    options?.clientId ||
    options?.intent ||
    options?.executionKind ||
    options?.epilogueStart !== undefined
      ? {
          metadata: {
            ...(options?.steerDelivery ? { turnSteerDelivery: options.steerDelivery } : {}),
            ...(options?.inputPresentation ? { inputPresentation: options.inputPresentation } : {}),
            ...(options?.intent ? { inputIntent: options.intent } : {}),
            ...(conversationInputIntent ? { conversationInputIntent } : {}),
            ...((options?.intent?.clientId ?? options?.clientId)
              ? { inputClientId: options?.intent?.clientId ?? options?.clientId }
              : {}),
            ...(options?.executionKind ? { executionKind: options.executionKind } : {}),
            ...(options?.intent?.highspeed ? { highspeed: options.intent.highspeed } : {}),
            ...(options?.epilogueStart === undefined
              ? {}
              : { epilogueStart: options.epilogueStart }),
          },
        }
      : {}),
  };
  const parts: MessagePart[] = [
    {
      id: createPartId(),
      sessionID: this.sessionId,
      messageID,
      type: "text",
      text: withConversationQuotes(
        input,
        options?.intent?.conversationQuotes,
        options?.intent?.botGroupSource,
      ),
      time: {
        start: created,
        end: created,
      },
    },
    ...(attachments ?? []).map(
      (attachment): MessagePart => ({
        id: createPartId(),
        sessionID: this.sessionId,
        messageID,
        type: "file",
        mime: attachment.mime,
        filename: attachment.filename,
        url: attachment.url,
        source: attachment.source,
        metadata: attachment.metadata,
      }),
    ),
  ];

  if (options?.sessionInputId && this.sessionStore.promoteSessionInput) {
    await this.sessionStore.promoteSessionInput({
      id: options.sessionInputId,
      sessionID: this.sessionId,
      message,
      parts,
    });
    this.logger?.debug("Session input promoted", {
      ...traceContextToLogContext(traceContext),
      event: "session_input.promoted",
      messageId: messageID,
      module: "core.runtime",
      sessionInputId: options.sessionInputId,
      status: "completed",
    });
    const sourceCommandId =
      options.intent?.sourceCommandId ?? options.sourceCommandId ?? options.sessionInputId;
    // Emit the event after the promotion transaction commits: the gateway may release the live-input pin only at this boundary.
    // If released at queue remove/TurnStarted, LRU churn would degrade commands/query to unknown before the transcript is persisted,
    // and the same input would be executed twice.
    await this.appendEvent(
      this.createEvent(
        SessionEventType.SessionInputPromoted,
        {
          pendingInputId: options.sessionInputId,
          sourceCommandId,
          messageId: messageID,
        },
        traceContext,
      ),
      traceContext,
    );
    return;
  }

  await this.persistMessage(message, traceContext);
  for (const part of parts) {
    await this.persistPart(part, traceContext);
  }
}

export async function persistSyntheticUserNotice(
  this: AgentRuntimeInternal,
  messageID: MessageId,
  text: string,
  traceContext: TraceContext,
): Promise<void> {
  await this.persistSyntheticUserNoticeForSession({
    messageID,
    sessionId: this.sessionId,
    source: "rewind",
    text,
    traceContext,
  });
}

export async function persistSyntheticUserNoticeForSession(
  this: AgentRuntimeInternal,
  options: {
    messageID: MessageId;
    sessionId: SessionId;
    source: SyntheticUserMessageSource;
    /** With multiple segments, one text part per segment, written in order into the same message. */
    text: string | readonly string[];
    traceContext: TraceContext;
    /** Extra structured metadata, merged with `{ source }` onto part.metadata, for the UI to recognize the message type. */
    metadata?: Record<string, unknown>;
    visibility?: MessageVisibility;
  },
): Promise<void> {
  const created = Date.now();
  const visibility = options.visibility ?? "model-only";
  const info: MessageInfo = {
    id: options.messageID,
    sessionID: options.sessionId,
    role: "user",
    time: {
      created,
    },
    agent: this.config.agentName ?? "spark-agent",
    metadata: buildSyntheticUserNoticeMessageMetadata(options.source, visibility, options.metadata),
    modelSelection: this.getSessionModelSelection(),
    semantics: buildSyntheticUserNoticeSemantics(options.source, visibility),
    anchor: buildProjectionAnchor(
      options.traceContext,
      mapSyntheticSourceToAnchorOrigin(options.source),
    ),
    source: options.source,
    system: this.config.systemPrompt,
    synthetic: true,
    visibility,
  };
  const texts = typeof options.text === "string" ? [options.text] : options.text;
  const parts: MessagePart[] = texts.map((text) => ({
    id: createPartId(),
    sessionID: options.sessionId,
    messageID: options.messageID,
    type: "text",
    text,
    synthetic: true,
    time: {
      start: created,
      end: created,
    },
    metadata: buildSyntheticUserNoticePartMetadata(options.source, visibility, options.metadata),
  }));
  // Reason for the fix: getLatestActiveSessionMessageId of cold resume skips hidden reminders (announcements such as the agent listing),
  // while here the pointer was always moved, so the compaction coverage boundary and timeline anchors of live and cold resume were inconsistent.
  // Use the same judgment, and pass in the same record about to be written (including the part), exactly the same as what cold resume reads.
  if (options.sessionId === this.sessionId && !isHiddenReminderMessage({ info, parts })) {
    this.latestConversationMessageId = options.messageID;
  }
  if (!this.sessionStore) return;

  // Multiple parts are written in the same transaction: on a mid-way failure no message with only the first few segments is left, and cold resume reads the same segment count as live.
  if (parts.length > 1 && this.sessionStore.commitMessageBundle) {
    await this.sessionStore.commitMessageBundle({
      sessionID: options.sessionId,
      messages: [{ info, parts }],
    });
    this.logger?.debug("Session message bundle persisted", {
      ...traceContextToLogContext(options.traceContext),
      event: "session.message_bundle.persisted",
      messageId: options.messageID,
      module: "core.runtime",
      partCount: parts.length,
      status: "completed",
    });
    return;
  }
  await this.persistMessage(info, options.traceContext);
  for (const part of parts) await this.persistPart(part, options.traceContext);
}

export async function persistAssistantMessage(
  this: AgentRuntimeInternal,
  messageID: MessageId,
  parentID: MessageId,
  created: number,
  update:
    | {
        toolSearchDelivery?: ToolSearchDelivery;
        completed?: number;
        error?: { name: string; data?: Record<string, unknown> };
        finish?: string;
        tokens?: ReturnType<typeof toTokenUsageInfo>;
        /** This step comes from a retry after signature repair; written into metadata, and after cold resume the projection keeps dropping the signature blocks from before the repair. */
        signedReasoningReset?: boolean;
      }
    | undefined,
  traceContext: TraceContext,
  model?: Model,
): Promise<void> {
  this.latestConversationMessageId = messageID;
  this.latestAssistantMessageId = messageID;
  if (traceContext.turnId) {
    this.latestAssistantTurnId = traceContext.turnId;
  }
  if (!this.sessionStore) return;
  const selection = this.getSessionModelSelection();
  const providerId =
    model?.providerId ?? (selection && createModelProviderId(selection.providerId));
  const modelId = model?.modelId ?? (selection && createModelId(selection.modelId));

  await this.persistMessage(
    {
      id: messageID,
      sessionID: this.sessionId,
      role: "assistant",
      ...(update?.toolSearchDelivery
        ? { metadata: { toolSearchDelivery: update.toolSearchDelivery } }
        : {}),
      time: {
        created,
        completed: update?.completed,
      },
      error: update?.error,
      parentID,
      // The default model may switch while a request is in progress; the model request path must explicitly pass in the model that generated this
      // message. The default is kept only for existing synthetic/fallback paths that do not go through a model result.
      modelId,
      providerId,
      mode: this.config.mode ?? "build",
      planEnabled: this.getPlanEnabled(),
      agent: this.config.agentName ?? "spark-agent",
      path: {
        cwd: this.workingDirectory,
        // cwd can change with Bash cd, and root must keep the identity of the session's initial workspace.
        root: this.workspaceRoot,
      },
      cost: 0,
      tokens: update?.tokens ?? emptyTokenUsageInfo(),
      finish: update?.finish,
      semantics: {
        origin: "agent_runtime",
        kind: "assistant_response",
        uiVisibility: "visible",
        providerVisibility: "visible",
        transcriptVisibility: "visible",
      },
      anchor: buildProjectionAnchor(traceContext),
      // Every save of the same message overwrites the whole row; the marker must be carried at completion, and not written only in some intermediate save.
      ...(update?.signedReasoningReset ? { metadata: { signedReasoningReset: true } } : {}),
    },
    traceContext,
  );
}

export async function persistMessage(
  this: AgentRuntimeInternal,
  input: Parameters<SessionStorePort["saveMessage"]>[0],
  traceContext: TraceContext,
  copyFrom?: Parameters<SessionStorePort["saveMessage"]>[1],
): Promise<void> {
  if (!this.sessionStore) return;
  await this.sessionStore.saveMessage(input, copyFrom);
  this.logger?.debug("Session message persisted", {
    ...traceContextToLogContext(traceContext),
    event: "session.message.persisted",
    messageId: input.id,
    module: "core.runtime",
    role: input.role,
    status: "completed",
  });
}

export async function persistPart(
  this: AgentRuntimeInternal,
  input: MessagePart,
  traceContext: TraceContext,
  copyFrom?: Parameters<SessionStorePort["savePart"]>[1],
): Promise<void> {
  if (!this.sessionStore) return;
  await this.sessionStore.savePart(input, copyFrom);
  this.logger?.debug("Session part persisted", {
    ...traceContextToLogContext(traceContext),
    event: "session.part.persisted",
    messageId: input.messageID,
    module: "core.runtime",
    partId: input.id,
    partType: input.type,
    status: "completed",
  });
}

/**
 * Write one text part per text block, one line per block in cold resume as in live; empty blocks are not written.
 * Without textBlocks (old path) the whole text is written as one part without a sequence number.
 */
export async function persistTextBlockParts(
  runtime: AgentRuntimeInternal,
  input: {
    messageId: MessageId;
    textBlocks: readonly ModelTextContentBlock[] | undefined;
    text: string;
    time: { start: number; end: number };
  },
  traceContext: TraceContext,
): Promise<void> {
  const textBlocks = input.textBlocks ?? [{ type: "text" as const, text: input.text }];
  for (const block of textBlocks) {
    if (block.text.length === 0) continue;
    await runtime.persistPart(
      {
        id: createPartId(),
        sessionID: runtime.sessionId,
        messageID: input.messageId,
        type: "text",
        text: block.text,
        ...(block.blockIndex !== undefined ? { blockIndex: block.blockIndex } : {}),
        time: { ...input.time },
      },
      traceContext,
    );
  }
}

function buildPersistedContextSnapshot(envInfo: EnvInfo | undefined):
  | {
      envInfo: EnvInfo;
    }
  | undefined {
  if (!envInfo) {
    return undefined;
  }

  return { envInfo: { ...envInfo } };
}

export async function rebuildProjection(this: AgentRuntimeInternal): Promise<SessionProjection> {
  const events = await this.eventStore.getEvents(this.sessionId);
  return this.eventReducer.reduce(events);
}
