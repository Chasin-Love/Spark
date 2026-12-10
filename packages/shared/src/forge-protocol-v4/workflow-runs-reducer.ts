// ============================================================
// The pure reduction of workflowRuns: one dwf progress event -> the new workflowRuns state
// ============================================================
// Lives with workflow-runs.ts (the state schema), because they are two halves of the same vocabulary: the schema says "what the state looks like",
// and here says "how an event advances it one notch". The reduction must have a single implementation: if it grew in the bootstrap's v4 product-projection,
// while the TUI also needs the same state:
// it is extracted to hold the **single clock** principle (workflow-runs.ts): the projection and the TUI mirror are not allowed to each reduce a copy.
//
// This module is pure functions: no Date.now, no randomness, no I/O. The **impure parts** of the projection (the identity gate,
// the recordDynamicWorkflowRunProgress wiring, cold hydration classification, state.updated emission) stay in bootstrap.
//
// Dependency direction: contracts -> shared. So the input event type is **structurally defined** here and does not import contracts'
// DynamicWorkflowRunProgressPayload; the bootstrap side assigns contracts' bounded payload to
// WorkflowRunProgressEnvelope, and the assignment itself is the compile-time gate that the shapes on both sides do not drift.
//
// Three **structural** facts from the engine's Boundary C, worth knowing before reading the code, or a few places below will look like fallbacks:
//   1. Node phases are the events the engine actually emits: queued/dispatched/executing/waiting/repairing/nudged/settled.
//      `executing` / `waiting` are the driver's observations:
//      the model request was really sent out / waiting for a process-level slot or backoff; the two switch back and forth after dispatched.
//   2. The completion-hit short circuit of resume **sends node-settled directly**, without going through node-queued (for asks, releaseCachedAsk / tryImportedSettle
//      in scheduler.ts; for world-read, the replay and import hits in engine-world.ts).
//      The one for asks re-sends the birth facts (kind / actor / actorSeq / instructionsHead), world-read's does not,
//      and those in an earlier journal do not either: so node.kind and the actor ref may be omitted, which is not a missed fill.
//   3. Run-level usage (docs/dynamic-workflow/authoring.md): `usage-updated` directly carries the total tokens spent;
//      `nodesUsed` is counted by the first phase transition of `node-dispatched` (a replay of the same instance does not count twice),
//      and there is no upper bound to back-calculate from, nor is one needed.

import {
  WORKFLOW_RUNS_LIMITS,
  type WorkflowRunNode,
  type WorkflowRunPendingQuestion,
  type WorkflowRunReport,
  type WorkflowRunState,
  type WorkflowRunsState,
} from "./workflow-runs.js";

import { serializeWorkflowArtifact } from "./workflow-artifact.js";
import { actorsWithTranscriptSession } from "./workflow-runs-actor-session.js";
import { withDerivedWorkflowActorStatuses } from "./workflow-runs-actor-status.js";
import {
  countTaggedReport,
  upsertBoundedByArtifactId,
  workflowArtifactSummary,
} from "./workflow-runs-artifacts.js";
import {
  countUnlistedInstance,
  discountUnlistedInstance,
  evictForEntryBudget,
} from "./workflow-runs-caps.js";
import {
  absorbRefusedActor,
  absorbRefusedSettledNode,
  admitsNewEntry,
  seatWorkflowNode,
  withRoomForActor,
  type WorkflowRunEntryLimits,
} from "./workflow-runs-eviction.js";
import {
  reduceConcurrencyChanged,
  reduceRunCapsChanged,
  withoutCooldown,
} from "./workflow-runs-concurrency.js";
import {
  boundedActorName,
  boundedPhaseName,
  nonEmptyString,
  workflowActorEntry,
  workflowInstanceRef,
} from "./workflow-runs-entries.js";
import { canonicalWorkflowRun, workflowRunUnchanged } from "./workflow-runs-delta.js";
import { readRunIdField, readWorkflowRunStopReason } from "./workflow-runs-lineage.js";
import { carryNodeProgress, reduceNodeProgress } from "./workflow-runs-node-progress.js";
import { reduceHoleFilled, reduceHoleReached, withoutWaitingHoles } from "./workflow-runs-holes.js";
import { reducePhaseEntered, reduceRunLaunched } from "./workflow-runs-phases.js";
import { reduceRunStarted } from "./workflow-runs-started.js";
import { upsertBoundedByInstance, upsertBoundedByQid } from "./workflow-runs-tables.js";

