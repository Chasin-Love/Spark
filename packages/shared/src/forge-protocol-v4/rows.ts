import { conversationQuotesSchema } from "../conversationSelection.js";
import { botGroupInputSourceSchema } from "../bots.js";
// ConversationRow: row types are self-contained.
// Three structural rules: a row is self-contained (rendering any row needs no other row);
// structural change replaces the whole row (row.upserted), text growth uses append (row.delta); a turn is a label on a row, not a container.
import { z } from "zod";
import { highspeedMessageMetaSchema } from "../highspeed.js";
import { executionOutputPreviewSchema } from "../execution-output-preview.js";
import { timestampSchema, type Timestamp } from "./core.js";
import { conversationInputSourceSchema } from "./input-intent.js";
import { backgroundResultOriginMetaSchema, workflowLaunchMetaSchema } from "./workflow-row-meta.js";
import { attachmentRefSchema } from "./attachment-ref.js";
import { modelSelectionSchema } from "../model-selection.js";
import { submissionModeSchema } from "./submission.js";

// RowBase. rowId: monotonic within a session, never reused, a deterministic pure function of the event log.
const rowBaseFields = {
  rowId: z.number(),
  turnId: z.string(),
  // canonical identity: the new CLI passes it on every row; optional is only for compatibility with old frames.
  // entityId locates the persistent entity, and productTurnId is the product turn, which the UI must not re-guess.
  entityId: z.string().min(1).optional(),
  productTurnId: z.string().min(1).optional(),
  visibility: z.literal("visible").optional(),
  createdAt: timestampSchema,
  createdAtSeq: z.number(),
  // Default all false; only keys that are true are sent down. canRewind is not in the payload (rewind = the UI entry of editUserQuery).
  actions: z
    .object({
      canFork: z.literal(true).optional(),
      canEdit: z.literal(true).optional(),
      canRetry: z.literal(true).optional(),
      canRewindFiles: z.literal(true).optional(),
      editDisposition: z.enum(["rewind", "fork"]).optional(),
    })
    .optional(),
} as const;

export const rowActionsSchema = rowBaseFields.actions;
export type RowActions = NonNullable<z.infer<typeof rowActionsSchema>>;

// The row-level metadata of workflow turns has been split into workflow-row-meta.ts (max-lines); the names are re-exported here as is.
export {
  backgroundResultOriginMetaSchema,
  subagentResultMetaSchema,
  workflowBlockedMetaSchema,
  workflowLaunchMetaSchema,
  workflowNotificationMetaSchema,
  workflowSettingsAmendMetaSchema,
  type BackgroundResultOriginMeta,
  type WorkflowBlockedMeta,
  type WorkflowLaunchMeta,
  type WorkflowNotificationMeta,
  type WorkflowSettingsAmendMeta,
} from "./workflow-row-meta.js";

export const turnWorkSegmentSchema = z.object({
  segmentId: z.string().min(1),
  triggerEntityId: z.string().min(1).optional(),
  startedAt: timestampSchema,
  endedAt: timestampSchema.optional(),
  activeMs: z.number().nonnegative().optional(),
});
export type TurnWorkSegment = z.infer<typeof turnWorkSegmentSchema>;

