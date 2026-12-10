// The CLI execution face of thorough project-data deletion (v4/storage/sessionData/*).
// Spec: docs/superpowers/specs/2026-10-24-project-management.md "delete data thoroughly".
import type { SessionId } from "@spark/contracts";
import {
  v4SessionDataParamsSchema,
  type V4SessionDataMeasureResult,
  type V4SessionDataParams,
  type V4SessionDataPurgeResult,
} from "@spark/shared/forge-protocol-v4";
import { deactivateSessionRecord, readSessionBusyState } from "../session-residency.js";
import { parseParams, type ForgeProtocolAgentServerContext } from "../server-types.js";
import type { SessionDataHost } from "./contract.js";

export type { SessionDataHost } from "./contract.js";

const UNKNOWN_FAILURE_CODE = "unknown";

function failureCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" && code ? code : UNKNOWN_FAILURE_CODE;
}

async function trees(host: SessionDataHost, params: V4SessionDataParams) {
  const owned = await host.store.listOwnedSessionTrees(params.sessionIds as SessionId[]);
  // A root no longer in the store is still processed by its own ID: leftover session files are cleaned, and the result reports success with 0 rows deleted.
  return params.sessionIds.map((root) => {
    const ids = owned.get(root as SessionId) ?? [];
    return { root, ids: ids.length ? ids : [root] };
  });
}

export async function measureSessionDataWith(
  host: SessionDataHost,
  params: V4SessionDataParams,
): Promise<V4SessionDataMeasureResult> {
  const sessions = [];
  for (const { root, ids } of await trees(host, params)) {
    const sizes = await Promise.all(ids.map((id) => host.files.measureSession(id)));
    sessions.push({ sessionId: root, bytes: sizes.reduce((sum, bytes) => sum + bytes, 0) });
  }
  const memory = await Promise.all(
    params.directories.map(async (directory) => ({
      workspacePath: directory.workspacePath,
      bytes: await host.files.measureMemory(directory),
    })),
  );
  return { sessions, memory };
}

/**
 * A tree whose attachments are still referenced by sessions not deleted this time is kept whole: forks, rewinds and workflow transcripts copy parts by value,
 * `forge-artifact://<source session>/...` still points at the source session attachment directory. Keeping one tree makes it a referencer too; iterate to the fixed point.
 */
async function referencedRoots(
  host: SessionDataHost,
  candidates: ReadonlyArray<{ root: string; ids: string[] }>,
  removable: Set<string>,
): Promise<Set<string>> {
  const referrers = await host.store.listArtifactReferrers(
    candidates.flatMap(({ ids }) => ids) as SessionId[],
  );
  const referenced = new Set<string>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const { root, ids } of candidates) {
      if (referenced.has(root)) continue;
      const outside = ids.some((id) =>
        (referrers.get(id as SessionId) ?? []).some((referrer) => !removable.has(referrer)),
      );
      if (!outside) continue;
      referenced.add(root);
      for (const id of ids) removable.delete(id);
      changed = true;
    }
  }
  return referenced;
}

export async function purgeSessionDataWith(
  host: SessionDataHost,
  params: V4SessionDataParams,
): Promise<V4SessionDataPurgeResult> {
  const result: V4SessionDataPurgeResult = { deleted: [], kept: [], failed: [], memory: [] };
  const all = await trees(host, params);
  // A running session (including its running children) is kept whole: deleting a session being written would fail turn writes.
  const running = new Set(
    all
      .filter(({ ids }) => ids.some((id) => host.residency(id) === "busy"))
      .map(({ root }) => root),
  );
  const candidates = all.filter(({ root }) => !running.has(root));
  const referenced = await referencedRoots(
    host,
    candidates,
    new Set(candidates.flatMap(({ ids }) => ids)),
  );
  for (const { root, ids } of all) {
    if (running.has(root)) {
      result.kept.push({ sessionId: root, reason: "running" });
      continue;
    }
    if (referenced.has(root)) {
      result.kept.push({ sessionId: root, reason: "referenced" });
      continue;
    }
    try {
      for (const id of ids) if (host.residency(id) === "idle") await host.release(id);
      // Files before rows: when file deletion fails the rows remain, and a retry can still find those files by session.
      let bytes = 0;
      for (const id of ids) bytes += await host.files.removeSession(id);
      await host.store.purgeSessions([root as SessionId]);
      // Only after files and rows are both deleted is the list projection removed; on failure sessions-index and the Host mirror stay as they were.
      for (const id of ids) host.forgetIndexed(id);
      result.deleted.push({ sessionId: root, bytes });
    } catch (error) {
      result.failed.push({ sessionId: root, code: failureCode(error) });
    }
  }
  for (const directory of params.directories) {
    try {
      result.memory.push({
        workspacePath: directory.workspacePath,
        bytes: await host.files.removeMemory(directory),
      });
    } catch (error) {
      result.failed.push({ workspacePath: directory.workspacePath, code: failureCode(error) });
    }
  }
  return result;
}

function hostFromContext(context: ForgeProtocolAgentServerContext): SessionDataHost {
  const store = context.deps.sessionStore;
  const files = context.deps.sessionDataFiles;
  if (
    !store?.listOwnedSessionTrees ||
    !store.listArtifactReferrers ||
    !store.purgeSessions ||
    !files
  )
    throw new Error("Session data deletion is unavailable");
  return {
    store: {
      listOwnedSessionTrees: store.listOwnedSessionTrees.bind(store),
      listArtifactReferrers: store.listArtifactReferrers.bind(store),
      purgeSessions: store.purgeSessions.bind(store),
    },
    files,
    residency: (sessionId) => readSessionBusyState(context, sessionId),
    // Fix reason: it used to dispose(deleted:true) in deleteSession order, publishing session.removed before files were deleted;
    // when file deletion failed (EACCES/EBUSY) the Host already treated the task as deleted while the CLI row remained. Here only resident deactivation is done.
    release: (sessionId) => deactivateSessionRecord(context, sessionId),
    forgetIndexed: (sessionId) => context.v4Gateway?.forgetIndexedSession(sessionId),
  };
}

export async function measureSessionData(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<V4SessionDataMeasureResult> {
  return measureSessionDataWith(
    hostFromContext(context),
    parseParams(v4SessionDataParamsSchema, rawParams),
  );
}

export async function purgeSessionData(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<V4SessionDataPurgeResult> {
  const params = parseParams(v4SessionDataParamsSchema, rawParams);
  const result = await purgeSessionDataWith(hostFromContext(context), params);
  context.logger?.info("Session data purged", {
    event: "forge_protocol.session_data.purged",
    deleted: result.deleted.length,
    kept: result.kept.length,
    failed: result.failed.length,
  });
  return result;
}

export { restoreSessions, restoreSessionsWith } from "./restore.js";

export {
  previewSessionDeletion,
  previewSessionDeletions,
  executeSessionDeletion,
} from "./permanent-deletion.js";
