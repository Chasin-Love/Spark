import type {
  V4SessionDeletionParams,
  V4SessionDeletionExecuteParams,
  V4SessionDeletionPreview,
  V4SessionDeletionPreviewBatchParams,
  V4SessionDeletionPreviewBatchResult,
  V4SessionDeletionResult,
} from "@spark/shared/forge-protocol-v4";
import type { PluginUiToolResultNotification } from "@spark/shared/mcp-apps";
import type {
  ContextComposition,
  ContextCompositionChangedEvent,
  ModelRequestMetricsFact,
} from "@spark/shared/forge-protocol-v4";
import type { ForgeAgentContextCompositionParams } from "#src/forge-agent/contextCompositionClient.js";
import type {
  ForgeAgentPluginMentionItemsParams,
  ForgeAgentPluginMentionItemsResult,
} from "#src/forge-agent/pluginHostQueriesClient.js";
import type {
  BackgroundBashOutputResult,
  SessionDebugSnapshot,
  ForgeSessionContentProfile,
} from "@spark/shared";
/* eslint-disable max-lines -- Spark agent service 接口集中声明 protocol/session/workspace 方法，拆分会增加 service descriptor 迁移成本。 */
import type { RemoteConversationTelemetryEvent } from "@spark/shared/conversation-telemetry";
import type { Event, IDisposable } from "@spark/rpc";
import { ServiceChannels } from "@spark/shared";
import type { AppUsageRange, AppUsageSnapshot, ForgeTaskTokenUsageResult } from "@spark/shared";
import type { DynamicWorkflowMode } from "@spark/shared";
import type { ForgeAutomation, ForgeAutomationRun } from "@spark/shared";
import type {
  ForgeStorageStartupState,
  ForgeDeliveryKind,
  ForgeAgentMcpServer,
  ForgeBackgroundTurnAttribution,
  TraceId,
  ForgeSessionCompactResult,
  ForgeSessionGoalAction,
  ForgeSessionGoalResult,
  ForgeMessageWithParts,
  ModelSelection,
  ForgeSessionImportHistory,
  ForgePermissionRequestParams,
  AgentLaneResourceSample,
  ForgeMcpTelemetryEvent,
  ForgeMcpResourceSample,
  ForgeToolExecResource,
  ForgeProcessChildProcess,
  ForgeMcpListResult,
  WorkspaceMcpTrustDecision,
  ForgeWorkspaceMcpTrustResult,
  ForgePluginsListResult,
  ForgePluginsOverviewResult,
  ForgePluginsMarketplaceMutationResult,
  ForgePluginsInstallResult,
  ForgePluginsReferenceCatalogResult,
  ForgeSkillsReferenceCatalogResult,
  ForgeMcpReadResourceResult,
  ForgeMcpUiCallToolResult,
  ForgeMcpUiCancelCallResult,
  ForgeMcpUiReadResourceResult,
  ForgeMcpUiListResourcesResult,
  ForgeMcpUiAppToolAcceptedResult,
  ForgeMcpUiRegisterAppToolsResult,
  ForgeMcpUiUnregisterAppToolsResult,
  ForgeMcpUiListResourceTemplatesResult,
  ForgePluginsListUiSurfacesResult,
  ForgeWorkflowsDeleteResult,
  ForgeWorkflowsForRunResult,
  ForgeWorkflowsGetResult,
  ForgeWorkflowsListResult,
  ForgeWorkflowsMoveResult,
  ForgeWorkflowsRunsResult,
  ForgeWorkflowsSaveResult,
  ForgeWorkflowsUpdateMetaResult,
  ForgePluginsUninstallResult,
  ForgePluginsRestoreBuiltinResult,
  ForgePluginsConfigureResult,
  ForgePluginsDescribeResult,
  ForgePluginsValidateResult,
  ForgePluginsSetEnabledResult,
  ForgePluginsWorkspaceTrustResult,
  ForgePluginsCancelOperationResult,
  ForgePluginOperationProgressNotification,
  ForgeProviderRuntimeHeadersRequestParams,
  RequestVerificationConfig,
  ForgeProviderRuntimeHeadersCancelled,
  ForgeProviderTestModelConnectivityParams,
  ForgeProviderTestModelConnectivityResult,
  ForgeUserInputRequestParams,
  ForgeUserInputResponse,
  ForgeSessionEvent,
  ForgeSessionInfo,
  ForgeSessionMode,
  ForgeSessionPersistence,
  ForgeSessionSendResult,
  ForgeSessionRequestRuntimePreferencesParams,
  ForgeSessionRuntimePreferencesResult,
  ForgeSessionStateSnapshot,
  ForgeSessionSubagentsResult,
  ForgeStateUpdatedNotification,
  ForgeTaskClientMode,
  ForgeBrowserAmbientContext,
  ForgeWorkspacePresentation,
  ForgeWorkspaceGenerateTextResult,
  ForgeWorkspaceGenerateTextParams,
  ForgeWorkspaceHookTrustGrantResult,
  ForgeAutomationBotDeliveryTarget,
} from "@spark/shared";
import type {
  ClientHello,
  CommandAck,
  CommandEnvelope,
  CommandKey,
  CommandsQueryResult,
  ConversationTopicWireCandidate,
  ConversationTelemetryInput,
  CuaPermissionObservation,
  ConversationRowTarget,
  HelloMessage,
  SessionsIndexTopicWireCandidate,
  SessionsIndexReconcileResult,
  V4AttachmentBeginResult,
  V4AttachmentChunkResult,
  V4AttachmentCommitResult,
  V4AttachmentPreviewSourceResult,
  V4AttachmentReadResult,
  V4ConversationAttachmentReadResult,
  V4ConversationAttachmentStatResult,
  V4ConnectionFlowState,
  V4ConversationFileChangesResult,
  V4ConversationFileRewindPreviewResult,
  V4ConversationInputPredictionResult,
  V4ConversationPlansResult,
  V4ConversationWorkflowRunEventsResult,
  V4ConversationWorkflowRunArtifactDataResult,
  V4ConversationWorkflowRunArtifactReadResult,
  V4ConversationWorkflowRunArtifactsResult,
  V4ConversationWorkflowRunNodeResultResult,
  V4ConversationWorkflowRunWorkspaceResult,
  V4ConversationWorkflowRunsResult,
  V4ConversationRowsRangeResult,
  V4ConversationResyncResult,
  V4ConversationSubscribeResult,
  V4SessionsIndexSubscribeResult,
  V4WorkspaceConfigSubscribeResult,
  WorkspaceConfigTopicWireCandidate,
} from "@spark/shared/forge-protocol-v4";
import type {
  V4SessionDataMeasureResult,
  V4SessionDataParams,
  V4SessionDataPurgeResult,
  V4SessionRestoreParams,
  V4SessionRestoreResult,
} from "@spark/shared/forge-protocol-v4";
import { createServiceDescriptor } from "../descriptors.js";

export * from "./forgeAgentPluginParams.js";
export * from "./forgeAgentWorkflowParams.js";
export type { ForgeAgentContextCompositionParams } from "#src/forge-agent/contextCompositionClient.js";
export type {
  ForgeAgentPluginMentionItemsParams,
  ForgeAgentPluginMentionItemsResult,
} from "#src/forge-agent/pluginHostQueriesClient.js";
import type {
  ForgeAgentAddPluginMarketplaceParams,
  ForgeAgentAutomationIdParams,
  ForgeAgentCancelPluginOperationParams,
  ForgeAgentConfigurePluginParams,
  ForgeAgentResetPluginConfigParams,
  ForgeAgentCreateAutomationParams,
  ForgeAgentDeleteAutomationRunParams,
  ForgeAgentDescribePluginParams,
  ForgeAgentInstallPluginParams,
  ForgeAgentListMcpServerStatusesParams,
  ForgeAgentPluginViewParams,
  ForgeAgentPluginReferenceCatalogParams,
  ForgeAgentSkillReferenceCatalogParams,
  ForgeAgentReadMcpResourceParams,
  ForgeAgentReadMcpResourceForUiParams,
  ForgeAgentListMcpResourcesForUiParams,
  ForgeAgentAppToolCallForUiParams,
  ForgeAgentAppToolInstanceForUiParams,
  ForgeAgentRegisterAppToolsForUiParams,
  ForgeAgentResolveAppToolCallForUiParams,
  ForgeAgentMcpResourceSubscriptionForUiParams,
  ForgeAgentCallMcpToolForUiParams,
  ForgeAgentCancelMcpToolCallForUiParams,
  ForgeAgentResolveSuggestedPluginReferenceParams,
  ForgeAgentRemovePluginMarketplaceParams,
  ForgeAgentRestoreBuiltinPluginParams,
  ForgeAgentSetPluginEnabledParams,
  ForgeAgentSetWorkspacePluginTrustParams,
  ForgeAgentSetAutomationEnabledParams,
  ForgeAgentUninstallPluginParams,
  ForgeAgentUpdatePluginMarketplaceParams,
  ForgeAgentUpdatePluginParams,
  ForgeAgentUpdateAutomationParams,
  ForgeAgentValidatePluginParams,
  ForgeAgentWorkspaceTarget,
} from "./forgeAgentPluginParams.js";
import type {
  ForgeAgentDeleteSavedWorkflowParams,
  ForgeAgentFindSavedWorkflowForRunParams,
  ForgeAgentGetSavedWorkflowParams,
  ForgeAgentListSavedWorkflowRunsParams,
  ForgeAgentListSavedWorkflowsParams,
  ForgeAgentMoveSavedWorkflowParams,
  ForgeAgentSaveSavedWorkflowFromRunParams,
  ForgeAgentUpdateSavedWorkflowMetaParams,
} from "./forgeAgentWorkflowParams.js";

