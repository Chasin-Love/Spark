/**
 * The dashboard's fields-only read (docs/execution-engine.md "Reading the journal"): by the field paths named in the spec,
 * SQLite extracts the values from the item of each tagged report, and the renderer receives only these few values rather than the whole item.
 *
 * The path rule is word for word the same as \`readWorkflowArtifactField\` (packages/shared, the contract on the protocol): split into segments by \`.\`;
 * when the current value is an array the segment is used as an index by \`Number(segment)\`, and when it is an object it is taken by key, and a path that cannot be walked yields "nothing". The SQLite JSON path
 * has to say at every step "is this an index or a key" (\`[n]\` hits only arrays, and \`."key"\` hits only objects), while the JS rule only knows at
 * runtime when it sees the value, so a segment that looks like an integer expands into two spellings, and the whole path gets 2^k candidates (k = the number of segments that look like an integer),
 * and \`coalesce\` takes the first hit. At every step the container is either an array or an object, so at most one candidate hits,
 * and the order of \`coalesce\` does not matter. \`->\` returns JSON text: a JSON null is the text \`null\` (present), and a path that cannot be walked is SQL
 * NULL (absent), and the two are thereby told apart.
 *
 * The bound on values: a value whose serialization exceeds \`maxValueBytes\` comes back as a truncated string: for a string the first 1,000 characters of the body,
 * and for an object / array the first 1,000 characters of the JSON text, both with "..." added. Truncation is done in SQLite, so a 1 MiB value does not
 * enter JavaScript whole.
 */

import type { DatabaseSync } from "node:sqlite";

/** A path with more segments that look like an integer than this number is not fetched (2^6 = 64 candidates is already far more than any dashboard spec needs).*/
const MAX_INDEX_LIKE_SEGMENTS = 6;
/** The number of characters kept after truncation: even 4-byte characters fit in 4 KiB.*/
const CLIPPED_CHARS = 1000;
/** An estimate of the per-row overhead other than the field values (sequence, site coordinates), counted into the page bytes.*/
const ROW_OVERHEAD_BYTES = 64;

/** All SQLite JSON path candidates of one field path; empty when it exceeds the expansion cap (the field is always "nothing").*/
export function fieldPathCandidates(path: string): string[] {
  const segments = path.split(".");
  const indexLike = segments.filter((segment) => arrayIndexOf(segment) !== undefined).length;
  if (indexLike > MAX_INDEX_LIKE_SEGMENTS) return [];
  let candidates = ["$.item"];
  for (const segment of segments) {
    // JSON.stringify gives a quoted, escaped key: SQLite's path labels accept the same escaping.
    const asKey = `.${JSON.stringify(segment)}`;
    const index = arrayIndexOf(segment);
    candidates = candidates.flatMap((prefix) =>
      index === undefined ? [prefix + asKey] : [prefix + asKey, `${prefix}[${index}]`],
    );
  }
  return candidates;
}

/** The index criterion of \`readWorkflowArtifactField\` on arrays: \`Number(segment)\` is a non-negative integer.*/
function arrayIndexOf(segment: string): number | undefined {
  const index = Number(segment);
  return Number.isInteger(index) && index >= 0 ? index : undefined;
}

/**
 * The SQL expression of one field (fetch + truncation), and the parameters it binds in order of appearance. The value is computed only once: placed in one
 * correlated subquery, and the outer \`case\` references its result column.
 */
function fieldExpression(path: string, maxValueBytes: number): { sql: string; params: string[] } {
  const candidates = fieldPathCandidates(path);
  if (candidates.length === 0) return { sql: "null", params: [] };
  const value = `coalesce(${candidates.map(() => "e.payload_json -> ?").join(", ")}, null)`;
  const sql = `(select case
      when v is null then null
      when octet_length(v) <= ${maxValueBytes} then v
      when json_type(v) = 'text' then json_quote(substr(v ->> '$', 1, ${CLIPPED_CHARS}) || '…')
      else json_quote(substr(v, 1, ${CLIPPED_CHARS}) || '…')
    end from (select ${value} as v))`;
  return { sql, params: candidates };
}

/** One page of fields-only reads (the semantics of the cursor, the two bounds and \`hasMore\` are the same as dwf-journal-pages.ts).*/
export interface DwfArtifactFieldPageQuery {
  afterSequence?: number;
  fields: readonly string[];
  limit: number;
  maxBytes: number;
  maxValueBytes: number;
}

/** A fields-only entry.*/
export interface DwfArtifactFieldItem {
  fields: Record<string, unknown>;
  ordinal: number;
  sequence: number;
  siteId: string;
}

/**
 * One page of fields-only dashboard entries. The same kind of window as paging whole items (dwf-journal-pages.ts): first take
 * \`limit + 1\` rows by count, open a window over the bytes of each row's field values to get the prefix sum, and the page is the prefix of \`rn = 1 or (rn <= limit and
 * through <= maxBytes)\`, and if there are more rows after it that is \`hasMore\`. The window here acts on already truncated field values
 * (each at most \`maxValueBytes\`), so there is no whole item in the temp table.
 */
export function listArtifactFieldItems(
  db: DatabaseSync,
  runId: string,
  artifactId: string,
  query: DwfArtifactFieldPageQuery,
): { items: DwfArtifactFieldItem[]; hasMore: boolean } {
  if (query.limit <= 0) return { items: [], hasMore: false };
  const fields = query.fields.map((path) => fieldExpression(path, query.maxValueBytes));
  const columns = fields.map((field, index) => `${field.sql} as f${index}`).join(",\n");
  const bytes = fields.map((_field, index) => `coalesce(octet_length(f${index}), 0)`).join(" + ");
  const after = query.afterSequence;
  const cursor = after === undefined ? "" : " and e.sequence > ?";
  const rows = db
    .prepare(
      `
      with page as (
        select e.sequence,
               json_extract(e.payload_json, '$.instance.siteId') as site_id,
               json_extract(e.payload_json, '$.instance.ordinal') as ordinal${columns ? `,\n${columns}` : ""}
        from dwf_event e
        where e.run_id = ?
          and e.type = 'report'
          and json_extract(e.payload_json, '$.artifactId') = ?${cursor}
        order by e.sequence
        limit ?
      ),
      ranked as (
        select *,
               row_number() over (order by sequence) as rn,
               sum(${ROW_OVERHEAD_BYTES}${bytes ? ` + ${bytes}` : ""})
                 over (order by sequence rows unbounded preceding) as through
        from page
      )
      select * from ranked order by sequence
      `,
    )
    .all(
      ...fields.flatMap((field) => field.params),
      runId,
      artifactId,
      ...(after === undefined ? [] : [after]),
      query.limit + 1,
    ) as unknown as Array<Record<string, string | number | null>>;
  const maxBytes = Math.max(0, query.maxBytes);
  const end = rows.findIndex(
    (row) =>
      row.rn !== 1 && ((row.rn as number) > query.limit || (row.through as number) > maxBytes),
  );
  const inPage = end === -1 ? rows : rows.slice(0, end);
  const items = inPage.map((row) => {
    const values: Record<string, unknown> = {};
    query.fields.forEach((path, index) => {
      const text = row[`f${index}`];
      if (typeof text === "string") values[path] = JSON.parse(text);
    });
    return {
      sequence: row.sequence as number,
      siteId: String(row.site_id),
      ordinal: Number(row.ordinal),
      fields: values,
    };
  });
  return { items, hasMore: end !== -1 };
}
