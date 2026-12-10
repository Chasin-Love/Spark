/* oxlint-disable max-lines -- v4 snapshot schema is a frozen cross-process contract; additions stay grouped here. */
// ConversationSnapshot zone A.
// Zone A update semantics = field-level whole replacement (state.updated), never a deep merge: deep merge is the mother of confusion.
import { pluginInstallRequestPayloadSchema } from "./pluginInstall.js";
import { z } from "zod";
import { sharedContextImportStateSchema } from "./shared-context-import.js";
export { sharedContextImportStateSchema } from "./shared-context-import.js";
import { conversationInputDispatchSchema, conversationInputIntentSchema } from "./input-intent.js";
import {
  sparkContextUsageBreakdownSchema,
  sparkInteractionRequestOriginSchema,
  sparkPermissionResponseSchema,
  sparkSessionContextCacheUsageSchema,
} from "../forge-protocol-legacy-types.js";
import { timestampSchema } from "./core.js";
import { displayConversationRowSchema } from "./rows.js";
import { toolCallDisplaySchema } from "./toolDisplay.js";

import { workspaceHookReviewRequestPayloadSchema } from "./workspace-hook-review.js";
import { workflowRunsStateSchema } from "./workflow-runs.js";
import { sessionConfigStateSchema, sessionModelTransitionSchema } from "./session-config.js";
export {
  sessionConfigStateSchema,
  sessionModelTransitionSchema,
  type SessionConfigState,
  type SessionModelTransition,
} from "./session-config.js";
// ── SessionControl ──
export const sessionPhaseSchema = z.enum([
  // The draft ruling is kept: pure in-memory state, visible in sessions-index, no row,
  // not persisted, gone when the CLI restarts; firstInput arrives -> prewarming/running.
  "draft",
  "prewarming",
  "running",
  "completedSuccess",
  "completedInterrupted",
  "error",
]);
export type SessionPhase = z.infer<typeof sessionPhaseSchema>;

export const stopTargetKindSchema = z.enum([
  "assistant",
  "tool",
  "subagent",
  "compact",
  "goalVerifier",
  "goalContinuation",
  "turnSteer",
  "mixed",
  "unknown",
]);
export type StopTargetKind = z.infer<typeof stopTargetKindSchema>;

export const activeWorkSummarySchema = z.object({
  kind: z.enum([
    "primaryTurn",
    "foregroundSubagent",
    "compact",
    "goalVerifier",
    "goalContinuation",
    "turnSteer",
  ]),
  foregroundExecutionId: z.string().min(1).optional(),
  sourceCommandId: z.string().min(1).optional(),
  startedAt: timestampSchema,
});
export type ActiveWorkSummary = z.infer<typeof activeWorkSummarySchema>;

// Error codes are divided into fault.*, proto.* and guard.*.
export const errorAttributionSchema = z
  .object({
    source: z.enum(["provider", "runtime", "tool", "network"]).optional(),
    reason: z.string().min(1).max(160).optional(),
    errorPhase: z
      .enum([
        "prepare",
        "configuration",
        "connect",
        "response",
        "stream",
        "parse",
        "validation",
        "unhandled",
      ])
      .optional(),
    exceptionKind: z
      .enum([
        "api_call",
        "generic",
        "protocol",
        "provider_business",
        "transport",
        "type_error",
        "validation",
      ])
      .optional(),
    providerId: z.string().min(1).max(160).optional(),
    modelId: z.string().min(1).max(160).optional(),
    providerKind: z.string().min(1).max(160).optional(),
    transport: z.enum(["http", "sse", "websocket"]).optional(),
    statusCode: z.number().int().min(100).max(599).optional(),
    providerErrorCode: z.string().min(1).max(160).optional(),
    retryable: z.boolean().optional(),
    /** string = uses that Highspeed card, null = explicitly not used, undefined = an old Agent did not publish it. */
    highspeedCardId: z.string().nullable().optional(),
    /** true = this round's Highspeed failure hit a declared fallback but there is no available fallback target; the Renderer uses it to invalidate the matching card. */
    highspeedFallbackUnavailable: z.boolean().optional(),
  })
  .strict();
export type ErrorAttribution = z.infer<typeof errorAttributionSchema>;

