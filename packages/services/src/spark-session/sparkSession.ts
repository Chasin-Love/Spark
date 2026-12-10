import { ServiceChannels } from "@spark/shared";
import type {
  TraceId,
  SparkAgentMcpServer,
  SparkDeliveryKind,
  SparkMessageWithParts,
  ModelSelection,
  SparkPermissionRequestParams,
  SparkProviderRuntimeHeadersRequestParams,
  SparkUserInputRequestParams,
  SparkUserInputResponse,
  SparkSessionInfo,
  SparkSessionImportHistory,
  SparkSessionEvent,
  SparkSessionMode,
  SparkSessionPersistence,
  SparkSessionStateSnapshot,
  SparkStateUpdatedNotification,
  SparkWorkspacePresentation,
} from "@spark/shared";
import { createServiceDescriptor } from "#src/descriptors.js";
import type { ProviderRuntimeHeadersUiResponse } from "#src/spark-agent/sparkAgent.js";

export interface SparkSessionWorkspaceTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export type SparkSessionReadWorkspacePresentationParams = SparkSessionWorkspaceTarget;

export interface SparkTaskTarget extends SparkSessionWorkspaceTarget {
  sessionId: string;
}

export interface SparkSessionCreateParams extends SparkSessionWorkspaceTarget {
  /** Preallocated ID used only by the import transaction; ordinary new sessions are still allocated by the Agent. */
  sessionId?: string;
  sessionTraceId?: TraceId;
  parentSessionId?: string;
  mode?: SparkSessionMode;
  model?: ModelSelection;
  persistence?: SparkSessionPersistence;
  thoughtLevel?: string;
  mcpServers?: SparkAgentMcpServer[];
  importedHistory?: SparkSessionImportHistory;
}

export interface SparkSessionResumeParams extends SparkTaskTarget {
  model?: ModelSelection;
  thoughtLevel?: string;
  mcpServers?: SparkAgentMcpServer[];
  /**
   * By default broadcasts the history snapshot obtained from resume, and lets the shadow subscription request the initial snapshot.
   * The runtime pre-resume before a resumed send turns it off, so an old terminal-state snapshot does not overwrite the runtime state of new input already started locally.
   */
  broadcastSnapshot?: boolean;
}

export interface SparkSessionListParams extends SparkSessionWorkspaceTarget {
  limit?: number;
}

export interface SparkSessionReadParams extends SparkTaskTarget {
  deliveryKind?: SparkDeliveryKind;
  messageLimit?: number;
  afterSeq?: number;
}

export interface SparkSessionMessagesParams extends SparkTaskTarget {
  afterMessageId?: string;
  limit?: number;
}

export interface SparkSessionEventsParams extends SparkTaskTarget {
  afterSeq?: number;
  limit?: number;
}

export interface SparkSessionSetModelParams extends SparkTaskTarget {
  model: ModelSelection;
  expectedRevision?: number;
  persistAsWorkspaceLastUsed?: boolean;
}

export interface SparkSessionSetThoughtLevelParams extends SparkTaskTarget {
  thoughtLevel?: string;
  expectedRevision?: number;
  persistAsWorkspaceLastUsed?: boolean;
}

export interface SparkSessionSetModeParams extends SparkTaskTarget {
  mode: SparkSessionMode;
  expectedRevision?: number;
}

/** v128: one staged AI comment awaiting in-app review (mirrors the host's staged entry). */
export interface SparkSessionStagedAiComment {
  id: string;
  path: string;
  comment: { line: number; kind: "act" | "answer"; text: string; key: string };
  stagedAt: number;
}

export interface SparkSessionListStagedAiCommentsParams extends SparkTaskTarget {
  root: string;
}

export interface SparkSessionResolveStagedAiCommentParams extends SparkTaskTarget {
  root: string;
  id: string;
  action: "approve" | "dismiss";
}

export interface SparkSessionResolveStagedAiCommentResult {
  outcome: "sent" | "queued" | "dismissed" | "rejected" | "unknown";
}

export interface SparkSessionRespondProviderRuntimeHeadersParams extends SparkTaskTarget {
  requestId: string;
  response: ProviderRuntimeHeadersUiResponse;
}