export interface ForgeAgentSessionTarget extends ForgeAgentWorkspaceTarget {
  sessionId: string;
}

export interface ForgeAgentResumeSessionParams extends ForgeAgentSessionTarget {
  additionalDirectories?: string[];
  model?: ModelSelection;
  thoughtLevel?: string;
  mcpServers?: ForgeAgentMcpServer[];
  // 冷恢复会重建 runtime，工具面隔离必须和 create 保持同一安全边界（CUA 只放行 forge-cua 工具、
  // 禁 Bash 等）。否则 resume 后模型可见工具面/执行权限会比创建时更宽。
  toolAllowlist?: string[];
  toolDenylist?: string[];
}

export interface ForgeAgentInitializeResult {
  available: boolean;
  workspaceKey: string;
  protocolName?: string;
  protocolVersion?: number;
  transportKind?: "stdio" | "websocket";
  reason?: string;
  reasonCode?: "provider_not_ready";
}

export interface ForgeAgentRunAutomationNowResult {
  status: "queued" | "duplicate";
}

export interface ForgeAgentWorkspaceRuntimeIdentity {
  generation: number;
  identity: string;
  processId?: number;
  workspaceKey: string;
}

export const SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE = "SPARK_AGENT_RUNTIME_UNAVAILABLE";

export type ForgeAgentRuntimePolicy = "start-if-needed" | "existing-only";

export interface ForgeAgentRuntimeLifecycleEvent extends ForgeAgentWorkspaceTarget {
  workspaceKey: string;
  runtimeIdentity: ForgeAgentWorkspaceRuntimeIdentity;
  state: "available" | "unavailable";
}

/**
 * runtime 进程意外退出（晚于同一进程的 unavailable，退出码已知）。只用于向用户说明原因；
 * 回合、子代理的收口由 CLI 投影在重连后给出，界面不据此改写会话状态。
 */
export interface ForgeAgentRuntimeExitedEvent extends ForgeAgentWorkspaceTarget {
  workspaceKey: string;
  runtimeIdentity: ForgeAgentWorkspaceRuntimeIdentity;
  exitCode: number | null;
  signal: string | null;
  /** `native_out_of_memory`：Windows 0xE0000008，系统可提交内存耗尽。 */
  cause?: "native_out_of_memory";
  exitedAt: number;
}

export type ForgeAgentCuaPermissionObservation = CuaPermissionObservation &
  ForgeAgentWorkspaceTarget;

export interface ForgeAgentCreateSessionParams extends ForgeAgentWorkspaceTarget {
  projectId?: string | null;
  additionalDirectories?: string[];
  sessionId?: string;
  sessionTraceId?: TraceId;
  parentSessionId?: string;
  mode?: ForgeSessionMode;
  model?: ModelSelection;
  persistence?: ForgeSessionPersistence;
  thoughtLevel?: string;
  /** automation 执行会话关闭模型二次命名，保持首条用户 query 作为稳定标题。 */
  titleGenerationEnabled?: boolean;
  mcpServers?: ForgeAgentMcpServer[];
  toolAllowlist?: string[];
  toolDenylist?: string[];
  importedHistory?: ForgeSessionImportHistory;
}

export interface ForgeAgentListSessionsParams extends ForgeAgentWorkspaceTarget {
  sessionIds?: string[];
  runtimePolicy?: ForgeAgentRuntimePolicy;
  limit?: number;
}

export interface ForgeAgentListSessionSubagentsParams extends ForgeAgentSessionTarget {
  endedCursor?: string;
  endedLimit?: number;
  /** 远程 workspace 的宿主连接身份；只用于选择现有 Host，不进入 CLI wire query。 */
  remoteSessionId?: string;
}

export interface ForgeAgentAppUsageParams {
  range: AppUsageRange;
  timeZone?: string;
}

export interface ForgeAgentTaskTokenUsageParams extends ForgeAgentSessionTarget {}

export interface ForgeAgentReadSessionParams extends ForgeAgentSessionTarget {
  deliveryKind?: ForgeDeliveryKind;
  messageLimit?: number;
  afterSeq?: number;
  /** 被动索引/观察者只能读取现有 runtime，禁止为了读快照拉起 session。 */
  runtimePolicy?: ForgeAgentRuntimePolicy;
  /** "index" 仅供 task index：返回剥离大载荷的同结构 snapshot，禁止回写 UI 状态。 */
  contentProfile?: ForgeSessionContentProfile;
}

export interface ForgeAgentReadSessionMessagesParams extends ForgeAgentSessionTarget {
  afterMessageId?: string;
  limit?: number;
  direction?: "forward" | "backward";
}

export interface ForgeAgentReadSessionEventsParams extends ForgeAgentSessionTarget {
  afterSeq?: number;
  limit?: number;
  /** App 后台状态读取只观察现有 CLI，不因 runtime 消失重启。 */
  runtimePolicy?: ForgeAgentRuntimePolicy;
}

export type ForgeAgentReadWorkspacePresentationParams = ForgeAgentWorkspaceTarget;

export interface ForgeAgentGrantWorkspaceHookTrustParams extends ForgeAgentWorkspaceTarget {
  bundleDigest: string;
  hookDeclarationDigest: string;
}

export interface ForgeAgentSendPromptParamsBase extends ForgeAgentSessionTarget {
  modelSelection?: ModelSelection;
  modelSelectionBasis?: ModelSelection;
  modelExecution?: import("@spark/shared/forge-protocol-v4").CommandPayloadMap["sendText"]["modelExecution"];
  inputId?: string;
  queryId?: string;
  messageId?: string;
  sessionTraceId?: TraceId;
  content: string;
  attachments?: Record<string, unknown>[];
  /** provider-only 的当前 IAB 状态；UI/session persistence 仍使用 content 原文。 */
  browserAmbientContext?: ForgeBrowserAmbientContext;
  clientMode?: ForgeTaskClientMode;
  expectedRevision?: number;
  expectedProviderRevision?: string;
  runtimeProviderHeaders?: Record<string, string>;
  toolDenylist?: string[];
  /** Bot 来源 turn 的稳定回推地址；只在当前 turn 内供 CronCreate 读取。 */
  botDeliveryTarget?: ForgeAutomationBotDeliveryTarget;
}

export type ForgeAgentSendPromptParams = ForgeAgentSendPromptParamsBase &
  ForgeBackgroundTurnAttribution;

export interface ForgeAgentCompactParams extends ForgeAgentSessionTarget {
  inputId?: string;
  instructions?: string;
  expectedRevision?: number;
}

export interface ForgeAgentGoalParams extends ForgeAgentSessionTarget {
  inputId?: string;
  action: ForgeSessionGoalAction;
  objective?: string;
  expectedRevision?: number;
}

export interface ForgeAgentSetModelParams extends ForgeAgentSessionTarget {
  model: ModelSelection;
  expectedRevision?: number;
  persistAsWorkspaceLastUsed?: boolean;
}

