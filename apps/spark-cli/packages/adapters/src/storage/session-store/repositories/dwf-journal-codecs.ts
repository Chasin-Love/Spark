/**
 * The row <-> record mapping of the dwf_* journal tables.
 *
 * The record types are brought in from @spark/dynamic-workflow only by \`import type\`: the port lives in the domain package,
 * the SQLite store is only an adapter of it, and at runtime it must not create any dependency on the domain package.
 *
 * Decoding rule: when a nullable column is NULL **the key is not written out** (rather than written as undefined or null).
 * Contract tests do toEqual on the whole record, and an optional field absent in the input must come back absent as it was.
 */

import type {
  ActorRecord,
  AskStats,
  Caps,
  NodeKind,
  NodeRecord,
  NodeRecordStatus,
  PersonaSpec,
  RunEvent,
  RunRecord,
  RunSettlementRecord,
  RunStatus,
  StoredEvent,
  WorkflowErrorJson,
  WorldReadInput,
} from "@spark/dynamic-workflow";
import { decodeJson, encodeJson } from "../json.js";

/**
 * The **physical** vocabulary of \`dwf_run.status\` (the CHECK set of migration 0019, not migrated). The logical vocabulary is the engine's
 * \`RunStatus\` (\`errored\` / \`stopped\`), and the mapping between the two lives only in this file:
 *
 * | logical                | physical status | failure_json                                        |
 * | ----------------------- | ----------- | --------------------------------------------------- |
 * | stopped{reason, error?} | cancelled   | \`{"stopReason": ..., "error"?: WorkflowErrorJson}\` envelope |
 * | errored{error}          | failed      | WorkflowErrorJson as-is                             |
 * | completed/pending/running | same name | unchanged                                           |
 *
 * Decoding (historical rows need no backfill): \`cancelled\` -> stopped, reason = the stopReason of the envelope, and absent (an old row) => \`user\`;
 * \`failed\` + code \`Interrupted\` -> stopped(interrupted) (an old orphan convergence row); other \`failed\` -> errored.
 * An accepted imprecision: a historical cancelled without a reason is always decoded as user (including those stopped by TaskStop).
 */
export type DwfRunPhysicalStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

type RunStopReason = NonNullable<RunRecord["stopReason"]>;

/**
 * The envelope in the failure_json of a stopped row (distinguished from WorkflowErrorJson by the \`stopReason\` key).
 * \`supersededBy\` is in the same write as \`stopReason: "superseded"\`: the envelope is rewritten as a whole, so it lives here
 * with zero migration.
 */
interface DwfStoppedEnvelope {
  stopReason: RunStopReason;
  supersededBy?: string;
  error?: WorkflowErrorJson;
}

/** The triple of a logical terminal state: status + stop reason (+ successor) + structured failure.*/
interface DwfRunSettlementFields {
  status: RunStatus;
  stopReason?: RunStopReason;
  supersededBy?: string;
  failure?: WorkflowErrorJson;
}

const INTERRUPTED_CODE = "Interrupted";
// The allowlist for envelope sniffing: with one value missing, the whole envelope for that reason cannot be decoded and the row degrades to stopped(user).
const STOP_REASONS: ReadonlySet<string> = new Set([
  "user",
  "model",
  "provider",
  "interrupted",
  "superseded",
]);

/** Logical status (+ settlement bag) -> physical column values. The single entry on the write side (shared by createRun / updateRunStatus).*/
export function encodeRunSettlement(
  status: RunStatus,
  settlement?: Pick<RunSettlementRecord, "stopReason" | "supersededBy" | "failure">,
): { status: DwfRunPhysicalStatus; failureJson: string | null } {
  switch (status) {
    case "stopped": {
      const envelope: DwfStoppedEnvelope = { stopReason: settlement?.stopReason ?? "user" };
      if (settlement?.supersededBy !== undefined) envelope.supersededBy = settlement.supersededBy;
      if (settlement?.failure !== undefined) envelope.error = settlement.failure;
      return { status: "cancelled", failureJson: JSON.stringify(envelope) };
    }
    case "errored":
      return { status: "failed", failureJson: encodeJson(settlement?.failure) };
    case "completed":
      return { status: "completed", failureJson: encodeJson(settlement?.failure) };
    case "pending":
    case "running":
      return { status, failureJson: null };
  }
}

