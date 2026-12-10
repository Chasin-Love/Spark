/**
 * Generate CSS attribute selectors from the test-ids constant values.
 * Usage: sel(TID_LOGIN_BUTTON) => '[data-testid="login-button"]'
 */
export function sel(tid: string): string {
  return `[data-testid="${tid}"]`;
}
