/**
 * The workspace-plugin-trust outward contract: the sole owner of project-directory plugin trust records.
 * Spec: docs/plugins/workspace-plugin-dir-trust.md.
 */
import type { ConfigResult } from "@spark/adapters/config";
import type { Logger, WorkspacePluginDiscovery } from "@spark/contracts";

export type WorkspacePluginTrustReasonCode =
  | "workspace_plugin_declaration_changed"
  | "workspace_plugin_trust_unavailable";

export interface WorkspacePluginTrustTarget {
  workingDirectory: string;
  workspaceIdentity?: string;
  env?: Record<string, string | undefined>;
}

export interface WorkspacePluginTrustContract {
  /**
   * Read the project candidate directories and this workspace trust records, handed to plugin discovery admission. Read-only; undefined when there are no candidates.
   * When the store cannot be read, treated as no trust (fail closed), only warn logged.
   */
  resolveWorkspacePluginDiscovery(
    input: WorkspacePluginTrustTarget & { configResult: ConfigResult; logger?: Logger },
  ): Promise<WorkspacePluginDiscovery | undefined>;
  /**
   * Write or revoke one trust, completed inside the file lock and returned after an atomic persist. On trust, the current declaration is re-read; a digest mismatch returns
   * declaration_changed and writes nothing. Idempotent: only the newest record is kept per plugin root. Affects only sessions created afterwards.
   */
  setWorkspacePluginTrust(
    input: WorkspacePluginTrustTarget & {
      pluginRoot: string;
      declarationDigest: string;
      trusted: boolean;
      userConfigPath?: string;
    },
  ): Promise<{ accepted: boolean; reasonCode?: WorkspacePluginTrustReasonCode }>;
}
