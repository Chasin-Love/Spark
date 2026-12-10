import type {
  ProjectAvailability,
  ProjectTree,
  RemoteProjectDirectory,
  RemoteProjectHost,
  VirtualProject,
} from "@/project-sidebar/contract.js";
import { projectKey } from "@/project-sidebar/view.js";

const DAY = 86_400_000;
/** The grace period after an empty project is created: a just-created project has not had time to open a session and does not count as no longer used. */
const EMPTY_GRACE_DAYS = 7;
const IDLE_DAYS = 90;

export type ProjectUnusedReason = "missing" | "empty" | "idle";
export type ProjectManagementFilter = "all" | "unused";
export type ProjectManagementSort = "lastActive" | "name" | "sessions";
/** delete = Host soft delete; entry = remove only the local entry; null = cannot be removed on this page. */
export type ProjectRemoval = "delete" | "entry" | null;

export interface ProjectManagementRow {
  key: string;
  project: VirtualProject;
  entryId?: string;
  host?: RemoteProjectHost;
  /** The remote device name; local projects have none. */
  deviceLabel?: string;
  /** An offline or unresolved remote project has no task facts, and is null. */
  sessions: number | null;
  lastActiveAt: number | null;
  reason?: ProjectUnusedReason;
  idleMonths?: number;
  removal: ProjectRemoval;
}

/** Derived only from the shared directory tree; does not read the Host and keeps no copy. */
export function buildProjectManagementRows(input: {
  tree: ProjectTree;
  availability: ReadonlyMap<string, ProjectAvailability>;
  directory: RemoteProjectDirectory;
  canRemoveEntries: boolean;
  now: number;
  hostLabel(host: RemoteProjectHost): string;
}): ProjectManagementRow[] {
  const stats = new Map<string, { sessions: number; lastActiveAt: number | null }>();
  for (const task of input.tree.tasks) {
    if (!task.projectId) continue;
    const key = projectKey({ id: task.projectId, hostId: task.hostId });
    const current = stats.get(key) ?? { sessions: 0, lastActiveAt: null };
    current.sessions++;
    current.lastActiveAt = Math.max(current.lastActiveAt ?? 0, task.updatedAt);
    stats.set(key, current);
  }
  return input.tree.projects
    .filter((project) => !project.deleted)
    .map((project) => {
      const key = projectKey(project);
      const availability = input.availability.get(key);
      const known = Boolean(availability?.online) && !availability?.unresolved;
      const host =
        project.hostId === "local"
          ? undefined
          : input.directory.hosts.find((item) => item.id === project.hostId);
      const fact = known ? (stats.get(key) ?? { sessions: 0, lastActiveAt: null }) : null;
      const removal: ProjectRemoval =
        project.hostId === "local" && !project.legacySingleRoot
          ? "delete"
          : availability?.entryId && input.canRemoveEntries
            ? "entry"
            : null;
      return {
        key,
        project,
        ...(availability?.entryId ? { entryId: availability.entryId } : {}),
        ...(host ? { host, deviceLabel: input.hostLabel(host) } : {}),
        sessions: fact?.sessions ?? null,
        lastActiveAt: fact?.lastActiveAt ?? null,
        removal,
        // Suggestions target only rows this page can remove; a pin means the user explicitly wants to keep it.
        ...(known && removal && !project.pinned ? unusedReason(project, fact!, input.now) : {}),
      };
    });
}

function unusedReason(
  project: VirtualProject,
  fact: { sessions: number; lastActiveAt: number | null },
  now: number,
): Pick<ProjectManagementRow, "reason" | "idleMonths"> {
  if (project.primaryRootStatus === "missing") return { reason: "missing" };
  if (!fact.sessions)
    return project.createdAt > 0 && now - project.createdAt > EMPTY_GRACE_DAYS * DAY
      ? { reason: "empty" }
      : {};
  const idleDays = (now - (fact.lastActiveAt ?? now)) / DAY;
  return idleDays > IDLE_DAYS ? { reason: "idle", idleMonths: Math.floor(idleDays / 30) } : {};
}

export function selectProjectManagementRows(
  rows: readonly ProjectManagementRow[],
  options: { query: string; filter: ProjectManagementFilter; sort: ProjectManagementSort },
): ProjectManagementRow[] {
  const query = options.query.trim().toLowerCase();
  const byName = (left: ProjectManagementRow, right: ProjectManagementRow) =>
    left.project.name.localeCompare(right.project.name) || left.key.localeCompare(right.key);
  return rows
    .filter((row) => options.filter === "all" || row.reason)
    .filter(
      (row) =>
        !query ||
        [row.project.name, row.deviceLabel ?? "", ...row.project.roots.map((r) => r.rootPath)].some(
          (text) => text.toLowerCase().includes(query),
        ),
    )
    .sort((left, right) => {
      if (options.sort === "sessions")
        return (right.sessions ?? -1) - (left.sessions ?? -1) || byName(left, right);
      if (options.sort === "lastActive")
        return (right.lastActiveAt ?? -1) - (left.lastActiveAt ?? -1) || byName(left, right);
      return byName(left, right);
    });
}

export function summarizeUnusedProjects(rows: readonly ProjectManagementRow[]) {
  const count = (reason: ProjectUnusedReason) => rows.filter((row) => row.reason === reason).length;
  const summary = { missing: count("missing"), empty: count("empty"), idle: count("idle") };
  return { total: summary.missing + summary.empty + summary.idle, ...summary };
}

/** The confirmation dialog splits by device: local projects are soft-deleted, and remote projects are only removed from this machine. */
export function summarizeProjectRemoval(rows: readonly ProjectManagementRow[]) {
  const devices = new Map<
    string,
    { hostId: string; host?: RemoteProjectHost; label?: string; count: number }
  >();
  for (const row of rows) {
    const device = devices.get(row.project.hostId) ?? {
      hostId: row.project.hostId,
      ...(row.host ? { host: row.host } : {}),
      ...(row.deviceLabel ? { label: row.deviceLabel } : {}),
      count: 0,
    };
    device.count++;
    devices.set(row.project.hostId, device);
  }
  return {
    sessions: rows.reduce((sum, row) => sum + (row.sessions ?? 0), 0),
    devices: [...devices.values()].sort(
      (left, right) => Number(left.hostId !== "local") - Number(right.hostId !== "local"),
    ),
  };
}

/** Only this Host's soft-deleted projects are recoverable; a remote entry is not kept after removal, and re-adding goes through the remote project picker. */
export function selectRemovedProjects(tree: ProjectTree): VirtualProject[] {
  return tree.projects
    .filter((project) => project.deleted && project.hostId === "local" && !project.legacySingleRoot)
    .sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
}

/** The simple intl does not support plurals; when the count is 1 use the `<id>One` copy, and otherwise share the `{count}` copy. */
export function formatCountMessage(
  intl: {
    formatMessage(descriptor: { id: string }, values?: Record<string, string | number>): string;
  },
  id: string,
  count: number,
  values: Record<string, string | number> = {},
): string {
  return intl.formatMessage({ id: count === 1 ? `${id}One` : id }, { count, ...values });
}
