// Session Store Port: a stable storage boundary for session input, messages and projections.
// ============================================================

import type {
  MessageId,
  PartId,
  ProjectId,
  SessionId,
  ToolCallId,
  TraceId,
  TurnId,
  WorkspaceId,
} from "./shared.js";
import type {
  CompactBoundaryPayload,
  CompactPhase,
  CompactReason,
  CompactTimelineDisplay,
  CompactTimelineStatus,
  CompactTrigger,
} from "../compact/index.js";
import {
  isBlockIndex,
  type ModelId,
  type ModelProviderId,
  type ModelSelection,
  type ModelToolSideEffectScope,
} from "../model/index.js";
import type { TodoItem } from "../tools/todo.js";
import type { SessionGoal, GoalStatus } from "../tools/target.js";
import type { PermissionRuleset } from "./permission.port.js";
import type { CollaborationMode } from "./session.port.js";
import type { EnvInfo } from "./context-source.port.js";

export const SESSION_TASK_TYPES = [
  "interactive",
  "fork",
  "selection_side_chat",
  "workflow_parent",
  "workflow_child",
  "subagent_child",
  "nested_workflow_child",
] as const;
export type SessionTaskType = (typeof SESSION_TASK_TYPES)[number];

export const SESSION_TITLE_SOURCES = ["default", "first_input", "generated", "custom"] as const;
export type SessionTitleSource = (typeof SESSION_TITLE_SOURCES)[number];

export type SessionLastOutcome = "completed" | "error" | "interrupted";

export const MESSAGE_VISIBILITIES = ["user-visible", "model-only"] as const;
export type MessageVisibility = (typeof MESSAGE_VISIBILITIES)[number];

export const SYNTHETIC_USER_MESSAGE_SOURCES = [
  "agent_listing_delta",
  "background_task",
  "fork",
  "goal_state_change",
  "goal-continuation",
  "plugin_reference",
  "bot_topic_context",
  "rewind",
  "selection_side_chat",
  "subagent",
  "subagent_message",
  "todo_reminder",
  // The origin of the user message written when the hub directly launches a saved workflow.
  // Although synthetic (the GUI draws a launch card from metadata rather than showing text), semantically it is a real user action:
  // origin=real_user, kind=user_prompt, a different class from the other "runtime-injected reminder" sources.
  "workflow_launch",
  "shared_context",
] as const;
export type SyntheticUserMessageSource = (typeof SYNTHETIC_USER_MESSAGE_SOURCES)[number];

export type MessageSemanticsOrigin =
  | "real_user"
  | "agent_runtime"
  | "system"
  | "migration"
  | "import";

export type MessageSemanticsKind =
  | "user_prompt"
  | "slash_command"
  | "system_reminder"
  | "background_notification"
  | "subagent_notification"
  | "todo_reminder"
  | "rewind_notice"
  | "fork_notice"
  | "timeline_event"
  | "compact_summary"
  | "shared_context"
  | "assistant_response";

export interface MessageSemantics {
  origin: MessageSemanticsOrigin;
  kind: MessageSemanticsKind;
  source?: string;
  commandName?: string;
  uiVisibility: "visible" | "hidden" | "debug";
  providerVisibility: "visible" | "hidden";
  transcriptVisibility: "visible" | "hidden";
}

// The v4 projection anchor vocabulary (userInput.origin).
// Coexists with MessageSemanticsOrigin without replacing it: semantics.origin is old read-side semantics,
// anchor.origin is the new-protocol row derivation basis; old values are mapped read-only by the read side.
export const MESSAGE_ANCHOR_ORIGINS = [
  "realUser",
  "backgroundResult",
  "goalContinuation",
  "mailbox",
  "synthetic",
] as const;
export type MessageAnchorOrigin = (typeof MESSAGE_ANCHOR_ORIGINS)[number];

/**
 * The fork-point goal fact of a stable fork. undefined means old data only; new data must explicitly write none
 * or a full snapshot, so a fork never reads the parent current goal and passes it off as historical state.
 */
export type StableForkGoalBoundaryMetadata =
  | { kind: "none" }
  | {
      kind: "snapshot";
      target: SessionGoal;
      verificationEntryIds: string[];
    };

/**
 * v4 transcript anchors (manifest): all optional,
 * evolving additively through the message JSON blob; historical data stays empty and the read side degrades tolerantly.
 * sourceCommandId is the transcript fallback dedup key for command idempotency,
 * written once the v4 command inbox has paved the way (wiring).
 */
export interface MessageProjectionAnchor {
  turnId?: TurnId;
  origin?: MessageAnchorOrigin;
  sourceCommandId?: string;
  /** The historical turns of the current query captured by the final assistant, for precise cold hydration recovery. */
  historyRoundCount?: number;
  /** The stable-fork fixed boundary of new data; historical messages default, lazily backfilled by the sole resolver when unambiguous. */
  productTurnId?: string;
  orderedMessageIds?: MessageId[];
  boundaryMessageId?: MessageId;
  goalBoundary?: StableForkGoalBoundaryMetadata;
}

export interface SessionInfo {
  id: SessionId;
  projectID: ProjectId;
  workspaceID?: WorkspaceId;
  parentID?: SessionId;
  traceID?: TraceId;
  taskType: SessionTaskType;
  slug: string;
  directory: string;
  path?: string;
  title: string;
  titleSource?: SessionTitleSource;
  titleMessageID?: MessageId;
  version: string;
  lastOutcome?: SessionLastOutcome;
  shareURL?: string;
  summaryAdditions?: number;
  summaryDeletions?: number;
  summaryFiles?: number;
  summaryDiffs?: FileDiff[];
  revert?: SessionRevert;
  permission?: PermissionRuleset;
  time: {
    created: number;
    updated: number;
    titleUpdated?: number;
    compacting?: number;
    deleted?: number;
  };
}

