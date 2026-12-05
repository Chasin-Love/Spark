import { useCallback, useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { useShallow } from "zustand/react/shallow";
import type { IExtensionsService, IExtensionViewsService } from "@spark/services";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";
import {
  getExtensionSlotsStore,
  type ExtensionSlotsState,
} from "@/extension-slots/app/extensionSlotsStore.js";
import {
  composerCommandScope,
  selectComposerStatusEntries,
  selectExtensionProblems,
  selectLauncherViewItems,
} from "@/extension-slots/domain/slotSelectors.js";
import {
  useOpenExtensionLogs,
  useOpenExtensionView,
} from "@/extension-slots/adapters/extensionViewsContext.js";
import type {
  ComposerStatusSlotModel,
  ComposerStatusSlotProps,
  ExtensionLauncherModel,
  ExtensionLauncherSectionProps,
} from "@/extension-slots/contract.js";

/** Empty store used when there is no extension facade (Web, mobile remote control): hooks are still called as usual and the result is empty. */
const EMPTY_STORE = createStore<ExtensionSlotsState>(() => ({
  table: null,
  snapshot: null,
  status: null,
}));

/**
 * The extension facade is registered only on the desktop local Host; Web and mobile remote control do not have it, so slots are never shown.
 * The extension process is app-wide, so it takes the base services and does not switch with the current workspace (which may be remote).
 */
export function useExtensionsService(): IExtensionsService | null {
  return useOptionalBaseWorkspaceServices()?.extensionsService ?? null;
}

/** Extension views facade (§8): the same local Host and the same switch as the extension facade; Web and mobile remote control do not have it. */
export function useExtensionViewsService(): IExtensionViewsService | null {
  return useOptionalBaseWorkspaceServices()?.extensionViewsService ?? null;
}

/** Subscribes to the static table, contribution table and extension process state, and picks values by selector (shallow comparison; re-renders only when the selected part changes). */
export function useExtensionSlotsState<T>(
  service: IExtensionsService | null,
  selector: (state: ExtensionSlotsState) => T,
): T {
  const entry = service ? getExtensionSlotsStore(service) : null;
  useEffect(() => entry?.retain(), [entry]);
  return useStore(entry?.store ?? EMPTY_STORE, useShallow(selector));
}

/** Reload extensions: Renderer → IExtensionsService.reload() → Window Host → Main. */
export function useReloadExtensions(): (() => void) | null {
  const service = useExtensionsService();
  const reload = useCallback(() => {
    if (!service) return;
    void service.reload().catch((error: unknown) => {
      logger.lifecycle.warn("[extension-slots] reload failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }, [service]);
  return service ? reload : null;
}

/** Render model for composer.status: null when there is no extension facade. */
export function useComposerStatusSlot({
  workspacePath,
  workspaceIdentity,
  sessionId,
}: ComposerStatusSlotProps): ComposerStatusSlotModel | null {
  const service = useExtensionsService();
  const { table, snapshot, status } = useExtensionSlotsState(service, (state) => ({
    table: state.table,
    snapshot: state.snapshot,
    status: state.status,
  }));
  const workspace = useMemo(
    () =>
      workspacePath ? { workspacePath, ...(workspaceIdentity ? { workspaceIdentity } : {}) } : null,
    [workspacePath, workspaceIdentity],
  );
  const items = useMemo(
    () =>
      selectComposerStatusEntries(
        { table, snapshot, status },
        { workspace, sessionId: sessionId ?? null },
      ),
    [table, snapshot, status, workspace, sessionId],
  );
  // Command scope: the current session (a draft uses its warm-up session); the workspace when there is no session.
  const scope = useMemo(
    () => composerCommandScope(workspace, sessionId ?? null),
    [workspace, sessionId],
  );
  const runCommand = useCallback(
    (commandId: string) => {
      if (!service) return;
      void service.executeCommand({ commandId, scope }).catch((error: unknown) => {
        logger.lifecycle.warn("[extension-slots] command failed", {
          commandId,
          message: error instanceof Error ? error.message : String(error),
        });
      });
    },
    [scope, service],
  );
  return useMemo(() => (service ? { items, runCommand } : null), [items, runCommand, service]);
}

/** Render model for the launch page "Extensions" section: null when there is no extension facade. */
export function useExtensionLauncher({
  workspacePath,
  workspaceIdentity,
}: ExtensionLauncherSectionProps = {}): ExtensionLauncherModel | null {
  const service = useExtensionsService();
  const { table, snapshot, status } = useExtensionSlotsState(service, (state) => ({
    table: state.table,
    snapshot: state.snapshot,
    status: state.status,
  }));
  const reload = useReloadExtensions();
  const openView = useOpenExtensionView();
  const openLogsEntry = useOpenExtensionLogs();
  const problems = useMemo(
    () => selectExtensionProblems({ table, snapshot, status }),
    [table, snapshot, status],
  );
  // The launch page is workspace-level: dynamic values merge App → workspace and ignore the session.
  const views = useMemo(
    () =>
      selectLauncherViewItems(
        { table, snapshot, status },
        {
          workspace: workspacePath
            ? { workspacePath, ...(workspaceIdentity ? { workspaceIdentity } : {}) }
            : null,
          sessionId: null,
        },
      ),
    [table, snapshot, status, workspaceIdentity, workspacePath],
  );
  const stopped = status?.state === "stopped";
  // When there are no extensions the buffer holds only supervisor rows, so do not show an "Extension logs" row (the command center can still be opened as usual, §16.8).
  const hasExtensions = useMemo(
    () => Boolean(table?.plugins.some((plugin) => plugin.extension !== null)),
    [table],
  );
  const openLogs = hasExtensions || stopped ? openLogsEntry : null;
  // Plugins waiting for activation confirmation (§17.7): from the Window Host static table, which is the sole owner of this state.
  const pendingActivations = useMemo(
    () =>
      (table?.plugins ?? [])
        .filter((plugin) => plugin.activation === "pending")
        .map((plugin) => ({ pluginId: plugin.pluginId, name: plugin.name })),
    [table],
  );
  return useMemo(
    () =>
      service ? { views, openView, problems, stopped, reload, openLogs, pendingActivations } : null,
    [openLogs, openView, pendingActivations, problems, reload, service, stopped, views],
  );
}
