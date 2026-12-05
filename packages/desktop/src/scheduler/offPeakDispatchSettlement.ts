import type { OffPeakTaskRepo } from "@spark/services/node";
import type { MainToSchedulerMessage } from "./schedulerProtocol.js";

export const OFF_PEAK_DISPATCH_RETRY_BASE_MS = 30_000;
export const OFF_PEAK_DISPATCH_RETRY_CAP_MS = 15 * 60_000;

type OffPeakDispatchResult = Extract<MainToSchedulerMessage, { type: "offpeak-dispatch-result" }>;

type OffPeakDispatchSettlementRepo = Pick<
  OffPeakTaskRepo,
  "markRunning" | "markTerminal" | "releaseClaim"
>;

export interface OffPeakDispatchSettlementDeps {
  repo: OffPeakDispatchSettlementRepo;
  retryAt: Map<string, number>;
  retryAttempts: Map<string, number>;
  now: () => number;
  log: (level: "info" | "warn" | "error", message: string) => void;
}

/**
 * Off-peak task dispatch result settlement.
 *
 * failureKind cannot be ignored: if deterministic config errors like missing model/credentials also backed off forever,
 * the task would show "waiting for compute" permanently and keep consuming server tickets. Only transient may return to queued.
 */
export async function settleOffPeakDispatchResult(
  deps: OffPeakDispatchSettlementDeps,
  msg: OffPeakDispatchResult,
): Promise<void> {
  const now = deps.now();
  if (msg.ok) {
    deps.retryAt.delete(msg.offPeakTaskId);
    deps.retryAttempts.delete(msg.offPeakTaskId);
    // The Host has written running before letting CLI lifecycle notifications through; a late ACK must not overwrite the new ticket's waiting or takeover state.
    if (msg.lifecycleManaged) return;
    const updated = await deps.repo.markRunning(msg.offPeakTaskId, {
      startedAt: now,
      ...(msg.conversationId ? { conversationId: msg.conversationId } : {}),
      ...(msg.sessionId ? { sessionId: msg.sessionId } : {}),
    });
    if (!updated) {
      await deps.repo.releaseClaim(msg.offPeakTaskId, { now });
      deps.log(
        "warn",
        `off-peak dispatch result dropped (task no longer queued) task=${msg.offPeakTaskId}`,
      );
    }
    return;
  }

  const error = msg.error ?? "dispatch failed";
  if (msg.failureKind === "permanent") {
    deps.retryAt.delete(msg.offPeakTaskId);
    deps.retryAttempts.delete(msg.offPeakTaskId);
    const failed = await deps.repo.markTerminal(msg.offPeakTaskId, {
      status: "failed",
      endedAt: now,
      failureReason: error,
      dispatchError: error,
    });
    if (!failed) {
      await deps.repo.releaseClaim(msg.offPeakTaskId, { now });
      deps.log(
        "warn",
        `off-peak permanent dispatch result dropped (task already changed) task=${msg.offPeakTaskId}`,
      );
      return;
    }
    deps.log("warn", `off-peak dispatch permanently failed task=${msg.offPeakTaskId}: ${error}`);
    return;
  }

  const attempts = (deps.retryAttempts.get(msg.offPeakTaskId) ?? 0) + 1;
  deps.retryAttempts.set(msg.offPeakTaskId, attempts);
  const backoff = Math.min(
    OFF_PEAK_DISPATCH_RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1),
    OFF_PEAK_DISPATCH_RETRY_CAP_MS,
  );
  deps.retryAt.set(msg.offPeakTaskId, now + backoff);
  await deps.repo.releaseClaim(msg.offPeakTaskId, { error, now });
  deps.log(
    "warn",
    `off-peak dispatch failed task=${msg.offPeakTaskId} attempts=${attempts} retryIn=${backoff}ms: ${error}`,
  );
}
