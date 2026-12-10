const PROVIDER_CONFIG_POLLING_SETTLE_MS = 2_000;

/**
 * Personal Provider Config is read by the running Agent on a polling cycle.
 * E2E uniformly leaves two seconds after the final save, no longer relying on the removed Registry push log.
 */
export async function waitForProviderConfigPolling(): Promise<void> {
  await browser.pause(PROVIDER_CONFIG_POLLING_SETTLE_MS);
}