export const sessionErrorInfoSchema = z.object({
  code: z.string(),
  message: z.string(),
  recoverable: z.boolean(),
  at: timestampSchema,
  source: z.enum(["provider", "runtime", "tool", "network"]),
  traceId: z.string().optional(),
  detail: z.string().optional(),
  underlyingErrorMessage: z.string().optional(),
  underlyingErrorDetail: z.string().optional(),
  attribution: errorAttributionSchema.optional(),
});
export type SessionErrorInfo = z.infer<typeof sessionErrorInfoSchema>;

export const apiRetryStateSchema = z.object({
  attempt: z.number(),
  maxAttempts: z.number(),
  nextRetryAt: timestampSchema,
  reasonCode: z.string(),
});
export type ApiRetryState = z.infer<typeof apiRetryStateSchema>;

export const sessionControlSchema = z.object({
  phase: sessionPhaseSchema,
  // A derived value (= phase in completed*), kept for UI convenience.
  sessionEnded: z.boolean(),
  canStop: z.boolean(),
  stopState: z.enum(["idle", "stoppable", "stopping"]),
  stopTargetKind: stopTargetKindSchema,
  // For light evidence/hover hints, and the UI must not derive flags from it.
  // hasBackgroundWork is not in the payload: the client derives it in one line as backgroundWorks.some(w => w.status === "running").
  activeWorks: z.array(activeWorkSummarySchema),
  lastError: sessionErrorInfoSchema.nullable(),
  apiRetry: apiRetryStateSchema.nullable(),
});
export type SessionControl = z.infer<typeof sessionControlSchema>;

// availability and inputRouting
export const actionAvailabilitySchema = z.discriminatedUnion("allowed", [
  z.object({ allowed: z.literal(true) }),
  // reasonCode = product-protocol guard id, driving the disabled-state tooltip.
  z.object({ allowed: z.literal(false), reasonCode: z.string() }),
]);
export type ActionAvailability = z.infer<typeof actionAvailabilitySchema>;

export const sessionActionAvailabilitySchema = z.object({
  fork: actionAvailabilitySchema,
  compact: actionAvailabilitySchema,
  switchModelConfig: actionAvailabilitySchema,
  setFollowupMode: actionAvailabilitySchema,
  queueEdit: actionAvailabilitySchema,
  sendQueuedNow: actionAvailabilitySchema,
  pauseGoal: actionAvailabilitySchema,
  resumeGoal: actionAvailabilitySchema,
  // The session lock for file undo; target eligibility looks at turnHeader.actions.canRewindFiles.
  // optional only for compatibility with frames from old CLIs (an old CLI writes the lock on the row): when missing on the client it is treated as allowed.
  rewindFiles: actionAvailabilitySchema.optional(),
});
export type SessionActionAvailability = z.infer<typeof sessionActionAvailabilitySchema>;

export const inputRoutingSchema = z.object({
  // choice: in held (completed+queue>0+autoDrain=false),
  // input is not silently enqueued, and the client presents "clear queue then send / keep queue and send immediately".
  mode: z.enum(["startNow", "enqueue", "guide", "reject", "choice"]),
  // Required for mode=reject; may be carried for enqueue/guide/choice (such as the fallback reason when guide is not eligible).
  reasonCode: z.string().optional(),
});
export type InputRouting = z.infer<typeof inputRoutingSchema>;

// meta (session-level info: title). renameSession/auto title land here.
export const sessionMetaStateSchema = z.object({
  title: z.string(),
  // default = unnamed; generated = auto-generated by the model; custom = explicitly renamed by the user (no longer overwritten by auto titles).
  titleSource: z.enum(["default", "generated", "custom"]),
});
export type SessionMetaState = z.infer<typeof sessionMetaStateSchema>;

/**
 * The read-only source marker of a share import.
 *
 * The shared_context body is for the model only, and must not be forged into a session bubble through a userInput row;
 * this additive metadata lets Desktop still tell the user clearly where the context came from in the new session.
 */
export type { SharedContextImportState } from "./shared-context-import.js";

// usage. conflation: not sent down when the value is unchanged
export const sessionUsageStateSchema = z.object({
  contextWindow: z
    .object({
      usedTokens: z.number(),
      maxTokens: z.number(),
      autoCompactThresholdTokens: z.number().nullable(),
      cache: sparkSessionContextCacheUsageSchema.optional(),
      breakdown: sparkContextUsageBreakdownSchema.optional(),
    })
    .nullable(),
  cumulative: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadTokens: z.number(),
    cacheWriteTokens: z.number(),
  }),
});
export type SessionUsageState = z.infer<typeof sessionUsageStateSchema>;

