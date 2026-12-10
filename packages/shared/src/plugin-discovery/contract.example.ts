import { pluginInstallRequestPayloadSchema } from "./contract.js";
/** The client shows only validated official IDs and the requested action, and does not receive download addresses. */
export function readInstallCard(payload: unknown) {
  return pluginInstallRequestPayloadSchema.safeParse(payload);
}
