/**
 * The standard workspace-plugin-trust call example: when "trust" is clicked on the settings page, write the trust with the digest shown in the list.
 */
import type { WorkspacePluginTrustContract } from "./contract.js";

export async function exampleWorkspacePluginTrust(
  trust: WorkspacePluginTrustContract,
  shown: { pluginRoot: string; declarationDigest: string },
): Promise<boolean> {
  const result = await trust.setWorkspacePluginTrust({
    workingDirectory: "/Users/dev/project",
    pluginRoot: shown.pluginRoot,
    declarationDigest: shown.declarationDigest,
    trusted: true,
  });
  // declaration_changed means the declaration changed again after review; the caller should re-pull the list and let the user look once more.
  return result.accepted;
}
