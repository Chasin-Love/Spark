import { BUILTIN_MODEL_PROVIDER_IDS, resolveZaiBusinessBaseUrl } from "@spark/shared";
import type { CodingPlanSubscriptionProviderId } from "@spark/shared";
import {
  BigModelCodingPlanSubscriptionProvider,
  createZaiLoginAuthHeaders,
} from "./bigmodelCodingPlanSubscriptionProvider.js";

/**
 * ZaiCodingPlanSubscriptionProvider
 *
 * Historically Team Plan enterprise pricing landed only on the bigmodel family, and the service layer sent all
 * enterprise read requests directly to BigModelCodingPlanSubscriptionProvider, hardcoding the bigmodel
 * domain + bigmodelCodingPlan providerId + bigmodel OAuth token. Even if the zai family generated
 * a team plan connection key, it had no independent pricing data source (dead code).
 *
 * Full-chain symmetrization of zai and bigmodel Team Plan:
 * this class extends BigModelCodingPlanSubscriptionProvider and overrides only the family dimension of the enterprise read path:
 *   - providerId  → zaiCodingPlan
 *   - business domain -> resolveZaiCodingPlanHost() (the test-configured ZAI Business origin / production api.z.ai)
 *   - OAuth token -> the plan material of the same session (reusing the parent class)
 *   - auth header -> createZaiLoginAuthHeaders()
 *
 * Override scope: only the family dimension related to getEnterprisePricing + enrichEnterprisePricingTeamProjects
 * (via protected virtual methods). The enterprise purchase loop (balance/order/pending/cancel/
 * continue/status) is still handled by the parent class on the bigmodel domain, matching the zai Team Plan product boundary of "read pricing + team context only".
 *
 * The other methods (batchPreview/preview/productInfo/checkPayment/checkPendingOrders/
 * Stripe/PayPal/createSign/updateSign/staticConfigs) all reuse the parent class:
 *   - Purchase methods are already routed dynamically by request.providerId inside the parent class's resolveEndpointConfig
 *     (zai goes through /api/pay + zai host + zai token, bigmodel goes through /api/biz + bigmodel host + bigmodel token).
 *   - staticConfigs is the platform-level client/configs, unrelated to family.
 */
export class ZaiCodingPlanSubscriptionProvider extends BigModelCodingPlanSubscriptionProvider {
  protected codingPlanProviderId(): CodingPlanSubscriptionProviderId {
    return BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan;
  }

  protected resolveFamilyEnterpriseHost(): string {
    return resolveZaiCodingPlanHost();
  }

  protected createFamilyEnterpriseAuthHeaders(token: string): Record<string, string> {
    return createZaiLoginAuthHeaders(token);
  }
}

/**
 * The zai business domain (/api/biz and /api/pay).
 * Equivalent to the parent class's file-scoped resolveZaiCodingPlanHost; it is kept independently here because that function is not exported in the parent class.
 * It must stay consistent with the parent class implementation: follow the product environment (the test-configured ZAI Business origin / production api.z.ai).
 */
function resolveZaiCodingPlanHost(): string {
  return resolveZaiBusinessBaseUrl(process.env);
}
