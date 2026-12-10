/**
 * dwf-journal.ts hit the oxlint max-lines cap (400 lines), so the host-side family of **run introspection read surfaces**
 * (\`DwfRunIntrospectionQueries\` and its SQL) is split into this file; the public surface is still exported from dwf-journal.ts,
 * and \`SqliteDwfJournalStore\` only delegates.
 *
 * Split the same way as dwf-journal-artifacts.ts: these queries need only one db handle, and share no state with the write-read of run/actor/node/event,
 * and each carries a long argument for "why the source of the fetch is this table and why the order is this one".
 * The write surface of the engine's \`JournalStorePort\` is not here: there is no writer here.
 */

import type { DatabaseSync } from "node:sqlite";
import type { NodeRecord, NodeRecordStatus, RunStatus, StoredEvent } from "@spark/dynamic-workflow";
import type { DwfArtifactItem, DwfArtifactItemsQuery } from "./dwf-journal-artifacts.js";
import type { DwfEventPageQuery } from "./dwf-journal-pages.js";
import {
  decodeEvent,
  decodeNode,
  decodeRunDetailRow,
  decodeRunListItem,
  decodeRunSessionListItem,
  type DwfEventRow,
  type DwfNodeRow,
  type DwfWorldNodeRow,
  type DwfRunDetailRow,
  type DwfRunListItem,
  type DwfRunMetadataRow,
  type DwfRunRow,
  type DwfRunSessionListItem,
  type DwfRunSessionRow,
  encodeRunStatusPredicate,
} from "./dwf-journal-codecs.js";

/** The query bag of {@link DwfRunIntrospectionQueries.listRuns}.*/
export interface DwfListRunsQuery {
  /**
   * Project key. A literal equality match on \`dwf_run.cwd\` (written as-is on the write side and queried as-is on the read side).
   *
   * **Optional**: when absent no cwd predicate is added, and it enumerates across all projects. The run history of a global workflow spans every
   * project it was launched from (the \`scope: "global"\` variant of \`workflows/runs\`); the project-level variant still passes cwd, and behavior is word for word unchanged.
   */
  cwd?: string;
  /**
   * The cap on returned rows, **required**. The clamping policy belongs to the caller (the tool surface clamps to [1, 50]); the storage layer does not guess a
   * default for it: an unbounded enumeration query is the one shape that should not exist here.
   *
   * But **do not add your own ceiling here** (such as \`Math.min(50, limit)\`). The caller legitimately passes "clamp cap + 1":
   * the run service fetches one more row to decide \`truncated\` (the extra row does not enter the page). A hard cap of 50 would silently
   * eat the probe row, so \`truncated\` is permanently absent at **exactly** limit = 50, which is precisely the page size where the user most needs to know "there is more",
   * and no test would find it at any other limit.
   */
  limit: number;
  /** An optional subset of statuses. Absent means no filtering; an empty array means "match no status" (returns an empty page).*/
  statuses?: readonly RunStatus[];
  /**
   * An optional run name (a literal equality on \`dwf_run.name\`). The GUI hub attributes run history by "workflow name = run name", and the filter is pushed down to SQL rather than fetching a page and then filtering; otherwise a high-frequency
   * workflow would push other workflows off the page, and the "last run" on the card would be wrong.
   */
  name?: string;
}

/** The three-state count of dwf_node (all values of \`NodeRecordStatus\`, the three keys are always present).*/
export interface DwfNodeStatusCounts {
  completed: number;
  failed: number;
  running: number;
}

/**
 * The start and end of one **life** of a run (from one \`run-started\` to its last event), in epoch milliseconds.
 *
 * A life is "a stretch of the engine being alive": a life that crashed or stopped has no \`run-settled\`, so the end can only be bounded by "the last event
 * recorded in this life", which is exactly the last moment it moved. The two instants come from the same \`dwf_event.time_created\`
 * (the only clock for everything "how long ago" in the event log), so the difference does not cross clocks.
 */
export interface DwfRunLifeSpan {
  startedAt: number;
  lastActivityAt: number;
}

/**
 * The host-side run introspection query surface (the data base of the two read-only tools \`ListWorkflowRuns\` / \`GetWorkflowRun\`).
 *
 * Deliberately **does not widen** the engine's \`JournalStorePort\`, word for word the same argument as {@link SqliteDwfJournalStore.listNonTerminalRuns}:
 * the engine reads and writes only its own row by runId, and never enumerates runs or does aggregate counts; adding these to
 * the domain port would require every journal implementation (including the engine's own in-memory implementation) to take responsibility for something the engine does not do.
 *
 * Consumers decide tool availability by capability probing (\`typeof journal.listRuns === "function"\`), so this interface is
 * the **only** source of the signature between the host and the adapter: writing the signature in two places would drift, and the consequence of drift is that the tool silently
 * degrades into "this session does not have this capability".
 */
