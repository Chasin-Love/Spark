/**
 * Two host read surfaces for user-facing **artifacts**.
 *
 * Warning: the artifact here is a deliverable (file / markdown / preset dashboard) that a script **publishes for the user to see**, not
 * \`RunSettlement.artifact\` (the top-level return value of the script). Both meanings coexist.
 *
 * Why they live **outside** \`JournalStorePort\`: it is word for word the same argument as \`listRuns\`: the engine follows only
 * its own ordinal chain via \`listNodes\`, and is never responsible for "which artifacts this run has" or "which entries a given dashboard has received".
 * Adding them to the domain port would require every journal implementation (including the engine's own in-memory implementation) to implement something
 * the engine does not do. Consumers decide the availability of the read surface by capability probing (\`typeof journal.listArtifactRows === "function"\`),
 * and the single source of truth for the signature is \`DwfRunIntrospectionQueries\`.
 *
 * Why it lives **outside** dwf-journal.ts: the two queries need only one db handle (they share no state with the write-read of run/actor/node/event),
 * and each carries a long argument for "why the source of the fetch is this table and why the order is this one".
 * Split the same way as dwf-journal-codecs.ts.
 */

import type { DatabaseSync } from "node:sqlite";
import type { NodeRecord } from "@spark/dynamic-workflow";
import { decodeNode, type DwfNodeRow } from "./dwf-journal-codecs.js";
import { listArtifactFieldItems } from "./dwf-journal-fields.js";
import { pageEventRows } from "./dwf-journal-pages.js";

/**
 * The paging bag of {@link listArtifactItems} (cursor = journal sequence). For the rules of the two bounds see
 * dwf-journal-pages.ts: it closes when the count reaches \`limit\`, or when one more entry would exceed \`maxBytes\`, and the first entry is always included.
 *
 * Both are **required**, and the storage layer honors them exactly without adding its own ceiling: the default and clamping of the page size belong to the gateway, and an unbounded
 * fetch query is the one shape that should not exist here. \`hasMore\` is decided here (whether there are still rows after the closing point), and the caller does not need
 * to guess by "fetching one more".
 */
export interface DwfArtifactItemsQuery {
  /**
   * Returns only entries whose sequence is **strictly greater than** this value. The cursor is "the last sequence already read" rather than an offset,
   * word for word the same semantics as \`listEvents\`: the dashboard hook uses exactly the cursor it already uses.
   */
  afterSequence?: number;
  limit: number;
  maxBytes: number;
  /**
   * Fetch only these field paths (dwf-journal-fields.ts), each value at most \`maxValueBytes\`; when given, the entry carries
   * \`fields\` and no \`item\`, and \`maxBytes\` is counted on the fetched field values. Default = the whole item.
   */
  fields?: { paths: readonly string[]; maxValueBytes: number };
}

/**
 * A \`report\` entry fed to a preset artifact, **located by journal sequence**.
 *
 * Why the key is sequence rather than (siteId, ordinal): the UI's incremental fetch cursor is that same journal
 * sequence (\`afterSequence\`, the shape of the same-run event query), and dwf_node does not have it. The site coordinates are still returned with the row:
 * the reveal animation needs a React key that is stable across refetches, and both sequence and the coordinates satisfy it.
 */
export interface DwfArtifactItem {
  /** The original value of the reported item (any JSON; \`REPORT_CAPS\` already guarantees it is bounded on the write side). Absent when only fields are fetched.*/
  item?: unknown;
  /** When only fields are fetched: path -> value, and a path that cannot be walked is not in the table.*/
  fields?: Record<string, unknown>;
  ordinal: number;
  sequence: number;
  siteId: string;
}

/**
 * The **artifact rows** of this run (\`kind = 'artifact'\`), in persistence order (\`order by id\`).
 *
 * One row = one version (publishing the same id again is a new row and history is kept), so the caller groups by \`artifactId\`
 * and takes the version from each row's \`result\` (\`ArtifactVersionRecord\`). The order is **insertion order** and not
 * \`order by artifact_id, ordinal\`: the order of versions is the order of persistence, and that rows of the same id happen to be contiguous
 * is only a coincidence; resting the display order on it would make versions look out of order for a script that publishes interleaved.
 *
 * A failed publish is also in the result (\`status: "failed"\` + \`error\`): the read surface must be able to say "this publish did not
 * succeed", and filtering it out would make a user-visible failure nonexistent on every surface.
 */
