import { zcodeProtocolMethods, sparkRuntimeCapabilitiesSchema } from "@spark/shared";
import type { ZCodeProtocolClient } from "./zcodeProtocolClient.js";

const checks = new WeakMap<object, Promise<void>>();

/** A Host update does not mean the remote CLI has updated; an old CLI strips the Plan field, so the executing end must be confirmed before sending. */
export function ensureIndependentPlanSupport(
  client: Pick<ZCodeProtocolClient, "request">,
): Promise<void> {
  const cached = checks.get(client);
  if (cached) return cached;
  const check = client
    .request(zcodeProtocolMethods.runtimeCapabilities, {}, sparkRuntimeCapabilitiesSchema)
    .then((result) => {
      if (result.independentPlanState !== true) throw new Error("proto.independentPlanUnsupported");
    })
    .catch((cause: unknown) => {
      checks.delete(client);
      throw new Error("proto.independentPlanUnsupported", { cause });
    });
  checks.set(client, check);
  return check;
}

// Probe only once per CLI instance; on failure a retry is allowed next time, and an old strict schema never gets the new field.
type CapabilityClient = Pick<ZCodeProtocolClient, "request">;
const discoveredCapabilities = new WeakMap<
  object,
  Promise<{ historyFirst?: boolean; pluginDiscoveryUi?: boolean; pluginExtensionSummary?: boolean }>
>();
function discoverCapabilities(client: CapabilityClient) {
  let result = discoveredCapabilities.get(client);
  if (!result) {
    result = client
      .request(zcodeProtocolMethods.runtimeCapabilities, {}, sparkRuntimeCapabilitiesSchema)
      .catch(() => {
        discoveredCapabilities.delete(client);
        return {};
      });
    discoveredCapabilities.set(client, result);
  }
  return result;
}
export async function supportsHistoryFirst(client: CapabilityClient): Promise<boolean> {
  return (await discoverCapabilities(client)).historyFirst === true;
}
export async function supportsPluginDiscoveryUi(client: CapabilityClient): Promise<boolean> {
  return (await discoverCapabilities(client)).pluginDiscoveryUi === true;
}
/** includeExtensionSummary of plugins/overview: the old CLI's parameter schema is strict, and one extra key rejects the whole request. */
export async function supportsPluginExtensionSummary(client: CapabilityClient): Promise<boolean> {
  return (await discoverCapabilities(client)).pluginExtensionSummary === true;
}

const genUiChecks = new WeakMap<object, Promise<void>>();
/** State must not fall back to splicing the user body; when unsupported, keep the draft and refuse to send. */
export function ensureGenUiContextSupport(
  client: Pick<ZCodeProtocolClient, "request">,
): Promise<void> {
  const cached = genUiChecks.get(client);
  if (cached) return cached;
  const check = client
    .request(zcodeProtocolMethods.runtimeCapabilities, {}, sparkRuntimeCapabilitiesSchema)
    .then((result) => {
      if (result.genUiContext !== true) throw new Error("proto.genUiContextUnsupported");
    })
    .catch((cause: unknown) => {
      genUiChecks.delete(client);
      throw new Error("proto.genUiContextUnsupported", { cause });
    });
  genUiChecks.set(client, check);
  return check;
}

const highspeedOwnerChecks = new WeakMap<object, Promise<boolean>>();
/** The old CLI's strict metadata does not recognize ownerKey; when unsupported, only the newly added field is removed and sending is kept. */
export function supportsHighspeedCardOwner(
  client: Pick<ZCodeProtocolClient, "request">,
): Promise<boolean> {
  const existing = highspeedOwnerChecks.get(client);
  if (existing) return existing;
  const check = client
    .request(zcodeProtocolMethods.runtimeCapabilities, {}, sparkRuntimeCapabilitiesSchema)
    .then((result) => result.highspeedCardOwner === true)
    .catch(() => {
      highspeedOwnerChecks.delete(client);
      return false;
    });
  highspeedOwnerChecks.set(client, check);
  return check;
}
