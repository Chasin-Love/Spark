export const PROVIDER_RESPONSIVE_TEAM_NAME = "北京智谱华章科技股份有限公司";

// Case-specific business data: provides only a valid trial entitlement, making no real purchase or model request.
// GLM-5-Turbo is retired; the shared Start balance defaults to the current model GLM-5.3.
export function buildProviderResponsiveStartBalance(model = "GLM-5.3") {
  const now = Math.floor(Date.now() / 1000);
  const planId = "zcode-v3-start-plan";
  const entitlementId = "E2E_PROVIDER_RESPONSIVE_START";
  return {
    code: 0,
    success: true,
    msg: "ok",
    data: {
      server_time: now,
      plans: [
        {
          plan_id: planId,
          name: "ZCode V3 Start Plan",
          status: "active",
          starts_at: now - 86400,
          ends_at: now + 86400,
          entitlements: [{ entitlement_id: entitlementId, effective_at: 0, show_name: model }],
        },
      ],
      balances: [
        {
          plan_id: planId,
          entitlement_id: entitlementId,
          show_name: model,
          capabilities: [`model:${model.toLowerCase()}`],
          total_units: 1000000000,
          used_units: 0,
          remaining_units: 1000000000,
          available_units: 1000000000,
          expires_at: now + 86400,
        },
      ],
    },
  };
}
