// ============================================================
// Dynamic Workflow Run Service: the run introspection read face (ListWorkflowRuns / GetWorkflowRun)
// ============================================================
// dynamic-workflow-run-service.ts hit the oxlint max-lines cap (400 lines); the `listRuns` /
// `getRunDetail` optional port members and their pendingQuestions slice moved into this file; the public face still exports from
// dynamic-workflow-run-service.ts. The two members are installed into the service object only when the journal carries introspection queries -
// the absent-means-wholly-unimplemented judgment still lives in the service (see the `introspection` field comment there).

import type {
  DynamicWorkflowRunDetail,
  DynamicWorkflowRunHole,
  DynamicWorkflowRunLifecycleStatus,
  DynamicWorkflowRunListItem,
  DynamicWorkflowRunListQuery,
  DynamicWorkflowRunListResult,
  DynamicWorkflowRunPendingQuestion,
  DynamicWorkflowRunPort,
} from "@spark/contracts";
import { NON_REPORT_NODE_KINDS, type JournalStorePort } from "@spark/dynamic-workflow";
import { reduceWorkflowRunsState, type WorkflowRunsState } from "@spark/shared/forge-protocol-v4";
import type { DynamicWorkflowIntrospectableJournal } from "./dynamic-workflow-run-journal.js";
import {
  readRunModelBindings,
  readRunScriptPath,
  readRunSubagentModel,
} from "./dynamic-workflow-run-launch-anchor.js";
import {
  artifactsOf,
  journalRunSummary,
  registryRunSummary,
  runConcurrencyField,
  runScriptPathField,
  runModelBindingsField,
  runSubagentModelField,
  terminalErrorField,
  terminalResultField,
  toLogTailEntry,
  TERMINAL_RUN_STATUSES,
  type RunRegistryEntry,
} from "./dynamic-workflow-run-observation.js";
import {
  COLD_REPLAY_EVENT_READ,
  replayRunProgressFromEvents,
} from "./dynamic-workflow-run-replay.js";
import { runHolesOf } from "./dynamic-workflow-run-holes.js";
import { buildWorkflowRunRoster } from "./dynamic-workflow-run-roster.js";
import type { WorkflowEscalationRegistry } from "./workflow-escalation-registry.js";

/**
 * The `log()` tail length `getRunDetail` takes by default. The tail is a sample of narrative progress, not the full log - the full event
 * log has the paginated face of {@link DynamicWorkflowRunPort.listEvents}.
 */
const DEFAULT_LOG_TAIL_LIMIT = 20;

/** The service internal state the introspection read face reads: registry and park table are references to **the same instances**, not copies. */
interface DynamicWorkflowRunIntrospectionContext {
  /** The journal already narrowed by capability probing (the same object as `journal`, only typed wider). */
  introspection: DynamicWorkflowIntrospectableJournal;
  journal: JournalStorePort;
  parentSessionId: string;
  /** The service in-memory registry (in-flight + bounded terminal). */
  runs: ReadonlyMap<string, RunRegistryEntry>;
  /** The escalation Q&A park table, the sole projection source of the pendingQuestions slice. */
  escalations: WorkflowEscalationRegistry;
  /**
   * This process default concurrency (the service own implementation). The detail face uses it to judge when a run bound is not worth mentioning
   * ({@link runConcurrencyField}). A function, not a number: the introspection members are built once at service construction, while the default value
   * is a per-read fact.
   */
  defaultConcurrency: () => number;
}

