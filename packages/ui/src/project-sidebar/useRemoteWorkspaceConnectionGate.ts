import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * Turns the Root's reconnectingRemoteWorkspaceKeys into an awaitable gate: it lets through once the key leaves the set.
 * The set is maintained by the reconnect helper (removed in finally) and by the Source recoverable disconnect (removed on generation change, termination or tab close);
 * here only this fact is observed, and no new state or timeout is added.
 */
export function useRemoteWorkspaceConnectionGate(pendingKeys: readonly string[]) {
  const keys = useRef(pendingKeys);
  const waiters = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    keys.current = pendingKeys;
    for (const wake of waiters.current) wake();
  }, [pendingKeys]);
  return useCallback(
    (workspaceKey: string) =>
      new Promise<void>((resolve) => {
        const wake = () => {
          if (keys.current.includes(workspaceKey)) return;
          waiters.current.delete(wake);
          resolve();
        };
        waiters.current.add(wake);
        wake();
      }),
    [],
  );
}
