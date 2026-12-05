import type { Hook, SparkWorkspaceHookTrustGrantResult } from "@spark/shared";
import type { WorkspaceHookBundleSnapshotData } from "@spark/shared/workspace-hook-discovery";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

export interface IHooksService {
  /**
   * Load the workspace's hooks configuration
   */
  loadHooks(params: {
    workspaceIdentity?: string;
    workspacePath: string;
    /** The user scope of Source Settings reads only the user directory, and the anchor path must not be treated as a project. */
    scope?: "all" | "user";
  }): Promise<{
    hooks: Hook[];
    hooksEnabled: boolean;
    workspaceHookSnapshot?: WorkspaceHookBundleSnapshotData;
    /** true when the trust store file is corrupt/unreadable (fail-closed: all hooks are treated as not persistently trusted) */
    trustStoreCorrupt?: boolean;
  }>;

  /**
   * Save the hooks configuration
   */
  saveHooks(params: {
    workspaceIdentity?: string;
    workspacePath: string;
    scope?: "all" | "user";
    hooks: Hook[];
  }): Promise<void>;

  /**
   * Pre-trust of Workspace Hooks with no task/session.
   * The implementation must forward to the Agent authority to rediscover the canonical snapshot, and the service/UI must not write the store directly.
   */
  grantWorkspaceHookTrust?(params: {
    workspaceIdentity?: string;
    workspacePath: string;
    bundleDigest: string;
    hookDeclarationDigest: string;
  }): Promise<SparkWorkspaceHookTrustGrantResult>;
}

export const IHooksService = createServiceDescriptor<IHooksService>(ServiceChannels.Hooks);
