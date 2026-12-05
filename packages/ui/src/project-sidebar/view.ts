import {
  buildRemoteHostWorkspaceIdentity,
  parseRemoteWorkspaceIdentity,
} from "@/project-sidebar/contract.js";
import type {
  ProjectTask,
  ProjectTree,
  VirtualProject,
  RemoteProjectDirectory,
  RemoteProjectEntry,
  ProjectAvailability,
  WindowHostTaskAddress,
  WindowHostControllerTaskActivity,
} from "@/project-sidebar/contract.js";
import { attachTaskListRowActivity } from "@/v4/taskListRowActivity.js";
import { compareTaskListItemsByTime, compareSparkTaskListItems } from "@/lib/taskListOrdering.js";
import { buildTaskEntityKey } from "@/lib/taskQueryCache.js";
import { LEGACY_SINGLE_ROOT_PROJECT_PREFIX } from "@/project-sidebar/contract.js";
import {
  areStabilizedValuesEquivalent,
  stabilizeTaskListItems,
} from "@/v4/taskListItemStabilization.js";

/** Activity state only overlays the UI sidecar of existing rows; the Controller snapshot cannot replace the project tree's row set and facts. */
export function applyProjectTaskActivities(
  tree: ProjectTree,
  activities: readonly {
    address: WindowHostTaskAddress;
    activity: WindowHostControllerTaskActivity;
  }[],
): ProjectTree {
  const byKey = new Map(
    activities.map(({ address, activity }) => [buildTaskEntityKey(address), activity]),
  );
  return {
    ...tree,
    tasks: tree.tasks.map((task) => {
      const activity = byKey.get(buildTaskEntityKey(task));
      return activity ? attachTaskListRowActivity(task, activity) : task;
    }),
  };
}

/** Reuse equivalent objects to preserve row memo; organization changes and activity both take part in the comparison, so the old project ownership does not stick to a row. */
export function stabilizeProjectTree(previous: ProjectTree, next: ProjectTree): ProjectTree {
  const previousProjects = new Map(
    previous.projects.map((project) => [projectKey(project), project]),
  );
  let sameProjects = previous.projects.length === next.projects.length;
  const projects = next.projects.map((project, index) => {
    const old = previousProjects.get(projectKey(project));
    const stable = old && areStabilizedValuesEquivalent(old, project) ? old : project;
    if (previous.projects[index] !== stable) sameProjects = false;
    return stable;
  });
  const tasks = stabilizeTaskListItems(previous.tasks, next.tasks);
  return sameProjects &&
    tasks === previous.tasks &&
    areStabilizedValuesEquivalent(previous.deletedTasks, next.deletedTasks)
    ? previous
    : { ...next, projects: sameProjects ? previous.projects : projects, tasks };
}

export type ProjectRowSelection =
  | { kind: "project"; projectId: string | null; hostId?: string }
  | { kind: "timeline" }
  | { kind: "unread" }
  | { kind: "pinned" };

/** The selector and the row list share the same comparator, to keep the timeline from being overridden again by running-first at render time. */
export function compareProjectTaskRows(
  left: ProjectTask,
  right: ProjectTask,
  kind: ProjectRowSelection["kind"],
): number {
  return (
    (kind === "timeline" || kind === "unread"
      ? compareTaskListItemsByTime(left, right, "updated")
      : compareSparkTaskListItems(left, right, "updated")) ||
    JSON.stringify([right.hostId, buildTaskEntityKey(right)]).localeCompare(
      JSON.stringify([left.hostId, buildTaskEntityKey(left)]),
    )
  );
}
/** Display is derived only from rows the Host has committed; the same cwd does not mean the same project. */
export function selectProjectRows(
  tree: ProjectTree,
  selection: ProjectRowSelection,
): ProjectTask[] {
  if (selection.kind === "unread")
    return selectUnreadProjectRows(tree).sort((left, right) =>
      compareProjectTaskRows(left, right, selection.kind),
    );
  return tree.tasks
    .filter((task) => {
      // v116 item 34: pinning only adds a tile (shortcut). The chat stays in its project and folder, so there is no separate "Pinned" list.
      if (selection.kind === "pinned") return false;
      if (selection.kind === "timeline") return !task.archived;
      return (
        task.projectId === selection.projectId &&
        (!selection.hostId || task.hostId === selection.hostId) &&
        !task.archived
      );
    })
    .sort((left, right) => compareProjectTaskRows(left, right, selection.kind));
}

