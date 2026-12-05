import type { GitWorktreeRepo } from "./contract.js";

// Example: the Host orchestration completes the task occupancy check before deletion, then calls the git-layer delete, and hands the structured error to the UI.
export async function exampleRemove(repo: GitWorktreeRepo, path: string): Promise<string> {
  const result = await repo.remove({ path });
  return result.ok ? "removed" : result.error.code;
}
