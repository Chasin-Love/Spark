import { genUiModelContextSchema } from "../gen-ui/contract.js";
import { createSessionRequestedConfigSchema } from "./create-session-config.js";
import { localTtftContextSchema, localTtftClockSchema } from "../local-ttft/contract.js";
import { conversationQuotesSchema } from "../conversationSelection.js";
// Command layer: envelope / ACK / the full set of command payloads.
// conversation rewind has no standalone command (ruling: = the UI entry of editUserQuery);
// workspace-only file undo goes through applyFileRewind and does not truncate the chat history.
import { z } from "zod";
import {
  conversationRowTargetSchema,
  timestampSchema,
  v4ColdResumeWorkspaceSchema,
} from "./core.js";
import { attachmentRefSchema } from "./attachment-ref.js";
import { turnHeaderRowSchema } from "./rows.js";
import { v4ConversationFileRewindPreviewResultSchema } from "./transport.js";
import { modelSelectionSchema } from "../model-selection.js";
import { modelExecutionSchema } from "../model-execution.js";
import { submissionModeSchema } from "./submission.js";
import { botGroupInputSourceSchema, sparkAutomationBotDeliveryTargetSchema } from "../bots.js";
import { DYNAMIC_WORKFLOW_MODES } from "../dynamic-workflow-feature.js";
import {
  amendWorkflowRunSettingsPayloadSchema,
  amendWorkflowRunSettingsResultSchema,
} from "./workflow-run-settings-command.js";
import {
  workspaceHookReviewCommandTargetSchema,
  workspaceHookReviewDecisionSchema,
  workspaceHookTrustRevokeTargetSchema,
  requestWorkspaceHookReviewTargetSchema,
} from "./workspace-hook-review.js";
import {
  sparkBrowserAmbientContextSchema,
  forgeProtocolMcpServerSchema,
} from "../forge-protocol/index.js";
import { highspeedMessageMetaSchema } from "../highspeed.js";
import { sharedContextRefSchema } from "./shared-context-ref.js";
import { conversationInputSourceSchema } from "./input-intent.js";
export type { SharedContextRef } from "./shared-context-ref.js";
export * from "./workflow-command-rejections.js";

/**
 * The creation result of a managed worktree (docs/git/worktree.md section 6.6.4). The CLI writes it as a
 * timeline part (timelineType = "worktree_creation") in the session history, and V4 projects it as a worktreeCreated marker.
 */
export const worktreeCreationRecordSchema = z
  .object({
    /** The worktree root directory. */
    path: z.string().trim().min(1),
    /** The commit checked out. */
    sha: z.string().trim().min(1),
    /** The starting point the user chose; null = the current HEAD of the source directory. */
    ref: z.string().min(1).nullable(),
    /** The tail of the git and copy output. */
    output: z.string().max(64 * 1024),
  })
  .strict();
export type WorktreeCreationRecord = z.infer<typeof worktreeCreationRecordSchema>;

/**
 * forkAssistant puts the child session at another cwd under the same workspace (a managed worktree, section 8.2).
 * childSessionId is pre-allocated by the Host. strict: undeclared fields are rejected outright, not silently dropped.
 */
export const forkTargetCwdSchema = z
  .object({
    cwd: z.string().trim().min(1),
    childSessionId: z.string().trim().min(1),
    worktreeCreation: worktreeCreationRecordSchema,
  })
  .strict();
export type ForkTargetCwd = z.infer<typeof forkTargetCwdSchema>;

// The execution material invariant shared by sendText / editUserQuery / sendQueuedNow: modelExecution can attach only to
// this modelSelection, and supplying credentials alone without a Selection is forbidden (after a history message rewind old credentials are not reused).
function requireModelSelectionForExecution(
  payload: { modelSelection?: unknown; modelExecution?: unknown },
  context: z.RefinementCtx,
): void {
  if (payload.modelExecution && !payload.modelSelection) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "modelExecution requires modelSelection",
      path: ["modelExecution"],
    });
  }
}

