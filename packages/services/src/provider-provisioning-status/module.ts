/**
 * provider-provisioning-status module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in sync (the checker validates they agree).
 */
export const providerProvisioningStatusModule = {
  id: "provider-provisioning-status",
  requires: ["services", "shared"],
  provides: ["provider-provisioning-status-service"],
  publicEntrypoints: ["index.ts", "contract.ts", "node.ts"],
} as const;
