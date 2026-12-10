// ============================================================
// Making room when the table is full: who may give way, when to take a seat, and how what was made room for stays countable
// ============================================================
// lives outside the main reducer file, for the same reason as workflow-runs-caps.ts / -concurrency.ts / -phases.ts / -started.ts
// (the max-lines gate of the main file), and under the same discipline: pure functions, no clock, no I/O. The addition and subtraction of the cell table
// is in the same-family workflow-runs-unlisted.ts.
//
// Why make room. The old semantics on hitting the bound was **reject the new**, while the read surface draws "which subagents are running right now": so a wide
// fan-out run, after passing 1024, could get not one new subagent in, and the run card and site rosters stayed forever on the earliest
// batch, which had **already ended**, wiping out the very reason this feature exists. Making room turns that around: entries in a terminal state give way.
//
// Making room alone is not enough, and the incident of 2026-09-20 (5 x 2000 subagents, concurrency 13) is exactly about the other half: one phase
// within the first few seconds emits **all** actor-created and **all** node-queued, and the first 1024 still queued already fill both tables,
// without a single terminal state, so the following 976 were rejected, person and work both; the scheduler then dispatched FIFO, and starting from the 1025th
// every **running** subagent was not on the table. A subagent becomes important at the moment it **is given work**, not at the moment
// it is queued: so `node-dispatched` is also a chance to take a seat (the activation below).
//
// Priority inside the table from high to low, by what this subagent is doing **at this moment**: **running** (it has a node in dispatched /
// executing / waiting / repairing / nudged) > **idle** (not one running, and some still queued: it is
// waiting for a slot) > **completed** (all settled). Three invariants constrain who may give way, and each corresponds to a visible consequence:
//   1. A running entry never gives way: those running are exactly what is to be kept;
//   2. An actor never outlives its last **listed** node: the actor's three states derive from the nodes under its name
//      (workflow-runs-actor-status.ts), and an actor with no node derives to waiting, which on the read surface is a
//      pending badge that never moves. So on leaving, the whole group goes (the actor + all its nodes), and a completed actor that cannot bring its own
//      node along simply does not go on the table (the orphan rule);
//   3. An entry that gave way is **still countable**: besides the two run-level counters (workflow-runs-caps.ts), a cell is also recorded by **birth phase**
//      (workflow-runs-unlisted.ts): the read surface draws by station.

import {
  WORKFLOW_RUNS_LIMITS,
  type WorkflowRunActor,
  type WorkflowRunNode,
  type WorkflowRunState,
} from "./workflow-runs.js";
import { addToUnlistedBucket, withUnlistedBuckets } from "./workflow-runs-unlisted.js";

/**
 * The three entry bounds the reducer uses. The default values in this package are {@link WORKFLOW_RUNS_LIMITS}; they are defined separately as an interface so that
 * tests can inject small bounds: 1024 entries takes over three thousand events to hit, while the rules here have nothing to do with the **size** of the bound.
 */
export interface WorkflowRunEntryLimits {
  readonly maxActors: number;
  readonly maxNodes: number;
  readonly maxPhases: number;
}

interface InstanceRef {
  siteId: string;
  ordinal: number;
}

/** A candidate victim: the two keys used for in-class ordering + its index in the table. */
interface Candidate {
  index: number;
  phaseName: string | undefined;
  failed: boolean;
}

/** A **non-live group**: an actor plus all its listed nodes (indices), and which class it belongs to. */
interface Group extends Candidate {
  nodeIndexes: number[];
  /** All nodes under its name are settled: this subagent's work is done. */
  finished: boolean;
  /** Not one running, yet some still queued: this subagent is waiting for a slot, and its work has not started. */
  idle: boolean;
  /** Not one listed node under its name: not yet asked, or its settlement is a cache hit from an old journal that carries no actor. */
  zeroNode: boolean;
}

