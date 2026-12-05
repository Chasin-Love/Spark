import { createHash } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  SESSION_TASK_TYPES,
  type ClaimLegacySessionWorkspaceInput,
  type CreateSessionInput,
  type FileDiff,
  type ListSessionsInput,
  type RepairLegacyRemoteSessionWorkspaceInput,
  type RepairRemoteSessionPathsInput,
  type SessionId,
  type SessionInfo,
  type SessionRevert,
  type UpdateSessionInput,
  type SessionTaskType,
  type SessionDeletionSnapshot,
  type SessionDeletionReference,
} from "@spark/contracts";
import { decodeSessionRow } from "../codecs.js";
import { encodeJson } from "../json.js";
import type { SessionRow } from "../rows.js";

export function createSession(db: DatabaseSync, input: CreateSessionInput): SessionInfo {
  const now = Date.now();
  const timeCreated = input.time?.created ?? now;
  const timeUpdated = input.time?.updated ?? timeCreated;

  db.prepare(
    `
      insert into session (
        id, project_id, workspace_id, parent_id, trace_id, task_type, slug, directory, path,
        title, title_source, title_message_id, version,
        share_url, summary_additions, summary_deletions, summary_files, summary_diffs,
        revert, permission, time_created, time_updated, time_title_updated,
        time_compacting
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null, null, null, null, null, ?, ?, ?, ?, null)
      on conflict(id) do update set
        project_id = excluded.project_id,
        workspace_id = excluded.workspace_id,
        parent_id = excluded.parent_id,
        trace_id = coalesce(session.trace_id, excluded.trace_id),
        task_type = excluded.task_type,
        slug = excluded.slug,
        directory = excluded.directory,
        path = excluded.path,
        title = excluded.title,
        title_source = excluded.title_source,
        title_message_id = excluded.title_message_id,
        version = excluded.version,
        share_url = excluded.share_url,
        permission = coalesce(excluded.permission, session.permission),
        time_title_updated = excluded.time_title_updated,
        time_updated = excluded.time_updated
      `,
  ).run(
    input.id,
    input.projectID,
    input.workspaceID ?? null,
    input.parentID ?? null,
    input.traceID ?? null,
    input.taskType ?? "interactive",
    input.slug,
    input.directory,
    input.path ?? null,
    input.title,
    input.titleSource ?? "first_input",
    input.titleMessageID ?? null,
    input.version,
    input.shareURL ?? null,
    encodeJson(input.permission),
    timeCreated,
    timeUpdated,
    input.titleSource || input.titleMessageID ? timeUpdated : null,
  );

  return mustGetSession(db, input.id);
}

export async function updateSession(
  db: DatabaseSync,
  input: UpdateSessionInput,
): Promise<SessionInfo> {
  const fields: string[] = [];
  const values: SQLInputValue[] = [];
  const set = (column: string, value: SQLInputValue | undefined) => {
    if (value === undefined) return;
    fields.push(`${column} = ?`);
    values.push(value);
  };
  // Root cause of the bug: reading the whole row first and then await would overwrite concurrent title, permissions and results with an old snapshot; update only the columns owned by this input.
  set("directory", input.directory);
  set("path", input.path);
  set("title", input.title);
  set("title_source", input.titleSource);
  set("title_message_id", input.titleMessageID);
  set("share_url", input.shareURL);
  set("last_outcome", input.lastOutcome);
  if (input.summary !== undefined) {
    set("summary_additions", input.summary?.additions ?? null);
    set("summary_deletions", input.summary?.deletions ?? null);
    set("summary_files", input.summary?.files ?? null);
    set("summary_diffs", encodeJson(input.summary?.diffs));
  }
  if (input.revert !== undefined) set("revert", encodeJson(input.revert));
  if (input.permission !== undefined) set("permission", encodeJson(input.permission));
  set("time_compacting", input.timeCompacting);
  if (
    input.title !== undefined ||
    input.titleSource !== undefined ||
    input.titleMessageID !== undefined
  ) {
    set("time_title_updated", Date.now());
  }
  // Title and organization state do not represent session activity; the activity time is committed explicitly only by messages/terminal states, and must not go backward.
  if (input.timeUpdated !== undefined) {
    fields.push("time_updated = max(time_updated, ?)");
    values.push(input.timeUpdated);
  }
  if (fields.length) {
    values.push(input.id);
    const sources = input.title !== undefined ? input.expectedTitleSources : undefined;
    const guard = sources?.length
      ? ` and coalesce(title_source, 'first_input') in (${sources.map(() => "?").join(",")})`
      : "";
    if (sources?.length) values.push(...sources);
    db.prepare(`update session set ${fields.join(",")} where id=?${guard}`).run(...values);
  }
  return mustGetSession(db, input.id);
}

