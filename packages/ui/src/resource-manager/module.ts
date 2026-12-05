/** The existing Host sampling and UI display boundary of the Resource Manager; creates no new runtime owner. */
export const resourceManagerModule = {
  id: "resource-manager",
  requires: ["shared", "ui"],
  provides: ["resource-manager"],
  publicEntrypoints: ["ResourceManagerApp.tsx", "contract.ts", "resourceUsageView.ts"],
} as const;
