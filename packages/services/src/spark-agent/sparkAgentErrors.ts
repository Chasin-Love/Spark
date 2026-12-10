// The raw -32602 text comes from the old Agent schema; after crossing RPC the UI cannot identify a missing capability from a volatile string.
// ChannelClient keeps error.code, so a stable code drives the settings page to stop status-only polling.
export const SPARK_AGENT_MCP_STATUS_MODE_UNSUPPORTED_ERROR_CODE =
  "SPARK_AGENT_MCP_STATUS_MODE_UNSUPPORTED";

export class SparkAgentMcpStatusModeUnsupportedError extends Error {
  readonly code = SPARK_AGENT_MCP_STATUS_MODE_UNSUPPORTED_ERROR_CODE;

  constructor() {
    super("The connected Spark Agent does not support MCP status-only refresh");
    this.name = "SparkAgentMcpStatusModeUnsupportedError";
  }
}

export function isSparkAgentMcpStatusModeUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  return (error as { code?: unknown }).code === SPARK_AGENT_MCP_STATUS_MODE_UNSUPPORTED_ERROR_CODE;
}

export const SPARK_AGENT_MODEL_SELECTION_BASIS_UNSUPPORTED_ERROR_CODE =
  "SPARK_AGENT_MODEL_SELECTION_BASIS_UNSUPPORTED";

/** Selection check when the old CLI does not support admission; sending must not be restored by stripping the basis. */
export class SparkAgentModelSelectionBasisUnsupportedError extends Error {
  readonly code = SPARK_AGENT_MODEL_SELECTION_BASIS_UNSUPPORTED_ERROR_CODE;

  constructor(cause?: unknown) {
    super("The target CLI cannot safely accept this input. Upgrade the target CLI and retry.", {
      cause,
    });
    this.name = "ModelSelectionBasisUnsupportedError";
  }
}

export function isSparkAgentModelSelectionBasisUnsupportedError(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    (error as { code?: unknown }).code === SPARK_AGENT_MODEL_SELECTION_BASIS_UNSUPPORTED_ERROR_CODE
  );
}
