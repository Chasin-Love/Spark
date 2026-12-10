/**
 * The SQLite implementation of \`JournalStorePort\` (the dwf_* tables).
 *
 * The port is synchronous and repository-style, which fits node:sqlite's DatabaseSync exactly: the engine therefore does not need to introduce an async gap
 * for persistence, and the determinism of replay is not affected by the storage implementation.
 *
 * The dependency direction with @spark/dynamic-workflow: only \`import type\`. The port belongs to the domain package, and this file is one
 * adapter of it; at runtime no value may be taken from the domain package (\`implements\` is erased at compile time).
 *
 * Transactionality is not on the port surface: scenarios that need to be atomic together with a session write are composed by the driver with \`begin immediate\`.
 */

import type { DatabaseSync } from "node:sqlite";
import type {
  ActorRecord,
  Caps,
  GetNodeOptions,
  JournalStorePort,
  ListActorsOptions,
  ListEventsOptions,
  ListNodesOptions,
  NodeKind,
  NodeRecord,
  RunEvent,
  RunRecord,
  RunSettlementRecord,
  RunStatus,
  StoredEvent,
} from "@spark/dynamic-workflow";
import { encodeJson } from "../json.js";
// The artifact read surface is a module of its own: it needs only one db handle and shares no state with the write-read of run/actor/node/event,
// and each of its two queries carries a long argument for "why this fetch source, this ordering, this cursor".
import {
  countTaggedReports,
  listArtifactItems,
  listArtifactRows,
  type DwfArtifactItem,
  type DwfArtifactItemsQuery,
} from "./dwf-journal-artifacts.js";
import { listEventPage, type DwfEventPageQuery } from "./dwf-journal-pages.js";
import {
  countNodeRows,
  getNodeRow,
  listActorRows,
  listEventRows,
  listNodeRows,
  sumResultBytes,
} from "./dwf-journal-reads.js";
import {
  decodeActor,
  decodeRun,
  encodeResultJson,
  encodeRunSettlement,
  type DwfActorRow,
  type DwfEventRow,
  type DwfWorldNodeRow,
  type DwfRunDetailRow,
  type DwfRunListItem,
  type DwfRunRow,
  type DwfRunSessionListItem,
} from "./dwf-journal-codecs.js";
import {
  countNodesByStatus,
  getRunRow,
  listRecentLogEvents,
  listRunLifeSpans,
  listRuns,
  listRunsByParentSession,
  listWorldNodes,
  type DwfListRunsQuery,
  type DwfNodeStatusCounts,
  type DwfRunIntrospectionQueries,
  type DwfRunLifeSpan,
} from "./dwf-journal-introspection.js";

export type { DwfArtifactItem, DwfArtifactItemsQuery } from "./dwf-journal-artifacts.js";
// The run introspection read surface (DwfRunIntrospectionQueries and its SQL) lives in dwf-journal-introspection.ts
// (a max-lines split); the types are still exported from this file, so existing importers do not have to change paths.
export type {
  DwfListRunsQuery,
  DwfNodeStatusCounts,
  DwfRunIntrospectionQueries,
  DwfRunLifeSpan,
} from "./dwf-journal-introspection.js";

class SqliteDwfJournalStore implements JournalStorePort, DwfRunIntrospectionQueries {
  constructor(private readonly db: DatabaseSync) {}

