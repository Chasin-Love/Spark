/**
 * extension-host module manifest (architecture-governance managed module).
 * adapters layer: extension process entry, registry, ctx runtime; Main-side supervisor (crash budget, liveness probe, environment variable allowlist, reload).
 */
export const extensionHostModule = {
  id: "extension-host",
  requires: ["extension-host-protocol", "mcp-apps-protocol", "rpc", "desktop"],
  provides: ["extension-host-process", "extension-host-supervisor"],
  publicEntrypoints: ["index.ts", "contract.ts", "../main/extensionHostSupervisor.ts"],
} as const;