/**
 * Node event -> phase. It does not use `eventType.slice("node-".length)` (the event name happens to be the phase name); an explicit table is used instead
 * so readers see at a glance all node events and which phase each lands on, and when events are added later it does not rely on luck with string slicing.
 */
const NODE_EVENT_PHASE: Readonly<Record<string, WorkflowRunNode["phase"]>> = {
  "node-queued": "queued",
  "node-dispatched": "dispatched",
  "node-executing": "executing",
  "node-waiting": "waiting",
  "node-repairing": "repairing",
  "node-nudged": "nudged",
  "node-settled": "settled",
};

/**
 * The **structured** input of one workflow run progress event. The fields have the same shape as contracts'
 * `DynamicWorkflowRunProgressPayload`, but here all are omittable: this module does no schema validation,
 * and treats incomplete input by "reduce as much as can be reduced" (runId / eventType absent makes the whole entry invalid).
 *
 * `actorSessionId` is a derived field that the run service hangs **outside** the payload
 * (see toProgressPayload in dynamic-workflow-run-launch.ts): the deterministically minted actor
 * session id. It is not an observable fact of the engine, but without it downstream could only remake a contract of its own.
 */
export interface WorkflowRunProgressEnvelope {
  runId?: string;
  toolCallId?: string;
  sequence?: number;
  eventType?: string;
  payload?: Record<string, unknown>;
  actorSessionId?: string;
}

/**
 * Reduce one progress event into the `workflowRuns` state key.
 *
 * Returning `null` means **no semantic change**: an invalid event (missing runId / eventType), or the same event replayed with
 * byte for byte identical content. The caller uses it to decide not to send `state.updated` / not to refresh the UI: the revision is thus raised only when there is
 * a real change (an idempotent replay does not raise the revision).
 *
 * `previous` absent is equivalent to the empty state `{ revision: 0, runs: [] }`. `limits` is an injection point left only for tests, and the default is
 * {@link WORKFLOW_RUNS_LIMITS} (in production there is no second set of bounds).
 */
export function reduceWorkflowRunsState(
  previous: WorkflowRunsState | undefined,
  envelope: WorkflowRunProgressEnvelope,
  limits: WorkflowRunEntryLimits = WORKFLOW_RUNS_LIMITS,
): WorkflowRunsState | null {
  const runId = envelope.runId;
  if (!runId || typeof envelope.eventType !== "string") return null;
  const sequence = typeof envelope.sequence === "number" ? envelope.sequence : 0;
  const payload = isPlainRecord(envelope.payload) ? envelope.payload : {};

  const prior: WorkflowRunsState = previous ?? { revision: 0, runs: [] };
  const existing = prior.runs.find((run) => run.runId === runId);
  const base: WorkflowRunState = existing ?? {
    runId,
    ...(envelope.toolCallId ? { toolCallId: envelope.toolCallId } : {}),
    status: "pending",
    usage: { spentTokens: 0, nodesUsed: 0 },
    actors: [],
    nodes: [],
    lastEventSequence: sequence,
  };

  // Canonical key order (workflow-runs-delta.ts): the reduction advances by `{...run, newKey: v}`, so newly appearing optional keys are tacked onto the tail in
  // **arrival order**, while the consumer side of key-level increments has no such history. Each side reorders once by schema order,
  // and only then does `JSON.stringify(apply(prior, diff(prior, next))) === JSON.stringify(next)` hold byte for byte.
  const next = canonicalWorkflowRun(
    applyWorkflowRunEvent(base, envelope.eventType, payload, {
      ...(envelope.actorSessionId === undefined ? {} : { actorSessionId: envelope.actorSessionId }),
      ...(envelope.toolCallId === undefined ? {} : { toolCallId: envelope.toolCallId }),
      // Monotonic: a late/replayed event does not pull the water mark back.
      sequence: Math.max(base.lastEventSequence, sequence),
      // The counters of rejected instances are **summed up** and have no identity to dedup by, so only events that raised the water mark count
      // (see workflow-runs-caps.ts). The water mark taken is the value from **before this event**.
      advancesWaterMark: sequence > base.lastEventSequence,
      limits,
    }),
  );

  // Idempotence: no semantic change produces no delta (replaying the same event does not raise the revision). The criterion is **structural** comparison rather than the whole run's
  // JSON.stringify: the latter would serialize the whole table on every event (exactly that O(N) bytes this change is meant to eliminate),
  // and would misjudge "different key order, same content" as a change. It shares one criterion with the diff's "did this key change".
  if (existing !== undefined && workflowRunUnchanged(existing, next)) return null;

  const runs = existing
    ? prior.runs.map((run) => (run.runId === runId ? next : run))
    : [...prior.runs, next];
  // The most recent ~8, evicting the oldest. The complete facts of a terminal run are still in the journal (the detail page can fetch them through the event log query).
  // These two **cross-run** bounds use real constants and do not go through the `limits` injection point: the latter is only to shrink a single run's tables,
  // while the run count and the entry budget have nothing to do with the rules being injected.
  const bounded =
    runs.length > WORKFLOW_RUNS_LIMITS.maxRuns
      ? runs.slice(runs.length - WORKFLOW_RUNS_LIMITS.maxRuns)
      : runs;
  // The entry budget closes one more gate after the count: 8 runs at full bound together come too close to the snapshot limit (workflow-runs-caps.ts).
  return { revision: prior.revision + 1, runs: evictForEntryBudget(bounded, runId) };
}

