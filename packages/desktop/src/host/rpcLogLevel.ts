import { SPARK_AGENT_PROVIDER_NOT_READY_CODE } from "@spark/shared";

type RpcLogLevel = "debug" | "info" | "warn";

/**
 * The host used to route all RPC logs to error, making the main log look as if every RPC failed.
 * Here a minimal grading by message content: FAIL logs warn, high-frequency output polling successes log debug, everything else logs info.
 */
export function resolveRpcLogLevel(message: string, ...args: unknown[]): RpcLogLevel {
  // Background details are read once per second, and success logs would keep landing on disk; only this query's success level is lowered, failure diagnostics are kept.
  if (message.startsWith("[rpc:call] spark-agent.backgroundBashOutputV4 OK (")) return "debug";
  // Voice input sends an audio chunk every 100ms, so success logs would match the audio stream's magnitude; failures and start/finish/cancel are kept.
  if (message.startsWith("[rpc:call] voice-input.sendAudio OK (")) return "debug";

  // When a workspace binds for the first time, the provider registry syncs after the runtime identity query;
  // this explicit error-coded failure is a startup handshake state, not a service degradation, avoiding one warn per workspace.
  if (
    message.includes("forge-session.getWorkspaceRuntimeIdentity FAIL") &&
    args.some(
      (arg) =>
        typeof arg === "object" &&
        arg !== null &&
        "code" in arg &&
        (arg as { code?: unknown }).code === SPARK_AGENT_PROVIDER_NOT_READY_CODE,
    )
  ) {
    return "info";
  }

  return message.includes(" FAIL ") ? "warn" : "info";
}
