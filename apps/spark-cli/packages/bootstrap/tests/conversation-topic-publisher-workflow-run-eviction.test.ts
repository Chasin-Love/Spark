// ConversationTopicPublisher x eviction (DESIGN-2 sections 2/3).
// On a full table, the reducer no longer just refuses newcomers but **evicts** terminal entries to seat live newcomers, so the key-level delta first carries
// `removedActors` / `removedNodes`. This suite pins three things previously impossible and therefore never tested:
//   1. The ingest fast-path byte bound after "one op both deletes and adds, and first carries unlistedByPhase / truncated"
//      must still be a bound - loosening it loosens the 16MiB gate;
//   2. An old consumer receives whole-key patches (it does not even recognize the `workflowRun.*` discriminant); after a batch eviction it must still
//      converge with the authoritative state to the same old-bound trim;
//   3. When an overflowed run re-arms, **one op clears both tables** (1024 deletions each) - the largest op in the whole protocol;
//      if it breaks the wire schema .max, or either subscriber gate of 500 op / 1 MiB, that subscription goes silent.
// The bound is not injected from the CLI side (the projection passes no limits when calling the reducer), so what runs here is the **real bound 1024**.
import { describe, expect, it } from "vitest";
import type { EventId, SessionEvent, SessionId, TraceId } from "@spark/contracts";
import { SessionEventType } from "@spark/contracts";
import type {
  ConversationDelta,
  ConversationSnapshot,
  ConversationTopicFrame,
  WorkflowRunUpdatedDelta,
  WorkflowRunsState,
} from "@spark/shared/zcode-protocol-v4";
import {
  PROTOCOL_V4_LIMITS,
  WORKFLOW_RUNS_LEGACY_LIMITS,
  WORKFLOW_RUNS_LIMITS,
  applyConversationDeltas,
  clampWorkflowRunsForLegacy,
  conversationTopicFrameSchema,
  utf8JsonByteLength,
  workflowRunUpdateWithinWireBounds,
} from "@spark/shared/zcode-protocol-v4";
import { ConversationTopicPublisher } from "../src/zcode-protocol-v4/index.js";

const RUN_ID = "dwfrun-1";
/** After filling, this many more live newcomers: each one needs the reducer to evict a completed group to fit. */
const EVICTION_ROUNDS = 16;
const MODERN = "sub-epoch-1-1";
const LEGACY = "sub-epoch-1-2";

/** The conservative bound is a private field; there is no other observation face to assert its **direction** (same opening as that existing group). */
function upperBoundOf(publisher: ConversationTopicPublisher): number {
  return (publisher as unknown as { wireSnapshotBytesUpperBound: number })
    .wireSnapshotBytesUpperBound;
}

/**
 * Before sampling, press the bound **back to truth**. Without that this test has no bite: the fast path only adds, and by the eviction window the bound has
 * drifted to four times the exact value, where `bound >= exact` cannot catch even an absurdly wrong accounting. Pressed back to truth,
 * `bound >= exact` is exactly the sentence this step proves - the growth this op reports covers how much the snapshot really grew.
 */
function pinUpperBoundToTruth(publisher: ConversationTopicPublisher): void {
  (publisher as unknown as { wireSnapshotBytesUpperBound: number }).wireSnapshotBytesUpperBound =
    publisher.getWireSnapshotLogicalBytes();
}

function snapshotOf(frame: ConversationTopicFrame | null): ConversationSnapshot {
  expect(frame?.payload.kind).toBe("snapshot");
  return (frame!.payload as { kind: "snapshot"; snapshot: ConversationSnapshot }).snapshot;
}

function deltasOf(frame: ConversationTopicFrame | null): ConversationDelta[] {
  // The deltas frame itself is the observable face of "no overflow": had any backstop fired, a snapshot would arrive here instead.
  expect(frame?.payload.kind).toBe("deltas");
  return (frame!.payload as { kind: "deltas"; deltas: ConversationDelta[] }).deltas;
}

function onlyUpdate(deltas: readonly ConversationDelta[]): WorkflowRunUpdatedDelta {
  expect(deltas.map((delta) => delta.op)).toEqual(["workflowRun.updated"]);
  return deltas[0] as WorkflowRunUpdatedDelta;
}

