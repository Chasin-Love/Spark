import { requiresRequestVerification, type RequestVerificationConfig } from "./contract.js";

/** The Host first decides whether the account needs interaction, then decides delivery with the same config snapshot it read. */
export function exampleRequestVerificationPolicy(snapshot: RequestVerificationConfig): boolean {
  return requiresRequestVerification({ mode: "start-plan" }, snapshot);
}
