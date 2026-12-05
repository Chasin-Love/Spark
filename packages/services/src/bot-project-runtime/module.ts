/**
 * Manifest of the bot-project-runtime module (a module managed by architecture-governance).
 * Layer: app. When modifying requires, update architecture-policy.yaml at the same time (the checker verifies the two are consistent).
 */
export const botProjectRuntimeModule = {
  id: "bot-project-runtime",
  requires: ["services", "shared", "remote-projects"],
  provides: ["bot-project-runtime"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
