import type { StartManagedWorktreeCreationResult } from "./contract.js";

// Example: after launching creation, on success only the creation record ID is obtained; progress is read from the creation records pushed by the Host.
export function exampleCreationId(result: StartManagedWorktreeCreationResult): string | null {
  return result.ok ? result.creationId : null;
}
