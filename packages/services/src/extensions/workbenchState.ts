import { Emitter, type Event } from "@spark/rpc";
import {
  toWorkbenchSessions,
  workspaceScopeKey,
  type WorkbenchReport,
  type WorkbenchReportSession,
  type WorkbenchSession,
  type WorkspaceRef,
} from "@spark/shared/extension-host";

// The on-screen session (docs/plugins/extension-host.md sections 3.4, 3.5 3): the only owner is the Renderer.
// The Window Host keeps only the latest report, replacing it whole per report, and maintains no second copy of session state.

export interface WorkbenchState {
  /** Renderer report: whole replacement. */
  report(next: WorkbenchReport): void;
  /** The sessions visible to extensions (excluding the draft's selected model). */
  sessions(): WorkbenchSession[];
  /** One item in the report (including the draft's selected model), for the Window Host's own use only. */
  find(sessionId: string): WorkbenchReportSession | undefined;
  /** The workspaces appearing in the report (deduplicated), by which the data pump subscribes to CLI notifications. */
  workspaces(): WorkspaceRef[];
  /** Fires when the session list visible to extensions changes (a draft changing its model does not count). */
  readonly onDidChangeSessions: Event<WorkbenchSession[]>;
  /** Fires on every report, for the data pump (draft model change, workspace added or removed). */
  readonly onDidChangeReport: Event<WorkbenchReport>;
  dispose(): void;
}

export function createWorkbenchState(): WorkbenchState {
  let current: WorkbenchReport = { sessions: [] };
  let publicKey = "[]";
  const sessionsChanged = new Emitter<WorkbenchSession[]>();
  const reportChanged = new Emitter<WorkbenchReport>();
  return {
    report(next) {
      current = next;
      reportChanged.fire(next);
      const sessions = toWorkbenchSessions(next);
      const key = JSON.stringify(sessions);
      if (key === publicKey) return;
      publicKey = key;
      sessionsChanged.fire(sessions);
    },
    sessions: () => toWorkbenchSessions(current),
    find: (sessionId) => current.sessions.find((session) => session.sessionId === sessionId),
    workspaces() {
      const byKey = new Map<string, WorkspaceRef>();
      for (const session of current.sessions) {
        byKey.set(workspaceScopeKey(session.workspace), session.workspace);
      }
      return [...byKey.values()];
    },
    onDidChangeSessions: sessionsChanged.event,
    onDidChangeReport: reportChanged.event,
    dispose() {
      sessionsChanged.dispose();
      reportChanged.dispose();
    },
  };
}

/**
 * Subscribe to CLI notifications per workspace: subscribe to the workspaces that have appeared in reports; subscribing itself does not start the CLI (the agent service dispatches events by workspace key).
 *
 * Only grows and never shrinks, until the data pump stops (no extension subscribes), when all are unsubscribed. Reason: a workspace that left the screen may still have in-flight requests
 * (for example when switching to another workspace the previous main-turn request is still streaming), and unsubscribing per report would miss its notifications and generation rate.
 * The report was briefly empty during the draft's first-send handoff; that was a Renderer-side defect, already fixed in the warm-up coordinator (section 16.11).
 */
export function createWorkspaceSubscriptions<T>(
  subscribe: (workspace: WorkspaceRef) => Event<T> | undefined,
  onEvent: (workspace: WorkspaceRef, event: T) => void,
  onSubscribed?: (workspaceKey: string) => void,
): { sync(workspaces: readonly WorkspaceRef[]): void; disposeAll(): void; size(): number } {
  const active = new Map<string, { dispose(): void }>();
  return {
    sync(workspaces) {
      for (const workspace of workspaces) {
        const key = workspaceScopeKey(workspace);
        if (active.has(key)) continue;
        const event = subscribe(workspace);
        if (!event) continue;
        active.set(
          key,
          event((payload) => onEvent(workspace, payload)),
        );
        onSubscribed?.(key);
      }
    },
    disposeAll() {
      for (const subscription of active.values()) subscription.dispose();
      active.clear();
    },
    size: () => active.size,
  };
}