/**
 * The same batch of ops, but with both delete tables wiped - the counterproof of "deletion is **load-bearing**".
 *
 * Why every convergence assertion gets one: a consumer that reassembles ops but drops these two new keys (the projection, the old-consumer
 * encoding, hydration accounting - any one of them) produces a state perfectly normal elsewhere, just with a few entries that should have left.
 * Without this counterexample, `equals the authoritative state after application` still passes when deletions are dropped - it cannot prove what it is proving.
 */
function withoutRemovals(deltas: readonly ConversationDelta[]): ConversationDelta[] {
  return deltas.map((delta) => {
    if (delta.op !== "workflowRun.updated") return delta;
    const { removedActors: _actors, removedNodes: _nodes, ...rest } = delta;
    return rest;
  });
}

interface EvictionScenario {
  events: readonly SessionEvent[];
  /** Per-event (conservative bound, exact bytes) samples inside the eviction window, the bound pressed to truth before sampling. */
  boundSamples: readonly { upper: number; exact: number }[];
  /** The same readings of that one re-arm event, plus the exact bytes before it (this step snapshot **shrinks**). */
  resumeSample: { upper: number; exact: number; before: number };
  modernBase: ConversationSnapshot;
  legacyBase: ConversationSnapshot;
  evictionModern: ConversationDelta[];
  evictionLegacy: ConversationDelta[];
  evictedRuns: WorkflowRunsState;
  resumeModern: ConversationDelta[];
  resumeLegacy: ConversationDelta[];
  resumedRuns: WorkflowRunsState;
}

let cached: EvictionScenario | undefined;

/**
 * One whole fill -> evict -> re-arm arc. Running its three thousand-plus events takes half a second, so it is memoized once per module, three tests each watching
 * their own face; what they read are the facts recorded in this one run, and none of them reaches back to change it.
 */
