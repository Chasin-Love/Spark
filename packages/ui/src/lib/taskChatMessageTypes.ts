// Re-home product (paving the way to delete zcodeChatMessages; same pattern as zcode-task-types-core).
// This file carries the load-bearing types from the old message conversion layer (zcodeChatMessages/zcodeChatMessageHelpers) that the surviving stack
// still consumes type-only: TaskChatMessage / TaskChatToolCall / TaskChatMessagePart.
// Consumers: ToolCallBlocks(toolCallTree) / PermissionDialog / taskChangeSummary /
// treemappingActivity / codeViewer / toolDisplay / toolError / the app-shell test injection channel.
// Once the old message assembly runtime (zcodeChatMessages.ts) is deleted, this is the sole fact source for this type surface.
import type {
  SparkAssistantMessagePart,
  SparkAssistantMessageFeedback,
  SparkPromptAttachment,
  SparkTimelineMeta,
  SparkTaskSnapshotBodyRef,
  SparkTaskSnapshotToolFieldRef,
  SparkTaskSnapshotToolSlice,
} from "@spark/shared";

export interface TaskChatToolCall {
  toolId: string;
  /** Parent toolCallId; null means the main agent, non-null means it comes from a sub-tool of some Task/Agent. */
  parentToolUseId?: string | null;
  /** Spark fixed tool name; kind is still kept for compatibility with old Spark Agent snapshots and UI aggregate classification. */
  toolName?: string;
  kind: string;
  title?: string;
  input: unknown;
  status: string;
  /** Body output of the sub-agent that parentToolUseId belongs to. */
  content?: string;
  /** Thinking output of the sub-agent that parentToolUseId belongs to. */
  thought?: string;
  output?: unknown;
  error?: string;
  raw?: unknown;
  /** A reference left after a large tool field is trimmed by the snapshot budget; used to backfill that tool's full input/output/raw on demand. */
  snapshotRefs?: SparkTaskSnapshotToolFieldRef[];
  /** Local time when the tool call first entered the current message stream; used only to identify long-running tool calls. */
  startedAt?: number;
}

export type TaskChatMessagePart = SparkAssistantMessagePart;

export interface TaskModelChangeUiTimeline {
  type: "model_change";
  fromModelLabel: string;
  toModelLabel: string;
}

export type TaskUiTimelineMeta = TaskModelChangeUiTimeline;

export interface TaskChatMessage {
  id: string;
  /** The stable protocol messageId in the session snapshot; a live-stream id may be only a temporary display identity. */
  protocolMessageId?: string;
  /** The set of original messageIds kept after the snapshot merges assistants; used so a timeline anchor can hit the pre-merge child messages. */
  mergedMessageIds?: string[];
  role: "user" | "assistant";
  content: string;
  timestamp: number;
  /** The legacy goal display iteration the assistant belongs to; used only for history-area status text and not for verifier round decisions. */
  goalIteration?: number;
  /** UI-only streaming grouping; used to split model-only goal continuation and does not take part in goal round semantics. */
  streamGroupId?: string;
  mailboxMessage?: {
    content: string;
    createdAt?: string;
    fromSessionId: string;
    messageId: string;
  };
  /** Final duration of the assistant in the history area; written only after this turn ends, so the UI does not re-guess it on every restore. */
  durationMs?: number;
  /** Whether the assistant ended by an active stop/interruption; used so the UI suppresses the latest area misjudging it as "completed naturally". */
  interrupted?: boolean;
  /** The user's local feedback on an assistant reply; for display/persistence only and does not enter later model context. */
  feedback?: SparkAssistantMessageFeedback;
  attachments?: SparkPromptAttachment[];
  toolCalls?: TaskChatToolCall[];
  thought?: string;
  /**
   * Previously assistant messages were rendered only by the three aggregate fields thought/tool/content,
   * so once the same turn had both body text and tool calls, the UI could only fix "tools on top, body below".
   * This additionally records the real arrival order of streaming events, so the render layer can replay in event order instead of laying out by field groups.
   */
  parts?: TaskChatMessagePart[];
  /** The conversation turn this message belongs to; used to associate the per-turn file change summary and rollback. */
  turnIndex?: number;
  /** A reference to the full body of a large message's first-screen preview. When present, the UI must treat the body as not fully loaded. */
  bodyRefs?: SparkTaskSnapshotBodyRef[];
  /** Cursor information when tools are returned sliced by count; used to pull more on "view more tool calls". */
  toolSlice?: SparkTaskSnapshotToolSlice;
  /** Whether it is still streaming; used only for restoring the current runtime UI and not persisted. */
  streaming?: boolean;
  /** Spark Agent synthetic timeline message; does not take part in assistant body, tool calls or fork. */
  syntheticTimeline?: SparkTimelineMeta;
  /** UI-only synthetic timeline message; does not enter protocol snapshots or local history. */
  uiTimeline?: TaskUiTimelineMeta;
  /** Spark CLI turn steering state marker; used only for user message display. */
  turnSteer?: {
    status: "guided";
  };
}
