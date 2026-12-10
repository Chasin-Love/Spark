import type {
  ModelSelection,
  ForgeAgentMcpServer,
  ForgeAutomationScheduleRule,
  ForgeMcpListMode,
} from "@spark/shared";
import type { McpAppsAppToolCallResult, McpAppsAppToolDescriptor } from "@spark/shared/mcp-apps";

export interface ForgeAgentWorkspaceTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 远程 workspace 的运行时会话身份；只用于隔离/路由，不能替代 workspacePath。 */
  remoteSessionId?: string;
}

export interface ForgeAgentPluginMutationTarget extends ForgeAgentWorkspaceTarget {
  /** 仅 Host 观测使用；不会传给 CLI。 */
  telemetry?: {
    entry?:
      | "store_list"
      | "store_detail"
      | "side_pane_market"
      | "recommended_prompt"
      | "recommended_ui"
      | "component_settings";
    client_kind?: "desktop" | "mobile";
    trigger?: "user" | "automatic" | "dependency" | "restore" | "sync";
  };
}

export interface ForgeAgentPluginViewParams extends ForgeAgentWorkspaceTarget {
  configScope?: "user" | "workspace";
}

export interface ForgeAgentListMcpServerStatusesParams extends ForgeAgentWorkspaceTarget {
  mcpServers?: ForgeAgentMcpServer[];
  mode?: ForgeMcpListMode;
}

export interface ForgeAgentAddPluginMarketplaceParams extends ForgeAgentPluginMutationTarget {
  dryRun?: boolean;
  operationId?: string;
  source: string;
}

export interface ForgeAgentRemovePluginMarketplaceParams extends ForgeAgentPluginMutationTarget {
  marketplace: string;
}

export interface ForgeAgentUpdatePluginMarketplaceParams extends ForgeAgentPluginMutationTarget {
  marketplace?: string;
  operationId?: string;
}

export interface ForgeAgentInstallPluginParams extends ForgeAgentPluginMutationTarget {
  dryRun?: boolean;
  marketplace: string;
  operationId?: string;
  pluginName: string;
  scope?: "user" | "workspace";
}

export interface ForgeAgentCancelPluginOperationParams {
  operationId: string;
}

export interface ForgeAgentUninstallPluginParams extends ForgeAgentPluginMutationTarget {
  marketplace?: string;
  pluginId?: string;
  pluginName?: string;
  removeCache?: boolean;
}

export interface ForgeAgentUpdatePluginParams extends ForgeAgentPluginMutationTarget {
  pluginId?: string;
  marketplace?: string;
}

export interface ForgeAgentRestoreBuiltinPluginParams extends ForgeAgentPluginMutationTarget {
  pluginId: string;
}

export interface ForgeAgentConfigurePluginParams extends ForgeAgentPluginMutationTarget {
  clearOptionKeys?: string[];
  dryRun?: boolean;
  options: Record<string, unknown>;
  pluginId: string;
  scope?: "user" | "workspace";
}

export interface ForgeAgentResetPluginConfigParams extends ForgeAgentPluginMutationTarget {
  pluginId: string;
  scope?: "user" | "workspace";
}

export interface ForgeAgentValidatePluginParams extends ForgeAgentWorkspaceTarget {
  marketplace?: string;
  pluginName?: string;
  source?: string;
}

export interface ForgeAgentDescribePluginParams extends ForgeAgentWorkspaceTarget {
  marketplace: string;
  pluginName: string;
}

export interface ForgeAgentSetPluginEnabledParams extends ForgeAgentPluginMutationTarget {
  enabled: boolean;
  operationId?: string;
  pluginId: string;
  scope?: "user" | "workspace";
}

/** 信任或撤销项目 `plugins.dirs` 声明的目录插件（docs/plugins/workspace-plugin-dir-trust.md）。 */
export interface ForgeAgentSetWorkspacePluginTrustParams extends ForgeAgentWorkspaceTarget {
  pluginRoot: string;
  declarationDigest: string;
  trusted: boolean;
}