// queue (not persisted; ruling: lost when the CLI process dies, and after the client reconciles, the user decides whether to resend)
// editorId identifies a single editor instance (one per window/tab, persisted in sessionStorage); clientId is shared by multiple windows on the same device,
// and cannot serve alone as lock ownership. inputOrigin is trustedly injected by the Host, and is used only to show "desktop / phone".
export const queueItemEditLockSchema = z
  .object({
    editorId: z.string().min(1),
    clientId: z.string().min(1),
    inputOrigin: z.enum(["desktop", "mobile"]).optional(),
  })
  .strict();
export type QueueItemEditLock = z.infer<typeof queueItemEditLockSchema>;

export const queueItemSchema = conversationInputIntentSchema.extend({
  dispatch: conversationInputDispatchSchema.extend({
    state: z.enum(["queued", "reserved", "promoting"]),
  }),
  /** The trusted automation identity injected by Host admission; only queue promotion may replay it as is. */
  automationId: z.string().min(1).optional(),
  toolDisallowlist: z.array(z.string().min(1)).optional(),
  /**
   * The bottom composer is editing this item (docs/ui/composer-edit-mode.md): CLI memory is the authority, and during the freeze
   * auto-continue stops before this item, and it cannot be deleted, reordered or sent immediately. Absent = unlocked.
   */
  editLock: queueItemEditLockSchema.optional(),
});
export type QueueItem = z.infer<typeof queueItemSchema>;

export const queueStateSchema = z.object({
  items: z.array(queueItemSchema),
  // After stop = false (queue paused); setAutoDrain restores it.
  autoDrain: z.boolean(),
  // additive: when an old snapshot omits it the UI uses generic pause text; Stop/TurnError may show the reason text.
  pauseReason: z.enum(["stopped", "manual", "error"]).optional(),
});
export type QueueState = z.infer<typeof queueStateSchema>;

// pendingInteractions (blocking interaction -> state)
export const MAX_PERMISSION_FEEDBACK_CHARS = 4_096;

export const PERMISSION_FULL_ACCESS_OPTION_ID = "fullAccess";
export const PERMISSION_GUARDED_OPTION_ID = "allowAndSwitchGuarded";
export function permissionGrantMode(optionId: string | undefined): "guarded" | "yolo" | undefined {
  if (optionId === PERMISSION_GUARDED_OPTION_ID) return "guarded";
  if (optionId === PERMISSION_FULL_ACCESS_OPTION_ID) return "yolo";
  return undefined;
}
const permissionOptionSchema = z.object({
  optionId: z.string(),
  label: z.string(),
  kind: z.enum(["allowOnce", "allowAlways", "deny", "custom"]),
  response: sparkPermissionResponseSchema.optional(),
});

export const permissionRequestPayloadSchema = z.object({
  kind: z.literal("permission"),
  toolCallId: z.string(),
  toolName: z.string(),
  summary: z.string(),
  detail: z.unknown(),
  // additive: when an old snapshot omits it the UI does not show feedback input; the new V4 projection may turn it on explicitly.
  freeText: z.boolean().optional(),
  origin: sparkInteractionRequestOriginSchema.optional(),
  // The confirmation preview self-reported by the tool, reusing the row's display projection (the same bounded shape). Absent = a plain text ask.
  // Likewise no gate: a preview parse failure degrades to a plain text ask and does not reject the whole snapshot (see the comment in toolDisplay.ts).
  display: toolCallDisplaySchema.optional().catch(undefined),
  // An independent additive capability: an old UI ignores this field, still shows only the original options, and no half-implemented authorization entry appears.
  modeSwitch: z.enum(["choose", "fullAccessOnly"]).optional(),
  fullAccessOption: permissionOptionSchema
    .extend({
      optionId: z.literal(PERMISSION_FULL_ACCESS_OPTION_ID),
      kind: z.literal("custom"),
    })
    .optional(),
  options: z.array(permissionOptionSchema),
});
export type PermissionRequestPayload = z.infer<typeof permissionRequestPayloadSchema>;

export const userInputOptionPayloadSchema = z.object({
  value: z.string(),
  label: z.string(),
  description: z.string().optional(),
  preview: z.string().optional(),
});
export type UserInputOptionPayload = z.infer<typeof userInputOptionPayloadSchema>;

