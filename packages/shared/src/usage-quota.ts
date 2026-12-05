/**
 * Pure type definitions related to Coding Plan quota.
 *
 * Split out of usage-stats.ts: after MCP quota was added, that file exceeded the oxlint max-lines(400) gate,
 * and quota is a set of types that can be described on their own (not depending on the statistics aggregation structure), so after the split both sides are within the gate.
 * This depends only on itself, and usage-stats.ts imports it one way and re-exports it, so there is no circular dependency.
 */

export interface UsageQuotaSnapshot {
  level: string | null;
  limits: UsageQuotaLimit[];
}

export interface UsageQuotaLimit {
  type: string;
  /** The Start Plan server-side quota bucket and its period identity; period times are in milliseconds, for reminder de-duplication. */
  bucketId?: string;
  userPlanId?: string;
  periodStart?: number;
  periodEnd?: number;
  /** The period type of the owning entitlement, such as daily / one_time. */
  period?: string;
  meter?: string;
  unitType?: string;
  /** The plan identity that a Start Plan bucket belongs to, used only for grouping by plan in the settings page. */
  planId?: string;
  unit?: number;
  number?: number;
  usage?: number;
  currentValue?: number;
  remaining?: number;
  percentage?: number;
  nextResetTime?: number;
  usageDetails: UsageQuotaUsageDetail[];
}

export interface UsageQuotaUsageDetail {
  modelCode: string;
  displayName?: string;
  usage: number;
}

/**
 * The synthetic value of `aggregate.type`.
 *
 * TOKENS_LIMIT / TIME_LIMIT are not reused: `isSameLimitCategory` would judge TIME_LIMIT to be the same kind as the tool quota,
 * so the MCP summary quota would be wrongly hit by the existing findCodingPlanQuotaLimit query.
 */
export const MCP_USAGE_QUOTA_LIMIT_TYPE = "MCP_USAGE_LIMIT" as const;

/** The Coding Plan connection that the MCP quota belongs to, for the UI to decide whether it can be shown under the current provider tab. */
export type UsageMcpQuotaScope =
  | {
      providerFamily: "zai" | "bigmodel";
      targetType: "PERSONAL";
    }
  | {
      providerFamily: "zai" | "bigmodel";
      targetType: "TEAM";
      organizationId: string;
      projectId: string;
    };

export interface UsageMcpQuotaSnapshot {
  /** The server server_time, in milliseconds (the API returns Unix seconds). */
  serverTime: number;
  level: string | null;
  scope: UsageMcpQuotaScope;
  /**
   * The equivalent expression of the server `total_usage` (total used / total quota / total remaining), directly reusing the display logic of the existing quota bar / quota card.
   * Note that percentage follows the quota API convention: **the used share**, and the display side is responsible for inverting it to the remaining share.
   */
  aggregate: UsageQuotaLimit;
}
