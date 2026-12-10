import { createContext } from "react";
// v4 row rendering context (the host injection surface needed to wire ai-elements / ToolCallBlocks back).
// The injection pattern is aligned with PermissionDialog (store coupling stripped): display components do not fetch the store themselves,
// theme / codePreviewSettings are taken at the host (SessionPane) and pass down as stable props.
import type { CodePreviewSettings } from "@/lib/codePreviewSettings.js";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import type { AssistantPreviewCardsAutoOpenRequest } from "@/lib/assistantPreviewCards.js";
import type { OpenAutomationsMain } from "@/lib/taskNavigationHistory.js";
import type { MessageFileLinkTarget } from "@/components/ai-elements/message.js";
import type { WorkflowCausalityGraphData } from "@/components/workflow-graph/types.js";
import type { WorkflowRunSettingsChange } from "@/components/workflow-timeline/workflowRunSettings.js";
import type { WorkflowDraftPosition, WorkflowRunCardSummary } from "@/ToolCallBlocks/shared.js";
import type { WorkflowFillGraph } from "@/v4/workflowRunCardJoin.js";
import type { Theme } from "@/useTheme.js";
import type { ModelSelectionView } from "@spark/services";
import type { SparkWorkflowsForRunCandidate } from "@spark/shared";
import type { ConversationAttachmentReadParams, ConversationTransport } from "@/v4/transport.js";
import type {
  OpenPlanDetailSideTabRequest,
  OpenWorkflowActorSessionSideTabRequest,
  OpenWorkflowArtifactSideTabRequest,
  OpenWorkflowRunSideTabRequest,
  OpenWorkflowWorkspaceSideTabRequest,
  OpenSubagentSideTabRequest,
} from "@/lib/workspaceSidePane.js";
import type {
  CommandAck,
  ConversationRowTarget,
  TurnHeaderRow,
  V4ConversationFileChangesResult,
  V4ConversationFileRewindPreviewResult,
} from "@spark/shared/forge-protocol-v4";

export type ConversationFileChangesState = Exclude<
  NonNullable<TurnHeaderRow["fileChanges"]>["state"],
  undefined
>;

