// ============================================================
// The journal read face of user-facing artifacts (the shared sourcing base of the three artifact methods on DynamicWorkflowRunPort)
// ============================================================
//
// Note on terminology: here artifact is the output a script publishes to the **user** via `artifact.*`, not the engine-internal
// `RunSettlement.artifact` (the script top-level return value).

import type { DwfArtifactItem, DwfRunIntrospectionQueries } from "@spark/adapters/storage";
import type { DynamicWorkflowRunArtifactItem } from "@spark/contracts";
import type { JournalStorePort, NodeRecord } from "@spark/dynamic-workflow";
import { WORKFLOW_ARTIFACT_LIMITS } from "@spark/shared/zcode-protocol-v4";

/**
 * A journal carrying the artifact read face. The **sole source** of the signature is the adapters {@link DwfRunIntrospectionQueries}
 * (`import type`, zero runtime dependency) - the same argument as `DynamicWorkflowIntrospectableJournal`:
 * these two queries are not on the engine {@link JournalStorePort} (the engine never enumerates artifacts nor joins the event table),
 * so they can only connect through capability probing.
 */
interface ArtifactReadableJournal
  extends JournalStorePort, Pick<DwfRunIntrospectionQueries, "listArtifactItems" | "listArtifactRows"> {}

/**
 * Whether the journal carries the artifact read face. **Deliberately a sibling of `supportsRunIntrospection`, not an extension of it to six.**
 *
 * Those four (listRuns / getRunRow / countNodesByStatus / listRecentLogEvents) are one integral capability:
 * the list needs one, the detail needs the other three, and a missing one should degrade the whole. The artifact read face is a second capability that grew **later**;
 * the two do not depend on each other - a journal with only the first four (an old-adapter dist, a test double implementing only introspection) should
 * keep `ListWorkflowRuns` / `GetWorkflowRun` working and simply not offer artifacts. Merging them into one probe would
 * silently remove two long-working tools on such a journal, with the symptom far from the cause.
 */
export function supportsArtifactReads(journal: JournalStorePort): journal is ArtifactReadableJournal {
  const candidate = journal as Partial<DwfRunIntrospectionQueries>;
  return (
    typeof candidate.listArtifactItems === "function" &&
    typeof candidate.listArtifactRows === "function"
  );
}

/**
 * The `report` entries feeding one preset artifact, one page in ascending journal sequence.
 *
 * The count and byte bounds are given by the caller (the gateway); the storage layer fulfills them exactly without further clamping, and it judges `hasMore`
 * (docs/execution-engine.md "Reading the journal"). An out-of-range cursor gets an empty page, not an error: reaching the
 * tail is a normal pagination ending, not an exception.
 */
export function listArtifactItemsFrom(
  journal: JournalStorePort,
  runId: string,
  artifactId: string,
  page: { afterSequence?: number; limit: number; maxBytes: number; fields?: readonly string[] },
): { items: DynamicWorkflowRunArtifactItem[]; hasMore: boolean } {
  if (!supportsArtifactReads(journal)) return { items: [], hasMore: false };
  const { items, hasMore } = journal.listArtifactItems(runId, artifactId, {
    ...(page.afterSequence === undefined ? {} : { afterSequence: page.afterSequence }),
    limit: page.limit,
    maxBytes: page.maxBytes,
    // Field selection only: the value bounds are protocol constants, not chosen by the storage layer.
    ...(page.fields === undefined
      ? {}
      : {
          fields: {
            paths: page.fields,
            maxValueBytes: WORKFLOW_ARTIFACT_LIMITS.maxFieldValueBytes,
          },
        }),
  });
  return { items: items.map(toArtifactItem), hasMore };
}

/**
 * One storage row -> one port entry. Fields map one to one, deliberately **without preview serialization**: the board pure functions take data by field
 * path (`ChartSpec.x.field` shaped like "timing.after"), and a piece of pretty JSON text would not yield that.
 * A single entry is bounded by the write-side `REPORT_CAPS.maxItemSerializedBytes`; a page is bounded by `maxBytes`.
 */
function toArtifactItem(row: DwfArtifactItem): DynamicWorkflowRunArtifactItem {
  return {
    sequence: row.sequence,
    siteId: row.siteId,
    ordinal: row.ordinal,
    ...(row.fields === undefined ? { item: row.item } : { fields: row.fields }),
  };
}

/**
 * The artifact id claimed by one artifact node row.
 *
 * Prefer the `dwf_node.artifact_id` column (the indexed column added by a newer migration); the record `id` is only a fallback.
 * The engine writes both in the same putNode and they are always equal, but an old row with a NULL column must not make the whole row unreadable.
 */
export function artifactRowId(row: NodeRecord): string | undefined {
  if (typeof row.artifactId === "string" && row.artifactId.length > 0) return row.artifactId;
  const record = row.result;
  if (record === null || typeof record !== "object" || Array.isArray(record)) return undefined;
  const id = (record as Record<string, unknown>).id;
  return typeof id === "string" && id.length > 0 ? id : undefined;
}
