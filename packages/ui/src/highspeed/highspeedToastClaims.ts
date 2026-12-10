const fallbackToastClaimsByCommandId = new Set<string>();
const cardInvalidationClaims = new Set<string>();

/**
 * A degradation event may be observed several times because of snapshot replay or SessionPane remounting; a module-level claim ensures the Toast is shown only once.
 */
export function claimHighspeedFallbackToast(sourceCommandId: string): boolean {
  if (fallbackToastClaimsByCommandId.has(sourceCommandId)) return false;
  fallbackToastClaimsByCommandId.add(sourceCommandId);
  return true;
}

/** Highspeed fallback or error terminal states are replayed with the snapshot; the same failure fact sends only one invalidation instruction to the card owner. */
export function claimHighspeedCardInvalidation(sourceCommandId: string): boolean {
  if (cardInvalidationClaims.has(sourceCommandId)) return false;
  cardInvalidationClaims.add(sourceCommandId);
  return true;
}

/** Release the claim when the local service call throws, so the next snapshot can retry. */
export function releaseHighspeedCardInvalidation(sourceCommandId: string): void {
  cardInvalidationClaims.delete(sourceCommandId);
}
