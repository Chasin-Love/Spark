/**
 * The window-project-directory module manifest (an architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates that the two agree).
 */
export const windowProjectDirectoryModule = {
  id: "window-project-directory",
  requires: ["project", "remote-projects", "rpc", "services", "shared"],
  provides: ["window-project-directory"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
