/**
 * The module manifest of windows-git-bash-discovery (an architecture-governance managed module).
 * Layer: adapters. When modifying requires, update architecture-policy.yaml in sync (the checker verifies that the two agree).
 */
export const windowsGitBashDiscoveryModule = {
  id: "windows-git-bash-discovery",
  requires: [],
  provides: ["windows-git-bash-discovery"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
