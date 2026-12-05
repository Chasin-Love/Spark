/**
 * A read paged on dwf_event by the two bounds of count **and bytes** (docs/execution-engine.md "Reading the journal"):
 * one page of the event log ({@link listEventPage}) and one page of dashboard entries (\`listArtifactItems\` of dwf-journal-artifacts.ts)
 * share this one query.
 *
 * The page rule: take rows in ascending sequence, and close when the count reaches \`limit\`, or when one more row would make the payload bytes of this page exceed
 * \`maxBytes\`; the first row is always included (a row whose payload exceeds \`maxBytes\` forms a page by itself, otherwise paging would get stuck forever).
 * \`hasMore\` can be stated accurately right here: whether the row after the closing point exists.
 *
 * Why it is one windowed query rather than accumulating row by row in JS: the window acts only on \`octet_length(payload_json)\`,
 * and SQLite reads only the length in the row header for \`octet_length\` and does not touch the payload itself (measured: summing 1.5 GB of report rows
 * takes 0.7 ms, while \`length()\` takes 541 ms). So "which rows enter the page" is settled without reading any payload; the outer
 * \`case\` is lazy, and only rows that enter the page actually read out the payload: the row at the closing point (its existence is \`hasMore\`),
 * with its possibly 1 MiB item, is not read by a single byte.
 */

import type { DatabaseSync } from "node:sqlite";
import type { StoredEvent } from "@spark/dynamic-workflow";
import { decodeEvent } from "./dwf-journal-codecs.js";

/** The paging bag: the cursor is strictly greater, and both bounds take effect at the same time.*/
export interface DwfEventPageQuery {
  afterSequence?: number;
  limit: number;
  maxBytes: number;
}

/** A row that enters the page (the raw payload text; decoding belongs to the caller).*/
export interface DwfEventPageRow {
  payload_json: string;
  sequence: number;
  time_created: number;
  type: string;
}

/**
 * A filter added in addition to \`run_id = ?\` (such as the dashboard's \`type = 'report' and json_extract(...) = ?\`).
 * \`sql\` starts with \` and \`; parameters are bound in order of appearance.
 */
export interface DwfEventPageFilter {
  params: readonly (string | number)[];
  sql: string;
}

const NO_FILTER: DwfEventPageFilter = { params: [], sql: "" };

export function pageEventRows(
  db: DatabaseSync,
  runId: string,
  query: DwfEventPageQuery,
  filter: DwfEventPageFilter = NO_FILTER,
): { rows: DwfEventPageRow[]; hasMore: boolean } {
  // limit <= 0 is an empty page: a paging surface is always bounded, and there is no "-1 = everything" spelling.
  if (query.limit <= 0) return { rows: [], hasMore: false };
  const after = query.afterSequence;
  const cursor = after === undefined ? "" : " and sequence > ?";
  const found = db
    .prepare(
      `
      with sized as (
        select sequence, octet_length(payload_json) as bytes
        from dwf_event
        where run_id = ?${filter.sql}${cursor}
        order by sequence
        limit ?
      ),
      ranked as (
        select sequence,
               row_number() over (order by sequence) as rn,
               sum(bytes) over (order by sequence rows unbounded preceding) as through
        from sized
      )
      select r.sequence, e.type, e.time_created,
             case when r.rn = 1 or (r.rn <= ? and r.through <= ?) then e.payload_json end
               as payload_json
      from ranked r
      join dwf_event e on e.run_id = ? and e.sequence = r.sequence
      order by r.sequence
      `,
    )
    .all(
      runId,
      ...filter.params,
      ...(after === undefined ? [] : [after]),
      // Fetch one more row: it does not enter the page, and its existence is hasMore.
      query.limit + 1,
      query.limit,
      Math.max(0, query.maxBytes),
      runId,
    ) as unknown as Array<Omit<DwfEventPageRow, "payload_json"> & { payload_json: string | null }>;
  // \`through\` is monotonically non-decreasing, so the rows that enter the page are exactly a prefix: the point where the first row has no payload is the page end.
  const end = found.findIndex((row) => row.payload_json === null);
  const inPage = end === -1 ? found : found.slice(0, end);
  return { rows: inPage as DwfEventPageRow[], hasMore: end !== -1 };
}

/**
 * One page of the event log (the detail page audit surface, \`workflowRunEvents\`): all types, item as-is, and the two bounds are given by the gateway.
 * It lives outside the engine port (the host probes by capability), for the same reason as \`listArtifactItems\`: the engine never pages its own event log to find
 * a page for people to look at, and the in-memory journal has no reason to run along for it.
 */
export function listEventPage(
  db: DatabaseSync,
  runId: string,
  query: DwfEventPageQuery,
): { events: StoredEvent[]; hasMore: boolean } {
  const { rows, hasMore } = pageEventRows(db, runId, query);
  return { events: rows.map(decodeEvent), hasMore };
}
