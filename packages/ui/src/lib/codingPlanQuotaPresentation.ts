import type { UsageEntitlementSnapshot, UsageQuotaLimit } from "@spark/shared";

export type CodingPlanQuotaResetFormat = "date" | "dateTime" | "adaptive";

/**
 * The equivalence set of Token / Credit quota types.
 *
 * The zai business backend's Team Plan quota/limit uses `CREDIT_LIMIT` as the type,
 * and the bigmodel business backend uses `TOKENS_LIMIT`. The two have exactly the same unit/number semantics
 * (unit=3,number=5 → a 5-hour window; unit=6 → weekly); only the enum naming differs.
 * Here the two types are treated as equivalent, so zai/bigmodel team plans both hit under the same set of UI consumers.
 * If the zai backend later aligns to TOKENS_LIMIT, this set stays compatible.
 */
const TOKEN_LIMIT_TYPES = new Set(["TOKENS_LIMIT", "CREDIT_LIMIT"]);

/**
 * The type of Tool quotas.
 * At present both the bigmodel and zai backends use TIME_LIMIT for the monthly tool-call quota, so no equivalence set is needed yet.
 */
const TOOL_LIMIT_TYPES = new Set(["TIME_LIMIT"]);

export function isSameLimitCategory(
  limitType: string,
  queryType: UsageQuotaLimit["type"],
): boolean {
  if (limitType === queryType) {
    return true;
  }
  // The zai team plan returns CREDIT_LIMIT, and a consumer querying by TOKENS_LIMIT must still hit.
  if (TOKEN_LIMIT_TYPES.has(queryType)) {
    return TOKEN_LIMIT_TYPES.has(limitType);
  }
  if (TOOL_LIMIT_TYPES.has(queryType)) {
    return TOOL_LIMIT_TYPES.has(limitType);
  }
  return false;
}

export function findCodingPlanQuotaLimit(
  limits: UsageQuotaLimit[] | undefined,
  type: UsageQuotaLimit["type"],
  unit: number,
  number?: number,
): UsageQuotaLimit | null {
  return (
    limits?.find(
      (limit) =>
        isSameLimitCategory(limit.type, type) &&
        limit.unit === unit &&
        (number == null || limit.number === number),
    ) ?? null
  );
}

/**
 * The official Server MCP quota (the total quota issued by the server).
 *
 * The server puts it in a separate field of the entitlement snapshot rather than quota.limits[], so it cannot be
 * queried with findCodingPlanQuotaLimit; here it is converged into the single fetch entry, so no display site writes its own `?.` chain.
 */
export function resolveMcpQuotaLimit(
  snapshot: UsageEntitlementSnapshot | null | undefined,
): UsageQuotaLimit | null {
  return snapshot?.mcpQuota?.aggregate ?? null;
}

export function normalizeQuotaPercentage(value: number | undefined): number {
  if (value == null || !Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(100, value));
}

export function getQuotaRemainingPercentage(limit: UsageQuotaLimit | null): number | null {
  if (typeof limit?.percentage !== "number" || !Number.isFinite(limit.percentage)) {
    return null;
  }

  // The quota interface's percentage is the used share, while Usage Remaining and
  // the usage-stats quota cards both express "how much is left". Here it is inverted uniformly, so the two displays never disagree.
  return Math.max(0, Math.min(100, 100 - limit.percentage));
}

export function formatQuotaRemainingPercentage(
  locale: string,
  limit: UsageQuotaLimit | null,
): string {
  const remainingPercentage = getQuotaRemainingPercentage(limit);
  if (remainingPercentage == null) {
    return "--";
  }

  return `${new Intl.NumberFormat(locale, {
    maximumFractionDigits: remainingPercentage >= 10 ? 0 : 1,
  }).format(remainingPercentage)}%`;
}

/**
 * The single formatting entry of the Start Plan quota bucket's refresh time (shared by the settings-page balance card and the chat input bubble).
 *
 * The two sides used to each keep a verbatim copy of formatStartPlanBalanceRenewTime,
 * and a format change missing either one would bring back the two-end inconsistency. The bucket refresh time format aligns with Coding Plan:
 * same-day shows only HH:mm, other days only the date.
 */
export function formatStartPlanBucketResetTime(
  locale: string,
  value: number | null | undefined,
): string | undefined {
  return formatQuotaResetTime({ locale, value, format: "adaptive" });
}

export function formatQuotaResetTime(params: {
  locale: string;
  value: number | null | undefined;
  format: CodingPlanQuotaResetFormat;
  compactToday?: boolean;
}): string | undefined {
  if (!params.value) {
    return undefined;
  }

  const resetAt = new Date(params.value);
  if (Number.isNaN(resetAt.getTime())) {
    return undefined;
  }

  const now = new Date();
  const isToday =
    resetAt.getFullYear() === now.getFullYear() &&
    resetAt.getMonth() === now.getMonth() &&
    resetAt.getDate() === now.getDate();

  if (params.format === "date") {
    return new Intl.DateTimeFormat(params.locale, {
      month: "short",
      day: "numeric",
    }).format(resetAt);
  }

  // adaptive: same-day shows only HH:mm (only a clock time is actionable), other days only the date
  // (consistent with the display semantics of Coding Plan's five-hour window / weekly·monthly resets).
  if (params.format === "adaptive") {
    if (isToday) {
      return new Intl.DateTimeFormat(params.locale, {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(resetAt);
    }
    return new Intl.DateTimeFormat(params.locale, {
      month: "short",
      day: "numeric",
    }).format(resetAt);
  }

  return new Intl.DateTimeFormat(params.locale, {
    ...(params.compactToday && isToday
      ? {}
      : {
          month: "short",
          day: "numeric",
        }),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(resetAt);
}
