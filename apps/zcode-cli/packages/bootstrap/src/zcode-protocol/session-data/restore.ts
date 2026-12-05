// Spark: undo of a soft delete (the "Recently deleted" screen). Clears the soft-delete mark only.
// Never recreates or rewrites data; idempotent; an id the store does not know is reported notFound.
import type { SessionId, SessionStorePort } from "@spark/contracts";
import {
  v4SessionRestoreParamsSchema,
  type V4SessionRestoreResult,
} from "@spark/shared/zcode-protocol-v4";
import { parseParams, type ZCodeProtocolAgentServerContext } from "../server-types.js";

export async function restoreSessionsWith(
  store: Pick<SessionStorePort, "restoreSoftDeletedSessions">,
  sessionIds: readonly string[],
): Promise<V4SessionRestoreResult> {
  if (!store.restoreSoftDeletedSessions) throw new Error("Session restore is unavailable");
  const restored = await store.restoreSoftDeletedSessions([...sessionIds] as SessionId[]);
  const restoredSet = new Set<string>(restored);
  return {
    restored: [...restoredSet],
    notFound: sessionIds.filter((id) => !restoredSet.has(id)),
  };
}

export async function restoreSessions(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<V4SessionRestoreResult> {
  const params = parseParams(v4SessionRestoreParamsSchema, rawParams);
  const store = context.deps.sessionStore;
  if (!store) throw new Error("Session restore is unavailable");
  const result = await restoreSessionsWith(store, params.sessionIds);
  context.logger?.info("Sessions restored from soft delete", {
    event: "zcode_protocol.session_data.restored",
    restored: result.restored.length,
    notFound: result.notFound.length,
  });
  return result;
}
