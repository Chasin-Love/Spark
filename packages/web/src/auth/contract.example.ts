import type { WebAuthContract } from "#src/auth/contract.js";

/** reads restore only the cache; explicit login is initiated by a click event, with the cancel signal covering all network waits. */
export async function exampleWebAuth(auth: WebAuthContract, signal: AbortSignal): Promise<void> {
  if (!(await auth.restoreCachedSession())) await auth.startLogin({ provider: "zai_cn", signal });
}