export interface SparkSessionSubscribeParams extends SparkTaskTarget {
  deliveryKind: SparkDeliveryKind;
  afterSeq?: number;
  includeSnapshot?: boolean;
  eventCoalescing?: {
    mode: "background-summary";
    intervalMs?: number;
  };
}

export type SparkSessionServiceEvent =
  | { type: "session.event"; event: SparkSessionEvent }
  | { type: "state.updated"; notification: SparkStateUpdatedNotification }
  | { type: "permission.request"; request: SparkPermissionRequestParams }
  | { type: "userInput.request"; request: SparkUserInputRequestParams }
  | {
      type: "userInput.response";
      requestId: string;
      response: SparkUserInputResponse;
    }
  | { type: "providerRuntimeHeaders.request"; request: SparkProviderRuntimeHeadersRequestParams }
  | { type: "snapshot"; snapshot: SparkSessionStateSnapshot };

export interface SparkSessionInitializeResult {
  available: boolean;
  workspaceKey: string;
  protocolName?: string;
  protocolVersion?: number;
  transportKind?: "stdio" | "websocket";
  reason?: string;
  reasonCode?: "provider_not_ready";
}

export interface SparkSessionWorkspaceRuntimeIdentity {
  generation: number;
  identity: string;
  processId?: number;
  workspaceKey: string;
}

export interface ISparkSessionService {
  initializeWorkspace(params: SparkSessionWorkspaceTarget): Promise<SparkSessionInitializeResult>;
  getWorkspaceRuntimeIdentity(
    params: SparkSessionWorkspaceTarget,
  ): Promise<SparkSessionWorkspaceRuntimeIdentity>;
  readWorkspacePresentation(
    params: SparkSessionReadWorkspacePresentationParams,
  ): Promise<SparkWorkspacePresentation>;
  createSession(params: SparkSessionCreateParams): Promise<SparkSessionStateSnapshot>;
  resumeSession(params: SparkSessionResumeParams): Promise<SparkSessionStateSnapshot>;
  listSessions(params: SparkSessionListParams): Promise<SparkSessionInfo[]>;
  readSession(params: SparkSessionReadParams): Promise<SparkSessionStateSnapshot>;
  readSessionMessages(params: SparkSessionMessagesParams): Promise<SparkMessageWithParts[]>;
  readSessionEvents(params: SparkSessionEventsParams): Promise<SparkSessionEvent[]>;
  promoteDeferredDraftSession(params: SparkTaskTarget): Promise<void>;
  closeSession(params: SparkTaskTarget): Promise<void>;
  closeDeferredDraftSession(params: SparkTaskTarget): Promise<boolean>;
  setModel(params: SparkSessionSetModelParams): Promise<SparkSessionStateSnapshot>;
  setThoughtLevel(params: SparkSessionSetThoughtLevelParams): Promise<SparkSessionStateSnapshot>;
  setMode(params: SparkSessionSetModeParams): Promise<SparkSessionStateSnapshot>;
  /** v128: staged AI comments for the review card (empty when the root is not watched). */
  listStagedAiComments(
    params: SparkSessionListStagedAiCommentsParams,
  ): Promise<SparkSessionStagedAiComment[]>;
  /** v128: Chasin's explicit per-comment decision; approve is the only path that sends. */
  resolveStagedAiComment(
    params: SparkSessionResolveStagedAiCommentParams,
  ): Promise<SparkSessionResolveStagedAiCommentResult>;
  respondProviderRuntimeHeaders(
    params: SparkSessionRespondProviderRuntimeHeadersParams,
  ): Promise<void>;
  // M5 delete wave 2: onDynamicSessionEvent (the renderer subscription surface of the old session/subscribe vocabulary)
  // has been deleted -- the v4 UI goes through the agentService conversation/sessions-index frame channel,
  // and this method has no callers left on the renderer side (grep packages/ui packages/desktop yields zero).
}

export const ISparkSessionService = createServiceDescriptor<ISparkSessionService>(
  ServiceChannels.SparkSession,
);