// Section 6.4: the full set of command payloads
export const commandPayloadSchemas = {
  // firstInput absent -> phase=draft empty session; present -> directly turnHeader+userInput rows.
  createSession: z.object({
    // The Host's reserved ownership uses a stable ID; the CLI is still responsible for refusing to overwrite an existing session.
    sessionId: z.string().min(1).optional(),
    additionalDirectories: z.array(z.string().min(1)).max(256).optional(),
    workspaceId: z.string(),
    // The session cwd differs from the workspace (a managed worktree, docs/git/worktree.md section 1.1). Only a local
    // workspace is allowed; only the Host's worktree service can set it, and when a createSession sent by the renderer carries this field
    // the Host rejects it. An old CLI's z.object silently drops it, so the Host must first confirm capabilities.worktreeCwd.
    cwd: z.string().trim().min(1).optional(),
    // Appears together with cwd: the CLI writes it as the first round's "worktree created" timeline part.
    worktreeCreation: worktreeCreationRecordSchema.optional(),
    permissionScope: z.literal("session").optional(),
    firstInput: z
      .object({
        text: z.string(),
        attachments: z.array(attachmentRefSchema).optional(),
        modelSelection: modelSelectionSchema.optional(),
        mode: submissionModeSchema.optional(),
        planEnabled: z.boolean().optional(),
        // The same contract as sendText.source (the first message of an extension-created session). An old CLI's z.object silently strips it,
        // and the message is created as usual but without a source, so when carrying an extension source the Host must first confirm
        // runtime/capabilities.extensionInputSource。
        source: conversationInputSourceSchema.optional(),
      })
      .optional(),
    config: createSessionRequestedConfigSchema.optional(),
    // MCP is runtime startup-time config, must enter the record once with create, and cannot be patched in after the first send.
    mcpServers: z.array(forgeProtocolMcpServerSchema).optional(),
    // The Off-Peak tool surface flag, equivalent to legacy session/create: V4 createSession is the actual creation path of a desktop
    // new session, and without passing it through OffPeakCreate/OffPeakList would never be registered. additive,
    // and an old CLI's z.object silently drops the key (fail-closed).
    offPeakToolEnabled: z.boolean().optional(),
    // The dynamic workflow gray rollout flag, the same pattern as offPeakToolEnabled.
    dynamicWorkflowEnabled: z.boolean().optional(),
    // The gray rollout mode is in the same row as the boolean (launch.md "On demand: activation"); an old CLI's z.object silently drops it.
    dynamicWorkflowMode: z.enum(DYNAMIC_WORKFLOW_MODES).optional(),
  }),
  // The parent session is specified by envelope.sessionId; the server derives the full run config from the parent record.
  // When firstInput exists, the first ordinary input is started right after the child is created; when absent the empty side screen is kept.
  createSelectionSideSession: z.object({
    firstInput: z
      .object({
        text: z.string().trim().min(1),
        // The submitted recommendation covers only the new child's complete selection; when absent the parent runtime's inheritance is kept.
        modelSelection: modelSelectionSchema.optional(),
      })
      .optional(),
  }),
  // Decided by inputRouting: startNow / enqueue / guide / choice.
  // heldQueueDisposition: required in the held state (inputRouting.mode=choice);
  // clear -> startNow after clearing the queue, keep -> keep the queue and startNow immediately.
  sendText: z
    .object({
      text: z.string(),
      attachments: z.array(attachmentRefSchema).optional(),
      // Desktop Cmd/Ctrl+Enter overrides only this busy input, and does not change the session followupMode.
      // startNow atomically preempts the current turn by the CLI, without going through queue admission.
      requestedDelivery: z.enum(["startNow", "queue", "guide"]).optional(),
      genUiContext: genUiModelContextSchema.optional(),
      browserAmbientContext: sparkBrowserAmbientContextSchema.optional(),
      // Share handover allows only one imported context of the current session; the full body is resolved by the runtime from
      // the persisted provenance, and must not be passed in from the renderer with the command.
      context_refs: z.array(sharedContextRefSchema).max(1).optional(),
      // A structured source (plugin UI, interactive view, session, extension); persisted with the intent and projected onto the userInput row.
      source: conversationInputSourceSchema.optional(),
      heldQueueDisposition: z.enum(["clearQueueAndSend", "keepQueueAndSend"]).optional(),
      // The set of queueItemIds seen when the pause-queue confirmation box was opened. The CLI checks it before running clear/keep,
      // to prevent disposing of a new queue the user never confirmed after concurrent desktop/phone additions and deletions.
      expectedHeldQueueItemIds: z.array(z.string().min(1)).optional(),
      // During migration old senders may omit it; CLI admission pins the current Session Selection into the
      // canonical intent. After the Renderer switch is complete, first-party user submissions always carry these two items explicitly.
      modelSelection: modelSelectionSchema.optional(),
      // The read basis of the Bot's async resolution; if it changed by admission time, the latest Session Selection is pinned.
      modelSelectionBasis: modelSelectionSchema.optional(),
      mode: submissionModeSchema.optional(),
      planEnabled: z.boolean().optional(),
      // This execution still uses the standard Selection above; here only non-persistent semantics, dynamic authentication and child policy are carried.
      // Accepted only by idle startNow, to prevent a Secret/Ticket from entering the ordinary CommandInbox.
      modelExecution: modelExecutionSchema.optional(),
      // The Highspeed card snapshot enters message.data with the input facts; it contains no runtime credentials or headers.
      // The model and credentials of this accelerated round go through modelSelection + modelExecution above, see
      // docs/highspeed/highspeed-access-mode-migration.md。
      highspeedMeta: highspeedMessageMetaSchema.optional(),
      automationId: z.string().min(1).optional(),
      offPeakTaskId: z.string().min(1).optional(),
      offPeakRunType: z.enum(["init", "resume"]).optional(),
      // The Bot source is injected only by the Host, so that CronCreate can read and persist the push-back address within the current turn.
      botDeliveryTarget: sparkAutomationBotDeliveryTargetSchema.optional(),
      inputOrigin: z.enum(["desktop", "mobile"]).optional(),
      botGroupSource: botGroupInputSourceSchema.optional(),
      conversationQuotes: conversationQuotesSchema.optional(),
      // Subsequent user input of a scheduled task session must also keep turn-scoped tool surface isolation; it must not borrow
      // automationId, otherwise ordinary user input would be mislabeled as one automation dispatch.
      toolDisallowlist: z.array(z.string().min(1)).optional(),
    })
    .superRefine((payload, context) => {
      if (payload.automationId && payload.offPeakTaskId) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "automationId and offPeakTaskId are mutually exclusive",
        });
      }
      if (payload.offPeakRunType && !payload.offPeakTaskId) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: "offPeakRunType requires offPeakTaskId",
          path: ["offPeakRunType"],
        });
      }
      requireModelSelectionForExecution(payload, context);
    }),
  sendGoalCommand: z.object({
    text: z.string(),
    displayText: z.string().optional(),
    modelSelection: modelSelectionSchema.optional(),
    mode: submissionModeSchema.optional(),
    planEnabled: z.boolean().optional(),
    heldQueueDisposition: z.enum(["clearQueueAndSend", "keepQueueAndSend"]).optional(),
    expectedHeldQueueItemIds: z.array(z.string().min(1)).optional(),
  }),
  stop: z.object({
    // From activeWorks; the CLI uses it to reject a late Stop that would wrongly kill later unrelated executions.
    expectedForegroundExecutionId: z.string().min(1).optional(),
  }),
  stopSubagent: z
    .object({
      taskId: z.string().min(1),
      executionId: z.string().min(1),
    })
    .strict(),
  // compact is an input-type maintenance command: it runs immediately when idle, and enters the FIFO when busy/held.
  // Because admission is unrelated to the current revision, it does not go through CAS; sourceCommandId provides the idempotency boundary.
  compact: z.object({ modelSelection: modelSelectionSchema.optional() }),
  // Available on a stable assistant row while running.
  forkAssistant: z.object({
    target: conversationRowTargetSchema,
    // The child session stays in the same workspace, with cwd switched to a new managed worktree (docs/git/worktree.md section 8.2).
    // Absent = the parent session's cwd, behavior unchanged. An old CLI silently drops the field and forks into the parent directory,
    // so the Host must first confirm runtime/capabilities.worktreeCwd before sending.
    // Additional directories are not sent down here: the Host sends them uniformly at child session create/resume/subscribe (I16).
    targetCwd: forkTargetCwdSchema.optional(),
  }),
  applyFileRewind: z.object({
    target: conversationRowTargetSchema,
    // v120: restore the workspace to just after one checkpoint of the turn (undo only the actions after it).
    // Absent keeps the whole-turn undo; the runtime slices by checkpoint id because event order is authoritative there.
    afterCheckpointId: z.string().min(1).optional(),
    // v124 (idea 5, Gemini-style restore with a choice): also roll the conversation back to just after the
    // anchor checkpoint's message, inside the same atomic commit - a failed chat rewind rolls the files back.
    // Only meaningful with afterCheckpointId (per-step restore); the chat side never re-sends a turn.
    rollbackConversation: z.boolean().optional(),
  }),
  editUserQuery: z
    .object({
      target: conversationRowTargetSchema,
      newText: z.string(),
      conversationQuotes: conversationQuotesSchema.optional(),
      attachments: z.array(attachmentRefSchema).optional(),
      // Edit-and-resend is handled as a new active send: it accepts only the card and execution material from this fresh prepare,
      // and does not reuse old credentials from the rewound history message.
      modelSelection: modelSelectionSchema.optional(),
      modelExecution: modelExecutionSchema.optional(),
      highspeedMeta: highspeedMessageMetaSchema.optional(),
      // Defaults to preserve: only switches the conversation branch; rewind first safely restores that round's files.
      workspaceMode: z.enum(["preserve", "rewind"]).optional(),
      // The composer edit state reuses the toolbar of an ordinary send: the same semantics as sendText, and when absent the original intent is kept.
      mode: submissionModeSchema.optional(),
      planEnabled: z.boolean().optional(),
    })
    .superRefine(requireModelSelectionForExecution),
  retryTurn: z.object({ target: conversationRowTargetSchema }),
  // (2026-09-12): the original setToolWidgetState / setSessionPluginUiState were deleted: plugin UI widgetState
  // falls back to being kept in the host renderer's memory, no longer written to CLI session storage; model-visible information goes through ui/update-model-context instead.
  setAssistantFeedback: z.object({
    target: conversationRowTargetSchema,
    feedback: z.enum(["like", "dislike"]).nullable(),
  }),
  setHighspeedMetrics: z.object({
    target: conversationRowTargetSchema,
    regularTps: z.number().positive(),
    outputTokens: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
    highspeedTps: z.number().positive(),
    savedDurationMs: z.number().nonnegative(),
    modelDurationMs: z.number().nonnegative().optional(),
    toolDurationMs: z.number().nonnegative().optional(),
    otherDurationMs: z.number().nonnegative().optional(),
  }),
  sendQueuedNow: z
    .object({
      queueItemId: z.string(),
      // A manual promotion lets the Renderer add same-card execution material for the original queue item; credentials do not enter the queue persistence surface.
      modelSelection: modelSelectionSchema.optional(),
      modelExecution: modelExecutionSchema.optional(),
      highspeedMeta: highspeedMessageMetaSchema.optional(),
    })
    .superRefine(requireModelSelectionForExecution),
  // Frozen edit (docs/ui/composer-edit-mode.md): lock succeeds only on items that are queued and unlocked;
  // when editQueueItem carries editorId it must hold the lock, and the same command releases the lock after the in-place replacement.
  // attachments/modelSelection/mode/planEnabled absent = keep the original value; attachments=[] means clear.
  lockQueueItemEdit: z.object({ queueItemId: z.string(), editorId: z.string().min(1) }),
  releaseQueueItemEdit: z.object({ queueItemId: z.string() }),
  editQueueItem: z.object({
    queueItemId: z.string(),
    newText: z.string(),
    editorId: z.string().min(1).optional(),
    attachments: z.array(attachmentRefSchema).optional(),
    conversationQuotes: conversationQuotesSchema.optional(),
    modelSelection: modelSelectionSchema.optional(),
    mode: submissionModeSchema.optional(),
    planEnabled: z.boolean().optional(),
  }),
  // After an edit is submitted, apply the new model/mode to other queued items (docs/ui/composer-edit-mode.md): body and Plan unchanged;
  // items that do not exist, are not queued, are compact, or have an edit lock are skipped, and all skipped = noop. It does not go through CAS, for the same reason as editQueueItem.
  applyQueueItemsConfig: z
    .object({
      queueItemIds: z.array(z.string()).min(1),
      modelSelection: modelSelectionSchema.optional(),
      mode: submissionModeSchema.optional(),
    })
    .refine((value) => value.modelSelection !== undefined || value.mode !== undefined, {
      message: "applyQueueItemsConfig requires modelSelection or mode",
    }),
  // beforeQueueItemId = null -> move to the end of the queue.
  reorderQueueItem: z.object({
    queueItemId: z.string(),
    beforeQueueItemId: z.string().nullable(),
  }),
  deleteQueueItem: z.object({ queueItemId: z.string() }),
  setAutoDrain: z.object({ autoDrain: z.boolean() }),
  // First come first served, a late arrival is noop (reasonCode=proto.alreadyResolved).
  resolveInteraction: z.object({
    interactionId: z.string(),
    answer: z.object({
      optionId: z.string().optional(),
      freeText: z.string().optional(),
      // (elicitation receipt convergence): the multi-question answers and annotations of AskUserQuestion/plan-approval are
      // carried losslessly. When action is present, the CLI broker maps by accept/decline/cancel
      // exactly (content passes straight through with the old userInput response semantics); when absent it keeps the
      // optionId/freeText compatibility path, and old client behavior is unchanged.
      action: z.enum(["accept", "decline", "cancel"]).optional(),
      content: z.record(z.string(), z.unknown()).optional(),
    }),
  }),
  respondWorkspaceHookReview: workspaceHookReviewCommandTargetSchema.extend({
    decision: workspaceHookReviewDecisionSchema,
  }),
  toggleWorkspaceHookReviewItem: workspaceHookReviewCommandTargetSchema.extend({
    reviewItemId: z.string().trim().min(1),
    enabled: z.boolean(),
  }),
  revokeWorkspaceHookTrust: z.union([
    workspaceHookReviewCommandTargetSchema.extend({
      reviewItemIds: z.array(z.string().trim().min(1)).min(1),
    }),
    workspaceHookTrustRevokeTargetSchema,
  ]),
  // Soft gate: open the review flow on demand, clone revoke non-flow target but without hookDeclarationDigests.
  requestWorkspaceHookReview: requestWorkspaceHookReviewTargetSchema,
  // The first valid action on AskUserQuestion permanently pauses this auto-ending; a repeated/late call is an idempotent noop.
  snoozeInteractionAutoResolution: z.object({
    interactionId: z.string(),
  }),
  switchModelConfig: z.object({
    provider: z.string(),
    model: z.string(),
    thought: z.string(),
  }),
  // additive (the frozen surface evolves as backed by golden tests): agent collaboration mode switching.
  // Value domain = the switchable subset of core CollaborationMode (auto is not user-switchable and does not enter the UI command surface).
  switchCollaborationMode: z.object({
    mode: z.enum(["build", "edit", "plan", "yolo", "guarded"]),
  }),
  setFollowupMode: z.object({ mode: z.enum(["queue", "guide"]) }),
  pauseGoal: z.object({}),
  resumeGoal: z.object({}),
  cancelBackgroundWork: z.object({ workId: z.string() }),
  // cancel & resume: resumes a dwf run that was canceled / interrupted by
  // process death. workId = runId (the same identity equation as cancelBackgroundWork); `name` is optional,
  // and feeds the subject of the completion notification after resuming (the original CreateWorkflow tool input is not available after a restart). Deliberately not carrying
  // baseRevision: the same kind as cancelBackgroundWork (the workflowRuns surface is exempt from revision, and a fake CAS failure
  // would only cause collateral damage). The gate is on the CLI side (resumable set = cancelled union failed+Interrupted), and rejection
  // replies with an ACK of fault.command.workflowRunResumeRejected.<reason>.
  resumeWorkflowRun: z.object({ workId: z.string(), name: z.string().optional() }),
  // startSavedWorkflow: the hub's "Run" no longer synthesizes
  // conversation text, and directly asks the agent to start the saved workflow in a new session. The same kind as cancelBackgroundWork / resumeWorkflowRun:
  // it does not carry baseRevision (the workflowRuns surface is exempt from revision, and a fake CAS failure would only cause collateral damage). name is filled by the agent from
  // the resolution result (invariant 6), and the command does not accept a name override.
  // Rejection replies with an ACK of fault.command.savedWorkflowStartRejected.<reason> (vocabulary in savedWorkflowStartRejectionReasonSchema of
  // workflow-command-rejections.ts below); capability absent (no dwf port) -> V4CapabilityUnsupportedError
  // (the same error as resumeWorkflowRun).
  startSavedWorkflow: z.object({
    name: z.string().min(1),
    scope: z.enum(["project", "global"]).optional(),
    args: z.record(z.string(), z.unknown()).optional(),
  }),
  // amendWorkflowRunSettings: the "Settings" on the run card / details page directly asks the agent to amend the run with new settings, without a model round. For the payload, result and rejection
  // vocabulary see workflow-run-settings-command.ts; capability absent -> V4CapabilityUnsupportedError.
  amendWorkflowRunSettings: amendWorkflowRunSettingsPayloadSchema,
  renameSession: z.object({ title: z.string() }),
  deleteSession: z.object({}),
  discardSharedContext: z.object({ contextId: z.string().trim().min(1) }).strict(),
} as const;