/** The increment on its cell for a subagent that left (`phaseName` is its **birth** phase). */
interface EvictedAgent {
  phaseName: string | undefined;
  actors: number;
  actorsSettled?: number;
  actorsFailed?: number;
}

/** The seating result of a node event. */
export interface WorkflowNodeSeating {
  /** A run that has made room (possibly evicting some entries) and whose actor is in place. */
  run: WorkflowRunState;
  /** Can this instance enter the node table (false = reject the new as before, and the caller counts it as rejected). */
  admitNew: boolean;
  /** This time an **out-of-table** instance was put back into the node table (the caller reduces nodesUnlisted by 1 accordingly). */
  activated: boolean;
}

function sameInstance(left: InstanceRef, right: InstanceRef): boolean {
  return left.siteId === right.siteId && left.ordinal === right.ordinal;
}

function isFailed(node: WorkflowRunNode): boolean {
  return node.outcome === "failed" || node.outcome === "cancelled";
}

/**
 * Can this event put a **new key** into the table, and likewise, can it add a step to `nodesUsed`.
 *
 * **Tightened only for runs that have overflowed (`truncated`)**; `live` passes that tightened condition (a birth event that raised
 * the water mark, or the activation below). Below the bound everything is let through, word for word the same as before the room-making change.
 *
 * Why tighten: making room is the first thing that makes the table **shorter**, so a vacated seat may put back an instance already counted in
 * `nodesUnlisted` (a replayed event, or an intermediate phase that arrived after `queued` was rejected), and that instance
 * would be both listed and counted, so the total lies.
 *
 * Why not extend it to all runs: the reducer **applies as usual** events below the water mark (it only refuses to pull the mark back), and
 * the CLI's cold materialization feeds journal replay and online events into the same reducer. If an online event really opened a run first,
 * its whole journal prefix would be below the water mark: indiscriminate tightening would leave that run's card empty. Both of these holes presuppose
 * "a rejection or eviction happened before", which is `truncated`, so closing on it does not touch any path below the bound.
 */
export function admitsNewEntry(run: WorkflowRunState, live: boolean): boolean {
  return run.truncated !== true || live;
}

/**
 * When the actor table is full, make room for a **live newcomer**: evict one completed group. When the table is not full, the newcomer is in fact already in the table, or there is not
 * one completed group, return as is (the caller then upserts as usual, and hitting the bound is still reject the new).
 *
 * A birth can only push out a **completed** one: why should a still-queued newcomer push out another still-queued one: neither has started work,
 * and whichever is on the table it is the same record with no information. An idle group gives way only before an activation (work really started).
 */
export function withRoomForActor(
  run: WorkflowRunState,
  ref: InstanceRef,
  limits: WorkflowRunEntryLimits = WORKFLOW_RUNS_LIMITS,
): WorkflowRunState {
  if (run.actors.length < limits.maxActors) return run;
  if (run.actors.some((actor) => sameInstance(actor, ref))) return run;
  const victim = pickVictim(listedGroups(run).filter((group) => group.finished));
  return victim === undefined ? run : evictGroup(run, victim, limits);
}

/**
 * The seating of a node event: the sole entry for three things: making room, the rejection of B2, and the dispatch carrying birth facts (activation).
 *
 * The main reducer file thus only needs to hand the event over as is, without judging "should this one be seated" itself: that criterion has three branches,
 * and each branch has a reason that exists only after an overflow.
 */
