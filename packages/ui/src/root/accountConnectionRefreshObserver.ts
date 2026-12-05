import { isBuiltinModelProviderId, isStartPlanModelProviderId } from "@spark/shared";
import type { ProviderSettingsView } from "@spark/services";
import { logger } from "@/logger.js";

export interface AccountConnectionLoss {
  readonly providerId: string;
  readonly connectionKey: string;
  /** A new account/new connection/recovery to usable immediately invalidates the old suggestion, including its in-flight query. */
  readonly isCurrent: () => boolean;
}

/** Compares only the determined state of the same connection; manually selecting a plan that is not enabled must not trigger an automatic fallback. */
export function createAccountConnectionRefreshObserver(
  notify: (event: AccountConnectionLoss) => void | Promise<void>,
) {
  let disposed = false;
  let latestRevision = -1;
  let key: string | undefined;
  let previous: string | undefined;
  let generation = 0;
  return {
    async accept(view: ProviderSettingsView) {
      if (disposed || view.revision < latestRevision) return;
      latestRevision = view.revision;
      const current = view.providers.find(
        (p) =>
          p.accountState?.current === true &&
          isBuiltinModelProviderId(p.providerId) &&
          !isStartPlanModelProviderId(p.providerId),
      );
      const nextKey = current?.accountState?.connectionKey;
      const next = current?.accountState?.availability;
      if (nextKey !== key) {
        key = nextKey;
        previous = undefined;
        generation++;
      }
      // An old Host with no identity fact is not guessed; unknown does not erase an existing determined baseline.
      if (!key || !current || !next || next === "unknown") return;
      const lost = (previous === "available" || previous === "pending") && next === "unavailable";
      if (next !== previous) generation++;
      previous = next;
      if (!lost) return;
      const eventGeneration = generation;
      try {
        await notify({
          providerId: current.providerId,
          connectionKey: key,
          isCurrent: () =>
            !disposed && generation === eventGeneration && previous === "unavailable",
        });
      } catch (error) {
        // A failed hint query is not a new invalidation event; a repeated View must not start endless notifications/retries.
        logger.lifecycle.warn("[AccountConnection] Failed to generate the plan-expired hint, keeping the current selection", { error });
      }
    },
    invalidate() {
      key = undefined;
      previous = undefined;
      generation++;
    },
    dispose() {
      disposed = true;
      generation++;
    },
  };
}