export type CommandType = keyof typeof commandPayloadSchemas;
export type CommandPayloadMap = {
  [T in CommandType]: T extends "sendText"
    ? z.infer<(typeof commandPayloadSchemas)[T]> &
        import("../forge-task-types-core.js").SparkBackgroundTurnAttribution
    : z.infer<(typeof commandPayloadSchemas)[T]>;
};

export const commandTypeSchema = z.enum(
  Object.keys(commandPayloadSchemas) as [CommandType, ...CommandType[]],
);

// Rejection of cancelBackgroundWork: when core explicitly replies "nothing was canceled" (task does not exist / already ended / type unsupported)
// it goes upstream with a prefix + reason, rather than an accepted that pretends success: the details page uses it to tell the user this run is not running.
// reason is core's stopBackgroundTask reason with the `background_task_` prefix removed: not_found /
// not_running / cancel_not_supported。
export const BACKGROUND_WORK_CANCEL_REJECTED_FAULT_PREFIX =
  "fault.command.backgroundWorkCancelRejected." as const;

// Commands with CAS: the envelope must carry baseRevision.
export const COMMANDS_REQUIRING_BASE_REVISION: ReadonlySet<CommandType> = new Set([
  "applyFileRewind",
  "forkAssistant",
  "editUserQuery",
  "retryTurn",
  "setAssistantFeedback",
  "sendQueuedNow",
  // editQueueItem does not go through CAS: while running, revision rises frequently with the control/queue projection, and a user's submission of an edited queued message
  // would be wrongly rejected by proto.staleRevision. The concurrency protection of a frozen edit is the CLI edit lock (editorId must still hold the lock).
  "reorderQueueItem",
  "deleteQueueItem",
  "setAutoDrain",
  "switchModelConfig",
  "switchCollaborationMode",
  "setFollowupMode",
  "pauseGoal",
  "resumeGoal",
]);

