// ============================================================
// Dynamic Workflow Run Service: journal capability probing and store narrowing
// ============================================================
// dynamic-workflow-run-service.ts hit the oxlint max-lines cap (400 lines); the structural narrowing of journal /
// task-link store and the four capability probes moved into this file; the public face still exports from dynamic-workflow-run-service.ts
// exported.
//
// Every probe here obeys the same discipline: the store is a port and its implementation is replaceable, so probe capabilities instead of instanceof;
// absent means **visible degradation** (the corresponding read face unimplemented / returning empty / not constructed), never a silent fallback to an in-memory implementation.

import type { DwfRunIntrospectionQueries, DwfRunSessionListItem } from "@spark/adapters/storage";
import type { CreateSessionTaskLinkInput, Logger, SessionStorePort } from "@spark/contracts";
import type { JournalStorePort, RunRecord, StoredEvent } from "@spark/dynamic-workflow";

/** The task-link persistence face (production is SqliteSessionStore; tests pass a spy). */
export interface DynamicWorkflowTaskLinkStore {
  createSessionTaskLink(input: CreateSessionTaskLinkInput): Promise<unknown>;
}

/**
 * Structural narrowing of the task-link persistence face. Same treatment as {@link resolveDynamicWorkflowJournalStore}:
 * the store is a port and its implementation is replaceable, so probe capabilities instead of instanceof. When missing, skip link creation -
 * the actor session itself still persists, only one ownership edge goes missing in the session tree (degradable, run correctness unaffected).
 */
export function isDynamicWorkflowTaskLinkStore(
  store: SessionStorePort | undefined,
): store is SessionStorePort & DynamicWorkflowTaskLinkStore {
  return (
    typeof (store as { createSessionTaskLink?: unknown } | undefined)?.createSessionTaskLink ===
    "function"
  );
}

/**
 * Narrow the dwf journal out of the session store. Structural judgment, not instanceof - the store is a port
 * and its implementation is replaceable (precedent: isScriptWorkflowStore, script-workflow-utils.ts).
 */
export function resolveDynamicWorkflowJournalStore(
  sessionStore: SessionStorePort | undefined,
  logger?: Logger,
): JournalStorePort | undefined {
  const candidate = sessionStore as
    | (SessionStorePort & { workflowJournalStore?: () => JournalStorePort })
    | undefined;
  if (typeof candidate?.workflowJournalStore !== "function") {
    // Visible degradation: the port is not constructed -> CreateWorkflow answers a placeholder diagnostic. Never fall back to an in-memory journal -
    // that would make a run look alive while silently losing everything on process exit.
    logger?.info?.("Dynamic workflow run service disabled: session store has no dwf journal", {
      event: "dynamic_workflow.run_service.unavailable",
      module: "bootstrap.app",
      reason: "session_store_missing_workflow_journal_store",
    });
    return undefined;
  }
  return candidate.workflowJournalStore();
}

/**
 * The host-side journal face: the engine port + the narrow queries for orphan convergence and enumeration.
 *
 * Deliberately **not widening** the engine {@link JournalStorePort}: the engine reads and writes only its own row by runId, never finding runs
 * by parent session - those two queries are a host need, and adding them to the domain port would make every journal implementation answer for something
 * the engine does not do (the in-memory implementation does not provide them). Same treatment as {@link isDynamicWorkflowTaskLinkStore}: capability probing
 * instead of instanceof, the store is a port and its implementation is replaceable.
 */
interface DynamicWorkflowJournalStore extends JournalStorePort {
  listNonTerminalRuns(parentSessionId: string): RunRecord[];
  /**
   * The runs under one parent session, most recently updated first, at most limit entries (the enumeration face, service listRunsForSession).
   *
   * Returns {@link DwfRunSessionListItem} instead of `RunRecord`: `RunRecord` deliberately carries no time (the engine does not
   * care), while the enumeration face reports `updatedAt`. The narrow projection does not read `result_json` (an unbounded product, not shown in a list),
   * but **keeps failure** - the `resumable` predicate depends on failure.code.
   */
  listRunsByParentSession(parentSessionId: string, limit: number): DwfRunSessionListItem[];
}

/** Whether the journal carries the narrow queries orphan convergence needs (the production SQLite implementation does; the engine in-memory one does not). */
export function supportsNonTerminalRunQuery(
  journal: JournalStorePort,
): journal is JournalStorePort & Pick<DynamicWorkflowJournalStore, "listNonTerminalRuns"> {
  return (
    typeof (journal as Partial<DynamicWorkflowJournalStore>).listNonTerminalRuns === "function"
  );
}