export interface ConversationRowRenderContext {
  logEpoch?: string;
  workspacePath: string;
  /** The user Home of the current workspace Host, used to resolve ~/ paths in Assistant output. */
  workspaceHomePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  /** The same model selection View that SessionPane reads from the target Host. */
  modelSelectionView?: ModelSelectionView | null;
  theme: Theme;
  /** The reference must stay stable (the memo dependency of MessageResponse/ToolCallBlock). */
  codePreviewSettings: CodePreviewSettings;
  /** The parent session bound to the current pane; the subagent right-side tab uses it to group by parent task. */
  sessionId?: string | null;
  /** The top-level session of the current drill-down tree; detail tabs group by this id across nesting levels. */
  rootSessionId?: string | null;
  /** @deprecated The old inline drill-down marker; new child sessions uniformly open the side pane detail. */
  inSubagentDrilldown?: boolean;
  /** Phone /remote compact mode: hide the external-app open dropdown and keep only the in-app preview. */
  compactForRemoteControl?: boolean;
  /** The current session is compacting or running goal verify; the dedicated status UI owns the progress feedback exclusively. */
  chatLoadingBlockedByActiveWork?: boolean;
  /** The current session is waiting for a permission confirmation or an AskUserQuestion answer, hiding the bottom ChatLoading. */
  chatLoadingBlockedByInteraction?: boolean;
  /** General setting: whether to render reasoning / thought rows in the conversation message stream. */
  messageStreamShowReasoning?: boolean;
  /** The first reasoning row of the current assistant turn; it still needs to be shown when full thinking is turned off. */
  messageStreamFirstReasoningRowId?: number;
  /** General setting: whether to render Todo tool cards in the conversation message stream. */
  messageStreamShowTodos?: boolean;
  /**
   * Tier 1 fork jump: switch the current pane to the target session (forkNotice -> parent session, reusing onSessionCreated
   * to switch in place). rowId reserves Tier 2 precise scrolling - currently forkNotice.parentRowId is always a 0 placeholder and is ignored for now.
   * The reference must stay stable (the memo dependency of rowContext).
   */
  onNavigateToRow?: (sessionId: string, rowId: number) => void;
  /** Assistant Preview Cards: the Website card preview entry, with side pane behavior injected by the app shell. */
  onOpenBrowserUrl?: (url: string) => void;
  onOpenAutomationsMain?: OpenAutomationsMain;
  /** Assistant Preview Cards: the Markdown/file card preview entry, with code viewer behavior injected by the app shell. */
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  /** Desktop completed-state PPTX: the shell atomically creates multiple right-side Preview Tabs. */
  onAutoOpenAssistantPptx?: (request: AssistantPreviewCardsAutoOpenRequest) => void;
  /** After the current renderer observes running -> completedSuccess, lock to a specific turn. */
  assistantPreviewPptxAutoOpenTarget?: { turnId: string; key: string } | null;
  /** Entry for Assistant markdown local file links: the shell stats uniformly and then routes to preview or the file tree. */
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
  onOpenSubagentSession?: (request: OpenSubagentSideTabRequest) => void;
  onOpenPlanDetail?: (request: OpenPlanDetailSideTabRequest) => void;
  /** Plugin UI: an inline card requests opening in the side pane; RowView adds the parentSessionId and workspace fields. */
  onOpenWorkflowRun?: (request: OpenWorkflowRunSideTabRequest) => void;
  /**
   * The full-size view tab entry of an artifact.
   *
   * Warning on terminology: the artifact here is the output a script publishes to the user via `artifact.*`, not the engine-internal
   * term of the same name for "the script's top-level return value".
   *
   * Isomorphic with `onOpenWorkflowRun`: the row only emits the intent (which artifact of which run), and the session and workspace identity
   * are filled in by the host. **Carries no version number** - the chip's semantics is "let me see this artifact", and the landing is always the latest version.
   */
  onOpenWorkflowArtifact?: (request: OpenWorkflowArtifactSideTabRequest) => void;
  /**
   * Cancel a piece of background work (`cancelBackgroundWork{workId}`), with the host binding dispatchCommand + sessionId.
   *
   * The end-of-turn run card uses it for "Stop run": the run's
   * `runId ≡ workId`, the same cancel path as the detail side panel / task list. A notification row is already terminal and needs no
   * cancel entry, so this capability is absent on the context; the run card is the first
   * transcript row to render a stop button in the running state, so this optional field is added. When the host (SessionPane) does not inject it in a read-only session, the whole card has no cancel.
   */
  onCancelBackgroundWork?: (workId: string) => void;
  /**
   * The Resume in the tool card footer: the same
   * v4 `resumeWorkflowRun {workId ≡ runId}` as the detail page. The host does not inject it in a read-only session.
   */
  onResumeWorkflowRun?: (workId: string, name?: string) => void;
  /**
   * The run card's "Configure": v4
   * `amendWorkflowRunSettings {workId ≡ runId, ...the changed settings}`, returning an ACK so the popup can show the rejection reason. The same
   * two gates as Resume (read-only, gray release): when absent the card has no Configure.
   */
  onAmendWorkflowRunSettings?: (
    workId: string,
    change: WorkflowRunSettingsChange,
  ) => Promise<CommandAck>;
  /**
   * The completion card's "Save" / "Run again" (docs/dynamic-workflow/transcript-and-notifications.md
   * "Saving the run, and running it again"): send the user message the GUI wrote into this session, handing it to Spark
   * to distill and save. The same two gates as Resume (read-only, gray release) and **the same supply point** - writing files and starting the engine both belong to
   * "wherever Resume is taken away, they are taken away together". When absent the card keeps only the fact of the "Saved" chip.
   */
  onSendWorkflowSaveRequest?: (text: string) => Promise<void>;
  /**
   * runId -> the SaveWorkflow candidates that claimed this run in the transcript (`workflowRunCardJoin.buildWorkflowSaveCandidatesByRunId`),
   * built by the host from the row window in one pass. It is the only link between "the definition the model saved under another name" and this run
   * (the model does not use the run name as the workflow name), so it must be read from the transcript.
   */
  workflowSaveCandidatesByRunId?: ReadonlyMap<string, readonly SparkWorkflowsForRunCandidate[]>;
  /** The session's current model (the name of the first item "Session model" in the "Configure" popup); absent when it cannot be read, and the first item then says only "Session model". */
  workflowSessionModel?: { providerId: string; modelId: string };
  /**
   * The subagent pill on a tool card -> that subagent's transcript tab: the same open path as the subagent row on the detail page, with the host filling in the workspace identity.
   */
  onOpenWorkflowActor?: (request: OpenWorkflowActorSessionSideTabRequest) => void;
  /**
   * The script pill on a tool card -> that run's script transcript tab:
   * the same open path as the script row on the detail page spine, with the host filling in the workspace identity.
   */
  onOpenWorkflowWorkspace?: (request: OpenWorkflowWorkspaceSideTabRequest) => void;
  /**
   * CreateWorkflow tool call -> the lookup table of workflow run summaries, built by the host from the `workflowRuns` projection.
   *
   * The run identity must go through the projection rather than the tool output: `workflowRunSchema.toolCallId` exists for exactly this association
   * ("the association key from tool card -> detail page"), while the output of a v4 tool row is only one sentence of prose, and
   * the structured fields such as `status` / `backgroundTaskId` were dropped by formatModelContent.
   *
   * The value carries status and step count rather than just the runId: a hit means the card enters the run state (a compact clickable card), and that card has to render
   * the live status word and progress, so the join computes them all in one go (`workflowRunCardJoin.ts`).
   */
  workflowRunByToolCallId?: ReadonlyMap<string, WorkflowRunCardSummary>;
  /**
   * The same-source join table keyed by runId (`workflowRunCardJoin.buildWorkflowRunByRunId`). For the
   * tool row of ResumeWorkflowRun: in the projection run.toolCallId keeps the **original
   * CreateWorkflow row** across resume (the deliberate semantics that the join does not break the chain), so the resume row can never be found by toolCallId,
   * but its display payload carries the runId - join the same projection by runId.
   */
  workflowRunByRunId?: ReadonlyMap<string, WorkflowRunCardSummary>;
  /**
   * runId -> the set of qids that run is currently parked on, built by the host from the **live projection** (without journal fallback)
   * (`workflowRunCardJoin.buildWorkflowRunPendingQuestionsByRunId`). The escalation entries of the Workflow notification manifest
   * use it to do the Waiting -> Answered flip: key present <=> the run is in the live projection, value contains qid = Waiting,
   * does not contain = Answered, key wholly absent = the run is not present (neutral Question).
   */
  workflowRunPendingQuestionsByRunId?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Initiating toolCallId -> that run's static graph (`workflowRunCardJoin.buildWorkflowGraphByToolCallId`), built by the host
   * from the row window. The graph is a property of the run: whether the end-of-turn run card hangs on a CreateWorkflow row, a ResumeWorkflowRun row, or
   * directly on the start turn, the graph is fetched from this table by the run's initiating toolCallId.
   */
  workflowGraphByToolCallId?: ReadonlyMap<string, WorkflowCausalityGraphData>;
  /**
   * runId -> the effective script graph of the latest successful fill (`workflowRunCardJoin.buildWorkflowFillGraphByRunId`): after a fill
   * the run card and the side panel take it, rather than the initiating row's graph (docs/dynamic-workflow/presentation.md "Holes on the timeline").
   */
  workflowFillGraphByRunId?: ReadonlyMap<string, WorkflowFillGraph>;
  /**
   * CreateWorkflow / AmendWorkflow row -> draft position (draft number, whether it has been superseded), built by the host from the row window in one pass
   * (`workflowDraftJoin.buildWorkflowDraftByToolCallId`). The compile feedback row writes "draft n" accordingly and decides the color of the
   * empty-ring light; when absent the card is not numbered.
   */
  workflowDraftByToolCallId?: ReadonlyMap<string, WorkflowDraftPosition>;
  fetchFileChanges?: (
    target: ConversationRowTarget,
    options: ConversationFileChangesRequestOptions,
  ) => Promise<V4ConversationFileChangesResult>;
  previewFileRewind?: (
    target: ConversationRowTarget,
  ) => Promise<V4ConversationFileRewindPreviewResult>;
  applyFileRewind?: (
    target: ConversationRowTarget,
    afterCheckpointId?: string,
    // v124: true = "Restore files and chat" - the chat rolls back to the step atomically with the files.
    rollbackConversation?: boolean,
  ) => Promise<CommandAck>;
  /**
   * File undo is locked by the session (availability.rewindFiles rejected), and can be undone as soon as the lock is released. When locked the pane
   * does not issue the two callbacks above; for a read-only pane or when the runtime is not ready it is false, and the disabled button shows no lock hint.
   */
  fileRewindLocked?: boolean;
  /** Previews of sent image/video; injected by the workspace transport bound to the pane. */
  readAttachment?: (
    params: ConversationAttachmentReadParams,
  ) => ReturnType<ConversationTransport["attachmentRead"]>;
  readAttachmentRange?: (
    params: Parameters<ConversationTransport["attachmentReadRange"]>[0],
  ) => ReturnType<ConversationTransport["attachmentReadRange"]>;
}

