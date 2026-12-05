import type { IProjectService, ProjectDirectories } from "#src/project/contract.js";
import type { IRemoteProjectService, RemoteProjectHost } from "#src/remote-projects/contract.js";
import type { WindowHostRemoteWorkspaceDescriptor } from "@spark/shared";
export type { ProjectDirectories, WindowHostRemoteWorkspaceDescriptor };
export interface ProjectNavigationRequest {
  projectId?: string | null;
  hostId?: string;
  draftId?: string;
  reuseDraft?: boolean;
  task?: { taskId: string; workspaceKey: string };
}
export interface ProjectNavigationResult extends ProjectDirectories {
  hostId: string;
  /** Returned by window Registry admission; locally there is no remote descriptor. */
  remote?: WindowHostRemoteWorkspaceDescriptor;
}
export interface ProjectNavigationPort {
  projectService: Pick<
    IProjectService,
    "readProjects" | "readTree" | "prepareSession" | "resolveSessionDirectories"
  >;
  remoteProjectService: Pick<IRemoteProjectService, "readDirectory">;
  readConnectionOwner(hostId: string): object | undefined;
  /** Reuses only online physical connections; awaits assertCurrent before the Registry commit, and on failure reclaims only its own provisional scope. */
  openRemoteWorkspace(input: {
    host: RemoteProjectHost;
    directories: ProjectDirectories;
    owner: object;
    assertCurrent(): Promise<void>;
  }): Promise<WindowHostRemoteWorkspaceDescriptor>;
}
/** The Window Host handles directory resolution and admission; main does not interpret project/task and does not create physical connections. */
export interface ProjectWorkspaceNavigation {
  prepare(request: ProjectNavigationRequest): Promise<ProjectNavigationResult>;
}
