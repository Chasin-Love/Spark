/**
 * Standard call example for browser-local-preview: the agent writes code by imitation, and this is the piece it imitates.
 */
import type { BrowserLocalPreviewContract } from "@desktop/main/browser-local-preview/contract.js";

export async function exampleBrowserLocalPreview(
  contract: BrowserLocalPreviewContract,
): Promise<string> {
  return contract.resolveNavigation("file:///Users/dev/preview/index.html");
}
