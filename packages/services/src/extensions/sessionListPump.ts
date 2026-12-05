import type { AppSessionRef } from "@spark/session-control/contracts";
import {
  ExtensionError,
  SESSION_LIST_MAX_ROWS,
  type SessionListEvent,
  type SessionListRow,
} from "@spark/shared/extension-host";
import type { WindowHostControllerTaskRow } from "@spark/shared/zcode-protocol-v4";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { CapabilitySubscription } from "#src/extensions/capabilityTypes.js";

// Session list pump (docs/plugins/extension-host.md section 17.5, P3b): reads the Window Host controller's task projection, the same one as the desktop sidebar and
// the phone. It subscribes to the projection only when there are list subscribers, and unsubscribes when the last one unsubscribes.
//
//   controller projection --onChange--> map to list row v1 --> compare row by row with the previous copy --> delta (rev plus one)
//   new subscriber --> the current whole snapshot (rev unchanged)
//
// Every callback of the projection is compared on the mapped rows: during streaming only the activity time changes, the mapped row does not, so no delta is pushed.

/** The controller projection injected by the Window Host host (in this process only, not on any RPC channel). */
export interface ExtensionTaskRowsSource {
  read(): readonly WindowHostControllerTaskRow[];
  /** Called back on any change of a projection row; called back once immediately on subscribe. */
  subscribe(onChange: () => void): { dispose(): void };
}

export interface SessionListPumpDeps {
  taskRows: ExtensionTaskRowsSource | undefined;
  localSourceServerId(): string | undefined;
  logger: Pick<ServiceLogger, "debug" | "info">;
}

export interface SessionListPump {
  subscribe(pluginId: string): CapabilitySubscription<SessionListEvent>;
  dispose(): void;
}

interface Entry {
  row: SessionListRow;
  json: string;
}

interface Running {
  subscription: { dispose(): void };
  entries: Map<string, Entry>;
  truncated: boolean;
}

const refKey = (ref: AppSessionRef) =>
  `${ref.sourceServerId ?? ""}\0${ref.workspaceIdentity?.trim() || ref.workspacePath}\0${ref.sessionId}`;

/** The controller's liveStatus -> the status of the session-control summary. */
function statusOf(liveStatus: WindowHostControllerTaskRow["liveStatus"]): SessionListRow["status"] {
  if (liveStatus === "running") return "running";
  if (liveStatus === "waiting") return "needs_attention";
  return "idle";
}

/** List row v1. The projection has no project ownership, so the reference carries no project (write operations accept references without a project). */
function toRow(task: WindowHostControllerTaskRow, localSourceServerId: string): SessionListRow {
  const { address, meta, membership } = task;
  return {
    session: {
      kind: "app",
      sourceServerId: address.sourceServerId ?? localSourceServerId,
      workspacePath: address.workspacePath,
      ...(address.workspaceIdentity ? { workspaceIdentity: address.workspaceIdentity } : {}),
      sessionId: address.taskId,
    },
    title: meta.title,
    status: statusOf(task.liveStatus),
    ...(meta.updatedAt ? { updatedAt: new Date(meta.updatedAt).toISOString() } : {}),
    archived: membership.archived,
    pinned: membership.pinned,
    sourceAvailability: task.sourceAvailability,
  };
}

export function createSessionListPump(deps: SessionListPumpDeps): SessionListPump {
  const listeners = new Set<(event: SessionListEvent) => void>();
  let running: Running | null = null;
  let rev = 0;

  /** Map, then take the first SESSION_LIST_MAX_ROWS rows in descending updatedAt (ties sorted by reference, so the result is stable). */
  const project = (source: ExtensionTaskRowsSource, local: string) => {
    const rows = source.read().map((task) => {
      const row = toRow(task, local);
      return { key: refKey(row.session), row, updatedAt: task.meta.updatedAt ?? 0 };
    });
    rows.sort((a, b) => b.updatedAt - a.updatedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const visible = rows.slice(0, SESSION_LIST_MAX_ROWS);
    return {
      entries: new Map(visible.map(({ key, row }) => [key, { row, json: JSON.stringify(row) }])),
      truncated: rows.length > visible.length,
    };
  };

  const snapshotEvent = (state: Running): SessionListEvent => ({
    kind: "snapshot",
    rev,
    sessions: [...state.entries.values()].map((entry) => entry.row),
    ...(state.truncated ? { truncated: true as const } : {}),
  });

  const refresh = (source: ExtensionTaskRowsSource, local: string) => {
    const state = running;
    if (!state) return;
    const next = project(source, local);
    const upserted: SessionListRow[] = [];
    for (const [key, entry] of next.entries) {
      if (state.entries.get(key)?.json !== entry.json) upserted.push(entry.row);
    }
    const removed = [...state.entries]
      .filter(([key]) => !next.entries.has(key))
      .map(([, entry]) => entry.row.session);
    state.entries = next.entries;
    state.truncated = next.truncated;
    if (upserted.length === 0 && removed.length === 0) return;
    rev += 1;
    const event: SessionListEvent = { kind: "delta", rev, upserted, removed };
    // Same frequency as session changes: log at debug only.
    deps.logger.debug(
      undefined,
      `session list delta rev=${rev} upserted=${upserted.length} removed=${removed.length}`,
    );
    for (const listener of listeners) listener(event);
  };

  const start = (source: ExtensionTaskRowsSource, local: string): Running => {
    if (running) return running;
    const initial = project(source, local);
    const state: Running = { subscription: { dispose() {} }, ...initial };
    running = state;
    // On subscribe the projection calls back once immediately: the content is the same as initial, so no delta is produced.
    state.subscription = source.subscribe(() => refresh(source, local));
    deps.logger.info(undefined, `session list pump started rows=${state.entries.size}`);
    return state;
  };

  const stop = () => {
    const state = running;
    if (!state) return;
    running = null;
    state.subscription.dispose();
    deps.logger.info(undefined, "session list pump stopped");
  };

  return {
    subscribe: (pluginId) => (listener, fail) => {
      const source = deps.taskRows;
      const local = deps.localSourceServerId();
      if (!source || !local) {
        fail(new ExtensionError("unavailable", "the session list is unavailable"));
        return { dispose() {} };
      }
      const state = start(source, local);
      listeners.add(listener);
      deps.logger.debug(undefined, `session list subscriber added plugin=${pluginId}`);
      listener(snapshotEvent(state));
      let disposed = false;
      return {
        dispose() {
          if (disposed) return;
          disposed = true;
          listeners.delete(listener);
          if (listeners.size === 0) stop();
        },
      };
    },
    dispose() {
      listeners.clear();
      stop();
    },
  };
}
