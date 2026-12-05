// Dependencies are kept in sync with architecture-policy.yaml; new files must belong to this managed boundary.
export const mobileUiModule = {
  id: "mobile-ui",
  requires: ["ui"],
  provides: ["mobile-ui"],
  publicEntrypoints: [
    "index.ts",
    "contract.ts",
    "DevicePlatformIcon.tsx",
    "SparkAppLogo.tsx",
    "bottom-sheet.tsx",
  ],
} as const;
