import { isAuxiliarySessionKind } from "@spark/shared";
import { resolveWorkspaceKey } from "@spark/shared";
import type { SubagentIndexRepair } from "#src/task-facts/contract.js";

const IDENTITY_QUERY_BATCH_SIZE = 64;

/** Old versions once wrote cold-recovery children into the main list; only clean derived indexes confirmed by authoritative identity, and do not delete the Agent transcript. */
export async function repairSubagentTaskIndex(params: SubagentIndexRepair): Promise<void> {
  const { target, taskIndexRepo, agentService, isCurrent } = params;
  // Old indexes may keep an old provider label; whether something is a child is decided only by the authoritative identity returned by the CLI.
  const rows = await taskIndexRepo.listTaskMetas(target);
  const ids = rows
    .filter((row) => !params.visibleSessionIds.has(row.taskId))
    .map((row) => row.taskId);
  for (let offset = 0; offset < ids.length; offset += IDENTITY_QUERY_BATCH_SIZE) {
    if (!isCurrent()) return;
    const batch = ids.slice(offset, offset + IDENTITY_QUERY_BATCH_SIZE);
    const sessions = await agentService.listSessions({
      ...target,
      sessionIds: batch,
      runtimePolicy: "existing-only",
    });
    // An old Agent that does not support the parameter fails directly; a missing record, a cross-identity result and an expired subscription must not be inferred as deletable.
    for (const session of sessions) {
      if (!isCurrent()) return;
      if (
        !isAuxiliarySessionKind(session.sessionKind) ||
        !batch.includes(session.sessionId) ||
        resolveWorkspaceKey(session.workspace) !== resolveWorkspaceKey(target)
      )
        continue;
      await taskIndexRepo.removeSubagentIndexRow({
        ...target,
        taskId: session.sessionId,
      });
      if (isCurrent()) params.onRemoved();
    }
  }
}