export interface ForgeAgentSetThoughtLevelParams extends ForgeAgentSessionTarget {
  thoughtLevel?: string;
  expectedRevision?: number;
  persistAsWorkspaceLastUsed?: boolean;
}

export interface ForgeAgentSetModeParams extends ForgeAgentSessionTarget {
  mode: ForgeSessionMode;
  expectedRevision?: number;
}

/** v128: one staged AI comment awaiting Chasin's in-app review. */
export interface ForgeAgentStagedAiComment {
  id: string;
  path: string;
  comment: { line: number; kind: "act" | "answer"; text: string; key: string };
  stagedAt: number;
}

export interface ForgeAgentListStagedAiCommentsParams extends ForgeAgentWorkspaceTarget {
  root: string;
}

export interface ForgeAgentResolveStagedAiCommentParams extends ForgeAgentWorkspaceTarget {
  root: string;
  id: string;
  action: "approve" | "dismiss";
}

export interface ForgeAgentResolveStagedAiCommentResult {
  outcome: "sent" | "queued" | "dismissed" | "rejected" | "unknown";
}

export interface ForgeAgentGenerateWorkspaceTextParams extends ForgeAgentWorkspaceTarget {
  selection: ForgeWorkspaceGenerateTextParams["selection"];
  prompt?: string;
  messages?: ForgeWorkspaceGenerateTextParams["messages"];
  tools?: ForgeWorkspaceGenerateTextParams["tools"];
  querySource: string;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  /**
   * 协议层 RPC 超时。thinking 模型的长请求会超过协议 client 默认的
   * 3 分钟；调用方必须把自身 deadline 透传到这里，否则默认超时先触发、
   * 还会被 onRequestTimeout 误判 stale 杀进程。
   */
  requestTimeoutMs?: number;
}

export interface ForgeAgentTestModelConnectivityParams extends ForgeAgentWorkspaceTarget {
  selection: ForgeProviderTestModelConnectivityParams["selection"];
  signal?: AbortSignal;
}

// 合并时曾混用 Agent 完整鉴权响应；UI 只能回传请求校验，账号鉴权必须由 Host 合成。
export type ProviderRuntimeHeadersUiResponse =
  | { headersApplied: true; runtimeProviderHeaders: Record<string, string>; errorMessage?: string }
  | { headersApplied: false; errorMessage?: string };

export interface ForgeAgentRespondProviderRuntimeHeadersParams extends ForgeAgentSessionTarget {
  requestId: string;
  response: ProviderRuntimeHeadersUiResponse;
}

export interface ForgeAgentSessionRuntimePreferencesRequest extends ForgeSessionRequestRuntimePreferencesParams {
  requestId: string;
}

export interface ForgeAgentRespondSessionRuntimePreferencesParams {
  requestId: string;
  resolution:
    | { status: "resolved"; preferences: ForgeSessionRuntimePreferencesResult }
    | { status: "failed"; message: string };
}

export interface ForgeAgentSessionSubscribeParams extends ForgeAgentSessionTarget {
  deliveryKind: ForgeDeliveryKind;
  afterSeq?: number;
  includeSnapshot?: boolean;
  eventCoalescing?: {
    mode: "background-summary";
    intervalMs?: number;
  };
}

// ── v4 conversation 通道（竖切）──
// host 只做转发：subscribe/unsubscribe/command 透传给 CLI v4 gateway，
// v4/conversation/frame 通知按 workspace fan-out 给 renderer。

export interface ForgeAgentConversationSubscribeParams extends ForgeAgentSessionTarget {
  retryInitialization?: string;
  /** 水位不变量：仅当客户端真持有该时刻一致状态才允许带。 */
  base?: { logEpoch: string; seq: number };
  visibility?: "foreground" | "background";
}

export interface ForgeAgentConversationUnsubscribeParams extends ForgeAgentWorkspaceTarget {
  subscriptionId: string;
  runtimePolicy?: ForgeAgentRuntimePolicy;
}

export interface ForgeAgentConversationResyncParams extends ForgeAgentWorkspaceTarget {
  subscriptionId: string;
  base: { logEpoch: string; seq: number } | null;
  forceSnapshot?: boolean;
  runtimePolicy?: ForgeAgentRuntimePolicy;
}

/** 行分页 query（rows/range）：按游标向上取一窗历史行。 */
export interface ForgeAgentConversationRowsRangeParams extends ForgeAgentSessionTarget {
  /** 取 rowId < beforeRowId 的行；缺省 = 从当前尾部向前。 */
  beforeRowId?: number;
  /** 1..rowsRangeMaxLimit（200）。 */
  limit: number;
  /**
   * 手机预加载：只读热会话。工作区 CLI 未运行、执行端不支持、会话不在内存都报
   * proto.sessionNotResident，不拉起进程、不冷恢复。
   */
  residency?: "resident-only";
}

/** 当前有效分支里的终态 ExitPlanMode 目录。 */
export type ForgeAgentConversationPlansParams = ForgeAgentSessionTarget;

/** 手机远控输入预测（ghost hint）；线格式见 docs/web-remote-control/mobile-input-prediction.md。 */
export interface ForgeAgentConversationInputPredictionParams extends ForgeAgentSessionTarget {
  /** 手机当前看到的会话 revision；参与 CLI 侧缓存键，回包据此丢弃过期结果。 */
  revision: number;
  /** 当前草稿；缺省/空 = 预测下一条输入，非空 = 续写草稿。 */
  draft?: string;
  /** 手机侧请求 id，原样回声，用于丢弃过期回包。 */
  requestId?: string;
}

/** workflow run 的事件日志分页（详情页审计面）；cursor = journal sequence。 */
export interface ForgeAgentConversationWorkflowRunEventsParams extends ForgeAgentSessionTarget {
  runId: string;
  afterSequence?: number;
  limit?: number;
}

/** dwf run 的枚举（重启后的发现查询）。 */
export interface ForgeAgentConversationWorkflowRunsParams extends ForgeAgentSessionTarget {
  limit?: number;
}

// ── dwf 用户面产物──
// ⚠ 术语：artifact = 脚本经 `artifact.*` 发布给**用户**看的产出（文件 / markdown / 预置看板），
// 不是 run 的顶层返回值（引擎内部对后者的同名叫法）。

/** 产物清单；UI 冷恢复与中枢详情的 durable 读法。 */
export interface ForgeAgentConversationWorkflowRunArtifactsParams extends ForgeAgentSessionTarget {
  runId: string;
}

/** 预置看板的取数面；cursor = journal sequence（严格大于）。 */
export interface ForgeAgentConversationWorkflowRunArtifactDataParams extends ForgeAgentSessionTarget {
  runId: string;
  artifactId: string;
  afterSequence?: number;
  limit?: number;
}

/** 内容产物的字节，一次一块（≤ 512 KiB，形状逐字照 attachmentRead）。 */
export interface ForgeAgentConversationWorkflowRunArtifactReadParams extends ForgeAgentSessionTarget {
  runId: string;
  artifactId: string;
  version: number;
  offset: number;
  limit: number;
}

// ── dwf 工作区 transcript──
/** 轻行清单：一个 run 的 files.* / git.* / world.run 行，不带正文。 */
export interface ForgeAgentConversationWorkflowRunWorkspaceParams extends ForgeAgentSessionTarget {
  runId: string;
}

/** 一个工作区节点的正文，按 maxBytes 保形有界化（缺省与上限在 CLI 网关侧）。 */
export interface ForgeAgentConversationWorkflowRunNodeResultParams extends ForgeAgentSessionTarget {
  runId: string;
  siteId: string;
  ordinal: number;
  maxBytes?: number;
}

export interface ForgeAgentBackgroundBashOutputParams extends ForgeAgentSessionTarget {
  workId: string;
}

export interface ForgeAgentConversationFileChangesParams extends ForgeAgentSessionTarget {
  target: ConversationRowTarget;
  baseRevision: number;
  baseLogEpoch: string;
}

export interface ForgeAgentConversationFileRewindPreviewParams extends ForgeAgentSessionTarget {
  target: ConversationRowTarget;
  baseRevision: number;
  baseLogEpoch: string;
}

/**
 * Host 进程内的受管 worktree 服务发送命令时设置的标记。只有带此标记的命令可以携带
 * createSession.cwd / worktreeCreation 与 forkAssistant.targetCwd；Symbol 键无法经 RPC 序列化伪造。
 */
