import { stat, readFile, realpath } from "node:fs/promises";
import type { WorkspaceHookTrustIdentityFs } from "./contract.js";
import { resolveWorkspaceHookTrustIdentity } from "./index.js";

// Example: the Host side adapts the read-only port with node:fs/promises to get a workspace's Trust identity.
const nodeFs: WorkspaceHookTrustIdentityFs = {
  readFile: (path) => readFile(path, "utf8"),
  realpath: (path) => realpath(path),
  stat: async (path) => {
    const info = await stat(path).catch(() => null);
    return info ? { isFile: info.isFile(), isDirectory: info.isDirectory() } : null;
  },
};

export async function exampleTrustIdentity(workspacePath: string, dataBaseDir: string) {
  return await resolveWorkspaceHookTrustIdentity({ workspacePath, dataBaseDir }, nodeFs);
}
