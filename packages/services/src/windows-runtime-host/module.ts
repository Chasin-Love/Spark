/**
 * The windows-runtime-host module manifest (an architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates that the two agree).
 */
export const windowsRuntimeHostModule = {
  id: "windows-runtime-host",
  requires: ["services"],
  provides: ["windows-runtime-host"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
