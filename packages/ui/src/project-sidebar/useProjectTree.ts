import { flushSync } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type {
  ProjectTree,
  ProjectTaskRef,
  ProjectAvailability,
  RemoteProjectDirectory,
} from "@/project-sidebar/contract.js";
import { readProjectSidebarTree } from "@/project-sidebar/project-tree-reader.js";
import { stabilizeProjectTree, applyProjectTaskActivities } from "@/project-sidebar/view.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useTabStore } from "@/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/store/tabStore.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { onTaskNavigationCommitted } from "@/store/sparkSessionStoreNavigation.js";
import { useWorkspaceSessionsIndexItems } from "@/v4/useWorkspaceSessionsIndexItems.js";
import { getTaskListRowActivity } from "@/v4/taskListRowActivity.js";
import { getWindowControllerTaskListRegistry } from "@/v4/windowControllerTaskListRegistry.js";
import { buildRemoteHostWorkspaceIdentity } from "@/project-sidebar/contract.js";
import { logger } from "@/logger.js";
import { useProjectUnreadSignals } from "@/project-sidebar/useProjectUnreadSignals.js";
import { areStabilizedValuesEquivalent } from "@/v4/taskListItemStabilization.js";

const subscribeToNothing = () => () => {};
const sameReadErrors = (left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>) =>
  left.size === right.size && [...left].every(([hostId, message]) => right.get(hostId) === message);
// The successful host set publishes a new reference only when its content changes, consistent with the debounce basis of availability.
const sameOnlineHostIds = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
  left.size === right.size && [...right].every((hostId) => left.has(hostId));
const sameAvailability = (
  left: ReadonlyMap<string, ProjectAvailability>,
  right: ReadonlyMap<string, ProjectAvailability>,
) =>
  left.size === right.size &&
  [...right].every(([key, value]) => areStabilizedValuesEquivalent(left.get(key), value));
