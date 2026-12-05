/**
 * The standard call example of workspace-plugin-declaration: before a trust write, recompute the digest from the current on-disk content and then compare.
 */
import type { WorkspacePluginDeclarationContract } from "./contract.js";

export async function exampleWorkspacePluginDeclaration(
  contract: WorkspacePluginDeclarationContract,
  reviewedDigest: string,
): Promise<boolean> {
  const current = await contract.inspectWorkspacePluginRoot({
    workspaceRoot: "/Users/dev/project",
    rootPath: "/Users/dev/project/plugins/demo",
  });
  return current?.declarationDigest === reviewedDigest;
}
