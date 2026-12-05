import { describe, expect, it } from "vitest";
import {
  createSessionId,
  createRootTraceContext,
  SessionEventType,
  type SessionEvent,
} from "@spark/contracts";
import {
  conversationTopicFrameSchema,
  WIRE_FAULT_INVALID_PAYLOAD,
  isDeterministicContentFault,
} from "@spark/shared/zcode-protocol-v4";
import { ProductProjection } from "../src/zcode-protocol-v4/index.js";

/**
 * Closed rule 13 (docs/v4-refactor/04-sync-and-recovery.md): the last rung of the recovery ladder must be unrefusable.
 *
 * Before the fix: `rows.window` was `z.array(conversationRowSchema)`, one unreadable row rejected the whole frame
 * (`proto.frameAssemblyInvalidPayload`) -> deterministic content failure -> forced snapshot outright -> the same content rejected again
 * -> `fault.subscription.contentRejected`, the session permanently unopenable (2026-09-21 sess_4142de31).
 * After the fix: the snapshot zone B degrades row by row, zone A and deltas stay strict.
 *
 * These cases are the cross-version-skew **consumer** contract, so they live in the CLI-side retention test suite: the schema comes from
 * `@spark/shared`, shared by CLI and App alike.
 */
function baseSnapshot() {
  const sessionId = createSessionId("row-degradation");
  const trace = createRootTraceContext({ sessionId });
  const projection = new ProductProjection(sessionId, "epoch");
  projection.applyEvent({
    id: "degradation-permission-event",
    sessionId,
    traceId: trace.traceId,
    sequenceNumber: 1,
    timestamp: new Date(),
    type: SessionEventType.PermissionRequested,
    payload: {
      approvalMode: "user-once",
      fullAccessSupported: true,
      requestId: "degradation-request",
      toolCallId: "bash",
      toolName: "Bash",
      riskLevel: "high",
      reason: "Dangerous command",
      input: { command: "rm -rf fixture" },
    },
  } as SessionEvent);
  // Take one JSON round trip to get the exact raw object as on the wire, then manufacture skew on it.
  return JSON.parse(JSON.stringify(projection.getSnapshot())) as {
    rows: { window: Array<Record<string, unknown>>; totalCount: number; firstRowId: number | null };
  };
}

function frameWith(snapshot: unknown) {
  return {
    topic: "conversation/row-degradation",
    subscriptionId: "sub-1",
    fromSeq: 0,
    toSeq: 1,
    sentAt: 0,
    payload: { kind: "snapshot", snapshot },
  };
}

/** A sender newer than this end: a row type this end lacks. The most likely skew source. */
const UNKNOWN_KIND_ROW = {
  rowId: 9001,
  turnId: "turn-future",
  createdAt: 1_700_000_000_000,
  createdAtSeq: 9001,
  kind: "holographicPreview",
  payload: { anything: true },
};

/** A known row type with a required field absent (a closed enum gaining a value, a field rename - all land in this tier). */
const SKEWED_TOOL_CALL_ROW = {
  rowId: 9002,
  turnId: "turn-future",
  createdAt: 1_700_000_000_001,
  createdAtSeq: 9002,
  kind: "toolCall",
  toolCallId: "future-call",
  // toolName, status, inputText all absent: no card to drop, before the fix the whole frame was refused.
};

describe("snapshot 的 B 区逐行降级（封闭规则 13）", () => {
  it("未知行类型只让那一行退化，整帧照常交付", () => {
    const snapshot = baseSnapshot();
    const knownRowCount = snapshot.rows.window.length;
    snapshot.rows.window.push(UNKNOWN_KIND_ROW);
    const parsed = conversationTopicFrameSchema.parse(frameWith(snapshot));
    if (parsed.payload.kind !== "snapshot") throw new Error("Expected a snapshot payload");
    const rows = parsed.payload.snapshot.rows.window;
    expect(rows).toHaveLength(knownRowCount + 1);
    // Identity and position must be preserved verbatim: degradation changes whether it renders, not whether it exists or where it sits.
    expect(rows.at(-1)).toEqual({
      kind: "unreadable",
      rowId: 9001,
      turnId: "turn-future",
      createdAt: 1_700_000_000_000,
      createdAtSeq: 9001,
      sourceKind: "holographicPreview",
    });
    // A placeholder row carries no unconfirmable fact.
    expect(rows.at(-1)).not.toHaveProperty("payload");
  });

  it("已知行类型的必填字段偏斜同样只退化那一行", () => {
    const snapshot = baseSnapshot();
    snapshot.rows.window.push(SKEWED_TOOL_CALL_ROW);
    const parsed = conversationTopicFrameSchema.parse(frameWith(snapshot));
    if (parsed.payload.kind !== "snapshot") throw new Error("Expected a snapshot payload");
    const degraded = parsed.payload.snapshot.rows.window.at(-1);
    expect(degraded).toMatchObject({ kind: "unreadable", rowId: 9002 });
    // sourceKind keeps the original self-reported type, so diagnostics can tell "unknown type" from "known type, skewed fields".
    expect(degraded).toHaveProperty("sourceKind", "toolCall");
  });

  it("合法行不受影响，计数与游标事实不变", () => {
    const clean = baseSnapshot();
    const skewed = baseSnapshot();
    skewed.rows.window.push(UNKNOWN_KIND_ROW);
    const parsedClean = conversationTopicFrameSchema.parse(frameWith(clean));
    const parsedSkewed = conversationTopicFrameSchema.parse(frameWith(skewed));
    if (parsedClean.payload.kind !== "snapshot" || parsedSkewed.payload.kind !== "snapshot")
      throw new Error("Expected snapshot payloads");
    // The union order is part of the semantics: strict members first, and a legal row must not be taken for a placeholder row.
    expect(parsedSkewed.payload.snapshot.rows.window.slice(0, -1)).toEqual(
      parsedClean.payload.snapshot.rows.window,
    );
    expect(parsedSkewed.payload.snapshot.rows.totalCount).toBe(skewed.rows.totalCount);
    expect(parsedSkewed.payload.snapshot.rows.firstRowId).toBe(skewed.rows.firstRowId);
  });

  it("连 RowBase 的四个字段都读不懂时仍然拒帧", () => {
    const snapshot = baseSnapshot();
    // Without rowId, identity and ordering are undecidable; degradation would turn "one row missing" into "a shifted screen", so fail closed.
    snapshot.rows.window.push({ turnId: "turn-future", kind: "holographicPreview" });
    expect(() => conversationTopicFrameSchema.parse(frameWith(snapshot))).toThrow();
    expect(isDeterministicContentFault(WIRE_FAULT_INVALID_PAYLOAD)).toBe(true);
  });

  it("deltas 不走降级：丢一条行变更会让投影与权威发散", () => {
    expect(() =>
      conversationTopicFrameSchema.parse({
        topic: "conversation/row-degradation",
        subscriptionId: "sub-1",
        fromSeq: 0,
        toSeq: 1,
        sentAt: 0,
        payload: { kind: "deltas", deltas: [{ op: "row.appended", row: UNKNOWN_KIND_ROW }] },
      }),
    ).toThrow();
  });
});
