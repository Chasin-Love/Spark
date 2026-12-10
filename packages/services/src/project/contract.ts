import type {
  ProjectDirectories,
  ProjectTaskRef,
  ProjectTree,
  SaveProjectInput,
  VirtualProject,
} from "#src/project-storage/contract.js";
import { ServiceChannels } from "@spark/shared";
import type { FileEntry } from "@spark/shared";
import { createServiceDescriptor } from "#src/descriptors.js";
import type { ProjectDataDeleteResult, ProjectDataMeasure } from "#src/project/data/contract.js";
export type {
  ProjectDataDeleteResult,
  ProjectDataMeasure,
  ProjectDataPort,
  ProjectDataSession,
} from "#src/project/data/contract.js";
export { LEGACY_SINGLE_ROOT_PROJECT_PREFIX } from "#src/project-storage/contract.js";
export type {
  ProjectDirectories,
  ProjectTask,
  ProjectTaskRef,
  ProjectTree,
  SaveProjectInput,
  VirtualProject,
  ProjectRoot,
} from "#src/project-storage/contract.js";

/** The current Host's authoritative project service; remote calls it through the service proxy of the existing attachment. */
export interface IProjectService {
  /** Project directory picking only accesses the owning Host's file service; it does not build a workspace or start an Agent. */
  readDirectory(params?: {
    hostId?: string;
    path?: string;
    includeHidden?: boolean;
  }): Promise<{ path: string; entries: FileEntry[] }>;
  /** Config directories and project selection; the owning Host derives the primary-directory state and does not load tasks. */
  readProjects(params?: { includeDeleted?: boolean; hostId?: string }): Promise<VirtualProject[]>;
  /** Read-only projection of the SQLite snapshot and the owning Host's primary-directory state; no Agent is started for queries and no auto-archive is triggered. */
  readTree(params?: {
    includeDeleted?: boolean;
    includeDeletedTasks?: boolean;
    hostId?: string;
  }): Promise<ProjectTree>;
  /** Validate the directory exists before submitting; root changes do not touch existing task cwds. Restore must give the ID explicitly. */
  saveProject(input: SaveProjectInput): Promise<VirtualProject>;
  /** Idempotent soft-delete container, keeping task attribution and roots. */
  deleteProject(id: string, hostId?: string): Promise<void>;
  /** Undo soft delete: roots, primary directory, pin and order are restored as-is, with a sequence number on name clashes; directory existence is not validated (primary-directory state is still derived on read). */
  restoreProject(id: string, hostId?: string): Promise<VirtualProject>;
  /** Refused across hosts; when a root is missing, addMissingRoot must be explicit to atomically add and move it. */
  moveTask(input: {
    task: ProjectTaskRef;
    projectId: string;
    hostId?: string;
    addMissingRoot?: boolean;
  }): Promise<void>;
  reorderProjects(ids: string[], hostId?: string): Promise<void>;
  /** Freeze this creation's cwd and re-check the primary directory; refuse when a configured directory is invalid, and only create the default directory for empty projects or global tasks. */
  prepareSession(params?: {
    projectId?: string;
    hostId?: string;
    draftId?: string;
    reuseDraft?: boolean;
  }): Promise<ProjectDirectories>;
  /** Read-only measurement of the deletable data of local projects; remote reports project.data-local-only. Directories shared by projects in the same batch are counted only once. */
  measureProjectData(ids: string[], hostId?: string): Promise<{ projects: ProjectDataMeasure[] }>;
  /** Permanently delete the data of an already soft-deleted local project; when not soft-deleted, report project.data-requires-removed. */
  deleteProjectData(id: string, hostId?: string): Promise<ProjectDataDeleteResult>;
  /** Missing task = [], missing project / DB error must refuse. History tasks of a soft-deleted project can still be restored. */
  resolveSessionDirectories(task: ProjectTaskRef, hostId?: string): Promise<ProjectDirectories>;
}
export const IProjectService = createServiceDescriptor<IProjectService>(ServiceChannels.Project);
