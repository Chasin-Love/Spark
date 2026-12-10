// Spark: remote icon URLs (vendor CDN or any web host) are never fetched by the suggestion chips.
// A remote http(s) URL is swapped for the given local fallback; bundled local icons pass through.
export function localSuggestedIconUrl(
  url: string | undefined,
  fallback: string,
): string | undefined {
  return url && /^https?:\/\//i.test(url) ? fallback : url;
}