// Plugin 对话引用 catalog：
// 带 sessionId → session-owned 冻结 catalog（必须路由到持有该 session 的 workspace client）；
// 不带 → workspace 当前 catalog（新建草稿 Picker）。
export interface ForgeAgentPluginReferenceCatalogParams extends ForgeAgentWorkspaceTarget {
  sessionId?: string;
}

// Composer Skill catalog：与 Plugin 引用相同，以 sessionId 区分 workspace 当前目录和
// resident Session runtime 快照；不参与 Settings 管理目录。
export interface ForgeAgentSkillReferenceCatalogParams extends ForgeAgentWorkspaceTarget {
  sessionId?: string;
}

/** 插件 UI：UI 发起的 `ui://` 资源读取。 */
export interface ForgeAgentReadMcpResourceParams extends ForgeAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  uri: string;
}

/** 插件 UI 页面发起的 `resources/read`；参数与 readMcpResource 同形，结果受 8 MiB 与 mimeType 白名单约束。 */
export type ForgeAgentReadMcpResourceForUiParams = ForgeAgentReadMcpResourceParams;

/** 插件 UI：UI 回调本插件工具；不进审批流，归属由 agent 侧 catalog fail closed。 */
export interface ForgeAgentCallMcpToolForUiParams extends ForgeAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  toolName: string;
  arguments?: Record<string, unknown>;
  /** 宿主生成的调用 id，配合 cancelMcpToolCallForUi。 */
  callId: string;
}
/** 插件 UI 页面发起的 resources/list、resources/templates/list、subscribe、unsubscribe。 */
export interface ForgeAgentListMcpResourcesForUiParams extends ForgeAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  cursor?: string;
}
/** App-Provided Tools：实例身份 = 会话 + 沙箱作用域 + 代际。 */
export interface ForgeAgentAppToolInstanceForUiParams extends ForgeAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  scopeId: string;
  generation: number;
}
export interface ForgeAgentRegisterAppToolsForUiParams extends ForgeAgentAppToolInstanceForUiParams {
  tools: McpAppsAppToolDescriptor[];
}
export interface ForgeAgentAppToolCallForUiParams extends ForgeAgentAppToolInstanceForUiParams {
  callId: string;
}
export interface ForgeAgentResolveAppToolCallForUiParams extends ForgeAgentAppToolCallForUiParams {
  result?: McpAppsAppToolCallResult;
  error?: { message: string };
}
export interface ForgeAgentMcpResourceSubscriptionForUiParams extends ForgeAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  scopeId: string;
  generation: number;
  uri: string;
}
export interface ForgeAgentCancelMcpToolCallForUiParams extends ForgeAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  callId: string;
}
export interface ForgeAgentResolveSuggestedPluginReferenceParams extends ForgeAgentWorkspaceTarget {
  stableId: string;
  operationId: string;
  clientMode: "desktop-continuous" | "web-remote-replayable";
  deliveryKind: "desktop-continuous" | "web-remote-replayable";
}

// ---- 定时任务(automation)管理参数 ----

export interface ForgeAgentCreateAutomationParams extends ForgeAgentWorkspaceTarget {
  projectId?: string | null;
  title: string;
  cronExpr: string;
  relativeDelayMinutes?: number;
  prompt: string;
  modelSelection?: ModelSelection;
  mode?: string;
  recurring?: boolean;
  maxRuns?: number;
  endAt?: number;
  scheduleRule?: ForgeAutomationScheduleRule;
}

export interface ForgeAgentUpdateAutomationParams extends ForgeAgentWorkspaceTarget {
  automationId: string;
  title?: string;
  cronExpr?: string;
  prompt?: string;
  modelSelection?: ModelSelection | null;
  mode?: string | null;
  recurring?: boolean;
  maxRuns?: number | null;
  endAt?: number | null;
  scheduleRule?: ForgeAutomationScheduleRule | null;
  scheduleEditedByUser?: boolean;
}

export interface ForgeAgentAutomationIdParams extends ForgeAgentWorkspaceTarget {
  automationId: string;
}

export interface ForgeAgentSetAutomationEnabledParams extends ForgeAgentWorkspaceTarget {
  automationId: string;
  enabled: boolean;
}

export interface ForgeAgentDeleteAutomationRunParams extends ForgeAgentWorkspaceTarget {
  runId: string;
}