/** Physical column values -> logical terminal triple. The single entry on the read side (shared by full records and enumeration rows).*/
function decodeRunSettlement(
  status: DwfRunPhysicalStatus,
  failureJson: string | null,
): DwfRunSettlementFields {
  const raw = decodeJson<Record<string, unknown>>(failureJson);
  switch (status) {
    case "cancelled": {
      const fields: DwfRunSettlementFields = { status: "stopped", stopReason: "user" };
      if (raw !== undefined && isStoppedEnvelope(raw)) {
        fields.stopReason = raw.stopReason;
        if (typeof raw.supersededBy === "string" && raw.supersededBy.length > 0) {
          fields.supersededBy = raw.supersededBy;
        }
        if (raw.error !== undefined) fields.failure = raw.error;
      }
      return fields;
    }
    case "failed": {
      const failure = raw as WorkflowErrorJson | undefined;
      if (failure?.code === INTERRUPTED_CODE) {
        return { status: "stopped", stopReason: "interrupted", failure };
      }
      return failure === undefined ? { status: "errored" } : { status: "errored", failure };
    }
    case "completed": {
      const failure = raw as WorkflowErrorJson | undefined;
      return failure === undefined ? { status: "completed" } : { status: "completed", failure };
    }
    case "pending":
    case "running":
      return { status };
  }
}

function isStoppedEnvelope(
  value: Record<string, unknown>,
): value is DwfStoppedEnvelope & Record<string, unknown> {
  return typeof value.stopReason === "string" && STOP_REASONS.has(value.stopReason);
}

/**
 * Logical status filter -> SQL predicate (the statuses pushdown of \`listRuns\`). \`stopped\` / \`errored\` share the
 * \`failed\` column value at the physical layer, and are told apart by the code of \`failure_json\`: using SQLite's json_extract to tell them apart in SQL,
 * rather than fetching a page and then filtering (the latter would distort the limit and the truncation probe).
 */
export function encodeRunStatusPredicate(statuses: readonly RunStatus[]): {
  sql: string;
  params: string[];
} {
  const clauses: string[] = [];
  const params: string[] = [];
  for (const status of statuses) {
    switch (status) {
      case "stopped":
        clauses.push(
          "(status = 'cancelled' or (status = 'failed' and json_extract(failure_json, '$.code') = ?))",
        );
        params.push(INTERRUPTED_CODE);
        break;
      case "errored":
        clauses.push(
          "(status = 'failed' and coalesce(json_extract(failure_json, '$.code'), '') <> ?)",
        );
        params.push(INTERRUPTED_CODE);
        break;
      default:
        clauses.push("status = ?");
        params.push(status);
    }
  }
  return { sql: clauses.length === 0 ? "0" : `(${clauses.join(" or ")})`, params };
}

export interface DwfRunRow {
  args_json: string | null;
  caps_max_concurrency: number;
  cwd: string | null;
  failure_json: string | null;
  id: string;
  name: string | null;
  parent_session_id: string | null;
  result_json: string | null;
  /** The lineage pointer of amend-resume (added by a newer migration). The narrow projection selects it too: see {@link DwfRunMetadataRow}.*/
  resumed_from: string | null;
  script_hash: string | null;
  script_text: string | null;
  /** The run-level token usage (formerly budget_spent; the same number, just no longer called a budget).*/
  spent_tokens: number;
  /** The physical vocabulary (see the mapping table in the file header); the logical status is decoded by {@link decodeRunSettlement} together with failure_json.*/
  status: DwfRunPhysicalStatus;
  time_created: number;
  time_updated: number;
  tool_call_id: string | null;
}