function scenario(): EvictionScenario {
  if (cached) return cached;
  const events: SessionEvent[] = [];
  const publisher = new ConversationTopicPublisher("session-1", "epoch-1", { now: () => 0 });
  const ingest = (type: SessionEventType, payload: unknown): void => {
    const event: SessionEvent = {
      id: `event-${events.length + 1}` as EventId,
      sessionId: "session-1" as SessionId,
      type,
      timestamp: new Date(1_700_000_000_000 + events.length * 1000),
      traceId: "trace-1" as TraceId,
      sequenceNumber: events.length + 1,
      payload,
    };
    events.push(event);
    publisher.ingest(event);
  };
  const progress = (eventType: string, payload: Record<string, unknown>): void => {
    ingest(SessionEventType.DynamicWorkflowRunProgress, {
      runId: RUN_ID,
      toolCallId: "tc-1",
      sequence: events.length,
      eventType,
      payload,
    });
  };
  /** One subagent finishing one job: these three events happen to produce one **completed group** (the eviction victim). */
  const finishedGroup = (ordinal: number, phaseName: string): void => {
    const actor = { siteId: "agent#1", ordinal };
    const instance = { siteId: "ask#1", ordinal };
    progress("actor-created", { actor, name: `agent-${ordinal}`, phaseName });
    progress("node-queued", { instance, actor, kind: "ask", phaseName });
    progress("node-settled", { instance, outcome: "ok" });
  };

  ingest(SessionEventType.SessionCreated, { mode: "default", contextWindow: 200_000 });
  progress("run-started", { runId: RUN_ID });
  for (let ordinal = 1; ordinal <= WORKFLOW_RUNS_LIMITS.maxNodes; ordinal += 1) {
    finishedGroup(ordinal, `phase-${ordinal % 4}`);
  }

  // Subscribing after fill and before eviction: the baseline in both subscriber hands is the table where "nothing has been evicted yet".
  const modernBase = snapshotOf(
    publisher.subscribe({ connectionId: "modern", workflowRunDeltas: true }).frame,
  );
  const legacyBase = snapshotOf(publisher.subscribe({ connectionId: "legacy" }).frame);

  const boundSamples: { upper: number; exact: number }[] = [];
  /** One sample per event, the bound pressed to truth before sampling (see {@link pinUpperBoundToTruth}). */
  const sampled = (eventType: string, payload: Record<string, unknown>): void => {
    pinUpperBoundToTruth(publisher);
    progress(eventType, payload);
    boundSamples.push({
      upper: upperBoundOf(publisher),
      exact: publisher.getWireSnapshotLogicalBytes(),
    });
  };
  for (let round = 1; round <= EVICTION_ROUNDS; round += 1) {
    const ordinal = WORKFLOW_RUNS_LIMITS.maxNodes + round;
    const actor = { siteId: "agent#1", ordinal };
    // Actor table full -> evict a completed group (the actor leaves together with its node), the newcomer sits in;
    // then this node-queued lands on the just-emptied node slot.
    sampled("actor-created", { actor, name: `agent-${ordinal}`, phaseName: "late" });
    sampled("node-queued", {
      instance: { siteId: "ask#1", ordinal },
      actor,
      kind: "ask",
      phaseName: "late",
    });
  }
  const evictionModern = deltasOf(publisher.flush(MODERN));
  const evictionLegacy = deltasOf(publisher.flush(LEGACY));
  const evictedRuns = publisher.getSnapshot().workflowRuns!;

  // Re-arm: an overflowed run restarts from empty tables in a new life (workflowRunTablesForNewLife).
  pinUpperBoundToTruth(publisher);
  const resumeExactBefore = publisher.getWireSnapshotLogicalBytes();
  progress("run-started", { runId: RUN_ID });
  const resumeSample = {
    upper: upperBoundOf(publisher),
    exact: publisher.getWireSnapshotLogicalBytes(),
    before: resumeExactBefore,
  };
  const resumeModern = deltasOf(publisher.flush(MODERN));
  const resumeLegacy = deltasOf(publisher.flush(LEGACY));
  const resumedRuns = publisher.getSnapshot().workflowRuns!;

  cached = {
    events,
    boundSamples,
    resumeSample,
    modernBase,
    legacyBase,
    evictionModern,
    evictionLegacy,
    evictedRuns,
    resumeModern,
    resumeLegacy,
    resumedRuns,
  };
  return cached;
}

describe("ingest 快路径 × 腾位", () => {
  /**
   * The fast path takes "the byte count of this op batch" as the upper bound of snapshot growth. Eviction adds two new shapes to that argument: one op carrying
   * both deletions and upserts, and the two header keys `unlistedByPhase` / `truncated` appearing **for the first time** at some step.
   * Here the bound and the exact value are compared step by step at the real bound 1024 - once the bound falls below the exact value, the 16MiB gate is loosened,
   * and the consequence of that gate failing is a whole frame that cannot be sent.
   *
   * (The byte-level shape of the same argument at a small bound is in the property tests of conversation-workflow-run-deltas.test.ts.)
   */
  it("真界 1024 上的每一次腾位：保守上界都不低于精确字节数", () => {
    const { boundSamples } = scenario();
    expect(boundSamples).toHaveLength(EVICTION_ROUNDS * 2);
    for (const sample of boundSamples) {
      expect(sample.upper).toBeGreaterThanOrEqual(sample.exact);
    }
    // The bound was pressed back to truth before sampling, so the slack is "the growth this op reported" minus "how much the snapshot really grew" - an eviction
    // op carries one actor, one node and two deletions, slack on the order of a few hundred bytes. Pinning it is what gives this test bite:
    // if accounting got the magnitude wrong, the assertion chain above flips at once; if someone widened the bound to the whole snapshot, this one flips.
    const slack = boundSamples.map((sample) => sample.upper - sample.exact);
    expect(Math.max(...slack)).toBeLessThan(2048);
  });

  /**
   * Deletion only shrinks a snapshot, so the re-arm op carrying 1024 + 1024 deletions has an **extremely** loose bound (it adds the bytes of two thousand deletions
   * into a snapshot that just shrank by two hundred thousand-plus bytes). Loose in the safe direction - and that direction is what this one pins:
   * it only over-measures once, never judging a genuinely small run as over-limit (when the fast path misses, ingest falls back to exact measuring).
   */
  it("重臂那一条 op：快照缩了，上界只会偏保守", () => {
    const { resumeSample } = scenario();
    expect(resumeSample.exact).toBeLessThan(resumeSample.before);
    expect(resumeSample.upper).toBeGreaterThanOrEqual(resumeSample.exact);
  });

  it("腾位的可观察面：两张表停在界上，被摘掉的条目仍然可数", () => {
    const run = scenario().evictedRuns.runs[0]!;
    expect(run.actors).toHaveLength(WORKFLOW_RUNS_LIMITS.maxActors);
    expect(run.nodes).toHaveLength(WORKFLOW_RUNS_LIMITS.maxNodes);
    expect(run.truncated).toBe(true);
    // Each round evicts one completed group = one actor + its one settled node.
    expect(run.usage.nodesUnlisted).toBe(EVICTION_ROUNDS);
    expect(run.usage.nodesUnlistedSettled).toBe(EVICTION_ROUNDS);
    const byPhase = run.unlistedByPhase ?? [];
    expect(byPhase.reduce((sum, bucket) => sum + bucket.actors, 0)).toBe(EVICTION_ROUNDS);
    // The newcomer own slot is not among them: what gets evicted is a completed old group, not these just-seated ones.
    expect(byPhase.some((bucket) => bucket.phaseName === "late")).toBe(false);
  });
});

