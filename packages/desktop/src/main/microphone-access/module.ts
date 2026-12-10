/**
 * desktop-microphone-access module manifest (an architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates they agree).
 */
export const desktopMicrophoneAccessModule = {
  id: "desktop-microphone-access",
  requires: ["shared"],
  provides: ["desktop-microphone-access"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
