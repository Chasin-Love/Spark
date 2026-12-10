import type { ForgeSessionStateSnapshot } from "@spark/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { repairImportedClaudeSessionSnapshot } from "#src/session/claude-native/importedClaudeHistoryRepair.js";
import type { IForgeAgentService } from "#src/forge-agent/forgeAgent.js";
import type {
  ForgeSessionReadParams,
  ForgeSessionResumeParams,
} from "#src/forge-session/forgeSession.js";

const logger = createServiceLogger("forge-session-service");

export async function repairEmptyImportedClaudeSessionSnapshot(params: {
  agentService: IForgeAgentService;
  snapshot: ForgeSessionStateSnapshot;
  target: ForgeSessionResumeParams | ForgeSessionReadParams;
}): Promise<ForgeSessionStateSnapshot> {
  const repaired = await repairImportedClaudeSessionSnapshot({
    snapshot: params.snapshot,
    target: {
      workspacePath: params.target.workspacePath,
      workspaceIdentity: params.target.workspaceIdentity,
      taskId: params.target.sessionId,
      ...("mcpServers" in params.target && params.target.mcpServers
        ? { mcpServers: params.target.mcpServers }
        : {}),
    },
    createSession: (input) => params.agentService.createSession(input),
    onRepair: (history) => {
      logger.warn(
        undefined,
        `[forge-session-service] The Claude imported session history is abnormal, backfilling from ${history.source} taskId=${params.target.sessionId}`,
      );
    },
  });
  return repaired ?? params.snapshot;
}
