// Local persistence of the pane <-> session binding (the pane binding is local UI state of the Layout layer).
// Motivation: the old chain relied on useTaskRestore (deleted)
// to restore the selected task; under v4 the zustand selection state resets to zero after a renderer refresh, and without persistence a refresh would kick the user
// back to the draft pane, and the session that is outputting "disappears". The CLI/host process keeps running while the renderer refreshes,
// so after the selection state is restored the pane just resubscribes to get snapshot + continued stream.
// A Renderer reload or the startup-activated tab marked by TabStore can be restored; an explicit workspace-only entry stays a draft.
import { useCallback, useEffect, useRef } from "react";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";
import { isRendererReloadNavigation } from "@/lib/rendererNavigation.js";

const STORAGE_PREFIX = "spark-v4-last-session:v1:";

function storageKey(workspaceKey: string): string {
  return `${STORAGE_PREFIX}${workspaceKey}`;
}

export function readPersistedPaneSession(workspaceKey: string): string | null {
  try {
    return localStorage.getItem(storageKey(workspaceKey));
  } catch {
    return null;
  }
}

export function persistPaneSession(workspaceKey: string, sessionId: string | null): void {
  try {
    if (sessionId) {
      localStorage.setItem(storageKey(workspaceKey), sessionId);
    } else {
      localStorage.removeItem(storageKey(workspaceKey));
    }
  } catch {
    // With no storage environment (test/incognito) it degrades silently: refresh restore is unavailable, but normal sessions are unaffected.
  }
}

/** The query always follows the current attachment; the query entry is not exposed when the remote is not ready. */
export function useRemotePaneSessionLookup(
  workspacePath: string,
  workspaceIdentity?: string,
  remoteSessionId?: string,
) {
  const resolution = useWorkspaceServicesResolution(
    workspacePath,
    remoteSessionId ?? null,
    workspaceIdentity ?? null,
  );
  const lookup = useCallback(
    async (taskId: string) => {
      const meta = await resolution.services.sparkTaskService.getTaskMeta({
        workspacePath,
        workspaceIdentity,
        taskId,
      });
      return meta !== null;
    },
    [resolution.services, workspacePath, workspaceIdentity],
  );
  return resolution.connectionKind === "remote-ready" ? lookup : undefined;
}

export interface UsePaneSessionPersistenceParams {
  workspaceKey: string;
  activeSessionId: string | null;
  /** The explicit user intent generation of startDraft; when greater than 0, null means a draft, not pending restore. */
  draftFocusVersion: number;
  /** Phone /remote does not consume the desktop pane's local restore state. */
  enabled?: boolean;
  /** The startup-activated tab restored by TabStore; not used for explicitly opening a project or the phone entry. */
  restoreOnStartup?: boolean;
  /** Restore entry: the same selection path as the user clicking the task list, ensuring consistent side effects (read-state clearing and so on). */
  selectSession: (sessionId: string) => void;
  /** Only a remote that has been re-attached provides the authoritative query; it is not passed when not ready, and a local fallback is forbidden. */
  lookupSession?: (sessionId: string) => Promise<boolean>;
  onSessionMissing?: () => void;
}

export function shouldRestorePersistedPaneSession(params: {
  activeSessionId: string | null;
  draftFocusVersion: number;
  enabled: boolean;
  rendererReload: boolean;
  restoreOnStartup?: boolean;
}): boolean {
  return (
    params.enabled &&
    (params.rendererReload || params.restoreOnStartup === true) &&
    params.activeSessionId === null &&
    params.draftFocusVersion === 0
  );
}

/**
 * On mount restore the last bound session; afterwards follow the selection state to write/clear.
 * Restore only once at the first mount of each workspaceKey - the user explicitly going back to draft (new task)
 * is a selection change, which clears the persisted key, and will not be pulled back to the old session repeatedly.
 */
