/**
 * Standard call example of remote-resident-rows-range: before forwarding a read-only hot-session rowsRange, the Host first confirms the executing side's capability.
 */
import type { ZCodeProtocolClient } from "../zcodeProtocolClient.js";
import { supportsResidentRowsRange } from "./contract.js";

export async function exampleResidentRowsRange(
  client: Pick<ZCodeProtocolClient, "request">,
): Promise<"forward" | "reject"> {
  // An old CLI strips residency and cold-recovers; when unsupported the Host rejects directly and does not forward.
  return (await supportsResidentRowsRange(client)) ? "forward" : "reject";
}
