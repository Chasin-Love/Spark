import type { IntlInstance } from "@/i18n/IntlProvider.js";

type UsageErrorSurface = "chatPlan" | "entitlement" | "stats";

const CREDENTIAL_ERROR_PATTERNS = [
  /token\s+(expired|incorrect)/i,
  /expired.*token/i,
  /incorrect.*token/i,
  /invalid.*(?:api\s*)?key/i,
  /(?:api\s*)?key.*invalid/i,
  /unauthorized/i,
  /forbidden/i,
  /\b40[13]\b/,
  /认证|鉴权|授权|密钥|无效|过期/i,
];

// Team-plan business errors (such as "仅企业主账号可查询企业汇总数据" (only the enterprise owner account can query enterprise summary data),
// "您当前暂无有效的团队套餐授权记录，无法创建API Key" (you currently have no valid team-plan authorization record, so an API Key cannot be created)) are explicit business rejection reasons from the remote side
// and must be shown verbatim. Among them "授权记录" contains the word "授权" (authorization); if the credential check ran first, they would be
// misjudged as credential problems (taking the translated copy + the check-API-Key button), so business errors are matched first.
const TEAM_PLAN_BUSINESS_ERROR_PATTERNS = [
  /企业主账号/,
  /团队套餐/,
  /无法创建API\s*Key/i,
  /授权记录/,
];

export function isUsageTeamPlanBusinessError(error: string | null | undefined): boolean {
  if (!error) {
    return false;
  }

  return TEAM_PLAN_BUSINESS_ERROR_PATTERNS.some((pattern) => pattern.test(error));
}

export function isUsageCredentialError(error: string | null | undefined): boolean {
  if (!error) {
    return false;
  }

  return CREDENTIAL_ERROR_PATTERNS.some((pattern) => pattern.test(error));
}

export function formatUsageErrorMessage(
  intl: IntlInstance,
  surface: UsageErrorSurface,
  error: string | null | undefined,
): string {
  // Team-plan business errors are explicit business rejection reasons from the remote side, and generic copy would hide the real failure reason
  // (such as "仅企业主账号可查询企业汇总数据" (only the enterprise owner account can query enterprise summary data)), the user cannot tell whether it is a permission problem or a network problem.
  // It must come before the credential judgment: "您当前暂无有效的团队套餐授权记录…" (you currently have no valid team-plan authorization record…) contains the word "授权" (authorization),
  // and if judged afterwards it would be mistaken for a credential error and take the translated copy.
  if (isUsageTeamPlanBusinessError(error) && error?.trim()) {
    return error.trim();
  }

  // Provider APIs return English auth errors, and showing them directly would leave the user not knowing how to troubleshoot next.
  // Recoverable key/OAuth problems are uniformly translated here into check items the user can act on; the raw error is still written to logs by the caller.
  if (isUsageCredentialError(error)) {
    return intl.formatMessage({ id: `usage.error.${surface}.credential` });
  }

  return intl.formatMessage({ id: `usage.error.${surface}.generic` });
}