export interface CreateSessionInput {
  id: SessionId;
  projectID: ProjectId;
  workspaceID?: WorkspaceId;
  parentID?: SessionId;
  traceID?: TraceId;
  taskType?: SessionTaskType;
  slug: string;
  directory: string;
  path?: string;
  title: string;
  titleSource?: SessionTitleSource;
  titleMessageID?: MessageId;
  version: string;
  shareURL?: string;
  permission?: PermissionRuleset;
  time?: {
    created?: number;
    updated?: number;
  };
}

/** The target product turn segment fixed by the V4 stable fork resolver. */
export interface StableForkTargetMetadata {
  productTurnId: string;
  transcriptTurnId: string;
  orderedMessageIds: string[];
  boundaryMessageId: string;
}

/** The command-idempotency fact persisted in the same transaction as the child session. */
export interface ForkChildSessionMetadata {
  parentSessionId: string;
  sourceCommandId: string;
  forkTarget: StableForkTargetMetadata;
}

export type ForkCommandResult =
  | { type: "forkAssistant"; sessionId: string }
  | { type: "createSelectionSideSession"; sessionId: string }
  | { type: "editUserQuery"; disposition: "fork"; sessionId: string };

/**
 * The planning input for an in-database fork. messages only serve boundary selection and reference rewriting: body, file URLs,
 * tool input/output and other payloads are omitted, unusable for display or model requests. Hidden system reminders keep the text selection needs.
 * build must be synchronous, no I/O, and the returned copySources point at that snapshot; the source records stay unchanged until commit.
 */
export interface ForkFromSourceInput {
  sessionID: SessionId;
  build(source: { session: SessionInfo; messages: MessageWithParts[] }): ForkCommitBundle;
}

/**
 * The only atomic commit payload of a conversation fork. core finishes the remap in memory; the adapter takes no part in business judgment,
 * only guaranteeing child/copy/goal/entries/input/parent command fact are all-or-nothing.
 */
export interface ForkCommitBundle {
  child: CreateSessionInput;
  messages: MessageWithParts[];
  entries: SessionEntryInfo[];
  /** Storage copy provenance (target ID -> parent record ID); used for database copy / old-field retention, not model selection. */
  copySources?: { messages: Record<string, string>; parts: Record<string, string> };
  goal?: { source: SessionGoal; status: GoalStatus };
  initialInput?: {
    id: string;
    sessionID: SessionId;
    kind: string;
    delivery: SessionInputDelivery;
    payload: { text: string; [key: string]: unknown };
  };
  commandFact: {
    parentSessionId: string;
    sourceCommandId: string;
    ack: {
      commandId: string;
      status: "accepted";
      revisionAtDecision: number;
      result: ForkCommandResult;
    };
    metadata: Record<string, unknown>;
  };
}

/**
 * Multiple messages of one session and their parts, written in order, all-or-nothing.
 * Used for the compaction pre-request notice, summary and attachments, and for idle batch notification (one message, several text parts).
 */
export interface MessageCommitBundle {
  sessionID: SessionId;
  messages: MessageWithParts[];
}

export interface UpdateSessionInput {
  id: SessionId;
  lastOutcome?: SessionLastOutcome;
  directory?: string;
  path?: string | null;
  timeUpdated?: number;
  title?: string;
  titleSource?: SessionTitleSource;
  titleMessageID?: MessageId | null;
  expectedTitleSources?: readonly SessionTitleSource[];
  shareURL?: string | null;
  summary?: {
    additions?: number;
    deletions?: number;
    files?: number;
    diffs?: FileDiff[];
  } | null;
  revert?: SessionRevert | null;
  permission?: PermissionRuleset | null;
  timeCompacting?: number | null;
}

export interface FileDiff {
  path: string;
  additions: number;
  deletions: number;
  oldPath?: string;
  newPath?: string;
}

export interface SessionRevert {
  messageID: MessageId;
  partID?: PartId;
  snapshot?: string;
  diff?: string;
  kind?: "conversation_rewind";
  scope?: "conversation" | "workspace" | "both";
  targetMessageID?: MessageId;
  createdMessageID?: MessageId;
  keptMessageIDs?: MessageId[];
  /**
   * The cut cursor of the append-only conversation branch: the last persisted message before this rewind commits.
   * active branch = keptMessageIDs + messages newly appended after that message. The old createdMessageID is for compatibility only.
   */
  branchCutAfterMessageID?: MessageId;
  /** Increases monotonically on each destructive conversation rewind, isolating old-branch async results. */
  branchGeneration?: number;
}

export interface ListSessionsInput {
  projectID?: ProjectId;
  /** undefined = no identity filter; null = local/legacy empty identity only; a string = an exact workspace identity. */
  workspaceID?: WorkspaceId | null;
  directory?: string;
  path?: string;
  roots?: boolean;
  taskTypes?: SessionTaskType[];
  limit?: number;
}

export interface ClaimLegacySessionWorkspaceInput {
  sessionIDs: SessionId[];
  directory: string;
  workspaceID: WorkspaceId;
}

export interface RepairLegacyRemoteSessionWorkspaceInput {
  sessionID: SessionId;
  projectID: ProjectId;
  legacyWorkspaceDirectory: string;
  workspaceID: WorkspaceId;
  workspacePath: string;
}

export interface RepairRemoteSessionPathsInput {
  sessionID: SessionId;
  workspaceID: WorkspaceId;
  expectedDirectory: string;
  expectedPath: string | null;
  directory: string;
  path: string | null;
  timeUpdated: number;
}

export type OutputFormat =
  | { type: "text" }
  | { type: "json_schema"; schema: Record<string, unknown>; retryCount?: number };

export interface MessageSummary {
  title?: string;
  body?: string;
  diffs: FileDiff[];
}

export interface MessageContextSnapshot {
  envInfo?: EnvInfo;
}