export const ROW_TARGETING_COMMANDS: ReadonlySet<CommandType> = new Set([
  "applyFileRewind",
  "forkAssistant",
  "editUserQuery",
  "retryTurn",
  "setAssistantFeedback",
  "setHighspeedMetrics",
]);

// Envelope
export const commandEnvelopeSchema = z.object({
  workspace: v4ColdResumeWorkspaceSchema,
  /** Injected only by the Host from the current attachment handshake; an unknown CLI does not send it. */
  pluginDiscoveryUi: z.literal(true).optional(),
  /** The Host's trusted attachment injection; the CLI keeps it to the original input intent. */
  inputOrigin: z.enum(["desktop", "mobile"]).optional(),
  ttft: localTtftContextSchema.optional(),
  // uuid v7, generated by the client, unchanged on retry.
  commandId: z.string(),
  clientId: z.string(),
  // null at createSession.
  sessionId: z.string().nullable(),
  baseRevision: z.number().optional(),
  baseLogEpoch: z.string().trim().min(1).optional(),
  type: commandTypeSchema,
  payload: z.unknown(),
  // The client clock, for telemetry only; the server does not use it for any ruling.
  issuedAt: timestampSchema,
});
export type CommandEnvelope = z.infer<typeof commandEnvelopeSchema>;

