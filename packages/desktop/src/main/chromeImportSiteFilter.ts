/**
 * Optional site allowlist for the Chrome import (#45c). Empty or missing list means "all sites"
 * (the earlier behaviour); a non-empty list limits cookies by host and site data by origin.
 */
const MAX_SITES = 50;
const HOST_PATTERN = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

/** Accepts "github.com", ".github.com", "https://github.com/x", "*.github.com". Returns clean hosts. */
export function normalizeImportSites(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const hosts = new Set<string>();
  for (const item of input) {
    if (typeof item !== "string") continue;
    let value = item.trim().toLowerCase();
    if (!value) continue;
    value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
    value = value.replace(/[/?#].*$/, "").replace(/:\d{1,5}$/, "");
    value = value.replace(/^\*?\./, "");
    if (!HOST_PATTERN.test(value)) continue;
    hosts.add(value);
    if (hosts.size >= MAX_SITES) break;
  }
  return [...hosts];
}

/** Splits a free-text field (commas, spaces, newlines) into site entries. */
export function splitSitesText(text: string): string[] {
  return text.split(/[\s,;]+/).filter(Boolean);
}

/** True when the cookie host (Chrome host_key, may start with a dot) is a listed site or a subdomain of one. */
export function hostMatchesSites(hostKey: string, sites: readonly string[]): boolean {
  if (sites.length === 0) return true;
  const host = hostKey.trim().toLowerCase().replace(/^\./, "");
  return sites.some((site) => host === site || host.endsWith(`.${site}`));
}

export function originMatchesSites(origin: string, sites: readonly string[]): boolean {
  if (sites.length === 0) return true;
  try {
    return hostMatchesSites(new URL(origin).hostname.replace(/^\[|\]$/g, ""), sites);
  } catch {
    return false;
  }
}
