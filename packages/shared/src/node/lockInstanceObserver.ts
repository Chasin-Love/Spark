import type { Stats } from "node:fs";

export type ObserveLockInstance = (lockPath: string, lockStat: Stats, observedAt: number) => number;

export function createLockInstanceObserver(): ObserveLockInstance {
  const observations = new Map<string, { firstObservedAt: number; identity: string }>();

  return (lockPath, lockStat, observedAt) => {
    const identity = [lockStat.dev, lockStat.ino, lockStat.birthtimeMs, lockStat.mtimeMs].join(":");
    const previous = observations.get(lockPath);
    if (previous?.identity === identity) {
      return previous.firstObservedAt;
    }

    // With two invalid timestamps, grace can only be counted from the first time the current lock instance is seen.
    // When the lock is replaced by a later writer it must be reset, and must not inherit the wait time a waiter spent on the old lock.
    observations.set(lockPath, { firstObservedAt: observedAt, identity });
    return observedAt;
  };
}