export function seatWorkflowNode(
  run: WorkflowRunState,
  seat: {
    eventType: string;
    ref: InstanceRef;
    actorRef: InstanceRef | null;
    /** Present only on a `node-dispatched` carrying birth facts: the actor entry minted from those facts. */
    actor: WorkflowRunActor | null;
    /** This event is the birth event of this instance (`node-queued`, or a `node-settled` that is a cache hit). */
    born: boolean;
    advancesWaterMark: boolean;
  },
  limits: WorkflowRunEntryLimits = WORKFLOW_RUNS_LIMITS,
): WorkflowNodeSeating {
  const byBirth = admitsNewEntry(run, seat.born && seat.advancesWaterMark);
  if (!seat.advancesWaterMark) return { run, admitNew: byBirth, activated: false };
  // A replayed event neither makes room nor takes a seat: both branches below presuppose "has raised the water mark".
  if (seat.eventType === "node-dispatched" && seat.actor !== null && run.truncated === true) {
    return activateInstance(run, seat.ref, seat.actor, limits);
  }
  // B2: in a run that has overflowed, a **birth** whose owner is not recognized should not even occupy a seat: it cannot draw a badge (the pill filters by
  // run.actors), and the work dispatched later needs that seat. Both births count: `node-queued`, and a cache settlement
  // that re-sent the birth facts. Letting the latter in would even **deadlock**: a node naming an actor is not a stray node, and groups are built by
  // listed actor, so it is no kind of victim and can never be evicted. Stray nodes (world-read) are not in this.
  if (
    seat.born &&
    run.truncated === true &&
    seat.actorRef !== null &&
    !run.actors.some((actor) => sameInstance(actor, seat.actorRef!))
  ) {
    return { run, admitNew: false, activated: false };
  }
  // A cache hit settled at birth never makes room (it never ran, and has no in-progress state to show); making room is only for live newcomers.
  if (seat.eventType !== "node-queued") return { run, admitNew: byBirth, activated: false };
  return {
    run: withRoomForNode(run, seat.ref, seat.actorRef, limits),
    admitNew: byBirth,
    activated: false,
  };
}

/**
 * When the node table is full, make room for a **live newcomer**: first evict one settled stray node (world-read belongs to nobody's group,
 * and evicting it loses just one row), and if there is none evict one completed group. Likewise return as is when no room can be made.
 *
 * `owner` is the actor this new node belongs to. **Its own group is never a victim**: a subagent that did three asks in a row,
 * when the fourth hits a full table, has a first three groups that look "completed", and evicting them would take this subagent, which **is being given work**,
 * off the actor table: the new node stays in the table, pointing at an actor not on the table, and so it has not one badge.
 * A group that has just been given work is, by definition, not completed.
 */
function withRoomForNode(
  run: WorkflowRunState,
  ref: InstanceRef,
  owner: InstanceRef | null,
  limits: WorkflowRunEntryLimits,
): WorkflowRunState {
  if (run.nodes.length < limits.maxNodes) return run;
  if (run.nodes.some((node) => sameInstance(node, ref))) return run;
  const loose = pickVictim(looseSettledNodes(run));
  if (loose !== undefined) return evictSingleNode(run, loose, limits);
  const victim = pickVictim(spareGroups(run, owner).filter((group) => group.finished));
  return victim === undefined ? run : evictGroup(run, victim, limits);
}

/**
 * **Dispatch is seating.** A `node-dispatched` carrying birth facts (the same facts the engine re-sends at the moment of dispatch that
 * this instance's `node-queued` and its subagent's `actor-created` carried) puts an out-of-table instance back into the node table,
 * and when needed its subagent too into the actor table.
 *
 * The order of making room is "actor seat first, node seat after", and each of the two steps judges on its own: evicting a **group** for an actor seat also
 * frees at least one node row, while evicting a **zero-node** actor frees not a single row: so the second step still has to look at the table length again.
 * If room cannot be made, reject the whole entry (the eviction just made is voided with it, and what is returned is the run as it was), and **do not** just put the node in:
 * a node pointing at an actor outside the table is exactly the thing this rule is meant to eliminate.
 */