/**
 * The **metadata columns** of dwf_run (excluding the possibly large result_json). Enumeration queries select only these columns:
 * decoding result_json along with a page of 50 rows would amount to reading the artifacts of the whole database into memory, and the list surface does not show it at all.
 *
 * A physical \`failed\` may be either errored or
 * stopped(interrupted), and the logical status can be decoded only together with failure_json; it is a small structured
 * object (code + message + envelope), and decoding it row by row carries no memory risk. Enumeration rows still **do not carry** the \`failure\` field.
 *
 * The argument is a small JSON bag that has passed declaration validation,
 * and the run history row of the GUI hub has to show it, while failure / result are the unbounded artifact columns.
 *
 * \`resumed_from\` belongs to this layer (it is not one of the omitted large columns): it is a short string, and the decoding rule of "absent = not a revision"
 * requires that the column is really selected; if it is missed, in the narrow query \`row.resumed_from\` would be undefined.
 * takes a different branch from NULL, so an enumeration row would carry a key whose value is undefined.
 */
export type DwfRunMetadataRow = Omit<DwfRunRow, "result_json">;

/** The row timestamps on the journal side. \`RunRecord\` deliberately carries no time (the engine does not care), but the read surface has to report created/updated.*/
export interface DwfRunTimestamps {
  timeCreated: number;
  timeUpdated: number;
}

/**
 * One row of the enumeration query: run metadata + timestamps, **not including** failure / result.
 * The detail row is its superset, so the list and get read surfaces can share the same set of label and attribution derivation.
 */
export type DwfRunListItem = Omit<RunRecord, "failure" | "result"> & DwfRunTimestamps;

/** One row of the detail query: the complete \`RunRecord\` (including failure / result) + timestamps.*/
export type DwfRunDetailRow = RunRecord & DwfRunTimestamps;

/**
 * One row of the session enumeration query: {@link DwfRunListItem} + \`failure\`, **still not including result**.
 *
 * Why {@link DwfRunListItem} is not used directly: the session enumeration surface (\`listRunsForSession\` -> \`/dwf list\`)
 * has to report failureCode/failureMessage, and the predicate of \`resumable\` is "failed and code is
 * Interrupted": omitting failure_json would make every interrupted run counted as unrecoverable,
 * which is a silent wrong answer rather than one fewer display column.
 *
 * Why result_json is still not fetched: that column is truly unbounded (the script's top-level return value), and the list surface never shows
 * artifacts. failure_json is a small structured object (code + message), and decoding it row by row carries no memory risk.
 */
export type DwfRunSessionRow = DwfRunMetadataRow;

/** The record form of {@link DwfRunSessionRow}.*/
export type DwfRunSessionListItem = DwfRunListItem & Pick<RunRecord, "failure">;

export interface DwfActorRow {
  id: number;
  name: string | null;
  ordinal: number;
  persona_json: string | null;
  resolved_model: string | null;
  run_id: string;
  session_id: string | null;
  site_id: string;
  time_created: number;
  time_updated: number;
}

export interface DwfNodeRow {
  actor_ordinal: number | null;
  actor_seq: number | null;
  actor_site_id: string | null;
  /**
   * The id of a user-facing artifact (added by a newer migration). A row with \`kind = 'artifact'\` carries the artifact it publishes / declares;
   * a tagged \`kind = 'report'\` row carries the preset artifact it feeds. Other rows are NULL.
   * Warning: unrelated to \`RunSettlement.artifact\` (the script's top-level return value).
   */
  artifact_id: string | null;
  error_json: string | null;
  id: number;
  input_hash: string;
  /** The bounded \`{op, args}\` of world-read / world-run rows (added by a newer migration); other rows and old rows are NULL.*/
  input_json: string | null;
  kind: NodeKind;
  /** The length of the actor session message log after an ask settles (count offset, added by a newer migration).*/
  message_boundary: number | null;
  ordinal: number;
  result_json: string | null;
  run_id: string;
  site_id: string;
  stats_json: string | null;
  status: NodeRecordStatus;
  time_created: number;
  time_updated: number;
}

/**
 * One row of the workspace read surface: the world-read / world-run
 * \`NodeRecord\` (**without \`result\`**: the body has a separate read surface by (siteId, ordinal)) + the journal timestamps +
 * the byte count of \`result_json\` (the "how big" on the list, which can be reported without decoding the body).
 */
