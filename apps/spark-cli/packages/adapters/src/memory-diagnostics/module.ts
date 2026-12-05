/**
 * Module manifest of cli-memory-diagnostics (an architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker verifies that the two agree).
 */
export const cliMemoryDiagnosticsModule = {
  id: "cli-memory-diagnostics",
  requires: ["shared", "spark-cli", "agent-crash-diagnostic"],
  provides: ["cli-memory-diagnostics"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