function activateInstance(
  run: WorkflowRunState,
  ref: InstanceRef,
  actor: WorkflowRunActor,
  limits: WorkflowRunEntryLimits,
): WorkflowNodeSeating {
  const nodeListed = run.nodes.some((node) => sameInstance(node, ref));
  const actorListed = run.actors.some((listed) => sameInstance(listed, actor));
  if (nodeListed && actorListed) return { run, admitNew: true, activated: false };
  let next = run;
  if (!actorListed && next.actors.length >= limits.maxActors) {
    const victim = pickGroupVictim(next, null, true);
    if (victim === undefined) return { run, admitNew: false, activated: false };
    next = evictGroup(next, victim, limits);
  }
  if (!nodeListed && next.nodes.length >= limits.maxNodes) {
    // Order of precedence: the oldest settled node under its own name > a settled stray node > someone else's group. Dropping its own history first
    // is because dropping it loses just one row and the actor is still on the table (the badge does not move): a subagent hands over its own
    // before taking someone else's row. Without this, a subagent doing k asks in a row would be kept out of the table by the work **it itself** has already finished:
    // those are neither evictable groups (its own group is not a victim) nor free of occupying a seat.
    const own = ownSettledNodes(next, actor)[0];
    if (own !== undefined) next = evictSingleNode(next, own, limits);
    else {
      const loose = pickVictim(looseSettledNodes(next));
      if (loose !== undefined) next = evictSingleNode(next, loose, limits);
      else {
        // A zero-node actor cannot help here (what it frees is an actor seat, not a node seat), so it is not allowed to be a victim.
        const victim = pickGroupVictim(next, actor, false);
        if (victim === undefined) return { run, admitNew: false, activated: false };
        next = evictGroup(next, victim, limits);
      }
    }
  }
  if (!actorListed) {
    // A subagent that returns to the table is subtracted back from its cell (workflow-runs-unlisted.ts): it is no longer one of those outside the table.
    next = withUnlistedBuckets(
      { ...next, actors: [...next.actors, actor] },
      addToUnlistedBucket(next.unlistedByPhase, actor.phaseName, { actors: -1 }, limits.maxPhases),
    );
  }
  return { run: next, admitNew: true, activated: !nodeListed };
}

/**
 * A **rejected** `actor-created`: the run level has no actor counter, so its only trace is its own cell.
 * This cell can then be added to and subtracted from: it says "the number of subagents not on the table at this moment", not a historical accumulation.
 */
export function absorbRefusedActor(
  run: WorkflowRunState,
  phaseName: string | undefined,
  limits: WorkflowRunEntryLimits = WORKFLOW_RUNS_LIMITS,
): WorkflowRunState {
  return withUnlistedBuckets(
    run,
    addToUnlistedBucket(run.unlistedByPhase, phaseName, { actors: 1 }, limits.maxPhases),
  );
}

/**
 * A node **settled at birth** rejected out of the table (a cache-hit `node-settled`, which is itself the birth event):
 * is recorded on the cell of its birth phase, and by the orphan rule the actor that has not one listed node is taken off together with it.
 *
 * When the actor was not on the table to begin with, **only** the node cell is recorded: that subagent was already counted as `actors` on **its own** birth
 * phase, and the node's phase stamp is not necessarily the same one; moreover a subagent with two cache hits would be recorded "ended" twice.
 * An attribution that cannot be recorded accurately is better not recorded: it is still an unlisted subagent, and the read surface counts it as pending until it is back on the table.
 * The two run-level counters are not added here: that is the job of `countUnlistedInstance`, and adding in two places would double.
 */
