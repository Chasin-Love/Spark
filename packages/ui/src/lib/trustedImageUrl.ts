/** Remote UI images are allowed over HTTPS only; on failure each display component falls back to a local icon. */
export function isTrustedImageUrl(url: string | undefined): url is string {
  return typeof url === "string" && url.startsWith("https://");
}
