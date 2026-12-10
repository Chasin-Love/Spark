import type { SessionLifecycleSnapshot } from "@spark/shared";
// The transport seam of the V4 session data layer (dependency injection).
// desktop goes through preload/MessagePort and web through the ws relay - the data layer has zero awareness of either,
// and this is where the "dependency injection solves desktop/web compatibility" principle lands in the v4 data layer.
import type {
  CommandAck,
  CommandEnvelope,
  CommandsQueryParams,
  CommandsQueryResult,
  ConversationRowTarget,
  ConversationTopicFrame,
  TopicFrameDeliveryKind,
  SubscribeParams,
  V4AttachmentPutParams,
  V4AttachmentPutResult,
  V4ConversationFileChangesParams,
  V4ConversationFileChangesResult,
  V4ConversationFileRewindPreviewParams,
  V4ConversationFileRewindPreviewResult,
  V4ConversationPlansParams,
  V4ConversationPlansResult,
  V4ConversationRowsRangeParams,
  V4ConversationRowsRangeResult,
  V4ConversationWorkflowRunArtifactDataParams,
  V4ConversationWorkflowRunArtifactDataResult,
  V4ConversationWorkflowRunArtifactReadParams,
  V4ConversationWorkflowRunArtifactReadResult,
  V4ConversationWorkflowRunArtifactsParams,
  V4ConversationWorkflowRunArtifactsResult,
  V4ConversationWorkflowRunNodeResultParams,
  V4ConversationWorkflowRunNodeResultResult,
  V4ConversationWorkflowRunWorkspaceParams,
  V4ConversationWorkflowRunWorkspaceResult,
  V4ConversationWorkflowRunEventsParams,
  V4ConversationWorkflowRunsParams,
  V4ConversationWorkflowRunEventsResult,
  V4ConversationWorkflowRunsResult,
  ConversationResyncParams,
  V4ConversationResyncResult,
  V4ConversationSubscribeResult,
} from "@spark/shared/forge-protocol-v4";
import type { AttachmentUploadOptions } from "@/v4/attachmentUploadTransaction.js";

/**
 * The v4 conversation transport surface on one host connection.
 * Cross-workspace split screen = the UI shell holds a Map<workspaceKey, ConversationTransport>,
 * with one SessionDataLayer for each connection.
 */
