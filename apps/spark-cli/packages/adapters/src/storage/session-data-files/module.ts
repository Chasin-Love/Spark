/**
 * The cli-session-data-files module manifest (an architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml at the same time (the checker verifies the two are consistent).
 */
export const cliSessionDataFilesModule = {
  id: "cli-session-data-files",
  requires: [],
  provides: ["cli-session-data-files"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