export function absorbRefusedSettledNode(
  run: WorkflowRunState,
  node: WorkflowRunNode,
  limits: WorkflowRunEntryLimits = WORKFLOW_RUNS_LIMITS,
): WorkflowRunState {
  let buckets = addToUnlistedBucket(
    run.unlistedByPhase,
    node.phaseName,
    { settled: 1 },
    limits.maxPhases,
  );
  const owner =
    node.actorSiteId === undefined || node.actorOrdinal === undefined
      ? null
      : { siteId: node.actorSiteId, ordinal: node.actorOrdinal };
  const index = owner === null ? -1 : run.actors.findIndex((actor) => sameInstance(actor, owner));
  const actor = index < 0 ? undefined : run.actors[index]!;
  const orphan = actor !== undefined && !ownsListedNode(run, actor);
  if (orphan) {
    // An orphan is attributable and happens only once: this actor is on the table, and its birth phase is the one it carries itself.
    buckets = addToUnlistedBucket(
      buckets,
      actor.phaseName,
      { actors: 1, actorsSettled: 1, actorsFailed: isFailed(node) ? 1 : 0 },
      limits.maxPhases,
    );
  }
  return withUnlistedBuckets(
    orphan ? { ...run, actors: run.actors.filter((_, position) => position !== index) } : run,
    buckets,
  );
}

/**
 * The two tables of a new generation. **A run that has overflowed reopens from empty tables**: re-arming re-sends the whole script prefix, and only an empty table can
 * make every instance in this generation either listed or counted, exactly once. Keeping a table that has lacked entries would count on both ends: in the prefix
 * the instance that was evicted first went into `nodesUnlisted`, and on re-send fell back into the table.
 *
 * A run that never overflowed is kept as is (not even the reference is swapped): the history of an ordinary resume should not be wiped.
 */
export function workflowRunTablesForNewLife(run: WorkflowRunState): {
  actors: WorkflowRunActor[];
  nodes: WorkflowRunNode[];
} {
  if (run.truncated !== true) return { actors: run.actors, nodes: run.nodes };
  return { actors: [], nodes: [] };
}

/**
 * The group victim of one activation: completed group > idle group > zero-node actor. The group of `owner` is always excluded.
 *
 * `allowZeroNode` is passed as true **only** by the **actor seat** branch: a zero-node actor leaving frees only an actor seat,
 * and not one node row; using it to fill a node seat would make the caller think a seat was freed while that node still cannot get in.
 */
function pickGroupVictim(
  run: WorkflowRunState,
  owner: InstanceRef | null,
  allowZeroNode: boolean,
): Group | undefined {
  const groups = spareGroups(run, owner);
  return (
    pickVictim(groups.filter((group) => group.finished)) ??
    // Of idle groups take the one **last** in the table: under FIFO the last one built is the last to be dispatched work, and its seat is the least urgently needed.
    groups.filter((group) => group.idle).at(-1) ??
    // A zero-node actor likewise takes the last, and is the last tier: it has no node, no score, and no history in the table,
    // evicting it loses nothing the reader can see, and when it is next given work it comes back carrying the facts. Without this tier, a wide fan-out
    // after a resume would deadlock: reopening from an empty table, the prefix rebuilds 2000 actors, and their
    // first ask has not yet come back (a cache-hit settlement in an old journal carries no actor either), so a table full of zero-node actors
    // has nobody evictable, and from then on every dispatch is rejected.
    (allowZeroNode ? groups.filter((group) => group.zeroNode).at(-1) : undefined)
  );
}

function spareGroups(run: WorkflowRunState, owner: InstanceRef | null): Group[] {
  const groups = listedGroups(run);
  if (owner === null) return groups;
  return groups.filter((group) => !sameInstance(run.actors[group.index]!, owner));
}

/**
 * In-class ordering: those not failed go first (failure is the only settled fact readers still want back), then take the phase with
 * the most candidates (the bound is spent where entries crowd), and finally the first in the table. A pure function, so a cold replay evicts the same set.
 */
