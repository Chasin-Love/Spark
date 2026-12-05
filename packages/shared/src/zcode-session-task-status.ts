// ── Old protocol compatibility surface (transition period) ──────────────────────────────
// The remaining 1 export: deriveSparkTaskStatusFromSessionSnapshot.
// Consumers: sparkTaskServiceAdapter/sparkTaskIndexSyncer/sparkSessionProjection (the old projection stack).
import type { SparkSessionStateSnapshot } from "./zcode-protocol/index.js";
import { getSparkUserVisibleMessages } from "./zcode-session-visible-content.js";
import type { SparkTaskMeta } from "./zcode-task-types-core.js";
type SparkTaskStatus = SparkTaskMeta["status"];

function statusFromSparkSession(
  status: SparkSessionStateSnapshot["session"]["status"],
): SparkTaskStatus {
  if (status === "running" || status === "waiting" || status === "paused") {
    return "running";
  }
  if (status === "error") return "error";
  if (status === "completed") return "completed";
  return undefined;
}

function hasBlockingActiveSnapshotRuntime(snapshot: SparkSessionStateSnapshot): boolean {
  if (snapshot.runtime.activeTurnId || snapshot.runtime.activeTurnKind) {
    return true;
  }
  // projection.currentTurnId is the turn boundary of the last projection and is kept after completion;
  // only runtime active fields, permissions or tool calls can prove that a real blocking runtime state still exists.
  if ((snapshot.projection.pendingPermissions ?? []).length > 0) {
    return true;
  }
  return (snapshot.projection.activeToolCalls ?? []).some(
    (toolCall) => toolCall.status === "pending" || toolCall.status === "running",
  );
}

function hasActiveSnapshotRuntime(snapshot: SparkSessionStateSnapshot): boolean {
  return hasBlockingActiveSnapshotRuntime(snapshot);
}

function isToolCallContinuationFinish(finish: string | undefined): boolean {
  const normalized = finish?.trim().toLowerCase().replace(/_/g, "-");
  return normalized === "tool-calls";
}

function hasCompletedVisibleAssistantTurn(snapshot: SparkSessionStateSnapshot): boolean {
  const visibleMessages = getSparkUserVisibleMessages(snapshot.messages, {
    target: snapshot.projection.target,
  });
  const latestVisibleMessage = visibleMessages.at(-1);
  if (latestVisibleMessage?.info.role !== "assistant") {
    return false;
  }
  if (isToolCallContinuationFinish(latestVisibleMessage.info.finish)) {
    return false;
  }
  return typeof latestVisibleMessage.info.time.completed === "number";
}

export function deriveSparkTaskStatusFromSessionSnapshot(
  snapshot: SparkSessionStateSnapshot,
): SparkTaskStatus {
  if (snapshot.projection.lastError) {
    return "error";
  }

  const status = statusFromSparkSession(snapshot.session.status);
  if (status === "error" || status === "completed") {
    return status;
  }
  if (hasCompletedVisibleAssistantTurn(snapshot) && !hasBlockingActiveSnapshotRuntime(snapshot)) {
    // The session/read of desktop continuous depends on the runtime projection.
    // An old projection may replay only up to the model_streaming finish and miss turn_complete, so currentTurnId
    // lingers briefly or for a long time. At that point the persisted assistant already has a completed time, which is more authoritative than the stale currentTurnId.
    return "completed";
  }
  if (hasActiveSnapshotRuntime(snapshot)) {
    return status ?? "running";
  }
  return status;
}
