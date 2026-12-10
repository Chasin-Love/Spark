import {
  Anchor,
  Blocks,
  Bot,
  Cable,
  LayoutDashboard,
  Terminal,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";
import type { IDataSyncCategoryService, IServiceAccessor } from "@spark/services";
import {
  PLUGIN_DATA_SYNC_MAX_ITEM_BYTES,
  SKILL_DATA_SYNC_MAX_ITEM_BYTES,
  type SourceServerWorkspaceHistoryEntry,
  type UserConfigSyncCategory,
} from "@spark/shared";
import { getWorkspaceSourceServerId } from "@/conversation-workspace-target/sourceIdentity.js";
import {
  refreshSlashCommandsAfterRemoteSync,
  refreshWorkspacePluginCapabilitiesAfterRemoteSync,
  reloadMcpStoreIfCurrentWorkspace,
} from "@/lib/remotePluginSyncRefresh.js";
import { refreshSharedSkillStoreForWorkspace } from "@/lib/skillStoreRefresh.js";
import {
  invalidateDeferredDraftSessionForRuntimeChange,
  invalidateDeferredDraftSessionForSkillChange,
} from "@/lib/sparkDraftSkillInvalidation.js";
import { refreshSubagentsStoreForRemoteWorkspaces } from "@/store/subagentsStore.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import type { DataSyncCategoryId } from "@/data-sync/contract.js";
import {
  createPluginCategoryDataSyncService,
  type DataSyncPushControl,
} from "@/data-sync/app/marketplacePluginSync.js";

export interface DataSyncAfterPushContext {
  sourceServerId: string;
  targetServices: IServiceAccessor;
  workspaceHistory?: readonly SourceServerWorkspaceHistoryEntry[];
  /** The workspace tab opened in the current window, used to refresh the runtime state of that device's projects. */
  workspaceTabs?: readonly WorkspaceTabState[];
}

/**
 * Data-sync category adapters. Adding a category takes only: a service implementing IDataSyncCategoryService → register it here → copy
 * `remoteSync.category.<id>`. Navigation order is array order (design spec: overview, model providers, sub-agents, plugins, MCP, skills, commands, hooks).
 */
export interface DataSyncCategoryAdapter {
  id: DataSyncCategoryId;
  icon: LucideIcon;
  /**
   * This side's category service. When pushing, the dialog passes control for the target side, used for per-row "Stop" (remote add / install of marketplace plugins).
   */
  getService(
    services: IServiceAccessor,
    control?: DataSyncPushControl,
  ): IDataSyncCategoryService<unknown>;
  /** The source-byte cap of a single export / import; above it, pushes run serially in batches. */
  maxBatchBytes?: number;
  /** After a push ends, refresh the runtime state that depends on this category (lists, draft sessions). */
  afterPush?(context: DataSyncAfterPushContext): Promise<void>;
}

export const DATA_SYNC_OVERVIEW_ICON = LayoutDashboard;

/** The workspace tab in the current window opened on that device. */
function tabsOnDevice(context: DataSyncAfterPushContext): WorkspaceTabState[] {
  return (context.workspaceTabs ?? []).filter(
    (tab) =>
      getWorkspaceSourceServerId(tab, { workspaceHistory: context.workspaceHistory }) ===
      context.sourceServerId,
  );
}

/** Refresh the skill list of workspaces already open on that device, and invalidate draft sessions (following the refresh logic of the old skill-sync entry). */
async function refreshSkillsAfterPush(context: DataSyncAfterPushContext): Promise<void> {
  for (const tab of tabsOnDevice(context)) {
    await invalidateDeferredDraftSessionForSkillChange({
      workspacePath: tab.workspacePath,
      workspaceIdentity: tab.workspaceIdentity,
      reason: "data-sync-skill-push",
    });
    await refreshSharedSkillStoreForWorkspace({
      workspacePath: tab.workspacePath,
      workspaceIdentity: tab.workspaceIdentity,
      skillsService: context.targetServices.skillsService,
    });
  }
}

/**
 * After a plugin push, reuse the full refresh chain of the old plugin-sync entry: refresh skills, slash commands, and MCP in turn, and send the plugin-management notification.
 */
async function refreshPluginsAfterPush(context: DataSyncAfterPushContext): Promise<void> {
  const { targetServices } = context;
  for (const tab of tabsOnDevice(context)) {
    await refreshWorkspacePluginCapabilitiesAfterRemoteSync({
      commandsService: targetServices.commandsService,
      reason: "data-sync-plugin-push",
      skillsService: targetServices.skillsService,
      workspaceIdentity: tab.workspaceIdentity,
      workspacePath: tab.workspacePath,
      sparkAgentService: targetServices.sparkAgentService,
    });
  }
}

/** The user-config sync channel (shared by sub-agents / commands / hooks) bound by category into a single category service. */
function bindUserConfigSyncCategory(
  services: IServiceAccessor,
  category: UserConfigSyncCategory,
): IDataSyncCategoryService<unknown> {
  const channel = services.userConfigSyncService;
  return {
    listSyncItems: () => channel.listSyncItems({ category }),
    getSyncContentHashes: ({ keys }) => channel.getSyncContentHashes({ category, keys }),
    checkSyncWriteAccess: () => channel.checkSyncWriteAccess({ category }),
    exportSyncItems: ({ keys }) => channel.exportSyncItems({ category, keys }),
    importSyncItems: ({ payload, items }) =>
      channel.importSyncItems({
        category,
        payload: payload as Parameters<typeof channel.importSyncItems>[0]["payload"],
        items,
      }),
  };
}

/**
 * Refresh the sub-agents in the slash (/) suggestions of projects already open on that device.
 * Root cause of the bug: the original implementation refreshed by targetServices (the source-settings service), while the suggestion cache is bucketed by project service, so not a single one got refreshed.
 * Fix: refresh one by one by each project's registered service, skipping when no service can be found (see refreshSubagentsStoreForRemoteWorkspaces).
 */
async function refreshSubagentsAfterPush(context: DataSyncAfterPushContext): Promise<void> {
  await refreshSubagentsStoreForRemoteWorkspaces(tabsOnDevice(context));
}

/** After an MCP push, refresh only the project the global MCP store currently points at (without switching the current project), see reloadMcpStoreIfCurrentWorkspace. */
async function refreshMcpAfterPush(context: DataSyncAfterPushContext): Promise<void> {
  for (const tab of tabsOnDevice(context)) {
    await reloadMcpStoreIfCurrentWorkspace({
      workspacePath: tab.workspacePath,
      workspaceIdentity: tab.workspaceIdentity,
    });
  }
}

/**
 * After a hooks push, invalidate the warmed-up sessions of projects already open on that device, going through the same entry as saving hooks on the settings page (HooksSection).
 * Fix: no post-push handling was done here originally, on the grounds that "the Agent side keeps its existing config read timing". But a session reads hooks only once at creation,
 * and a new-task page opened before the push already has a warmed-up session built, so the first message sent would not run the pushed hooks; saving on the local settings page voids the warmed-up session, so the two sides disagreed.
 */
async function refreshHooksAfterPush(context: DataSyncAfterPushContext): Promise<void> {
  for (const tab of tabsOnDevice(context)) {
    await invalidateDeferredDraftSessionForRuntimeChange({
      logScope: "hooks",
      reason: "data-sync-hook-push",
      workspacePath: tab.workspacePath,
      workspaceIdentity: tab.workspaceIdentity,
    });
  }
}

/** After a commands push, refresh the slash commands of projects already open on that device (following the command refresh after plugin sync). */
async function refreshCommandsAfterPush(context: DataSyncAfterPushContext): Promise<void> {
  for (const tab of tabsOnDevice(context)) {
    await refreshSlashCommandsAfterRemoteSync({
      commandsService: context.targetServices.commandsService,
      reason: "data-sync-command-push",
      workspacePath: tab.workspacePath,
      workspaceIdentity: tab.workspaceIdentity?.trim() || null,
    });
  }
}

export const DATA_SYNC_CATEGORIES: readonly DataSyncCategoryAdapter[] = [
  {
    id: "subagents",
    icon: Bot,
    getService: (services) => bindUserConfigSyncCategory(services, "subagents"),
    afterPush: refreshSubagentsAfterPush,
  },
  // Plugin category = inline plugins (pluginSyncService) + marketplace plugins (add / install orchestration of the plugin management service).
  {
    id: "plugins",
    icon: Blocks,
    getService: (services, control) => createPluginCategoryDataSyncService(services, control),
    maxBatchBytes: PLUGIN_DATA_SYNC_MAX_ITEM_BYTES,
    afterPush: refreshPluginsAfterPush,
  },
  {
    id: "mcp",
    icon: Cable,
    getService: (services) => services.mcpSyncService,
    afterPush: refreshMcpAfterPush,
  },
  {
    id: "skills",
    icon: WandSparkles,
    getService: (services) => services.skillSyncService,
    maxBatchBytes: SKILL_DATA_SYNC_MAX_ITEM_BYTES,
    afterPush: refreshSkillsAfterPush,
  },
  {
    id: "commands",
    icon: Terminal,
    getService: (services) => bindUserConfigSyncCategory(services, "commands"),
    afterPush: refreshCommandsAfterPush,
  },
  {
    id: "hooks",
    icon: Anchor,
    getService: (services) => bindUserConfigSyncCategory(services, "hooks"),
    afterPush: refreshHooksAfterPush,
  },
];
