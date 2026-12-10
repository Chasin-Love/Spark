import { ServiceChannels } from "@spark/shared";
import type {
  TraceId,
  ForgeAgentMcpServer,
  ForgeDeliveryKind,
  ForgeMessageWithParts,
  ModelSelection,
  ForgePermissionRequestParams,
  ForgeProviderRuntimeHeadersRequestParams,
  ForgeUserInputRequestParams,
  ForgeUserInputResponse,
  ForgeSessionInfo,
  ForgeSessionImportHistory,
  ForgeSessionEvent,
  ForgeSessionMode,
  ForgeSessionPersistence,
  ForgeSessionStateSnapshot,
  ForgeStateUpdatedNotification,
  ForgeWorkspacePresentation,
} from "@spark/shared";
import { createServiceDescriptor } from "#src/descriptors.js";
import type { ProviderRuntimeHeadersUiResponse } from "#src/forge-agent/forgeAgent.js";

export interface ForgeSessionWorkspaceTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

export type ForgeSessionReadWorkspacePresentationParams = ForgeSessionWorkspaceTarget;

export interface ForgeTaskTarget extends ForgeSessionWorkspaceTarget {
  sessionId: string;
}

export interface ForgeSessionCreateParams extends ForgeSessionWorkspaceTarget {
  /** 仅导入事务使用的预分配 ID；普通新会话继续由 Agent 分配。 */
  sessionId?: string;
  sessionTraceId?: TraceId;
  parentSessionId?: string;
  mode?: ForgeSessionMode;
  model?: ModelSelection;
  persistence?: ForgeSessionPersistence;
  thoughtLevel?: string;
  mcpServers?: ForgeAgentMcpServer[];
  importedHistory?: ForgeSessionImportHistory;
}

export interface ForgeSessionResumeParams extends ForgeTaskTarget {
  model?: ModelSelection;
  thoughtLevel?: string;
  mcpServers?: ForgeAgentMcpServer[];
  /**
   * 默认广播 resume 得到的历史快照，并让 shadow 订阅请求初始 snapshot。
   * 续聊发送前的 runtime 预恢复会关闭它，避免旧终态快照覆盖本地已开始的新输入运行态。
   */
  broadcastSnapshot?: boolean;
}

export interface ForgeSessionListParams extends ForgeSessionWorkspaceTarget {
  limit?: number;
}

export interface ForgeSessionReadParams extends ForgeTaskTarget {
  deliveryKind?: ForgeDeliveryKind;
  messageLimit?: number;
  afterSeq?: number;
}

export interface ForgeSessionMessagesParams extends ForgeTaskTarget {
  afterMessageId?: string;
  limit?: number;
}

export interface ForgeSessionEventsParams extends ForgeTaskTarget {
  afterSeq?: number;
  limit?: number;
}

export interface ForgeSessionSetModelParams extends ForgeTaskTarget {
  model: ModelSelection;
  expectedRevision?: number;
  persistAsWorkspaceLastUsed?: boolean;
}

export interface ForgeSessionSetThoughtLevelParams extends ForgeTaskTarget {
  thoughtLevel?: string;
  expectedRevision?: number;
  persistAsWorkspaceLastUsed?: boolean;
}

export interface ForgeSessionSetModeParams extends ForgeTaskTarget {
  mode: ForgeSessionMode;
  expectedRevision?: number;
}

/** v128: one staged AI comment awaiting in-app review (mirrors the host's staged entry). */
export interface ForgeSessionStagedAiComment {
  id: string;
  path: string;
  comment: { line: number; kind: "act" | "answer"; text: string; key: string };
  stagedAt: number;
}

export interface ForgeSessionListStagedAiCommentsParams extends ForgeTaskTarget {
  root: string;
}

export interface ForgeSessionResolveStagedAiCommentParams extends ForgeTaskTarget {
  root: string;
  id: string;
  action: "approve" | "dismiss";
}

export interface ForgeSessionResolveStagedAiCommentResult {
  outcome: "sent" | "queued" | "dismissed" | "rejected" | "unknown";
}

export interface ForgeSessionRespondProviderRuntimeHeadersParams extends ForgeTaskTarget {
  requestId: string;
  response: ProviderRuntimeHeadersUiResponse;
}