export interface UserMessageInfo {
  id: MessageId;
  sessionID: SessionId;
  role: "user";
  time: {
    created: number;
  };
  format?: OutputFormat;
  summary?: MessageSummary;
  agent: string;
  /** Synthetic messages not bound to a session and old messages lacking model info do not forge a request origin. */
  modelSelection?: ModelSelection;
  system?: string;
  tools?: Record<string, boolean>;
  contextSnapshot?: MessageContextSnapshot;
  synthetic?: boolean;
  source?: SyntheticUserMessageSource;
  visibility?: MessageVisibility;
  semantics?: MessageSemantics;
  anchor?: MessageProjectionAnchor;
  metadata?: Record<string, unknown>;
}

export interface AssistantErrorInfo {
  name: string;
  data?: Record<string, unknown>;
}

export interface TokenUsageInfo {
  total?: number;
  input: number;
  output: number;
  reasoning: number;
  cache: {
    read: number;
    write: number;
  };
}

export interface AssistantMessageInfo {
  id: MessageId;
  sessionID: SessionId;
  role: "assistant";
  time: {
    created: number;
    completed?: number;
  };
  error?: AssistantErrorInfo;
  parentID: MessageId;
  /** Real model output should carry an origin; a history-restored synthetic timeline may have no execution model. */
  modelId?: ModelId;
  providerId?: ModelProviderId;
  mode: string;
  /** The Plan state corresponding to the current output; when old records lack it, interpret by the old mode, never backfill history. */
  planEnabled?: boolean;
  agent: string;
  path: {
    cwd: string;
    root: string;
  };
  summary?: boolean;
  cost: number;
  tokens: TokenUsageInfo;
  structured?: unknown;
  reasoningLevel?: string;
  finish?: string;
  semantics?: MessageSemantics;
  anchor?: MessageProjectionAnchor;
  /** Additional domain semantics (the forkOrigin provenance of a fork copy, etc.). */
  metadata?: Record<string, unknown>;
}

export type MessageInfo = UserMessageInfo | AssistantMessageInfo;

export interface TextPart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "text";
  text: string;
  synthetic?: boolean;
  ignored?: boolean;
  /** The assistant block arrival ordinal, see docs/design/v2/model/assistant-block-order.md; old records lack it. */
  blockIndex?: number;
  time?: {
    start: number;
    end?: number;
  };
  metadata?: Record<string, unknown>;
}

export interface ReasoningPart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "reasoning";
  text: string;
  /** The assistant block arrival ordinal; kept out of metadata, because metadata becomes providerOptions verbatim. */
  blockIndex?: number;
  metadata?: Record<string, unknown>;
  time: {
    start: number;
    end?: number;
  };
}

export type FilePartSource =
  | {
      type: "file";
      path: string;
      text: { value: string; start: number; end: number };
    }
  | {
      type: "symbol";
      path: string;
      range: unknown;
      name: string;
      kind: number;
      text: { value: string; start: number; end: number };
    }
  | {
      type: "resource";
      clientName: string;
      uri: string;
      text: { value: string; start: number; end: number };
    };

export interface AttachmentStorageMetadata {
  sizeBytes?: number;
  sha256?: string;
  image?: {
    maxDimension?: number;
    originalWidth?: number;
    originalHeight?: number;
    width?: number;
    height?: number;
    resized?: boolean;
    transformedSizeBytes?: number;
  };
  storageKind?: "inline" | "artifact" | "local_ref" | "remote_ref" | "metadata_only";
  artifactUri?: string;
  originalUrl?: string;
  /** The full explanation sent with the path reference first send; reused verbatim on restore, never replaced by a file-content preview. */
  pathReferenceText?: string;
  recoverability?: "provider_ready" | "rebuildable" | "preview_only" | "metadata_only" | "missing";
  preview?: {
    text?: string;
    truncated?: boolean;
    originalBytes?: number;
    startLine?: number;
    totalLines?: number;
    truncatedByTokenCap?: boolean;
    partialViewNotice?: string;
  };
  errorCode?: string;
}

export interface FilePart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "file";
  mime: string;
  filename?: string;
  url: string;
  source?: FilePartSource;
  metadata?: AttachmentStorageMetadata;
}

export interface AgentPart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "agent";
  name: string;
  source?: {
    value: string;
    start: number;
    end: number;
  };
}

export interface CompactionPart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "compaction";
  auto: boolean;
  trigger?: CompactTrigger;
  phase?: CompactPhase;
  compactReason?: CompactReason;
  overflow?: boolean;
  tail_start_id?: MessageId;
  compactBoundary?: CompactBoundaryPayload;
  operationId?: string;
  timelineStatus?: CompactTimelineStatus;
  timelineDisplay?: CompactTimelineDisplay;
  timelineText?: string;
  replace?: boolean;
  reason?: string;
  boundaryId?: string;
  summaryMessageId?: MessageId;
  preCompactTokenCount?: number;
  postCompactTokenCount?: number;
  truePostCompactTokenCount?: number;
  attempt?: number;
  maxAttempts?: number;
  time?: {
    start?: number;
    end?: number;
  };
  /** Kept out of the strict compactBoundary and the App protocol; old versions ignore it when reading as JSON. */
  metadata?: CompactionPartMetadata;
}

export interface CompactionPartMetadata {
  /** The pre-request notice before the summary; a cold restore puts it back before the summary and skips it when slicing the kept span after. */
  compactLeadingMessageIds?: MessageId[];
}

export type TimelinePartDisplay = "separator" | "worklog";

export type TimelinePartStatus =
  | "started"
  | "completed"
  | "failed"
  | "interrupted"
  | "cancelled"
  | string;

export interface TimelineModelSelection extends ModelSelection {
  label?: string;
}

export interface TimelinePartBase {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "timeline";
  display: TimelinePartDisplay;
  status?: TimelinePartStatus;
  anchorMessageId?: MessageId;
  anchorTurnId?: TurnId;
  /** The marker dedup anchor produced by a user command; auto/system markers default. */
  sourceCommandId?: string;
  /**
   * fork copy degraded provenance: when the anchor points at a message/parent turn that was not copied,
   * the local anchor must be cleared (taking no part in child placement), and the original reference degrades to origin* for tracing only.
   */
  originAnchorMessageId?: MessageId;
  originAnchorTurnId?: TurnId;
  time?: {
    start?: number;
    end?: number;
  };
}

