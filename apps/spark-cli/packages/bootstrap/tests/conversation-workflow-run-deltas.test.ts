// The publisher two pure rules for workflowRun key-level deltas (src/zcode-protocol-v4/conversation-workflow-run-deltas.ts).
// One decides whether old consumers can still see runs, one decides how loose the 16MiB gate math is - neither may rely on "looks right".
import { describe, expect, it } from "vitest";
import type {
  ConversationDelta,
  WorkflowRunEntryLimits,
  WorkflowRunsState,
} from "@spark/shared/zcode-protocol-v4";
import {
  WORKFLOW_RUNS_LEGACY_LIMITS,
  diffWorkflowRunsState,
  reduceWorkflowRunsState,
  utf8JsonByteLength,
} from "@spark/shared/zcode-protocol-v4";
import {
  encodeConversationDeltasForLegacy,
  workflowRunDeltaGrowthUpperBound,
} from "../src/zcode-protocol-v4/index.js";

function runState(nodeCount: number, actorCount = 0): WorkflowRunsState {
  return {
    revision: 7,
    runs: [
      {
        runId: "dwfrun-1",
        status: "running",
        usage: { spentTokens: 0, nodesUsed: nodeCount },
        actors: Array.from({ length: actorCount }, (_unused, index) => ({
          siteId: "actor#1",
          ordinal: index + 1,
          status: "idle" as const,
        })),
        nodes: Array.from({ length: nodeCount }, (_unused, index) => ({
          siteId: "ask#1",
          ordinal: index + 1,
          phase: "dispatched" as const,
        })),
        lastEventSequence: nodeCount,
      },
    ],
  };
}

function updated(runId: string, revision: number): ConversationDelta {
  return { op: "workflowRun.updated", runId, revision, run: { lastEventSequence: revision } };
}

const ROW: ConversationDelta = {
  op: "row.appended",
  row: {
    rowId: 1,
    kind: "assistantText",
    turnId: "turn-1",
    text: "hi",
    streaming: false,
    createdAt: 0,
  },
};

describe("旧消费者编码", () => {
  it("没有键级增量的批次原样返回**同一个数组**", () => {
    const deltas = [
      ROW,
      { op: "state.updated", patch: { revision: 3 } } satisfies ConversationDelta,
    ];
    expect(encodeConversationDeltasForLegacy(deltas, runState(2))).toBe(deltas);
  });

  it("整批的键级增量折成一条整键 patch，落在**最后一条**被丢掉的位置上", () => {
    const tail: ConversationDelta = { op: "state.updated", patch: { revision: 9 } };
    const deltas: ConversationDelta[] = [
      updated("dwfrun-1", 5),
      ROW,
      updated("dwfrun-1", 6),
      { op: "workflowRun.removed", runId: "dwfrun-2", revision: 7 },
      tail,
    ];
    const encoded = encodeConversationDeltasForLegacy(deltas, runState(2));

    expect(encoded.map((delta) => delta.op)).toEqual([
      "row.appended",
      "state.updated",
      "state.updated",
    ]);
    // Positioned at the last dropped op: the whole-key replacement implies the full effect of this delta batch, so its relative order
    // against the other ops matches per-op delivery (row ops and state keys are independent).
    expect(encoded[0]).toBe(ROW);
    expect(encoded[2]).toBe(tail);
    const patch = (encoded[1] as { patch: { workflowRuns?: WorkflowRunsState } }).patch;
    expect(patch.workflowRuns?.revision).toBe(7);
    expect(patch.workflowRuns?.runs[0]?.nodes).toHaveLength(2);
  });

  it("超过旧界的表裁到 256 并置 truncated（旧二进制的 .max(256) 会让整帧解析失败）", () => {
    const state = runState(WORKFLOW_RUNS_LEGACY_LIMITS.maxNodes + 40, 300);
    const encoded = encodeConversationDeltasForLegacy([updated("dwfrun-1", 8)], state);
    const run = (encoded[0] as { patch: { workflowRuns: WorkflowRunsState } }).patch.workflowRuns
      .runs[0]!;

    expect(run.nodes).toHaveLength(WORKFLOW_RUNS_LEGACY_LIMITS.maxNodes);
    expect(run.actors).toHaveLength(WORKFLOW_RUNS_LEGACY_LIMITS.maxActors);
    expect(run.truncated).toBe(true);
    // "The first 256" is not arbitrary: the old reducer refused newcomers at the bound, producing exactly the earliest 256.
    expect(run.nodes[0]?.ordinal).toBe(1);
    expect(run.nodes.at(-1)?.ordinal).toBe(WORKFLOW_RUNS_LEGACY_LIMITS.maxNodes);
  });

  it("投影里还没有 workflowRuns 键时只丢不补（没有能整键替换成的东西）", () => {
    expect(encodeConversationDeltasForLegacy([ROW, updated("dwfrun-1", 1)], undefined)).toEqual([
      ROW,
    ]);
  });
});

