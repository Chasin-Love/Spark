/**
 * The voice-input module manifest (an architecture-governance managed module).
 * Layers: contract < domain (failure classification pure functions) < adapters (microphone PCM capture) < ui (hook and components).
 * When changing requires, update architecture-policy.yaml in sync (the checker verifies the two are consistent).
 */
export const voiceInputModule = {
  id: "voice-input",
  requires: ["services", "shared", "ui", "shortcuts"],
  provides: ["voice-input"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
