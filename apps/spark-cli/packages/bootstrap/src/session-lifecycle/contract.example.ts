/**
 * The standard session-lifecycle call example: the agent learns by imitating code, and this is the piece to imitate.
 */
import type { SessionLifecycle } from "./contract.js";

export async function exampleSessionLifecycle(contract: SessionLifecycle): Promise<void> {
  await contract.ensureReady("existing-session");
  await contract.getState("existing-session");
  await contract.stop("existing-session");
}