function pickVictim<T extends Candidate>(candidates: readonly T[]): T | undefined {
  if (candidates.length === 0) return undefined;
  const unfailed = candidates.filter((candidate) => !candidate.failed);
  const pool = unfailed.length > 0 ? unfailed : candidates;
  const crowd = new Map<string, number>();
  // A phase name cannot be an empty string (the schema's min(1)), so using the empty string as the key of the "no phase" cell cannot collide.
  for (const candidate of pool) {
    const key = candidate.phaseName ?? "";
    crowd.set(key, (crowd.get(key) ?? 0) + 1);
  }
  let best = pool[0]!;
  let bestCrowd = crowd.get(best.phaseName ?? "") ?? 0;
  for (const candidate of pool) {
    const size = crowd.get(candidate.phaseName ?? "") ?? 0;
    // Swap only when **strictly** more crowded, so on a tie what remains is the first in the table.
    if (size > bestCrowd) {
      best = candidate;
      bestCrowd = size;
    }
  }
  return best;
}

/**
 * All **non-live** groups in the table, in actor table order. Having at least one listed node is the premise of forming a group: an actor that has not yet been given work
 * is nobody's candidate (its `node-queued` may be on the way).
 *
 * Split into two classes, by what this subagent is doing **at this moment**: not one queued node = its work is done (finished);
 * having queued nodes = it is waiting for a slot (idle), and a few settled asks under its name do not change that. A subagent doing three asks in a row,
 * after finishing the first with the second still queued, is exactly the latter: recognizing it by "all nodes are queued" would make it
 * a group that is neither live nor evictable, and a table stuffed with such groups would keep truly running newcomers out of the door,
 * which is exactly the symptom this set of rules is meant to eliminate (in generated engine-shaped event streams every run would thus miss 2-4 running subagents).
 */
function listedGroups(run: WorkflowRunState): Group[] {
  const owned = new Map<
    string,
    { nodeIndexes: number[]; live: boolean; queued: boolean; failed: boolean }
  >();
  run.nodes.forEach((node, index) => {
    if (node.actorSiteId === undefined || node.actorOrdinal === undefined) return;
    const key = instanceKey({ siteId: node.actorSiteId, ordinal: node.actorOrdinal });
    const bucket = owned.get(key) ?? { nodeIndexes: [], live: false, queued: false, failed: false };
    bucket.nodeIndexes.push(index);
    if (node.phase === "queued") bucket.queued = true;
    else if (node.phase !== "settled") bucket.live = true;
    if (isFailed(node)) bucket.failed = true;
    owned.set(key, bucket);
  });
  const groups: Group[] = [];
  run.actors.forEach((actor, index) => {
    const bucket = owned.get(instanceKey(actor));
    if (bucket?.live === true) return;
    groups.push({
      index,
      phaseName: actor.phaseName,
      failed: bucket?.failed ?? false,
      nodeIndexes: bucket?.nodeIndexes ?? [],
      finished: bucket !== undefined && !bucket.queued,
      idle: bucket?.queued === true,
      // Not one listed node: only the actor-seat branch of activation takes it as a victim (see pickGroupVictim),
      // and both birth paths recognize only `finished`, so this tier does not change anything below the bound.
      zeroNode: bucket === undefined,
    });
  });
  return groups;
}

/** Stray nodes: listed nodes without an actor (world-read, or a cache hit from an old journal). Only settled ones are candidates. */
function looseSettledNodes(run: WorkflowRunState): Candidate[] {
  const candidates: Candidate[] = [];
  run.nodes.forEach((node, index) => {
    if (node.actorSiteId !== undefined || node.phase !== "settled") return;
    candidates.push({ index, phaseName: node.phaseName, failed: isFailed(node) });
  });
  return candidates;
}

/**
 * The settled nodes under the newcomer's **own** name, in table order (first = the oldest ask).
 *
 * Does not go through {@link pickVictim}: the choice in this class is not "which should go most" but "which history is oldest", and the oldest one
 * is exactly what readers are least likely to look back for. The whole group is still never a victim: what is dropped here is a row, not a person.
 */
function ownSettledNodes(run: WorkflowRunState, owner: InstanceRef): Candidate[] {
  const candidates: Candidate[] = [];
  run.nodes.forEach((node, index) => {
    if (node.actorSiteId !== owner.siteId || node.actorOrdinal !== owner.ordinal) return;
    if (node.phase !== "settled") return;
    candidates.push({ index, phaseName: node.phaseName, failed: isFailed(node) });
  });
  return candidates;
}

