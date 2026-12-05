import {
  MAX_PV24H_SITES,
  type AnalyticsRange,
  type SiteCommand,
  type SitesError,
} from "../contract.ts";

// Matches Site / Deployment / Usage / Plans / DeploymentLogs in api/openapi.yaml; only the fields the panel reads.
export type SiteStatus = "pending" | "online" | "offline";
export type DeploymentStatus =
  | "preparing"
  | "uploading"
  | "publishing"
  | "verifying"
  | "success"
  | "failed";
export type DeploymentStage =
  | "preparing"
  | "uploading"
  | "publishing"
  | "verifying";
export const STAGES: readonly DeploymentStage[] = [
  "preparing",
  "uploading",
  "publishing",
  "verifying",
];

export interface Deployment {
  id: string;
  siteId: string;
  status: DeploymentStatus;
  artifactSize: number;
  isCurrent: boolean;
  failure: { stage: DeploymentStage; code: string; message: string } | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface Site {
  id: string;
  name: string;
  domainLabel: string;
  url: string;
  status: SiteStatus;
  offlineReason?: "review_rejected";
  badgeHidden: boolean;
  badgeVisible: boolean;
  /** The live version has a cover (homepage screenshot); when true, read `zcode-site://sites/{id}/cover`. */
  hasCover: boolean;
  currentDeployment: Deployment | null;
  latestDeployment: Deployment | null;
  createdAt: string;
  updatedAt: string;
}

/** The data of getSiteCover; when there is no cover the resource returns null. */
export interface SiteCover {
  deploymentId: string;
  contentType: string;
  /** The base64 of the image. */
  data: string;
}

/** Cache key of the cover of the site's live version: the cover follows the deployment, and a new image replaces it after redeploying. */
export function coverKey(site: Site): string | undefined {
  return site.hasCover && site.currentDeployment
    ? site.currentDeployment.id
    : undefined;
}

export interface Meter {
  used: number;
  limit: number;
}

export type Metric = "traffic" | "requests" | "storage" | "sites";
export const METRICS: readonly Metric[] = [
  "traffic",
  "requests",
  "storage",
  "sites",
];

export interface Usage {
  plan: string;
  badgeRemovable: boolean;
  canDeploy: boolean;
  period: { start: string; end: string };
  traffic: Meter;
  requests: Meter;
  storage: Meter;
  sites: Meter;
  quotaState: "active" | "exceeded";
  exceededReasons: Metric[];
  updatedAt: string;
}

/** One entry of listPlans: the quota of one tier, with fields matching the limit of the same-named Meter in Usage. */
export interface Plan extends Record<Metric, number> {
  tier: string;
  badgeRemovable: boolean;
}

/** The data of listPlans. Tiers and values are issued by the server and shown in the returned order; when current is null no current tier is marked. */
export interface Plans {
  current: string | null;
  plans: Plan[];
}

/** Tier names are for display only: the server gives lowercase keys, so just capitalize the first letter (free -> Free), and do not make decisions by name. */
export function planName(tier: string): string {
  return tier.charAt(0).toUpperCase() + tier.slice(1);
}

export interface LogEntry {
  offset: number;
  ts: string;
  stage: DeploymentStage;
  level: "info" | "warn" | "error";
  message: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface DeploymentLogs {
  entries: LogEntry[];
  nextOffset: number;
  done: boolean;
}

export const ACTIVE_POLL_MS = 3_000;
export const IDLE_POLL_MS = 30_000;
export const LOG_POLL_MS = 2_000;

export function isInProgress(
  deployment: Deployment | null | undefined,
): boolean {
  return (
    !!deployment &&
    deployment.status !== "success" &&
    deployment.status !== "failed"
  );
}

/** Read every 3 seconds while a deployment is in progress, otherwise every 30 seconds (docs/site/sites-panel.md, "Polling"). */
export function pollInterval(
  deployments: readonly (Deployment | null | undefined)[],
): number {
  return deployments.some(isInProgress) ? ACTIVE_POLL_MS : IDLE_POLL_MS;
}

/** Look of the status dot: in progress spins, success and online are a green dot, failure is red, the rest a gray dot. */
export type PhaseTone = "busy" | "success" | "danger" | "muted";
export interface Phase {
  label: SiteStatus | DeploymentStatus;
  tone: PhaseTone;
}

export function deploymentPhase(deployment: Deployment): Phase {
  if (isInProgress(deployment))
    return { label: deployment.status, tone: "busy" };
  return deployment.status === "success"
    ? { label: "success", tone: "success" }
    : { label: "failed", tone: "danger" };
}

/**
 * What a site shows on the list and overview: an in-progress deployment first, then offline; when the latest deployment failed, failure is shown even if the old version is still online,
 * and the detail page then says "the previous release stays available".
 */
export function sitePhase(site: Site): Phase {
  const latest = site.latestDeployment;
  if (latest && isInProgress(latest)) return deploymentPhase(latest);
  if (site.status === "offline") return { label: "offline", tone: "muted" };
  if (latest?.status === "failed") return { label: "failed", tone: "danger" };
  return site.status === "online"
    ? { label: "online", tone: "success" }
    : { label: "pending", tone: "muted" };
}

/** Access address with the protocol removed; the card and domain field show only the host. */
export function siteHost(site: Site): string {
  try {
    return new URL(site.url).host;
  } catch {
    return site.url;
  }
}

export type StageState = "done" | "active" | "failed" | "pending";
export interface StageView {
  stage: DeploymentStage;
  state: StageState;
  /** First and last time of this phase's logs; omitted when there are no logs. */
  startedAt?: string;
  endedAt?: string;
}

/** Progress of the four phases: status follows the deployment, and start and end times are the first and last `ts` of the phase logs. */
export function stageViews(
  deployment: Deployment,
  entries: readonly LogEntry[],
): StageView[] {
  const reached =
    deployment.status === "success"
      ? STAGES.length
      : deployment.status === "failed"
        ? STAGES.indexOf(deployment.failure?.stage ?? lastStage(entries))
        : STAGES.indexOf(deployment.status);
  return STAGES.map((stage, index) => {
    const logs = entries.filter((entry) => entry.stage === stage);
    const state: StageState =
      index < reached
        ? "done"
        : index > reached
          ? "pending"
          : deployment.status === "failed"
            ? "failed"
            : "active";
    return {
      stage,
      state,
      ...(logs.length
        ? { startedAt: logs[0].ts, endedAt: logs.at(-1)!.ts }
        : {}),
    };
  });
}

function lastStage(entries: readonly LogEntry[]): DeploymentStage {
  return entries.at(-1)?.stage ?? "preparing";
}

/**
 * How errors are presented (docs/site/sites-panel.md, "Errors and status"):
 * - `page`: a full-page status page, where the user must first act outside the panel (log in, renew, upgrade Spark);
 * - `missing`: the site or deployment does not exist, go back to the list;
 * - `bar`: a top error bar, keeping existing data and retrying in the next round.
 * Errors of rename and badge are handled in place by code at the call site, not through here.
 */
export type ErrorView =
  | { kind: "page"; key: "login" | "relogin" | "plan" | "appVersion" }
  | { kind: "missing" }
  | { kind: "bar"; logid?: string };

export function errorView(error: SitesError): ErrorView {
  switch (error.reason) {
    case "official_auth_unavailable":
    case "unauthenticated":
      return { kind: "page", key: "login" };
    case "official_auth_plan_required":
      return { kind: "page", key: "plan" };
  }
  switch (error.code) {
    case 3101:
      return { kind: "page", key: "relogin" };
    case 3609:
      return { kind: "page", key: "appVersion" };
    case 3601:
    case 3602:
      return { kind: "missing" };
  }
  return { kind: "bar", ...(error.logid ? { logid: error.logid } : {}) };
}

/** Menu item: click to copy `text` to the clipboard, and the user pastes and sends it. */
export interface MenuItem {
  command: string;
  text: string;
}

const LIST_MENU = [
  "site-deploy",
  "site-status",
  "site-logs",
  "site-offline",
  "site-online",
  "site-usage",
];

/** "New deployment" at the top right of the list: the commands carry no site. */
export function listMenu(commands: readonly SiteCommand[]): MenuItem[] {
  return pick(commands, LIST_MENU).map((command) => ({
    command,
    text: `/${command}`,
  }));
}

/** Ops menu of the site overview: carries the site ID; logs carry the latest deployment ID; offline and re-online are one or the other by current state. */
export function siteMenu(
  commands: readonly SiteCommand[],
  site: Site,
): MenuItem[] {
  const toggle =
    site.status === "online"
      ? "site-offline"
      : site.status === "offline" && site.offlineReason !== "review_rejected"
        ? "site-online"
        : undefined;
  const args: Record<string, string | undefined> = {
    "site-deploy": site.id,
    "site-status": site.id,
    "site-logs": site.latestDeployment?.id,
    "site-offline": site.id,
    "site-online": site.id,
    "site-analytics": site.id,
    "site-usage": undefined,
  };
  const wanted = [
    "site-deploy",
    "site-status",
    "site-logs",
    ...(toggle ? [toggle] : []),
    "site-analytics",
    "site-usage",
  ];
  return pick(commands, wanted)
    .filter((command) => command !== "site-logs" || site.latestDeployment)
    .map((command) => ({
      command,
      text: args[command] ? `/${command} ${args[command]}` : `/${command}`,
    }));
}

function pick(
  commands: readonly SiteCommand[],
  names: readonly string[],
): string[] {
  const available = new Set(commands.map((command) => command.name));
  return names.filter((name) => available.has(name));
}

/** Filter by name and domain, ignoring case. */
export function filterSites(sites: readonly Site[], query: string): Site[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...sites];
  return sites.filter(
    (site) =>
      site.name.toLowerCase().includes(needle) ||
      site.url.toLowerCase().includes(needle),
  );
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  // Integers carry no .0 (5 GB, not 5.0 GB), and three or more digits get a thousands separator (1,000 GB).
  const rounded =
    unit === 0 || value >= 100
      ? Math.round(value)
      : Math.round(value * 10) / 10;
  return `${rounded.toLocaleString("en-US", { maximumFractionDigits: 1 })} ${units[unit]}`;
}

const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** Byte values use KB/MB/GB, request counts use a compact form (128K, 10M), and the site count is the raw number. */
export function formatMeter(metric: Metric, value: number): string {
  if (metric === "traffic" || metric === "storage") return formatBytes(value);
  return metric === "requests"
    ? compact.format(value)
    : value.toLocaleString("en-US");
}

/** Progress bar width, 0-100; when the quota is 0 it is treated as full. */
export function meterPercent(meter: Meter): number {
  if (meter.limit <= 0) return meter.used > 0 ? 100 : 0;
  return Math.min(100, Math.round((meter.used / meter.limit) * 100));
}

// ---------- Access stats (contract getSiteAnalytics / getSitesPV24h, technical plan 8.1) ----------

export interface AnalyticsSummary {
  pv: number;
  uv: number;
  /** Dwell time is reported only when the visitor leaves the page, and is null before that. */
  avgDurationSeconds: number | null;
  bounceRate: number | null;
}

export interface AnalyticsPoint {
  start: string;
  pv: number;
  uv: number;
}

export interface AnalyticsShare {
  key: string;
  pv: number;
  share: number;
}

/** The result with status=ready; when the range has no PV, summary, series and all distributions are null. */
export interface SiteAnalytics {
  status: "ready";
  range: AnalyticsRange;
  generatedAt: string;
  partial: boolean;
  summary: AnalyticsSummary | null;
  series: AnalyticsPoint[] | null;
  pages: AnalyticsShare[] | null;
  referrers: AnalyticsShare[] | null;
  devices: AnalyticsShare[] | null;
  regions: AnalyticsShare[] | null;
}

/** Not finished within 5 seconds: the server continues in the background, and the client reads again with the same params after a few seconds. */
export interface AnalyticsPending {
  status: "computing";
  range: AnalyticsRange;
}

export interface SitesPV24h {
  items: { siteId: string; pv24h: number | null }[];
}

/** While stats are computed in the server background, read again every 3 seconds, for about 1 minute at most (contract getSiteAnalytics). */
export const ANALYTICS_RETRY_MS = 3_000;
export const ANALYTICS_MAX_RETRIES = 20;

/**
 * State of one range on the stats page:
 * - `loading`: first read or computing in the background;
 * - `failed`: 3613 (query failed, timed out or queue full) or still not finished after retrying for a minute, shown in place as retry later;
 * - the rest are results.
 */
export type AnalyticsState =
  | { status: "loading" }
  | { status: "failed" }
  | SiteAnalytics;

/** PV in the last 24 hours on the list card: null means it could not be fetched this time, shown as "-". */
export type PV24hMap = Record<string, number | null>;

/** Sites carried when reading pv24h at once: those not read yet, at most 20. */
export function pv24hBatches(siteIds: readonly string[]): string[][] {
  const batches: string[][] = [];
  for (let i = 0; i < siteIds.length; i += MAX_PV24H_SITES)
    batches.push(siteIds.slice(i, i + MAX_PV24H_SITES));
  return batches;
}

const integer = new Intl.NumberFormat("en-US");

export function formatCount(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : integer.format(value);
}

/** Ratio and bounce rate: decimals of 0-1 shown as percentages, with one decimal place below 10%. */
export function formatShare(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const percent = value * 100;
  return `${percent < 10 && percent > 0 ? percent.toFixed(1) : Math.round(percent)}%`;
}

/** Average dwell time: under 1 minute shows seconds, otherwise "x min y s"; over 1 hour shows "x h y min". */
export function formatDuration(
  seconds: number | null | undefined,
  locale: "en" | "zh-CN",
): string {
  if (seconds === null || seconds === undefined) return "—";
  const total = Math.round(seconds);
  const zh = locale === "zh-CN";
  if (total < 60) return zh ? `${total} 秒` : `${total}s`;
  if (total < 3600) {
    const m = Math.floor(total / 60);
    const s = total % 60;
    return zh ? `${m} 分 ${s} 秒` : `${m}m ${s}s`;
  }
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return zh ? `${h} 时 ${m} 分` : `${h}h ${m}m`;
}

/** The raw device type value of the RUM report; unknown ones are shown as is. */
export const DEVICE_TYPES = ["pc", "mobile", "tablet"] as const;
export type DeviceType = (typeof DEVICE_TYPES)[number];
export function isDeviceType(key: string): key is DeviceType {
  return (DEVICE_TYPES as readonly string[]).includes(key);
}

/** Trend chart coordinates: normalized to [0, 1] by the maximum, and when the maximum is 0 all are on the baseline. */
export function chartPoints(
  values: readonly number[],
): { x: number; y: number }[] {
  const max = Math.max(0, ...values);
  const last = Math.max(1, values.length - 1);
  return values.map((value, index) => ({
    x: values.length === 1 ? 0.5 : index / last,
    y: max === 0 ? 0 : value / max,
  }));
}
