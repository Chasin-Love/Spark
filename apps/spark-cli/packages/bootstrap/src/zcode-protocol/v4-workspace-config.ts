// v4 workspace-config carries only workspace presentation; model candidates and preferences are provided by the target Host
// ModelSelectionView, and a second model catalog must not be built back from live Session settings.
import { getSparkAgentModeSelectOptions, normalizeAvailableSparkMode } from "@spark/shared";
import type { SparkSessionSettingsState, SparkSlashCommand } from "@spark/shared";
import type { WorkspaceConfigState } from "@spark/shared/zcode-protocol-v4";
import { mapSessionSettings } from "./mapper.js";
import { listProtocolSlashCommands } from "./slash-commands.js";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

/** Session settings project only non-model workspace mode and slash commands. */
export function toV4WorkspaceConfigState(
  settings: SparkSessionSettingsState,
  slashCommands: readonly SparkSlashCommand[],
): WorkspaceConfigState {
  return {
    configOptions: [
      {
        id: "mode",
        name: "Mode",
        category: "mode",
        type: "select",
        currentValue: normalizeAvailableSparkMode(settings.mode.current),
        options: getSparkAgentModeSelectOptions(),
      },
    ],
    slashCommands: slashCommands.map((command) => ({
      name: command.name,
      description: command.description,
      ...(command.inputHint !== undefined ? { inputHint: command.inputHint } : {}),
      ...(command.source !== undefined ? { source: command.source } : {}),
    })),
  };
}

/**
 * The subscribe-time seed: only the live-session fast path (mapSessionSettings reads the registered app directly).
 * Deliberately no temporary app is built - a host warm-up racing to read workspace presentation with no active session would
 * create a temporary app and stall the protocol channel on MCP close (see the desktop warmUpSparkAgent comment).
 * With no registered session, return null (an empty-directory seed); the model selection catalog is provided by the Host own process Registry View,
 * and this session protocol publishes task-level config only once a live session appears.
 */
export async function buildLiveWorkspaceConfigStateV4(
  context: ZCodeProtocolAgentServerContext,
  workspaceId: string,
): Promise<WorkspaceConfigState | null> {
  const record = Array.from(context.sessions.values()).find(
    (candidate) => candidate.workspace.workspaceKey === workspaceId,
  );
  if (!record) return null;
  const settings = await mapSessionSettings(record.app);
  const slashCommands = await listProtocolSlashCommands({
    // The gray-release gate is a Host-determined workspace-level fact; catalog assembly reads the process cache.
    dynamicWorkflowEnabled: context.appRuntimePreferences.dynamicWorkflowEnabled,
    env: context.deps.env,
    logger: context.logger,
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: record.workspace.workspaceIdentity,
    remoteSessionId: record.workspace.remoteSessionId,
    workingDirectory: record.workspace.workspacePath,
  });
  return toV4WorkspaceConfigState(settings, slashCommands);
}
