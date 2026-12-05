import { createHash } from "node:crypto";
import { buildRemoteEnvironmentKey, type RemoteTarget } from "@spark/shared";

/** Remote environments of the same spec must not be merged; only the hash of the canonical environment identity is passed, and raw addresses never enter the telemetry side channel. */
export function resolveResourceTelemetryEnvironmentKey(
  target: RemoteTarget,
  serverId?: string,
): string {
  const environment = target.kind === "server" && serverId ? { ...target, serverId } : target;
  return createHash("sha256").update(buildRemoteEnvironmentKey(environment)).digest("hex");
}