export const userInputQuestionPayloadSchema = z.object({
  question: z.string(),
  header: z.string(),
  options: z.array(userInputOptionPayloadSchema),
  multiSelect: z.boolean().optional(),
});
export type UserInputQuestionPayload = z.infer<typeof userInputQuestionPayloadSchema>;

export const userInputRequestPayloadSchema = z.object({
  kind: z.literal("userInput"),
  prompt: z.string(),
  freeText: z.boolean(),
  options: z.array(z.object({ optionId: z.string(), label: z.string() })).optional(),
  // true -> the input box treats it as a password, and the client does not put it into drafts/history.
  sensitive: z.boolean().optional(),
  toolName: z.string().optional(),
  toolCallId: z.string().optional(),
  traceId: z.string().optional(),
  input: z.unknown().optional(),
  schema: z.unknown().optional(),
  questions: z.array(userInputQuestionPayloadSchema).optional(),
  currentQuestionIndex: z.number().optional(),
  answerDrafts: z.record(z.string(), z.array(z.string())).optional(),
  origin: sparkInteractionRequestOriginSchema.optional(),
});
export type UserInputRequestPayload = z.infer<typeof userInputRequestPayloadSchema>;

export const interactionAutoResolutionSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.enum(["hiddenGrace", "visibleCountdown"]),
    startedAt: timestampSchema,
    visibleAt: timestampSchema,
    deadlineAt: timestampSchema,
  }),
  z.object({
    state: z.literal("snoozed"),
    startedAt: timestampSchema,
    snoozedAt: timestampSchema,
  }),
]);
export type InteractionAutoResolution = z.infer<typeof interactionAutoResolutionSchema>;

export const pendingInteractionSchema = z
  .object({
    interactionId: z.string(),
    kind: z.enum(["permission", "userInput", "workspaceHookReview", "pluginInstall"]),
    // null = session level (such as provider interaction and workspace Hook review).
    anchorRowId: z.number().nullable(),
    createdAt: timestampSchema,
    autoResolution: interactionAutoResolutionSchema.optional(),
    payload: z.discriminatedUnion("kind", [
      permissionRequestPayloadSchema,
      userInputRequestPayloadSchema,
      workspaceHookReviewRequestPayloadSchema,
      pluginInstallRequestPayloadSchema,
    ]),
  })
  .superRefine((interaction, context) => {
    if (interaction.kind !== interaction.payload.kind) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["kind"],
        message: "pending interaction kind must match payload kind",
      });
    }
    if (
      (interaction.kind === "workspaceHookReview" || interaction.kind === "pluginInstall") &&
      interaction.autoResolution
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["autoResolution"],
        message: "workspaceHookReview cannot use AskUserQuestion auto-resolution",
      });
    }
    if (
      interaction.payload.kind === "workspaceHookReview" &&
      interaction.interactionId !== interaction.payload.interactionId
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["interactionId"],
        message: "workspaceHookReview interaction id must match its immutable payload",
      });
    }
  });
export type PendingInteraction = z.infer<typeof pendingInteractionSchema>;

// ── pendingCommands / backgroundWorks ──
export const commandStateSummarySchema = z.object({
  commandId: z.string(),
  clientId: z.string(),
  type: z.string(),
  state: z.enum(["accepted", "executing"]),
  at: timestampSchema,
});
export type CommandStateSummary = z.infer<typeof commandStateSummarySchema>;

export const backgroundWorkSummarySchema = z.object({
  resultSummary: z.string().max(4096).optional(),
  workId: z.string(),
  // workflow = a workflow run (CreateWorkflow). **The skew cost of adding a value to a closed set**:
  // when an old desktop receives an unknown value the whole state.updated patch fails to parse (an illegal value for a known key is an error, not stripped),
  // so the whole frame is rejected by the assembler, and the resync snapshot carries the same value and fails the same way: no graceful degradation is possible.
  // Only releasing the CLI and desktop in the same batch makes it acceptable.
  kind: z.enum(["bash", "subagent", "workflow"]),
  title: z.string(),
  // resultPending = completed, with the result waiting in the continuation inbox for the foreground to be idle;
  // after delivery the entry disappears (the result itself becomes a userInput row with origin=backgroundResult).
  status: z.enum(["running", "resultPending", "failed", "cancelled"]),
  startedAt: timestampSchema,
  endedAt: timestampSchema.optional(),
  cancellable: z.boolean().optional(),
  blocked: z.boolean().optional(),
  anchorRowId: z.number().nullable(),
  childSessionId: z.string().optional(),
});
export type BackgroundWorkSummary = z.infer<typeof backgroundWorkSummarySchema>;

