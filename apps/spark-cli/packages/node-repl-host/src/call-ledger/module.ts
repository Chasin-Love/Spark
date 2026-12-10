/**
 * Module manifest of node-repl-call-ledger (architecture-governance managed module).
 * Layer: adapters (opens a local socket). When changing requires, update architecture-policy.yaml in sync (the checker validates they match).
 */
export const nodeReplCallLedgerModule = {
  id: "node-repl-call-ledger",
  requires: ["spark-cli"],
  provides: ["node-repl-call-ledger"],
  publicEntrypoints: ["contract.ts"],
} as const;
