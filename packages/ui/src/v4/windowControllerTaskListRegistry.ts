import type {
  IWindowControllerService,
  WindowHostControllerFrame,
  WindowHostControllerTaskListResult,
  SparkTaskListQuery,
} from "@spark/services";
import {
  CONTROLLER_TASKS_INDEX_TOPIC,
  CONTROLLER_WORKSPACES_TOPIC,
  isWindowHostControllerFrameGap,
  matchesTaskListMembershipKind,
  type WindowHostControllerCursor,
  type WindowHostControllerTaskFrame,
  type WindowHostControllerTaskRow,
} from "@spark/shared/forge-protocol-v4";
import { logger } from "@/logger.js";

export interface WindowControllerTaskListRegistry {
  subscribe(listener: () => void): () => void;
  getRevision(): number;
  getDirectoryRevision(): number;
  getSourceRevision(): number;
  readActivities(): Array<{
    address: WindowHostControllerTaskRow["address"];
    activity: NonNullable<WindowHostControllerTaskRow["activity"]>;
  }>;
  list(
    queryKey: string,
    version: WindowControllerTaskListVersion,
    query: SparkTaskListQuery,
  ): Promise<WindowHostControllerTaskListResult>;
}

export interface WindowControllerTaskListVersion {
  controllerRevision: number;
  taskListVersionSignature: string;
  /** Used only to make the pre-connection cache invalid across remote session generations, and does not take part in workspace identity. */
  workspaceSourceGenerationSignature?: string;
  manualRefreshSerial?: number;
}

const registries = new WeakMap<object, WindowControllerTaskListRegistry>();

function directoryFacts(row: WindowHostControllerTaskRow): string {
  // The time, status and blocking summary of the activity also override meta, and these changes must not be misjudged as directory invalidation.
  // When there is no live activity the complete persistent facts are still kept; the boundary of first attach or revoking live also refreshes.
  const facts = row.activity
    ? Object.fromEntries(
        Object.entries(row.meta).filter(
          ([key]) => key !== "updatedAt" && key !== "status" && key !== "pendingInteraction",
        ),
      )
    : row.meta;
  return JSON.stringify([row.address, row.membership, row.sourceAvailability, facts]);
}

function taskAddressKey(address: WindowHostControllerTaskRow["address"]): string {
  return JSON.stringify([
    address.remoteSessionId ?? "local",
    address.workspaceIdentity?.trim() || address.workspacePath,
    address.taskId,
  ]);
}

function queryContainsWorkspace(
  query: SparkTaskListQuery,
  address: WindowHostControllerTaskRow["address"],
): boolean {
  if (query.workspaceScopes === "host") return !address.sourceServerId && !address.remoteSessionId;
  const workspaceKey = address.workspaceIdentity?.trim() || address.workspacePath;
  return query.workspaceScopes.some(
    (scope) => (scope.workspaceIdentity?.trim() || scope.workspacePath) === workspaceKey,
  );
}

function cacheVersionKey(version: WindowControllerTaskListVersion): string {
  // A Controller frame is only responsible for triggering the hook to re-read; whether a specific query is invalidated is decided by the delta scope/membership.
  // If the global controllerRevision were put into the cache key, a single timeline live delta would still make pinned/archived
  // all miss, recreating several rounds of Host RPCs per frame. The legacy/manual version keeps the forced-refresh semantics.
  return JSON.stringify({
    taskListVersionSignature: version.taskListVersionSignature,
    workspaceSourceGenerationSignature: version.workspaceSourceGenerationSignature,
    manualRefreshSerial: version.manualRefreshSerial,
  });
}

