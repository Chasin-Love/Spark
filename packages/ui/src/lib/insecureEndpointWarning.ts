// Spark: warn (never block) when an address would send an API key in clear text over the network.
// http:// to this machine (localhost, 127.x, ::1) is fine. http:// to any other host is readable by anyone on the path.
export const INSECURE_ENDPOINT_WARNING =
  "This address uses http:// to another computer, so your API key would travel unencrypted. Use https:// if the server supports it. You can still save it.";

export const INSECURE_MCP_WARNING =
  "This tool server address uses http:// to another computer, so anything sent to it, including headers with tokens, travels unencrypted. Use https:// if the server supports it. You can still save it.";

export function isLocalHostName(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127(\.\d{1,3}){3}$/.test(h);
}

/** Returns the warning text, or null when the address is fine, empty or not a URL. */
export function insecureEndpointWarning(baseUrl: string | null | undefined, kind: "model" | "mcp" = "model"): string | null {
  const value = (baseUrl ?? "").trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    if (u.protocol === "http:" && !isLocalHostName(u.hostname)) return kind === "mcp" ? INSECURE_MCP_WARNING : INSECURE_ENDPOINT_WARNING;
  } catch {
    return null;
  }
  return null;
}