// turnHeader: product turn boundary + authoritative working time + per-turn file summary.
// Internal fold boundaries produced by guide are expressed by workSegments; row attribution is still decided by the CLI, and the client has zero attribution logic.
export const turnHeaderRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("turnHeader"),
  // workflowLaunch: a controlOnly turn launched directly from the hub.
  // Recorded skew: adding a value to a closed-set enum -> with an old desktop + a new CLI that row fails to parse (the same tier as the
  // backgroundSource: "workflow" value addition below), accepted when the CLI and desktop ship in the same batch.
  // Correction (2026-11-04): this once said "that row is dropped", which the code cannot do: window is
  // z.array(conversationRowSchema), and one failing row makes the whole frame rejected and the subscription fail closed. Row-by-row degradation is provided by
  // displayConversationRowSchema, and now that row really only degrades into an unreadable placeholder row.
  origin: z.enum([
    "userInput",
    "backgroundResult",
    "goalContinuation",
    "editRerun",
    "workflowLaunch",
  ]),
  // Execution semantics are ruled by the CLI projection; the UI must not back-derive them from input text or duration.
  // optional is only for compatibility with old snapshots, and a new turnHeader is always written explicitly.
  executionKind: z.enum(["agent", "controlOnly"]).optional(),
  // The command attribution and historical turn count of the current query; optional is compatible with old transcripts/snapshots.
  sourceCommandId: z.string().optional(),
  historyRoundCount: z.number().int().nonnegative().optional(),
  state: z.enum(["running", "completedSuccess", "completedInterrupted", "failed"]),
  startedAt: timestampSchema,
  endedAt: timestampSchema.optional(),
  // Authoritative working time: excludes permission waits / user input waits / verifier waits.
  activeMs: z.number().optional(),
  // The accumulated output usage of the main-chain ModelComplete within the current product turn; optional is compatible with old snapshots.
  outputTokens: z.number().int().nonnegative().optional(),
  // The real elapsed time aggregated by the CLI from runtime events; optional is compatible with old snapshots and ordinary turns.
  modelDurationMs: z.number().nonnegative().optional(),
  toolDurationMs: z.number().nonnegative().optional(),
  otherDurationMs: z.number().nonnegative().optional(),
  // guide does not cut a product turn; one drain boundary takes out all waiting guides in FIFO order, and they share the visual work segment opened by the first.
  // Ordinary turns default to absent to stay compatible with old snapshots; once a guide appears, the CLI is responsible for completely projecting the first segment and later ones.
  workSegments: z.array(turnWorkSegmentSchema).optional(),
  originMeta: backgroundResultOriginMetaSchema.optional(),
  // Present on turns with origin === "workflowLaunch" (live projection source); parallel to originMeta, not reusing its shape.
  workflowLaunch: workflowLaunchMetaSchema.optional(),
  fileChanges: z
    .object({
      additions: z.number(),
      deletions: z.number(),
      files: z.number(),
      state: z.enum(["active", "reverted"]).optional(),
    })
    .optional(),
});
export type TurnHeaderRow = z.infer<typeof turnHeaderRowSchema>;

// userInput. originMeta eliminates text sniffing.
export const userInputRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("userInput"),
  inputOrigin: z.enum(["desktop", "mobile"]).optional(),
  botGroupSource: botGroupInputSourceSchema.optional(),
  conversationQuotes: conversationQuotesSchema.optional(),
  // The execution config at the time this input was submitted (the canonical intent projected as is): loaded into the toolbar when editing the last message,
  // consistent with queued item editing (docs/ui/composer-edit-mode.md). Absent for old inputs, and the client keeps the current config.
  modelSelection: modelSelectionSchema.optional(),
  mode: submissionModeSchema.optional(),
  planEnabled: z.boolean().optional(),
  text: z.string(),
  // From this index on, text is engine-appended text (the dwf ask trailing note /
  // nudge), which the GUI folds into a disclosure collapsed by default; 0 = the whole thing is; absent = none (old transcripts, non-workflow sessions).
  epilogueStart: z.number().int().nonnegative().optional(),
  // workflowLaunch: the user-visible row of a turn launched directly from the hub.
  // The message text still goes into text (the degraded presentation for old clients / TUI is that canonical English sentence); new clients use the workflowLaunch
  // metadata below to draw a run card at the turn's end instead of a bubble. The skew of adding a closed-set value is the same as the turnHeader.origin comment.
  origin: z.enum([
    "realUser",
    "backgroundResult",
    "goalContinuation",
    "mailbox",
    "synthetic",
    "workflowLaunch",
  ]),
  originMeta: z
    .object({
      // The same set of values as backgroundResultOriginMetaSchema (including the "workflow" of a workflow run).
      backgroundSource: z.enum(["bash", "subagent", "workflow"]).optional(),
      workId: z.string().optional(),
      senderSessionId: z.string().optional(),
      senderLabel: z.string().optional(),
    })
    .optional(),
  // Present on rows with origin === "workflowLaunch"; parallel to originMeta, and the same copy as on turnHeader.
  workflowLaunch: workflowLaunchMetaSchema.optional(),
  // Injected through turn-steer (guideModeTurnSteer).
  guided: z.literal(true).optional(),
  // Required for realUser/guided; absent for system sources. The overlay closing anchor.
  sourceCommandId: z.string().optional(),
  // edit/retry generates a new sourceCommandId; this field always points to the canonical input root,
  // used for cross-rerun lineage judgments such as the one-time recovery budget. Old transcripts may omit it.
  rootSourceCommandId: z.string().optional(),
  // The submitter identity is written by CLI admission; old transcripts may omit it.
  clientId: z.string().optional(),
  // A persisted fact for accelerated history display; absent for compatibility with ordinary messages and old snapshots.
  highspeed: highspeedMessageMetaSchema.optional(),
  // A duplicate definition once stripped the source during post-dequeue row validation, causing historical attachments to lose their preview entry; shares the schema with inbound references.
  attachments: z.array(attachmentRefSchema).optional(),
  // Messages sent on behalf by plugin UI carry a source; the card shows "from plugin X". Old transcripts may omit it.
  source: conversationInputSourceSchema.optional(),
});
export type UserInputRow = z.infer<typeof userInputRowSchema>;