export function projectHasUnread(
  tree: ProjectTree,
  project: Pick<VirtualProject, "id" | "hostId">,
): boolean {
  // Pinning changes only the display position, not project ownership; the summary cannot come only from visible rows that are truncated/exclude pinned ones.
  return tree.tasks.some(
    (task) =>
      task.projectId === project.id &&
      task.hostId === project.hostId &&
      !task.archived &&
      Boolean(task.unreadAt),
  );
}

/**
 * The unread count of the taskbar/Dock badge: same source as the sidebar blue dot (the authoritative tree of the host readTree),
 * with filter conditions consistent with projectHasUnread (non-archived + has unreadAt), deduped by host+workspace+task.
 * It must not read the renderer's taskListCache/taskQueryCache instead: they load only the lists of the active workspace,
 * and when a background workspace has a blue dot those two caches are empty, so the badge would lose the count.
 *
 * The badge semantics are "unread newly added in this app run": historical unread already present at startup does not light up, and the baseline is in
 * mergeBaselineForHostsInTree. The boundary uses task identity (key) rather than a time comparison - the unreadAt of a remote workspace is
 * written by the remote clock, and comparing it with the local "startup moment" would be broken by clock skew; identity comparison is
 * same-source throughout (two reads of the same tree), with no external variable. For the spec see docs/desktop/windows-taskbar-unread-badge.md.
 */

/**
 * Startup baseline: hostId → the unread snapshot (key → unreadAt) at that host's first successful read.
 * In process memory, not persisted and not written back, destroyed with the process (an app restart clears it to zero).
 * The granularity is per host rather than one global snapshot: the directory tree fills in host by host (a remote Source Server
 * connects after the first read, or a failed first read takes the local fallback), and a single global snapshot would misjudge the late host's historical unread
 * as new in this run.
 */
export type UnreadAtBaseline = Map<string, Map<string, number>>;

/**
 * Idempotent merge: snapshot only the hosts in onlineHostIds that have no baseline yet, and do not overwrite hosts whose baseline is already built.
 *
 * onlineHostIds is the "set of hosts that obtained an authoritative snapshot successfully this round" returned explicitly by the read layer (including hosts that returned
 * an empty tree), and cannot be inferred from the tree: cached project rows still enter the tree when the remote read fails (a display projection),
 * and tasks are only one of the successful results - an empty-tree host has no tasks, and if success were inferred from tasks, the first new unread
 * entering the tree during its run would first be skipped by the count because "the host has no baseline", and then absorbed by the first baseline,
 * so the new event of this run would be swallowed and the badge stuck at 0. With the explicit set an empty host that reads successfully builds an empty baseline at once,
 * and later new unread lights up correctly from the first frame.
 *
 * The baseline snapshot walks all of tree.tasks rather than the display selector selectUnreadProjectRows: the latter
 * excludes archived tasks, and restoring from archive only changes archived without touching unreadAt - if archived unread did not enter the baseline,
 * the moment of restore would be misjudged as a new completion and light the badge. Archive/project visibility constrains only the current count, not the baseline.
 */
export function mergeBaselineForHosts(
  onlineHostIds: ReadonlySet<string>,
  tree: ProjectTree,
  baseline: UnreadAtBaseline,
): void {
  for (const hostId of onlineHostIds) {
    if (baseline.has(hostId)) continue;
    const hostBaseline = new Map<string, number>();
    for (const task of tree.tasks) {
      if (task.hostId !== hostId || task.unreadAt == null) continue;
      const key = unreadTaskKey(task);
      // Keeping the first value for the same key is enough: the baseline takes only "the marker at snapshot time", and duplicate rows do not change the semantics.
      if (!hostBaseline.has(key)) hostBaseline.set(key, task.unreadAt);
    }
    baseline.set(hostId, hostBaseline);
  }
}