export const HOST_WORKTREE_COMMAND: unique symbol = Symbol("forge.hostWorktreeCommand");

export interface ForgeAgentConversationCommandParams extends ForgeAgentWorkspaceTarget {
  /** 仅 Host 消费；显式 NULL 表示全局任务，不向 CLI 发送项目概念。 */
  projectId?: string | null;
  envelope: CommandEnvelope;
  /** 只有 Host 进程内的受管 worktree 服务设置（见 HOST_WORKTREE_COMMAND）。 */
  [HOST_WORKTREE_COMMAND]?: true;
  /** 仅 host 内部用于 Browser Use runtime 边界，不进入 v4 wire envelope。 */
  clientMode?: ForgeTaskClientMode;
}

export interface ForgeAgentCommandsQueryParams extends ForgeAgentWorkspaceTarget {
  clock?: true;
  commands: CommandKey[];
}

/** UI 不携带 connectionId；connection scope 以 trusted carrier 注入 wire identity。 */
export interface ForgeAgentAttachmentBeginParams extends ForgeAgentSessionTarget {
  uploadId: string;
  fileName: string;
  mime: string;
  totalBytes: number;
  totalChunks: number;
  checksum: string;
}

export interface ForgeAgentAttachmentChunkParams extends ForgeAgentSessionTarget {
  uploadId: string;
  chunkIndex: number;
  dataBase64: string;
}

export interface ForgeAgentAttachmentTerminalParams extends ForgeAgentSessionTarget {
  uploadId: string;
}

export interface ForgeAgentAttachmentReadParams extends ForgeAgentSessionTarget {
  ref: string;
  target?: ConversationRowTarget;
  attachmentIndex?: number;
  offset: number;
  limit: number;
}

export interface ForgeAgentConversationAttachmentReadParams extends ForgeAgentSessionTarget {
  ref: string;
  target: ConversationRowTarget;
  attachmentIndex: number;
  offset: number;
  limit: number;
}

export interface ForgeAgentConversationAttachmentStatParams extends ForgeAgentSessionTarget {
  ref: string;
  target: ConversationRowTarget;
  attachmentIndex: number;
}

export interface ForgeAgentAttachmentPreviewSourceParams extends ForgeAgentSessionTarget {
  ref: string;
  target?: ConversationRowTarget;
  attachmentIndex?: number;
}

/** host scope 内部 transport 控制面；connectionId 只能经 trusted carrier 注入。 */
export interface ForgeAgentConnectionFlowParams extends ForgeAgentWorkspaceTarget {
  state: V4ConnectionFlowState;
}

/** sessions-index：workspace 级列表订阅（无 sessionId 维度）。 */
export interface ForgeAgentSessionsIndexSubscribeParams extends ForgeAgentWorkspaceTarget {
  base?: { logEpoch: string; seq: number };
  visibility?: "foreground" | "background";
  /**
   * 订阅者作用域后缀：CLI 侧重订阅替换按 (connectionId, topic) 判定，
   * host 进程内多个独立消费者（renderer 侧栏 / task-index syncer）订阅同一 topic 时
   * 必须用不同 connectionId，否则互相替换对方的订阅代际。缺省共享 host 连接 id。
   */
  subscriberScope?: string;
  /**
   * task-list 等被动观察者必须使用 existing-only；runtime 不存在时返回稳定 unavailable，
   * 禁止为了建立列表订阅而启动 Agent。缺省保持显式会话入口的旧行为。
   */
  runtimePolicy?: ForgeAgentRuntimePolicy;
}

/** workspace-config：workspace 级配置目录订阅（config options + slash 目录）。 */
export interface ForgeAgentWorkspaceConfigSubscribeParams extends ForgeAgentWorkspaceTarget {
  base?: { logEpoch: string; seq: number };
  visibility?: "foreground" | "background";
  subscriberScope?: string;
  runtimePolicy?: ForgeAgentRuntimePolicy;
}

/** Host 为 App 应答方绑定的本次配置；不扩展 Agent wire 协议。 */
export type ForgeAgentProviderRuntimeHeadersRequest = ForgeProviderRuntimeHeadersRequestParams & {
  requestVerificationConfig?: RequestVerificationConfig;
};

export type ForgeAgentServiceEvent =
  | { type: "session.event"; event: ForgeSessionEvent }
  | { type: "state.updated"; notification: ForgeStateUpdatedNotification }
  | { type: "permission.request"; request: ForgePermissionRequestParams }
  | { type: "userInput.request"; request: ForgeUserInputRequestParams }
  | {
      type: "userInput.response";
      requestId: string;
      response: ForgeUserInputResponse;
    }
  | { type: "providerRuntimeHeaders.request"; request: ForgeAgentProviderRuntimeHeadersRequest }
  | { type: "snapshot"; snapshot: ForgeSessionStateSnapshot };

export interface ForgeAgentAppRuntimePreferences {
  askUserQuestionAutoResolutionEnabled: boolean;
  modelIoFullRetentionEnabled?: boolean;
  modelIoRecordingEnabled?: boolean;
  gitContextSharingEnabled?: boolean;
  pluginAutoRecommendationEnabled?: boolean;
}

export interface ForgeAgentLocalRuntimeChildProcesses {
  pid: number;
  provider: string;
  workspacePath: string;
  lane?: string;
  children: ForgeProcessChildProcess[];
}

export interface ForgeAgentStorageStartupSnapshot {
  generation: number;
  state: ForgeStorageStartupState | null;
}

