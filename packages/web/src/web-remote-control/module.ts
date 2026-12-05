// keep dependencies in sync with architecture-policy.yaml; new files must belong to this managed boundary.
export const webRemoteControlModule = {
  id: "web-remote-control",
  requires: ["client", "mobile-ui", "shared", "ui", "web", "web-auth", "web-remote-relay"],
  provides: ["web-remote-control"],
  publicEntrypoints: [
    "index.ts",
    "contract.ts",
    "views.ts",
    "adapters/webRemoteControlThemeSeed.ts",
  ],
} as const;