/** Validates the envelope and validates the payload by type (the envelope schema cannot statically correlate the payload, so it is wrapped up here). */
export function parseCommandEnvelope(
  value: unknown,
): { ok: true; envelope: CommandEnvelope } | { ok: false; error: z.ZodError } {
  const envelope = commandEnvelopeSchema.safeParse(value);
  if (!envelope.success) return { ok: false, error: envelope.error };
  const payload = commandPayloadSchemas[envelope.data.type].safeParse(envelope.data.payload);
  if (!payload.success) return { ok: false, error: payload.error };
  if (
    (COMMANDS_REQUIRING_BASE_REVISION.has(envelope.data.type) &&
      envelope.data.baseRevision === undefined) ||
    (ROW_TARGETING_COMMANDS.has(envelope.data.type) && envelope.data.baseLogEpoch === undefined)
  ) {
    return {
      ok: false,
      error: new z.ZodError([
        {
          code: "custom",
          path: [envelope.data.baseRevision === undefined ? "baseRevision" : "baseLogEpoch"],
          message: "CAS commands require baseRevision and baseLogEpoch",
        },
      ]),
    };
  }
  return {
    ok: true,
    envelope: { ...envelope.data, payload: payload.data },
  };
}

// ── ACK ──
/** The retry reason code after the same approval has already been submitted. Only the original permission may continue publishing, and the preference must not be updated from a failure receipt. */
export const permissionGrantCommittedReasons = {
  guarded: "fault.permissionGrant.committed.guarded",
  yolo: "fault.permissionGrant.committed.yolo",
} as const;
export function committedPermissionGrantMode(reasonCode: string | undefined) {
  if (reasonCode === permissionGrantCommittedReasons.guarded) return "guarded";
  if (reasonCode === permissionGrantCommittedReasons.yolo) return "yolo";
  return undefined;
}