describe("快路径的增长上界", () => {
  it("整批都是键级增量：给出上界，且不小于这批 op 自己的字节数", () => {
    const deltas = [updated("dwfrun-1", 5), updated("dwfrun-2", 6)];
    const bound = workflowRunDeltaGrowthUpperBound(deltas);
    expect(bound).not.toBeNull();
    expect(bound!).toBeGreaterThan(JSON.stringify(deltas).length);
  });

  it("掺了任何其它 op 就必须精确测量", () => {
    expect(workflowRunDeltaGrowthUpperBound([updated("dwfrun-1", 5), ROW])).toBeNull();
  });

  /**
   * An event producing not one delta (the reducer judged idempotent replay) changes nothing in the snapshot but the number `seq`. Letting it fall to the
   * exact path means paying one whole serialization for "nothing happened" - and replay is not rare inside a wide fan-out run.
   */
  it("空批次走快路径，余量仍然盖得住 seq 位数的增长", () => {
    const bound = workflowRunDeltaGrowthUpperBound([]);
    expect(bound).not.toBeNull();
    expect(bound!).toBeGreaterThan(String(Number.MAX_SAFE_INTEGER).length);
  });

  /**
   * This one is the fast-path safety edge: when the diff cannot recognize a structural change it degrades to whole-key `state.updated{workflowRuns}`,
   * and that op byte count is **not** a growth bound (it replaces the whole key; the replaced old value is not in it).
   */
  it("整键 workflowRuns patch 不走快路径", () => {
    const wholeKey: ConversationDelta = {
      op: "state.updated",
      patch: { workflowRuns: runState(300) },
    };
    expect(workflowRunDeltaGrowthUpperBound([wholeKey])).toBeNull();
    expect(workflowRunDeltaGrowthUpperBound([updated("dwfrun-1", 5), wholeKey])).toBeNull();
  });

  /**
   * The bound argument is "every byte a `workflowRun.updated` writes into the snapshot lives in its own payload". Eviction
   * (workflow-runs-eviction.ts) adds three previously nonexistent shapes to that argument, each a place it could break:
   * one op carrying both deletions and upserts, a header key (`unlistedByPhase` / `truncated`) appearing **for the first time**,
   * and an upsert replacing a table entry with a **longer** one (growth is new - old, not new - and it must truly hold).
   *
   * So this one relies not on the argument but on running the real reducer once: every step places "how much the snapshot grew" beside "how many bytes this op batch has".
   * The bound is injected as 4 (the test port the reducer left) - the rule is bound-size-independent, and 1024 needs three thousand-plus events to hit.
   */
  it("腾位事件流：每一步的快照增长都不超过这批 op 自己的字节数", () => {
    let prior: WorkflowRunsState | undefined;
    let removals = 0;
    let headerBorn = 0;
    let longerUpserts = 0;
    let fallbacks = 0;

    for (const envelope of evictionEnvelopes()) {
      const next = reduceWorkflowRunsState(prior, envelope, TINY_LIMITS);
      if (next === null) continue;
      const ops = diffWorkflowRunsState(prior, next);
      // "How much the snapshot grew" is measured whole per state key: when prior is absent the whole key is new, its shell already counted in.
      const growth =
        utf8JsonByteLength(next) - (prior === undefined ? 0 : utf8JsonByteLength(prior));
      const bound = workflowRunDeltaGrowthUpperBound(ops);
      if (bound === null) fallbacks += 1;
      else {
        expect(bound).toBeGreaterThanOrEqual(growth);
        // A tighter one: the 64 slack is reserved for the JSON shell and the `seq` digits, not for workflowRuns itself to eat.
        expect(utf8JsonByteLength(ops)).toBeGreaterThanOrEqual(growth);
      }
      longerUpserts += countLongerUpserts(prior, next);
      for (const op of ops) {
        if (op.op !== "workflowRun.updated") continue;
        if (op.removedActors !== undefined || op.removedNodes !== undefined) removals += 1;
        if (op.run?.unlistedByPhase !== undefined || op.run?.truncated !== undefined) {
          headerBorn += 1;
        }
      }
      prior = next;
    }

    // All three shapes are truly walked, or the assertion chain above would be proving something that never happened.
    expect(removals).toBeGreaterThan(0);
    expect(headerBorn).toBeGreaterThan(0);
    expect(longerUpserts).toBeGreaterThan(0);
    // Every structural change the reducer recognizes never degraded to a whole-key resend - this whole arc stays on the fast path.
    expect(fallbacks).toBe(0);
    expect(prior?.runs[0]?.truncated).toBe(true);
    expect(prior?.runs[0]?.unlistedByPhase?.length).toBeGreaterThan(0);
  });
});