export interface ContextCompactionTimelinePart extends TimelinePartBase {
  timelineType: "context_compaction";
  operationId: string;
  trigger: CompactTrigger;
  phase?: CompactPhase;
  compactReason?: CompactReason;
  boundaryId?: string;
  summaryMessageId?: MessageId;
  preCompactTokenCount?: number;
  postCompactTokenCount?: number;
  truePostCompactTokenCount?: number;
  attempt?: number;
  maxAttempts?: number;
  reason?: string;
}

export interface GoalVerificationTimelinePart extends TimelinePartBase {
  timelineType: "goal_verification";
  targetId: string;
  verificationId: string;
  goalIteration?: number;
  verification?: {
    passed: boolean;
    reason: string;
    nextAction?: string | null;
  };
}

export interface SessionForkTimelinePart extends TimelinePartBase {
  timelineType: "session_fork";
  parentSessionId: SessionId;
  targetMessageId: MessageId;
  targetCheckpointId?: string;
  restoredFileCount?: number;
}

export interface ModelChangeTimelinePart extends TimelinePartBase {
  timelineType: "model_change";
  fromModel?: TimelineModelSelection;
  /** The model config may be missing after a rollback-then-upgrade; the whole history content must not be lost over that. */
  toModel?: TimelineModelSelection & { label: string };
}

/** The creation result of a managed worktree (docs/git/worktree.md section 6.6.4); created by the Host, then handed to the CLI for persistence. */
export interface WorktreeCreationFact {
  /** The worktree root directory. */
  path: string;
  /** The checked-out commit. */
  sha: string;
  /** The user-chosen starting point; null = the source directory current HEAD. */
  ref: string | null;
  /** The tail of the git and copy output. */
  output: string;
}

export interface WorktreeCreationTimelinePart extends TimelinePartBase {
  timelineType: "worktree_creation";
  worktreeCreation: WorktreeCreationFact;
}

export type TimelinePart =
  | ContextCompactionTimelinePart
  | GoalVerificationTimelinePart
  | SessionForkTimelinePart
  | ModelChangeTimelinePart
  | WorktreeCreationTimelinePart;

export type TimelinePartDraft = TimelinePart extends infer Part
  ? Part extends TimelinePart
    ? Omit<Part, "id" | "messageID" | "sessionID" | "type">
    : never
  : never;

export interface SubtaskPart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "subtask";
  prompt: string;
  description: string;
  agent: string;
  model?: {
    providerId: ModelProviderId;
    modelId: ModelId;
  };
  command?: string;
}

export interface RetryPart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "retry";
  attempt: number;
  error: AssistantErrorInfo;
  time: {
    created: number;
  };
}

export interface StepStartPart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "step-start";
  snapshot?: string;
}

export interface StepFinishPart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "step-finish";
  reason: string;
  snapshot?: string;
  cost: number;
  tokens: TokenUsageInfo;
}

export interface SnapshotPart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "snapshot";
  snapshot: string;
}

export interface PatchPart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "patch";
  hash: string;
  files: string[];
}

export interface ToolStatePending {
  status: "pending";
  input: Record<string, unknown>;
  raw: string;
}

export interface ToolStateRunning {
  status: "running";
  input: Record<string, unknown>;
  title?: string;
  metadata?: Record<string, unknown>;
  time: {
    start: number;
  };
}

export interface ToolStateCompleted {
  status: "completed";
  input: Record<string, unknown>;
  output: string;
  title: string;
  metadata: Record<string, unknown>;
  time: {
    start: number;
    end: number;
    compacted?: number;
  };
  attachments?: FilePart[];
}

export interface ToolStateError {
  status: "error";
  input: Record<string, unknown>;
  error: string;
  metadata?: Record<string, unknown>;
  time: {
    start: number;
    end: number;
  };
}

export type ToolState = ToolStatePending | ToolStateRunning | ToolStateCompleted | ToolStateError;

export interface ToolPart {
  id: PartId;
  sessionID: SessionId;
  messageID: MessageId;
  type: "tool";
  callID: string;
  /** The old-record local tool declaration ordinal; new records rewrite blockIndex, and this is kept readable for old data. */
  declarationIndex?: number;
  /**
   * The assistant block arrival ordinal, shared with the text / reasoning part; parts recreated by a retry keep the same ordinal.
   * Every write must carry it: a savePart conflict update replaces data wholesale, and one missed write silently sorts this message as old data.
   */
  blockIndex?: number;
  tool: string;
  state: ToolState;
  metadata?: Record<string, unknown>;
}

export type MessagePart =
  | TextPart
  | ReasoningPart
  | FilePart
  | AgentPart
  | CompactionPart
  | TimelinePart
  | SubtaskPart
  | RetryPart
  | StepStartPart
  | StepFinishPart
  | SnapshotPart
  | PatchPart
  | ToolPart;

/** The `state.input.source` of the browser turn-tail screenshot tool part. Display-only, not a model block, carries no blockIndex. */
export const BROWSER_TURN_SCREENSHOT_SOURCE = "browser_turn_end" as const;

// Returns boolean instead of a type predicate: it recognizes exactly one tool part, and its negation must not narrow away every ToolPart.
// The repository calls it on every tool part on every read; part data has no schema validation, so corrupted data may lack state or input,
// and is treated as a non-screenshot - one bad part must not interrupt reading the whole session.
export function isBrowserTurnScreenshotPart(part: MessagePart): boolean {
  return part.type === "tool" && part.state?.input?.source === BROWSER_TURN_SCREENSHOT_SOURCE;
}

type AssistantBlockPart = TextPart | ReasoningPart | ToolPart;