/** One Controller proxy corresponds to one shared observer; all list hooks consume only its revision. */
export function getWindowControllerTaskListRegistry(
  controller: IWindowControllerService,
): WindowControllerTaskListRegistry {
  const key = controller as object;
  const existing = registries.get(key);
  if (existing) return existing;

  const listeners = new Set<() => void>();
  const cursors = new Map<string, WindowHostControllerCursor>();
  const subscriptionIds = new Set<string>();
  const queryCache = new Map<
    string,
    {
      versionKey: string;
      promise: Promise<WindowHostControllerTaskListResult>;
      query: SparkTaskListQuery;
    }
  >();
  const taskRows = new Map<string, WindowHostControllerTaskRow>();
  let revision = 0;
  let directoryRevision = 0;
  let sourceRevision = 0;
  let started = false;
  let generation = 0;
  let notificationScheduled = false;
  let frameDisposable: { dispose(): void } | null = null;

  const notifyOnce = (): void => {
    if (notificationScheduled) return;
    notificationScheduled = true;
    queueMicrotask(() => {
      notificationScheduled = false;
      if (!started) return;
      revision += 1;
      for (const listener of listeners) listener();
    });
  };

  const stop = (): void => {
    if (!started) return;
    started = false;
    generation += 1;
    frameDisposable?.dispose();
    frameDisposable = null;
    cursors.clear();
    queryCache.clear();
    taskRows.clear();
    const ids = Array.from(subscriptionIds);
    subscriptionIds.clear();
    for (const subscriptionId of ids) {
      void controller.unsubscribeControllerV4({ subscriptionId }).catch(() => {});
    }
  };

  const start = (): void => {
    if (started) return;
    started = true;
    const startGeneration = ++generation;
    frameDisposable = controller.onDynamicControllerFrame()((frame: WindowHostControllerFrame) => {
      if (!started || generation !== startGeneration) return;
      const cursor = cursors.get(frame.subscriptionId);
      if (
        cursor &&
        frame.payload.kind !== "snapshot" &&
        isWindowHostControllerFrameGap(cursor, frame)
      ) {
        void controller
          .resyncControllerV4({
            subscriptionId: frame.subscriptionId,
            base: { logEpoch: cursor.logEpoch, seq: cursor.seq },
            forceSnapshot: true,
          })
          .catch((error) =>
            logger.warn("[windowControllerTaskListRegistry] Controller gap resync failed", error),
          );
        return;
      }
      cursors.set(frame.subscriptionId, {
        subscriptionId: frame.subscriptionId,
        logEpoch: frame.logEpoch,
        seq: frame.toSeq,
      });
      if (frame.topic === CONTROLLER_WORKSPACES_TOPIC) {
        // A source generation change requires re-establishing the observation, even when the scope and the visible task set have not changed.
        sourceRevision += 1;
        directoryRevision += 1;
        notifyOnce();
        return;
      }
      const taskFrame = frame as WindowHostControllerTaskFrame;
      if (taskFrame.payload.kind === "snapshot") {
        directoryRevision += 1;
        sourceRevision += 1;
        taskRows.clear();
        for (const row of taskFrame.payload.snapshot.tasks) {
          taskRows.set(taskAddressKey(row.address), row);
        }
        queryCache.clear();
      } else {
        for (const delta of taskFrame.payload.deltas) {
          const address = delta.op === "task.upserted" ? delta.task.address : delta.address;
          const key = taskAddressKey(address);
          const previous = taskRows.get(key);
          const next = delta.op === "task.upserted" ? delta.task : undefined;
          if (!previous || !next || directoryFacts(previous) !== directoryFacts(next)) {
            directoryRevision += 1;
          }
          if (previous && next && previous.sourceAvailability !== next.sourceAvailability) {
            sourceRevision += 1;
          }
          if (next) taskRows.set(key, next);
          else taskRows.delete(key);

          for (const [queryKey, cached] of queryCache) {
            const touchesWorkspace = queryContainsWorkspace(cached.query, address);
            if (!touchesWorkspace) continue;
            // Previously any task delta cleared all queries. Only when the old row is definitely known
            // is invalidation done precisely by membership before and after the change; without the old row it cannot be ruled out that it once belonged to another kind,
            // so the current workspace is invalidated conservatively, to avoid leaving stale items in timeline/active.
            if (
              !previous ||
              cached.query.kind === "all" ||
              matchesTaskListMembershipKind(previous.membership, cached.query.kind) ||
              (next && matchesTaskListMembershipKind(next.membership, cached.query.kind))
            ) {
              queryCache.delete(queryKey);
            }
          }
        }
      }
      // Consecutive task frames within the same JavaScript scheduling cycle are merged into one renderer revision.
      notifyOnce();
    });
    void Promise.all(
      [CONTROLLER_WORKSPACES_TOPIC, CONTROLLER_TASKS_INDEX_TOPIC].map(async (topic) => {
        const result = await controller.subscribeControllerV4({
          topic,
          visibility: "foreground",
        });
        if (!started || generation !== startGeneration) {
          await controller.unsubscribeControllerV4({
            subscriptionId: result.ack.subscriptionId,
          });
          return;
        }
        subscriptionIds.add(result.ack.subscriptionId);
      }),
    ).catch((error) =>
      logger.warn("[windowControllerTaskListRegistry] Controller subscribe failed", error),
    );
  };

  const registry: WindowControllerTaskListRegistry = {
    subscribe(listener) {
      listeners.add(listener);
      start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
    getRevision() {
      return revision;
    },
    getDirectoryRevision() {
      return directoryRevision;
    },
    getSourceRevision() {
      return sourceRevision;
    },
    readActivities() {
      return Array.from(taskRows.values()).flatMap((row) =>
        row.sourceAvailability === "online" && row.activity
          ? [{ address: row.address, activity: row.activity }]
          : [],
      );
    },
    list(queryKey, version, query) {
      // A workspace that is not open is not in the Controller's source subscription, and its delta cannot be used to guarantee global cache validity.
      // Search reads the Host every time; the hook subscribes only to directory changes, and streaming activity does not trigger a whole-library search.
      if (query.workspaceScopes === "host") return controller.listTaskList(query);
      const versionKey = cacheVersionKey(version);
      const cached = queryCache.get(queryKey);
      if (cached?.versionKey === versionKey) return cached.promise;
      const promise = controller.listTaskList(query);
      const entry = { versionKey, promise, query };
      queryCache.set(queryKey, entry);
      void promise.catch(() => {
        if (queryCache.get(queryKey) === entry) queryCache.delete(queryKey);
      });
      return promise;
    },
  };
  registries.set(key, registry);
  return registry;
}
