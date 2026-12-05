// Permanently delete project data (Settings -> Projects, "also delete Spark data").
// Spec: docs/superpowers/specs/2026-10-24-project-management.md, "Permanently delete data".
import { z } from "zod";
import type { ProjectRepositoryContract } from "#src/project-storage/contract.js";
import type { ProjectDataRepositoryContract } from "#src/project-storage/index.js";
import type { IProjectService } from "#src/project/contract.js";
import type {
  ProjectDataMeasure,
  ProjectDataPort,
  ProjectDataSession,
} from "#src/project/data/contract.js";

const idsSchema = z.array(z.string().min(1)).min(1);

/**
 * Deletable directories of each project = roots U session cwds, minus directories still used as a root by projects outside the scope or as a cwd by
 * tasks outside the scope (memory and checkpoints of shared directories are kept). A directory shared by multiple projects in the same batch is assigned only to the first.
 * Must be called before deleting task rows: candidate cwds come from the project's existing task rows.
 */
function deletableDirectories(
  repository: ProjectRepositoryContract,
  rows: ProjectDataRepositoryContract,
  scope: readonly string[],
  extraInUse: readonly string[] = [],
): Map<string, string[]> {
  const inScope = new Set(scope);
  const projects = repository.readTree({ includeDeleted: true, includeTasks: false }).projects;
  const inUse = new Set([
    ...projects
      // Soft-deleted projects also count: they can be restored, so keep shared-directory data rather than lose it (2026-10-25 ruling).
      .filter((project) => !inScope.has(project.id))
      .flatMap((project) => project.roots.map((root) => root.rootPath)),
    ...rows
      .readTaskDirectories()
      .filter((task) => task.projectId === null || !inScope.has(task.projectId))
      .map((task) => task.cwd),
    ...extraInUse,
  ]);
  const assigned = new Set<string>();
  return new Map(
    scope.map((id) => {
      const project = projects.find((entry) => entry.id === id);
      const candidates = [
        ...(project?.roots.map((root) => root.rootPath) ?? []),
        ...rows.readProjectTaskRefs(id).map((task) => task.cwd),
      ];
      const directories = [...new Set(candidates)].filter(
        (path) => !inUse.has(path) && !assigned.has(path),
      );
      for (const path of directories) assigned.add(path);
      return [id, directories];
    }),
  );
}

export function createProjectDataCommands(options: {
  repository(): Promise<ProjectRepositoryContract>;
  ownerHostId?: string;
  data?: { port: ProjectDataPort; repository(): Promise<ProjectDataRepositoryContract> };
  changed(): Promise<void>;
}): Pick<IProjectService, "measureProjectData" | "deleteProjectData"> {
  // Data is deleted only locally: a remote project's data lives on its device, and the Source Server itself does not open this path either.
  const requireLocal = (hostId?: string) => {
    const owner = options.ownerHostId ?? "local";
    if (owner !== "local" || (hostId && hostId !== owner))
      throw new Error("project.data-local-only");
    if (!options.data) throw new Error("project.data-unavailable");
    return options.data;
  };
  return {
    async measureProjectData(ids, hostId) {
      idsSchema.parse(ids);
      const data = requireLocal(hostId);
      const repository = await options.repository();
      const rows = await data.repository();
      const directories = deletableDirectories(repository, rows, ids);
      const sessions = new Map<string, ProjectDataSession[]>(
        ids.map((id) => [
          id,
          rows
            .readProjectTaskRefs(id)
            .map((task) => ({ sessionId: task.taskId, workspacePath: task.workspacePath })),
        ]),
      );
      const measured = await data.port.measure({
        sessions: [...sessions.values()].flat(),
        directories: [...directories.values()].flat(),
      });
      const sessionBytes = new Map(
        measured.sessions.map((entry) => [entry.sessionId, entry.bytes]),
      );
      const directoryBytes = new Map(measured.directories.map((entry) => [entry.path, entry]));
      const projects: ProjectDataMeasure[] = ids.map((id) => {
        const own = (directories.get(id) ?? []).map((path) => directoryBytes.get(path));
        return {
          id,
          sessions: sessions.get(id)!.length,
          sessionBytes: sessions
            .get(id)!
            .reduce((sum, session) => sum + (sessionBytes.get(session.sessionId) ?? 0), 0),
          memoryBytes: own.reduce((sum, entry) => sum + (entry?.memoryBytes ?? 0), 0),
          checkpointBytes: own.reduce((sum, entry) => sum + (entry?.checkpointBytes ?? 0), 0),
        };
      });
      return { projects };
    },

    async deleteProjectData(id, hostId) {
      z.string().min(1).parse(id);
      const data = requireLocal(hostId);
      const repository = await options.repository();
      const rows = await data.repository();
      const project = repository
        .readTree({ includeDeleted: true, includeTasks: false })
        .projects.find((entry) => entry.id === id);
      if (!project) throw new Error("project.not-found");
      // Only delete removed projects: this guarantees a project still in use in the sidebar is never deleted.
      if (!project.deleted) throw new Error("project.data-requires-removed");
      const tasks = rows.readProjectTaskRefs(id);
      const sessions = await data.port.purgeSessions(
        tasks.map((task) => ({ sessionId: task.taskId, workspacePath: task.workspacePath })),
      );
      const deleted = new Set(sessions.deleted.map((entry) => entry.sessionId));
      const deletedTasks = tasks.filter((task) => deleted.has(task.taskId));
      // Kept sessions still use their own cwd: their memory and checkpoints must not be deleted.
      const survivors = tasks.filter((task) => !deleted.has(task.taskId)).map((task) => task.cwd);
      // Fix reason: directories used to be computed after deleting task rows, so cwds unique to deleted tasks (e.g. old directories before a roots change)
      // disappeared from the candidates and their memory and checkpoints were permanently missed. At this point the task rows are all still present.
      const directories = deletableDirectories(repository, rows, [id], survivors).get(id) ?? [];
      const folders = directories.length
        ? await data.port.purgeDirectories(directories)
        : { bytes: 0, failed: [] };
      // Host rows are touched only after the CLI has deleted its rows; sessions the CLI failed on keep their rows as-is, findable on retry.
      if (folders.failed.length) {
        // Fix reason: after a directory deletion failed, task rows and the project row used to be deleted anyway, and retries only got project.not-found, leaving residue that could never be deleted.
        // Only hide those rows and keep the project soft-deleted; retries recompute the failed directories from them.
        rows.markTasksDeleted(deletedTasks);
      } else {
        rows.purgeTasks(deletedTasks);
        rows.purgeProjectIfUnreferenced(id);
      }
      await options.changed();
      return {
        freedBytes: sessions.deleted.reduce((sum, entry) => sum + entry.bytes, 0) + folders.bytes,
        deletedSessions: sessions.deleted.length,
        runningSessions: sessions.kept.filter((entry) => entry.reason === "running").length,
        referencedSessions: sessions.kept.filter((entry) => entry.reason === "referenced").length,
        failed: sessions.failed.length + folders.failed.length,
      };
    },
  };
}