export interface DwfWorldNodeRow extends Omit<NodeRecord, "result">, DwfRunTimestamps {
  /** The UTF-8 byte count of \`result_json\`; absent when the row is not yet settled or the settlement failed.*/
  resultBytes?: number;
  /**
   * The number of elements when the body is a JSON array (the file count of \`glob\`, the hit count of \`grep\`, the path count of \`git.changedFiles\`).
   * Computed in the query by SQLite's JSON functions, and the body itself does not leave the database.
   */
  resultCount?: number;
  /** The \`exitCode\` on the body after \`world.run\` settles; absent for other ops and unsettled rows.*/
  exitCode?: number;
  /** The UTF-8 byte counts of \`stdout\` / \`stderr\` after \`world.run\` settles.*/
  stdoutBytes?: number;
  stderrBytes?: number;
}

export interface DwfEventRow {
  id: number;
  payload_json: string;
  run_id: string;
  sequence: number;
  time_created: number;
  type: string;
}

/**
 * Encoding dedicated to the \`result\` column. \`null\` is a legal ask result (\`ask<T | null>\` returns it),
 * while the shared encodeJson squashes undefined and null together into SQL NULL: then \`result: null\`
 * persisted and read back would become "no result". Here only undefined maps to SQL NULL.
 */
export function encodeResultJson(value: unknown): string | null {
  if (value === undefined) return null;
  const text = JSON.stringify(value);
  return text === undefined ? null : text;
}

/**
 * The common decoding of run metadata. Both the full record and the enumeration rows start from here, so the two read surfaces cannot diverge on "which optional columns
 * count as absent".
 */
function decodeRunMetadata(row: DwfRunMetadataRow): Omit<RunRecord, "failure" | "result"> {
  const caps: Caps = { maxConcurrency: row.caps_max_concurrency };

  const settlement = decodeRunSettlement(row.status, row.failure_json);
  const record: Omit<RunRecord, "failure" | "result"> = {
    runId: row.id,
    caps,
    spentTokens: row.spent_tokens,
    status: settlement.status,
  };
  if (settlement.stopReason !== undefined) record.stopReason = settlement.stopReason;
  if (settlement.supersededBy !== undefined) record.supersededBy = settlement.supersededBy;
  if (row.parent_session_id !== null) record.parentSessionId = row.parent_session_id;
  if (row.cwd !== null) record.cwd = row.cwd;
  // Rows from before the column was introduced have NULL name (a new column, no backfill): decoded to an **absent key**, and the read side falls back to the first line of the script accordingly.
  if (row.name !== null) record.name = row.name;
  // Rows persisted early have no value for this column (NULL means absent), decoded to an absent key, and historical runs read back as before.
  if (row.tool_call_id !== null) record.toolCallId = row.tool_call_id;
  if (row.script_text !== null) record.scriptText = row.script_text;
  if (row.script_hash !== null) record.scriptHash = row.script_hash;
  // Rows persisted early, and every run that is not a revision (the vast majority), have NULL in this column: decoded to an **absent key**.
  // The read side uses it to decide "whether this run needs to rebuild the import cache".
  if (row.resumed_from !== null) record.resumedFrom = row.resumed_from;
  // Rows persisted early have no value for this column (NULL means absent): decoded to an **absent key** rather than \`{}\`, so that "no argument"
  // and "the argument is an empty bag" stay distinguishable at the record level; the sandbox side uniformly reads absent as \`{}\` (invariant 7).
  if (row.args_json !== null) record.args = JSON.parse(row.args_json) as Record<string, unknown>;
  return record;
}

export function decodeRun(row: DwfRunRow): RunRecord {
  const record: RunRecord = decodeRunMetadata(row);
  const { failure } = decodeRunSettlement(row.status, row.failure_json);
  if (failure !== undefined) record.failure = failure;
  // Rows persisted early have no value (the column is new, with NULL): it must be decoded to an **absent key**, and not an undefined
  // value or a throw, otherwise after the upgrade none of the historical runs could be read back. \`result: null\` goes through the same JSON.parse
  // path, so a legal null artifact still appears in the record as before (the same convention as the node's result_json).
  if (row.result_json !== null) record.result = JSON.parse(row.result_json);
  return record;
}

