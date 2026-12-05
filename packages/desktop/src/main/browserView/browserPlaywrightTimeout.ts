export const PLAYWRIGHT_DEFAULT_TIMEOUT_MS = 3_000;

/**
 * The built-in browser uses a short failure budget for routine Playwright operations: 3s by default, with the cap given at each call site.
 * The old IAB directly adopted 30s, causing long useless polling after a misguessed locator; a unified normalizer keeps adapters from drifting again.
 */
export function normalizePlaywrightTimeout(
  timeoutMs: number | undefined,
  max = PLAYWRIGHT_DEFAULT_TIMEOUT_MS,
): number {
  const requested = typeof timeoutMs === "number" ? timeoutMs : PLAYWRIGHT_DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(0, requested), max || PLAYWRIGHT_DEFAULT_TIMEOUT_MS);
}