/** Build the two members `listRuns` / `getRunDetail`, spread by the service into the returned port object. */
export function createRunIntrospectionMethods(
  ctx: DynamicWorkflowRunIntrospectionContext,
): Required<Pick<DynamicWorkflowRunPort, "listRuns" | "getRunDetail">> {
  const { introspection, journal, parentSessionId, runs, escalations, defaultConcurrency } = ctx;
  return {
    /**
     * Enumerate runs by project: journal rows + this-session registry. **Read-only** - `possiblyInterrupted` is
     * a read-face annotation and never rewrites the journal (collecting the corpse of a run in flight for a sibling session = marking a live run dead;
     * the execution right of orphan convergence belongs only to the owning-session construction moment, see file-header invariant 4).
     */
    async listRuns(query: DynamicWorkflowRunListQuery): Promise<DynamicWorkflowRunListResult> {
      const limit = Math.max(0, query.limit);
      // One extra row is fetched **only to judge truncated**; it does not enter the result page. The criterion must never be `length === limit`:
      // when the count happens to equal the limit that would false-report, and a false report sends the model chasing a page of history that does not exist. The same convention was
      // already used once on the v4-gateway event pagination (hasMore).
      const rows = introspection.listRuns({
        cwd: query.cwd,
        limit: limit + 1,
        ...(query.statuses === undefined ? {} : { statuses: query.statuses }),
      });
      const journalItems = rows.map((row) => ({
        ...journalRunSummary(row, runs.get(row.runId), parentSessionId),
        spentTokens: row.spentTokens,
      }));

      // The registry complement: in the few microtasks after submit returned but before the engine createRun, the journal
      // no trace at all. Without this branch, a run the model just started would vanish wholesale from its own project list.
      const listed = new Set(rows.map((row) => row.runId));
      const gapItems: DynamicWorkflowRunListItem[] = [];
      for (const [runId, entry] of runs) {
        if (listed.has(runId) || entry.cwd !== query.cwd) continue;
        // A row that exists but was not selected by this query was excluded by limit / statuses - the complement never
        // fishes it back (that would silently disable an explicitly passed filter).
        if (journal.getRun(runId) !== undefined) continue;
        const summary = registryRunSummary(runId, entry);
        if (query.statuses !== undefined && !query.statuses.includes(summary.status)) continue;
        // Usage: the row has not landed yet, but an amendment run start point was fixed at the submit moment (see RunRegistryEntry.inheritedTokens).
        // A fresh run has no start point -> 0, as before.
        gapItems.push({ ...summary, spentTokens: entry.inheritedTokens ?? 0 });
      }

      // A run in the gap is necessarily the most recently submitted (only a few microtasks before the journal row lands), so it sorts
      // before the time_updated-desc journal rows by submission time, newest first; limit bounds the whole page.
      gapItems.sort((left, right) => right.createdAt - left.createdAt);
      const merged = [...gapItems, ...journalItems];
      const truncated = merged.length > limit;
      return {
        runs: truncated ? merged.slice(0, limit) : merged,
        // Present only when true: `false` would be a noise field every page has to carry.
        ...(truncated ? { truncated: true } : {}),
      };
    },

    /** Single-run detail: dwf_run row + node counts + actors + log tail + in-memory terminal artifacts. */
    async getRunDetail(runId: string): Promise<DynamicWorkflowRunDetail | undefined> {
      const row = introspection.getRunRow(runId);
      const entry = runs.get(runId);
      if (row === undefined) {
        // Neither present -> truly unknown (the tool layer normalizes to run_not_found). Registry only -> exactly
        // the gap above: the run truly exists, and reporting not_found would be a lie.
        if (entry === undefined) return undefined;
        const gapSummary = registryRunSummary(runId, entry);
        // The gap shape of the situation section: not one event or node row yet, so the phase table is absent, the roster empty,
        // health all zeros. The only content is `pendingQuestionsKnown` - the entry is right in this-session hands,
        // so the park table can of course be consulted (and this very moment is **most likely** to have a parked question; see the pendingQuestions comment below).
        const gapRoster = buildWorkflowRunRoster({
          run: undefined,
          events: [],
          nodes: [],
          actors: [],
          status: gapSummary.status,
          pendingQuestions: escalations.pendingFor(runId),
          now: Date.now(),
        });
        return {
          ...gapSummary,
          // The gap copy of the concurrency cap (see RunRegistryEntry.maxConcurrency): the row has not landed, but this value was
          // fixed at the submit moment, and the detail face has no reason to play ignorant for these few microtasks.
          ...runConcurrencyField(entry.maxConcurrency, defaultConcurrency()),
          // The gap copy of the sub-agent model, same argument (see RunRegistryEntry.subagentModel).
          ...runSubagentModelField(entry.subagentModel),
          // The gap copy of the script-named models, same argument.
          ...runModelBindingsField(entry.modelBindings),
          // The gap copy of the script file, same argument (see RunRegistryEntry.scriptPath).
          ...runScriptPathField(entry.scriptPath),
          // Counts honestly stay 0 with no authoritative source yet; the usage start point, however, is known (an amendment run inherits the predecessor
          // cumulative value, see RunRegistryEntry.inheritedTokens), and reporting 0 would say "this lineage spent nothing".
          usage: {
            spentTokens: entry.inheritedTokens ?? 0,
            nodesObserved: 0,
            nodesRunning: 0,
            nodesCompleted: 0,
            nodesFailed: 0,
          },
          actors: [],
          logTail: [],
          ...gapRoster,
          ...terminalResultField(gapSummary.status, entry),
          ...terminalErrorField(gapSummary.status, entry),
          // This gap branch is exactly the moment "the run is in flight and the journal row has not landed", which is when a question is **most likely**
          // to be parked - missing it would make the blocked actor of a just-started run invisible to the model.
          ...pendingQuestionsField(escalations, runId),
          // Holes and parked questions share the same argument: in the gap the entry is in hand and the engine park table can be consulted; zero entries means the field is absent wholesale.
          ...holesField(runHolesOf(runId, entry, journal)),
          // Artifacts: in this gap branch the dwf_run row has not landed,
          // but **node rows may already have** - the engine can putNode an artifact
          // row immediately after createRun. So take one read here as usual instead of assuming empty: a run that just declared its board and got its detail queried
          // must not look like it produced nothing on the model side. When parts are missing, artifactsOf lets the whole field be absent.
          ...artifactsOf(runId, journal),
        };
      }

      const summary = journalRunSummary(row, entry, parentSessionId);
      const counts = introspection.countNodesByStatus(runId);
      // Events are **read exactly once**: the same sequence
      // is first reduced through the cold-replay minting chain into the run-panel state, then fed together with node rows / actor rows into the situation section.
      // Reading once on each side is paying twice for the same data, and this query is exactly the most expensive stretch on a long run.
      // report items are read only up to the projection bound (the same read as cold replay, see dynamic-workflow-run-replay.ts).
      const stored = journal.listEvents(runId, COLD_REPLAY_EVENT_READ);
      // actor rows are read once, without persona (a whole system prompt is a naturally unbounded field with no reader here).
      const actorRows = journal.listActors(runId, { withPersona: false });
      const pendingQuestions = pendingQuestionsOf(escalations, runId, summary.status, entry);
      return {
        ...summary,
        // The persisted cap (`dwf_run.caps_max_concurrency`), present only when unequal to the default concurrency. Deliberately kept out of
        // journalRunSummary - that is the common section of a list row, and a rarely-set field should not widen every row.
        ...runConcurrencyField(row.caps.maxConcurrency, defaultConcurrency()),
        // This run sub-agent model, present only when set. It is not a dwf_run column (user ruling: no migration) -
        // the authority is the `run-launched` event. Same rule as the snapshot: read the entry when one exists (all three entry-building paths land the value),
        // and only a cold row scans the event head once. Deliberately kept out of journalRunSummary like the concurrency cap: a rarely-set
        // field should not widen every row of the list.
        ...runSubagentModelField(
          entry === undefined ? readRunSubagentModel(journal, runId) : entry.subagentModel,
        ),
        // This run script file, present only when recorded. Same rule as the sub-agent model, line for line: the authority is the `run-launched`
        // event (dwf_run has no such column), read the entry when one exists, and only a cold row scans the event head once; likewise deliberately
        // kept out of journalRunSummary - a list row should not widen for a field only AmendWorkflow can use.
        ...runModelBindingsField(
          entry === undefined ? readRunModelBindings(journal, runId) : entry.modelBindings,
        ),
        ...runScriptPathField(
          entry === undefined ? readRunScriptPath(journal, runId) : entry.scriptPath,
        ),
        usage: {
          // Reads dwf_run.spent_tokens directly: the sole authority on run-level token usage.
          spentTokens: row.spentTokens,
          // The sum of persisted node rows, **not** a "total step count": a dynamic workflow has no static total,
          // and queued exists only in the event phase and never persists.
          nodesObserved: counts.running + counts.completed + counts.failed,
          nodesRunning: counts.running,
          nodesCompleted: counts.completed,
          nodesFailed: counts.failed,
        },
        actors: actorRows.map((actor) => ({
          siteId: actor.siteId,
          ordinal: actor.ordinal,
          // persona deliberately absent: a whole system prompt is the naturally unbounded kind of field on the port.
          ...(actor.name === undefined ? {} : { name: actor.name }),
        })),
        logTail: introspection
          .listRecentLogEvents(runId, DEFAULT_LOG_TAIL_LIMIT)
          .map(toLogTailEntry),
        ...buildWorkflowRunRoster({
          run: reduceRunState(row, stored, defaultConcurrency()),
          events: stored,
          // The roster reads only kind / status / stats / coordinates: no results, no report rows.
          nodes: journal.listNodes(runId, { kinds: NON_REPORT_NODE_KINDS, withResult: false }),
          actors: actorRows,
          status: summary.status,
          ...(pendingQuestions === undefined ? {} : { pendingQuestions }),
          now: Date.now(),
        }),
        ...terminalResultField(summary.status, entry, row),
        ...terminalErrorField(summary.status, entry, row),
        ...(pendingQuestions === undefined || pendingQuestions.length === 0
          ? {}
          : { pendingQuestions }),
        // Holes (docs/execution-engine.md "The run snapshot"): same source and same projection as the snapshot - this is the only discovery face
        // on the model side after a hole notification is lost. A cold-row fact table is rebuilt from the row script (only when a hole arrival truly happened).
        ...holesField(runHolesOf(runId, entry, journal, row.scriptText)),
        // The artifact section: attached in any state, failed / cancelled included
        // - a run that died at step 12 still delivered the picture it produced earlier. It walks **the same** artifactsOf as `listArtifacts` and the terminal
        // snapshot, so all three give the same list (three separately merged copies would sooner or later diverge on
        // "does a failed row count as a version"). When parts are missing the whole field is absent.
        ...artifactsOf(runId, journal),
      };
    },
  };
}

