/* eslint-disable max-lines -- the cross-process protocol of Usage, Entitlement and Reset needs to share the same set of Account Access fields and runtime schemas, so it is maintained together for now. */
import { z } from "zod";

// The quota types are split into usage-quota.ts, see the header note of that file; they are re-exported here so existing import paths do not change.
export * from "./usage-quota.js";
import type { UsageMcpQuotaSnapshot, UsageQuotaSnapshot } from "./usage-quota.js";
import type { SparkAccountAccess, SparkProviderAccountAccess } from "./zcode-protocol/index.js";

export const ESTIMATED_TOKEN_CHAR_DIVISOR = 3;

export type UsageStatsRange = "all" | "7d" | "30d";
export type CodingPlanUsageRange = "today" | "7d" | "30d" | "custom";
export type CodingPlanUsageGranularity = "hour" | "day";
export type CodingPlanUsageDetailMetric = "credits" | "usage";
export type CodingPlanUsageDetailSubject = "model" | "tool";

export interface UsageStatsRequest {
  range: UsageStatsRange;
  /** The usage statistics data source. App Usage explicitly uses the local session aggregate, and Coding Plan explicitly uses the monitor API. */
  dataSource?: "local" | "monitor";
  /** The settings page may pass the Z.AI / BigModel source the user currently selected, so that when both are configured only the first is not read implicitly. */
  preferredProviderId?: string;
  /** A Registry static access category, or a dynamic account access context already resolved at the call boundary. */
  accountAccess?: SparkProviderAccountAccess | SparkAccountAccess;
  /** A scenario with a specified source must hit preferredProviderId, and must not fall back to another provider or the local aggregate. */
  requirePreferredProvider?: boolean;
  /** Whether a host environment variable may override the provider key. Allowed by default, and can be turned off in an explicit-provider scenario. */
  allowEnvApiKey?: boolean;
  /**
   * Statistics are bucketed by the caller's time zone.
   * The UI passes the browser's current time zone by default; when omitted, the host side falls back to the system time zone.
   */
  timeZone?: string;
}

export interface CodingPlanUsageRequest {
  range: CodingPlanUsageRange;
  /** A custom date range. Effective only when range=custom, interpreted by the caller's calendar day, at most 30 days. */
  customStartDate?: string | null;
  customEndDate?: string | null;
  preferredProviderId: string;
  /** A Registry static access category, or the dynamic account access context bound to this Team query. */
  accountAccess: SparkProviderAccountAccess | SparkAccountAccess;
  timeZone?: string;
}

/** Highspeed reads only the ordinary Pro/Max decode TPS, and does not trigger the full Coding Plan usage aggregation. */
export interface CodingPlanRegularTpsRequest {
  preferredProviderId: string;
  /**
   * A Registry static access category, or a dynamic account access context already resolved at the call boundary.
   *
   * Cause of the bug: this request used to carry only organizationId/projectId, and request-time authentication relied on the host to guess the account
   * by provider. After the Provider refactor, Coding Plan authorization is resolved uniformly by accountAccess (Team scope is also contained
   * in it); when it is missing, resolveAuthorization necessarily returns null, and the time saved is silently not shown.
   */
  accountAccess: SparkProviderAccountAccess | SparkAccountAccess;
  timeZone?: string;
}

export interface UsageEntitlementRequest {
  /** After a purchase or claim completes, invalidate the short-term cache of the corresponding Start Plan balance. */
  invalidateBalanceCache?: boolean;
  /** A hint for old callers; Coding Plan entitlement must query the subscription and return a summary, and inferring entitlement from quota alone is no longer allowed. */
  includeSubscription?: boolean;
  /** The chat input area may pass the currently selected built-in provider, so that BigModel/Z.AI usage follows the model selection. */
  preferredProviderId?: string;
  /** The static access category of the specified Account Provider, or a dynamic account access context already resolved at the call boundary. */
  accountAccess?: SparkProviderAccountAccess | SparkAccountAccess;
  /** When the current model has explicitly selected this built-in provider, its key may be read even if it is hidden in the provider list. */
  allowDisabledPreferredProvider?: boolean;
  /** A scenario with a specified source must hit preferredProviderId, and must not fall back to another provider. */
  requirePreferredProvider?: boolean;
  /** Whether a host environment variable may override the provider key. Allowed by default, and can be turned off in an explicit-provider scenario. */
  allowEnvApiKey?: boolean;
}