export interface DwfRunIntrospectionQueries {
  countNodesByStatus(runId: string): DwfNodeStatusCounts;
  getRunRow(runId: string): DwfRunDetailRow | undefined;
  listArtifactItems(
    runId: string,
    artifactId: string,
    query: DwfArtifactItemsQuery,
  ): { items: DwfArtifactItem[]; hasMore: boolean };
  /** One page of the event log: the two bounds of count and bytes (dwf-journal-pages.ts), and \`hasMore\` is decided by the storage layer.*/
  listEventPage(
    runId: string,
    query: DwfEventPageQuery,
  ): { events: StoredEvent[]; hasMore: boolean };
  listArtifactRows(runId: string): NodeRecord[];
  /** The number of tagged reports of each preset artifact (\`group by artifact_id\`, no rows read).*/
  countTaggedReports(runId: string): ReadonlyMap<string, number>;
  listRecentLogEvents(runId: string, limit: number): StoredEvent[];
  listRuns(query: DwfListRunsQuery): DwfRunListItem[];
  /**
   * The activity interval of each life of this run, in time order (the "time" cell of the completion card, see
   * \`docs/dynamic-workflow/transcript-and-notifications.md\` "How long it took"). A run can
   * have multiple lives (one per resume), and the wall clock of each life is known only to the event log.
   */
  listRunLifeSpans(runId: string): DwfRunLifeSpan[];
  /**
   * The world-read / world-run rows of this run, in persistence order (\`order by id\`), with journal timestamps
   * (the \`workflowRunWorkspace\` row of docs/dynamic-workflow/transcript-and-notifications.md). **Does not fetch
   * \`result_json\`**: this read surface is a list (op / args / status / time), and the body has a separate read surface keyed by (siteId, ordinal)
   * ; decoding every 256 KB stdout along with a page of 256 nodes would amount to reading the whole journal into memory.
   */
  listWorldNodes(runId: string): DwfWorldNodeRow[];
}

/**
 * Enumerates runs by project (cwd), most recently updated first. The same argument as {@link SqliteDwfJournalStore.listNonTerminalRuns}: the engine
 * never enumerates runs, and this is a need of the host's read surface (the \`ListWorkflowRuns\` tool), so it does not go into the domain port.
 *
 * cwd / statuses / ordering / limit are **all pushed down to SQL**: \`dwf_run_cwd_idx\` (0021) is exactly this shape;
 * fetching everything in JS and then filtering wastes both the index and the limit. cwd is a **literal** equality match: the write side stores
 * \`context.workingDirectory\` as-is and the read side queries as-is, and path normalization on any single side would only create mismatches.
 *
 * A row is a narrow projection ({@link DwfRunListItem}, without failure / result): the list surface does not show artifacts, and artifacts
 * can be large.
 */
export function listRuns(db: DatabaseSync, query: DwfListRunsQuery): DwfRunListItem[] {
  // The semantics of an empty status set is "match no status" rather than "no filtering": treating it as the latter would make an explicitly
  // passed filter silently ineffective. Likewise limit <= 0 is an empty page (the idiom of listEvents \`limit -1\` for everything
  // does not apply to this query: an enumeration surface is always bounded).
  //
  // The floor is here, the ceiling is **not**: the caller legitimately passes "tool surface cap + 1" as the truncation probe row, and adding a
  // \`Math.min(50, ...)\` would make truncated permanently absent at exactly limit = 50. See {@link DwfListRunsQuery.limit}.
  if (query.statuses !== undefined && query.statuses.length === 0) return [];
  if (query.limit <= 0) return [];

  // When cwd is absent no predicate is added: the history of a global workflow spans all the projects it ran in (the global variant does not filter by cwd).
  // When cwd is given it is a literal equality match through dwf_run_cwd_idx, and behavior is word for word unchanged.
  const cwdFilter = query.cwd === undefined ? "" : " and cwd = ?";
  // Logical status -> physical predicate (stopped / errored share the physical failed, and are told apart in SQL by the code of failure_json;
  // see encodeRunStatusPredicate in dwf-journal-codecs.ts).
  const statusPredicate =
    query.statuses === undefined ? undefined : encodeRunStatusPredicate(query.statuses);
  const statusFilter = statusPredicate === undefined ? "" : ` and ${statusPredicate.sql}`;
  const nameFilter = query.name === undefined ? "" : " and name = ?";
  const rows = db
    .prepare(
      `
      select
        id, parent_session_id, cwd, name, script_text, script_hash, tool_call_id,
        args_json, resumed_from, caps_max_concurrency,
        spent_tokens, status, failure_json, time_created, time_updated
      from dwf_run
      where 1 = 1${cwdFilter}${statusFilter}${nameFilter}
      order by time_updated desc
      limit ?
      `,
    )
    .all(
      ...(query.cwd === undefined ? [] : [query.cwd]),
      ...(statusPredicate?.params ?? []),
      ...(query.name === undefined ? [] : [query.name]),
      query.limit,
    ) as unknown as DwfRunMetadataRow[];
  return rows.map(decodeRunListItem);
}