/** Enumeration row: metadata + timestamps.*/
export function decodeRunListItem(row: DwfRunMetadataRow): DwfRunListItem {
  return {
    ...decodeRunMetadata(row),
    timeCreated: row.time_created,
    timeUpdated: row.time_updated,
  };
}

/** Detail row: the full record + timestamps.*/
export function decodeRunDetailRow(row: DwfRunRow): DwfRunDetailRow {
  return { ...decodeRun(row), timeCreated: row.time_created, timeUpdated: row.time_updated };
}

/** Session enumeration row: metadata + timestamps + failure (result_json is not decoded: that column was not selected).*/
export function decodeRunSessionListItem(row: DwfRunSessionRow): DwfRunSessionListItem {
  const item: DwfRunSessionListItem = decodeRunListItem(row);
  const { failure } = decodeRunSettlement(row.status, row.failure_json);
  if (failure !== undefined) item.failure = failure;
  return item;
}

export function decodeActor(row: DwfActorRow): ActorRecord {
  const record: ActorRecord = {
    runId: row.run_id,
    siteId: row.site_id,
    ordinal: row.ordinal,
  };
  if (row.name !== null) record.name = row.name;
  const persona = decodeJson<PersonaSpec>(row.persona_json);
  if (persona !== undefined) record.persona = persona;
  if (row.session_id !== null) record.sessionId = row.session_id;
  // Rows from before the column was introduced have NULL in this column: decoded to an **absent key**, and historical actor records come back as before.
  if (row.resolved_model !== null) record.resolvedModel = row.resolved_model;
  return record;
}

export function decodeNode(row: DwfNodeRow): NodeRecord {
  const record: NodeRecord = {
    runId: row.run_id,
    siteId: row.site_id,
    ordinal: row.ordinal,
    kind: row.kind,
    inputHash: row.input_hash,
    status: row.status,
  };
  if (row.actor_site_id !== null) record.actorSiteId = row.actor_site_id;
  if (row.actor_ordinal !== null) record.actorOrdinal = row.actor_ordinal;
  if (row.actor_seq !== null) record.actorSeq = row.actor_seq;
  if (row.result_json !== null) record.result = JSON.parse(row.result_json);
  const error = decodeJson<WorkflowErrorJson>(row.error_json);
  if (error !== undefined) record.error = error;
  const stats = decodeJson<AskStats>(row.stats_json);
  if (stats !== undefined) record.stats = stats;
  // Rows persisted early, non-ask nodes, and asks whose boundary has not yet been backfilled by the driver are all NULL -> an absent key.
  // \`0\` is a **legal boundary** (zero messages copied), so the check must be \`!== null\` and not a truthiness check.
  if (row.message_boundary !== null) record.messageBoundary = row.message_boundary;
  // Rows persisted early, and every report / ask / world-* row that is neither an artifact row nor tagged are NULL
  // -> decoded to an **absent key** (not an undefined value). The dashboard fetch filters rows by "artifact_id matches",
  // and a key whose value is undefined would make the whole toEqual of the contract test fail.
  if (row.artifact_id !== null) record.artifactId = row.artifact_id;
  // Rows from before 0030, and ask / report / artifact rows, are NULL -> an absent key (the read surface falls back to the static label accordingly).
  const input = decodeJson<WorldReadInput>(row.input_json);
  if (input !== undefined) record.input = input;
  return record;
}

export function decodeEvent(
  row: Pick<DwfEventRow, "payload_json" | "sequence" | "time_created">,
): StoredEvent {
  return {
    sequence: row.sequence,
    event: JSON.parse(row.payload_json) as RunEvent,
    // The only clock in the event log: the age of a log row and the moment of a subagent's
    // last action are all computed from it. The column has always had a value since 0019, so it is written unconditionally here.
    timeCreated: row.time_created,
  };
}
