import { useEffect, useState } from "react";

/** How the Highspeed composer enters: activation plays the activation animation, restore shows the stable state directly. */
export type HighspeedComposerEntrance = "activation" | "restore";

function resolveEntrance(
  cardId: string | null,
  activationCardId: string | null,
): HighspeedComposerEntrance {
  return cardId !== null && cardId === activationCardId ? "activation" : "restore";
}

/**
 * Locks the entrance mode by cardId: the activation animation plays only when a one-time activation request registered by the host hits the current card,
 * and switching back to Task, snapshot restore and component remount are always restore (spec §9.2).
 * The request is consumed through a callback right after locking, so later remounts cannot read the request and therefore do not replay.
 */
export function useHighspeedComposerEntrance({
  cardId,
  activationCardId,
  onActivationApplied,
}: {
  cardId: string | null;
  activationCardId: string | null;
  onActivationApplied?: (cardId: string) => void;
}): HighspeedComposerEntrance {
  const [latch, setLatch] = useState(() => ({
    cardId,
    entrance: resolveEntrance(cardId, activationCardId),
  }));
  let current = latch;
  if (latch.cardId !== cardId) {
    // When the card identity changes, re-lock during render, so the new card does not first render for one frame with the old entrance mode.
    current = { cardId, entrance: resolveEntrance(cardId, activationCardId) };
    setLatch(current);
  }
  const appliedActivationCardId = current.entrance === "activation" ? current.cardId : null;
  useEffect(() => {
    if (appliedActivationCardId !== null) onActivationApplied?.(appliedActivationCardId);
  }, [appliedActivationCardId, onActivationApplied]);
  return current.entrance;
}