/**
 * The full row of a single run + journal timestamps. The \`RunRecord\` returned by \`getRun\` carries no time (the engine does not care),
 * while the detail surface has to report createdAt / updatedAt and **must read the journal directly**: after the entries evaporate the in-memory snapshot gives
 * a fake start time.
 */
export function getRunRow(db: DatabaseSync, runId: string): DwfRunDetailRow | undefined {
  const row = db.prepare("select * from dwf_run where id = ?").get(runId) as DwfRunRow | undefined;
  return row ? decodeRunDetailRow(row) : undefined;
}

/**
 * Aggregated counts of this run's nodes by status. The count is done in SQL: the detail surface needs only three numbers, and reading out all the dwf_node rows
 * to count is the expensive version of the same answer (and the node count has no guarantee beyond having no upper bound).
 *
 * The three keys are always present (a missing node is 0): downstream adds them directly to compute nodesObserved, and a missing key would turn "no nodes yet"
 * into NaN. The vocabulary is the three values of \`NodeRecordStatus\`: \`queued\` exists only in the event phase and is not persisted.
 */
export function countNodesByStatus(db: DatabaseSync, runId: string): DwfNodeStatusCounts {
  const rows = db
    .prepare("select status, count(*) as total from dwf_node where run_id = ? group by status")
    .all(runId) as unknown as { status: NodeRecordStatus; total: number }[];
  const counts: DwfNodeStatusCounts = { running: 0, completed: 0, failed: 0 };
  for (const row of rows) counts[row.status] = Number(row.total);
  return counts;
}

/**
 * The last N \`log\` events of this run, returned in time order (ascending sequence).
 *
 * The way to fetch is \`order by sequence desc limit ?\` and then reversing in JS: the dwf_event of a long run is its largest
 * table, and reading the whole journal into memory for the few tail entries is exactly the approach that paging exists to rule out. The type filter is likewise
 * pushed down: the \`type\` column is a redundancy stored for that (payload_json has a copy too).
 */
export function listRecentLogEvents(db: DatabaseSync, runId: string, limit: number): StoredEvent[] {
  if (limit <= 0) return [];
  const rows = db
    .prepare(
      "select * from dwf_event where run_id = ? and type = 'log' order by sequence desc limit ?",
    )
    .all(runId, limit) as unknown as DwfEventRow[];
  return rows.reverse().map(decodeEvent);
}

/**
 * The activity interval of each life of this run (the moment of \`run-started\` -> the moment of the last event of that life), in time order.
 *
 * For the fetch rule see \`docs/dynamic-workflow/transcript-and-notifications.md\` "How long it took": the duration of the completion card
 * is the sum of the **active** durations of the lineage, and every life of a run has to count its own segment: the gap between lives
 * (process dead, not yet resumed) has nothing running and must not be counted.
 *
 * Done in one SQL and **without decoding a single payload**: \`lead()\` pairs the start of each life with the start of the next life into an interval,
 * and a correlated subquery takes the time of the entry with the largest sequence within the interval. Both predicates land on \`unique(run_id, sequence)\`
 * ; the \`type\` column is a redundancy stored for this kind of filter (payload_json has a copy too). A run with 18k events therefore
 * reads only a few rows, instead of decoding 2.8 MB of payload into memory, and the latter is exactly why this read surface deliberately does not use \`listEvents\`.
 *
 * The subquery always has a solution (the interval contains at least \`run-started\` itself), so a normal row does not return null; it is still narrowed defensively:
 * this is a read surface that crosses the storage boundary, and a null would silently become NaN milliseconds.
 */
