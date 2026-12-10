import type { AppSettings } from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

/** Host-private assembly port: reads only the locally committed directory, forbids recursively reading settings or the network. */
export type WorkspaceSettingsProjection = Pick<
  AppSettings,
  "lastActiveWorkspace" | "lastWorkspaceSession" | "recentProjects" | "lastActiveTabIndex"
>;

export interface ISettingService {
  get(): Promise<AppSettings>;
  /** Writing the full connection map must pass the original snapshot and operation version; the service compares and increments the version inside the lock. */
  update(
    patch: Partial<AppSettings>,
    expectedAccountSettings?: Pick<
      AppSettings,
      | "providerFamilyDomain"
      | "providerFamilyConnectionSelections"
      | "providerFamilyDomainUpdatedAt"
    >,
  ): Promise<void>;
  /** Change the data base directory: copy data from old → new location, then persist the setting. */
  updateDataBaseDir(newDir: string | undefined): Promise<void>;
  /**
   * Reads the user's custom instructions (personalization) file `~/.spark/AGENTS.md`.
   * Returns empty content when the file is missing; filePath is for checking that it matches the path the Agent actually reads.
   */
  getUserInstructions(): Promise<{ content: string; filePath: string }>;
  /** Atomically writes the user's custom instructions (personalization) file, creating the `~/.spark` directory on demand. */
  saveUserInstructions(content: string): Promise<{ filePath: string }>;
}

export const ISettingService = createServiceDescriptor<ISettingService>(ServiceChannels.Setting);
