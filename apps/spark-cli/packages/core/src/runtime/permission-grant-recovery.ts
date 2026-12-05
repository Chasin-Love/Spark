import type { AgentRuntimeInternal } from "./internal.js";

// No second copy of permissions/queue is saved; only the recovery action for a transaction already committed but whose event is not yet published is recorded.
export const unpublishedPermissionGrants = new WeakMap<
  AgentRuntimeInternal,
  {
    interactionId: string;
    recover: () => Promise<string>;
  }
>();

export async function recoverPendingPermissionGrant(runtime: AgentRuntimeInternal): Promise<void> {
  await unpublishedPermissionGrants.get(runtime)?.recover();
}