function applyWorkflowRunEvent(
  base: WorkflowRunState,
  eventType: string,
  payload: Record<string, unknown>,
  derived: {
    actorSessionId?: string;
    toolCallId?: string;
    sequence: number;
    advancesWaterMark: boolean;
    limits: WorkflowRunEntryLimits;
  },
): WorkflowRunState {
  const run: WorkflowRunState = {
    ...base,
    ...(derived.toolCallId && !base.toolCallId ? { toolCallId: derived.toolCallId } : {}),
    lastEventSequence: derived.sequence,
  };

  switch (eventType) {
    /**
     * run-started: back to running, usage zeroed, the settlement afterimage of the previous generation stripped, and this run's own concurrency bound recorded.
     * The rule is in the same-family workflow-runs-started.ts (the re-arming semantics of resume deserve a whole file head to tell).
     */
    case "run-started":
      return reduceRunStarted(run, payload);
    case "actor-created": {
      const ref = workflowInstanceRef(payload.actor);
      if (!ref) return run;
      // Birth phase (added 2026-09-09): `actor-created` is the actor's birth event, the stamp arrives only here,
      // and no later event can carry or rewrite it.
      const phaseName = boundedPhaseName(nonEmptyString(payload.phaseName));
      const { actorSessionId } = derived;
      const actor = workflowActorEntry(ref, payload.name, phaseName, actorSessionId, payload.model);
      // When the table is full, make room for this live newcomer (workflow-runs-eviction.ts); if room cannot be made, reject the new as before.
      // A replayed event neither makes room nor takes a seat (the latter tightens only on runs that **overflowed**, see admitsNewEntry).
      const seated = derived.advancesWaterMark ? withRoomForActor(run, ref, derived.limits) : run;
      const upserted = upsertBoundedByInstance(seated.actors, actor, derived.limits.maxActors, {
        admitNew: admitsNewEntry(run, derived.advancesWaterMark),
      });
      // A rejected subagent must also be countable: the run level has no actor counter, and its only trace is the cell of its own birth phase.
      const absorbed =
        upserted.truncated && derived.advancesWaterMark
          ? absorbRefusedActor(seated, phaseName, derived.limits)
          : seated;
      return withDerivedWorkflowActorStatuses({
        ...absorbed,
        actors: upserted.list,
        ...(upserted.truncated || seated.truncated ? { truncated: true } : {}),
      });
    }
    case "node-queued":
    case "node-dispatched":
    case "node-executing":
    case "node-waiting":
    case "node-repairing":
    case "node-nudged":
    case "node-settled": {
      const ref = workflowInstanceRef(payload.instance);
      if (!ref) return run;
      const phase = NODE_EVENT_PHASE[eventType]!;
      // There are two birth events (word for word the same criterion as in workflow-runs-caps.ts): `node-queued`, and the `node-settled { cached: true }`
      // sent directly on a replay hit. A run that **overflowed** recognizes only new keys brought by live birth events
      // (see admitsNewEntry): a replayed event, and an intermediate phase of an out-of-table instance, should not put it back in the table
      // : it has already been counted into nodesUnlisted, and listing it once more would be both listed and counted.
      const born =
        eventType === "node-queued" || (eventType === "node-settled" && payload.cached === true);
      const actorRef = workflowInstanceRef(payload.actor);
      // A `node-dispatched` carrying birth facts (the activation of docs/dynamic-workflow/presentation.md "Reduction"):
      // the engine at the moment of dispatch re-sends the same facts that this instance's `node-queued` and its subagent's `actor-created`
      // carried, so an out-of-table instance can return to the table, person and work together, **at the moment it is given work**.
      // Missing the actor ref means an old journal or a bare dispatch of world-read, handled as before.
      const dispatchActor =
        eventType === "node-dispatched" && actorRef !== null
          ? workflowActorEntry(
              actorRef,
              payload.actorName,
              boundedPhaseName(nonEmptyString(payload.actorPhaseName)),
              derived.actorSessionId,
              payload.actorModel,
            )
          : null;
      // The sole entry for the three things: making room, the rejection of B2, and activation (workflow-runs-eviction.ts).
      const seating = seatWorkflowNode(
        run,
        {
          eventType,
          ref,
          actorRef,
          actor: dispatchActor,
          born,
          advancesWaterMark: derived.advancesWaterMark,
        },
        derived.limits,
      );
      const seated = seating.run;
      const previousNode = seated.nodes.find(
        (node) => node.siteId === ref.siteId && node.ordinal === ref.ordinal,
      );
      const kind =
        payload.kind === "ask" || payload.kind === "world-read" ? payload.kind : previousNode?.kind;
      // Birth phase name: the engine stamps only on birth events: `node-queued`, and the
      // `node-settled { cached: true }` sent directly on a replay hit (that node has no queued, and it is the birth event). Other
      // `node-*` do not carry it and carry forward, the same precedent as kind / actorSiteId above.
      const phaseName =
        boundedPhaseName(nonEmptyString(payload.phaseName)) ?? previousNode?.phaseName;
      const node: WorkflowRunNode = {
        siteId: ref.siteId,
        ordinal: ref.ordinal,
        ...(kind === undefined ? {} : { kind }),
        phase,
        ...(payload.outcome === "ok" ||
        payload.outcome === "failed" ||
        payload.outcome === "cancelled"
          ? { outcome: payload.outcome }
          : {}),
        ...(payload.cached === true ? { cached: true } : {}),
        ...(actorRef
          ? { actorSiteId: actorRef.siteId, actorOrdinal: actorRef.ordinal }
          : previousNode?.actorSiteId !== undefined
            ? { actorSiteId: previousNode.actorSiteId, actorOrdinal: previousNode.actorOrdinal }
            : {}),
        ...(phaseName === undefined ? {} : { phaseName }),
        // Task summary and progress readings: node-queued takes the payload, other events carry forward, and the birth event clears the previous generation's counters.
        // The rule is in the same-family workflow-runs-node-progress.ts (which also tells why it must be carried explicitly).
        ...carryNodeProgress(eventType, payload, previousNode),
      };
      const upsertedNodes = upsertBoundedByInstance(seated.nodes, node, derived.limits.maxNodes, {
        admitNew: seating.admitNew,
      });
      // Step count: an instance counts one step on its **first** dispatch. When the same node-dispatched is replayed, previousNode is already in a phase after
      // dispatched, and it no longer counts: the reduction must be idempotent (the top level relies on structural comparison to judge "no change").
      // An instance rejected on hitting the bound has no previousNode to find, and counts as usual: the step count is a run-level fact, not constrained by display bounds.
      // And precisely because it cannot find previousNode, the phase dedup is ineffective for it: replaying that dispatched would push the step count
      // higher and higher (caught by a property test). So on a run that **overflowed** this count follows the same rule as nodesUnlisted,
      // recognizing only events that raised the water mark; below the bound every instance has its own row, phase dedup is enough, and not one byte need change.
      const firstDispatch =
        eventType === "node-dispatched" &&
        admitsNewEntry(run, derived.advancesWaterMark) &&
        (previousNode === undefined || previousNode.phase === "queued");
      // An instance returning to the table is first subtracted back from `nodesUnlisted`: if it were both listed and counted the step count would be one too many.
      const restored = seating.activated ? discountUnlistedInstance(seated.usage) : seated.usage;
      // The two counters of rejected instances (workflow-runs-caps.ts): `upsertedNodes.truncated` is exactly
      // "this instance could not get into the table": the run-level truncated bit is computed separately below, and the two cannot be mixed.
      const usage = countUnlistedInstance(
        firstDispatch ? { ...restored, nodesUsed: restored.nodesUsed + 1 } : restored,
        {
          rejected: upsertedNodes.truncated,
          advancesWaterMark: derived.advancesWaterMark,
          eventType,
          cached: payload.cached === true,
        },
      );
      // A rejected instance **settled at birth**: the run-level counts were recorded above, and here the cell of its birth phase is recorded, and by the orphan rule
      // the actor that cannot bring its own node along is taken off (workflow-runs-eviction.ts).
      const absorbed =
        upsertedNodes.truncated && derived.advancesWaterMark && born && phase === "settled"
          ? absorbRefusedSettledNode(seated, node, derived.limits)
          : seated;
      return withDerivedWorkflowActorStatuses({
        ...absorbed,
        // In which session the transcript is (workflow-runs-actor-session.ts): a cache-hit settlement and a dispatch each say it once.
        actors: actorsWithTranscriptSession(
          absorbed.actors,
          eventType,
          payload,
          actorRef,
          derived.actorSessionId,
        ),
        ...(usage === seated.usage ? {} : { usage }),
        nodes: upsertedNodes.list,
        ...(upsertedNodes.truncated || seated.truncated ? { truncated: true } : {}),
      });
    }
    /**
     * node-progress: a turn of an ask has been resolved (the driver sends one per resolved turn).
     *
     * **Not a lifecycle event**: it does not land a phase, count a step or touch actor state, and only writes three readings onto that node.
     * So it is deliberately not in the group of cases above, nor in the NODE_EVENT_PHASE table. The rule is in
     * workflow-runs-node-progress.ts。
     */
    case "node-progress": {
      const ref = workflowInstanceRef(payload.instance);
      if (!ref) return run;
      return reduceNodeProgress(run, ref, payload);
    }
    /**
     * report: a progressive product handed out by the script's `report(item)` (the data source of the detail page's Results area).
     *
     * It **deliberately does not touch `nodes[]`**: report has no node-queued/node-settled lifecycle, and counting it in would make
     * a workflow that reports diligently have an inflated step count (the compact card and the task list's `settled/observed` read exactly nodes),
     * and would also bring an instance with no ordering meaning into the state overlay. Likewise it does not touch actor state: it is not some
     * evidence that the actor is moving.
     */
    case "report": {
      const ref = workflowInstanceRef(payload.instance);
      if (!ref) return run;
      // The second argument of `report(item, artifactId)`: which preset dashboard this entry feeds. Absent means an ordinary report, and the counting branch below is not taken at all.
      const artifactId = nonEmptyString(payload.artifactId);
      const report: WorkflowRunReport = {
        siteId: ref.siteId,
        ordinal: ref.ordinal,
        preview: workflowReportPreview(payload.item),
        ...(artifactId === undefined ? {} : { artifactId }),
      };
      const existingReports = run.reports ?? [];
      // The dedup key of the count is **the same one** as the reports table: (siteId, ordinal). It must be judged **before** the upsert,
      // otherwise after the upsert every entry is "already present". See countTaggedReport below for why this judgment becomes inaccurate after hitting
      // the bound, and why inaccuracy in that direction is safe.
      const firstSighting = !existingReports.some(
        (item) => item.siteId === ref.siteId && item.ordinal === ref.ordinal,
      );
      // Upsert by (siteId, ordinal): on a script replay every report call is rerun (the engine silently skips the one already recorded
      // by the same key), so the same instance must land on the same row and not two. The semantics on hitting the bound are of the same family as
      // actors/nodes: reject new entries, update existing ones as usual, and the over-bound fact is still in the journal.
      const upserted = upsertBoundedByInstance(
        existingReports,
        report,
        WORKFLOW_RUNS_LIMITS.maxReports,
      );
      // A tagged entry **still goes into reports**: one channel has one set of bounds, and a tag is just one more destination, not a reroute.
      const counted =
        artifactId !== undefined && firstSighting
          ? countTaggedReport(run.artifacts, artifactId)
          : run.artifacts;
      return {
        ...run,
        reports: upserted.list,
        ...(counted === undefined ? {} : { artifacts: counted }),
        ...(upserted.truncated || run.truncated ? { truncated: true } : {}),
      };
    }

    /**
     * artifact-published: the script published a version of a **user-facing** artifact through `artifact.*`, or
     * declared a preset dashboard. A successful content-member publish and a preset-member
     * declaration both go through this one; a cache hit does not re-send (same as report).
     *
     * Note on terms: the artifact here is output for the **user** to see. The "script top-level return value" behind `resultPreview`
     * is also called artifact inside the engine and is for the **model** to see: the two are unrelated. See workflow-artifacts.ts.
     *
     * Like report it **does not touch `nodes[]` and actor state**: the artifact site is not in any graph and has no node lifecycle
     * events (it does not even send node-settled, precisely to avoid growing an untracked
     * node in the side panel). It also does not count steps: delivering an artifact is not "one more step run".
     *
     * The dedup key is the **artifact id**, not the site instance: publishing the same id again is a **new version**, and a new version must overwrite the same card
     * rather than grow a second one. This is a different family from the three tables nodes/actors/reports that dedup by (siteId, ordinal):
     * two versions of the same id come from two different site instances, and deduping by instance would yield two cards.
     */
    case "artifact-published": {
      const summary = workflowArtifactSummary(payload.artifact);
      if (summary === undefined) return run;
      const upserted = upsertBoundedByArtifactId(
        run.artifacts ?? [],
        summary,
        WORKFLOW_RUNS_LIMITS.maxArtifacts,
      );
      return {
        ...run,
        artifacts: upserted.list,
        ...(upserted.truncated || run.truncated ? { truncated: true } : {}),
      };
    }

    /**
     * artifact-failed: a content artifact publish was rejected (file absent / out of bounds / over the limit / store absent).
     *
     * **Deliberately changes no state.** A failed publish claims no id, no kind, and no version number
     * (only completed rows claim these, otherwise the live path would claim what the resume path cannot, two sets of books).
     * So there is nothing to upsert here: putting up a "failure card" for an artifact that never existed would let the user see a deliverable
     * that does not exist, while the script has very likely caught it, had a subagent write it again, and published successfully.
     *
     * The reader of this event is the **event log** (the detail page's audit surface reads by journal paging, not through this reduction). Here
     * the case is listed explicitly rather than falling to default, so that "change no state" is a **visible ruling**,
     * not a forgotten branch.
     */
    case "artifact-failed":
      return run;
    case "usage-updated": {
      // The event directly carries the total spent (the engine wrote dwf_run.spent_tokens one line before emitting); absent means keep the known value.
      if (typeof payload.spentTokens !== "number") return run;
      return { ...run, usage: { ...run.usage, spentTokens: payload.spentTokens } };
    }
    /**
     * escalation: an actor escalates a blocking question to the main agent, and stops inside its own ask waiting for the answer.
     *
     * Like report it **does not touch `nodes[]` and actor state**: an escalation has no node lifecycle and does not count steps
     * (waiting is not workload, the same doctrine as the report exemption). Nor should it flip the asking actor to idle:
     * that actor's ask is still dispatched, the state is still derived from node phases as before, and not a word is changed here.
     *
     * The dedup key is `qid` rather than the site instance: an escalation has no site identity. Upsert (rather than push) makes a replay naturally idempotent:
     * the same raised event arriving once more gives a byte for byte identical table, and the top-level JSON comparison then returns null.
     */
    case "escalation-raised": {
      const qid = nonEmptyString(payload.qid);
      const question = nonEmptyString(payload.question);
      // qid is the identity and question is the whole reason this record exists; missing either means there is nothing to show, and only the water mark is raised.
      if (qid === undefined || question === undefined) return run;
      // An unreadable actor ref does **not** discard the whole entry: the identity is qid, and actor is only an attribute. Hiding a question
      // because of an incomplete ref would destroy exactly the one fallback value, "a stuck question must be visible" (the render side has a fallback label too).
      const actorRef = workflowInstanceRef(payload.actor);
      const actorName = boundedActorName(nonEmptyString(payload.actorName));
      const context = nonEmptyString(payload.context);
      // The asking time can only be carried by the event: this module has no clock (the purity convention at the file head). It is required on the event side, but events
      // from replaying an old journal may lack it: when absent the whole field is not stored, and the render side accordingly shows no wait duration.
      const askedAt =
        typeof payload.askedAt === "number" && Number.isFinite(payload.askedAt)
          ? payload.askedAt
          : undefined;
      const pending: WorkflowRunPendingQuestion = {
        qid,
        ...(actorRef ? { actorSiteId: actorRef.siteId, actorOrdinal: actorRef.ordinal } : {}),
        ...(actorName === undefined ? {} : { actorName }),
        question: boundedQuestionText(question),
        ...(context === undefined ? {} : { context: boundedQuestionText(context) }),
        ...(askedAt === undefined ? {} : { askedAt }),
      };
      const upserted = upsertBoundedByQid(
        run.pendingQuestions ?? [],
        pending,
        WORKFLOW_RUNS_LIMITS.maxPendingQuestions,
      );
      return {
        ...run,
        pendingQuestions: upserted.list,
        ...(upserted.truncated || run.truncated ? { truncated: true } : {}),
      };
    }

    /**
     * The main agent answered: that actor's turn continues in place, and the question is no longer owed.
     *
     * The answer itself is **not stored in the projection**: it lives as the tool result of `escalate` in the actor turn's transcript (on a cache hit
     * the whole turn replays byte for byte), and here it only needs to cross the question off the "awaiting answer" table. The event log row still carries the original answer text,
     * which is the audit surface, and a different thing from the live fact "who is still owed now".
     */
    case "escalation-resolved": {
      const qid = nonEmptyString(payload.qid);
      if (qid === undefined) return run;
      return withoutPendingQuestions(run, (pending) => pending.qid !== qid);
    }

    /**
     * concurrency-changed: the process-level governor adjusted the cap of the provider key this run is on. Does not touch `nodes[]` and actor state:
     * the cap is a gate, and is not any node's business. The rule is in workflow-runs-concurrency.ts.
     */
    case "concurrency-changed":
      return reduceConcurrencyChanged(run, payload);

    /**
     * run-caps-changed: the run's own concurrency bound was changed **while in flight** (a revision that changes only `max_concurrency`
     * takes effect in place, without stopping this run or starting another; docs/dynamic-workflow/concurrency.md). The payload has the same shape as
     * `run-started`, and the rule is the same one, so it lives with it in workflow-runs-concurrency.ts.
     * Likewise does not touch `nodes[]` and actor state: the bound is a gate, and is not any node's business.
     */
    case "run-caps-changed":
      return reduceRunCapsChanged(run, payload);

    /** phase-entered / run-launched: the phase reduction is in the same-family workflow-runs-phases.ts (the latter only carries the declared phase table). */
    case "phase-entered":
      return reducePhaseEntered(run, payload);
    case "run-launched":
      return reduceRunLaunched(run, payload);

    /**
     * hole-reached / hole-filled: parking and filling of blanks (docs/dynamic-workflow/presentation.md "Holes on the
     * timeline"). Does not touch nodes / actors: a blank has no node row; the rule is in the same-family workflow-runs-holes.ts.
     */
    case "hole-reached":
      return reduceHoleReached(run, payload);
    case "hole-filled":
      return reduceHoleFilled(run, payload);

    case "run-settled": {
      const status = payload.status;
      const error = isPlainRecord(payload.error) ? payload.error : undefined;
      const message = typeof error?.message === "string" ? error.message : undefined;
      // A terminal state clears parked questions: the truth is the in-process parked deferred, and a terminal run by definition has nobody listening
      // (cancel already had cancelAsk reject them; if the process dies the whole registry disappears with it, and the `resolved` event
      // will never come). Keeping them would make the sidebar show a question that can never be answered: worse than not showing it, because
      // it reads as "someone is still waiting". Clearing happens on **all** terminal states, including completed: a completed run
      // that still hangs a pending is likewise only an afterimage that will never have a follow-up.
      // A cooldown is "until when new dispatches are frozen", and a terminal run dispatches nothing any more: keeping it would only make the status header show a countdown
      // with no object. cap / ceiling are left: they are historical facts about the concurrency this run ran under.
      // Parked blanks share the fate of parked questions: the truth is the in-process deferred, and a terminal run has nobody waiting for a fill; filled ones are kept.
      const cleared = withoutWaitingHoles(
        withoutCooldown(withoutPendingQuestions(run, () => false)),
      );
      // The boundary between waiting / completed in the actor three states depends on whether the run is terminal, so on a terminal state it must be derived again:
      // an actor that was created but never asked goes from "waiting" to "completed" at the moment the run ends.
      // The three terminal words; `stopReason` is carried only on stopped,
      // and the successor pointer arrives only with superseded (the card draws a link "superseded by run X" from it).
      const carriedStopReason =
        status === "stopped" ? readWorkflowRunStopReason(payload.stopReason) : undefined;
      const supersededBy =
        carriedStopReason === "superseded" ? readRunIdField(payload.supersededBy) : undefined;
      // In earlier journals the status of `run-settled` was
      // the old words cancelled / failed. Here words outside the closed set were originally "all ignored", so a cold replay left a run that had long stopped
      // at running: the card lit, Cancel clickable and the backend with nothing to cancel. Once a settlement event arrives the run must never be alive again:
      // an unrecognized word lands in the terminal state as errored (not resumable, Resume not lit), the text is kept, and when absent it says which word it was.
      // The CLI side's cold replay has been changed to mint the settlement per row (dynamic-workflow-run-replay.ts), and this is the second gate on the wire.
      const terminal = status === "completed" || status === "errored" || status === "stopped";
      const settledMessage = terminal
        ? message
        : (message ?? `run settled with an unrecognized status: ${String(status)}`);
      return withDerivedWorkflowActorStatuses({
        ...cleared,
        status: terminal ? status : "errored",
        ...(carriedStopReason === undefined ? {} : { stopReason: carriedStopReason }),
        ...(supersededBy === undefined ? {} : { supersededBy }),
        ...(settledMessage === undefined
          ? {}
          : { error: settledMessage.slice(0, WORKFLOW_RUNS_LIMITS.maxErrorLength) }),
        // Resumability is ruled on the payload by the CLI (the same predicate as the resume gate), and here it is only carried; present only when true.
        ...(payload.resumable === true ? { resumable: true as const } : {}),
      });
    }
    // log / compaction are not steps and have no site id, so only the water mark is raised (they go only into the event log, not the graph).
    default:
      return run;
  }
}

