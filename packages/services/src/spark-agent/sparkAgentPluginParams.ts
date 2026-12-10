import type {
  ModelSelection,
  SparkAgentMcpServer,
  SparkAutomationScheduleRule,
  SparkMcpListMode,
} from "@spark/shared";
import type { McpAppsAppToolCallResult, McpAppsAppToolDescriptor } from "@spark/shared/mcp-apps";

export interface SparkAgentWorkspaceTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  /** The runtime session identity of a remote workspace; used only for isolation/routing and cannot replace workspacePath. */
  remoteSessionId?: string;
}

export interface SparkAgentPluginMutationTarget extends SparkAgentWorkspaceTarget {
  /** For Host observation only; not passed to the CLI. */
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

export interface SparkAgentPluginViewParams extends SparkAgentWorkspaceTarget {
  configScope?: "user" | "workspace";
}

export interface SparkAgentListMcpServerStatusesParams extends SparkAgentWorkspaceTarget {
  mcpServers?: SparkAgentMcpServer[];
  mode?: SparkMcpListMode;
}

export interface SparkAgentAddPluginMarketplaceParams extends SparkAgentPluginMutationTarget {
  dryRun?: boolean;
  operationId?: string;
  source: string;
}

export interface SparkAgentRemovePluginMarketplaceParams extends SparkAgentPluginMutationTarget {
  marketplace: string;
}

export interface SparkAgentUpdatePluginMarketplaceParams extends SparkAgentPluginMutationTarget {
  marketplace?: string;
  operationId?: string;
}

export interface SparkAgentInstallPluginParams extends SparkAgentPluginMutationTarget {
  dryRun?: boolean;
  marketplace: string;
  operationId?: string;
  pluginName: string;
  scope?: "user" | "workspace";
}

export interface SparkAgentCancelPluginOperationParams {
  operationId: string;
}

export interface SparkAgentUninstallPluginParams extends SparkAgentPluginMutationTarget {
  marketplace?: string;
  pluginId?: string;
  pluginName?: string;
  removeCache?: boolean;
}

export interface SparkAgentUpdatePluginParams extends SparkAgentPluginMutationTarget {
  pluginId?: string;
  marketplace?: string;
}

export interface SparkAgentRestoreBuiltinPluginParams extends SparkAgentPluginMutationTarget {
  pluginId: string;
}

export interface SparkAgentConfigurePluginParams extends SparkAgentPluginMutationTarget {
  clearOptionKeys?: string[];
  dryRun?: boolean;
  options: Record<string, unknown>;
  pluginId: string;
  scope?: "user" | "workspace";
}

export interface SparkAgentResetPluginConfigParams extends SparkAgentPluginMutationTarget {
  pluginId: string;
  scope?: "user" | "workspace";
}

export interface SparkAgentValidatePluginParams extends SparkAgentWorkspaceTarget {
  marketplace?: string;
  pluginName?: string;
  source?: string;
}

export interface SparkAgentDescribePluginParams extends SparkAgentWorkspaceTarget {
  marketplace: string;
  pluginName: string;
}

export interface SparkAgentSetPluginEnabledParams extends SparkAgentPluginMutationTarget {
  enabled: boolean;
  operationId?: string;
  pluginId: string;
  scope?: "user" | "workspace";
}

/** Trust or revoke the directory plugins declared by the project `plugins.dirs` (docs/plugins/workspace-plugin-dir-trust.md). */
export interface SparkAgentSetWorkspacePluginTrustParams extends SparkAgentWorkspaceTarget {
  pluginRoot: string;
  declarationDigest: string;
  trusted: boolean;
}

// Plugin conversation reference catalog:
// with sessionId -> session-owned frozen catalog (must route to the workspace client holding that session);
// without -> the workspace's current catalog (the new-draft Picker).
export interface SparkAgentPluginReferenceCatalogParams extends SparkAgentWorkspaceTarget {
  sessionId?: string;
}

// Composer Skill catalog: same as the Plugin reference, distinguishing by sessionId the workspace's current directory and
// the resident Session runtime snapshot; it does not take part in the Settings management directory.
export interface SparkAgentSkillReferenceCatalogParams extends SparkAgentWorkspaceTarget {
  sessionId?: string;
}

/** Plugin UI: a UI-initiated `ui://` resource read. */
export interface SparkAgentReadMcpResourceParams extends SparkAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  uri: string;
}

/** A `resources/read` initiated by a plugin UI page; params have the same shape as readMcpResource, and the result is bound by 8 MiB and the mimeType allowlist. */
export type SparkAgentReadMcpResourceForUiParams = SparkAgentReadMcpResourceParams;

/** Plugin UI: the UI calls back this plugin's tool; does not enter the approval flow, and ownership fails closed via the agent-side catalog. */
export interface SparkAgentCallMcpToolForUiParams extends SparkAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  toolName: string;
  arguments?: Record<string, unknown>;
  /** The host-generated call id, used with cancelMcpToolCallForUi. */
  callId: string;
}
/** resources/list, resources/templates/list, subscribe and unsubscribe initiated by a plugin UI page. */
export interface SparkAgentListMcpResourcesForUiParams extends SparkAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  cursor?: string;
}
/** App-Provided Tools: instance identity = session + sandbox scope + generation. */
export interface SparkAgentAppToolInstanceForUiParams extends SparkAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  scopeId: string;
  generation: number;
}
export interface SparkAgentRegisterAppToolsForUiParams extends SparkAgentAppToolInstanceForUiParams {
  tools: McpAppsAppToolDescriptor[];
}
export interface SparkAgentAppToolCallForUiParams extends SparkAgentAppToolInstanceForUiParams {
  callId: string;
}
export interface SparkAgentResolveAppToolCallForUiParams extends SparkAgentAppToolCallForUiParams {
  result?: McpAppsAppToolCallResult;
  error?: { message: string };
}
export interface SparkAgentMcpResourceSubscriptionForUiParams extends SparkAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  scopeId: string;
  generation: number;
  uri: string;
}
export interface SparkAgentCancelMcpToolCallForUiParams extends SparkAgentWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  serverName: string;
  callId: string;
}
export interface SparkAgentResolveSuggestedPluginReferenceParams extends SparkAgentWorkspaceTarget {
  stableId: string;
  operationId: string;
  clientMode: "desktop-continuous" | "web-remote-replayable";
  deliveryKind: "desktop-continuous" | "web-remote-replayable";
}

// ---- scheduled task (automation) management params ----

export interface SparkAgentCreateAutomationParams extends SparkAgentWorkspaceTarget {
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
  scheduleRule?: SparkAutomationScheduleRule;
}

export interface SparkAgentUpdateAutomationParams extends SparkAgentWorkspaceTarget {
  automationId: string;
  title?: string;
  cronExpr?: string;
  prompt?: string;
  modelSelection?: ModelSelection | null;
  mode?: string | null;
  recurring?: boolean;
  maxRuns?: number | null;
  endAt?: number | null;
  scheduleRule?: SparkAutomationScheduleRule | null;
  scheduleEditedByUser?: boolean;
}

export interface SparkAgentAutomationIdParams extends SparkAgentWorkspaceTarget {
  automationId: string;
}

export interface SparkAgentSetAutomationEnabledParams extends SparkAgentWorkspaceTarget {
  automationId: string;
  enabled: boolean;
}

export interface SparkAgentDeleteAutomationRunParams extends SparkAgentWorkspaceTarget {
  runId: string;
}
