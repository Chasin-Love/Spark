import { zcodeProtocolMethods, sparkRuntimeCapabilitiesSchema } from "@spark/shared";
import type { ZCodeProtocolClient } from "../zcodeProtocolClient.js";

const residentRowsChecks = new WeakMap<object, Promise<boolean>>();
/** An old CLI's rowsRange strips residency and cold-recovers; forward a read-only hot-session request only after confirming the executing side knows it. */
export function supportsResidentRowsRange(
  client: Pick<ZCodeProtocolClient, "request">,
): Promise<boolean> {
  const existing = residentRowsChecks.get(client);
  if (existing) return existing;
  const check = client
    .request(zcodeProtocolMethods.runtimeCapabilities, {}, sparkRuntimeCapabilitiesSchema)
    .then((result) => result.residentRowsRange === true)
    .catch(() => {
      residentRowsChecks.delete(client);
      return false;
    });
  residentRowsChecks.set(client, check);
  return check;
}
