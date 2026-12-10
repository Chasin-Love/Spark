import { useEffect } from "react";
import type { IFileWatcherService } from "@spark/services";
import { logger } from "@/logger.js";

const WATCH_DEBOUNCE_MS = 300;

/** workspacePath may be a Windows path; join subdirectories with its own separator, and do not mix `/` into a `\\` path. */
function savedWorkflowsDirectoryPath(workspacePath: string): string {
  const separator = workspacePath.includes("\\") && !workspacePath.includes("/") ? "\\" : "/";
  const trimmed = workspacePath.replace(/[\\/]+$/u, "");
  return `${trimmed}${separator}.spark${separator}workflows`;
}

/**
 * Directory watch: after SaveWorkflow writes to disk in a conversation, the hub updates automatically.
 * When the directory does not exist, watch fails - that is the normal case (most projects have never saved a workflow), so it is silently skipped, and made up for by switching tabs / manual
 * refresh. Non-recursive: only this level is watched (recursive fs.watch has known problems on Linux). When the service instance changes (remote reconnect), the
 * effect dependency change tears down the old watcher and rebuilds it, and the id of the old host does not leak.
 *
 * A project group passes `workspacePath` (to form `<ws>/.spark/workflows`); the global group passes `directory` (the
 * absolute directory returned by protocol list, i.e. `~/.spark/workflows`), and one of the two is enough - `directory` takes priority.
 */
export function useSavedWorkflowsDirectoryWatch({
  fileWatcherService,
  workspacePath,
  directory,
  enabled,
  refresh,
}: {
  fileWatcherService: IFileWatcherService;
  workspacePath?: string | null | undefined;
  directory?: string | null | undefined;
  enabled: boolean;
  refresh: (options: { bypassCache?: boolean }) => Promise<void>;
}): void {
  const resolvedDirectory =
    directory ?? (workspacePath ? savedWorkflowsDirectoryPath(workspacePath) : null);
  useEffect(() => {
    if (!enabled || !resolvedDirectory) return;
    let disposed = false;
    let watchId: string | null = null;
    let subscription: { dispose: () => void } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const directoryPath = resolvedDirectory;
    void fileWatcherService
      .watch({ path: directoryPath })
      .then(({ id }) => {
        if (disposed) {
          void fileWatcherService.unwatch({ id });
          return;
        }
        watchId = id;
        subscription = fileWatcherService.onDynamicChange(id)(() => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = null;
            void refresh({ bypassCache: true });
          }, WATCH_DEBOUNCE_MS);
        });
      })
      .catch((error: unknown) => {
        logger.debug("[SavedWorkflows] Failed to watch .spark/workflows (the folder may not exist yet)", {
          path: directoryPath,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      subscription?.dispose();
      if (watchId) void fileWatcherService.unwatch({ id: watchId });
    };
  }, [enabled, fileWatcherService, refresh, resolvedDirectory]);
}