// The subagent run state belongs to the conversation authoritative projection, not to a renderer query cache.
// The snapshot carries this batch's end summary and the total count of the history catalog; full history details are still fetched through a cursor query.
export const runningSubagentSummarySchema = z.object({
  childSessionId: z.string(),
  agentId: z.string().optional(),
  toolCallId: z.string().optional(),
  subagentType: z.string(),
  title: z.string(),
  summary: z.string().optional(),
  status: z.enum(["running", "waiting", "blocked"]),
  stopControl: z
    .object({ taskId: z.string().min(1), executionId: z.string().min(1) })
    .strict()
    .optional(),
  startedAt: timestampSchema.optional(),
});
export type RunningSubagentSummary = z.infer<typeof runningSubagentSummarySchema>;

export const activitySummaryDismissedSchema = z.object({
  at: timestampSchema,
  workIds: z.array(z.string()),
  subagentIds: z.array(z.string()),
  workflowRunIds: z.array(z.string()),
});

export const subagentProjectionStateSchema = z.object({
  revision: z.number().int().nonnegative(),
  childSessionIds: z.array(z.string()),
  running: z.array(runningSubagentSummarySchema),
  endedTotal: z.number().int().nonnegative(),
  ended: z
    .array(
      runningSubagentSummarySchema.omit({ status: true, stopControl: true }).extend({
        status: z.enum(["success", "failed", "cancelled"]),
        endedAt: timestampSchema.optional(),
      }),
    )
    .optional(),
});
export type SubagentProjectionState = z.infer<typeof subagentProjectionStateSchema>;

// ── goal / plan ──
export const planItemSchema = z.object({
  id: z.string(),
  content: z.string(),
  status: z.enum(["pending", "inProgress", "completed"]),
});
export type PlanItem = z.infer<typeof planItemSchema>;

export const goalIterationStateSchema = z.object({
  iteration: z.number().int().positive(),
  items: z.array(planItemSchema),
  updatedAt: timestampSchema,
});
export type GoalIterationState = z.infer<typeof goalIterationStateSchema>;

export const goalStateSchema = z.object({
  // After completion the next real input hides the summary; the target history is not deleted, and an old client's absence is treated as visible.
  summaryHidden: z.boolean().optional(),
  // default is only for old snapshot compatibility; the new projection always carries the current target identity and timing facts.
  targetId: z.string().default(""),
  objective: z.string(),
  summaryTitle: z.string().nullable().default(null),
  timeUsedSeconds: z.number().int().nonnegative().default(0),
  activeRunStartedAtMs: z.number().int().nonnegative().nullable().default(null),
  // paused: when stop acts on any foreground work, the target is forced into it (stopPausesActiveGoalTarget).
  // notSatisfied is separate from failed: the former is a valid conclusion, and the latter is a failure of the verification process.
  status: z.enum(["active", "paused", "verifying", "verified", "notSatisfied", "failed"]),
  iteration: z.number(),
  verifications: z.array(
    z.object({
      iteration: z.number(),
      outcome: z.enum(["pass", "notSatisfied", "failed"]),
      at: timestampSchema,
      anchorRowId: z.number().nullable(),
      reason: z.string().optional(),
      nextAction: z.string().optional(),
    }),
  ),
  iterations: z.array(goalIterationStateSchema).default([]),
});
export type GoalState = z.infer<typeof goalStateSchema>;

export const planStateSchema = z.object({
  items: z.array(planItemSchema),
  updatedAt: timestampSchema,
});
export type PlanState = z.infer<typeof planStateSchema>;

// Snapshot overview
export const rowsWindowSchema = z.object({
  // The tail window, rowId ascending. Per-row degradation (closed rule 13): a row that cannot be understood degrades to an unreadable placeholder row,
  // and no longer gets the whole frame rejected. totalCount/firstRowId are unaffected: degradation only changes whether a row can be rendered, not whether it exists.
  window: z.array(displayConversationRowSchema),
  // The current total-order row count (decreases after truncation; used only for scrollbar estimation).
  totalCount: z.number(),
  // The rowId of the first row in total order; the window's first row equals it <=> reached the top (the cursor pagination judgment).
  firstRowId: z.number().nullable(),
});
export type RowsWindow = z.infer<typeof rowsWindowSchema>;

