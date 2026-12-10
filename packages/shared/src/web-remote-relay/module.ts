// Dependencies are synced with architecture-policy.yaml; new files must belong to this managed boundary.
export const webRemoteRelayModule = {
  id: "web-remote-relay",
  requires: [],
  provides: ["web-remote-relay"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