export function softDeleteSession(
  db: DatabaseSync,
  sessionID: SessionId,
  timeDeleted: number,
): void {
  // Soft delete stays idempotent and keeps the message/part and the activity time; the old create/upsert cannot clear this field.
  db.prepare("update session set time_deleted = coalesce(time_deleted, ?) where id = ?").run(
    timeDeleted,
    sessionID,
  );
}

/** Spark: undo of softDeleteSession. Only clears the mark; returns ids that were actually deleted. */
export function restoreSoftDeletedSessions(db: DatabaseSync, sessionIDs: readonly SessionId[]): SessionId[] {
  const restored: SessionId[] = [];
  const stmt = db.prepare("update session set time_deleted = null where id = ? and time_deleted is not null");
  for (const id of sessionIDs) {
    const info = stmt.run(id);
    if (Number(info.changes) > 0) restored.push(id);
  }
  return restored;
}

/**
 * Expands descendants only along "attached sessions": the child sessions of subagent / workflow / side Q&A exist along with the parent session.
 * The parent_id of a fork also points to the source session, but it is a user-visible independent task (it may have been filed under another project),
 * and it must never be deleted together when the source session is deleted; interactive / workflow_parent are likewise not expanded.
 */
const OWNED_CHILD_TASK_TYPES: readonly SessionTaskType[] = [
  "selection_side_chat",
  "workflow_child",
  "subagent_child",
  "nested_workflow_child",
];
const SQL_ID_CHUNK = 400;

function chunked<T>(items: readonly T[]): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += SQL_ID_CHUNK)
    chunks.push(items.slice(index, index + SQL_ID_CHUNK));
  return chunks;
}

/** Each root session -> the root itself and all attached descendants; returns an empty array when the root does not exist.*/
export function listOwnedSessionTrees(
  db: DatabaseSync,
  sessionIDs: readonly SessionId[],
): Map<SessionId, SessionId[]> {
  const exists = db.prepare("select 1 from session where id = ?");
  const children = db.prepare(
    `select id from session where parent_id = ? and task_type in (${OWNED_CHILD_TASK_TYPES.map(() => "?").join(",")})
     union select child_session_id as id from session_task_link where parent_session_id = ?`,
  );
  const trees = new Map<SessionId, SessionId[]>();
  for (const root of sessionIDs) {
    if (!exists.get(root)) {
      trees.set(root, []);
      continue;
    }
    const seen = new Set<SessionId>([root]);
    const queue = [root];
    while (queue.length) {
      const current = queue.shift()!;
      for (const row of children.all(current, ...OWNED_CHILD_TASK_TYPES, current) as Array<{
        id: SessionId;
      }>) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        queue.push(row.id);
      }
    }
    trees.set(root, [...seen]);
  }
  return trees;
}

