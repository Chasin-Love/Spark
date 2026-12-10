/**
 * The external contract of the zcode-site plugin panel (UI plugin): the resources, tools and result shapes provided by the plugin MCP server,
 * and the files the build guarantees to produce. The panel page and the server interact only through the URIs and shapes agreed here; see the spec in
 * docs/site/sites-panel.md。
 */

/** The key of mcpServers in `.zcode-plugin/plugin.json`, also ui.surfaces[].server. */
export const SITES_SERVER_NAME = "sites";
export const SITES_SURFACE_ID = "sites";
export const PANEL_URI = "ui://zcode-site/panel.html";
export const PANEL_MIME = "text/html;profile=mcp-app";

/** Data resource URIs start with the plugin name, and paths match REST: `zcode-site://sites/{siteId}` <-> `GET /api/v1/sites/{siteId}`. */
export const RESOURCE_SCHEME = "zcode-site:";
export const RESOURCE_MIME = "application/json";
export const USAGE_URI = "zcode-site://usage";
export const PLANS_URI = "zcode-site://plans";
export const SITES_URI = "zcode-site://sites";
export const COMMANDS_URI = "zcode-site://commands";

/** Batch resource for PV in the last 24 hours: `zcode-site://sites/analytics/pv24h?siteIds=1,2` <-> `GET /api/v1/sites/analytics/pv24h`. */
export const PV24H_URI = "zcode-site://sites/analytics/pv24h";
/** The range of access stats, matching the `range` of the contract getSiteAnalytics. */
export const ANALYTICS_RANGES = ["24h", "7d", "30d"] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];
/** The maximum number of sites per pv24h call, matching the server. */
export const MAX_PV24H_SITES = 20;

export const RENAME_SITE_TOOL = "rename_site";
export const SET_SITE_BADGE_TOOL = "set_site_badge";
/** Deletes a site, irrecoverable (contract deleteSite). */
export const DELETE_SITE_TOOL = "delete_site";

/** Artifacts that must exist under the plugin root after the build; the official plugin definition and all three packaging manifests list them as required assets. */
export const SITES_PANEL_OUTPUTS = ["dist/server.mjs", "dist/ui/panel.html"] as const;

/**
 * The reason the request did not get a zcode-server business response:
 * - `official_auth_*` / `official_mcp_origin_untrusted`: the host gave no identity header, passed on as is;
 * - `unauthenticated`: zcode-server returned 401 (not logged in or JWT expired), no retry;
 * - `network`: cannot connect or timed out; `bad_response`: the response is not a `{code, data}` envelope.
 */
export const SITES_FAILURE_REASONS = [
  "official_auth_unavailable",
  "official_auth_plan_required",
  "official_mcp_origin_untrusted",
  "unauthenticated",
  "network",
  "bad_response",
] as const;
export type SitesFailureReason = (typeof SITES_FAILURE_REASONS)[number];

/** `code` is the zcode-server error code (Sites business codes 36xx etc.), mutually exclusive with `reason`. */
export interface SitesError {
  code?: number;
  reason?: SitesFailureReason;
  /** The logid of the zcode-server response, used only for troubleshooting display. */
  logid?: string;
}

/** Shape of resource content and tool structuredContent: on success `data` is taken as-is from the zcode-server response. */
export type SitesResult<T = unknown> = { data: T } | { error: SitesError };

/** One entry of `zcode-site://commands`, taken from the file name and frontmatter of the plugin `commands/*.md`. */
export interface SiteCommand {
  /** Slash command name without `/`, such as `site-deploy`. */
  name: string;
  description: string;
  argumentHint?: string;
}

export interface RenameSiteInput {
  siteId: string;
  name: string;
}

export interface DeleteSiteInput {
  siteId: string;
}

export interface SetSiteBadgeInput {
  siteId: string;
  hidden: boolean;
}
