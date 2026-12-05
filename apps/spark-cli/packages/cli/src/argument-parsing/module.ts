/**
 * Module manifest of cli-arguments (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const cliArgumentsModule = {
  id: "cli-arguments",
  requires: [],
  provides: ["cli-arguments"],
  publicEntrypoints: ["../arguments.ts", "contract.ts"],
} as const;
