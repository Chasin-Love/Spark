import { BUILTIN_MODEL_PROVIDER_IDS } from "@spark/shared";
import type { CodingPlanProviderId } from "@/settings/model-provider-section/constants.js";

// Dead code cleanup: the native purchase component CodingPlanPricingCards and its supporting resolver went offline together with
// CodingPlanPurchasePanel (the purchase flow switched to the embedded official-site webview).
// This file keeps only the login parameter types and the plan product source resolution that the settings page still uses.

export type CodingPlanLoginOptions = {
  forceOAuth?: boolean;
};

export function resolveCodingPlanUpgradeProductsProviderId(
  providerId: CodingPlanProviderId,
): CodingPlanProviderId {
  // Start Plan is a free entry, and the coding plan list should directly show the original Z.AI Coding Plan paid plans.
  // Continuing to use the Start Plan providerId would show the free Start SKU as a purchasable plan again.
  if (providerId === BUILTIN_MODEL_PROVIDER_IDS.zaiStartPlan) {
    return BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan;
  }

  // BigModel Start Plan is likewise a free entry, and when expanding the upgrade the
  // BigModel paid Coding Plan product source must be used, and the Start providerId must not be used to request the free SKU.
  return providerId === BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan
    ? BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan
    : providerId;
}