// assistantText / reasoning。
// Invariant: appends can only go into rows with state="streaming"; an ordinary new response necessarily gets a new rowId. The only exception is
// the output-token Continue already confirmed by ProductProjection from length/zero-tool facts, which reopens the assistantText row of the same turn
// and visually adjacent; the client still observes only the standard row.upserted + row.delta.
export const assistantTextRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("assistantText"),
  // The body and tools of the same model response share this ID; optional is compatible with old snapshots.
  assistantResponseId: z.string().min(1).optional(),
  text: z.string(),
  state: z.enum(["streaming", "complete", "interrupted", "failed"]),
  model: z.string().optional(),
  feedback: z.enum(["like", "dislike"]).optional(),
});
export type AssistantTextRow = z.infer<typeof assistantTextRowSchema>;

export const reasoningRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("reasoning"),
  // The thinking, body and tools of the same model response share this ID; optional is compatible with old snapshots.
  assistantResponseId: z.string().min(1).optional(),
  text: z.string(),
  state: z.enum(["streaming", "complete", "interrupted"]),
  durationMs: z.number().optional(),
});
export type ReasoningRow = z.infer<typeof reasoningRowSchema>;

// The toolCall display layer schema has been split out to ./toolDisplay.ts (rows.ts is bound by max-lines).
import { toolCallDisplaySchema, toolOutputSchema, toolProgressSchema } from "./toolDisplay.js";

export const cuaAppIdentitySchema = z
  .object({
    pid: z.number().int().positive(),
    name: z.string().trim().min(1).max(256),
    bundleId: z.string().trim().min(1).max(512).optional(),
  })
  .strict();
export type CuaAppIdentity = z.infer<typeof cuaAppIdentitySchema>;

export const toolCallRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("toolCall"),
  // The body and tools of the same model response share this ID; optional is compatible with old snapshots.
  assistantResponseId: z.string().min(1).optional(),
  toolCallId: z.string(),
  toolName: z.string(),
  status: z.enum(["inputStreaming", "pendingApproval", "running", "success", "error", "cancelled"]),
  inputText: z.string(),
  input: z.unknown().optional(),
  cuaApp: cuaAppIdentitySchema.optional(),
  output: toolOutputSchema.optional(),
  // A display parse failure only drops this card's payload, and does not reject the whole row (for the reason see the toolOutputSchema comment in toolDisplay.ts:
  // a decorative payload must not decide the life or death of the row/frame/subscription).
  display: toolCallDisplaySchema.optional().catch(undefined),
  // (2026-09-12): the original widgetState / widgetStateVisibility have been deleted, and plugin UI interface state no longer enters rows.
  // Required when status=error.
  error: z.object({ code: z.string(), message: z.string() }).optional(),
  // Appears while running (ToolCallProgress event), and is cleared at the terminal state.
  progress: toolProgressSchema.optional(),
  // Bounded Bash content shared by continuous/replayable, cleared at the terminal state or background handoff.
  outputPreview: executionOutputPreviewSchema.optional(),
  // When status=pendingApproval, points to a pendingInteractions item.
  approvalInteractionId: z.string().optional(),
  backgrounded: z.literal(true).optional(),
  workId: z.string().optional(),
  startedAt: timestampSchema.optional(),
  endedAt: timestampSchema.optional(),
});
export type ToolCallRow = z.infer<typeof toolCallRowSchema>;