const ARTIFACT_URI_SCHEME = "spark-artifact://";
// LEGACY COMPAT: sessions saved before the scheme rename carry `zcode-artifact://` references (same length, offsets unchanged).
// The reference scans below match both schemes (LEGACY COMPAT for rows written before the rename).
const ARTIFACT_URI_SESSION = /(?:spark|zcode)-artifact:\/\/([^/"\\\s]+)\//g;

/**
 * Each target session -> other undeleted sessions that still reference its attachments (\`zcode-artifact://<target>/...\`).
 * Fork, rollback and workflow transcripts copy parts by value, and the URI still points to the attachment directory of the source session; judged by part content,
 * not relying on fork lineage, so any copy path is covered. Called only on full deletion, and one full table scan is acceptable.
 */
export function listArtifactReferrers(
  db: DatabaseSync,
  sessionIDs: readonly SessionId[],
): Map<SessionId, SessionId[]> {
  const targets = new Set<string>(sessionIDs);
  const referrers = new Map<SessionId, Set<SessionId>>();
  if (!targets.size) return new Map();
  const rows = db
    .prepare(
      `select p.session_id, p.data from part p join session s on s.id = p.session_id
       where s.time_deleted is null and instr(p.data, ?) > 0`,
    )
    .iterate(ARTIFACT_URI_SCHEME) as Iterable<{ session_id: SessionId; data: string }>;
  for (const row of rows) {
    for (const match of row.data.matchAll(ARTIFACT_URI_SESSION)) {
      const target = decodeURIComponent(match[1]!) as SessionId;
      if (target === row.session_id || !targets.has(target)) continue;
      referrers.set(target, (referrers.get(target) ?? new Set()).add(row.session_id));
    }
  }
  return new Map([...referrers].map(([target, ids]) => [target, [...ids]]));
}

/**
 * Fully deletes all rows of a session and its attached descendants. message/part/todo/usage etc. cascade through foreign keys;
 * input_history, dwf_run and workflow_run have no cascading foreign key to session and must be deleted explicitly, otherwise orphan rows are left.
 * The caller is responsible for deleting the session files first: when file deletion fails this function is not called, and the next retry can still find them by session.
 */
export function purgeSessions(db: DatabaseSync, sessionIDs: readonly SessionId[]): void {
  const ids = [...new Set([...listOwnedSessionTrees(db, sessionIDs).values()].flat())];
  if (!ids.length) return;
  // foreign_keys cannot be switched inside a transaction; it was already opened at startup, and here the cascade taking effect is guaranteed once more.
  db.exec("pragma foreign_keys = on");
  db.exec("begin immediate");
  try {
    for (const chunk of chunked(ids)) {
      const marks = chunk.map(() => "?").join(",");
      db.prepare(`delete from input_history where session_id in (${marks})`).run(...chunk);
      db.prepare(`delete from dwf_run where parent_session_id in (${marks})`).run(...chunk);
      db.prepare(`delete from workflow_run where parent_session_id in (${marks})`).run(...chunk);
      db.prepare(`delete from session where id in (${marks})`).run(...chunk);
    }
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}

export function getSession(db: DatabaseSync, sessionID: SessionId): SessionInfo | null {
  const row = db.prepare("select * from session where id = ?").get(sessionID) as
    | SessionRow
    | undefined;
  return row ? decodeSessionRow(row) : null;
}

export async function listSessions(
  db: DatabaseSync,
  input: ListSessionsInput = {},
): Promise<SessionInfo[]> {
  const clauses: string[] = [
    "time_deleted is null",
    "not exists(select 1 from session_purge where session_id=session.id)",
  ];
  const values: SQLInputValue[] = [];

  if (input.projectID) {
    clauses.push("project_id = ?");
    values.push(input.projectID);
  }

  if (input.workspaceID !== undefined) {
    if (input.workspaceID === null) {
      clauses.push("workspace_id is null");
    } else {
      clauses.push("workspace_id = ?");
      values.push(input.workspaceID);
    }
  }

  if (input.directory) {
    clauses.push("directory = ?");
    values.push(input.directory);
  }

  if (input.path !== undefined) {
    if (input.path.length === 0) {
      clauses.push("(path is null or path = '')");
    } else {
      clauses.push("(path = ? or path like ?)");
      values.push(input.path, `${input.path}/%`);
    }
  }

  if (input.roots) {
    clauses.push("parent_id is null");
  }

  const taskTypes = normalizeSessionTaskTypes(input.taskTypes);
  if (taskTypes.length > 0) {
    clauses.push(`task_type in (${taskTypes.map(() => "?").join(", ")})`);
    values.push(...taskTypes);
  }

  const where = clauses.length > 0 ? `where ${clauses.join(" and ")}` : "";
  const limitValue = input.limit && input.limit > 0 ? input.limit : undefined;
  const limit = limitValue === undefined ? "" : " limit ?";
  if (limitValue !== undefined) {
    values.push(limitValue);
  }
  const rows = db
    .prepare(`select * from session ${where} order by time_updated desc, id desc${limit}`)
    .all(...values) as unknown as SessionRow[];
  return rows.map(decodeSessionRow);
}

export function claimLegacySessionWorkspace(
  db: DatabaseSync,
  input: ClaimLegacySessionWorkspaceInput,
): number {
  const sessionIDs = [...new Set(input.sessionIDs)];
  if (sessionIDs.length === 0) return 0;
  // The SSH/WSL sessions of 3.3.6 have no workspace_id, and the 3.4 sessions-index queries strictly by the full
  // identity, so after the upgrade all historical tasks are invisible. Here only the exact
  // taskId allowlist given by the host tasks-index is accepted, layered with the actual directory and NULL identity, and it must not degrade into claiming in bulk by path.
  const result = db
    .prepare(
      `update session
       set workspace_id = ?
       where workspace_id is null
         and directory = ?
         and id in (${sessionIDs.map(() => "?").join(", ")})`,
    )
    .run(input.workspaceID, input.directory, ...sessionIDs);
  return Number(result.changes);
}

export function repairLegacyRemoteSessionWorkspace(
  db: DatabaseSync,
  input: RepairLegacyRemoteSessionWorkspaceInput,
): boolean {
  // 3.4.2 treated the WSL identity as an execution path, and the production path may also have been path.resolve'd first and
  // spliced onto the real cwd before being written to the database. Migrate precisely only by a single session and the complete old directory; fuzzy search or bulk claiming is forbidden.
  const result = db
    .prepare(
      `update session
       set project_id = ?, workspace_id = ?, directory = ?, path = ?
       where id = ?
         and workspace_id is null
         and directory = ?
         and (path is null or path = ?)`,
    )
    .run(
      input.projectID,
      input.workspaceID,
      input.workspacePath,
      input.workspacePath,
      input.sessionID,
      input.legacyWorkspaceDirectory,
      input.legacyWorkspaceDirectory,
    );
  return Number(result.changes) === 1;
}

export function repairRemoteSessionPaths(
  db: DatabaseSync,
  input: RepairRemoteSessionPathsInput,
): boolean {
  // Path self-healing used to reuse the all-field updateSession, and the title, permissions, rollback and
  // archive state onto a concurrent new value. A maintenance migration may own only the path fields, and uses the old path for a CAS.
  const result = db
    .prepare(
      `update session
       set directory = ?, path = ?, time_updated = max(time_updated, ?)
       where id = ?
         and workspace_id = ?
         and directory = ?
         and ((? is null and path is null) or path = ?)`,
    )
    .run(
      input.directory,
      input.path,
      input.timeUpdated,
      input.sessionID,
      input.workspaceID,
      input.expectedDirectory,
      input.expectedPath,
      input.expectedPath,
    );
  return Number(result.changes) === 1;
}

export async function setRevert(
  db: DatabaseSync,
  input: {
    sessionID: SessionId;
    revert: SessionRevert;
    summary?: { additions: number; deletions: number; files: number; diffs?: FileDiff[] };
  },
): Promise<void> {
  await updateSession(db, {
    id: input.sessionID,
    revert: input.revert,
    summary: input.summary
      ? {
          additions: input.summary.additions,
          deletions: input.summary.deletions,
          files: input.summary.files,
          diffs: input.summary.diffs,
        }
      : undefined,
  });
}

export async function clearRevert(db: DatabaseSync, sessionID: SessionId): Promise<void> {
  await updateSession(db, {
    id: sessionID,
    revert: null,
    summary: null,
  });
}

export function touchSession(db: DatabaseSync, sessionID: SessionId, timeUpdated: number): void {
  db.prepare("update session set time_updated = max(time_updated, ?) where id = ?").run(
    timeUpdated,
    sessionID,
  );
}

function normalizeSessionTaskTypes(taskTypes: readonly SessionTaskType[] | undefined): string[] {
  if (!taskTypes || taskTypes.length === 0) return [];
  const valid = new Set<string>(SESSION_TASK_TYPES);
  return [...new Set(taskTypes.filter((taskType) => valid.has(taskType)))];
}

function mustGetSession(db: DatabaseSync, sessionID: SessionId): SessionInfo {
  const session = getSession(db, sessionID);
  if (!session) {
    throw new Error(`Session not found after write: ${sessionID}`);
  }
  return session;
}

/** The deletion pre-check target for a single root.*/
export interface SessionDeletionInspectTarget {
  root: SessionId;
  /**
   * false means the caller has confirmed that the owned tree of this root has no artifact files at all, so the reference scan can be skipped;
   * if the deletion credential still has retained attachments it is scanned all the same. Default true (conservative scan).
   */
  scanArtifactReferences?: boolean;
}

/** References may hide in old branches, input queues, tool results or workflow metadata, so the check cannot go only by fork lineage.*/
function artifactReferenceQueries(): string[] {
  const sources = [
    ["part", "session_id", "data"],
    ["message", "session_id", "data"],
    ["session_input", "session_id", "payload"],
    ["session_entry", "session_id", "data"],
    ["session", "id", "revert"],
    ["input_history", "session_id", "attachments"],
  ] as const;
  const queries: string[] = sources.map(
    ([table, id, data]) =>
      `select t.${id} as session_id,t.${data} as body,s.title from ${table} t join session s on s.id=t.${id} where s.time_deleted is null and (instr(t.${data}, 'spark-artifact://')>0 or instr(t.${data}, 'zcode-artifact://')>0)`,
  );
  // Artifacts in the workflow journal do not necessarily enter message parts, and must be checked along the run's session ownership.
  for (const [table, owner, columns] of [
    ["dwf_run", null, ["args_json", "result_json", "failure_json"]],
    ["workflow_run", null, ["args_json", "stats_json", "failure_json"]],
    ["dwf_node", "dwf_run", ["input_json", "result_json", "error_json"]],
    ["dwf_event", "dwf_run", ["payload_json"]],
    ["dwf_actor", "dwf_run", ["persona_json"]],
    ["workflow_activity", "workflow_run", ["prompt", "opts_json", "result_json", "error_json"]],
    ["workflow_event", "workflow_run", ["payload_json"]],
  ] as const) {
    const body = columns.map((column) => `coalesce(t.${column},'')`).join(" || ' ' || ");
    queries.push(
      `select s.id as session_id,${body} as body,s.title from ${table} t ${owner ? `join ${owner} r on r.id=t.run_id` : ""} join session s on s.id=${owner ? "r" : "t"}.parent_session_id where s.time_deleted is null and (instr(${body},'spark-artifact://')>0 or instr(${body},'zcode-artifact://')>0)`,
    );
  }
  return queries;
}

/** A deletion barrier shared by all processes. When a process exists but its state is unknown it is conservatively refused, and a timeout is not used to guess that it has exited.*/
export function inspectSessionDeletion(
  db: DatabaseSync,
  root: SessionId,
  ownerId: string,
  options: { scanArtifactReferences?: boolean } = {},
): SessionDeletionSnapshot {
  return inspectSessionDeletions(db, [{ root, ...options }], ownerId)[0]!;
}

/**
 * The deletion pre-check of a batch of roots, with results in the input order, exactly consistent with calling inspectSessionDeletion one by one on the same data.
 *
 * Reason for the fix: the original implementation ran, for each root, 13 full-table scans of \`instr(body,'zcode-artifact://')\`,
 * plus full-table reads of fork and runtime presence; the pre-check of 259 archived sessions scanned whole tables thousands of times, synchronous SQLite
 * blocked the Agent event loop, the dialog stayed at "Checking 0/N", and other sessions became laggy too.
 * The fix: the fork, presence and reference SQL run only once for the whole batch, and hits are attributed to their own roots by the referenced session;
 * "outside the tree" is still judged from the view of a single root (a referrer not inside that root's owned tree is an external reference, and other roots of the same batch count too).
 * A root with no artifact files needs no reference scan, and when the whole batch does not need it, not one of the 13 SQL statements runs.
 */
export function inspectSessionDeletions(
  db: DatabaseSync,
  targets: readonly SessionDeletionInspectTarget[],
  ownerId: string,
): SessionDeletionSnapshot[] {
  const receiptQuery = db.prepare(
    "select session_id,retained_artifacts,state from session_purge where root_id=? order by session_id",
  );
  const roots = targets.map((target) => {
    const receipt = receiptQuery.all(target.root) as Array<{
      session_id: SessionId;
      retained_artifacts: string;
      state: string;
    }>;
    const ids = receipt.length
      ? receipt.map((row) => row.session_id)
      : (listOwnedSessionTrees(db, [target.root]).get(target.root) ?? []);
    const retainedInReceipt = receipt.some(
      (row) => (JSON.parse(row.retained_artifacts) as string[]).length > 0,
    );
    return {
      root: target.root,
      receipt,
      ids,
      inside: new Set<string>(ids),
      scan: target.scanArtifactReferences !== false || retainedInReceipt,
      forks: [] as SessionDeletionSnapshot["forks"],
      references: new Map<string, SessionDeletionReference>(),
      foreignRuntime: false,
      localRuntimeIds: [] as SessionId[],
    };
  });
  type RootState = (typeof roots)[number];
  // Session -> the roots that contain it; the same session may belong to multiple roots in the batch at once (for example duplicate targets).
  const owners = new Map<string, RootState[]>();
  for (const state of roots)
    for (const id of state.ids) owners.set(id, [...(owners.get(id) ?? []), state]);

  if (owners.size)
    for (const row of db
      .prepare(
        "select id as sessionId,title,parent_id from session where time_deleted is null order by id",
      )
      .iterate() as Iterable<{ sessionId: SessionId; title: string; parent_id: string | null }>) {
      if (!row.parent_id) continue;
      for (const state of owners.get(row.parent_id) ?? [])
        if (!state.inside.has(row.sessionId))
          state.forks.push({ sessionId: row.sessionId, title: row.title });
    }

  // Only roots that need scanning take part in reference attribution; when the whole batch does not need it the reference SQL is skipped entirely.
  const scanOwners = new Map<string, RootState[]>();
  for (const [id, states] of owners) {
    const scanning = states.filter((state) => state.scan);
    if (scanning.length) scanOwners.set(id, scanning);
  }
  if (scanOwners.size)
    for (const query of artifactReferenceQueries()) {
      const rows = db.prepare(query).iterate() as Iterable<{
        session_id: SessionId;
        body: string;
        title: string;
      }>;
      for (const row of rows) {
        for (const match of row.body.matchAll(/(?:spark|zcode)-artifact:\/\/([^/"\\\s]+)\/([^"\\\s/?#]+)/g)) {
          const sessionId = decodeURIComponent(match[1]!) as SessionId;
          const artifactId = decodeURIComponent(match[2]!);
          for (const state of scanOwners.get(sessionId) ?? []) {
            // A referrer inside the owned tree of the same root is deleted together with the root, and does not count as an external reference.
            if (state.inside.has(row.session_id)) continue;
            const key = `${sessionId}/${artifactId}`;
            const entry = state.references.get(key) ?? { sessionId, artifactId, referrers: [] };
            if (!entry.referrers.some((ref) => ref.sessionId === row.session_id))
              entry.referrers.push({ sessionId: row.session_id, title: row.title });
            state.references.set(key, entry);
          }
        }
      }
    }
  for (const state of roots)
    for (const row of state.receipt)
      for (const artifactId of JSON.parse(row.retained_artifacts) as string[]) {
        const key = `${row.session_id}/${artifactId}`;
        if (!state.references.has(key))
          state.references.set(key, { sessionId: row.session_id, artifactId, referrers: [] });
      }

  if (owners.size)
    for (const row of db
      .prepare("select session_id,owner_id,process_id from session_runtime_presence")
      .all() as Array<{ session_id: string; owner_id: string; process_id: number }>) {
      const states = owners.get(row.session_id);
      if (!states) continue;
      if (row.owner_id === ownerId) {
        for (const state of states) state.localRuntimeIds.push(row.session_id as SessionId);
        continue;
      }
      let alive = true;
      try {
        process.kill(row.process_id, 0);
      } catch (error) {
        alive = (error as NodeJS.ErrnoException).code !== "ESRCH";
      }
      if (alive) for (const state of states) state.foreignRuntime = true;
      else
        db.prepare("delete from session_runtime_presence where session_id=? and owner_id=?").run(
          row.session_id,
          row.owner_id,
        );
    }

  const admittedInput = db.prepare(
    "select 1 from session_input where session_id=? and status='admitted' limit 1",
  );
  const activeTarget = db.prepare(
    "select 1 from session_target where session_id=? and status='active' limit 1",
  );
  const factQuery = db.prepare("select id,time_updated,time_deleted from session where id=?");
  const sessionWorkspace = db.prepare(
    "select directory as path,workspace_id as identity from session where id=?",
  );
  const purgeWorkspace = db.prepare(
    "select workspace_path as path,workspace_identity as identity from session_purge where session_id=?",
  );
  return roots.map((state) => {
    const { ids, receipt, forks } = state;
    const pendingWork =
      !receipt.length && ids.some((id) => Boolean(admittedInput.get(id) || activeTarget.get(id)));
    const orderedReferences = [...state.references.values()].sort((a, b) =>
      `${a.sessionId}/${a.artifactId}`.localeCompare(`${b.sessionId}/${b.artifactId}`),
    );
    for (const ref of orderedReferences)
      ref.referrers.sort((a, b) => a.sessionId.localeCompare(b.sessionId));
    const facts = ids.map((id) => factQuery.get(id));
    const revision = createHash("sha256")
      .update(JSON.stringify({ ids, facts, forks, references: orderedReferences, pendingWork }))
      .digest("hex");
    const workspace = sessionWorkspace.get(state.root) ?? purgeWorkspace.get(state.root);
    return {
      workspacePath: workspace?.path as string | undefined,
      workspaceIdentity: (workspace?.identity ?? undefined) as string | undefined,
      revision,
      sessionIds: ids,
      forks,
      references: orderedReferences,
      foreignRuntime: state.foreignRuntime,
      localRuntimeIds: state.localRuntimeIds,
      pendingWork,
      deleting: receipt.some((row) => row.state === "deleting"),
      completed: receipt.length > 0 && receipt.every((row) => row.state === "deleted"),
    };
  });
}

export function beginSessionDeletion(
  db: DatabaseSync,
  root: SessionId,
  ownerId: string,
  revision: string,
  operationId: string,
  retained: Array<{ sessionId: SessionId; artifactId: string }>,
  options: { scanArtifactReferences?: boolean } = {},
): void {
  db.exec("begin immediate");
  try {
    // The recheck inside the write lock and the pre-check go through the same batch implementation, and the scan decision reuses the result of the pre-execution check by the caller, so the revision is comparable.
    // Known boundary: a root with no artifacts does not rescan references inside the write lock; a new artifact being referenced between listing files and taking the lock cannot be detected.
    // An archived session is constrained by busy/runtime presence and will not produce artifacts in this window; this boundary is accepted (see the archive management spec).
    const snapshot = inspectSessionDeletion(db, root, ownerId, options);
    if (snapshot.foreignRuntime || snapshot.pendingWork)
      throw Object.assign(new Error("session-data.running"), { code: "running" });
    if (!snapshot.deleting && !snapshot.completed) {
      if (snapshot.revision !== revision || !snapshot.sessionIds.length)
        throw Object.assign(new Error("session-data.changed"), { code: "changed" });
      const insert = db.prepare(
        "insert into session_purge(session_id,root_id,operation_id,retained_artifacts,workspace_path,workspace_identity,state) values(?,?,?,?,?,?,'deleting')",
      );
      for (const id of snapshot.sessionIds)
        insert.run(
          id,
          root,
          operationId,
          JSON.stringify(
            retained.filter((ref) => ref.sessionId === id).map((ref) => ref.artifactId),
          ),
          snapshot.workspacePath ?? "",
          snapshot.workspaceIdentity ?? null,
        );
    }
    db.exec("commit");
  } catch (error) {
    db.exec("rollback");
    throw error;
  }
}

export function completeSessionDeletion(db: DatabaseSync, root: SessionId): void {
  // The body is deleted only after the files have been cleaned up. The credential is independent of the session, and restarts and the old create/upsert cannot revive the same ID.
  const ids = db
    .prepare("select session_id from session_purge where root_id=?")
    .all(root) as Array<{ session_id: SessionId }>;
  purgeSessions(
    db,
    ids.map((row) => row.session_id),
  );
  db.prepare("update session_purge set state='deleted' where root_id=?").run(root);
}
