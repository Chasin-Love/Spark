import { join, resolve } from "node:path";
import { withFileLock } from "@spark/shared/node";

export interface PluginStorageLock {
  readonly root: string;
}

const activeOwners = new WeakSet<PluginStorageLock>();
const MANAGEMENT_WAIT_MS = 5 * 60_000;

export async function withPluginStorageLock<T>(
  storageRoot: string,
  operation: (lock: PluginStorageLock) => Promise<T>,
  held?: PluginStorageLock,
  signal?: AbortSignal,
): Promise<T> {
  const root = resolve(storageRoot);
  signal?.throwIfAborted();
  if (held) {
    if (held.root !== root || !activeOwners.has(held)) {
      throw new Error("Plugin mutation requires the active lock for its storage root");
    }
    return operation(held);
  }

  // The store, workspace sessions and the standalone CLI can all edit the same installation manifest at once. Atomic replacement cannot merge
  // the old snapshot; from re-checking to the cache/config commit, everything is guarded by the same Host file lock.
  return withFileLock(
    join(root, "installed_plugins.json"),
    async () => {
      signal?.throwIfAborted();
      const owner = { root };
      activeOwners.add(owner);
      try {
        return await operation(owner);
      } finally {
        activeOwners.delete(owner);
      }
    },
    { lockMaxWaitMs: MANAGEMENT_WAIT_MS },
  );
}
