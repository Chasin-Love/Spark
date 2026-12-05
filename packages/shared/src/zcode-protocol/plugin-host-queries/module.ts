/**
 * The module manifest of plugin-host-queries (an architecture-governance managed module).
 * Scope: plugin host queries for extension process P2: private storage of sensitive options and plugins/readUserOptions (extension process section 16.7),
 * plugins/mentionItems (section 16.6); the wire format is in this directory, the CLI-side implementation is in adapters/bootstrap, and the App-side client is in services.
 * Spec: apps/spark-cli/docs/design/v2/plugin-compat.md "Sensitive Option Storage" and "Composer Mention Items".
 * Layer: app. When modifying requires, update architecture-policy.yaml in sync (the checker verifies that the two agree).
 */
export const pluginHostQueriesModule = {
  id: "plugin-host-queries",
  requires: ["services", "shared", "spark-cli"],
  provides: ["plugin-host-queries"],
  publicEntrypoints: [
    "contract.ts",
    "../../../../../apps/spark-cli/packages/adapters/src/config/plugin-secrets.adapter.ts",
    "../../../../../apps/spark-cli/packages/bootstrap/src/plugin-secrets.ts",
    "../../../../../apps/spark-cli/packages/bootstrap/src/zcode-protocol/plugin-user-options.ts",
    "../../../../../apps/spark-cli/packages/bootstrap/src/zcode-protocol/plugin-mention-items.ts",
    "../../../../services/src/spark-agent/pluginHostQueriesClient.ts",
  ],
} as const;