export function countUnreadTasksSinceBaseline(
  tree: ProjectTree,
  baseline: UnreadAtBaseline,
): number {
  let count = 0;
  for (const task of selectUnreadProjectRows(tree)) {
    if (task.unreadAt == null) continue;
    const hostBaseline = baseline.get(task.hostId);
    // A host with no baseline yet = it has not been read successfully: the whole host is not counted. Its historical unread is absorbed at the next
    // merge that builds the baseline (in-flight unread at the instant the host read succeeds is merged in as well, which is a startup boundary).
    if (!hostBaseline) continue;
    const baselineAt = hostBaseline.get(unreadTaskKey(task));
    // key not in the baseline = unread newly appeared after that host came online; unreadAt differing from the baseline = a baseline task completed again.
    if (baselineAt === undefined || baselineAt !== task.unreadAt) count += 1;
  }
  return count;
}

function unreadTaskKey(task: ProjectTask): string {
  return JSON.stringify([
    task.hostId,
    task.workspaceIdentity?.trim() || task.workspacePath,
    task.taskId,
  ]);
}

/** The filter and the badge share the same set, to keep the unread list from showing historical orphan tasks that cannot map to the badge. */
function selectUnreadProjectRows(tree: ProjectTree): ProjectTask[] {
  // Count only projects the sidebar actually renders (not soft-deleted): the unread of orphan tasks (project does not exist) and deleted projects
  // has no blue-dot landing spot in the UI, and counting it would only produce a ghost reminder of "a badge but no blue dot".
  const renderedProjectKeys = new Set(
    tree.projects
      .filter((project) => !project.deleted)
      .map((project) => `${project.hostId}::${project.id}`),
  );
  const seen = new Set<string>();
  const rows: ProjectTask[] = [];
  for (const task of tree.tasks) {
    if (task.archived || !task.unreadAt) {
      continue;
    }

    // Visibility aligns with the render sections: the pinned area renders across projects; the local no-project task area renders only
    // null-project tasks with host=local; all other tasks must belong to a rendered project.
    const visible =
      task.pinned ||
      (task.projectId == null && task.hostId === "local") ||
      renderedProjectKeys.has(`${task.hostId}::${task.projectId}`);
    if (!visible) {
      continue;
    }

    const key = unreadTaskKey(task);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(task);
  }

  return rows;
}

export function projectKey(project: Pick<VirtualProject, "id" | "hostId">): string {
  return JSON.stringify([project.hostId, project.id]);
}