export function listArtifactRows(db: DatabaseSync, runId: string): NodeRecord[] {
  const rows = db
    .prepare("select * from dwf_node where run_id = ? and kind = 'artifact' order by id")
    .all(runId) as unknown as DwfNodeRow[];
  return rows.map(decodeNode);
}

/**
 * How many tagged report entries each preset artifact has received (the dashboard's data volume, \`itemCount\`). \`group by\` is pushed down to SQLite,
 * and \`dwf_node_artifact_idx (run_id, artifact_id)\` is exactly this shape: not a single row is read out. Previously the host read the whole
 * node table (with every report item) into memory and counted in JS, and for a run that reported 65,536 entries every inventory query
 * decoded all the items again (docs/execution-engine.md "Reading the journal").
 */
export function countTaggedReports(db: DatabaseSync, runId: string): ReadonlyMap<string, number> {
  const rows = db
    .prepare(
      `
      select artifact_id, count(*) as total from dwf_node
      where run_id = ? and kind = 'report' and artifact_id is not null
      group by artifact_id
      `,
    )
    .all(runId) as unknown as { artifact_id: string; total: number | bigint }[];
  return new Map(rows.map((row) => [row.artifact_id, Number(row.total)]));
}

/**
 * The \`report\` entries fed to a preset artifact, paged in ascending journal sequence (the dashboard's fetch surface).
 *
 * The source of the fetch is **dwf_event and not dwf_node**, even though both tables record the same batch of tagged reports. The reason is the cursor:
 * the UI pulls incrementally by the event log's \`sequence\`, while dwf_node has no sequence and only a
 * composite coordinate (siteId, ordinal); forging a total order on it would amount to building a second cursor semantics for the same data.
 * So the filter is pushed down as \`json_extract(payload_json, '\$.artifactId') = ?\`, and \`dwf_event_artifact_idx\`
 * (the expression index of 0029) is exactly this shape.
 *
 * \`type = 'report'\` is also in the condition: the \`type\` column is a redundancy stored for pushdown (the payload has a copy too). Without it,
 * an event of another kind that happens to carry \`artifactId\` (today only \`artifact-published\`, which carries a nested
 * \`artifact.id\` rather than a top-level \`artifactId\`, but tomorrow may not) would get mixed into the dashboard's data stream.
 *
 * An untagged report is naturally excluded: its payload has no \`artifactId\` key at all, \`json_extract\`
 * gives NULL, and SQL's \`= ?\` does not match NULL.
 */
export function listArtifactItems(
  db: DatabaseSync,
  runId: string,
  artifactId: string,
  query: DwfArtifactItemsQuery,
): { items: DwfArtifactItem[]; hasMore: boolean } {
  if (query.fields !== undefined) {
    return listArtifactFieldItems(db, runId, artifactId, {
      ...(query.afterSequence === undefined ? {} : { afterSequence: query.afterSequence }),
      fields: query.fields.paths,
      limit: query.limit,
      maxBytes: query.maxBytes,
      maxValueBytes: query.fields.maxValueBytes,
    });
  }
  const { rows, hasMore } = pageEventRows(db, runId, query, {
    sql: " and type = 'report' and json_extract(payload_json, '$.artifactId') = ?",
    params: [artifactId],
  });
  const items = rows.map((row) => {
    // The payload is the \`RunEvent\` stringified as-is by appendEvent, so the narrow shape here has the same source as
    // \`{ type: "report"; instance: InstanceRef; item: unknown; artifactId?: string }\`.
    const payload = JSON.parse(row.payload_json) as {
      instance: { ordinal: number; siteId: string };
      item: unknown;
    };
    return {
      sequence: row.sequence,
      siteId: payload.instance.siteId,
      ordinal: payload.instance.ordinal,
      item: payload.item,
    };
  });
  return { items, hasMore };
}