export interface ConversationFileChangesRequestOptions {
  /**
   * The result of a running turn still grows with the projection revision, so only the in-flight request can be reused;
   * only a terminal turn may keep reusing a successful result after a virtual row remounts.
   */
  cachePolicy: "in-flight" | "terminal";
  /** Rewind switches active/reverted within the same logEpoch, so the terminal-state cache must be isolated by that semantic state. */
  fileChangesState?: ConversationFileChangesState;
}

export type ConversationReasoningVisibility = Pick<
  ConversationRowRenderContext,
  "messageStreamShowReasoning" | "messageStreamFirstReasoningRowId"
>;

export function isConversationReasoningRowVisible(
  rowId: number,
  visibility: ConversationReasoningVisibility,
): boolean {
  return (
    visibility.messageStreamShowReasoning === true ||
    visibility.messageStreamFirstReasoningRowId === rowId
  );
}

// The Context is independent of the component hot-update boundary, to avoid the provider and already-mounted tool consumers holding different instances,
// which would wrongly render the whole tool summary into the icon slot of the statistics group header.
export const SummaryIconOnlyContext = createContext(false);
export const SummaryPreviewContext = createContext(false);
export const SummaryGroupBoundaryContext = createContext<{
  taskRunning: boolean;
  tailRowId?: number;
}>({ taskRunning: false });
