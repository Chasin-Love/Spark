import { watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { Emitter, Event, type Event as RpcEvent } from "@spark/rpc";
import type { FileWatchEvent } from "@spark/shared";
import { createServiceLogger, type ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IFileWatcherService } from "./fileWatcher.js";
import { registerMemoryDiagnosticsProvider } from "#src/memoryDiagnostics.js";

/** Debounce time (ms): avoids frequent refreshes during batch file changes (such as git checkout) */
const DEBOUNCE_MS = 150;
const MAX_WAIT_MS = 1_000;

interface PendingChange {
  changedPaths: Set<string>;
  hasUnknownChangedPath: boolean;
  sawRename: boolean;
}

interface WatcherInstance {
  path: string;
  watcher: FSWatcher;
  changeEmitter: Emitter<FileWatchEvent>;
  /** Debounce timer */
  debounceTimer: ReturnType<typeof setTimeout> | null;
  /** Passed through only when the same debounce window contains a single explicit path, to avoid filtering out the target file's event in the same batch */
  pendingChangedPaths: Set<string>;
  hasUnknownChangedPath: boolean;
  /** Max-wait timer that guarantees eventual visibility during continuous writes */
  maxWaitTimer: ReturnType<typeof setTimeout> | null;
  /** A rename event appeared within this settle window; the identity check is deferred to settle time and done only once */
  sawRename: boolean;
  flushing: boolean;
  flushRequested: boolean;
  /** The directory identity at creation time. stat semantics (following symlinks) match the resolved target fs.watch is bound to */
  targetIdentity: { dev: number; ino: number; isDirectory: boolean };
}

export function resolveFileWatchChangedPath(
  watchedDirectoryPath: string,
  fileName: string | Buffer | null,
): string | undefined {
  if (fileName === null) {
    return undefined;
  }
  const normalizedFileName = fileName.toString().trim();
  return normalizedFileName ? resolve(watchedDirectoryPath, normalizedFileName) : undefined;
}

export function createFileWatcherService(options?: {
  logger?: ServiceLogger;
  watchFactory?: typeof watch;
  statPath?: typeof stat;
  debounceMs?: number;
  maxWaitMs?: number;
}): IFileWatcherService {
  const log = options?.logger ?? createServiceLogger("file-watcher");
  const watchFactory = options?.watchFactory ?? watch;
  const statPath = options?.statPath ?? stat;
  const debounceMs = options?.debounceMs ?? DEBOUNCE_MS;
  const maxWaitMs = options?.maxWaitMs ?? MAX_WAIT_MS;
  const watchers = new Map<string, WatcherInstance>();
  let nextId = 0;
  // Memory diagnostic counter: when a client disconnects without reclaiming the watcher
  // it only grows and never shrinks.
  const memoryDiagnostics = registerMemoryDiagnosticsProvider("fileWatcher", () => ({
    open: watchers.size,
  }));

  function cleanup(id: string): void {
    const w = watchers.get(id);
    if (!w) return;
    if (w.debounceTimer) clearTimeout(w.debounceTimer);
    if (w.maxWaitTimer) clearTimeout(w.maxWaitTimer);
    w.watcher.close();
    w.changeEmitter.dispose();
    watchers.delete(id);
  }

  function emitChange(instance: WatcherInstance, change: PendingChange): void {
    const onlyChangedPath =
      !change.hasUnknownChangedPath && change.changedPaths.size === 1
        ? change.changedPaths.values().next().value
        : undefined;
    instance.changeEmitter.fire({
      dirPath: instance.path,
      ...(onlyChangedPath ? { changedPath: onlyChangedPath } : {}),
    });
  }

  function takePendingChange(instance: WatcherInstance): PendingChange {
    const change = {
      changedPaths: instance.pendingChangedPaths,
      hasUnknownChangedPath: instance.hasUnknownChangedPath,
      sawRename: instance.sawRename,
    };
    instance.pendingChangedPaths = new Set();
    instance.hasUnknownChangedPath = false;
    instance.sawRename = false;
    return change;
  }

  function clearFlushTimers(instance: WatcherInstance): void {
    if (instance.debounceTimer) {
      clearTimeout(instance.debounceTimer);
      instance.debounceTimer = null;
    }
    if (instance.maxWaitTimer) {
      clearTimeout(instance.maxWaitTimer);
      instance.maxWaitTimer = null;
    }
  }

  function scheduleChange(id: string, instance: WatcherInstance): void {
    if (instance.debounceTimer) {
      clearTimeout(instance.debounceTimer);
    }
    instance.debounceTimer = setTimeout(() => void flushChange(id, instance), debounceMs);
    if (!instance.maxWaitTimer) {
      // Bugfix: with only a trailing debounce, continuous writes at intervals below the debounce interval would postpone the refresh forever.
      // An independent max-wait is not reset by events, ensuring subscribers are still notified periodically during long writes.
      instance.maxWaitTimer = setTimeout(() => void flushChange(id, instance), maxWaitMs);
    }
  }

  async function flushChange(id: string, instance: WatcherInstance): Promise<void> {
    clearFlushTimers(instance);
    if (instance.flushing || watchers.get(id) !== instance) {
      instance.flushRequested = true;
      return;
    }

    instance.flushing = true;
    const change = takePendingChange(instance);
    if (change.sawRename) {
      // The same batch of renames is checked only once; new events during the wait go into the next batch and are not cleaned up by the old check.
      let identityValid: boolean;
      try {
        const current = await statPath(instance.path);
        // fs.watch is bound to the resolved target, so stat must follow symlinks and compare against the directory identity at creation.
        identityValid =
          current.dev === instance.targetIdentity.dev &&
          current.ino === instance.targetIdentity.ino &&
          current.isDirectory() === instance.targetIdentity.isDirectory;
      } catch {
        identityValid = false;
      }
      if (watchers.get(id) !== instance) return;
      if (!identityValid) {
        // Bug cause: fs.watch is still bound to the moved-away inode; on invalidation, merge the events during the check,
        // emit one final refresh and close the watcher, and old directory events must not keep masquerading as events of the original path.
        log.warn(undefined, "The watched folder identity changed, sending the final event and closing the watcher", {
          path: instance.path,
        });
        emitChange(instance, {
          changedPaths: new Set(),
          hasUnknownChangedPath: true,
          sawRename: false,
        });
        cleanup(id);
        return;
      }
    }

    if (watchers.get(id) !== instance) return;
    emitChange(instance, change);
    instance.flushing = false;
    if (instance.flushRequested) {
      instance.flushRequested = false;
      void flushChange(id, instance);
    }
  }

  return {
    async watch(params: { path: string; recursive?: boolean }): Promise<{ id: string }> {
      const id = String(nextId++);
      const changeEmitter = new Emitter<FileWatchEvent>();
      const recursive = params.recursive ?? false;

      let fsWatcher: FSWatcher;
      try {
        const targetStat = await statPath(params.path);
        // Watches a single directory non-recursively by default; workspace-level signals such as Git status explicitly turn on recursive.
        fsWatcher = watchFactory(params.path, { recursive }, (eventType, fileName) => {
          const instance = watchers.get(id);
          if (!instance) return;

          const changedPath = resolveFileWatchChangedPath(instance.path, fileName);
          if (changedPath) {
            instance.pendingChangedPaths.add(changedPath);
          } else {
            instance.hasUnknownChangedPath = true;
          }

          if (eventType === "rename") {
            // SG-01: a rename only sets a flag, and the identity check is deferred to settle time and done once; enter the debounce schedule immediately,
            // avoiding first emitting an empty event that lost changedPath during the check delay.
            instance.sawRename = true;
          }
          scheduleChange(id, instance);
        });

        watchers.set(id, {
          path: params.path,
          watcher: fsWatcher,
          changeEmitter,
          debounceTimer: null,
          pendingChangedPaths: new Set(),
          hasUnknownChangedPath: false,
          maxWaitTimer: null,
          sawRename: false,
          flushing: false,
          flushRequested: false,
          targetIdentity: {
            dev: targetStat.dev,
            ino: targetStat.ino,
            isDirectory: targetStat.isDirectory(),
          },
        });
      } catch (error) {
        changeEmitter.dispose();
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Cannot watch folder '${params.path}': ${message}`);
      }

      // When the watched directory is deleted/renamed, send a final event and clean up
      fsWatcher.on("error", (error) => {
        const instance = watchers.get(id);
        if (instance) {
          log.warn(undefined, "The file watcher failed, cleaning up the watcher", {
            id,
            path: instance.path,
            error: error instanceof Error ? error.message : String(error),
          });
          instance.changeEmitter.fire({ dirPath: instance.path });
          cleanup(id);
        }
      });

      return { id };
    },

    async unwatch(params: { id: string }): Promise<void> {
      cleanup(params.id);
    },

    disposeAll(): void {
      memoryDiagnostics.dispose();
      const ids = Array.from(watchers.keys());
      for (const id of ids) {
        cleanup(id);
      }
    },

    onDynamicChange(id: string): RpcEvent<FileWatchEvent> {
      const watcher = watchers.get(id);
      if (!watcher) {
        // After watch() returns successfully and before the renderer subscribes to onDynamicChange, the underlying fs.watch
        // may still trigger cleanup due to directory deletion/rename/platform watcher errors. A stale watcher id
        // is a recoverable state and must not throw into the RPC event subscription chain and make the host process exit.
        log.warn(undefined, "Ignored an expired file watcher subscription", { id });
        return Event.None;
      }
      return watcher.changeEmitter.event;
    },
  };
}
