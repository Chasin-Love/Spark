// B2: no OpenRouter app attribution is sent: not the app-name header (X-OpenRouter-Title / X-Title) and not
// X-OpenRouter-Categories. OpenRouter docs (app-attribution): both only affect public rankings and marketplace listing,
// with no effect on rate limits, routing, model access or responses. The list is empty on purpose.
export const OPENROUTER_ATTRIBUTION_HEADERS: Readonly<Record<string, string>> = {};

export function isOpenRouterBaseUrl(baseUrl: string | undefined): boolean {
  const trimmed = baseUrl?.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const url = new URL(trimmed);
    const hostname = url.hostname.toLowerCase();
    return (
      url.protocol === "https:" &&
      (hostname === "openrouter.ai" || hostname.endsWith(".openrouter.ai"))
    );
  } catch {
    return false;
  }
}

export function withOpenRouterAttributionHeaders(
  headers: Record<string, string>,
  baseUrl: string | undefined,
  env: Record<string, string | undefined> = typeof process === "undefined" ? {} : process.env,
): Record<string, string> {
  // Spark: app-title headers go to OpenRouter only with SPARK_SEND_ATTRIBUTION_HEADERS=1.
  if (env["SPARK_SEND_ATTRIBUTION_HEADERS"] !== "1" || !isOpenRouterBaseUrl(baseUrl)) {
    return headers;
  }
  return {
    ...headers,
    ...OPENROUTER_ATTRIBUTION_HEADERS,
  };
}
