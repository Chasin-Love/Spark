import { forgeProtocolMethods, sparkRuntimeCapabilitiesSchema } from "@spark/shared";
import type { ForgeProtocolClient } from "../forgeProtocolClient.js";

const residentRowsChecks = new WeakMap<object, Promise<boolean>>();
/** An old CLI's rowsRange strips residency and cold-recovers; forward a read-only hot-session request only after confirming the executing side knows it. */
export function supportsResidentRowsRange(
  client: Pick<ForgeProtocolClient, "request">,
): Promise<boolean> {
  const existing = residentRowsChecks.get(client);
  if (existing) return existing;
  const check = client
    .request(forgeProtocolMethods.runtimeCapabilities, {}, sparkRuntimeCapabilitiesSchema)
    .then((result) => result.residentRowsRange === true)
    .catch(() => {
      residentRowsChecks.delete(client);
      return false;
    });
  residentRowsChecks.set(client, check);
  return check;
}
