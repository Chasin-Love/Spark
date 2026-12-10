/**
 * Standard usage examples of zcode-site-panel: the panel reads a site, handles failure, and the params of the rename tool.
 */
import { RENAME_SITE_TOOL, SITES_URI, type RenameSiteInput, type SitesResult } from "./contract.ts";

export function exampleSiteUri(siteId: string): string {
  return `${SITES_URI}/${siteId}`;
}

/** Parsed resource content is either the data from zcode-server, or an error code / failure reason. */
export function exampleDescribe(result: SitesResult<{ name: string }>): string {
  if ("data" in result) return result.data.name;
  return result.error.code !== undefined ? `code ${result.error.code}` : `${result.error.reason}`;
}

export function exampleRename(): { name: typeof RENAME_SITE_TOOL; arguments: RenameSiteInput } {
  return { name: RENAME_SITE_TOOL, arguments: { siteId: "1978123456789012480", name: "Birthday" } };
}