/**
 * The pendingQuestions slice of `getRunDetail`.
 *
 * **The same projection source** as the `getTask` snapshot (the in-memory escalation park table), deliberately not a journal replay: the journal has
 * raised / resolved event kinds, but "who is still owed an answer right now" is an in-process live fact - a replayed unpaired
 * raised would only lie after the process died (the parked deferred vanished with the process).
 *
 * Zero entries means the field is absent wholesale (no empty array, same rule as the snapshot): an empty array reads like "asked, all answered", while absence
 * reads as "nobody is waiting".
 */
function pendingQuestionsField(
  escalations: WorkflowEscalationRegistry,
  runId: string,
): Pick<DynamicWorkflowRunDetail, "pendingQuestions"> {
  const pendingQuestions = escalations.pendingFor(runId);
  return pendingQuestions.length === 0 ? {} : { pendingQuestions };
}

/** Zero entries means the whole field is absent (same rule as pendingQuestions). */
function holesField(
  holes: readonly DynamicWorkflowRunHole[],
): Pick<DynamicWorkflowRunDetail, "holes"> {
  return holes.length === 0 ? {} : { holes };
}

/**
 * Whether this read **can** answer "is a question waiting for an answer", and the answer itself
 * （`health.pendingQuestionsKnown`）。
 *
 * `undefined` = cannot tell, not "none". The park table lives in **this-process memory** (see the argument on {@link pendingQuestionsField}),
 * so only in two cases can this read tell the truth: the run is in this-session registry, or the run is terminal
 * - a terminal run by definition has nobody still listening. In every other case (a run in flight for a sibling session, the remains of a dead process)
 * an empty table looks exactly like "unknown", and the two mean different next steps for the model: one can keep waiting,
 * the other must ask by another route.
 */