export interface ConversationTransport {
  getSessionLifecycle?(sessionId: string): Promise<SessionLifecycleSnapshot | null>;
  onSessionLifecycle?(listener: (snapshot: SessionLifecycleSnapshot) => void): () => void;
  /** v4/conversation/subscribe. connectionId is filled in by the transport implementation and does not enter the UI layer. */
  subscribe(params: SubscribeParams): Promise<V4ConversationSubscribeResult>;
  /** Activated after the store writes the ACK subscriptionId, and releases the pre-ACK notifications in original order. */
  activate(subscriptionId: string): void;
  /** Active subscription same-sub recovery; topic/connection/profile are looked up in reverse from the host-owned registry. */
  resync(params: ConversationResyncParams): Promise<V4ConversationResyncResult>;
  /** v4/conversation/unsubscribe。 */
  unsubscribe(subscriptionId: string): Promise<void>;
  /** v4/command; a proxy generation change must keep the Host creation ownership context. */
  sendCommand(
    envelope: CommandEnvelope,
    context?: { projectId?: string | null },
  ): Promise<CommandAck>;
  /** v4/commands/query: after a reconnect, reconcile with the CLI authoritative facts by commandId. */
  queryCommands(params: CommandsQueryParams): Promise<CommandsQueryResult>;
  /** v4/conversation/rowsRange (loadOlder): fetch one window of history rows upward by cursor. */
  rowsRange(params: V4ConversationRowsRangeParams): Promise<V4ConversationRowsRangeResult>;
  /** v4/conversation/plans: all terminal plans in the currently active branch. */
  plans(params: V4ConversationPlansParams): Promise<V4ConversationPlansResult>;
  /** v4/conversation/workflowRunEvents: pagination of a workflow run's event log (cursor = journal sequence). */
  workflowRunEvents(
    params: V4ConversationWorkflowRunEventsParams,
  ): Promise<V4ConversationWorkflowRunEventsResult>;
  /** v4/conversation/workflowRuns: enumeration of workflow runs (the journal-backed discovery surface after a restart). */
  workflowRuns(params: V4ConversationWorkflowRunsParams): Promise<V4ConversationWorkflowRunsResult>;
  /**
   * v4/conversation/workflowRunArtifacts: the list of a workflow run's **user-facing artifacts** (the durable read path for cold recovery).
   *
   * WARNING, terminology: artifact = an output the script publishes for the user to see through `artifact.*` (file / markdown / preset board),
   * not the top-level return value of the run.
   */
  workflowRunArtifacts(
    params: V4ConversationWorkflowRunArtifactsParams,
  ): Promise<V4ConversationWorkflowRunArtifactsResult>;
  /** v4/conversation/workflowRunArtifactData: pagination of the entries of a preset board (cursor = journal sequence). */
  workflowRunArtifactData(
    params: V4ConversationWorkflowRunArtifactDataParams,
  ): Promise<V4ConversationWorkflowRunArtifactDataResult>;
  /** v4/conversation/workflowRunArtifactRead: bytes of a content artifact, one chunk at a time (<= 512 KiB). */
  workflowRunArtifactRead(
    params: V4ConversationWorkflowRunArtifactReadParams,
  ): Promise<V4ConversationWorkflowRunArtifactReadResult>;
  /**
   * v4/conversation/workflowRunWorkspace: the list of a workflow run's script transcript
   * (journal rows of files.* / git.* / world.run, without body text).
   */
  workflowRunWorkspace(
    params: V4ConversationWorkflowRunWorkspaceParams,
  ): Promise<V4ConversationWorkflowRunWorkspaceResult>;
  /** v4/conversation/workflowRunNodeResult: the bounded body of one workspace node (fetched only on expand). */
  workflowRunNodeResult(
    params: V4ConversationWorkflowRunNodeResultParams,
  ): Promise<V4ConversationWorkflowRunNodeResultResult>;
  /** v4/conversation/fileChanges: expand file summary details and a read-only diff by turn row. */
  fileChanges(params: V4ConversationFileChangesParams): Promise<V4ConversationFileChangesResult>;
  /** v4/conversation/fileRewindPreview: preview a workspace-only file undo by turn row. */
  fileRewindPreview(
    params: V4ConversationFileRewindPreviewParams,
  ): Promise<V4ConversationFileRewindPreviewResult>;
  /** UI high-level attachment upload; the production wire is begin/chunk/commit/abort. */
  attachmentPut(
    params: V4AttachmentPutParams,
    options?: AttachmentUploadOptions,
  ): Promise<V4AttachmentPutResult>;
  /** High-level read of a sent image/video; a Desktop local video may return an authorized URL, and the rest loop over small chunks. */
  attachmentRead(
    params: ConversationAttachmentReadParams,
  ): Promise<{ bytes: Uint8Array; mediaType: string } | { url: string; mediaType: string }>;
  /** Authorized range read of a sent PDF; the whole file is not read into the renderer first. */
  attachmentReadRange(
    params: ConversationAttachmentReadParams & { offset: number; limit: number },
  ): Promise<{
    bytes: Uint8Array;
    mediaType: string;
    totalBytes: number;
    nextOffset: number | null;
  }>;
  /** Register a downlink frame listener (v4/conversation/frame), returning an unregister function. */
  onFrame(
    listener: (
      frame: ConversationTopicFrame,
      context?: { deliveryKind: TopicFrameDeliveryKind },
    ) => void,
  ): () => void;
  /** Physical assembly atomic failure; the projection stays unchanged, and the store initiates a single-flight resync. */
  onAssemblyFault(
    listener: (fault: {
      topic: string;
      subscriptionId: string;
      reasonCode?: string;
      deliveryKind?: TopicFrameDeliveryKind;
    }) => void,
  ): () => void;
  /** The CLI runtime or the hosting proxy changed generation; the transport has already cleared ownership/barrier/assembler first. */
  onRuntimeRestart(listener: (reason?: "runtimeRestart" | "transportReplaced") => void): () => void;
  /**
   * CLI runtime liveness. unavailable arrives right at workspace-dispose (the new runtime does not exist yet then,
   * so resubscribing is not possible); available arrives when the new process spawns, at the same moment and with the same meaning as onRuntimeRestart.
   *
   * onRuntimeRestart is emitted only when a new process spawns, and the agent is lazily started - after CUA Helper readiness
   * triggers a dispose, nobody brings the agent up, so the generation change notification never arrives, the draft pre-warmed session is not rebuilt, attachments stay stuck in
   * waitingSession, and are kicked alive only when the user manually clicks send once. What is observable right at dispose is only this event.
   *
   * Consumers pick one of two subscriptions following the established pattern of sessionsIndexStore (if this method exists, do not subscribe to onRuntimeRestart),
   * to avoid one generation change being handled once by each of two channels. When the hosting side does not expose the runtime lifecycle, this method does not exist.
   */
  onRuntimeLifecycle?(listener: (state: "available" | "unavailable") => void): () => void;
}

export interface ConversationAttachmentReadParams {
  sessionId: string;
  ref: string;
  /** Used only to decide whether to query the Desktop local video source; the final MIME is still returned authoritatively by the CLI. */
  mediaType?: string;
  /** A new row has a stable identity; when an old snapshot lacks it, ref-only compatibility is kept. */
  target?: ConversationRowTarget;
  attachmentIndex?: number;
  /** Stop subsequent chunk requests when the Dialog closes, switches or unmounts. */
  signal?: AbortSignal;
}

/** The conversation topic key (the dual of the CLI-side parseConversationTopic), re-exported from the protocol package. */
export { conversationTopic } from "@spark/shared/forge-protocol-v4";
