import type { SessionResidencyFinalizationOwner } from "./contract.js";
export type { SessionResidencyFinalizationOwner } from "./contract.js";

const finalizationWaiters = new WeakMap<SessionResidencyFinalizationOwner, Set<() => void>>();

/** Wait only for the execution wind-up of the original record; the caller must close new-execution admission first. */
export function waitForSessionResidencyFinalization(
  record: SessionResidencyFinalizationOwner,
): Promise<void> {
  if (!record.residencyFinalizationCount) return Promise.resolve();
  return new Promise((resolve) => {
    let waiters = finalizationWaiters.get(record);
    if (!waiters) finalizationWaiters.set(record, (waiters = new Set()));
    waiters.add(resolve);
  });
}

/**
 * A residency lease covers only the Bootstrap detached-runner wind-up window, keeping the pool from reclaiming a record still
 * in use. Prompt-admission busy/idle authority already belongs to Core; activeAbortController is only the legacy command
 * path compatibility cancel handle and can no longer serve as the prompt scheduling lock.
 */
export function acquireSessionResidencyFinalization(
  record: SessionResidencyFinalizationOwner,
): () => void {
  record.residencyFinalizationCount = (record.residencyFinalizationCount ?? 0) + 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    record.residencyFinalizationCount = Math.max(0, (record.residencyFinalizationCount ?? 1) - 1);
    if (record.residencyFinalizationCount === 0) {
      const waiters = finalizationWaiters.get(record);
      finalizationWaiters.delete(record);
      for (const resolve of waiters ?? []) resolve();
    }
  };
}

/** Register the lease synchronously, then start the detached runner; both a synchronous throw and an async terminal state guarantee release. */
export function runWithSessionResidencyFinalization<T>(
  record: SessionResidencyFinalizationOwner,
  run: () => Promise<T>,
): Promise<T> {
  const release = acquireSessionResidencyFinalization(record);
  try {
    return run().finally(release);
  } catch (error) {
    release();
    return Promise.reject(error);
  }
}