const zeroRevision = () => 0;
const EMPTY: ProjectTree = { projects: [], tasks: [] };
export function useProjectTree(isDesktop = false) {
  const services = useBaseWorkspaceServices();
  // The base service of a remote bridge belongs to the Source; the sidebar's reads, writes and invalidation streams must come as a whole set from the window directory.
  const directoryServices = services.windowProjectDirectory ?? services;
  const service = directoryServices.projectService;
  const remoteService = directoryServices.remoteProjectService;
  const projectChanges = services.windowProjectDirectory?.changesService;
  const controller = services.windowControllerService;
  const registry = useMemo(
    () => (controller ? getWindowControllerTaskListRegistry(controller) : null),
    [controller],
  );
  const revision = useSyncExternalStore(
    registry?.subscribe ?? subscribeToNothing,
    registry?.getRevision ?? zeroRevision,
    registry?.getRevision ?? zeroRevision,
  );
  const directoryRevision = registry?.getDirectoryRevision() ?? 0;
  const sourceRevision = registry?.getSourceRevision() ?? 0;
  const tabs = useTabStore((state) => state.tabs);
  const version = useSparkSessionStore((state) =>
    Object.values(state.workspaces).reduce((n, workspace) => n + workspace.taskListVersion, 0),
  );
  const [tree, setTree] = useState<ProjectTree>(EMPTY);
  const [availability, setAvailability] = useState<ReadonlyMap<string, ProjectAvailability>>(
    new Map(),
  );
  const [directory, setDirectory] = useState<RemoteProjectDirectory>({ hosts: [], entries: [] });
  // The hosts that obtained an authoritative snapshot successfully this round (including empty-tree hosts); the badge baseline uses it to judge read success, and does not infer from the tree.
  const [onlineHostIds, setOnlineHostIds] = useState<ReadonlySet<string>>(new Set());
  // Per Host's most recent project read failure; used only as a display projection, not persisted, and cleared on the next successful read.
  const [hostReadErrors, setHostReadErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const serial = useRef(0);
  const reads = useMemo(
    () => ({ flight: null as Promise<void> | null, dirty: false }),
    [service, remoteService],
  );
  const pendingCommits = useRef(
    new Set<{
      target: ProjectTaskRef;
      commit(): void;
      organize?(): Promise<void>;
      finish(error?: unknown): void;
    }>(),
  );
  const removeTaskState = useSparkSessionStore((state) => state.removeTaskState);
  const accepted = useRef<{
    service: typeof service;
    remote: typeof remoteService;
    tree: ProjectTree;
    errors: ReadonlyMap<string, string>;
  } | null>(null);
  const readOnce = useCallback(async () => {
    const request = serial.current;
    // A task opened by navigation while a read is in flight (workspaceKey + taskId); see the fix note on archive cleanup below.
    const navigatedDuringRead = new Set<string>();
    const navigation = onTaskNavigationCommitted((target) =>
      navigatedDuringRead.add(
        JSON.stringify([target.workspaceIdentity?.trim() || target.workspacePath, target.taskId]),
      ),
    );
    try {
      if (!service) throw new Error("project.service-unavailable");
      const result = await readProjectSidebarTree({
        projectService: service,
        remoteProjectService: remoteService,
      });
      if (request === serial.current) {
        const previous = accepted.current;
        if (previous?.service === service) {
          for (const project of result.tree.projects) {
            const before = previous.tree.projects.find(
              (item) => item.id === project.id && item.hostId === project.hostId,
            );
            if (before && before.primaryRootStatus !== project.primaryRootStatus) {
              logger.debug("[project-sidebar] The project home folder state changed", {
                projectId: project.id,
                hostId: project.hostId,
                previous: before.primaryRootStatus,
                current: project.primaryRootStatus,
              });
            }
          }
        }
        // Reads are triggered by events and failures may persist; log only when the error changes, to avoid the same fault flooding the log repeatedly.
        for (const [hostId, message] of result.errors)
          if (previous?.errors.get(hostId) !== message)
            logger.warn("[project-sidebar] Failed to read the remote projects", { hostId, error: message });
        accepted.current = {
          service,
          remote: remoteService,
          tree: result.tree,
          errors: result.errors,
        };
        // Bugfix: auto-archive only changes Host archived and does not run the UI cleanup of manual archiving, so the list entry disappeared while the details lingered.
        // Handle only explicit state transitions in an accepted snapshot; first-seen already archived, an offline missing row and a late response are none of them archive events.
        if (previous?.service === service && previous.remote === remoteService) {
          const key = (task: ProjectTree["tasks"][number]) =>
            JSON.stringify([
              task.hostId,
              task.workspaceIdentity?.trim() || task.workspacePath,
              task.taskId,
            ]);
          const before = new Map(previous.tree.tasks.map((task) => [key(task), task]));
          for (const task of result.tree.tasks) {
            if (task.archived && before.get(key(task))?.archived === false) {
              // Fix reason (PLM-EXT-P3C runtime evidence): reads are single-flight, and new changes during a read are only queued for the next round,
              // so the snapshot accepted here may already be stale. A plugin did "archive → unarchive → open" within about 10ms: readTree read
              // between the archive and the unarchive (archived=true), and the snapshot was accepted only after "open" committed; the cleanup pulled the just-opened session
              // out of the pane, and the next round reading archived=false could not bring it back. A later navigation is newer intent, so this round does not clean up;
              // when the task is truly still archived, it is shown as usual, the same as explicitly opening archived history.
              const navigated = JSON.stringify([
                task.workspaceIdentity?.trim() || task.workspacePath,
                task.taskId,
              ]);
              if (navigatedDuringRead.has(navigated)) {
                logger.info("[project-sidebar] The task was opened during the read, skipping the archive cleanup", {
                  taskId: task.taskId,
                  workspacePath: task.workspacePath,
                  workspaceIdentity: task.workspaceIdentity,
                });
                continue;
              }
              logger.info("[project-sidebar] Clean up the task display after archiving", {
                taskId: task.taskId,
                workspacePath: task.workspacePath,
                workspaceIdentity: task.workspaceIdentity,
              });
              removeTaskState(task.workspacePath, task.taskId, task.workspaceIdentity);
            }
          }
        }
        const ready = [...pendingCommits.current].filter(({ target }) =>
          result.tree.tasks.some(
            (task) =>
              task.taskId === target.taskId &&
              (task.workspaceIdentity?.trim() || task.workspacePath) ===
                (target.workspaceIdentity?.trim() || target.workspacePath),
          ),
        );
        // Root cause: after putting the organization RPC into the shared read barrier, one request with no reply would stall the whole directory and all first sends.
        // After the real row is confirmed, commit the organization action independently; directory publishing, details promotion and navigation cancellation do not wait for it.
        for (const pending of ready) {
          if (pending.organize)
            void Promise.resolve()
              .then(pending.organize)
              .catch((cause) => logger.error("[project-sidebar] The first-send organize commit failed", cause));
        }
        const commit = () => {
          setTree((previous) => stabilizeProjectTree(previous, result.tree));
          // The tree already reuses equivalent references, but the connection/entry is a new object on every RPC, and would still broadcast the whole directory.
          // Compare the full content at the receiving boundary; connection changes and entry removals still publish, and no fields are ignored in component memo.
          setAvailability((previous) =>
            sameAvailability(previous, result.availability) ? previous : result.availability,
          );
          setDirectory((previous) =>
            areStabilizedValuesEquivalent(previous, result.directory) ? previous : result.directory,
          );
          setOnlineHostIds((previous) =>
            sameOnlineHostIds(previous, result.onlineHostIds) ? previous : result.onlineHostIds,
          );
          setHostReadErrors((previous) =>
            sameReadErrors(previous, result.errors) ? previous : result.errors,
          );
          setError(null);
          for (const pending of ready) {
            try {
              pending.commit();
              logger.info("[project-sidebar] First-send folder and details commit", pending.target);
              pending.finish();
            } catch (cause) {
              pending.finish(cause);
              throw cause;
            }
          }
        };
        // Bug root cause: the directory is React state and the details binding is an external store; the order of events alone for the first send cannot
        // guarantee the same visible frame. After the real row arrives, commit them together here, reusing the original first-send callback.
        if (ready.length) flushSync(commit);
        else commit();
      }
    } catch (cause) {
      if (request === serial.current) {
        setError(String(cause));
        for (const pending of pendingCommits.current) pending.finish(cause);
        logger.error("[project-sidebar] Failed to read the project tree", cause);
      }
      // Bug cause: the read first waits for the remote entry directory; it kept failing on cold start (such as Source Directory initialization failing),
      // the sidebar had no snapshot at all, and local projects were empty too. With no successful snapshot only the local tree is read additionally; when a snapshot exists
      // keep the last complete tree, so that a remote project vanishing for one round does not cancel in-flight remote navigation, editing and first-send commits.
      if (service && request === serial.current && accepted.current?.service !== service) {
        const local = await readProjectSidebarTree({ projectService: service }).catch(() => null);
        if (local && request === serial.current) {
          // Bug cause: the local-only tree returns a new availability/directory object every time; when the directory keeps failing, every refresh
          // would rebroadcast the whole sidebar. Use the same equivalence check as the success path, and keep the original reference when the content is unchanged.
          setTree((previous) => stabilizeProjectTree(previous, local.tree));
          setAvailability((previous) =>
            sameAvailability(previous, local.availability) ? previous : local.availability,
          );
          setDirectory((previous) =>
            areStabilizedValuesEquivalent(previous, local.directory) ? previous : local.directory,
          );
          // Bug cause: after the badge baseline's success signal (onlineHostIds) was changed to be published explicitly by the read layer, it was missed here:
          // when the directory keeps failing on cold start the fallback is the only path that publishes tree state, and local never gets a baseline: new completions during the
          // fallback were first skipped by the count, and after the directory recovered were absorbed wholesale by the first baseline, swallowing "new in this run".
          // The fallback read also goes through readProjectSidebarTree, with the success set {"local"}, using the same debounce as the success path.
          setOnlineHostIds((previous) =>
            sameOnlineHostIds(previous, local.onlineHostIds) ? previous : local.onlineHostIds,
          );
        }
      }
    } finally {
      navigation.dispose();
      if (request === serial.current) setLoading(false);
    }
  }, [service, remoteService, removeTaskState]);
  const refresh = useCallback(() => {
    reads.dirty = true;
    if (reads.flight) return reads.flight;
    const generation = serial.current;
    const flight = (async () => {
      // A fact change only marks the next read and must not repeatedly invalidate the current result, otherwise continuous changes would starve the list.
      while (reads.dirty && generation === serial.current) {
        reads.dirty = false;
        await readOnce();
      }
    })().finally(() => {
      if (reads.flight === flight) reads.flight = null;
    });
    reads.flight = flight;
    return flight;
  }, [readOnce, reads]);
  const commitCreatedTask = useCallback(
    (
      target: ProjectTaskRef,
      commit: () => void,
      signal?: AbortSignal,
      organize?: () => Promise<void>,
    ) => {
      if (signal?.aborted && !organize) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const complete = (error?: unknown) => {
          signal?.removeEventListener("abort", cancel);
          if (error) reject(error);
          else resolve();
        };
        const cancel = () => {
          // Navigation cancel ends the UI wait immediately; an organization intent not yet confirmed is kept until the real row arrives, and an already accepted placement is not dropped.
          if (!organize) pendingCommits.current.delete(pending);
          complete();
        };
        const pending = {
          target,
          organize,
          commit: () => {
            if (!signal?.aborted) commit();
          },
          finish(error?: unknown) {
            pendingCommits.current.delete(pending);
            complete(error);
          },
        };
        pendingCommits.current.add(pending);
        if (signal?.aborted) cancel();
        else signal?.addEventListener("abort", cancel, { once: true });
        void refresh();
      });
    },
    [refresh],
  );
  useEffect(
    () => () => {
      serial.current++;
      reads.flight = null;
      for (const pending of pendingCommits.current) pending.finish();
    },
    [reads],
  );
  useEffect(() => {
    void refresh();
  }, [refresh, version, tabs, directoryRevision]);
  const scopes = useMemo(() => {
    const byKey = new Map<string, { workspacePath: string; workspaceIdentity?: string }>();
    for (const task of tree.tasks) byKey.set(task.workspaceIdentity || task.workspacePath, task);
    for (const project of tree.projects)
      for (const root of project.roots) {
        const identity =
          registry && project.hostId !== "local"
            ? buildRemoteHostWorkspaceIdentity(project.hostId, root.rootPath)
            : undefined;
        byKey.set(identity || root.rootPath, {
          workspacePath: root.rootPath,
          ...(identity ? { workspaceIdentity: identity } : {}),
        });
      }
    for (const tab of tabs)
      if (isWorkspaceTab(tab) && !tab.workspaceIdentity && !tab.remoteSessionId)
        byKey.set(tab.workspacePath, { workspacePath: tab.workspacePath });
    return [...byKey.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, { workspacePath, workspaceIdentity }]) => ({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      }));
  }, [tree, tabs, registry]);
  const scopeKey = JSON.stringify(scopes);
  useProjectUnreadSignals(scopes, refresh, isDesktop);
  const sourceVersion = JSON.stringify(
    directory.hosts.map((host) => [host.id, host.membershipId, host.connectionStatus]).sort(),
  );
  const observeSources = useCallback(async () => {
    if (!registry || !scopes.length) return;
    // Previously the activity revision repeatedly registered observation and re-read the directory; observation now changes only with the scope/Source generation.
    // A returned row does not enter the project tree, and an explicit refresh can still retry a failed registration.
    await registry
      .list(
        "project-sidebar-activity",
        {
          controllerRevision: sourceRevision,
          taskListVersionSignature: scopeKey,
          workspaceSourceGenerationSignature: `${sourceRevision}:${sourceVersion}`,
        },
        {
          kind: "timeline",
          workspaceScopes: JSON.parse(scopeKey),
          sortBy: "updated",
          limit: 0,
        },
      )
      .catch((cause) => logger.warn("[project-sidebar] The Controller activity subscription failed", cause));
  }, [registry, scopeKey, sourceRevision, sourceVersion]);
  useEffect(() => {
    void observeSources();
  }, [observeSources]);
  const refreshDirectory = useCallback(async () => {
    await Promise.all([refresh(), observeSources()]);
  }, [refresh, observeSources]);
  useEffect(() => {
    // Moving or restoring a directory via Finder/terminal produces no project write event; re-check and restore observation when returning to the window.
    const onFocus = () => void refreshDirectory();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshDirectory]);
  useEffect(() => {
    const subscriptions = (registry ? [] : scopes).map((scope) =>
      services.sparkTaskService.onDynamicWorkspaceEvent(scope)((event) => {
        if (event.type === "workspace_task_list_changed") void refresh();
      }),
    );
    const broadcast = projectChanges
      ? projectChanges.onDidChange(() => void refresh())
      : services.broadcastService.onMessage((event) => {
          if (event.channel === "state:projects") void refresh();
        });
    return () => {
      subscriptions.forEach((subscription) => subscription.dispose());
      broadcast.dispose();
    };
  }, [scopeKey, services, projectChanges, refresh, registry]);
  const activity = useWorkspaceSessionsIndexItems(registry ? [] : scopes);
  const lastDisplay = useRef<ProjectTree>(EMPTY);
  const displayedTree = useMemo(() => {
    const activities = registry
      ? registry.readActivities()
      : activity.items.flatMap((task) => {
          const live = getTaskListRowActivity(task);
          return live
            ? [
                {
                  address: {
                    taskId: task.taskId,
                    workspacePath: task.workspacePath,
                    workspaceIdentity: task.workspaceIdentity,
                  },
                  activity: live,
                },
              ]
            : [];
        });
    const next = applyProjectTaskActivities(tree, activities);
    lastDisplay.current = stabilizeProjectTree(lastDisplay.current, next);
    return lastDisplay.current;
  }, [tree, activity.items, registry, revision]);
  return useMemo(
    () => ({
      tree: displayedTree,
      factTree: tree,
      directory,
      availability,
      onlineHostIds,
      hostReadErrors,
      service,
      remoteService,
      refresh: refreshDirectory,
      commitCreatedTask,
      error,
      loading,
    }),
    [
      displayedTree,
      tree,
      directory,
      availability,
      onlineHostIds,
      hostReadErrors,
      service,
      remoteService,
      refreshDirectory,
      commitCreatedTask,
      error,
      loading,
    ],
  );
}