export const commandResultSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.enum(["createSession", "createSelectionSideSession", "forkAssistant"]),
    sessionId: z.string(),
    input: z
      .object({
        delivery: z.enum(["startNow", "queue", "guide"]),
        inputId: z.string(),
        // The Core admission ACK does not wait for TurnStarted; messageId may be filled in by later events.
        messageId: z.string().optional(),
      })
      .optional(),
  }),
  z.object({
    type: z.literal("resolveInteraction"),
    resolvedBy: z.object({
      clientId: z.string(),
      optionId: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal("applyFileRewind"),
    applied: z.boolean(),
    preview: v4ConversationFileRewindPreviewResultSchema,
    response: z.string(),
    // v126: after a files-and-chat restore, the text of the first undone user message so the UI can
    // re-show it with run / edit / skip. Absent for files-only restores and non-user anchors.
    rewoundPrompt: z.string().optional(),
  }),
  z.object({
    type: z.literal("editUserQuery"),
    // fork is kept only for old ACK decoding compatibility; the new editUserQuery no longer generates a child session.
    disposition: z.enum(["rewind", "fork", "blocked"]),
    sessionId: z.string().min(1),
    reasonCode: z.string().min(1).optional(),
    preview: v4ConversationFileRewindPreviewResultSchema.optional(),
  }),
  z.object({
    // startSavedWorkflow accepted ACK：
    // runId links the launch round's run card state / notification / side panel; toolCallId = launch-<uuid>, linking the synthesized CreateWorkflow round.
    type: z.literal("startSavedWorkflow"),
    runId: z.string().min(1),
    toolCallId: z.string().min(1),
  }),
  amendWorkflowRunSettingsResultSchema,
  z.object({
    // messageId is filled in only after TurnStarted as side-channel attribution; the Core admission ACK does not wait for
    // projection commit, and messageId must not be a necessary condition for an input being accepted.
    type: z.literal("inputAccepted"),
    delivery: z.enum(["startNow", "queue", "guide"]),
    inputId: z.string(),
    messageId: z.string().optional(),
  }),
  z.object({
    // restart discarded used to return only an undifferentiated fault, and the renderer could not distinguish
    // a runtime-local queue from a startNow that still needs manual confirmation. delivery comes from the session_input
    // persisted fact, and must not be guessed by the client from the current UI phase.
    type: z.literal("inputDisposition"),
    delivery: z.enum(["startNow", "queue", "guide"]),
  }),
]);
export type CommandResult = z.infer<typeof commandResultSchema>;

