import type { SparkSessionStateSnapshot } from "@spark/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { repairImportedClaudeSessionSnapshot } from "#src/session/claude-native/importedClaudeHistoryRepair.js";
import type { ISparkAgentService } from "#src/spark-agent/sparkAgent.js";
import type {
  SparkSessionReadParams,
  SparkSessionResumeParams,
} from "#src/spark-session/sparkSession.js";

const logger = createServiceLogger("spark-session-service");

export async function repairEmptyImportedClaudeSessionSnapshot(params: {
  agentService: ISparkAgentService;
  snapshot: SparkSessionStateSnapshot;
  target: SparkSessionResumeParams | SparkSessionReadParams;
}): Promise<SparkSessionStateSnapshot> {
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