// The type predicate judges by part type only. A screenshot is also a ToolPart, excluded separately via isBrowserTurnScreenshotPart:
// putting the screenshot check inside the type predicate would narrow away every ToolPart on the false branch.
function isBlockTypePart(part: MessagePart): part is AssistantBlockPart {
  return part.type === "reasoning" || part.type === "text" || part.type === "tool";
}

/** Whether it takes part in assistant block order: reasoning, text, tool, except the browser turn-tail screenshot. */
export function isAssistantBlockPart(part: MessagePart): boolean {
  return isBlockTypePart(part) && !isBrowserTurnScreenshotPart(part);
}

/** Parts taking part in assistant block order, in original order. */
export function assistantBlockParts(parts: readonly MessagePart[]): AssistantBlockPart[] {
  return parts.filter(isBlockTypePart).filter((part) => !isBrowserTurnScreenshotPart(part));
}

/**
 * An ordered assistant message: at least one block part, and every block part blockIndex legal (isBlockIndex).
 * Otherwise the whole message is treated as old data; there is no "partially ordered". Requiring at least one block part: an old message with no block part
 * stays on the old path, and empty-message handling is unchanged.
 * See apps/spark-cli/docs/design/v2/model/assistant-block-order.md.
 */
export function hasOrderedAssistantBlocks(parts: readonly MessagePart[]): boolean {
  const blockParts = assistantBlockParts(parts);
  return blockParts.length > 0 && blockParts.every((part) => isBlockIndex(part.blockIndex));
}

export interface MessageWithParts {
  info: MessageInfo;
  parts: MessagePart[];
}

/** The single-transaction payload of a share import: new session, sole model-only context and provenance, all-or-nothing. */
export interface SharedContextImportCommitBundle {
  session: CreateSessionInput;
  contextMessage: MessageWithParts;
  provenance: SessionEntryInfo;
}

export type SharedContextImportStatus = "pending" | "reserved" | "attached" | "discarded";

export interface SharedContextImportTransition {
  sessionID: SessionId;
  contextId: string;
  expectedStatus: SharedContextImportStatus | readonly SharedContextImportStatus[];
  status: SharedContextImportStatus;
  /** queue/input identity or accepted user message identity for audit/recovery. */
  sourceId?: string;
}

export const SESSION_ENTRY_TARGET_COMPLETION_VERIFICATION =
  "target_completion_verification" as const;
export const SESSION_ENTRY_MODEL_SELECTION = "runtime/model_selection" as const;
export const SESSION_ENTRY_EXECUTION_STATE = "runtime/execution_state" as const;
export const SESSION_ENTRY_USER_INPUT_AUTO_RESOLUTION =
  "runtime/user_input_auto_resolution" as const;
export const SESSION_ENTRY_WORKSPACE_CHECKPOINT = "runtime/workspace_checkpoint" as const;
export const SESSION_ENTRY_WORKSPACE_FILE_REWIND = "runtime/workspace_file_rewind" as const;
/** The dynamic workflow tool surface has been activated in this session (docs/dynamic-workflow/launch.md "On demand: activation"). */
export const SESSION_ENTRY_DYNAMIC_WORKFLOW_ACTIVATION =
  "runtime/dynamic_workflow_activation" as const;
/** The capability labels used by this session (docs/design/v2/model/session-features-header.md). */
export const SESSION_ENTRY_SESSION_FEATURES = "runtime/session_features" as const;
/** The system sent by the main session and its corresponding model; tool definitions not included (docs/design/v2/loop/prompt-snapshot.md). */
export const SESSION_ENTRY_PROMPT_SNAPSHOT = "runtime/prompt_snapshot" as const;

export const SESSION_ENTRY_TYPES = [
  SESSION_ENTRY_TARGET_COMPLETION_VERIFICATION,
  SESSION_ENTRY_MODEL_SELECTION,
  SESSION_ENTRY_EXECUTION_STATE,
  SESSION_ENTRY_USER_INPUT_AUTO_RESOLUTION,
  SESSION_ENTRY_WORKSPACE_CHECKPOINT,
  SESSION_ENTRY_WORKSPACE_FILE_REWIND,
  SESSION_ENTRY_DYNAMIC_WORKFLOW_ACTIVATION,
  SESSION_ENTRY_SESSION_FEATURES,
  SESSION_ENTRY_PROMPT_SNAPSHOT,
] as const;

export type SessionEntryType = (typeof SESSION_ENTRY_TYPES)[number];

export interface SessionEntryInfo {
  id: string;
  sessionID: SessionId;
  type: SessionEntryType | string;
  // A session entry carries both user/tool activity and session-local config snapshots.
  // A config restore or switch should only bump the entry own version, never disguise task activity time as "just now".
  touchSession?: boolean;
  time: {
    created: number;
    updated: number;
  };
  /**
   * The logical payload, not the database JSON. The read/write of runtime/model_selection is public
   * ModelSelection (null when nothing was chosen); the SQLite adapter owns the modelSelection wrapping,
   * and the old flat fields serve one-shot migration/rollback only - never exposed to ordinary consumers or copied into fork child records.
   */
  data: unknown;
}

// -- session_input ledger --
// The durable lifecycle of input: admitted (accepted, queued/pending injection) -> promoted (consumed into a
// transcript user message, same transaction as message persistence) / cancelled (user deleted the queue item, etc.) /
// discarded (session_resumed = queue not kept across restart; user_cleared = heldQueue cleared and sent) /
// failed (accepted but the runtime could not start it; terminal, forbidden from being rewritten to discarded on restart).
// id = input/command id (exists at admission); promoted_message_id is a nullable foreign key - the messageId
// is generated only at drain. startNow must also go through durable admission first: even if the CLI crashes after the ACK,
// before the user message atomic promotion, the recovery side can still mark the input discarded explicitly.
export type SessionInputDelivery = "startNow" | "guide" | "queue";

export type SessionInputStatus = "admitted" | "promoted" | "cancelled" | "discarded" | "failed";