export function usePaneSessionPersistence({
  workspaceKey,
  activeSessionId,
  draftFocusVersion,
  enabled = true,
  restoreOnStartup = false,
  selectSession,
  lookupSession,
  onSessionMissing,
}: UsePaneSessionPersistenceParams): void {
  const restoredKeysRef = useRef<Set<string>>(new Set());
  // Only the first workspace may consume the startup selection; switching project while waiting for re-attach is a new user intent.
  const startupRestoreAvailableRef = useRef(true);
  const pendingRestoreRef = useRef<{
    workspaceKey: string;
    sessionId: string;
  } | null>(null);
  const selectSessionRef = useRef(selectSession);
  selectSessionRef.current = selectSession;
  const onSessionMissingRef = useRef(onSessionMissing);
  onSessionMissingRef.current = onSessionMissing;

  const lastLookupRef = useRef<{
    workspaceKey: string;
    lookupSession: typeof lookupSession;
  } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const attachmentChanged =
      lastLookupRef.current?.workspaceKey !== workspaceKey ||
      lastLookupRef.current?.lookupSession !== lookupSession;
    lastLookupRef.current = { workspaceKey, lookupSession };
    const restoringSession = pendingRestoreRef.current;
    // The new-task ACK lands before the async task-index write to disk; only the selection already present at startup restore or re-attach may be validated.
    // A normal select/create inside a stable attachment must not fall back to draft because of a temporarily empty query.
    const restoringSelection =
      restoringSession?.workspaceKey === workspaceKey &&
      restoringSession.sessionId === activeSessionId;
    if (!lookupSession || !activeSessionId || (!attachmentChanged && !restoringSelection)) return;
    let cancelled = false;
    void lookupSession(activeSessionId)
      .then((exists) => {
        // After switching project, session, draft or an attachment generation change, an old query has no right to clear a new selection.
        if (cancelled || exists) return;
        pendingRestoreRef.current = null;
        persistPaneSession(workspaceKey, null);
        onSessionMissingRef.current?.();
      })
      .catch((error: unknown) => {
        // A disconnect or timeout does not mean the task has been deleted; keep the target for the original connection's recovery flow to handle.
        if (!cancelled)
          logger.warn("[usePaneSessionPersistence] Failed to verify the restored session", { workspaceKey, error });
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, draftFocusVersion, enabled, lookupSession, workspaceKey]);

  useEffect(() => {
    if (!enabled) return;
    if (restoredKeysRef.current.has(workspaceKey)) return;
    restoredKeysRef.current.add(workspaceKey);
    const startupRestoreAvailable = startupRestoreAvailableRef.current;
    startupRestoreAvailableRef.current = false;
    if (
      !shouldRestorePersistedPaneSession({
        activeSessionId,
        draftFocusVersion,
        enabled,
        rendererReload: startupRestoreAvailable && isRendererReloadNavigation(),
        restoreOnStartup: startupRestoreAvailable && restoreOnStartup,
      })
    ) {
      // An explicit workspace-only or new-task intent must not be overridden by the session selection left over from the last run.
      if (activeSessionId === null) {
        persistPaneSession(workspaceKey, null);
      }
      return;
    }
    const stored = readPersistedPaneSession(workspaceKey);
    if (stored) {
      pendingRestoreRef.current = { workspaceKey, sessionId: stored };
      selectSessionRef.current(stored);
    }
    // activeSessionId/draftFocusVersion deliberately are not in the dependencies: restore looks only at the moment of the workspace's first mount,
    // and later explicit creates and selection changes go through the persistence effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, restoreOnStartup, workspaceKey]);

  useEffect(() => {
    if (!enabled) return;
    // Before restore completes, do not write the initial null in (it would overwrite the value pending restore).
    if (!restoredKeysRef.current.has(workspaceKey)) return;
    const pendingRestore = pendingRestoreRef.current;
    if (pendingRestore?.workspaceKey === workspaceKey) {
      if (activeSessionId === null) {
        return;
      }
      // The restore effect and the persistence effect belong to the same commit, and the latter's closure may still
      // read the null from before the restore. Allow writing only after the selection state is really backfilled, to avoid deleting the reload restore key first.
      pendingRestoreRef.current = null;
    }
    persistPaneSession(workspaceKey, activeSessionId);
  }, [activeSessionId, enabled, workspaceKey]);
}