export interface UsageEntitlementSnapshot {
  generatedAt: number;
  /** The server time of the current quota response (milliseconds); separate from the local snapshot generation time generatedAt. */
  serverTime?: number;
  authenticated: boolean;
  unavailableReason?: "not_authenticated" | "not_configured" | "no_plan" | "unavailable";
  /** When no Start Plan is available, keep an explicit expiry reason for display. */
  startPlanExpired?: boolean;
  /** The reason a team subscription has explicitly become invalid, returned only together with no_plan. */
  teamPlanUnavailableReason?: "expired" | "unassigned";
  /** The personal / team context that the current entitlement query corresponds to, used for the main judgment of the connection method in the settings page. */
  context?: UsageEntitlementContext | null;
  /** The model provider information currently used to query quota. */
  provider: UsageEntitlementProviderInfo | null;
  remaining: UsageEntitlementRemaining | null;
  subscription: UsageEntitlementSubscription | null;
  quota: UsageQuotaSnapshot | null;
  /**
   * The call quota of the Spark official Server MCP (`/api/v1/mcp/usage`).
   * It is delivered in the same snapshot as quota, to inherit the existing cache / in-flight merging / TTL policy of the entitlement;
   * it is always null when the fetch fails, Coding Plan is not enabled, or the quota does not belong to the connection of this query (an optional data surface).
   */
  mcpQuota?: UsageMcpQuotaSnapshot | null;
}

export interface UsageEntitlementContext {
  scope: "personal" | "team";
  organizationId?: string | null;
  projectId?: string | null;
  displayName?: string | null;
  productId?: string | null;
}

export type PlanIdentityStatus = "coding_plan" | "start_plan" | "no_plan" | "unknown";

export interface PlanIdentitySnapshot {
  generatedAt: number;
  planStatus: PlanIdentityStatus;
  planProductId: string;
}

export interface UsageEntitlementRemaining {
  count: number;
  isShow: boolean;
  percentage?: number;
  nextResetTime?: number | null;
}

export interface UsageEntitlementProviderInfo {
  id: string;
  name: string;
}

export interface UsageEntitlementSubscription {
  identityType: "email" | "phoneNumber" | "unknown";
  identityMasked: string | null;
  details: UsageEntitlementSubscriptionDetail[];
}

export interface UsageEntitlementSubscriptionDetail {
  productId: string;
  productName: string;
  purchaseTime: string | null;
  beginTime: string | null;
  billingCycle?: string | null;
  renewTime?: string | null;
  expireTime: string | null;
  /** The time the entitlement under a Start Plan balance plan takes effect; other subscription types may omit it. */
  entitlements?: Array<{
    entitlementId: string;
    /** The server entitlement show_name, used for the pending-effect hint. */
    showName?: string | null;
    effectiveTime: string | null;
  }>;
}

export interface UsageStatsSnapshot {
  range: UsageStatsRange;
  generatedAt: number;
  timeZone: string;
  estimatedTokenCharDivisor: number;
  summary: UsageStatsSummary;
  /** The daily series continuously filled by date, with blank dates filled with 0, for the trend chart to use directly. */
  daily: UsageStatsDaySummary[];
  heatmap: UsageStatsHeatmap;
  models: UsageStatsModelUsage[];
  /**
   * Data source identifier: used by the UI to recognize provider monitor API data or local session aggregate data.
   * App Usage explicitly reads the local session aggregate; Coding Plan explicitly reads the current provider monitor.
   */
  source?: "bigmodel-monitor" | "local";
  /** The remote usage source provider, used by the UI to show sources such as BigModel / Z.AI. */
  sourceProvider?: UsageEntitlementProviderInfo | null;
  /** The tool-call dimension (available only from the BigModel tool-usage API, not filled by the local aggregate). */
  tools?: UsageStatsToolUsage[];
}

// ── App Usage (real statistics from the agent database) ────────────────────────────────
export const APP_USAGE_RANGES = ["all", "7d", "30d"] as const;
export type AppUsageRange = (typeof APP_USAGE_RANGES)[number];

export const appUsageFavoriteModelSchema = z.object({
  modelId: z.string().nullable(),
  totalTokens: z.number(),
  share: z.number(),
});