export interface SessionInputRecord {
  id: string;
  sessionID: SessionId;
  kind: string;
  delivery: SessionInputDelivery;
  payload: { text: string; [key: string]: unknown };
  /** Allocated monotonically from 0 within the session; cancel, promotion and same-ID re-entry do not reset it. */
  admittedSequence: number;
  promotedSequence?: number;
  promotedMessageID?: MessageId;
  status: SessionInputStatus;
  statusReason?: string;
  time: { created: number; updated: number };
}

export type UsageQuerySource =
  | "main_turn"
  | "compact"
  | "session_title"
  | "goal_completion_verification"
  | "subagent"
  | "workflow_child"
  | "unknown";

export type UsageStatus = "running" | "completed" | "error" | "cancelled";

export interface ModelUsageRecord {
  id: string;
  logicalRequestId: string;
  attemptIndex?: number;
  sessionID: SessionId;
  turnID?: TurnId;
  traceID?: TraceId;
  spanID?: string;
  assistantMessageID?: MessageId;
  parentUserMessageID?: MessageId;
  querySource: UsageQuerySource | string;
  providerId: ModelProviderId | string;
  modelId: ModelId | string;
  reasoningLevel?: string;
  agent?: string;
  mode?: string;
  taskType?: SessionTaskType;
  status: UsageStatus;
  startedAt: number;
  firstTokenAt?: number;
  completedAt?: number;
  durationMs?: number;
  timeToFirstTokenMs?: number;
  finishReason?: string;
  toolCallCount?: number;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  providerTotalTokens?: number;
  computedTotalTokens?: number;
  retryCount?: number;
  retryable?: boolean;
  cancelledByUser?: boolean;
  contextExceeded?: boolean;
  errorType?: string;
  errorCode?: string;
  errorMessage?: string;
  rawUsage?: unknown;
  providerMetadata?: unknown;
}

export interface TurnUsageRecord {
  sessionID: SessionId;
  turnID: TurnId;
  traceID?: TraceId;
  userMessageID?: MessageId;
  status: UsageStatus;
  startedAt: number;
  firstModelStartAt?: number;
  firstTokenAt?: number;
  completedAt?: number;
  durationMs?: number;
  timeToFirstTokenMs?: number;
  modelRequestCount?: number;
  modelRetryCount?: number;
  toolCallCount?: number;
  toolErrorCount?: number;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  computedTotalTokens?: number;
  retryable?: boolean;
  cancelledByUser?: boolean;
  contextExceeded?: boolean;
  errorType?: string;
  errorCode?: string;
}