export function resolveEntryProject(
  entry: RemoteProjectEntry,
  tree: ProjectTree,
): VirtualProject | undefined {
  const exact = tree.projects.find(
    (project) => project.hostId === entry.hostId && project.id === entry.projectId,
  );
  if (exact) return exact;
  const legacyRoot =
    entry.projectId?.startsWith(LEGACY_SINGLE_ROOT_PROJECT_PREFIX) && entry.roots.length === 1
      ? entry.roots[0]!.rootPath
      : entry.projectId
        ? undefined
        : entry.legacyWorkspace?.workspacePath;
  const candidates = tree.projects.filter(
    (project) =>
      project.hostId === entry.hostId &&
      !project.deleted &&
      legacyRoot !== undefined &&
      project.roots.some((root) => root.rootPath === legacyRoot),
  );
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** The aggregate is a display projection and does not copy remote facts; after going offline only the base cache of the local entry is kept. */
export function mergeProjectTrees(
  local: ProjectTree,
  directory: RemoteProjectDirectory,
  remote: ReadonlyMap<string, ProjectTree>,
): {
  tree: ProjectTree;
  availability: Map<string, ProjectAvailability>;
  /**
   * The set of hosts that obtained an authoritative snapshot successfully this round (local + remotes read successfully, including hosts that returned an empty tree).
   * Consumers such as the badge baseline use it to judge "read succeeded", and must not infer it from the tree: cached project rows still enter the tree when the remote
   * fails (a display projection), and tasks are only one of the successful results rather than all of them (an empty-tree host has no tasks).
   */
  onlineHostIds: Set<string>;
} {
  const projects = [...local.projects];
  const tasks = [...local.tasks];
  const deletedTasks = [...(local.deletedTasks ?? [])];
  const availability = new Map(
    local.projects.map((project) => [projectKey(project), { online: true } as ProjectAvailability]),
  );
  const retainedHosts = new Set(directory.hosts.map((host) => host.id));
  for (const entry of directory.entries) {
    if (!retainedHosts.has(entry.hostId)) continue;
    const tree = remote.get(entry.hostId);
    const resolved = tree && resolveEntryProject(entry, tree);
    const source: VirtualProject = resolved ?? {
      id: entry.projectId ?? `legacy:${entry.id}`,
      hostId: entry.hostId,
      name: entry.name,
      roots: entry.roots,
      pinned: false,
      // Bug cause: the cached row used to hard-code not-deleted, so a project deleted online reappeared when offline or when the remote read failed; now read the deleted-state cache written by refresh.
      deleted: entry.deleted === true,
      nameOverridden: false,
      position: projects.length,
      createdAt: 0,
      updatedAt: 0,
    };
    const project =
      entry.initialPosition == null ? source : { ...source, position: entry.initialPosition };
    const key = projectKey(project);
    if (!availability.has(key)) projects.push(project);
    availability.set(key, {
      entryId: entry.id,
      ...(entry.initialPosition == null ? {} : { upgradeEntryId: entry.id }),
      online: Boolean(resolved),
      ...(!resolved && tree ? { unresolved: true } : {}),
    });
  }
  for (const [hostId, tree] of remote) {
    if (!retainedHosts.has(hostId)) continue;
    deletedTasks.push(...(tree.deletedTasks ?? []).filter((task) => task.hostId === hostId));
    for (const task of tree.tasks) {
      if (task.hostId !== hostId) continue;
      if (
        task.projectId == null ||
        availability.get(projectKey({ hostId, id: task.projectId }))?.online
      )
        tasks.push(task);
    }
  }
  // The trees of member instances outside retainedHosts were already culled in the read layer, and here they are narrowed once more by the entry list;
  // local always succeeds (reaching the merge means the local readTree has returned).
  const onlineHostIds = new Set<string>(["local"]);
  for (const hostId of remote.keys()) {
    if (retainedHosts.has(hostId)) onlineHostIds.add(hostId);
  }
  return {
    tree: { projects, tasks, ...(deletedTasks.length ? { deletedTasks } : {}) },
    availability,
    onlineHostIds,
  };
}

/** Host position serves only as the seed for the controller's first initialization; the actual display order is overridden by the sidebar preference. */
export function selectSortedProjects(tree: ProjectTree): VirtualProject[] {
  return tree.projects
    .filter((project) => !project.deleted)
    .sort((a, b) => a.position - b.position);
}

export function projectSourceServerId(project: VirtualProject): string | undefined {
  return project.hostId === "local"
    ? undefined
    : parseRemoteWorkspaceIdentity(
        buildRemoteHostWorkspaceIdentity(project.hostId, project.roots[0]?.rootPath ?? "/"),
      )?.sourceServerId;
}

/** Internal error codes are used only for judgment; the display boundary translates known states and keeps the diagnostic info of unknown service errors. */
export function formatProjectError(
  cause: unknown,
  formatMessage: (descriptor: { id: string }) => string,
): string {
  const code = cause instanceof Error ? cause.message : String(cause);
  if (code === "remote-project.host-removed") return formatMessage({ id: "project.hostRemoved" });
  if (code === "project.connection-unavailable")
    return formatMessage({ id: "project.connectionUnavailable" });
  if (code === "project.undo-unavailable") return formatMessage({ id: "project.undoUnavailable" });
  if (code === "project.data-session-running")
    return formatMessage({ id: "project.dataSessionRunning" });
  if (code === "project.data-session-referenced")
    return formatMessage({ id: "project.dataSessionReferenced" });
  if (code === "project.data-delete-failed")
    return formatMessage({ id: "project.dataDeleteFailed" });
  if (code === "project.data-unavailable") return formatMessage({ id: "project.dataUnavailable" });
  return String(cause);
}