export const commandAckSchema = z.object({
  /** The App Memory switch adopted at session creation; an old sender omitting it means unknown. */
  memoryEnabled: z.boolean().optional(),
  ttftExcluded: z.literal("capacity").optional(),
  commandId: z.string(),
  // accepted does not promise to survive across CLI processes; the final wrap-up is based on authoritative data (sourceCommandId).
  status: z.enum(["accepted", "rejected", "stale", "duplicate", "noop", "failed"]),
  // Required for rejected/stale/noop/failed; = guard id or fault code (namespace).
  reasonCode: z.string().optional(),
  message: z.string().optional(),
  revisionAtDecision: z.number(),
  // duplicate replays the cached result; accepted may also carry it immediately (fork).
  result: commandResultSchema.optional(),
});
export type CommandAck = z.infer<typeof commandAckSchema>;

// ── commands/query ──
/**
 * The reasonCode when commands/query fails to read the command record (status is failed). It means "cannot confirm whether the command was executed",
 * and does not mean the command failed; callers must not do destructive cleanup based on it (docs/git/worktree.md section 3.5).
 */
export const COMMAND_QUERY_UNAVAILABLE_REASON = "fault.command.queryUnavailable" as const;
export const commandKeySchema = z
  .object({
    // null belongs only to the global/createSession idempotency bucket; session commands must carry sessionId.
    sessionId: z.string().nullable(),
    commandId: z.string().min(1),
  })
  .strict();
