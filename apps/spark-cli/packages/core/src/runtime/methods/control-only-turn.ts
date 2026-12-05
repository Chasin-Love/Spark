import {
  SessionEventType,
  createChildTraceContext,
  createMessageId,
  createPartId,
  createTurnId,
} from "../deps.js";
import type {
  MessageId,
  SyntheticUserMessageSource,
  TraceContext,
  TurnInputIntentMetadata,
  WorkflowLaunchMeta,
} from "../deps.js";
import { buildUserContentFromTurn } from "../helpers/index.js";
import { realUserRuntimeMetadata } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ControlOnlyTurnRuntimeCommand } from "../command-queue.js";
import { buildProjectionAnchor } from "./projection-anchor.js";
import { maybeStartGoalSummaryTitleGeneration } from "./goal-summary-title.js";
import { maybeStartSessionTitleGeneration } from "./session-title.js";

/**
 * The shared boundary for controlOnly user turns (used by both a `/goal` external query and a hub-launched workflow).
 *
 * Neither entry takes the ordinary `executeTurn`, yet both must persist one **user-visible, role=user** message, feed it into
 * runtime history (the model sees it next turn), then append a complete set of model-output-free turn boundaries
 * (`TurnStarted{executionKind:"controlOnly"}` + `TurnComplete{response:""}`) - otherwise the live
 * ProductProjection never receives TurnStarted, the query appears only after cold recovery, and a 0ms control turn would be misrendered by the modelChange
 * marker as 'worked 1 second'. The only real difference is **how** this message lands (a real user prompt vs a synthetic user message carrying
 * `workflowLaunch` metadata) and the title/follow-up side effects, each injected via the `persistMessage` callback
 * and the `afterTurnBoundary` callback.
 */
export async function emitControlOnlyUserTurn(
  this: AgentRuntimeInternal,
  options: {
    messageId: MessageId;
    /** The first-input title seed for `ensureSessionPersisted` (/goal uses the normalized objective; launch uses the workflow name).*/
    titleInput: string;
    /** The visible text that goes into runtime history (the model reads it next turn).*/
    historyText: string;
    /** `TurnStarted.input` (the degraded rendering for old clients / the TUI).*/
    turnInput: string;
    traceContext: TraceContext;
    inputId?: string;
    inputSource?: SyntheticUserMessageSource;
    workflowLaunch?: WorkflowLaunchMeta;
    intent?: TurnInputIntentMetadata;
    /** Persist this user message (real or synthetic) - the two paths' only real difference.*/
    persistMessage: () => Promise<void>;
    /** Optional side effect after the session's first persist and before turnNumber advances (the title sidecar etc.).*/
    afterTurnBoundary?: () => void;
  },
): Promise<void> {
  const { messageId, traceContext } = options;
  // The /goal entry can write runtime history before the first turn does; if addUser ran first,
  // the later lazy context init would rebuild messageHistory and wash out this real user query.
  await this.ensureContextInitialized(traceContext);
  await this.ensureSessionPersisted(options.titleInput, traceContext);
  // This kind of entry does not take the ordinary submitPrompt itself, but what it carries is the user's real intent. Writing both
  // runtime history and the session store here keeps the model context, desktop continuous and the phone replayable snapshot
  // share the same visible user intent.
  this.messageHistory.addUser(
    buildUserContentFromTurn(options.historyText, []),
    realUserRuntimeMetadata(),
  );
  await options.persistMessage();
  // Entries that do not go through executeTurn used to persist only the transcript; the live ProductProjection never got
  // TurnStarted, so the query appeared only after cold recovery. Here this real user input gets a complete model-output-free set of
  // turn boundaries; what follows (goal continuation / notification-driven turns) still opens separate turns and creates no second user bubble.
  const turnId = createTurnId();
  const turnTraceContext = createChildTraceContext(traceContext, {
    turnId,
    attributes: { turnNumber: this.turnNumber },
  });
  await this.appendEvent(
    this.createEvent(
      SessionEventType.TurnStarted,
      {
        turnNumber: this.turnNumber,
        input: options.turnInput,
        messageId,
        ...(options.inputId ? { inputId: options.inputId } : {}),
        // A visible query needs its own turn to render in real time, but it executes no agent itself. Without this state
        // the modelChange marker makes the UI misrender the 0ms control turn as 'worked 1 second' and briefly overwrite
        // session running/activeWorks。
        executionKind: "controlOnly",
        ...(options.inputSource ? { inputSource: options.inputSource } : {}),
        ...(options.workflowLaunch ? { workflowLaunch: options.workflowLaunch } : {}),
        ...(options.intent ? { intent: options.intent } : {}),
      },
      turnTraceContext,
    ),
    turnTraceContext,
  );
  await this.appendEvent(
    this.createEvent(
      SessionEventType.TurnComplete,
      {
        response: "",
        tokenCount: 0,
        toolCallCount: 0,
        duration: 0,
        resultType: "success",
        ...(options.inputId ? { inputId: options.inputId } : {}),
      },
      turnTraceContext,
    ),
    turnTraceContext,
  );
  options.afterTurnBoundary?.();
  this.turnNumber += 1;
  this.messageHistory.setCacheMiss();
}

