/**
 * The module manifest of sqlite-migrations (an architecture-governance managed module).
 * Layer: adapters. When modifying requires, update architecture-policy.yaml in sync (the checker verifies that the two agree).
 */
export const sqliteMigrationsModule = {
  id: "sqlite-migrations",
  requires: [],
  provides: ["sqlite-migrations"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
