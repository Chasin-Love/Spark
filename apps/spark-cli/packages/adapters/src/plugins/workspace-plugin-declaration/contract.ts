/**
 * The external contract of workspace-plugin-declaration: the declaration digest and discovery admission of project directory plugins.
 * Spec: docs/plugins/workspace-plugin-dir-trust.md.
 */
import type { PluginWorkspaceTrust, WorkspacePluginDiscovery } from "@spark/contracts";

/** Reads text; returns undefined if the file does not exist, and throws other errors upward.*/
export type WorkspacePluginTextReader = (path: string) => Promise<string | undefined>;

export interface WorkspacePluginDeclarationContract {
  /** The key of the plugin root relative to the workspace directory (\`/\` separated); pure computation, no IO.*/
  workspacePluginRootKey(workspaceRoot: string, rootPath: string): string;
  /**
   * Reads the disk directly to inspect a project plugin directory and compute the declaration digest, for re-verification at trust write time. Read-only, and executes no plugin code.
   * Returns undefined when there is no usable manifest in the directory.
   */
  inspectWorkspacePluginRoot(input: {
    workspaceRoot: string;
    rootPath: string;
  }): Promise<{ pluginName: string; pluginRoot: string; declarationDigest: string } | undefined>;
}

export type { PluginWorkspaceTrust, WorkspacePluginDiscovery };
