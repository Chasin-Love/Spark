import {
  sparkProviderRefreshRegistryParamsSchema,
  sparkProviderUpdateAccountConfigParamsSchema,
  type SparkProviderRefreshRegistryResult,
  type SparkProviderUpdateAccountConfigResult,
} from "@spark/shared";
import { parseProcessAccountProviderConfigSnapshot } from "../app/process-provider-registry-runtime.js";
import {
  parseParams,
  ProtocolRequestError,
  type ZCodeProtocolAgentServerContext,
} from "./server-types.js";

/**
 * Update the process-level Account Provider Config.
 *
 * This protocol passes the Account Overlay and its state; API Key, JWT and dynamic Headers are handled by the request-time auth protocol.
 */
export async function updateAccountProviderConfig(
  context: ZCodeProtocolAgentServerContext,
  params: unknown,
): Promise<SparkProviderUpdateAccountConfigResult> {
  const envelope = parseParams(sparkProviderUpdateAccountConfigParamsSchema, params);
  const snapshot = parseProcessAccountProviderConfigSnapshot(envelope);
  if (!context.deps.syncAccountProviderConfig) {
    throw new ProtocolRequestError(-32018, "Account Provider Config runtime is not configured");
  }
  const changed = await context.deps.syncAccountProviderConfig(snapshot);
  return {
    receivedRevision: snapshot.revision,
    providerCount: snapshot.providers.keys().length,
    status: changed ? "received" : "unchanged",
  };
}

/**
 * Make the current Worker re-read its own Personal/Account Config Store.
 *
 * This request only triggers a Worker-local refresh and accepts no Desktop Registry snapshot, avoiding re-sinking the remote Environment
 * Provider authority back into the Host. The execution entry calls it before the ACK, closing the window where a post-Provisioning existing
 * Worker still holds the old Registry.
 */
export async function refreshProviderRegistry(
  context: ZCodeProtocolAgentServerContext,
  params: unknown,
): Promise<SparkProviderRefreshRegistryResult> {
  const envelope = sparkProviderRefreshRegistryParamsSchema.parse(params);
  if (!context.deps.refreshProviderRegistry) {
    throw new ProtocolRequestError(-32019, "Provider Registry refresh is not configured");
  }
  await context.deps.refreshProviderRegistry(envelope.reason);
  return { refreshed: true };
}