/**
 * Persist the launch-turn user message of a hub-launched workflow.
 *
 * It is a **synthetic but semantically real user action** message: `synthetic: true` + the new
 * `source: "workflow_launch"`, yet carrying `origin: "real_user"` / `kind: "user_prompt"` and
 * visible on all three surfaces - ui/provider/transcript: the user clicked 'run' in the hub, and that is his real intent; the GUI just
 * uses `metadata.workflowLaunch` to draw the turn-tail run card instead of showing this text. The metadata goes into both message metadata (the cold-recovery
 * source) and the TurnStarted payload (the live-projection source, written by the caller) - the same copy in both places.
 */
export async function persistWorkflowLaunchUserMessage(
  this: AgentRuntimeInternal,
  options: {
    messageID: MessageId;
    text: string;
    meta: WorkflowLaunchMeta;
    traceContext: TraceContext;
  },
): Promise<void> {
  this.latestConversationMessageId = options.messageID;
  if (!this.sessionStore) return;

  const created = Date.now();
  await this.persistMessage(
    {
      id: options.messageID,
      sessionID: this.sessionId,
      role: "user",
      time: { created },
      agent: this.config.agentName ?? "spark-agent",
      // Cold-recovery source: transcript-hydration rebuilds the launch-card row from source === "workflow_launch" + metadata.workflowLaunch.
      //
      metadata: { workflowLaunch: options.meta },
      modelSelection: this.getSessionModelSelection(),
      semantics: {
        // A real user action: not an agent_runtime system reminder; the model reads it next turn as a real user prompt.
        origin: "real_user",
        kind: "user_prompt",
        source: "workflow_launch",
        uiVisibility: "visible",
        providerVisibility: "visible",
        transcriptVisibility: "visible",
      },
      anchor: buildProjectionAnchor(options.traceContext, "realUser"),
      source: "workflow_launch",
      system: this.config.systemPrompt,
      synthetic: true,
      tools: Object.fromEntries(this.getTools().map((tool) => [tool.name, true])),
      visibility: "user-visible",
    },
    options.traceContext,
  );
  await this.persistPart(
    {
      id: createPartId(),
      sessionID: this.sessionId,
      messageID: options.messageID,
      type: "text",
      text: options.text,
      synthetic: true,
      time: { start: created, end: created },
      metadata: { source: "workflow_launch", visibility: "user-visible" },
    },
    options.traceContext,
  );
}

/**
 * Run one queued controlOnly turn ({@link ControlOnlyTurnRuntimeCommand}): same persistence as the hub launch turn -
 * a synthetic `workflow_launch` user message + metadata + complete turn boundaries; only the timing is decided by the queue.
 */
export async function runControlOnlyTurnCommand(
  this: AgentRuntimeInternal,
  command: ControlOnlyTurnRuntimeCommand,
): Promise<void> {
  const messageId = createMessageId();
  await emitControlOnlyUserTurn.call(this, {
    messageId,
    titleInput: command.titleInput,
    historyText: command.text,
    turnInput: command.text,
    traceContext: command.traceContext,
    ...(command.inputId === undefined ? {} : { inputId: command.inputId }),
    inputSource: "workflow_launch",
    workflowLaunch: command.workflowLaunch,
    persistMessage: () =>
      persistWorkflowLaunchUserMessage.call(this, {
        messageID: messageId,
        text: command.text,
        meta: command.workflowLaunch,
        traceContext: command.traceContext,
      }),
  });
}

export async function recordExternalUserPrompt(
  this: AgentRuntimeInternal,
  input: string,
  options?: {
    goalSummaryTargetID?: string;
    traceContext?: TraceContext;
    intent?: TurnInputIntentMetadata;
  },
): Promise<MessageId> {
  const traceContext = options?.traceContext ?? this.rootTraceContext;
  const canonicalInput = options?.intent?.text?.trim() || input;
  const messageId = createMessageId();
  await emitControlOnlyUserTurn.call(this, {
    messageId,
    titleInput: canonicalInput,
    historyText: input,
    turnInput: input,
    traceContext,
    inputId: options?.intent?.sourceCommandId,
    intent: options?.intent,
    // The /goal command itself does not take the ordinary submitPrompt, but the objective of the first goal set is the user's real
    // query; the auto-continuation reminder is still marked model-only by the runtime.
    persistMessage: () =>
      this.persistUserPrompt(messageId, input, undefined, traceContext, {
        intent: options?.intent,
        sessionInputId: options?.intent?.queueItemId,
        executionKind: "controlOnly",
      }),
    afterTurnBoundary: () => {
      // The first query must start the title sidecar while turnNumber is still 0, or the first-turn gate would
      // misjudge it as a later turn, generating only the goal summaryTitle while keeping the first_input session title.
      const titleGenerationStarted = maybeStartSessionTitleGeneration.call(
        this,
        canonicalInput,
        messageId,
        traceContext,
        { goalSummaryTargetID: options?.goalSummaryTargetID },
      );
      if (!titleGenerationStarted && options?.goalSummaryTargetID) {
        maybeStartGoalSummaryTitleGeneration.call(
          this,
          canonicalInput,
          options.goalSummaryTargetID,
          { traceContext },
        );
      }
    },
  });
  return messageId;
}
