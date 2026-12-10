// ============================================================
// Reading back the bytes of a user-facing artifact (the implementation body of DynamicWorkflowRunPort.readArtifact)
// ============================================================
//
// Note on terminology: here artifact is the output a script publishes to the **user** via `artifact.*` (journal
// `kind = "artifact"` rows), **not** the engine-internal `RunSettlement.artifact` (the script top-level return value,
// called `output` / `result` on the port).
//
// Split out of dynamic-workflow-run-service.ts (that file already carries max-lines debt; no more added),
// the same reason the driver publish path was split into workflow-artifact-publish.ts: reading bytes once
// walks three steps - "authorize -> locate -> store" - and each carries a discipline that must be written down.
//
// **The authorization chain** (the same discipline as attachmentRead):
//
//   The caller-given (runId, artifactId, version)
//        │
//        |- (1) Does the dwf_run row for runId exist?              no -> undefined
//        |- (2) Does that row parent_session_id == this service parent session?  no -> undefined
//        |- (3) Does the journal have a completed artifact row       no -> undefined
//        |    for (artifactId, version)?
//        |- (4) Does that row record carry a uri? (preset boards do not)   no -> undefined
//        `- (5) Read from the store with the **row-carried** uri
//
// Step (5) is the whole point: a renderer-passed id is only used to **look up the row in the journal**, never to become a path directly.
// Any intermediate failure returns undefined instead of throwing - "no such version", "not your run", "this is a board"
// are the same business fact to the caller (the gateway normalizes to not found), and distinguishing them would only tell an overreaching caller
// which half it guessed right.

import type {
  DynamicWorkflowRunArtifactBytes,
  ToolArtifactStorePort,
} from "@spark/contracts";
import type { JournalStorePort } from "@spark/dynamic-workflow";

import {
  artifactRowId,
  supportsArtifactReads,
} from "./dynamic-workflow-run-artifact-queries.js";

interface WorkflowArtifactReadDeps {
  journal: JournalStorePort;
  /** This service parent session (= this app session). The comparison target of authorization-chain step (2). */
  parentSessionId: string;
  /**
   * The home of bytes. **Optional**: a pure-replay / store-less assembly cannot reach bytes, in which case the whole read-back is absent
   * (two faces of the same assembly fact as the driver-side `ArtifactStoreUnavailable`).
   */
  artifactStore?: ToolArtifactStorePort;
}

/**
 * Read all bytes of one artifact version. Chunking belongs to the gateway (<= 512 KiB a chunk); here the whole is returned at once - the
 * 20 MiB cap is level with attachment, and compared with "one read, one authorization", cutting the authorization chain into a chunk loop
 * would only re-walk the journal for every chunk.
 */
export async function readWorkflowArtifactBytes(
  deps: WorkflowArtifactReadDeps,
  runId: string,
  artifactId: string,
  version: number,
): Promise<DynamicWorkflowRunArtifactBytes | undefined> {
  const store = deps.artifactStore;
  // Binary read-back is an **optional member**: a store without it must not fall back to a text read plus decode - that is exactly
  // the bug recorded on ToolBinaryArtifactReadResult (an office file decoded as utf8 is corrupted on the spot).
  if (store?.readToolResultBinaryArtifact === undefined) return undefined;

  // (1)(2): the run exists and belongs to this session. getRun is on the engine port, no introspection capability probing needed.
  const run = deps.journal.getRun(runId);
  if (run === undefined) return undefined;
  // Old rows with NULL parent_session_id **do not pass**: the design requires sessionId to equal that run
  // parentSessionId, and NULL means there is nothing to compare - "cannot decide" is not "decided to pass".
  if (run.parentSessionId === undefined || run.parentSessionId !== deps.parentSessionId) {
    return undefined;
  }

  // (3)(4): locate the row in the journal and take the row-carried uri.
  const located = locateArtifactVersion(deps.journal, runId, artifactId, version);
  if (located === undefined) return undefined;

  // (5): only at this point is the store touched, and what feeds it is the **row-carried** uri.
  const result = await store.readToolResultBinaryArtifact({ uri: located.uri });
  return {
    bytes: result.bytes,
    // contentType takes the value on the **journal record**, not the one the store re-infers by filename: the record carries the one the
    // driver computed from the extension table and `opts.contentType` can override, and it is exactly the UI
    // exact-match contract for dispatching renderers. The store inference table knows only 8 extensions; using it would turn `.csv` into application/json.
    contentType: located.contentType ?? result.contentType,
  };
}

/**
 * Finds the **completed** artifact row for `(artifactId, version)` in the journal and takes its
 * `uri` and `contentType`.
 *
 * Only completed counts: a failed publish claims no id / kind / version and its `result` is empty,
 * so letting it through would only read with an undefined uri. A preset-board record has no `uri` (it has no bytes; its data is
 * the tagged report rows in the journal) - likewise blocked here, and the caller gets undefined.
 */
function locateArtifactVersion(
  journal: JournalStorePort,
  runId: string,
  artifactId: string,
  version: number,
): { uri: string; contentType?: string } | undefined {
  if (!supportsArtifactReads(journal)) return undefined;
  for (const row of journal.listArtifactRows(runId)) {
    if (row.status !== "completed") continue;
    if (artifactRowId(row) !== artifactId) continue;
    const record = row.result;
    if (record === null || typeof record !== "object" || Array.isArray(record)) continue;
    const fields = record as Record<string, unknown>;
    if (fields.version !== version) continue;
    const uri = typeof fields.uri === "string" && fields.uri.length > 0 ? fields.uri : undefined;
    if (uri === undefined) return undefined;
    const contentType =
      typeof fields.contentType === "string" && fields.contentType.length > 0
        ? fields.contentType
        : undefined;
    return { uri, ...(contentType === undefined ? {} : { contentType }) };
  }
  return undefined;
}