export function listRunLifeSpans(db: DatabaseSync, runId: string): DwfRunLifeSpan[] {
  const rows = db
    .prepare(
      `
      with lives as (
        select sequence, time_created,
               lead(sequence) over (order by sequence) as next_sequence
        from dwf_event
        where run_id = ? and type = 'run-started'
      )
      select
        l.time_created as started_at,
        (
          select e.time_created
          from dwf_event e
          where e.run_id = ?
            and e.sequence >= l.sequence
            and (l.next_sequence is null or e.sequence < l.next_sequence)
          order by e.sequence desc
          limit 1
        ) as last_activity_at
      from lives l
      order by l.sequence
      `,
    )
    .all(runId, runId) as unknown as { started_at: number; last_activity_at: number | null }[];
  return rows.map((row) => ({
    startedAt: Number(row.started_at),
    lastActivityAt:
      typeof row.last_activity_at === "number"
        ? Number(row.last_activity_at)
        : Number(row.started_at),
  }));
}

/**
 * The runs under a given parent session (most recently updated first, at most limit rows). It serves the host-side enumeration surface
 * (\`DynamicWorkflowRunPort.listRunsForSession\` -> the discovery query after a UI restart): the \`workflowRuns\` projection does not survive across processes, and the tool card join
 * and the availability of the Resume button can only be restored from this table.
 *
 * Same family as {@link SqliteDwfJournalStore.listNonTerminalRuns}: a narrow host query, deliberately not in the engine's JournalStorePort.
 * No index: the row count of dwf_run is on the order of "the number of workflows per session" (single to double digits), so a full scan is acceptable;
 * if the magnitude changes in the future, the index shape should be (parent_session_id, time_updated).
 *
 * A row is a narrow projection ({@link DwfRunSessionListItem}): **does not select \`result_json\`**: that column is the script's
 * top-level return value, truly unbounded, and the list surface never shows artifacts. \`failure_json\`, on the contrary, must be fetched: the session enumeration surface has to report
 * failureCode, and the predicate of \`resumable\` is "failed and code is Interrupted"; omitting it would make every
 * interrupted run silently counted as unrecoverable. Timestamps are returned with the row (\`RunRecord\` deliberately carries no time).
 */
export function listRunsByParentSession(
  db: DatabaseSync,
  parentSessionId: string,
  limit: number,
): DwfRunSessionListItem[] {
  const rows = db
    .prepare(
      `
      select
        id, parent_session_id, cwd, name, script_text, script_hash, tool_call_id,
        args_json, resumed_from, caps_max_concurrency,
        spent_tokens, status, failure_json, time_created, time_updated
      from dwf_run
      where parent_session_id = ?
      order by time_updated desc, id desc
      limit ?
      `,
    )
    .all(parentSessionId, Math.max(0, limit)) as unknown as DwfRunSessionRow[];
  return rows.map(decodeRunSessionListItem);
}

export function listWorldNodes(db: DatabaseSync, runId: string): DwfWorldNodeRow[] {
  const rows = db
    .prepare(
      `
      select
        run_id, site_id, ordinal, kind, actor_site_id, actor_ordinal, actor_seq, input_hash,
        status, error_json, stats_json, message_boundary, artifact_id, input_json,
        length(cast(result_json as blob)) as result_bytes,
        case when json_type(result_json) = 'array' then json_array_length(result_json) end
          as result_count,
        case when json_type(result_json) = 'object' then json_extract(result_json, '$.exitCode') end
          as exit_code,
        case when json_type(result_json) = 'object'
          then length(cast(json_extract(result_json, '$.stdout') as blob)) end as stdout_bytes,
        case when json_type(result_json) = 'object'
          then length(cast(json_extract(result_json, '$.stderr') as blob)) end as stderr_bytes,
        time_created, time_updated
      from dwf_node
      where run_id = ? and kind in ('world-read', 'world-run')
      order by id
      `,
    )
    .all(runId) as unknown as (Omit<DwfNodeRow, "id" | "result_json"> & {
    result_bytes: number | null;
    result_count: number | null;
    exit_code: number | null;
    stdout_bytes: number | null;
    stderr_bytes: number | null;
  })[];
  return rows.map((row) => {
    const record = decodeNode({ ...row, id: 0, result_json: null });
    return {
      ...record,
      timeCreated: row.time_created,
      timeUpdated: row.time_updated,
      ...(row.result_bytes === null ? {} : { resultBytes: row.result_bytes }),
      ...(row.result_count === null ? {} : { resultCount: row.result_count }),
      ...(typeof row.exit_code === "number" ? { exitCode: row.exit_code } : {}),
      ...(row.stdout_bytes === null ? {} : { stdoutBytes: row.stdout_bytes }),
      ...(row.stderr_bytes === null ? {} : { stderrBytes: row.stderr_bytes }),
    };
  });
}
