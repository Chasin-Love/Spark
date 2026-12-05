/**
 * The module manifest of remote-input-prediction (an architecture-governance managed module).
 * Scope: the v4 wire format of phone remote control input prediction (this directory), the Host-side switch and the CLI-side read-only query implementation.
 * Layer: app. When modifying requires, update architecture-policy.yaml in sync (the checker verifies the two agree).
 */
export const remoteInputPredictionModule = {
  id: "remote-input-prediction",
  requires: ["shared", "spark-cli"],
  provides: ["remote-input-prediction"],
  publicEntrypoints: [
    "contract.ts",
    "../../../../services/src/spark-agent/inputPredictionSwitch.ts",
    "../../../../../apps/spark-cli/packages/bootstrap/src/zcode-protocol/input-prediction-handler.ts",
    "../../../../../apps/spark-cli/packages/core/src/runtime/methods/input-prediction-sidecar.ts",
  ],
} as const;
