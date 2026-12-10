import type { Event } from "@spark/rpc";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "#src/descriptors.js";
import type { IProjectService } from "#src/project/contract.js";
import type { IRemoteProjectService } from "#src/remote-projects/contract.js";

export interface IWindowProjectChangesService {
  getCapabilities(): Promise<{ version: 1 }>;
  onDidChange: Event<void>;
}

/** A whole-group selection, to avoid mixing window projects with Source member directories or broadcasts. */
export interface WindowProjectDirectoryServices {
  projectService: IProjectService;
  remoteProjectService: IRemoteProjectService;
  changesService: IWindowProjectChangesService;
}

export const IWindowProjectService = createServiceDescriptor<IProjectService>(
  ServiceChannels.WindowProject,
);
export const IWindowRemoteProjectService = createServiceDescriptor<IRemoteProjectService>(
  ServiceChannels.WindowRemoteProjects,
);
export const IWindowProjectChangesService = createServiceDescriptor<IWindowProjectChangesService>(
  ServiceChannels.WindowProjectChanges,
);
