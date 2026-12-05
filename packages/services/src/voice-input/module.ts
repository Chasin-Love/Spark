/**
 * Manifest of the voice-input-service module (a module managed by architecture-governance).
 * Layer: adapters (HTTP + WebSocket IO). When modifying requires, update architecture-policy.yaml at the same time.
 */
export const voiceInputServiceModule = {
  id: "voice-input-service",
  requires: ["services", "shared", "rpc"],
  provides: ["voice-input-service"],
  publicEntrypoints: ["index.ts", "contract.ts", "node.ts"],
} as const;