describe("旧消费者 × 腾位", () => {
  /**
   * The old consumer does not even recognize the `workflowRun.*` discriminant (discriminatedUnion parse fails -> the whole frame is dropped), so
   * it receives whole-key patches. Deletion is therefore **free** for it - what it gets is the whole trim of the current projection anyway. This one
   * pins that "free" is not taken for granted: after a batch eviction its terminal state must byte-equal clampWorkflowRunsForLegacy(authoritative state).
   */
  it("一批淘汰之后，旧订阅者的终态 = clampWorkflowRunsForLegacy(权威态)", () => {
    const { legacyBase, evictionLegacy, evictedRuns } = scenario();
    expect(evictionLegacy.map((delta) => delta.op)).toEqual(["state.updated"]);
    const settled = applyConversationDeltas(legacyBase, evictionLegacy);
    expect(JSON.stringify(settled.workflowRuns)).toBe(
      JSON.stringify(clampWorkflowRunsForLegacy(evictedRuns)),
    );
    const run = settled.workflowRuns!.runs[0]!;
    expect(run.actors).toHaveLength(WORKFLOW_RUNS_LEGACY_LIMITS.maxActors);
    expect(run.nodes).toHaveLength(WORKFLOW_RUNS_LEGACY_LIMITS.maxNodes);
    // The trim keeps the still-moving ones first: the seats freed by eviction hold exactly these, and they must not be shut out by "the first 256".
    expect(run.nodes.filter((node) => node.phase !== "settled").length).toBe(EVICTION_ROUNDS);
  });

  it("增量订阅者施加同一批 op 之后与权威态逐字节一致", () => {
    const { modernBase, evictionModern, evictedRuns } = scenario();
    const op = onlyUpdate(evictionModern);
    // Merging (rule 6) folds the 16 evictions of this window into one: deletions union, later upserts win.
    expect(op.removedActors).toHaveLength(EVICTION_ROUNDS);
    expect(op.removedNodes).toHaveLength(EVICTION_ROUNDS);
    expect(workflowRunUpdateWithinWireBounds(op)).toBe(true);
    const settled = applyConversationDeltas(modernBase, evictionModern);
    expect(JSON.stringify(settled.workflowRuns)).toBe(JSON.stringify(evictedRuns));

    // Deletion is load-bearing: drop these two keys and the table grows 16 entries that should have left (see withoutRemovals).
    const dropped = applyConversationDeltas(modernBase, withoutRemovals(evictionModern));
    expect(dropped.workflowRuns!.runs[0]!.actors).toHaveLength(
      WORKFLOW_RUNS_LIMITS.maxActors + EVICTION_ROUNDS,
    );
    expect(JSON.stringify(dropped.workflowRuns)).not.toBe(JSON.stringify(evictedRuns));
  });
});

