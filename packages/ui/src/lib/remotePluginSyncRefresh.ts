import type { ICommandsService, ISkillsService, ISparkAgentService } from "@spark/services";
import { logger } from "@/logger.js";
import { invalidateDeferredDraftSessionForSkillChange } from "@/lib/sparkDraftSkillInvalidation.js";
import { refreshSharedSkillStoreForWorkspace } from "@/lib/skillStoreRefresh.js";
import { mergeSlashCommandsAfterCommandRefresh } from "@/settings/pluginSlashCommandRefresh.js";
import { useCommandsStore } from "@/store/commandsStore.js";
import { useMcpStore } from "@/store/mcpStore.js";
import { notifyPluginManagementChange } from "@/store/pluginManagementStoreLoading.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Re-pulls the remote workspace's commands and writes them back into commandsStore and the composer `/` panel (shared after plugin and command pushes). */
export async function refreshSlashCommandsAfterRemoteSync(params: {
  commandsService: ICommandsService;
  reason: string;
  workspacePath: string;
  workspaceIdentity: string | null;
}): Promise<void> {
  const { commandsService, reason, workspacePath, workspaceIdentity } = params;
  const workspaceIdentityParam = workspaceIdentity ?? undefined;

  try {
    const result = await commandsService.list({
      workspacePath,
      ...(workspaceIdentityParam ? { workspaceIdentity: workspaceIdentityParam } : {}),
    });

    const commandsStore = useCommandsStore.getState();
    // What is refreshed here is a project (which has no authority); when the store points at a remote "user" of the same path, that is another target and nothing is written back.
    if (
      commandsStore.workspacePath === workspacePath &&
      commandsStore.workspaceIdentity === workspaceIdentity &&
      commandsStore.authorityKey === null
    ) {
      useCommandsStore.setState({
        commands: result.commands,
        userCommands: result.userCommands,
        pluginCommands: result.pluginCommands,
        capability: result.capability,
        loadedWorkspacePath: workspacePath,
        loadedWorkspaceIdentity: workspaceIdentity,
        loadedAuthorityKey: null,
        loading: false,
        error: null,
      });
    }

    const sparkSessionStore = useSparkSessionStore.getState();
    const currentSlashCommands = sparkSessionStore.getWorkspaceState(
      workspacePath,
      workspaceIdentityParam,
    ).slashCommands;
    // The remote plugin sync entry may never have opened the command settings page, and commandsStore may not be initialized yet.
    // The composer `/` panel reads sparkSessionStore.slashCommands, so after a sync it must directly
    // pull commands from the current remote workspace and write them back into slashCommands; refreshing only the settings page store is not enough.
    sparkSessionStore.setSlashCommands(
      workspacePath,
      mergeSlashCommandsAfterCommandRefresh(currentSlashCommands, result.commands),
      workspaceIdentityParam,
    );
  } catch (error) {
    const commandsStore = useCommandsStore.getState();
    if (
      commandsStore.workspacePath === workspacePath &&
      commandsStore.workspaceIdentity === workspaceIdentity &&
      commandsStore.authorityKey === null
    ) {
      useCommandsStore.setState({
        loading: false,
        error: toMessage(error),
      });
    }
    logger.warn("[plugins] refresh slash commands after remote plugin sync failed", {
      reason,
      workspaceIdentity,
      workspacePath,
      error: toMessage(error),
    });
  }
}

/**
 * The MCP store is a global singleton tracking one current project: reload only while it is pointing at that workspace.
 * Bug cause: after a data-sync push of plugins, ensureLoadedForWorkspace was called for every opened project of that device,
 * and it switched the store to the last refreshed project, changing the MCP list of the project the user was actually looking at.
 * Fix: do not switch the current project; a workspace that is not the current project picks up the new config on the normal load when the project is switched to.
 *
 * Bug cause: after the store's directory service was bound together with its target, passing the push's source-settings service here would rebind the current
 * project to it, and that project's reads and writes would no longer go through its own service. Fix: only reread the already-bound target; pass no service.
 */
export async function reloadMcpStoreIfCurrentWorkspace(params: {
  workspacePath: string;
  workspaceIdentity?: string | null;
}): Promise<void> {
  const { currentProjectPath, currentWorkspaceIdentity } = useMcpStore.getState();
  const workspaceIdentity = params.workspaceIdentity?.trim() || undefined;
  if (
    params.workspacePath !== currentProjectPath ||
    workspaceIdentity !== currentWorkspaceIdentity
  ) {
    return;
  }
  await useMcpStore.getState().loadMcpFromUserDirectory();
}

export async function refreshWorkspacePluginCapabilitiesAfterRemoteSync(params: {
  commandsService: ICommandsService;
  reason: string;
  skillsService: ISkillsService;
  workspaceIdentity?: string | null;
  workspacePath?: string | null;
  sparkAgentService: ISparkAgentService;
}): Promise<void> {
  const workspacePath = params.workspacePath;
  if (!workspacePath) {
    return;
  }
  const workspaceIdentity = params.workspaceIdentity?.trim() || null;
  const workspaceIdentityParam = workspaceIdentity ?? undefined;
  await invalidateDeferredDraftSessionForSkillChange({
    workspacePath,
    workspaceIdentity: workspaceIdentityParam,
    reason: params.reason,
  });
  await refreshSharedSkillStoreForWorkspace({
    workspacePath,
    workspaceIdentity: workspaceIdentityParam,
    skillsService: params.skillsService,
  });
  await refreshSlashCommandsAfterRemoteSync({
    commandsService: params.commandsService,
    reason: params.reason,
    workspacePath,
    workspaceIdentity,
  });
  await reloadMcpStoreIfCurrentWorkspace({
    workspacePath,
    workspaceIdentity,
  });
  // The sync entry may not have the global settings open; notify all mounted projections by their real targets.
  notifyPluginManagementChange({
    workspacePath,
    workspaceIdentity,
    authorityKey: null,
    scope: "user",
  });
}