export interface IForgeAgentService {
  /** 控制面不需要账号或模型，且不发送普通协议请求。 */
  prepareStorage(params: ForgeAgentWorkspaceTarget): Promise<void>;
  getStorageStartupState(
    params: ForgeAgentWorkspaceTarget,
  ): Promise<ForgeAgentStorageStartupSnapshot | null>;
  onDynamicStorageStartupState(
    params: ForgeAgentWorkspaceTarget,
  ): Event<ForgeAgentStorageStartupSnapshot>;
  initialize(params: ForgeAgentWorkspaceTarget): Promise<ForgeAgentInitializeResult>;
  /**
   * 同步 App 全局运行时偏好到所有已活动 workspace；不得为此启动空闲 Agent。
   */
  syncAppRuntimePreferences(preferences: ForgeAgentAppRuntimePreferences): Promise<void>;
  /**
   * 动态工作流用户选择变化的信号（docs/dynamic-workflow/launch.md「The user's choice」）：Host 重新计算
   * 生效模式并串行重发 workspace/updateDynamicWorkflowPolicy。有本机设置权威的 Host 以设置文件为准；
   * desktop-attached remote Host 以传入值为准（缺席 = 跟随服务端）。不得为此启动空闲 Agent。
   * Host 记下选择即返回，不等 CLI 应答；返回后重读的可用性快照已是新模式。
   */
  syncDynamicWorkflowUserMode(params: { mode?: DynamicWorkflowMode }): Promise<void>;
  getWorkspaceRuntimeIdentity(
    params: ForgeAgentWorkspaceTarget,
  ): Promise<ForgeAgentWorkspaceRuntimeIdentity>;
  createSession(params: ForgeAgentCreateSessionParams): Promise<ForgeSessionStateSnapshot>;
  resumeSession(params: ForgeAgentResumeSessionParams): Promise<ForgeSessionStateSnapshot>;
  listSessions(params: ForgeAgentListSessionsParams): Promise<ForgeSessionInfo[]>;
  listSessionSubagents(
    params: ForgeAgentListSessionSubagentsParams,
  ): Promise<ForgeSessionSubagentsResult>;
  getAppUsageStats(params: ForgeAgentAppUsageParams): Promise<AppUsageSnapshot>;
  previewSessionDeletion?(params: V4SessionDeletionParams): Promise<V4SessionDeletionPreview>;
  /** 批量预检：按 workspace 分组，每组整批一次 CLI 扫描；结果按 items 顺序逐项返回。 */
  previewSessionDeletions?(
    params: V4SessionDeletionPreviewBatchParams,
  ): Promise<V4SessionDeletionPreviewBatchResult>;
  executeSessionDeletion?(params: V4SessionDeletionExecuteParams): Promise<V4SessionDeletionResult>;
  /** 项目数据删除前的测量：只读，用本机已有 runtime 或管理面进程，不为某个项目拉起 Agent。 */
  measureSessionData?(params: V4SessionDataParams): Promise<V4SessionDataMeasureResult>;
  /**
   * 彻底删除会话与目录记忆。workspace 已有 Agent 进程时交给它（它持有会话运行态，能判断运行中
   * 并释放已加载会话）；否则交给管理面进程。只用于本机。
   */
  purgeSessionData?(
    params: V4SessionDataParams & { workspace: ForgeAgentWorkspaceTarget },
  ): Promise<V4SessionDataPurgeResult>;
  /** Spark: undo a soft delete in the CLI session store (clears the mark only). Local only. */
  restoreSessions?(
    params: V4SessionRestoreParams & { workspace: ForgeAgentWorkspaceTarget },
  ): Promise<V4SessionRestoreResult>;
  /** 该 workspace 的 CLI 是否在 runtime/capabilities 中声明 worktreeCwd（只供 Host 进程内调用）。 */
  supportsWorktreeCwd?(target: ForgeAgentWorkspaceTarget): Promise<boolean>;
  /**
   * 该 workspace 的 CLI 是否在 runtime/capabilities 中声明 extensionInputSource（只供 Host 进程内调用）。
   * 代扩展发消息前必须确认；false 时调用方报 unavailable，不去掉来源后发送
   * （apps/forge-cli/docs/design/v2/conversation-input-source.md §7）。
   */
  supportsExtensionInputSource?(target: ForgeAgentWorkspaceTarget): Promise<boolean>;
  /**
   * 该 workspace 的 CLI 是否在 runtime/capabilities 中声明 conversationQuoteComment。
   * renderer 据此决定是否提供选区“批注”入口；未实现（旧 Host / 远端）按不支持处理。
   */
  supportsConversationQuoteComment?(target: ForgeAgentWorkspaceTarget): Promise<boolean>;
  getTaskTokenUsage(params: ForgeAgentTaskTokenUsageParams): Promise<ForgeTaskTokenUsageResult>;
  readSession(params: ForgeAgentReadSessionParams): Promise<ForgeSessionStateSnapshot>;
  readSessionMessages(
    params: ForgeAgentReadSessionMessagesParams,
  ): Promise<ForgeMessageWithParts[]>;
  readSessionDebug(params: ForgeAgentSessionTarget): Promise<SessionDebugSnapshot>;
  readSessionEvents(params: ForgeAgentReadSessionEventsParams): Promise<ForgeSessionEvent[]>;
  readWorkspacePresentation(
    params: ForgeAgentReadWorkspacePresentationParams,
  ): Promise<ForgeWorkspacePresentation>;
  /** 无 task/session 的 Settings 预信任；Agent 会重新发现并校验 canonical snapshot。 */
  grantWorkspaceHookTrust(
    params: ForgeAgentGrantWorkspaceHookTrustParams,
  ): Promise<ForgeWorkspaceHookTrustGrantResult>;
  setWorkspaceMcpTrust(params: WorkspaceMcpTrustDecision): Promise<ForgeWorkspaceMcpTrustResult>;
  listMcpServerStatuses(params: ForgeAgentListMcpServerStatusesParams): Promise<ForgeMcpListResult>;
  listPlugins(params: ForgeAgentPluginViewParams): Promise<ForgePluginsListResult>;
  /**
   * Plugin 对话引用 catalog：session-scoped 只读投影。
   * 走 workspace 级 agent client（session 记录只存在于该进程），不走独立插件管理进程。
   */
  getPluginReferenceCatalog(
    params: ForgeAgentPluginReferenceCatalogParams,
  ): Promise<ForgePluginsReferenceCatalogResult>;
  /** Composer Skill 引用 catalog；带 sessionId 时读取该 runtime 的冻结快照。 */
  getSkillReferenceCatalog(
    params: ForgeAgentSkillReferenceCatalogParams,
  ): Promise<ForgeSkillsReferenceCatalogResult>;
  /** 插件 UI：读取插件 MCP 的 `ui://` 资源；走 session 所在 workspace agent 进程。 */
  openMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPrepareSandboxParams & {
      accountContext?: string;
    },
  ): Promise<import("@spark/shared/mcp-apps").McpAppInstance>;
  validateMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPluginScope,
  ): Promise<void>;
  recycleMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPluginScope,
  ): Promise<boolean>;
  closeMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPluginScope,
  ): Promise<void>;
  readMcpResource(params: ForgeAgentReadMcpResourceParams): Promise<ForgeMcpReadResourceResult>;
  /** 插件 UI：UI 发起的工具调用；复用既有权限审批，不产生 transcript row。 */
  sampleMcpApp(
    params: import("../plugin-ui-bridge/samplingContract.js").PluginUiSamplingParams,
  ): Promise<import("@spark/shared/mcp-apps").McpAppsSamplingResult>;
  cancelMcpAppSampling(
    params: import("../plugin-ui-bridge/samplingContract.js").PluginUiCancelSamplingParams,
  ): Promise<{ cancelled: boolean }>;
  callMcpToolForUi(params: ForgeAgentCallMcpToolForUiParams): Promise<ForgeMcpUiCallToolResult>;
  /** 插件 UI 取消带 callId 的进行中 UI 工具调用；agent 侧 abort 到 MCP client。 */
  cancelMcpToolCallForUi(
    params: ForgeAgentCancelMcpToolCallForUiParams,
  ): Promise<ForgeMcpUiCancelCallResult>;
  /** 插件 UI 页面发起的 `resources/read`，agent 侧限同插件服务器、8 MiB、mimeType 白名单。 */
  readMcpResourceForUi(
    params: ForgeAgentReadMcpResourceForUiParams,
  ): Promise<ForgeMcpUiReadResourceResult>;
  /** 插件 UI 页面发起的 resources/list、resources/templates/list、subscribe、unsubscribe 代理。 */
  listMcpResourcesForUi(
    params: ForgeAgentListMcpResourcesForUiParams,
  ): Promise<ForgeMcpUiListResourcesResult>;
  listMcpResourceTemplatesForUi(
    params: ForgeAgentListMcpResourcesForUiParams,
  ): Promise<ForgeMcpUiListResourceTemplatesResult>;
  subscribeMcpResourceForUi(params: ForgeAgentMcpResourceSubscriptionForUiParams): Promise<void>;
  unsubscribeMcpResourceForUi(params: ForgeAgentMcpResourceSubscriptionForUiParams): Promise<void>;
  /** App-Provided Tools：页面工具登记 / 注销与模型调用的认领 / 回传（信箱投递走 v4 live 增量）。 */
  registerAppToolsForUi(
    params: ForgeAgentRegisterAppToolsForUiParams,
  ): Promise<ForgeMcpUiRegisterAppToolsResult>;
  unregisterAppToolsForUi(
    params: ForgeAgentAppToolInstanceForUiParams,
  ): Promise<ForgeMcpUiUnregisterAppToolsResult>;
  claimAppToolCallForUi(
    params: ForgeAgentAppToolCallForUiParams,
  ): Promise<ForgeMcpUiAppToolAcceptedResult>;
  resolveAppToolCallForUi(
    params: ForgeAgentResolveAppToolCallForUiParams,
  ): Promise<ForgeMcpUiAppToolAcceptedResult>;
  /** 插件 UI 工作区级面板入口（已启用插件清单 `ui.surfaces[]`）。 */
  listPluginUiSurfaces(
    params: ForgeAgentWorkspaceTarget,
  ): Promise<ForgePluginsListUiSurfacesResult>;
  // 已保存工作流的 GUI 中枢：workspace 级、无会话，每次调用现扫 `<cwd>/.spark/workflows/`。
  // 全局档传 `scope: "global"`：带 workspace 就用它当载体，不带则由 services 层自选本机载体运行时。
  listSavedWorkflows(params: ForgeAgentListSavedWorkflowsParams): Promise<ForgeWorkflowsListResult>;
  getSavedWorkflow(params: ForgeAgentGetSavedWorkflowParams): Promise<ForgeWorkflowsGetResult>;
  updateSavedWorkflowMeta(
    params: ForgeAgentUpdateSavedWorkflowMetaParams,
  ): Promise<ForgeWorkflowsUpdateMetaResult>;
  deleteSavedWorkflow(
    params: ForgeAgentDeleteSavedWorkflowParams,
  ): Promise<ForgeWorkflowsDeleteResult>;
  listSavedWorkflowRuns(
    params: ForgeAgentListSavedWorkflowRunsParams,
  ): Promise<ForgeWorkflowsRunsResult>;
  // 在项目档 / 全局档之间移动同名文件：
  // `workspace` 是载体（移到项目传目标项目、移到全局传源项目），`to` 是落点档；不覆盖已存在的目标。
  moveSavedWorkflow(params: ForgeAgentMoveSavedWorkflowParams): Promise<ForgeWorkflowsMoveResult>;
  // 完成卡的「直接保存」（docs/dynamic-workflow/transcript-and-notifications.md）：按 runId 从
  // journal 取这次 run 实际跑过的脚本落盘，不经模型回合。两者都必带 workspace（journal 在那里）。
  saveSavedWorkflowFromRun(
    params: ForgeAgentSaveSavedWorkflowFromRunParams,
  ): Promise<ForgeWorkflowsSaveResult>;
  /** 这次 run 对应哪个已保存工作流（推导，不记忆）；顺带回 run 的实参供「再次运行」预填。 */
  findSavedWorkflowForRun(
    params: ForgeAgentFindSavedWorkflowForRunParams,
  ): Promise<ForgeWorkflowsForRunResult>;
  resolveSuggestedPluginReference(
    params: ForgeAgentResolveSuggestedPluginReferenceParams,
  ): Promise<import("@spark/shared").ForgePluginsResolveSuggestedReferenceResult>;
  /** 推荐项 Plugin 首次本地检查缺失后的 operation-scoped 刷新进度。 */
  onDynamicPluginOperationProgress(
    operationId: string,
  ): Event<ForgePluginOperationProgressNotification>;
  getPluginsOverview(params: ForgeAgentPluginViewParams): Promise<ForgePluginsOverviewResult>;
  /**
   * 资源管理器：枚举本 Host 内全部本地 Agent 进程（含 plugin / mcp-status 泳道），
   * 并向每个存活 runtime 请求 `process/childProcesses`；单个 runtime 失败只让它的 children 为空。
   */
  collectLocalRuntimeChildProcesses(
    signal?: AbortSignal,
  ): Promise<ForgeAgentLocalRuntimeChildProcesses[]>;
  addPluginMarketplace(
    params: ForgeAgentAddPluginMarketplaceParams,
  ): Promise<ForgePluginsMarketplaceMutationResult>;
  removePluginMarketplace(
    params: ForgeAgentRemovePluginMarketplaceParams,
  ): Promise<ForgePluginsMarketplaceMutationResult>;
  updatePluginMarketplace(
    params: ForgeAgentUpdatePluginMarketplaceParams,
  ): Promise<ForgePluginsMarketplaceMutationResult>;
  installPlugin(params: ForgeAgentInstallPluginParams): Promise<ForgePluginsInstallResult>;
  cancelPluginOperation(
    params: ForgeAgentCancelPluginOperationParams,
  ): Promise<ForgePluginsCancelOperationResult>;
  uninstallPlugin(params: ForgeAgentUninstallPluginParams): Promise<ForgePluginsUninstallResult>;
  updatePlugin(params: ForgeAgentUpdatePluginParams): Promise<ForgePluginsInstallResult>;
  restoreBuiltinPlugin(
    params: ForgeAgentRestoreBuiltinPluginParams,
  ): Promise<ForgePluginsRestoreBuiltinResult>;
  configurePlugin(params: ForgeAgentConfigurePluginParams): Promise<ForgePluginsConfigureResult>;
  resetPluginConfig(
    params: ForgeAgentResetPluginConfigParams,
  ): Promise<ForgePluginsConfigureResult>;
  validatePlugin(params: ForgeAgentValidatePluginParams): Promise<ForgePluginsValidateResult>;
  describePlugin(params: ForgeAgentDescribePluginParams): Promise<ForgePluginsDescribeResult>;
  setPluginEnabled(params: ForgeAgentSetPluginEnabledParams): Promise<ForgePluginsSetEnabledResult>;
  setWorkspacePluginTrust(
    params: ForgeAgentSetWorkspacePluginTrustParams,
  ): Promise<ForgePluginsWorkspaceTrustResult>;
  // ---- 定时任务(automation)管理 ----
  listAutomations(params: ForgeAgentWorkspaceTarget): Promise<ForgeAutomation[]>;
  listAllAutomations(): Promise<ForgeAutomation[]>;
  createAutomation(params: ForgeAgentCreateAutomationParams): Promise<ForgeAutomation>;
  updateAutomation(params: ForgeAgentUpdateAutomationParams): Promise<ForgeAutomation | null>;
  deleteAutomation(params: ForgeAgentAutomationIdParams): Promise<void>;
  setAutomationEnabled(params: ForgeAgentSetAutomationEnabledParams): Promise<void>;
  restartAutomation(params: ForgeAgentAutomationIdParams): Promise<void>;
  runAutomationNow(params: ForgeAgentAutomationIdParams): Promise<ForgeAgentRunAutomationNowResult>;
  listAutomationRuns(params: ForgeAgentAutomationIdParams): Promise<ForgeAutomationRun[]>;
  deleteAutomationRun(params: ForgeAgentDeleteAutomationRunParams): Promise<void>;
  generateWorkspaceText(
    params: ForgeAgentGenerateWorkspaceTextParams,
  ): Promise<ForgeWorkspaceGenerateTextResult>;
  testModelConnectivity(
    params: ForgeAgentTestModelConnectivityParams,
  ): Promise<ForgeProviderTestModelConnectivityResult>;
  /**
   * @deprecated：send 主路径已收敛 v4 sendText 命令。仅剩两个消费点——
   * adapter 带附件输入回退（待附件命令面落地后移除）与 forgeSessionService
   * pass-through；新代码禁止回用。
   */
  sendPrompt(params: ForgeAgentSendPromptParams): Promise<ForgeSessionSendResult>;
  compactSession(params: ForgeAgentCompactParams): Promise<ForgeSessionCompactResult>;
  goalSession(params: ForgeAgentGoalParams): Promise<ForgeSessionGoalResult>;
  closeSession(
    params: ForgeAgentSessionTarget & { expectedPersistence?: "deferred" | "immediate" },
  ): Promise<boolean>;
  /**
   * 卸载 cwd 位于 directory 内的全部驻留会话（session/releaseUnderDirectory，docs/git/worktree.md §8.3）。
   * 会话选择与忙闲由 CLI 判断，任一会话忙时全部不卸载。只使用已存在的进程；没有进程时没有驻留会话。
   */
  releaseSessionsUnderDirectory?(
    params: ForgeAgentWorkspaceTarget & { directory: string },
  ): Promise<{ released: string[]; busy: string[] }>;
  /**
   * 按 commandId 查询 CLI 对一条命令的裁决（commands/query）；Host 内部用于确认失败的会话命令
   * 是否实际执行（docs/git/worktree.md §3.5）。CLI 没有记录时返回 "unknown"。
   */
  queryCommandResult?(
    params: ForgeAgentWorkspaceTarget & { key: CommandKey },
  ): Promise<CommandAck | "unknown">;
  setModel(params: ForgeAgentSetModelParams): Promise<ForgeSessionStateSnapshot>;
  setThoughtLevel(params: ForgeAgentSetThoughtLevelParams): Promise<ForgeSessionStateSnapshot>;
  setMode(params: ForgeAgentSetModeParams): Promise<ForgeSessionStateSnapshot>;
  /** v128: staged AI comments for the in-app review card (empty when the root is not watched). */
  listStagedAiComments(
    params: ForgeAgentListStagedAiCommentsParams,
  ): Promise<ForgeAgentStagedAiComment[]>;
  /** v128: Chasin's explicit per-comment decision; approve is the only path that sends. */
  resolveStagedAiComment(
    params: ForgeAgentResolveStagedAiCommentParams,
  ): Promise<ForgeAgentResolveStagedAiCommentResult>;
  respondProviderRuntimeHeaders(
    params: ForgeAgentRespondProviderRuntimeHeadersParams,
  ): Promise<void>;
  respondSessionRuntimePreferences(
    params: ForgeAgentRespondSessionRuntimePreferencesParams,
  ): Promise<void>;
  /**
   * v4 UI 的 Start Plan runtime-auth bridge 只需要本地 pending request 事件，
   * 不能为此额外打开旧 `session/subscribe`，否则会把旧 replay/continuous 读路径
   * 重新带回 v4 pane。
   */
  onDynamicProviderRuntimeHeadersRequest(
    params: ForgeAgentSessionTarget,
  ): Event<ForgeAgentProviderRuntimeHeadersRequest>;
  /**
   * Start Plan runtime headers 的 workspace 级订阅入口（生产应答方使用）。
   * Bug 原因（2026-08-16 web 远控卡死）：session 级入口只随桌面 pane 挂载订阅，
   * web 远控新建会话在桌面没有 pane、web 端无应答方，请求校验请求滞留 pending，
   * 任务永久「工作中」。桌面窗口用本入口为每个打开的 workspace tab 维持常驻应答方；
   * 订阅时先注册 live listener 再按 workspaceKey 前缀补投 pending，与 session 级同语义。
   */
  onDynamicWorkspaceProviderRuntimeHeadersRequest(
    params: ForgeAgentWorkspaceTarget,
  ): Event<ForgeAgentProviderRuntimeHeadersRequest>;
  /** 只投递本 workspace 的校验取消，不属于 conversation stream。 */
  onDynamicWorkspaceProviderRuntimeHeadersCancelled(
    params: ForgeAgentWorkspaceTarget,
  ): Event<ForgeProviderRuntimeHeadersCancelled>;
  onDynamicSessionRuntimePreferencesRequest(): Event<ForgeAgentSessionRuntimePreferencesRequest>;
  /**
   * CLI 进程级资源样本，带 services 打的 lane 标签（CLI 自己不知道 lane）。
   * 使用 dynamic event 避免 RPC 服务在无人订阅时缓冲周期事件；
   * 该事件不属于 session/conversation continuous 或 replayable 状态。
   */
  onDynamicProcessResourceSample(): Event<AgentLaneResourceSample>;
  /** 插件启动超时的工作区提示；订阅时补投当前进程的降级事实。 */
  onDynamicPluginStartupDegraded(params: ForgeAgentWorkspaceTarget): Event<void>;
  /** MCP 进程生命周期与低频内存事件，仅供可信 Host relay 上报 ARMS。 */
  /** 仅 trusted Host relay 订阅；手机统计不依赖 renderer 生命周期。 */
  onDynamicRemoteConversationTelemetry(): Event<RemoteConversationTelemetryEvent>;

  onDynamicMcpTelemetry(): Event<ForgeMcpTelemetryEvent>;
  /** MCP 进程树资源事实，只供可信 Host 汇总上报。 */
  onDynamicMcpResourceSamples(): Event<ForgeMcpResourceSample[]>;
  /** Bash 完成事实，仅可信 Host 资源旁路订阅。 */
  onDynamicToolExecResource(): Event<ForgeToolExecResource>;
  /**
   * @deprecated 旧协议订阅面（session/subscribe + session/event + state.updated）。
   * task-index syncer 已迁 v4 sessions-index/workspace-config 帧；
   * 仅剩 forgeTaskServiceAdapter.onDynamicTaskEvent（replayable 读路径）消费。
   * 写路径已收敛 v4 命令面；本订阅是读路径投影源。
   */
  onDynamicSessionEvent(params: ForgeAgentSessionSubscribeParams): Event<ForgeAgentServiceEvent>;
  // ── v4 conversation 通道（竖切）──
  /** RPC attachment 建立后先读取 host 可信 hello。 */
  helloConversationV4(): Promise<HelloMessage>;
  /** hello 校验后回送 clientHello；metadata 不能覆盖 connection mode/profile。 */
  initializeConversationV4(clientHello: ClientHello): Promise<void>;
  /** 仅供 trusted host relay/facade；terminal RPC caller 必须被 connection scope 拒绝。 */
  setConnectionFlowStateV4(params: ForgeAgentConnectionFlowParams): Promise<void>;
  subscribeConversationV4(
    params: ForgeAgentConversationSubscribeParams,
  ): Promise<V4ConversationSubscribeResult>;
  resyncConversationV4(
    params: ForgeAgentConversationResyncParams,
  ): Promise<V4ConversationResyncResult>;
  unsubscribeConversationV4(params: ForgeAgentConversationUnsubscribeParams): Promise<void>;
  /** rows/range 行分页 query（loadOlder 游标向上补历史）。 */
  conversationRowsRangeV4(
    params: ForgeAgentConversationRowsRangeParams,
  ): Promise<V4ConversationRowsRangeResult>;
  conversationPlansV4(
    params: ForgeAgentConversationPlansParams,
  ): Promise<V4ConversationPlansResult>;
  /** 输入预测：只读、无状态；Host 开关关闭 / 无运行时 / 失败一律回空结果，不抛错。 */
  conversationInputPredictionV4(
    params: ForgeAgentConversationInputPredictionParams,
  ): Promise<V4ConversationInputPredictionResult>;
  /** workflow run 事件日志分页；与 plans 同族（只读、无状态、超时重发安全）。 */
  conversationWorkflowRunEventsV4(
    params: ForgeAgentConversationWorkflowRunEventsParams,
  ): Promise<V4ConversationWorkflowRunEventsResult>;
  /** workflow run 枚举；journal-backed 的重启后发现面。 */
  conversationWorkflowRunsV4(
    params: ForgeAgentConversationWorkflowRunsParams,
  ): Promise<V4ConversationWorkflowRunsResult>;
  /** workflow run 的用户面产物清单；与 plans 同族（只读、无状态、超时重发安全）。 */
  conversationWorkflowRunArtifactsV4(
    params: ForgeAgentConversationWorkflowRunArtifactsParams,
  ): Promise<V4ConversationWorkflowRunArtifactsResult>;
  /** 预置看板的条目分页；hook 以 itemCount 变化为信号增量拉取。 */
  conversationWorkflowRunArtifactDataV4(
    params: ForgeAgentConversationWorkflowRunArtifactDataParams,
  ): Promise<V4ConversationWorkflowRunArtifactDataResult>;
  /** 内容产物的字节，一次一块；授权在 CLI 侧（journal 行才是取字节的依据）。 */
  conversationWorkflowRunArtifactReadV4(
    params: ForgeAgentConversationWorkflowRunArtifactReadParams,
  ): Promise<V4ConversationWorkflowRunArtifactReadResult>;
  /** dwf 工作区 transcript 的清单。 */
  conversationWorkflowRunWorkspaceV4(
    params: ForgeAgentConversationWorkflowRunWorkspaceParams,
  ): Promise<V4ConversationWorkflowRunWorkspaceResult>;
  /** 一个工作区节点的有界正文。 */
  conversationWorkflowRunNodeResultV4(
    params: ForgeAgentConversationWorkflowRunNodeResultParams,
  ): Promise<V4ConversationWorkflowRunNodeResultResult>;
  backgroundBashOutputV4(
    params: ForgeAgentBackgroundBashOutputParams,
  ): Promise<BackgroundBashOutputResult>;
  conversationFileChangesV4(
    params: ForgeAgentConversationFileChangesParams,
  ): Promise<V4ConversationFileChangesResult>;
  conversationFileRewindPreviewV4(
    params: ForgeAgentConversationFileRewindPreviewParams,
  ): Promise<V4ConversationFileRewindPreviewResult>;
  sendConversationCommandV4(params: ForgeAgentConversationCommandParams): Promise<CommandAck>;
  queryConversationCommandsV4(params: ForgeAgentCommandsQueryParams): Promise<CommandsQueryResult>;
  attachmentBeginV4(params: ForgeAgentAttachmentBeginParams): Promise<V4AttachmentBeginResult>;
  attachmentChunkV4(params: ForgeAgentAttachmentChunkParams): Promise<V4AttachmentChunkResult>;
  attachmentCommitV4(params: ForgeAgentAttachmentTerminalParams): Promise<V4AttachmentCommitResult>;
  attachmentAbortV4(params: ForgeAgentAttachmentTerminalParams): Promise<void>;
  /** Desktop local 已发送视频 source query；远端与 Web 返回 chunked。 */
  attachmentPreviewSourceV4(
    params: ForgeAgentAttachmentPreviewSourceParams,
  ): Promise<V4AttachmentPreviewSourceResult>;
  /** 已发送 image/video 只读分块查询；connection scope 注入可信 workspace 连接。 */
  attachmentReadV4(params: ForgeAgentAttachmentReadParams): Promise<V4AttachmentReadResult>;
  /** Share 读取 userInput 附件，允许 text/plain 等非媒体类型。 */
  conversationAttachmentReadV4(
    params: ForgeAgentConversationAttachmentReadParams,
  ): Promise<V4ConversationAttachmentReadResult>;
  /** Share 选择阶段只读 userInput 附件元数据，不读取完整内容。 */
  conversationAttachmentStatV4(
    params: ForgeAgentConversationAttachmentStatParams,
  ): Promise<V4ConversationAttachmentStatResult>;
  getSessionLifecycle(
    params: ForgeAgentSessionTarget,
  ): Promise<import("@spark/shared").SessionLifecycleSnapshot | null>;
  ensureSessionReady(params: ForgeAgentSessionTarget): Promise<void>;
  stopSessionRuntime(params: ForgeAgentSessionTarget): Promise<void>;
  restartSessionRuntime(params: ForgeAgentSessionTarget): Promise<void>;
  /** 独立于可被释放的 conversation publisher 的生命周期事实。 */
  onDynamicSessionLifecycle(
    params: ForgeAgentWorkspaceTarget,
  ): Event<import("@spark/shared").SessionLifecycleSnapshot>;
  /** workspace 级下行帧流（v4/conversation/frame），renderer 侧按 topic 自行路由。 */
  onDynamicConversationFrame(
    params: ForgeAgentWorkspaceTarget,
  ): Event<ConversationTopicWireCandidate>;
  /** workspace 级 live telemetry 事实；connection facade 仅向可信 desktop-continuous 下游暴露。 */
  onDynamicLocalTtftFacts(
    params: ForgeAgentWorkspaceTarget,
  ): Event<import("@spark/shared").LocalTtftFacts>;
  onDynamicConversationTelemetryFact(
    params: ForgeAgentWorkspaceTarget,
  ): Event<ConversationTelemetryInput>;
  /**
   * context 组成（apps/forge-cli/docs/design/v2/model/context-composition.md §3.6）。
   * existing-only：工作区没有运行中的 CLI、会话不在内存、旧 CLI（method-not-found）都返回 null，不启动 CLI。
   */
  getContextComposition?(
    params: ForgeAgentContextCompositionParams,
  ): Promise<ContextComposition | null>;
  // 注意：读本插件 user 层设置（含敏感值）的 readPluginUserOptions 故意不在本接口上。本服务整个
  // ForgeAgent 频道经 RPC 暴露（桌面 Renderer；手机远控 allowlist 也含它），挂在这里就会被任意客户端调到。
  // Window Host 经 node.ts 的 getPluginUserOptionsReader(services) 在进程内取得（见 pluginHostQueriesClient.ts）。
  /**
   * 输入框 `@` 面板 `tool` target 的候选项（docs/plugins/extension-host.md §16.6）。existing-only：
   * 没有运行中的 CLI 抛 runtime-unavailable；会话不在 CLI 内存抛 -32004；其他失败的 `data.code` 是
   * `plugin_mention_*`。工具调用走会话的 MCP App 授权链，首次可能在会话里等待用户审批。
   * 旧 CLI（method-not-found）→ `{ supported: false }`。不设计取消，调用方只采用最新一次结果。
   */
  getPluginMentionItems?(
    params: ForgeAgentPluginMentionItemsParams,
  ): Promise<ForgeAgentPluginMentionItemsResult>;
  /** context 组成变更：只带修订号，live-only；收到后按需调 getContextComposition。 */
  onDynamicContextCompositionChanged?(
    target: ForgeAgentWorkspaceTarget,
  ): Event<ContextCompositionChangedEvent>;
  /**
   * 模型请求指标（docs/monitoring/conversation-telemetry-v4.md「模型请求指标」）：每个完成的请求一条，
   * 带 usage 与首内容时间；按 querySource 区分主轮与旁路。旧 CLI 不发。
   */
  onDynamicModelRequestMetrics?(target: ForgeAgentWorkspaceTarget): Event<ModelRequestMetricsFact>;
  /** Host 消费驻留 CLI 的闲时生命周期；不参与聊天快照恢复。 */
  onDynamicOffPeakLifecycle(
    params: ForgeAgentWorkspaceTarget,
  ): Event<import("@spark/shared").OffPeakLifecycleNotification>;
  controlOffPeakExecutionV4(
    params: ForgeAgentWorkspaceTarget & { control: import("@spark/shared").OffPeakControlParams },
  ): Promise<import("@spark/shared").OffPeakControlResult>;
  /** 当前窗口全部本地 live task 的 CUA 权限观察；历史、远程与 replayable 不在此事件面。 */
  onDynamicCuaPermissionObservation(): Event<ForgeAgentCuaPermissionObservation>;
  /** 本地桌面窗口创建插件页面，不依赖 conversation 订阅。 */
  onDynamicPluginUiToolResult(): Event<
    PluginUiToolResultNotification & { workspacePath: string; workspaceIdentity?: string }
  >;
  /** 只读 CLI 持久事实；不恢复会话运行实例。旧远端可以不提供此能力。 */
  reconcileSessionsIndexV4?(
    params: ForgeAgentWorkspaceTarget & { sessionIds: string[] },
  ): Promise<SessionsIndexReconcileResult>;
  // ── M5 sessions-index 通道（列表活性）──
  subscribeSessionsIndexV4(
    params: ForgeAgentSessionsIndexSubscribeParams,
  ): Promise<V4SessionsIndexSubscribeResult>;
  resyncSessionsIndexV4(
    params: ForgeAgentConversationResyncParams,
  ): Promise<V4ConversationResyncResult>;
  unsubscribeSessionsIndexV4(params: ForgeAgentConversationUnsubscribeParams): Promise<void>;
  /** workspace 级 sessions-index 下行帧流（与 conversation 同一通知，按 topic 前缀分流）。 */
  onDynamicSessionsIndexFrame(
    params: ForgeAgentWorkspaceTarget,
  ): Event<SessionsIndexTopicWireCandidate>;
  // ── workspace-config 通道（配置目录活性；task-index syncer 消费）──
  subscribeWorkspaceConfigV4(
    params: ForgeAgentWorkspaceConfigSubscribeParams,
  ): Promise<V4WorkspaceConfigSubscribeResult>;
  resyncWorkspaceConfigV4(
    params: ForgeAgentConversationResyncParams,
  ): Promise<V4ConversationResyncResult>;
  unsubscribeWorkspaceConfigV4(params: ForgeAgentConversationUnsubscribeParams): Promise<void>;
  /** workspace 级 workspace-config 下行帧流（与 conversation 同一通知，按 topic 前缀分流）。 */
  onDynamicWorkspaceConfigFrame(
    params: ForgeAgentWorkspaceTarget,
  ): Event<WorkspaceConfigTopicWireCandidate>;
  /**
   * （CLI 重连重订）：agent 进程换代通知（超时回收/崩溃后重新拉起）。
   * v4 订阅活在 CLI 进程内存，进程换代即失效；订阅方（task-index syncer 等）
   * 收到后必须对该 workspaceKey 重发 subscribe，否则帧流静默中断。
   */
  onAgentRuntimeRestarted(listener: (event: { workspaceKey: string }) => void): IDisposable;
  /**
   * Agent client 在 service 内完成登记后发布 available，当前 client 关闭后发布 unavailable。
   * 这是被动 observer attach/detach 的唯一生命周期信号，不表达用户使用租约。
   */
  onAgentRuntimeLifecycle?: (
    listener: (event: ForgeAgentRuntimeLifecycleEvent) => void,
  ) => IDisposable;
  /** 当前 runtime 进程意外退出；界面据此提示原因并提供重新连接。 */
  onAgentRuntimeExited?: (listener: (event: ForgeAgentRuntimeExitedEvent) => void) => IDisposable;
  /** 当前 desktop-local CUA turn 是否仍在执行，用于 Helper recovery 避免中途回收 Agent。 */
  hasActiveCuaOperationTurn(): boolean;
  disposeWorkspace(
    params: ForgeAgentWorkspaceTarget & { releasePreparation?: boolean },
  ): Promise<void>;
  disposeAll(): void;
}

export const IForgeAgentService = createServiceDescriptor<IForgeAgentService>(
  ServiceChannels.ForgeAgent,
);