/** The bound injected as 4: the eviction rule is bound-size-independent, and a small bound lets the whole path finish within a few hundred events. */
const TINY_LIMITS: WorkflowRunEntryLimits = { maxActors: 4, maxNodes: 4, maxPhases: 3 };

/** The number of nodes replaced in place by **longer** entries in this step (the spot in the bound argument most easily taken for granted). */
function countLongerUpserts(prior: WorkflowRunsState | undefined, next: WorkflowRunsState): number {
  const before = prior?.runs[0];
  const after = next.runs[0];
  if (before === undefined || after === undefined) return 0;
  let count = 0;
  for (const node of after.nodes) {
    const old = before.nodes.find(
      (entry) => entry.siteId === node.siteId && entry.ordinal === node.ordinal,
    );
    if (old !== undefined && utf8JsonByteLength(node) > utf8JsonByteLength(old)) count += 1;
  }
  return count;
}

/**
 * An engine event stream that keeps hitting the bound: ask groups of named phases (eviction victims), ownerless world-reads (stray nodes),
 * an ever-lengthening `lastTool.target` (longer upserts), and one final re-arm plus a batch of cache-hit settlements (the orphan rule).
 */
function evictionEnvelopes(): {
  runId: string;
  toolCallId: string;
  sequence: number;
  eventType: string;
  payload: Record<string, unknown>;
}[] {
  const envelopes: ReturnType<typeof evictionEnvelopes> = [];
  const push = (eventType: string, payload: Record<string, unknown>): void => {
    envelopes.push({
      runId: "dwfrun-1",
      toolCallId: "tc-1",
      sequence: envelopes.length,
      eventType,
      payload,
    });
  };
  push("run-started", { runId: "dwfrun-1" });
  for (let ordinal = 1; ordinal <= 40; ordinal += 1) {
    const actor = { siteId: "agent#1", ordinal };
    const instance = { siteId: "ask#1", ordinal };
    const phaseName = `phase-${ordinal % 5}`;
    push("actor-created", { actor, name: `agent-${ordinal}`, phaseName });
    push("node-queued", { instance, actor, kind: "ask", phaseName });
    push("node-dispatched", { instance });
    push("node-executing", { instance });
    push("node-progress", {
      instance,
      turn: ordinal,
      toolCalls: ordinal * 3,
      lastTool: { name: "Bash", target: "t".repeat((ordinal * 5) % 64) },
    });
    if (ordinal % 4 === 0) {
      // An ownerless world-read: a stray node is the first victim class of the node table.
      push("node-queued", { instance: { siteId: "world#1", ordinal }, kind: "world-read" });
      push("node-settled", { instance: { siteId: "world#1", ordinal }, outcome: "ok" });
    }
    push("node-settled", { instance, outcome: ordinal % 9 === 0 ? "failed" : "ok" });
  }
  push("run-started", { runId: "dwfrun-1" });
  for (let ordinal = 1; ordinal <= 10; ordinal += 1) {
    // Settled at birth: it frees no seat, and when refused it walks the orphan rule (accounted together with the actor that never made it into a node).
    push("node-settled", {
      instance: { siteId: "ask#1", ordinal },
      actor: { siteId: "agent#1", ordinal },
      cached: true,
      outcome: "ok",
      phaseName: `phase-${ordinal % 5}`,
    });
  }
  return envelopes;
}