function ownsListedNode(run: WorkflowRunState, actor: WorkflowRunActor): boolean {
  return run.nodes.some(
    (node) => node.actorSiteId === actor.siteId && node.actorOrdinal === actor.ordinal,
  );
}

function instanceKey(ref: InstanceRef): string {
  return `${ref.siteId}\0${ref.ordinal}`;
}

/** A whole group leaves: the actor and all its nodes vanish from the two tables in the **same** reduction, and the other entries keep their order. */
function evictGroup(
  run: WorkflowRunState,
  group: Group,
  limits: WorkflowRunEntryLimits,
): WorkflowRunState {
  const actor = run.actors[group.index]!;
  const dropped = new Set(group.nodeIndexes);
  const evicted = group.nodeIndexes.map((index) => run.nodes[index]!);
  // A completed group leaves carrying "this subagent has ended"; an idle group merely gives way, its work has not started, and later at the moment it is given work
  // it returns to the table (activation), so actorsSettled is not recorded.
  return {
    ...withUnlistedEvictions(
      run,
      evicted,
      {
        phaseName: actor.phaseName,
        actors: 1,
        ...(group.finished ? { actorsSettled: 1, actorsFailed: group.failed ? 1 : 0 } : {}),
      },
      limits,
    ),
    actors: run.actors.filter((_, index) => index !== group.index),
    nodes: run.nodes.filter((_, index) => !dropped.has(index)),
    truncated: true,
  };
}

/**
 * A single node row leaves: a settled stray node, or the oldest settled node under the newcomer's own name.
 *
 * Both use the same accounting, because they have no effect at all on the books of **people**: no actor leaves, so there are only the three entries for the node
 * (the two run-level counters + the `settled` of the cell of this node's birth phase).
 */
function evictSingleNode(
  run: WorkflowRunState,
  candidate: Candidate,
  limits: WorkflowRunEntryLimits,
): WorkflowRunState {
  const node = run.nodes[candidate.index]!;
  return {
    ...withUnlistedEvictions(run, [node], undefined, limits),
    nodes: run.nodes.filter((_, index) => index !== candidate.index),
    truncated: true,
  };
}

/**
 * Evicted entries are recorded in the two run-level counters and in the cell of their respective birth phases.
 *
 * `nodesUnlisted` adds **all** the nodes evicted, and `nodesUnlistedSettled` only those of them that are **settled**:
 * an idle group leaves with still-queued nodes, which are not yet settled, and counting them would inflate completion.
 */
function withUnlistedEvictions(
  run: WorkflowRunState,
  nodes: readonly WorkflowRunNode[],
  agent: EvictedAgent | undefined,
  limits: WorkflowRunEntryLimits,
): WorkflowRunState {
  let buckets = run.unlistedByPhase;
  if (agent !== undefined) {
    const { phaseName, ...delta } = agent;
    buckets = addToUnlistedBucket(buckets, phaseName, delta, limits.maxPhases);
  }
  let settledCount = 0;
  for (const node of nodes) {
    if (node.phase !== "settled") continue;
    settledCount += 1;
    buckets = addToUnlistedBucket(buckets, node.phaseName, { settled: 1 }, limits.maxPhases);
  }
  const settledTotal = (run.usage.nodesUnlistedSettled ?? 0) + settledCount;
  return withUnlistedBuckets(
    {
      ...run,
      usage: {
        ...run.usage,
        nodesUnlisted: (run.usage.nodesUnlisted ?? 0) + nodes.length,
        // When zero, the whole key is absent (the same rule as workflow-runs-caps.ts).
        ...(settledTotal > 0 ? { nodesUnlistedSettled: settledTotal } : {}),
      },
    },
    buckets,
  );
}