/**
 * Keep parked questions by a predicate, and **when none remain take the whole key off** (rather than leaving an empty array).
 *
 * "Zero entries -> key absent" is this field's protocol convention (see the schema comment), and the sidebar accordingly does not render the whole area. It is also the
 * pivot of idempotence: resolving a qid no longer in the table gives a byte for byte identical run object, and the top-level JSON comparison
 * then returns null: no revision raised, no UI refresh.
 */
function withoutPendingQuestions(
  run: WorkflowRunState,
  keep: (pending: WorkflowRunPendingQuestion) => boolean,
): WorkflowRunState {
  const current = run.pendingQuestions;
  if (current === undefined) return run;
  const remaining = current.filter(keep);
  if (remaining.length === current.length) return run;
  if (remaining.length > 0) return { ...run, pendingQuestions: remaining };
  const { pendingQuestions: _emptied, ...withoutKey } = run;
  return withoutKey;
}

/** The display upper bound for questions/supplementary notes. The ellipsis makes truncation visible, the same idiom as the report preview. */
function boundedQuestionText(text: string): string {
  const limit = WORKFLOW_RUNS_LIMITS.maxQuestionLength;
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/**
 * The display preview of one report entry.
 *
 * The serialization rule is **from the same source** as the run artifact return projection (`serializeWorkflowArtifact`: a string as is, others pretty
 * JSON; originally living in contracts, moved into this package together with this reduction, with contracts re-exporting), because the same value would
 * appear both in the completion notification's `<reports>` and in the detail page's Results area, and the two looking different is a bug. It is computed on the
 * reduction side rather than the renderer: the preview is a **bounded** field on the protocol wire, and copying the serialization contract into the UI layer would one
 * day drift from the text in the notification/TaskOutput.
 */
function workflowReportPreview(item: unknown): string {
  // The payload has already passed boundDynamicWorkflowRunEventPayload (string 2048 / depth 6 / 32 keys), so here
  // it can only exceed the bound because "an object with many keys becomes longer when expanded into pretty JSON". The ellipsis makes truncation visible in the UI,
  // so there is no need to add another protocol field to every entry (the run-level truncated says "some entries did not get in", a different matter).
  const text = serializeWorkflowArtifact(item) ?? "";
  const limit = WORKFLOW_RUNS_LIMITS.maxReportPreviewLength;
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