describe("重臂：一条 op 清空两张表", () => {
  /**
   * The `run-started` of an overflowed run is the largest op in the whole protocol: two full tables leave at once, 1024 + 1024 deletions
   * crammed into one `workflowRun.updated`. It must pass four gates - the wire schema `.max(1024)` (a parse error on known keys
   * strips not one key but drops the whole frame), the subscriber 500 op and 1 MiB, and the fast-path byte bound.
   */
  it("1024 + 1024 条删除仍在 wire 与订阅者两道兜底之内", () => {
    const { resumeModern } = scenario();
    const op = onlyUpdate(resumeModern);
    expect(op.removedActors).toHaveLength(WORKFLOW_RUNS_LIMITS.maxActors);
    expect(op.removedNodes).toHaveLength(WORKFLOW_RUNS_LIMITS.maxNodes);
    // `unlistedByPhase` is the previous life "where the bound sat" and leaves with both tables - the delta must be able to say it became absent.
    expect(op.cleared).toContain("unlistedByPhase");
    expect(workflowRunUpdateWithinWireBounds(op)).toBe(true);
    expect(() =>
      conversationTopicFrameSchema.parse({
        topic: "conversation/session-1",
        subscriptionId: MODERN,
        fromSeq: 0,
        toSeq: 1,
        sentAt: 0,
        payload: { kind: "deltas", deltas: resumeModern },
      }),
    ).not.toThrow();
    expect(resumeModern.length).toBeLessThan(PROTOCOL_V4_LIMITS.subscriberBufferMaxOps);
    expect(utf8JsonByteLength({ kind: "deltas", deltas: resumeModern })).toBeLessThan(
      PROTOCOL_V4_LIMITS.subscriberBufferMaxBytes,
    );
  });

  it("两种订阅者各自施加之后都落在空表上", () => {
    const {
      modernBase,
      evictionModern,
      resumeModern,
      legacyBase,
      evictionLegacy,
      resumeLegacy,
      resumedRuns,
    } = scenario();
    const modern = applyConversationDeltas(
      applyConversationDeltas(modernBase, evictionModern),
      resumeModern,
    );
    expect(JSON.stringify(modern.workflowRuns)).toBe(JSON.stringify(resumedRuns));
    expect(modern.workflowRuns!.runs[0]!.actors).toHaveLength(0);
    expect(modern.workflowRuns!.runs[0]!.nodes).toHaveLength(0);
    // Drop the delete tables and the new life starts with the previous life two full tables - every instance both listed and counted.
    const dropped = applyConversationDeltas(
      applyConversationDeltas(modernBase, evictionModern),
      withoutRemovals(resumeModern),
    );
    expect(dropped.workflowRuns!.runs[0]!.nodes).toHaveLength(WORKFLOW_RUNS_LIMITS.maxNodes);

    const legacy = applyConversationDeltas(
      applyConversationDeltas(legacyBase, evictionLegacy),
      resumeLegacy,
    );
    expect(JSON.stringify(legacy.workflowRuns)).toBe(
      JSON.stringify(clampWorkflowRunsForLegacy(resumedRuns)),
    );
  });

  /**
   * Cold re-materialization walks a different accounting (tryBatchHydration accumulates wire bytes per op category, instead of measuring
   * the whole snapshot per event). An op with two thousand deletions is the only shape on that path that **shrinks** the snapshot while **growing** the estimate -
   * the estimate may only err conservative (one extra measure at worst), but the terminal state must differ by not one byte.
   */
  it("冷重物化同一段日志：终态与逐事件 live 逐字节一致", () => {
    const { events, resumedRuns } = scenario();
    const rehydrated = new ConversationTopicPublisher("session-1", "epoch-1", { now: () => 0 });
    rehydrated.rehydrate(events);
    expect(JSON.stringify(rehydrated.getSnapshot().workflowRuns)).toBe(JSON.stringify(resumedRuns));
    expect(upperBoundOf(rehydrated)).toBeGreaterThanOrEqual(
      rehydrated.getWireSnapshotLogicalBytes(),
    );
  });
});
