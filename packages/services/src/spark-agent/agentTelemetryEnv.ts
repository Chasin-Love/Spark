import { createHash } from "node:crypto";

export interface BuildAgentTelemetrySpawnEnvInput {
  telemetryEnv: Record<string, string>;
  deviceMid?: string;
  userId?: string;
  runtimeSurface: "desktop_local_host" | "remote_workspace_host";
}

export function buildAgentTelemetrySpawnEnv(
  input: BuildAgentTelemetrySpawnEnvInput,
): Record<string, string> {
  if (
    !input.telemetryEnv.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT &&
    !input.telemetryEnv.OTEL_EXPORTER_OTLP_ENDPOINT
  ) {
    return {};
  }
  const deviceMid = input.deviceMid?.trim();
  const userId = input.userId?.trim();
  return {
    ...input.telemetryEnv,
    ...(deviceMid ? { SPARK_TELEMETRY_DEVICE_MID: deviceMid } : {}),
    ...(userId
      ? {
          SPARK_TELEMETRY_IDENTITY_STATE: "authenticated",
          // The Desktop raw account is visible only at the Host credential boundary; the Agent receives only an unreadable subject,
          // so Traces can be correlated by user but never upload the account, email or login name.
          SPARK_TELEMETRY_USER_SUBJECT_ID: createHash("sha256")
            .update(userId)
            .digest("hex"),
        }
      : {
          SPARK_TELEMETRY_IDENTITY_STATE: deviceMid ? "anonymous" : "unknown",
        }),
    SPARK_TELEMETRY_RUNTIME_SURFACE: input.runtimeSurface,
  };
}