export const appUsageSummarySchema = z.object({
  totalTokens: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  reasoningTokens: z.number(),
  cacheCreationTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheHitRate: z.number(),
  totalSessions: z.number(),
  totalTurns: z.number(),
  toolCallCount: z.number(),
  toolErrorRate: z.number(),
  modelErrorRate: z.number(),
  avgTimeToFirstTokenMs: z.number().nullable(),
  avgTurnDurationMs: z.number().nullable(),
  activeDays: z.number(),
  currentStreakDays: z.number(),
  longestSessionMs: z.number(),
  longestStreakDays: z.number(),
  peakDayTokens: z.number(),
  favoriteModel: appUsageFavoriteModelSchema.nullable(),
});

export const appUsageHeatmapCellSchema = z.object({
  date: z.string(),
  level: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  totalTokens: z.number(),
  turnCount: z.number(),
  toolCallCount: z.number(),
});

export const appUsageHeatmapWeekSchema = z.object({
  weekIndex: z.number(),
  days: z.array(appUsageHeatmapCellSchema.nullable()),
});

export const appUsageHeatmapSchema = z.object({
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  maxTokens: z.number(),
  weeks: z.array(appUsageHeatmapWeekSchema),
});

export const appUsageDailyModelItemSchema = z.object({
  modelId: z.string().nullable(),
  totalTokens: z.number(),
});

export const appUsageDailyModelUsageSchema = z.object({
  date: z.string(),
  models: z.array(appUsageDailyModelItemSchema),
});

export const appUsageModelUsageSchema = z.object({
  modelId: z.string().nullable(),
  totalTokens: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  requestCount: z.number(),
  share: z.number(),
});

export const appUsageToolUsageSchema = z.object({
  toolName: z.string(),
  callCount: z.number(),
  errorCount: z.number(),
  errorRate: z.number(),
  avgDurationMs: z.number().nullable(),
});

export const appUsageSnapshotSchema = z.object({
  range: z.enum(APP_USAGE_RANGES),
  generatedAt: z.number(),
  timeZone: z.string(),
  source: z.literal("agent-db"),
  summary: appUsageSummarySchema,
  heatmap: appUsageHeatmapSchema,
  dailyModelUsage: z.array(appUsageDailyModelUsageSchema),
  models: z.array(appUsageModelUsageSchema),
  tools: z.array(appUsageToolUsageSchema),
});

export type AppUsageSummary = z.infer<typeof appUsageSummarySchema>;
export type AppUsageHeatmapCell = z.infer<typeof appUsageHeatmapCellSchema>;
export type AppUsageHeatmapWeek = z.infer<typeof appUsageHeatmapWeekSchema>;
export type AppUsageHeatmap = z.infer<typeof appUsageHeatmapSchema>;
export type AppUsageDailyModelItem = z.infer<typeof appUsageDailyModelItemSchema>;
export type AppUsageDailyModelUsage = z.infer<typeof appUsageDailyModelUsageSchema>;
export type AppUsageModelUsage = z.infer<typeof appUsageModelUsageSchema>;
export type AppUsageToolUsage = z.infer<typeof appUsageToolUsageSchema>;
export type AppUsageFavoriteModel = z.infer<typeof appUsageFavoriteModelSchema>;
export type AppUsageSnapshot = z.infer<typeof appUsageSnapshotSchema>;

export interface AppUsageRequest {
  range: AppUsageRange;
  timeZone?: string;
}

export interface CodingPlanUsageSnapshot {
  range: CodingPlanUsageRange;
  rangeStartDate: string;
  rangeEndDate: string;
  generatedAt: number;
  sourceProvider: UsageEntitlementProviderInfo;
  quota: UsageQuotaSnapshot | null;
  activity: CodingPlanActivitySnapshot;
  detail: CodingPlanUsageDetailSnapshot;
  modelUsage: CodingPlanModelUsageSnapshot;
  toolUsage: CodingPlanToolUsageSnapshot;
  health: CodingPlanHealthSnapshot;
}

export interface CodingPlanActivitySnapshot {
  summary: CodingPlanActivitySummary;
  heatmap: AppUsageHeatmap;
}

export interface CodingPlanActivitySummary {
  totalTokens: number;
  peakDailyTokens: number;
  peakDailyTokensDate: string | null;
  totalUsageDurationMs: number;
  currentStreakDays: number;
  longestStreakDays: number;
  favoriteModelName: string | null;
}

export interface CodingPlanUsageDetailSnapshot {
  model: CodingPlanUsageDetailSummary;
  tool: CodingPlanUsageDetailSummary;
}

