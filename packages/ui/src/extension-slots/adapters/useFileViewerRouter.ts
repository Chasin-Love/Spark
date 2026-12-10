import { useCallback, useEffect, useMemo } from "react";
import { getPathLeaf } from "@/lib/path.js";
import { logger } from "@/logger.js";
import { getExtensionSlotsStore } from "@/extension-slots/app/extensionSlotsStore.js";
import { useExtensionsService } from "@/extension-slots/adapters/useExtensionSlots.js";
import { selectFileViewer } from "@/extension-slots/domain/slotSelectors.js";
import type { FileViewerRouter } from "@/extension-slots/contract.js";

/** Dedup key for the conflict log: each static table (rev) logs once for the same set of plugins. */
const loggedConflicts = new Set<string>();

/**
 * Lookup entry for file.viewer (docs/plugins/extension-host.md §16.5), called by the routing that opens files.
 * It does not subscribe for rendering: the caller is an app-level panel hook, and contribution table increments (at most 2 per second while streaming) must not re-render it.
 * So it reads the store's latest copy at call time; the subscription is held (retain) while mounted so the store has data.
 * Always returns null when there is no extension facade (Web, mobile remote control).
 */
export function useFileViewerRouter({
  workspacePath,
  workspaceIdentity,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
}): FileViewerRouter {
  const service = useExtensionsService();
  const entry = useMemo(() => (service ? getExtensionSlotsStore(service) : null), [service]);
  useEffect(() => entry?.retain(), [entry]);
  return useCallback(
    (path: string) => {
      if (!entry) return null;
      const sources = entry.store.getState();
      const workspace = {
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      };
      const match = selectFileViewer(sources, getPathLeaf(path), workspace);
      if (!match) return null;
      if (match.others.length > 0) {
        const key = `${sources.table?.rev ?? 0}:${[match.route.pluginId, ...match.others].join(",")}`;
        if (!loggedConflicts.has(key)) {
          loggedConflicts.add(key);
          logger.lifecycle.warn("[extension-slots] file viewer conflict", {
            path,
            winner: match.route.pluginId,
            others: match.others,
          });
        }
      }
      return match.route;
    },
    [entry, workspaceIdentity, workspacePath],
  );
}