/** Whether the journal carries the enumeration narrow queries. The two probes are independent: a missing one degrades only its own read face, no guilt by association. */
export function supportsRunEnumeration(
  journal: JournalStorePort,
): journal is JournalStorePort & Pick<DynamicWorkflowJournalStore, "listRunsByParentSession"> {
  return (
    typeof (journal as Partial<DynamicWorkflowJournalStore>).listRunsByParentSession === "function"
  );
}

/**
 * A journal carrying run-introspection queries (the sourcing base of `ListWorkflowRuns` / `GetWorkflowRun`).
 *
 * The **sole source** of the signature is the adapters {@link DwfRunIntrospectionQueries} (`import type`, zero runtime
 * dependency). Deliberately not hand-copied here: these four queries are not on the engine {@link JournalStorePort} (the engine never
 * enumerates runs nor does aggregate counting), so they can only connect through capability probing - once the signatures drift, the compiler says nothing,
 * only silently degrade two tools into "this session does not have this capability".
 */
export interface DynamicWorkflowIntrospectableJournal
  extends JournalStorePort, DwfRunIntrospectionQueries {}

/**
 * Whether the journal carries the "active span of each incarnation" read face (the elapsed-time definition of the completion card, see
 * `docs/dynamic-workflow/transcript-and-notifications.md`「How long it took」）。
 *
 * **Probed independently, not merged into the four of {@link supportsRunIntrospection}**: those four probe together because they jointly
 * support the usability of two tools, while this one supports a single number. Missing it, the elapsed time falls back to "this-incarnation wall clock" - a more
 * conservative answer, not a broken tool, so it must not implicate the availability of `GetWorkflowRun` (the engine-bundled in-memory
 * journal does not provide it, and a run in an in-memory journal does not outlive the process anyway).
 */
export function supportsRunLifeSpans(
  journal: JournalStorePort,
): journal is JournalStorePort & Pick<DwfRunIntrospectionQueries, "listRunLifeSpans"> {
  return typeof (journal as Partial<DwfRunIntrospectionQueries>).listRunLifeSpans === "function";
}

/**
 * Whether the journal carries the "page events by a count bound and a byte bound" read face (event log, docs/execution-engine.md
 * "Reading the journal"). Probed independently for the same reason as {@link supportsRunLifeSpans}: without it the event log falls back to
 * paging by count only (the in-memory-journal case, whose runs neither outlive the process nor accumulate large pages).
 */
export function supportsEventPages(
  journal: JournalStorePort,
): journal is JournalStorePort & Pick<DwfRunIntrospectionQueries, "listEventPage"> {
  return typeof (journal as Partial<DwfRunIntrospectionQueries>).listEventPage === "function";
}

/**
 * An event page on a journal without the {@link supportsEventPages} read face: count only, one extra fetched to judge `hasMore`.
 * The byte bound cannot be honored here - knowing how big an event is requires reading it first - and this kind of journal (the in-memory
 * implementation) never accumulates large pages anyway.
 */
export function pageByCountOnly(
  journal: JournalStorePort,
  runId: string,
  page: { afterSequence?: number; limit: number },
): { events: StoredEvent[]; hasMore: boolean } {
  const read = journal.listEvents(runId, {
    types: "all",
    reportItems: "all",
    ...(page.afterSequence === undefined ? {} : { afterSequence: page.afterSequence }),
    limit: page.limit + 1,
  });
  const hasMore = read.length > page.limit;
  return { events: hasMore ? read.slice(0, page.limit) : read, hasMore };
}

/**
 * Whether the journal carries run-introspection queries. **All four probed together**: the capability is integral (the list needs listRuns, the detail needs the other three),
 * and a partially present implementation would only blow up one tool at runtime instead of visibly degrading.
 */
export function supportsRunIntrospection(
  journal: JournalStorePort,
): journal is DynamicWorkflowIntrospectableJournal {
  const candidate = journal as Partial<DwfRunIntrospectionQueries>;
  return (
    typeof candidate.countNodesByStatus === "function" &&
    typeof candidate.getRunRow === "function" &&
    typeof candidate.listRecentLogEvents === "function" &&
    typeof candidate.listRuns === "function"
  );
}