// A share result is part of the session's formal projection; the ref in the local projection is a Host-authorized read reference,
// and the public share projection must replace it with forge-artifact://share/:id, and passing the local path through is forbidden.
export const conversationArtifactTypeSchema = z.enum([
  "pdf",
  "pptx",
  "docx",
  "xlsx",
  "image",
  "html",
  "md",
  "text",
]);
export type ConversationArtifactType = z.infer<typeof conversationArtifactTypeSchema>;

export const artifactRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("artifact"),
  artifactVersionId: z.string().trim().min(1),
  logicalArtifactKey: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  artifactType: conversationArtifactTypeSchema,
  mimeType: z.string().trim().min(1),
  sizeBytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  ref: z.string().trim().min(1),
  state: z.literal("current"),
});
export type ArtifactRow = z.infer<typeof artifactRowSchema>;

// subagent. Premise: subagent mirror events must enter the event log.
export const subagentRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("subagent"),
  // The Agent/Task tool call that triggered this subagent; the order of concurrent spawns cannot serve as an association basis.
  parentToolCallId: z.string().optional(),
  subagentType: z.string(),
  status: z.enum(["running", "success", "failed", "cancelled"]),
  summaryText: z.string(),
  // Present -> the UI can drill down by subscribing to conversation/<childSessionId> (child rows are not embedded).
  childSessionId: z.string().optional(),
  backgrounded: z.literal(true).optional(),
  workId: z.string().optional(),
  startedAt: timestampSchema.optional(),
  endedAt: timestampSchema.optional(),
});
export type SubagentRow = z.infer<typeof subagentRowSchema>;

// The Hook runtime descriptor is used only for CLI event/projection input compatibility. The conversation wire row uses the client-safe summary below,
// which carries no command, absolute path, stdin/stdout/stderr/tool input or environment variables.
export const hookExecutionDescriptorSchema = z
  .object({
    clientVisible: z.literal(true),
    sourceKind: z.enum(["user", "plugin", "project", "internal"]),
    sourcePath: z.string().optional(),
    pluginId: z.string().optional(),
    pluginName: z.string().optional(),
    statusMessage: z.string().optional(),
    executionType: z.enum(["process", "command"]),
    executionMode: z.enum(["foreground", "background"]),
    commandDisplay: z.string(),
    timeoutMs: z.number().int().positive(),
  })
  .strict();
export type HookExecutionDescriptor = z.infer<typeof hookExecutionDescriptorSchema>;

export const hookExecutionProjectionSchema = z
  .object({
    hookRunId: z.string().min(1),
    hookIndex: z.number().int().nonnegative(),
    // True only if HookRunStarted has been observed for the same runId; admission-only blocked is false.
    didExecute: z.boolean(),
    state: z.enum(["running", "completed", "failed"]),
    outcome: z.enum(["success", "blocked", "failed", "cancelled", "timed_out"]).optional(),
    blockReason: z.string().trim().min(1).optional(),
    startedAt: timestampSchema,
    endedAt: timestampSchema.optional(),
    durationMs: z.number().nonnegative().optional(),
    displayName: z.string().trim().min(1),
    sourceKind: z.enum(["user", "plugin", "project"]),
    pluginName: z.string().optional(),
    toolName: z.string().optional(),
  })
  .strict();
export type HookExecutionProjection = z.infer<typeof hookExecutionProjectionSchema>;

export const hookInvocationRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("hookInvocation"),
  hookInvocationId: z.string().min(1),
  hookEventName: z.enum([
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PermissionRequest",
    "PostToolUse",
    "PostToolUseFailure",
    "Stop",
  ]),
  hookCount: z.number().int().positive(),
  state: z.enum(["running", "completed", "failed"]),
  startedAt: timestampSchema,
  endedAt: timestampSchema.optional(),
  durationMs: z.number().nonnegative().optional(),
  lane: z.enum(["assistantWork", "toolBefore", "toolAfter"]),
  anchorToolCallId: z.string().optional(),
  executions: z.array(hookExecutionProjectionSchema),
});
export type HookInvocationRow = z.infer<typeof hookInvocationRowSchema>;