// Soft Gate: the session-level hook admission state pending review.
// Shared by the snapshot and StatePatch (delta.ts), guaranteeing the projection patch and snapshot fields are isomorphic.
export const workspaceHookAdmissionStateSchema = z.object({
  pendingCount: z.number().int().nonnegative(),
  bundleDigest: z.string(),
  workspaceIdentity: z.string().optional(),
});
export type WorkspaceHookAdmissionSnapshotState = z.infer<typeof workspaceHookAdmissionStateSchema>;

export const workspaceMcpAdmissionStateSchema = z.object({
  pendingCount: z.number().int().nonnegative(),
  bundleDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  workspaceIdentity: z.string().min(1).optional(),
});
export type WorkspaceMcpAdmissionSnapshotState = z.infer<typeof workspaceMcpAdmissionStateSchema>;

// Cold history being readable does not mean the runtime can execute; absence is compatible with old senders.
export const runtimeInitializationSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("initializing"), attemptId: z.string().min(1) }),
  z.object({ status: z.literal("ready"), attemptId: z.string().min(1) }),
  z.object({
    status: z.literal("failed"),
    attemptId: z.string().min(1),
    reasonCode: z.string(),
    message: z.string(),
  }),
]);
export type RuntimeInitialization = z.infer<typeof runtimeInitializationSchema>;

export const conversationSnapshotSchema = z.object({
  runtimeInitialization: runtimeInitializationSchema.optional(),
  protocolVersion: z.literal(1),
  sessionId: z.string(),
  logEpoch: z.string(),
  // The snapshot alignment watermark (= the toSeq of the frame it is in; taken atomically from the in-memory projection).
  seq: z.number(),
  revision: z.number(),
  // Zone A
  control: sessionControlSchema,
  availability: sessionActionAvailabilitySchema,
  inputRouting: inputRoutingSchema,
  // meta is an additive addition
  // after the schema was frozen, and must carry a default so as not to break parsing of old snapshots/old senders; a backup branch once made it
  // required, and the round-trip test of shared was red on that branch all along (root vitest was not run at the time, so it slipped through).
  meta: sessionMetaStateSchema.default({ title: "", titleSource: "default" }),
  // Additive: when an old CLI/old snapshot does not carry the field it is still handled as an ordinary session.
  sharedContextImport: sharedContextImportStateSchema.optional(),
  config: sessionConfigStateSchema,
  // A persisted stable fact for live clients to recognize a one-time prompt; it does not trigger when an old snapshot lacks the field.
  modelTransition: sessionModelTransitionSchema.nullable().default(null),
  usage: sessionUsageStateSchema,
  queue: queueStateSchema,
  pendingInteractions: z.array(pendingInteractionSchema),
  pendingCommands: z.array(commandStateSummarySchema),
  backgroundWorks: z.array(backgroundWorkSummarySchema),
  activitySummaryDismissed: activitySummaryDismissedSchema.optional(),
  // The number of successful independent children and Workflows in the full history; Bash is not included. null means reading the full history failed.
  completedActivityCount: z.number().int().nonnegative().nullable().optional(),
  // optional serves only old snapshot wire compatibility; the new CLI's initial state and every projection always carry the field.
  subagents: subagentProjectionStateSchema.optional(),
  // The cold snapshot must carry workflowRuns: miss this one place, and after a refresh/reconnect a running run silently disappears
  // (so the details page is blank while the run itself is still in flight). optional likewise serves only old snapshot wire compatibility.
  workflowRuns: workflowRunsStateSchema.optional(),
  goal: goalStateSchema.nullable(),
  plan: planStateSchema.nullable(),
  // Soft Gate: an additive field, which must carry a default (null).
  // Old snapshots/old senders do not carry this field -> parsed as null, not breaking compatibility (following the freeze rule).
  // When pendingCount === 0 the projection layer sets null (the hint bar disappears).
  workspaceHookAdmission: workspaceHookAdmissionStateSchema.nullable().default(null),
  // May be absent from old senders; null or absence both mean no MCP pending-review hint.
  workspaceMcpAdmission: workspaceMcpAdmissionStateSchema.nullable().optional(),
  // (2026-09-12): the original additive field pluginUiSurfaces was deleted, and the plugin panel widgetState is kept only in
  // the host renderer memory.
  // Zone B
  rows: rowsWindowSchema,
});
export type ConversationSnapshot = z.infer<typeof conversationSnapshotSchema>;