function pendingQuestionsOf(
  escalations: WorkflowEscalationRegistry,
  runId: string,
  status: DynamicWorkflowRunLifecycleStatus,
  entry: RunRegistryEntry | undefined,
): readonly DynamicWorkflowRunPendingQuestion[] | undefined {
  const known = entry !== undefined || TERMINAL_RUN_STATUSES.has(status);
  return known ? escalations.pendingFor(runId) : undefined;
}

/**
 * journal events -> the run-panel reduction state. The `node-queued` task summaries and `node-progress` progress readings
 * live only on events, and the rules extracting them are already written once in the reducer - reuse that pass here instead of writing another parser on the read face
 * (two parsers would sooner or later diverge on "does a requeue clear the round").
 *
 * Events are read by the caller and handed in; `replayRunProgressFromEvents` is the cold-replay minting chain itself, so the
 * state reduced here is byte-identical to what the UI sees after a restart.
 */
function reduceRunState(
  row: Parameters<typeof replayRunProgressFromEvents>[0],
  stored: Parameters<typeof replayRunProgressFromEvents>[1],
  defaultConcurrency: number,
): WorkflowRunsState["runs"][number] | undefined {
  let state: WorkflowRunsState | undefined;
  for (const payload of replayRunProgressFromEvents(row, stored, defaultConcurrency)) {
    state = reduceWorkflowRunsState(state, payload) ?? state;
  }
  return state?.runs.find((run) => run.runId === row.runId);
}
