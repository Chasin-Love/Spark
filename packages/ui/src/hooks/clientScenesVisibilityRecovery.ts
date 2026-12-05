type VisibilityDocument = Pick<
  Document,
  "visibilityState" | "addEventListener" | "removeEventListener"
>;

/** Page Visibility recovery coordinator: the same authority can have several React consumers, and each reopen runs only one callback. */
export function createClientScenesVisibilityRecovery(documentTarget: VisibilityDocument) {
  const activeRevalidators = new Map<object, Set<() => void>>();
  const handledGenerations = new WeakMap<object, number>();
  let listening = false;
  let rendererWasHidden = false;
  let reopenGeneration = 0;

  const handleVisibilityChange = () => {
    if (documentTarget.visibilityState === "hidden") {
      rendererWasHidden = true;
      return;
    }
    if (!rendererWasHidden) return;
    rendererWasHidden = false;
    reopenGeneration += 1;

    for (const [authority, revalidators] of activeRevalidators) {
      const revalidate = revalidators.values().next().value;
      if (!revalidate) continue;
      handledGenerations.set(authority, reopenGeneration);
      revalidate();
    }
  };

  return {
    subscribe(authority: object, revalidate: () => void): () => void {
      if (!listening) {
        listening = true;
        rendererWasHidden = documentTarget.visibilityState === "hidden";
        documentTarget.addEventListener("visibilitychange", handleVisibilityChange);
      }

      const revalidators = activeRevalidators.get(authority) ?? new Set<() => void>();
      revalidators.add(revalidate);
      activeRevalidators.set(authority, revalidators);
      const handledGeneration = handledGenerations.get(authority);
      if (handledGeneration === undefined) {
        handledGenerations.set(authority, reopenGeneration);
      } else if (handledGeneration < reopenGeneration) {
        handledGenerations.set(authority, reopenGeneration);
        revalidate();
      }

      return () => {
        // The renderer may be hidden/shown while no Scene consumer is mounted; keep the processed generation of the authority,
        // So that the same cache still observes the invalidation on its next mount, instead of continuing to hit the 10-minute cache from before the reopen.
        revalidators.delete(revalidate);
        if (revalidators.size === 0) activeRevalidators.delete(authority);
      };
    },
  };
}