export interface ForgeSessionSubscribeParams extends ForgeTaskTarget {
  deliveryKind: ForgeDeliveryKind;
  afterSeq?: number;
  includeSnapshot?: boolean;
  eventCoalescing?: {
    mode: "background-summary";
    intervalMs?: number;
  };
}

export type ForgeSessionServiceEvent =
  | { type: "session.event"; event: ForgeSessionEvent }
  | { type: "state.updated"; notification: ForgeStateUpdatedNotification }
  | { type: "permission.request"; request: ForgePermissionRequestParams }
  | { type: "userInput.request"; request: ForgeUserInputRequestParams }
  | {
      type: "userInput.response";
      requestId: string;
      response: ForgeUserInputResponse;
    }
  | { type: "providerRuntimeHeaders.request"; request: ForgeProviderRuntimeHeadersRequestParams }
  | { type: "snapshot"; snapshot: ForgeSessionStateSnapshot };

export interface ForgeSessionInitializeResult {
  available: boolean;
  workspaceKey: string;
  protocolName?: string;
  protocolVersion?: number;
  transportKind?: "stdio" | "websocket";
  reason?: string;
  reasonCode?: "provider_not_ready";
}

export interface ForgeSessionWorkspaceRuntimeIdentity {
  generation: number;
  identity: string;
  processId?: number;
  workspaceKey: string;
}

export interface IForgeSessionService {
  initializeWorkspace(params: ForgeSessionWorkspaceTarget): Promise<ForgeSessionInitializeResult>;
  getWorkspaceRuntimeIdentity(
    params: ForgeSessionWorkspaceTarget,
  ): Promise<ForgeSessionWorkspaceRuntimeIdentity>;
  readWorkspacePresentation(
    params: ForgeSessionReadWorkspacePresentationParams,
  ): Promise<ForgeWorkspacePresentation>;
  createSession(params: ForgeSessionCreateParams): Promise<ForgeSessionStateSnapshot>;
  resumeSession(params: ForgeSessionResumeParams): Promise<ForgeSessionStateSnapshot>;
  listSessions(params: ForgeSessionListParams): Promise<ForgeSessionInfo[]>;
  readSession(params: ForgeSessionReadParams): Promise<ForgeSessionStateSnapshot>;
  readSessionMessages(params: ForgeSessionMessagesParams): Promise<ForgeMessageWithParts[]>;
  readSessionEvents(params: ForgeSessionEventsParams): Promise<ForgeSessionEvent[]>;
  promoteDeferredDraftSession(params: ForgeTaskTarget): Promise<void>;
  closeSession(params: ForgeTaskTarget): Promise<void>;
  closeDeferredDraftSession(params: ForgeTaskTarget): Promise<boolean>;
  setModel(params: ForgeSessionSetModelParams): Promise<ForgeSessionStateSnapshot>;
  setThoughtLevel(params: ForgeSessionSetThoughtLevelParams): Promise<ForgeSessionStateSnapshot>;
  setMode(params: ForgeSessionSetModeParams): Promise<ForgeSessionStateSnapshot>;
  /** v128: staged AI comments for the review card (empty when the root is not watched). */
  listStagedAiComments(
    params: ForgeSessionListStagedAiCommentsParams,
  ): Promise<ForgeSessionStagedAiComment[]>;
  /** v128: Chasin's explicit per-comment decision; approve is the only path that sends. */
  resolveStagedAiComment(
    params: ForgeSessionResolveStagedAiCommentParams,
  ): Promise<ForgeSessionResolveStagedAiCommentResult>;
  respondProviderRuntimeHeaders(
    params: ForgeSessionRespondProviderRuntimeHeadersParams,
  ): Promise<void>;
  // M5 删波次 2：onDynamicSessionEvent（旧 session/subscribe 词表的 renderer 订阅面）
  // 已删除——v4 UI 走 agentService 的 conversation/sessions-index 帧通道，
  // 该方法在 renderer 侧已无任何调用者（grep packages/ui packages/desktop 为零）。
}

export const IForgeSessionService = createServiceDescriptor<IForgeSessionService>(
  ServiceChannels.ForgeSession,
);
