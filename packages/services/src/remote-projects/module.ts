/**
 * The remote-projects module manifest (an architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates that the two agree).
 */
export const remoteProjectsModule = {
  id: "remote-projects",
  requires: ["services", "shared", "project-storage"],
  provides: ["remote-projects"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