// timelineMarker。
// compact.status=cancelled means auto compact was stopped; the failed terminal state is failed.
export const timelineMarkerPayloadSchema = z.union([
  z.object({
    type: z.literal("compact"),
    origin: z.enum(["manual", "auto"]),
    status: z.enum(["running", "success", "failed", "noop", "cancelled"]),
    tokensBefore: z.number().optional(),
    tokensAfter: z.number().optional(),
    summaryRef: z.string().optional(),
  }),
  // Appears at the head of the child session (forkTimelineIsBoundary).
  z.object({
    type: z.literal("forkNotice"),
    parentSessionId: z.string(),
    parentRowId: z.number(),
  }),
  // Appears in the parent (optional display).
  z.object({
    type: z.literal("forkCreated"),
    childSessionId: z.string(),
    atRowId: z.number(),
  }),
  z.object({
    type: z.literal("modelChange"),
    fromProvider: z.string(),
    fromModel: z.string(),
    toProvider: z.string(),
    toModel: z.string(),
    toThought: z.string(),
  }),
  z.object({
    type: z.literal("modelChange"),
    // An explicit empty->X model boundary has no source; never guarantees the two source fields cannot appear only one at a time,
    // to avoid the renderer receiving half a provider/model tuple.
    fromProvider: z.never().optional(),
    fromModel: z.never().optional(),
    toProvider: z.string(),
    toModel: z.string(),
    toThought: z.string(),
  }),
  // The creation result of a managed worktree, appearing in the first turn of a worktree task (docs/git/worktree.md Sec. 6.6.4).
  z.object({
    type: z.literal("worktreeCreated"),
    path: z.string(),
    sha: z.string(),
    ref: z.string().nullable(),
    output: z.string(),
  }),
  z.object({
    type: z.literal("goalSet"),
    objective: z.string(),
    previousObjective: z.string().optional(),
  }),
  z.object({
    type: z.literal("goalVerify"),
    iteration: z.number(),
    outcome: z.enum(["running", "pass", "notSatisfied", "failed"]),
    detail: z.string().optional(),
  }),
  z.object({
    type: z.literal("retryNotice"),
    attempt: z.number(),
    reasonCode: z.string(),
  }),
  // The receipt of a workspace-domain action on the timeline.
  z.object({
    type: z.literal("checkpointRestored"),
    checkpointId: z.string(),
  }),
]);
export type TimelineMarkerPayload = z.infer<typeof timelineMarkerPayloadSchema>;

/**
 * marker lane:
 * Placement semantics are decided by the CLI projection, and the UI assembles only by lane and must not infer by marker type on its own.
 * - assistantWork: assistant work activity (compact), goes into the "worked" collapsed group;
 * - turnTailBoundary: turn-tail boundary (goalVerify/forkNotice), stays at the end of the turn uncollapsed;
 * - lightBoundary: turn-top light boundary (modelChange), rendered before the user input.
 * optional = old snapshot compatibility (when absent the UI falls back to a mapping by marker type).
 */
export const timelineMarkerLaneSchema = z.enum([
  "assistantWork",
  "turnTailBoundary",
  "lightBoundary",
]);
export type TimelineMarkerLane = z.infer<typeof timelineMarkerLaneSchema>;

export const timelineMarkerRowSchema = z.object({
  ...rowBaseFields,
  kind: z.literal("timelineMarker"),
  // A user-triggered marker must carry it.
  sourceCommandId: z.string().optional(),
  lane: timelineMarkerLaneSchema.optional(),
  marker: timelineMarkerPayloadSchema,
});
export type TimelineMarkerRow = z.infer<typeof timelineMarkerRowSchema>;

/**
 * The rows on the wire: the nine kinds produced by the sender. deltas (`row.appended` / `row.upserted`) and share export use it,
 * and a parse failure must reject the frame: dropping a row change would make the projection diverge from the authority.
 */
export const conversationRowSchema = z.discriminatedUnion("kind", [
  turnHeaderRowSchema,
  userInputRowSchema,
  assistantTextRowSchema,
  reasoningRowSchema,
  toolCallRowSchema,
  artifactRowSchema,
  subagentRowSchema,
  hookInvocationRowSchema,
  timelineMarkerRowSchema,
]);
export type WireConversationRow = z.infer<typeof conversationRowSchema>;

