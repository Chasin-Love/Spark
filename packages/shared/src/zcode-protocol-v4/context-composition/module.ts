/**
 * The module manifest of context-composition (an architecture-governance managed module).
 * Scope: the v4 wire format of context composition (this directory), CLI-side classification/dry run/revision number/protocol handling, App-side query and notification.
 * Spec: apps/spark-cli/docs/design/v2/model/context-composition.md.
 * Layer: app. When modifying requires, update architecture-policy.yaml in sync (the checker verifies the two agree).
 */
export const contextCompositionModule = {
  id: "context-composition",
  requires: ["rpc", "services", "shared", "tool-discovery", "spark-cli"],
  provides: ["context-composition"],
  publicEntrypoints: [
    "contract.ts",
    "../../../../../apps/spark-cli/packages/core/src/runtime/context-composition/index.ts",
    "../../../../../apps/spark-cli/packages/core/src/runtime/context-composition/state.ts",
    "../../../../../apps/spark-cli/packages/core/src/runtime/context-composition/query.ts",
    "../../../../../apps/spark-cli/packages/core/src/runtime/context-composition/classifier.ts",
    "../../../../../apps/spark-cli/packages/core/src/runtime/context-composition/items.ts",
    "../../../../../apps/spark-cli/packages/bootstrap/src/zcode-protocol/context-composition/index.ts",
    "../../../../../apps/spark-cli/packages/bootstrap/src/zcode-protocol/context-composition/tracker.ts",
    "../../../../services/src/spark-agent/contextCompositionClient.ts",
  ],
} as const;