export interface ToolUsageRecord {
  id: string;
  sessionID: SessionId;
  turnID?: TurnId;
  traceID?: TraceId;
  toolCallID: ToolCallId | string;
  toolName: string;
  sideEffectScope?: ModelToolSideEffectScope | string;
  readOnly?: boolean;
  destructive?: boolean;
  approvalStatus?: "none" | "requested" | "allowed" | "denied";
  status: UsageStatus;
  startedAt: number;
  firstOutputAt?: number;
  completedAt?: number;
  durationMs?: number;
  timeToFirstOutputMs?: number;
  exitCode?: number;
  outputBytes?: number;
  stdoutBytes?: number;
  stderrBytes?: number;
  truncated?: boolean;
  retryCount?: number;
  retryable?: boolean;
  cancelledByUser?: boolean;
  errorType?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface AppUsageQueryInput {
  /** The lower bound of the (since, until] interval (unix ms). */
  since: number;
  /** The upper bound (unix ms), usually now. */
  until: number;
  /** The caller-side fixed offset from UTC (ms), used to bucket by local day. */
  tzOffsetMs: number;
}

export interface AppUsageTotalsRow {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  modelRequestCount: number;
  modelErrorCount: number;
  avgTimeToFirstTokenMs: number | null;
}

export interface AppUsageTurnTotalsRow {
  totalSessions: number;
  totalTurns: number;
  avgTurnDurationMs: number | null;
  longestSessionMs: number;
}

export interface AppUsageToolTotalsRow {
  toolCallCount: number;
  toolErrorCount: number;
}

export interface AppUsageModelRow {
  modelId: string | null;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  requestCount: number;
}

export interface AppUsageToolRow {
  toolName: string;
  callCount: number;
  errorCount: number;
  avgDurationMs: number | null;
}

export interface AppUsageDayRow {
  dayIndex: number;
  totalTokens: number;
  turnCount: number;
  toolCallCount: number;
}

export interface AppUsageDayModelRow {
  dayIndex: number;
  modelId: string | null;
  totalTokens: number;
}

export interface AppUsageQueryResult {
  totals: AppUsageTotalsRow;
  turnTotals: AppUsageTurnTotalsRow;
  toolTotals: AppUsageToolTotalsRow;
  models: AppUsageModelRow[];
  tools: AppUsageToolRow[];
  days: AppUsageDayRow[];
  dayModels: AppUsageDayModelRow[];
}

export interface TaskUsageQueryInput {
  sessionID: SessionId;
}

export interface TaskUsageQueryResult {
  sessionID: SessionId;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  modelRequestCount: number;
  modelErrorCount: number;
  inputBaselineBySource: Record<string, number>;
}

export interface UsageStorePort {
  recordModelUsage(input: ModelUsageRecord): Promise<void>;
  upsertTurnUsage(input: TurnUsageRecord): Promise<void>;
  upsertToolUsage(input: ToolUsageRecord): Promise<void>;
  queryAppUsage(input: AppUsageQueryInput): Promise<AppUsageQueryResult>;
  queryTaskUsage(input: TaskUsageQueryInput): Promise<TaskUsageQueryResult>;
}

export interface LocalSettingStorePort {
  getProjectPermissionMode(
    projectID: ProjectId,
  ): CollaborationMode | null | Promise<CollaborationMode | null>;
  saveProjectPermissionMode(input: {
    mode: CollaborationMode;
    projectID: ProjectId;
  }): CollaborationMode | Promise<CollaborationMode>;
}

/** Permanent deletion keeps only identity and attachment-reference metadata; the session body is not backed up. */
export interface SessionDeletionReference {
  sessionId: SessionId;
  artifactId: string;
  referrers: Array<{ sessionId: SessionId; title: string }>;
}
export interface SessionDeletionSnapshot {
  workspacePath?: string;
  workspaceIdentity?: string;
  revision: string;
  sessionIds: SessionId[];
  forks: Array<{ sessionId: SessionId; title: string }>;
  references: SessionDeletionReference[];
  foreignRuntime: boolean;
  localRuntimeIds: SessionId[];
  pendingWork: boolean;
  deleting: boolean;
  completed: boolean;
}
/**
 * scanArtifactReferences=false: the caller has confirmed the owned tree has no artifact files, so the reference scan is skipped
 * (a delete-credential with kept attachments is still scanned). Defaults to true. Pre-check, execution and the in-write-lock re-check must pass the same judgment.
 */
export interface SessionDeletionInspectOptions {
  scanArtifactReferences?: boolean;
}

export interface SessionStorePort {
  inspectSessionDeletion?(
    sessionID: SessionId,
    options?: SessionDeletionInspectOptions,
  ): Promise<SessionDeletionSnapshot>;
  /** One scan shared by a batch of roots; results in argument order, identical to per-root inspectSessionDeletion. */
  inspectSessionDeletions?(
    targets: ReadonlyArray<{ sessionId: SessionId } & SessionDeletionInspectOptions>,
  ): Promise<SessionDeletionSnapshot[]>;
  beginSessionDeletion?(
    sessionID: SessionId,
    revision: string,
    operationId: string,
    retained: Array<{ sessionId: SessionId; artifactId: string }>,
    options?: SessionDeletionInspectOptions,
  ): Promise<void>;
  completeSessionDeletion?(sessionID: SessionId): Promise<void>;
  registerSessionRuntime?(sessionID: SessionId): Promise<void>;
  unregisterSessionRuntime?(sessionID: SessionId): Promise<void>;
  assertSessionNotDeleting?(sessionID: SessionId): Promise<void>;
  createSession(input: CreateSessionInput): Promise<SessionInfo>;
  /** The legacy compatibility primitive; V4 stable/compact-edit forks are forbidden from calling it - they go through commitForkBundle uniformly. */
  createForkedSessionWithMetadata?(
    input: CreateSessionInput,
    metadata: ForkChildSessionMetadata,
  ): Promise<SessionInfo>;
  /** The sole transaction entry of a V4 stable/compact-edit fork. Legacy workspace forks do not call it. */
  commitForkBundle?(bundle: ForkCommitBundle): Promise<SessionInfo>;
  /** Reads the lightweight snapshot, plans synchronously, batch-copies and commits the fork, all inside one write transaction. */
  commitForkFromSource?(input: ForkFromSourceInput): Promise<SessionInfo>;
  commitSharedContextImportBundle?(bundle: SharedContextImportCommitBundle): Promise<SessionInfo>;
  /** The sole transaction entry for a group of messages; when unimplemented, callers write one by one. */
  commitMessageBundle?(bundle: MessageCommitBundle): Promise<void>;
  transitionSharedContextImport?(input: SharedContextImportTransition): Promise<boolean>;
  updateSession(input: UpdateSessionInput): Promise<SessionInfo>;
  /** Writes the deletion time once; the body is kept, and ordinary listings never return soft-deleted rows. */
  softDeleteSession?(sessionID: SessionId, timeDeleted?: number): Promise<void>;
  /** Spark: undo softDeleteSession. Returns the ids whose mark was cleared (idempotent). */
  restoreSoftDeletedSessions?(sessionIDs: SessionId[]): Promise<SessionId[]>;
  /** Each root session -> the root itself plus attached descendants (subagent / workflow / side Q&A, forks excluded); a missing root yields an empty array. */
  listOwnedSessionTrees?(sessionIDs: SessionId[]): Promise<Map<SessionId, SessionId[]>>;
  /** Each target session -> other undeleted sessions whose parts still reference its attachments (`forge-artifact://<target>/...`); targets with no references do not appear. */
  listArtifactReferrers?(sessionIDs: SessionId[]): Promise<Map<SessionId, SessionId[]>>;
  /** Deletes every row of the session and its attached descendants for good; only for user-confirmed "delete data"; a missing session is a no-op. */
  purgeSessions?(sessionIDs: SessionId[]): Promise<void>;
  getSession(sessionID: SessionId): Promise<SessionInfo | null>;
  listSessions(input?: ListSessionsInput): Promise<SessionInfo[]>;
  /**
   * Backfills workspace identity for old remote sessions from the host task-index allowlist.
   * The implementation must validate id, directory and workspace_id is null together; overwriting an existing identity is forbidden.
   */
  claimLegacySessionWorkspace?(input: ClaimLegacySessionWorkspaceInput): Promise<number>;
  /**
   * Repairs the single historical session that once had a remote identity written into directory/path.
   * The implementation must validate session id, NULL workspace_id and an exact old-directory match; batch path migration is forbidden.
   */
  repairLegacyRemoteSessionWorkspace?(
    input: RepairLegacyRemoteSessionWorkspaceInput,
  ): Promise<boolean>;
  /**
   * The maintenance path self-heal CAS for a session that already has a remote identity.
   * The implementation may update only directory, path and a monotonic time_updated; writing back any other session metadata is forbidden.
   */
  repairRemoteSessionPaths?(input: RepairRemoteSessionPathsInput): Promise<boolean>;
  saveMessage(input: MessageInfo, copyFrom?: { sessionID: SessionId; id: string }): Promise<void>;
  removeMessage(input: { sessionID: SessionId; messageID: MessageId }): Promise<void>;
  savePart(input: MessagePart, copyFrom?: { sessionID: SessionId; id: string }): Promise<void>;
  removePart(input: { sessionID: SessionId; messageID: MessageId; partID: PartId }): Promise<void>;
  messageWithParts(input: {
    sessionID: SessionId;
    messageID: MessageId;
  }): Promise<MessageWithParts | null>;
  /**
   * index serves index-snapshot derivation only: reasoning.text and tool raw/output/error bodies may be emptied.
   * Counts, order, info, input, metadata and the other fields stay complete, for todo, usage and status computation.
   * Default/full keeps all content; an index result must not be written back to the persistence layer or used to restore model context.
   */
  messages(input: {
    sessionID: SessionId;
    contentProfile?: "full" | "index";
  }): Promise<MessageWithParts[]>;
  saveSessionEntry?(input: SessionEntryInfo): Promise<void>;
  sessionEntries?(input: {
    sessionID: SessionId;
    type?: SessionEntryType | string;
  }): Promise<SessionEntryInfo[]>;
  // -- session_input ledger (optional methods; old hosts may skip them) --
  /** admission: the input has been accepted (queued/pending injection), recorded durably. Idempotent (a same-id re-entry updates the payload). */
  saveSessionInput?(input: {
    id: string;
    sessionID: SessionId;
    kind: string;
    delivery: SessionInputDelivery;
    payload: { text: string; [key: string]: unknown };
  }): Promise<void>;
  /** Approves full access: execution, pinned queue permissions and the idempotent receipt in one transaction; no schema migration. */
  commitPermissionFullAccess?(input: {
    sessionID: SessionId;
    queueItemIds: string[];
    execution: SessionEntryInfo;
    receipt: SessionEntryInfo;
    signal?: AbortSignal;
  }): Promise<void>;
  /** The durable atomic update of a queue edit/reorder; only admitted records may be modified. */
  updateSessionInputs?(input: {
    sessionID: SessionId;
    updates: Array<{
      delivery?: SessionInputDelivery;
      id: string;
      intent?: import("./session.port.js").TurnInputIntentMetadata;
      text?: string;
      queuePosition?: number;
    }>;
  }): Promise<void>;
  /**
   * promotion (a hard atomicity requirement): the ledger set promoted + user message/parts
   * persisted in the same transaction - eliminates the "queue consumed but transcript has no user message" orphan window.
   */
  promoteSessionInput?(input: {
    id: string;
    sessionID: SessionId;
    message: MessageInfo;
    parts: MessagePart[];
  }): Promise<void>;
  /**
   * The non-atomic promotion mark: paths where message persistence already happened elsewhere (the background wake
   * synthetic notice) only patch the ledger state. New paths should prefer promoteSessionInput (atomic).
   */
  markSessionInputPromoted?(input: {
    id: string;
    sessionID: SessionId;
    promotedMessageID: MessageId;
  }): Promise<void>;
  /** Terminal settlement: cancelled (user_removed etc.) / discarded (session_resumed / user_cleared). */
  settleSessionInput?(input: {
    id: string;
    sessionID: SessionId;
    status: "cancelled" | "discarded" | "failed";
    reason?: string;
  }): Promise<void>;
  listSessionInputs?(input: {
    sessionID: SessionId;
    status?: SessionInputStatus;
  }): Promise<SessionInputRecord[]>;
  /** Global createSession.firstInput dedup: finds the real session back from queue_<sourceCommandId>. */
  getSessionInputById?(id: string): Promise<SessionInputRecord | null>;
  readTodos(input: { sessionID: SessionId }): Promise<TodoItem[]>;
  updateTodos(input: { sessionID: SessionId; todos: TodoItem[] }): Promise<void>;
  readTarget(input: { sessionID: SessionId }): Promise<SessionGoal | null>;
  setTarget(input: {
    objective: string;
    sessionID: SessionId;
    status?: GoalStatus;
    tokenBudget?: number | null;
  }): Promise<SessionGoal>;
  cloneTargetForFork?(input: {
    source: SessionGoal;
    sessionID: SessionId;
    status?: GoalStatus;
  }): Promise<SessionGoal>;
  createTarget(input: {
    objective: string;
    sessionID: SessionId;
    tokenBudget?: number | null;
  }): Promise<SessionGoal | null>;
  updateTargetStatus(input: {
    sessionID: SessionId;
    status: GoalStatus;
  }): Promise<SessionGoal | null>;
  startTargetRun?(input: {
    sessionID: SessionId;
    targetID: string;
    inputID: string;
    startedAtMs: number;
  }): Promise<SessionGoal | null>;
  heartbeatTargetRun?(input: {
    sessionID: SessionId;
    targetID: string;
    inputID: string;
    seenAtMs: number;
  }): Promise<SessionGoal | null>;
  finishTargetRun?(input: {
    sessionID: SessionId;
    targetID: string;
    inputID: string;
    endedAtMs: number;
    status?: GoalStatus;
    tokensUsedDelta?: number;
  }): Promise<SessionGoal | null>;
  recoverInterruptedTargetRun?(input: { sessionID: SessionId }): Promise<SessionGoal | null>;
  accountTargetUsage(input: {
    sessionID: SessionId;
    targetID: string;
    tokensUsedDelta?: number;
    timeUsedSecondsDelta?: number;
  }): Promise<SessionGoal | null>;
  updateTargetSummaryTitle(input: {
    sessionID: SessionId;
    targetID: string;
    summaryTitle: string;
  }): Promise<SessionGoal | null>;
  clearTarget(input: { sessionID: SessionId }): Promise<boolean>;
  getProjectPermission(projectID: ProjectId): Promise<PermissionRuleset | null>;
  saveProjectPermission(input: {
    projectID: ProjectId;
    permission: PermissionRuleset;
  }): Promise<PermissionRuleset>;
  setRevert(input: {
    sessionID: SessionId;
    revert: SessionRevert;
    summary?: { additions: number; deletions: number; files: number; diffs?: FileDiff[] };
  }): Promise<void>;
  clearRevert(sessionID: SessionId): Promise<void>;
}