export type CommandKey = z.infer<typeof commandKeySchema>;

export const commandsQueryParamsSchema = z
  .object({
    commands: z.array(commandKeySchema).min(1).max(64),
    clock: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (params) => !params.clock || params.commands.every((key) => key.sessionId === null),
    "clock probes cannot query session commands",
  );
export type CommandsQueryParams = z.infer<typeof commandsQueryParamsSchema>;

// The current state of the round the command corresponds to: the first turnHeader matching sourceCommandId in the owner's full projection.
// Reason for the fix: the snapshot sends down only a 60-row tail window, and the header of a long round scrolls out of the window, so the client judging a wait result by it would get
// unknown, and an approval could not match the round either. The owner gives it directly, not bound by the tail window; it appears only in the session bucket.
export const commandQueryTurnSchema = z
  .object({
    turnId: turnHeaderRowSchema.shape.turnId,
    state: turnHeaderRowSchema.shape.state,
  })
  .strict();
export type CommandQueryTurn = z.infer<typeof commandQueryTurnSchema>;

export const commandQueryItemSchema = z
  .object({
    key: commandKeySchema,
    result: z.union([commandAckSchema, z.literal("unknown")]),
    turn: commandQueryTurnSchema.optional(),
  })
  .strict()
  .refine((item) => !item.turn || item.key.sessionId !== null, "global commands carry no turn");
export type CommandQueryItem = z.infer<typeof commandQueryItemSchema>;

export const commandsQueryResultSchema = z
  .object({
    results: z.array(commandQueryItemSchema).min(1).max(64),
    clock: localTtftClockSchema.optional(),
  })
  .strict();
export type CommandsQueryResult = z.infer<typeof commandsQueryResultSchema>;
