import { ModelSelectionFacade, type ProviderRegistryFacadeSource } from "@spark/provider";
import {
  isBuiltinModelProviderId,
  isStartPlanModelProviderId,
  OFF_PEAK_PROVIDER_IDS,
} from "@spark/shared";
import { resolveLegacyReasoningLevel } from "./legacy-reasoning-level.js";

/** Host and managed Workers share the identity classification; resolution stays with the pure Provider Facade. */
export function createNodeModelSelectionFacade(
  source: ProviderRegistryFacadeSource,
): ModelSelectionFacade {
  return new ModelSelectionFacade(
    source,
    (providerId) => {
      // Start resolves by real ID; it must not take part in paid-connection uniqueness checks or be mapped to paid quota.
      if (isStartPlanModelProviderId(providerId)) return "ordinary";
      if (isBuiltinModelProviderId(providerId)) return "account-plan";
      if (Object.values(OFF_PEAK_PROVIDER_IDS).some((id) => id === providerId))
        return "account-offpeak";
      return "ordinary";
    },
    resolveLegacyReasoningLevel,
  );
}
