import { createHash } from "node:crypto";
import type { SessionDeletionSnapshot, SessionId, SessionStorePort } from "@spark/contracts";
import type { SessionDataFilesPort } from "@spark/adapters/storage";
import {
  v4SessionDeletionParamsSchema,
  v4SessionDeletionExecuteParamsSchema,
  v4SessionDeletionPreviewBatchParamsSchema,
  type V4SessionDeletionParams,
  type V4SessionDeletionPreviewBatchParams,
  type V4SessionDeletionPreviewBatchResult,
  type V4SessionDeletionExecuteParams,
  type V4SessionDeletionPreview,
  type V4SessionDeletionResult,
} from "@spark/shared/zcode-protocol-v4";
import { createSessionResidentPoolHost, deactivateSessionRecord } from "../session-residency.js";
import { parseParams, type ZCodeProtocolAgentServerContext } from "../server-types.js";

export interface SessionDeletionHost {
  store: Required<
    Pick<
      SessionStorePort,
      "inspectSessionDeletions" | "beginSessionDeletion" | "completeSessionDeletion"
    >
  >;
  files: SessionDataFilesPort;
  busy(id: string): boolean;
  loaded?(id: string): boolean;
  release(id: string): Promise<void>;
  forget(id: string): void;
}

type SessionDataFile = Awaited<
  ReturnType<NonNullable<SessionDataFilesPort["listSessionFiles"]>>
>[number];
type InspectOutcome =
  | { snapshot: SessionDeletionSnapshot; preview: V4SessionDeletionPreview; scan: boolean }
  | { error: unknown };

function buildPreview(
  host: SessionDeletionHost,
  params: V4SessionDeletionParams,
  snapshot: SessionDeletionSnapshot,
  files: Array<SessionDataFile & { sessionId: string }>,
): V4SessionDeletionPreview {
  const retainedArtifacts = snapshot.references.flatMap((ref) => {
    const matched = files.filter(
      (file) =>
        file.sessionId === ref.sessionId &&
        file.kind === "artifact" &&
        file.name.includes(ref.artifactId),
    );
    return matched.length
      ? matched.map((file) => ({ ...ref, fileName: file.name }))
      : [{ ...ref, fileName: ref.artifactId }];
  });
  const blockedReason =
    snapshot.foreignRuntime || snapshot.localRuntimeIds.some((id) => host.loaded?.(id) === false)
      ? ("in-use" as const)
      : snapshot.pendingWork || snapshot.sessionIds.some((id) => host.busy(id))
        ? ("running" as const)
        : !snapshot.sessionIds.length
          ? ("not-found" as const)
          : undefined;
  return {
    sessionId: params.sessionId,
    revision: createHash("sha256")
      .update(
        JSON.stringify([
          snapshot.revision,
          files.map((f) => [f.relativePath, f.bytes]),
          blockedReason,
        ]),
      )
      .digest("hex"),
    sessionIds: snapshot.sessionIds,
    forks: snapshot.forks,
    retainedArtifacts,
    deletedFiles: files.filter(
      (file) =>
        !retainedArtifacts.some(
          (ref) =>
            ref.sessionId === file.sessionId &&
            ref.fileName === file.name &&
            file.kind === "artifact",
        ),
    ).length,
    blockedReason,
    incomplete: snapshot.deleting,
    completed: snapshot.completed,
  };
}

/**
 * The pre-check of a batch of roots, results in input order; a single failure is recorded on its own item only.
 *
 * Fix reason: item-by-item pre-check ran 13 reference full-table scans per root (see inspectSessionDeletions).
 * The fix: hand the whole batch to the storage layer for one scan. References can only point at existing artifacts, so first take the
 * owned tree by a no-artifact check, then decide by artifact files; roots with artifacts get one more batched reference round. The execution phase walks the same function,
 * passing the same decision into the write lock for revalidation, so revision matches the pre-check.
 */