export interface CodingPlanUsageDetailSummary {
  cacheHitRate: number | null;
  cacheHitRateTrend: number | null;
  totalCredits: number;
  totalCreditsTrend: number | null;
  averageDailyCredits: number;
  averageDailyCreditsTrend: number | null;
}

export interface CodingPlanModelUsageSnapshot {
  xTime: string[];
  granularity: CodingPlanUsageGranularity;
  totalModelCallCount: number;
  totalTokensUsage: number;
  modelDataList: CodingPlanModelData[];
  modelSummaryList: CodingPlanModelSummary[];
}

export interface CodingPlanModelData {
  modelName: string;
  sortOrder: number;
  tokensUsage: number[];
  creditsUsage?: number[];
  cachedInputTokensUsage?: number[];
  uncachedInputTokensUsage?: number[];
  outputTokensUsage?: number[];
  cachedInputCreditsUsage?: number[];
  uncachedInputCreditsUsage?: number[];
  outputCreditsUsage?: number[];
  totalTokens: number;
  totalCredits?: number;
}

export interface CodingPlanModelSummary {
  modelName: string;
  totalTokens: number;
  totalCredits?: number;
  sortOrder: number;
}

export interface CodingPlanToolUsageSnapshot {
  xTime: string[];
  granularity: CodingPlanUsageGranularity;
  toolDataList: CodingPlanToolData[];
  toolSummaryList: CodingPlanToolSummary[];
}

export interface CodingPlanToolData {
  toolCode: string;
  toolName: string;
  sortOrder: number;
  usageCount: number[];
  creditsUsage?: number[];
  totalUsageCount: number;
  totalCredits?: number;
}

export interface CodingPlanToolSummary {
  toolCode: string;
  toolName: string;
  totalUsageCount: number;
  totalCredits?: number;
  sortOrder: number;
}

export interface CodingPlanHealthSnapshot {
  xTime: string[];
  proMaxDecodeSpeed: number[];
  liteDecodeSpeed: number[];
}

export interface UsageStatsToolUsage {
  /** The tool's internal code name: search-prime / web-reader / zread / search-mcp etc. */
  toolCode: string;
  /** The human-readable name for display. */
  displayName: string;
  totalCalls: number;
  /** The per-day call counts, the same length as daily, convenient for drawing a trend. */
  dailyCalls: number[];
}

export interface UsageStatsSummary {
  totalSessions: number;
  totalMessages: number;
  totalCharacters: number;
  totalEstimatedTokens: number;
  activeDays: number;
  mostActiveDay: UsageStatsDaySummary | null;
  favoriteModel: UsageStatsFavoriteModel | null;
  longestSessionMs: number;
  longestStreakDays: number;
  currentStreakDays: number;
  firstActivityDate: string | null;
  lastActivityDate: string | null;
  peakHour: UsageStatsPeakHour | null;
}

export interface UsageStatsPeakHour {
  hour: number;
  totalEstimatedTokens: number;
  messageCount: number;
}

export interface UsageStatsFavoriteModel {
  modelId: string | null;
  totalCharacters: number;
  totalEstimatedTokens: number;
  share: number;
}

export interface UsageStatsDaySummary {
  date: string;
  label: string;
  totalCharacters: number;
  totalEstimatedTokens: number;
  sessionCount: number;
  messageCount: number;
  activityScore: number;
}

export interface UsageStatsHeatmap {
  startDate: string | null;
  endDate: string | null;
  maxActivityScore: number;
  weeks: UsageStatsHeatmapWeek[];
  monthLabels: UsageStatsHeatmapMonthLabel[];
}

export interface UsageStatsHeatmapWeek {
  weekIndex: number;
  days: Array<UsageStatsHeatmapCell | null>;
}

export interface UsageStatsHeatmapMonthLabel {
  weekIndex: number;
  date: string;
}

export interface UsageStatsHeatmapCell {
  date: string;
  level: 0 | 1 | 2 | 3 | 4;
  totalCharacters: number;
  totalEstimatedTokens: number;
  sessionCount: number;
  messageCount: number;
  activityScore: number;
}

export interface UsageStatsModelUsage {
  modelId: string | null;
  totalCharacters: number;
  totalEstimatedTokens: number;
  inputCharacters: number;
  inputEstimatedTokens: number;
  outputCharacters: number;
  outputEstimatedTokens: number;
  sessionCount: number;
  messageCount: number;
  share: number;
}
