/**
 * useFileWatcherService: file system watch hooks
 *
 * Adds an fs.watch subscription on top of useReaddir.
 * When directory contents change it refreshes automatically, with no manual refresh needed.
 */
import { useState, useEffect, useCallback } from "react";
import type { FileEntry } from "@spark/shared";
import type { IDisposable } from "@spark/rpc";
import { useServices } from "./useServices.js";
import { logger } from "@/logger.js";

/**
 * Directory-reading hook with file system watching
 *
 * Same interface as useReaddir, but it watches the directory automatically on mount
 * and refreshes automatically when a change event arrives. It unwatches automatically on unmount.
 */
export function useWatchedReaddir(path: string) {
  const { fileService, fileWatcherService } = useServices();
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fileService.readdir({ path });
      setEntries(result);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      setLoading(false);
    }
  }, [fileService, path]);

  // Initial read
  useEffect(() => {
    refresh();
  }, [refresh]);

  // File system watch: watch on mount, unwatch on unmount
  useEffect(() => {
    let cancelled = false;
    let watcherId: string | null = null;
    const disposables: IDisposable[] = [];

    // Keep the refresh reference in a ref, to avoid a stale event callback closure
    const refreshRef = { current: refresh };

    fileWatcherService
      .watch({ path })
      .then(({ id }) => {
        if (cancelled) {
          // The component has unmounted, so release the watcher immediately
          fileWatcherService.unwatch({ id });
          return;
        }
        watcherId = id;

        // Subscribe to change events and refresh the directory list automatically when one arrives
        const sub = fileWatcherService.onDynamicChange(id)(() => {
          logger.info(`[FileWatcher] Folder changed, refreshing automatically path=${path}`);
          refreshRef.current();
        });
        disposables.push(sub);
      })
      .catch((err) => {
        // A watch failure does not affect basic functionality (readdir still works) and is only logged
        if (!cancelled) {
          logger.warn(`[FileWatcher] Failed to watch the folder path=${path}:`, err);
        }
      });

    return () => {
      cancelled = true;
      for (const d of disposables) d.dispose();
      if (watcherId) fileWatcherService.unwatch({ id: watcherId });
    };
  }, [fileWatcherService, path, refresh]);

  return { entries, loading, error, refresh };
}