  createRun(record: RunRecord): void {
    const now = Date.now();
    // Logical -> physical (the zero-migration final-state encoding, see the file header of dwf-journal-codecs.ts).
    const settlement = encodeRunSettlement(record.status, record);
    try {
      this.db
        .prepare(
          `
          insert into dwf_run (
            id, parent_session_id, cwd, name, script_text, script_hash, tool_call_id,
            args_json, resumed_from, caps_max_concurrency,
            spent_tokens, status, failure_json, result_json, time_created, time_updated
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
        )
        .run(
          record.runId,
          record.parentSessionId ?? null,
          record.cwd ?? null,
          // name is on the same metadata path as scriptText / cwd: written only at the moment the run is created, and after that no
          // writer touches it (updateRunStatus deliberately does not list this column).
          record.name ?? null,
          record.scriptText ?? null,
          record.scriptHash ?? null,
          record.toolCallId ?? null,
          // The argument is on the same metadata path as scriptText: written only at the moment the run is created, and after that no writer
          // touches it: what resume reads back to replay must be the approved copy.
          encodeJson(record.args),
          // lineage also belongs to this write-once metadata path: a revision is a supersede, with zero touching of the predecessor row,
          // so "which run this run revises" can only be written at the moment the run is created.
          record.resumedFrom ?? null,
          // caps is **not** on the same path as the columns above: it is not write-once metadata. \`updateRunCaps\` is the second
          // writer of this column: a revision that changes only \`max_concurrency\` acts in place on a live run, and resume keeps using
          // the value in the row (docs/dynamic-workflow/concurrency.md "Two bounds on a run").
          record.caps.maxConcurrency,
          record.spentTokens,
          settlement.status,
          settlement.failureJson,
          encodeResultJson(record.result),
          now,
          now,
        );
    } catch (error) {
      // A duplicate run is a contract error of the caller and deserves a message that can be read directly; other failures (FK, disk, constraints) are thrown up as-is.
      if (this.getRun(record.runId) !== undefined) {
        throw new Error(`dwf journal: run already exists: ${record.runId}`, { cause: error });
      }
      throw error;
    }
  }

  getRun(runId: string): RunRecord | undefined {
    const row = this.db.prepare("select * from dwf_run where id = ?").get(runId) as
      | DwfRunRow
      | undefined;
    return row ? decodeRun(row) : undefined;
  }

  updateRunStatus(runId: string, status: RunStatus, settlement?: RunSettlementRecord): void {
    const now = Date.now();
    // Non-terminal = no settlement: when resume flips a run back to running it must clear the failure_json /
    // result_json of the previous life: the engine's resume branch carries no settlement bag, and the terminal-state semantics of "absent key = do not touch" would let the Interrupted failure
    // written by orphan convergence coexist with running. A contradictory settlement bag (non-terminal but carrying failure/result)
    // is likewise treated as clearing (pinned by contract tests, the two implementations have the same semantics).
    if (status === "pending" || status === "running") {
      const { changes } = this.db
        .prepare(
          `
          update dwf_run set
            status = ?,
            failure_json = null,
            result_json = null,
            time_updated = ?
          where id = ?
          `,
        )
        .run(status, now, runId);
      this.assertRunTouched(changes, runId);
      return;
    }
    // The terminal state and the artifact are **written in one go**: two separate UPDATEs would open a crash window and produce a run that is "completed but result_json
    // is empty": exactly the class of loss that this column of 0020 is meant to shut down.
    //
    // \`failure_json\` is **rewritten as a whole column** (no coalesce). The orphan convergence of a second desktop instance
    // writes failed + Interrupted on a run whose engine in this process is still alive; the engine then completes normally, and
    // coalesce would leave that foreign failure in place as it was: the row saying both "completed" and "interrupted". The settlement bag is **the whole truth** of the failure
    // at that moment: stopped always writes the envelope, errored writes its own failure (absent means NULL, and that is the truth),
    // completed writes NULL.
    //
    // \`result_json\` keeps coalesce: the semantics of an artifact is "absent = do not touch" (the contract case "keeps an
    // already-settled artifact when a later write omits it"), and a repeated settlement without the artifact should not wipe it out.
    const encoded = encodeRunSettlement(status, settlement);
    const { changes } = this.db
      .prepare(
        `
        update dwf_run set
          status = ?,
          failure_json = ?,
          result_json = coalesce(?, result_json),
          time_updated = ?
        where id = ?
        `,
      )
      .run(encoded.status, encoded.failureJson, encodeResultJson(settlement?.result), now, runId);
    this.assertRunTouched(changes, runId);
  }

  updateRunUsage(runId: string, spentTokens: number): void {
    const { changes } = this.db
      .prepare("update dwf_run set spent_tokens = ?, time_updated = ? where id = ?")
      .run(spentTokens, Date.now(), runId);
    this.assertRunTouched(changes, runId);
  }

  /**
   * In-place update of this run's concurrency bound (docs/dynamic-workflow/concurrency.md "Two bounds on a run").
   * A narrow write of the same family as \`updateRunUsage\`: **lists only caps_max_concurrency**, and the status, usage and settlement envelope
   * are not in this statement: they each have their own write path, and mixing them in would let a change of the bound incidentally roll back a settlement.
   * Zero migration: the column already exists, and this method is only its second writer.
   */
  updateRunCaps(runId: string, caps: Caps): void {
    const { changes } = this.db
      .prepare("update dwf_run set caps_max_concurrency = ?, time_updated = ? where id = ?")
      .run(caps.maxConcurrency, Date.now(), runId);
    this.assertRunTouched(changes, runId);
  }

  /**
   * Writes the **effective script** back to the run row (docs/execution-engine.md "Holes" -> "The engine's part"). It is
   * the second writer of the two columns \`script_text\` / \`script_hash\` after \`createRun\`: a completion splices the function body of a blank into
   * the script, and after that resume compares the hash in the row against the text in the row, so the two columns **must be in the same UPDATE**: writing them in two steps would
   * open a crash window of "the text is new, the hash is old", and when resume hits it that is ScriptHashMismatch.
   * A narrow write of the same family as \`updateRunUsage\`: the status, usage, bound and settlement bag are not in this statement. Zero migration: the two columns
   * already exist, and this method is only their second writer.
   */
  updateRunScript(runId: string, scriptText: string, scriptHash: string): void {
    const { changes } = this.db
      .prepare("update dwf_run set script_text = ?, script_hash = ?, time_updated = ? where id = ?")
      .run(scriptText, scriptHash, Date.now(), runId);
    this.assertRunTouched(changes, runId);
  }

  /**
   * All **non-terminal** runs under a given parent session. Deliberately not on \`JournalStorePort\`: the engine never looks for
   * runs by parent session, and this query serves only the host-side orphan convergence: a run whose process was killed stays at \`running\` forever,
   * and is converged by the next app construction of the same session (\`bootstrap/src/app/dynamic-workflow-run-service.ts\`,
   * which calls this method by capability probing).
   *
   * This method only produces SQL: the terminal set here is an **index-friendly pre-filter**, and the decision authority stays on the service side (after it gets the records
   * it goes over them again with its own terminal set). \`parent_session_id\` must be in the condition: a sweep without it would mark the **in-flight** runs of a same-process sibling
   * session as dead (the same sqlite, each with an independent in-memory registry). SQL's \`= ?\` naturally does not match
   * \`NULL\`, so a row with an absent parent session belongs to no session and will not be touched by any convergence.
   */
  listNonTerminalRuns(parentSessionId: string): RunRecord[] {
    // The physical terminal set (failed / cancelled are the persisted forms of the logical errored / stopped, with no migration).
    const rows = this.db
      .prepare(
        `
        select * from dwf_run
        where parent_session_id = ?
          and status not in ('completed', 'failed', 'cancelled')
        order by id
        `,
      )
      .all(parentSessionId) as unknown as DwfRunRow[];
    return rows.map(decodeRun);
  }

  // ---- The host-side run introspection read surface: the SQL and the argument live in dwf-journal-introspection.ts, and here it only delegates.

  listRuns(query: DwfListRunsQuery): DwfRunListItem[] {
    return listRuns(this.db, query);
  }

  getRunRow(runId: string): DwfRunDetailRow | undefined {
    return getRunRow(this.db, runId);
  }

  countNodesByStatus(runId: string): DwfNodeStatusCounts {
    return countNodesByStatus(this.db, runId);
  }

  listRecentLogEvents(runId: string, limit: number): StoredEvent[] {
    return listRecentLogEvents(this.db, runId, limit);
  }

  listRunLifeSpans(runId: string): DwfRunLifeSpan[] {
    return listRunLifeSpans(this.db, runId);
  }

  /** The full count read surface is not limited by the list limit, and does not load the script, nodes or result bodies.*/
  getActivityHistory(
    parentSessionId: string,
  ): import("@spark/contracts").DynamicWorkflowActivityHistory {
    const runs = this.db
      .prepare(`
      select r.id as runId, r.status,
        coalesce((select max(e.sequence) from dwf_event e where e.run_id = r.id), -1) as sequence
      from dwf_run r where r.parent_session_id = ?
    `)
      .all(parentSessionId) as Array<{ runId: string; status: string; sequence: number }>;
    const children = this.db
      .prepare(`
      select distinct a.session_id as sessionId from dwf_actor a
      join dwf_run r on r.id = a.run_id
      where r.parent_session_id = ? and a.session_id is not null
    `)
      .all(parentSessionId) as Array<{ sessionId: string }>;
    return { runs, childSessionIds: children.map((row) => row.sessionId) };
  }

  listRunsByParentSession(parentSessionId: string, limit: number): DwfRunSessionListItem[] {
    return listRunsByParentSession(this.db, parentSessionId, limit);
  }

  putActor(record: ActorRecord): void {
    const now = Date.now();
    this.db
      .prepare(
        `
        insert into dwf_actor (
          run_id, site_id, ordinal, name, persona_json, session_id, resolved_model,
          time_created, time_updated
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(run_id, site_id, ordinal) do update set
          name = excluded.name,
          persona_json = excluded.persona_json,
          session_id = excluded.session_id,
          resolved_model = excluded.resolved_model,
          time_updated = excluded.time_updated
        `,
      )
      .run(
        record.runId,
        record.siteId,
        record.ordinal,
        record.name ?? null,
        encodeJson(record.persona),
        record.sessionId ?? null,
        record.resolvedModel ?? null,
        now,
        now,
      );
  }

  getActor(runId: string, siteId: string, ordinal: number): ActorRecord | undefined {
    const row = this.db
      .prepare("select * from dwf_actor where run_id = ? and site_id = ? and ordinal = ?")
      .get(runId, siteId, ordinal) as DwfActorRow | undefined;
    return row ? decodeActor(row) : undefined;
  }

  listActors(runId: string, opts: ListActorsOptions): ActorRecord[] {
    return listActorRows(this.db, runId, opts);
  }

  putNode(record: NodeRecord): void {
    // Admission (running) -> settlement -> statistics backfill all go through the same upsert, keyed by (run_id, site_id, ordinal).
    const now = Date.now();
    this.db
      .prepare(
        `
        insert into dwf_node (
          run_id, site_id, ordinal, kind, actor_site_id, actor_ordinal, actor_seq,
          input_hash, status, result_json, error_json, stats_json, message_boundary,
          artifact_id, input_json, time_created, time_updated
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(run_id, site_id, ordinal) do update set
          kind = excluded.kind,
          actor_site_id = excluded.actor_site_id,
          actor_ordinal = excluded.actor_ordinal,
          actor_seq = excluded.actor_seq,
          input_hash = excluded.input_hash,
          status = excluded.status,
          result_json = excluded.result_json,
          error_json = excluded.error_json,
          stats_json = excluded.stats_json,
          message_boundary = excluded.message_boundary,
          artifact_id = excluded.artifact_id,
          input_json = excluded.input_json,
          time_updated = excluded.time_updated
        `,
      )
      .run(
        record.runId,
        record.siteId,
        record.ordinal,
        record.kind,
        record.actorSiteId ?? null,
        record.actorOrdinal ?? null,
        record.actorSeq ?? null,
        record.inputHash,
        record.status,
        encodeResultJson(record.result),
        encodeJson(record.error),
        encodeJson(record.stats),
        // A driver backfill column of the same family as stats_json: the upsert replaces the whole row, so the backfill writer must first getNode
        // and then spread out the whole record and rewrite it (contract tests pin this read-modify-write shape).
        record.messageBoundary ?? null,
        // The artifact id and kind are identity columns that the **engine carries in both writes** (admission running and settlement
        // completed/failed write the same id): the upsert replaces the whole row, so missing one write would wipe out the artifact attribution
        // of the settlement row, and that publication would simply vanish from the read surface of "which artifacts this run has".
        record.artifactId ?? null,
        // 0030: the bounded input belongs to the same class as kind / artifact_id, columns that "the engine carries in both writes": the upsert replaces the whole row,
        // and if settlement omits one write, the op / args recorded at admission are wiped back to NULL.
        encodeJson(record.input),
        now,
        now,
      );
  }

  // ---- List reads of nodes / events / actors: the SQL and the argument live in dwf-journal-reads.ts (all read-surface options are pushed down).

  getNode(
    runId: string,
    siteId: string,
    ordinal: number,
    opts?: GetNodeOptions,
  ): NodeRecord | undefined {
    return getNodeRow(this.db, runId, siteId, ordinal, opts);
  }

  listNodes(runId: string, opts: ListNodesOptions): NodeRecord[] {
    return listNodeRows(this.db, runId, opts);
  }

  countNodes(runId: string, kind: NodeKind): number {
    return countNodeRows(this.db, runId, kind);
  }

  sumResultBytes(runId: string, kind: NodeKind): number {
    return sumResultBytes(this.db, runId, kind);
  }

  listArtifactRows(runId: string): NodeRecord[] {
    return listArtifactRows(this.db, runId);
  }

  countTaggedReports(runId: string): ReadonlyMap<string, number> {
    return countTaggedReports(this.db, runId);
  }

  listWorldNodes(runId: string): DwfWorldNodeRow[] {
    return listWorldNodes(this.db, runId);
  }

  listArtifactItems(
    runId: string,
    artifactId: string,
    query: DwfArtifactItemsQuery,
  ): { items: DwfArtifactItem[]; hasMore: boolean } {
    return listArtifactItems(this.db, runId, artifactId, query);
  }

  listEventPage(
    runId: string,
    query: DwfEventPageQuery,
  ): { events: StoredEvent[]; hasMore: boolean } {
    return listEventPage(this.db, runId, query);
  }

  appendEvent(runId: string, event: RunEvent): StoredEvent {
    // The value written into time_created at that moment must be returned to the caller as-is: when this row is read back decodeEvent gives the same number,
    // and if the append path cannot get it, there would be the two-sided inconsistency that "the event just written has no time but has one when read back".
    const timeCreated = Date.now();
    // Sequence allocation and the write must be the same statement: reading MAX(sequence)+1 separately and then inserting would race to duplicate sequence numbers between multiple processes
    // (under WAL spark allows multiple Agents to share the same database).
    const row = this.db
      .prepare(
        `
        insert into dwf_event (run_id, sequence, type, payload_json, time_created)
        values (
          ?,
          coalesce((select max(sequence) + 1 from dwf_event where run_id = ?), 0),
          ?, ?, ?
        )
        returning sequence
        `,
      )
      .get(runId, runId, event.type, JSON.stringify(event), timeCreated) as
      | Pick<DwfEventRow, "sequence">
      | undefined;
    if (row === undefined) {
      throw new Error(`dwf journal: event insert returned no sequence for run: ${runId}`);
    }
    return { sequence: row.sequence, event, timeCreated };
  }

  listEvents(runId: string, opts: ListEventsOptions): StoredEvent[] {
    return listEventRows(this.db, runId, opts);
  }

  /** An UPDATE that affects 0 rows means an "unknown run": SQLite does not raise an error for this, and it must be detected explicitly and fail loudly.*/
  private assertRunTouched(changes: number | bigint, runId: string): void {
    if (Number(changes) === 0) throw new Error(`dwf journal: unknown run: ${runId}`);
  }
}

/** Opens a dwf journal view on an existing session database; the tables are created by migration \`0019_dwf_journal\`.*/
export function createDwfJournalStore(db: DatabaseSync): JournalStorePort {
  return new SqliteDwfJournalStore(db);
}