/**
 * The placeholder row for "this row cannot be understood" (10-protocol-spec Sec. 4.4.9). **The sender never produces it**, and the consumer synthesizes it.
 *
 * Why it is needed: the last level of the recovery ladder is forceSnapshot, which goes through the same full-frame schema, so before this
 * "cannot understand one row" equaled "cannot understand one frame": a tool card with two more keys, or the new CLI adding one value to some closed-set enum,
 * could make the whole session permanently unopenable (2026-09-21 sess_4142de31 was exactly this). Row-by-row degradation makes the last level unrejectable,
 * and only then does the ladder have an end.
 *
 * Keeps only the four most stable fields of RowBase: rowId/turnId decide identity, ordering and turn splitting, and createdAt/createdAtSeq
 * decide the timeline position. These four fields have not changed since the V4 freeze, and if even they cannot be understood the envelope itself is broken. All other fields are
 * not kept: there is no telling whether the place with skew is among them.
 */
export interface UnreadableConversationRow {
  kind: "unreadable";
  rowId: number;
  turnId: string;
  createdAt: Timestamp;
  createdAtSeq: number;
  /** The kind self-reported by that row in the original frame, kept as is, to distinguish "unknown row type" from "known type but field skew". */
  sourceKind: string;
  // The placeholder row has none of these facts. Declared explicitly as undefined, rather than having the consumer write a type branch once at each of some twenty read points:
  // when eligibility for share, fork targets and retry entries read undefined they should skip this row anyway, which is exactly the desired behavior.
  // Required fields (such as toolCallId) are still not declared, so mistakenly using the placeholder row as a concrete row remains a compile error.
  entityId?: undefined;
  productTurnId?: undefined;
  visibility?: undefined;
  actions?: undefined;
}

export const unreadableRowSchema = z
  .object({
    rowId: z.number(),
    turnId: z.string(),
    createdAt: timestampSchema,
    createdAtSeq: z.number(),
    kind: z.string(),
  })
  .transform(
    (row): UnreadableConversationRow => ({
      kind: "unreadable",
      rowId: row.rowId,
      turnId: row.turnId,
      createdAt: row.createdAt,
      createdAtSeq: row.createdAtSeq,
      sourceKind: row.kind,
    }),
  );

/**
 * The row for display: first parsed by the strict union, and only on failure does it fall back to the placeholder row. Used only for the snapshot's `rows.window` and
 * the history backfill of `rows/range`, not for deltas (the three-tier table of closed rule 13).
 *
 * The order of the union is part of the semantics: strict members must come first, otherwise a legal row would also be taken for a placeholder row.
 */
export const displayConversationRowSchema = z.union([conversationRowSchema, unreadableRowSchema]);

/** The rows a consumer can hold. One more placeholder row than the wire, so the renderer's switch must cover `unreadable`. */
export type ConversationRow = WireConversationRow | UnreadableConversationRow;
export type ConversationRowKind = ConversationRow["kind"];

/** Narrowed to wire rows. Share export, fork targets and the like can act only on rows that are truly understood. */
export function isWireConversationRow(row: ConversationRow): row is WireConversationRow {
  return row.kind !== "unreadable";
}

/**
 * The "frozen history + tail turn" partition of rows.window (spec: docs/ui/chat-virtual-scroll.md "Per-frame derivation cost").
 *
 * Only a view type over the row array, not on the wire, with no schema; construction and caching are in the renderer's conversationProjectionStore.
 * It is placed here so that domain layers such as plugin UI depend only on protocol types, not on the v4 store.
 * history and tail concatenated equal rows item by item.
 */
export interface ConversationRowsPartition {
  /** The rows before tail; the reference changes only when the history segment changes. */
  readonly history: readonly ConversationRow[];
  /**
   * The suffix of window: contains all rows of the turn where the last row sits, may contain multiple turns (when an old turn had rows appended, or after truncation inside the tail turn),
   * and is disjoint from history's turns. Consumers must not assume tail has only one turn.
   */
  readonly tail: readonly ConversationRow[];
}
