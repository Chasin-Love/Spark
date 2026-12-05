import type { SessionExecutionContract, SessionResidencyFinalizationOwner } from "./contract.js";

/** Use the existing record; a lease is no basis for busy/idle or command admission. */
export function finalizeSession<T>(
  contract: SessionExecutionContract,
  record: SessionResidencyFinalizationOwner,
  finalize: () => Promise<T>,
) {
  return contract.runWithSessionResidencyFinalization(record, finalize);
}