async function inspectMany(
  host: SessionDeletionHost,
  items: readonly V4SessionDeletionParams[],
): Promise<InspectOutcome[]> {
  const listSessionFiles = host.files.listSessionFiles;
  if (!listSessionFiles) throw new Error("session-data.unavailable");
  const listed = new Map<string, Promise<SessionDataFile[]>>();
  const filesOf = (id: string) => {
    let files = listed.get(id);
    if (!files) {
      files = listSessionFiles(id);
      // A failed enumeration is still recorded as a per-item error by the caller reading that item; here only unhandled rejections are avoided.
      files.catch(() => undefined);
      listed.set(id, files);
    }
    return files;
  };
  const outcomes: InspectOutcome[] = [];
  const scan = items.map(() => false);
  let pending = items.map((_, index) => index);
  for (let round = 0; pending.length; round++) {
    const target = (index: number) => ({
      sessionId: items[index]!.sessionId as SessionId,
      scanArtifactReferences: scan[index],
    });
    let snapshots: Array<SessionDeletionSnapshot | { error: unknown }>;
    try {
      snapshots = await host.store.inspectSessionDeletions(pending.map(target));
    } catch (batchError) {
      // A storage exception of one root (say, a corrupted deleted-credential JSON) must not drag down the rest of the batch:
      // on batch failure, re-query root by root, recording only the still-failing ones as per-item errors.
      if (pending.length === 1) snapshots = [{ error: batchError }];
      else {
        snapshots = [];
        for (const index of pending)
          snapshots.push(
            await host.store.inspectSessionDeletions([target(index)]).then(
              ([snapshot]) => snapshot!,
              (error: unknown) => ({ error }),
            ),
          );
      }
    }
    const next: number[] = [];
    for (const [position, index] of pending.entries()) {
      const params = items[index]!;
      const entry = snapshots[position]!;
      if ("error" in entry) {
        outcomes[index] = { error: entry.error };
        continue;
      }
      const snapshot = entry;
      try {
        if (
          snapshot.workspacePath &&
          (snapshot.workspacePath !== params.workspace.workspacePath ||
            (snapshot.workspaceIdentity ?? "") !== (params.workspace.workspaceIdentity ?? ""))
        )
          throw new Error("session-data.identity-mismatch");
        const files: Array<SessionDataFile & { sessionId: string }> = [];
        for (const sessionId of snapshot.sessionIds)
          for (const file of await filesOf(sessionId)) files.push({ ...file, sessionId });
        // Only one re-query round: by a second round the owned tree would have changed again, the revision would differ, and execution refuses as changed.
        if (round === 0 && files.some((file) => file.kind === "artifact")) {
          scan[index] = true;
          next.push(index);
          continue;
        }
        outcomes[index] = {
          snapshot,
          preview: buildPreview(host, params, snapshot, files),
          scan: scan[index]!,
        };
      } catch (error) {
        outcomes[index] = { error };
      }
    }
    pending = next;
  }
  return outcomes;
}
async function inspect(host: SessionDeletionHost, params: V4SessionDeletionParams) {
  const outcome = (await inspectMany(host, [params]))[0]!;
  if ("error" in outcome) throw outcome.error;
  return outcome;
}
function errorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string")
    return error.code || "session-data.unavailable";
  return (error instanceof Error && error.message) || "session-data.unavailable";
}
export async function previewSessionDeletionWith(
  host: SessionDeletionHost,
  params: V4SessionDeletionParams,
): Promise<V4SessionDeletionPreview> {
  return (await inspect(host, params)).preview;
}
export async function previewSessionDeletionsWith(
  host: SessionDeletionHost,
  params: V4SessionDeletionPreviewBatchParams,
): Promise<V4SessionDeletionPreviewBatchResult> {
  return {
    results: (await inspectMany(host, params.items)).map((outcome) =>
      "error" in outcome
        ? { error: { code: errorCode(outcome.error) } }
        : { preview: outcome.preview },
    ),
  };
}
export async function executeSessionDeletionWith(
  host: SessionDeletionHost,
  params: V4SessionDeletionExecuteParams,
): Promise<V4SessionDeletionResult> {
  const { snapshot, preview, scan } = await inspect(host, params);
  const result = {
    sessionId: params.sessionId,
    sessionIds: preview.sessionIds,
    retainedArtifacts: preview.retainedArtifacts.length,
  };
  if (snapshot.completed) return { ...result, status: "deleted" };
  if (preview.blockedReason) return { ...result, status: "blocked", reason: preview.blockedReason };
  if (!snapshot.deleting && preview.revision !== params.revision)
    return { ...result, status: "blocked", reason: "changed" };
  // The file check spans awaits; runtime is synchronously re-checked before admission, and after the persistence barrier commits, all new commands are refused.
  if (snapshot.sessionIds.some((id) => host.busy(id)))
    return { ...result, status: "blocked", reason: "running" };
  let admitted = snapshot.deleting;
  try {
    await host.store.beginSessionDeletion(
      params.sessionId as SessionId,
      snapshot.revision,
      params.operationId,
      preview.retainedArtifacts.map((ref) => ({
        sessionId: ref.sessionId as SessionId,
        artifactId: ref.artifactId,
      })),
      { scanArtifactReferences: scan },
    );
    admitted = true;
    for (const id of snapshot.sessionIds) await host.release(id);
    for (const id of snapshot.sessionIds)
      await host.files.removeSession(
        id,
        preview.retainedArtifacts
          .filter((ref) => ref.sessionId === id)
          .map((ref) => ref.artifactId),
      );
    await host.store.completeSessionDeletion(params.sessionId as SessionId);
    for (const id of snapshot.sessionIds) host.forget(id);
    return { ...result, status: "deleted" };
  } catch (error) {
    const reason =
      error && typeof error === "object" && "code" in error && typeof error.code === "string"
        ? error.code
        : "unavailable";
    return { ...result, status: admitted ? "incomplete" : "blocked", reason };
  }
}
function hostFromContext(context: ZCodeProtocolAgentServerContext): SessionDeletionHost {
  const store = context.deps.sessionStore;
  const files = context.deps.sessionDataFiles;
  if (
    !store?.inspectSessionDeletions ||
    !store.beginSessionDeletion ||
    !store.completeSessionDeletion ||
    !files
  )
    throw new Error("session-data.unavailable");
  const pool = createSessionResidentPoolHost(context);
  return {
    store: {
      inspectSessionDeletions: store.inspectSessionDeletions.bind(store),
      beginSessionDeletion: store.beginSessionDeletion.bind(store),
      completeSessionDeletion: store.completeSessionDeletion.bind(store),
    },
    files,
    loaded: (id) => context.sessions.has(id),
    busy(id) {
      if (context.sessionCreationIds?.has(id) || (context.sessionRequestCounts?.get(id) ?? 0) > 0)
        return true;
      const facts = pool.readResidencyFacts(id);
      return Boolean(
        facts &&
        (facts.hasResidencyBlockingWork || facts.hasPendingInteractions || facts.hasQueuedCommands),
      );
    },
    release: (id) => deactivateSessionRecord(context, id),
    forget: (id) => context.v4Gateway?.forgetIndexedSession(id),
  };
}
export async function previewSessionDeletion(
  context: ZCodeProtocolAgentServerContext,
  raw: unknown,
) {
  return previewSessionDeletionWith(
    hostFromContext(context),
    parseParams(v4SessionDeletionParamsSchema, raw),
  );
}
export async function previewSessionDeletions(
  context: ZCodeProtocolAgentServerContext,
  raw: unknown,
) {
  return previewSessionDeletionsWith(
    hostFromContext(context),
    parseParams(v4SessionDeletionPreviewBatchParamsSchema, raw),
  );
}
export async function executeSessionDeletion(
  context: ZCodeProtocolAgentServerContext,
  raw: unknown,
) {
  const result = await executeSessionDeletionWith(
    hostFromContext(context),
    parseParams(v4SessionDeletionExecuteParamsSchema, raw),
  );
  context.logger?.info("Session permanent deletion", {
    event: "session.permanent_delete",
    status: result.status === "deleted" ? "completed" : "failed",
    deletionStatus: result.status,
    retainedArtifacts: result.retainedArtifacts,
  });
  return result;
}
