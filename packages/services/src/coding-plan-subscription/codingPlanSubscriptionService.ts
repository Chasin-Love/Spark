import type { OAuthAccountMaterial } from "#src/oauth/repo/oauthCredentialRepo.js";
import { applyDynamicWorkflowUserMode, type ApiClient } from "@spark/shared";
import type { ICredentialService } from "../credential/credential.js";
import type { ICodingPlanSubscriptionService } from "./codingPlanSubscription.js";
import { BigModelCodingPlanSubscriptionProvider } from "./bigmodelCodingPlanSubscriptionProvider.js";
import type { ModelSelectionView } from "@spark/provider";
import { ZaiCodingPlanSubscriptionProvider } from "./zaiCodingPlanSubscriptionProvider.js";

interface CodingPlanSubscriptionServiceDependencies {
  apiClient: ApiClient;
  loadOAuthAccountMaterial: (family: "zai" | "bigmodel") => Promise<OAuthAccountMaterial | null>;
  credentialService: Pick<ICredentialService, "load">;
  resolveOffPeakModelSelectionView?: () => Promise<ModelSelectionView>;
  /**
   * The dynamic workflow mode the user chose in settings (launch.md, "The user's choice"). Injected only by assemblies that own settings authority
   * (desktop local Host, web/standalone server); when absent, the snapshot contains only the server's "offer".
   */
  resolveDynamicWorkflowUserMode?: () => Promise<unknown>;
}

/**
 * The original service bound all calls directly to a single BigModelCodingPlanSubscriptionProvider,
 * and the zai family had no independent Team Plan pricing source (dead code).
 *
 * Full-chain symmetrization of zai and bigmodel Team Plan:
 * hold both the bigmodel and zai provider instances; the enterprise read path (getEnterprisePricing) routes by
 * request.family to the corresponding instance; when family is absent it stays bigmodel, backward compatible with existing call sites.
 *
 * The other methods (purchase/staticConfigs/preview etc.) have semantics unrelated to family or are already routed dynamically inside the provider by
 * request.providerId, so delegating them all to the bigmodel provider is enough:
 *   - The enterprise purchase loop (balance/order/pending/cancel/continue/status) still goes only through the bigmodel domain by product decision.
 *   - staticConfigs is the platform-level client/configs, unrelated to family.
 *   - Purchase methods (Stripe/PayPal/preview/createSign etc.) are already routed inside the provider by request.providerId.
 */
export function createCodingPlanSubscriptionService(
  dependencies: CodingPlanSubscriptionServiceDependencies,
): ICodingPlanSubscriptionService {
  const bigmodelProvider = new BigModelCodingPlanSubscriptionProvider(dependencies);
  const zaiProvider = new ZaiCodingPlanSubscriptionProvider(dependencies);

  // Choose the enterprise read path provider by family; the default (including historical calls with no family specified) goes to bigmodel.
  const resolveEnterprisePricingProvider = (
    family?: "bigmodel" | "zai",
  ): BigModelCodingPlanSubscriptionProvider => (family === "zai" ? zaiProvider : bigmodelProvider);

  return {
    batchPreview: (request) => bigmodelProvider.batchPreview(request),
    getStaticProducts: () => bigmodelProvider.getStaticProducts(),
    getStaticTeamProducts: () => bigmodelProvider.getStaticTeamProducts(),
    getStartPlanPreview: () => bigmodelProvider.getStartPlanPreview(),
    getManualClaimPlanPreviews: () => bigmodelProvider.getManualClaimPlanPreviews(),
    claimManualPlan: (request) => bigmodelProvider.claimManualPlan(request),
    getOffPeakClientConfig: (options) => bigmodelProvider.getOffPeakClientConfig(options),
    // Dynamic workflow gray release: from the same source as client/configs,
    // so like other platform-level config it always goes to the bigmodel provider, unrelated to family.
    // The user's choice is applied here on top of the "offer", so what the renderer reads is the effective value; the rule is written only in shared's
    // applyDynamicWorkflowUserMode, and the renderer does not compute it itself.
    getDynamicWorkflowClientConfig: async (options) => {
      const offer = await bigmodelProvider.getDynamicWorkflowClientConfig(options);
      const resolveUserMode = dependencies.resolveDynamicWorkflowUserMode;
      return resolveUserMode ? applyDynamicWorkflowUserMode(offer, await resolveUserMode()) : offer;
    },
    getModelContextBudgetStrategy: () => bigmodelProvider.getModelContextBudgetStrategy(),
    getBillingDiscount: () => bigmodelProvider.getBillingDiscount(),
    getRequestVerificationConfig: () => bigmodelProvider.getRequestVerificationConfig(),
    getForceUpdateConfig: () => bigmodelProvider.getForceUpdateConfig(),
    productInfo: (request) => bigmodelProvider.productInfo(request),
    preview: (request) => bigmodelProvider.preview(request),
    createSign: (request) => bigmodelProvider.createSign(request),
    updateSign: (request) => bigmodelProvider.updateSign(request),
    checkPayment: (request) => bigmodelProvider.checkPayment(request),
    checkPendingOrders: (request) => bigmodelProvider.checkPendingOrders(request),
    queryStripeCards: (request) => bigmodelProvider.queryStripeCards(request),
    bindStripeCard: (request) => bigmodelProvider.bindStripeCard(request),
    unbindStripeCard: (request) => bigmodelProvider.unbindStripeCard(request),
    payStripe: (request) => bigmodelProvider.payStripe(request),
    checkPaypalSupport: (request) => bigmodelProvider.checkPaypalSupport(request),
    createPaypalSetupToken: (request) => bigmodelProvider.createPaypalSetupToken(request),
    subscribePaypal: (request) => bigmodelProvider.subscribePaypal(request),
    getEnterprisePricing: (request) =>
      resolveEnterprisePricingProvider(request?.family).getEnterprisePricing(request),
    getEnterpriseBalance: () => bigmodelProvider.getEnterpriseBalance(),
    calculateEnterpriseOrder: (request) => bigmodelProvider.calculateEnterpriseOrder(request),
    createEnterpriseOrder: (request) => bigmodelProvider.createEnterpriseOrder(request),
    getEnterprisePendingOrders: () => bigmodelProvider.getEnterprisePendingOrders(),
    cancelEnterpriseOrder: (request) => bigmodelProvider.cancelEnterpriseOrder(request),
    continueEnterpriseOrderPayment: (request) =>
      bigmodelProvider.continueEnterpriseOrderPayment(request),
    checkEnterpriseOrderStatus: (request) => bigmodelProvider.checkEnterpriseOrderStatus(request),
  };
}
