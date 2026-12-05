/**
 * The cli-official-command-endpoint module manifest (architecture-governance managed module).
 * Layer: adapters. When changing requires, update architecture-policy.yaml in step (the checker validates the two agree).
 */
export const cliOfficialCommandEndpointModule = {
  id: "cli-official-command-endpoint",
  requires: ["shared", "spark-cli"],
  provides: ["cli-official-command-endpoint"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
