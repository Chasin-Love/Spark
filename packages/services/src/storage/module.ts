/**
 * Storage module manifest: disk usage scanning and cleanup for "Storage management" on the settings page.
 * The dependency declaration stays consistent with architecture-policy.yaml; only contract.ts is exposed externally.
 */
export const storageModule = {
  id: "storage",
  requires: ["shared", "rpc", "services"],
  provides: ["storage-service"],
  publicEntrypoints: ["contract.ts"],
} as const;
