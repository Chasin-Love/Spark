import type { AgentRuntimeInternal } from "../internal.js";
import { getOffPeakExecution } from "../off-peak/runtime.js";

/**
 * Register runtime-owned work that outlives the current synchronous call stack.
 *
 * The session-resident pool used to watch only the active turn and the task registry; detached Promises like title, MCP startup and
 * ledger write are in neither, and could be closed as idle while still reading and writing the runtime.
 * The counter must increase in the same synchronous slice the Promise starts, and release only in finally.
 */
export function trackResidencyBlockingWork<T>(
  this: AgentRuntimeInternal,
  work: Promise<T>,
): Promise<T> {
  this.residencyBlockingWork.add(work);
  this.residencyBlockingWorkCount = this.residencyBlockingWork.size;
  return work.finally(() => {
    this.residencyBlockingWork.delete(work);
    this.residencyBlockingWorkCount = this.residencyBlockingWork.size;
    for (const notify of this.workChanged) notify();
  });
}

/** The session-resident pool consumes only this one item; adding a sidecar no longer means editing bootstrap's guess list.*/
export function hasResidencyBlockingWork(this: AgentRuntimeInternal): boolean {
  return (
    getOffPeakExecution(this)?.lifecycle.terminal === false ||
    this.hasActiveOrQueuedTurnWork() ||
    this.hasRunningBackgroundTasks() ||
    this.residencyBlockingWorkCount > 0 ||
    (this.memoryExtractionScheduler?.hasPendingWork() ?? false) ||
    (this.memoryRecallPrefetch !== undefined && !this.memoryRecallPrefetch.settled)
  );
}
