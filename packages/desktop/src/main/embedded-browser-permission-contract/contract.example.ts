import type { EmbeddedBrowserPermissionContract } from "@desktop/main/embedded-browser-permission-contract/contract.js";

/** The assembly passes existing factories and dependencies in; the contract starts no second lifecycle. */
export function exampleEmbeddedBrowserPermission(
  contract: EmbeddedBrowserPermissionContract,
  ...args: Parameters<EmbeddedBrowserPermissionContract["applyEmbeddedBrowserPermissionPolicy"]>
) {
  return contract.applyEmbeddedBrowserPermissionPolicy(...args);
}
