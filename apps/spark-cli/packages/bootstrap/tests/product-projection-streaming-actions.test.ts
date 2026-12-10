// Streaming appends do not recompute command actions (docs/v4-refactor/02-projection.md "When command actions materialize").
//
// Two things pinned:
// 1. Which events skip materializeCommandRowActions: appends to an already-open streaming row where this event reduction result is only
//    row.delta or empty; appends carrying other increments (like a state.updated clearing apiRetry) materialize as usual.
//    Locked by the per-event assertion of "was materialization called".
// 2. Skipping does not change the output: compare delta, snapshot and edit target per event against a reference projection that materializes every event.
//    It catches regressions that "only produce row.delta but rewrite side tables" changing canEdit or history-round canFork; in in-flight
//    rounds canRetry, canRewindFiles and the current-round canFork are closed anyway, and how tight the criterion is is locked by item 1.
import { describe, expect, it, vi } from "vitest";
import {
  SessionEventType,
  type EventId,
  type SessionEvent,
  type SessionEventType as SessionEventTypeUnion,
  type SessionId,
  type TraceId,
  type TurnId,
} from "@spark/contracts";
import type { ConversationDelta, ConversationSnapshot } from "@spark/shared/forge-protocol-v4";
import { ProductProjection } from "../src/forge-protocol-v4/index.js";

const BASE_TIMESTAMP_MS = 1_700_000_000_000;
const USAGE = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const HISTORY_TURNS = 3;
const LIVE_TURN_ID = "turn-live";
const ACTION_KEYS = ["canEdit", "canRetry", "canFork", "canRewindFiles"];
const STREAMING_APPEND_KINDS = ["reasoning_delta", "text_delta", "tool_input_delta"];

/** The causes of an append with an empty reduction result: a raw stream arriving after tool input finalized, or a file-tool preview throttled. */
type EmptyAppendReason = "finalized" | "throttled";
const EMPTY_APPEND_REASONS: EmptyAppendReason[] = ["finalized", "throttled"];

class EventLog {
  private seq = 0;
  readonly events: SessionEvent[] = [];

  push(
    type: SessionEventTypeUnion,
    payload: unknown,
    opts: { turnId?: string; timestampMs?: number } = {},
  ): SessionEvent {
    this.seq += 1;
    const event: SessionEvent = {
      id: `event-${this.seq}` as EventId,
      sessionId: "session-1" as SessionId,
      turnId: opts.turnId as TurnId | undefined,
      type,
      timestamp: new Date(opts.timestampMs ?? BASE_TIMESTAMP_MS + this.seq * 1000),
      traceId: "trace-1" as TraceId,
      sequenceNumber: this.seq,
      payload,
    };
    this.events.push(event);
    return event;
  }
}

/** The test observes and controls materialization only through these two private methods; it depends on no other internal state. */
type ActionMaterialization = {
  materializeCommandRowActions: (...args: unknown[]) => unknown;
  shouldMaterializeCommandRowActions: (...args: unknown[]) => boolean;
};

function internals(projection: ProductProjection): ActionMaterialization {
  return projection as unknown as ActionMaterialization;
}

function userMessageId(turn: number | string): string {
  return `message-user-${turn}`;
}

/**
 * Compare per event the skip-materializing projection against the always-materializing reference, asserting only events in skipped skip the call.
 * Return the tested projection delta and snapshot after each event, plus the action keys that appeared, for cases to assert further.
 */
function replayAgainstReference(
  events: readonly SessionEvent[],
  skipped: ReadonlySet<string>,
  userEntityIds: readonly string[],
): {
  deltasByEventId: Map<string, ConversationDelta[]>;
  snapshotByEventId: Map<string, ConversationSnapshot>;
  seenActions: Set<string>;
} {
  const subject = new ProductProjection("session-1", "epoch-1");
  const reference = new ProductProjection("session-1", "epoch-1");
  vi.spyOn(internals(reference), "shouldMaterializeCommandRowActions").mockReturnValue(true);
  const materialize = vi.spyOn(internals(subject), "materializeCommandRowActions");
  const deltasByEventId = new Map<string, ConversationDelta[]>();
  const snapshotByEventId = new Map<string, ConversationSnapshot>();
  const seenActions = new Set<string>();

  for (const event of events) {
    const callsBefore = materialize.mock.calls.length;
    const deltas = subject.applyEvent(event);
    deltasByEventId.set(event.id, deltas);
    snapshotByEventId.set(event.id, subject.getSnapshot());
    expect(deltas, event.id).toEqual(reference.applyEvent(event));
    expect(subject.getSnapshot(), event.id).toEqual(reference.getSnapshot());
    for (const entityId of userEntityIds) {
      expect(subject.resolveEditTargetByEntityId(entityId), `${event.id} ${entityId}`).toEqual(
        reference.resolveEditTargetByEntityId(entityId),
      );
    }
    const materialized = materialize.mock.calls.length > callsBefore;
    expect(materialized, event.id).toBe(!skipped.has(event.id));
    for (const row of subject.getSnapshot().rows.window) {
      for (const key of Object.keys(row.actions ?? {})) seenActions.add(key);
    }
  }
  return { deltasByEventId, snapshotByEventId, seenActions };
}

/** A completed history round: real user input, a body with messageId, file changes - giving all four actions their inputs. */
function pushHistoryTurn(log: EventLog, turn: number, skipped: Set<string>): void {
  const turnId = `turn-${turn}`;
  log.push(
    SessionEventType.TurnStarted,
    { turnNumber: turn, input: `问题 ${turn}`, messageId: userMessageId(turn) },
    { turnId },
  );
  log.push(
    SessionEventType.ModelStreaming,
    { kind: "text_start", delta: "", done: false, assistantMessageId: `message-assistant-${turn}` },
    { turnId },
  );
  const textDelta = log.push(
    SessionEventType.ModelStreaming,
    { kind: "text_delta", delta: `回答 ${turn}`, done: false },
    { turnId },
  );
  skipped.add(textDelta.id);
  log.push(
    SessionEventType.ModelStreaming,
    { kind: "text_end", delta: "", done: false },
    { turnId },
  );
  log.push(
    SessionEventType.ModelComplete,
    {
      content: `回答 ${turn}`,
      stopReason: "stop",
      querySource: "main_turn",
      contextWindow: 200_000,
      usage: USAGE,
      fileChanges: {
        files: 1,
        additions: 2,
        deletions: 1,
        items: [{ path: `/work/${turn}.ts`, additions: 2, deletions: 1, writeCount: 1 }],
      },
    },
    { turnId },
  );
  log.push(
    SessionEventType.TurnComplete,
    {
      response: `回答 ${turn}`,
      tokenCount: 2,
      toolCallCount: 0,
      duration: 1,
      resultType: "success",
    },
    { turnId },
  );
}

/**
 * An in-flight round: reasoning, body, ordinary-tool and file-tool streaming inputs, interleaved with boundary events.
 * Events expected to skip materialization go into skipped; those with empty reduction results go into emptyAppends by cause.
 */
function pushLiveTurn(
  log: EventLog,
  skipped: Set<string>,
  emptyAppends: Map<string, EmptyAppendReason>,
): void {
  const turnId = LIVE_TURN_ID;
  const stream = (payload: Record<string, unknown>, timestampMs?: number) =>
    log.push(
      SessionEventType.ModelStreaming,
      { delta: "", done: false, ...payload },
      { turnId, timestampMs },
    );
  const skip = (payload: Record<string, unknown>, timestampMs?: number) => {
    const event = stream(payload, timestampMs);
    skipped.add(event.id);
    return event;
  };
  const skipEmpty = (
    reason: EmptyAppendReason,
    payload: Record<string, unknown>,
    timestampMs?: number,
  ) => {
    emptyAppends.set(skip(payload, timestampMs).id, reason);
  };

  log.push(
    SessionEventType.TurnStarted,
    { turnNumber: HISTORY_TURNS + 1, input: "当前问题", messageId: userMessageId("live") },
    { turnId },
  );
  stream({ kind: "reasoning_start" });
  skip({ kind: "reasoning_delta", delta: "先想" });
  skip({ kind: "reasoning_delta", delta: "再想" });
  stream({ kind: "reasoning_end" });
  stream({ kind: "text_start", assistantMessageId: "message-assistant-live-1" });
  skip({ kind: "text_delta", delta: "正在" });
  skip({ kind: "text_delta", delta: "处理" });
  skip({ kind: "text_delta", delta: "。" });
  stream({ kind: "text_end" });

  stream({ kind: "tool_input_start", toolCallId: "tc-bash", toolName: "Bash" });
  skip({ kind: "tool_input_delta", delta: '{"command":', toolCallId: "tc-bash" });
  skip({ kind: "tool_input_delta", delta: '"ls"}', toolCallId: "tc-bash" });
  stream({
    kind: "tool_call",
    done: true,
    input: { command: "ls" },
    toolCallId: "tc-bash",
    toolName: "Bash",
  });
  // A raw stream arriving after tool input finalized: still an append to the registered tool row, reduction result empty.
  skipEmpty("finalized", { kind: "tool_input_delta", delta: " ", toolCallId: "tc-bash" });
  log.push(
    SessionEventType.ToolCallScheduled,
    {
      toolCallId: "tc-bash",
      toolName: "Bash",
      input: { command: "ls" },
      schedule: { parallelGroups: [["tc-bash"]], executionOrder: ["tc-bash"] },
    },
    { turnId },
  );
  log.push(
    SessionEventType.ToolCallStarted,
    { toolCallId: "tc-bash", toolName: "Bash", startedAt: new Date(BASE_TIMESTAMP_MS) },
    { turnId },
  );
  log.push(
    SessionEventType.ToolCallResult,
    { toolCallId: "tc-bash", result: { success: true, content: "ok" }, duration: 10 },
    { turnId },
  );

  // File-tool previews throttle by time: the latter two share the first one timestamp, landing inside the throttle interval, reduction result empty.
  stream({ kind: "tool_input_start", toolCallId: "tc-write", toolName: "Write" });
  const firstWriteDelta = skip({
    kind: "tool_input_delta",
    delta: '{"file_path":"/work/b.ts",',
    toolCallId: "tc-write",
  });
  const throttledAt = firstWriteDelta.timestamp.getTime();
  skipEmpty(
    "throttled",
    { kind: "tool_input_delta", delta: '"content":', toolCallId: "tc-write" },
    throttledAt,
  );
  skipEmpty(
    "throttled",
    { kind: "tool_input_delta", delta: '"x"}', toolCallId: "tc-write" },
    throttledAt,
  );
  stream({ kind: "tool_input_end", toolCallId: "tc-write" });
  stream({
    kind: "tool_call",
    done: true,
    input: { file_path: "/work/b.ts", content: "x" },
    toolCallId: "tc-write",
    toolName: "Write",
  });

  // A text_delta without text_start opens a new row, not an append to an open row.
  stream({ kind: "text_delta", delta: "完成" });
  stream({ kind: "text_end" });
  log.push(
    SessionEventType.ModelComplete,
    {
      content: "完成",
      stopReason: "stop",
      querySource: "main_turn",
      contextWindow: 200_000,
      usage: USAGE,
      fileChanges: {
        files: 1,
        additions: 1,
        deletions: 0,
        items: [{ path: "/work/b.ts", additions: 1, deletions: 0, writeCount: 1 }],
      },
    },
    { turnId },
  );
  log.push(
    SessionEventType.TurnComplete,
    { response: "完成", tokenCount: 2, toolCallCount: 2, duration: 1, resultType: "success" },
    { turnId },
  );
  // A delta arriving after the round ended is rejected, not an append to an open row.
  stream({ kind: "text_delta", delta: "迟到" });
}

function pushCompact(log: EventLog): void {
  log.push(SessionEventType.CompactStarted, {
    operationId: "compact-1",
    messageId: "compact-message",
    status: "started",
    trigger: "manual",
    display: "separator",
  });
  log.push(SessionEventType.CompactCompleted, {
    operationId: "compact-1",
    messageId: "compact-message",
    status: "completed",
    trigger: "manual",
    display: "separator",
  });
}

function streamingKind(event: SessionEvent): string {
  return String((event.payload as { kind?: unknown }).kind);
}

describe("命令 actions 的物化时机", () => {
  it("只跳过对已打开流式行的追加，逐事件输出与总是物化的参考投影相同", () => {
    const log = new EventLog();
    const skipped = new Set<string>();
    const emptyAppends = new Map<string, EmptyAppendReason>();
    log.push(SessionEventType.SessionCreated, { mode: "default", contextWindow: 200_000 });
    for (let turn = 1; turn <= HISTORY_TURNS; turn += 1) pushHistoryTurn(log, turn, skipped);
    pushLiveTurn(log, skipped, emptyAppends);
    pushCompact(log);
    const userEntityIds = [
      ...Array.from({ length: HISTORY_TURNS }, (_, index) => userMessageId(index + 1)),
      userMessageId("live"),
    ];

    const { deltasByEventId, seenActions } = replayAgainstReference(
      log.events,
      skipped,
      userEntityIds,
    );

    // Appends with empty reduction results are truly empty, with both causes present: if the throttle interval or late handling changes, this coverage is not quietly lost.
    for (const eventId of emptyAppends.keys()) {
      expect(deltasByEventId.get(eventId), eventId).toEqual([]);
    }
    expect([...new Set(emptyAppends.values())].sort()).toEqual(EMPTY_APPEND_REASONS);
    // All three streaming-append kinds were skipped at least once.
    const skippedKinds = new Set(
      log.events.filter((event) => skipped.has(event.id)).map(streamingKind),
    );
    expect([...skippedKinds].sort()).toEqual(STREAMING_APPEND_KINDS);
    // The corpus truly made all four actions appear; the comparison does not pass on all-empty actions.
    expect([...seenActions]).toEqual(expect.arrayContaining(ACTION_KEYS));
  });

  it("流式追加附带 state.updated（清除 apiRetry）时照常物化", () => {
    const log = new EventLog();
    const turnId = "turn-retry";
    log.push(SessionEventType.SessionCreated, { mode: "default", contextWindow: 200_000 });
    log.push(
      SessionEventType.TurnStarted,
      { turnNumber: 1, input: "触发模型请求", messageId: userMessageId("retry") },
      { turnId },
    );
    log.push(
      SessionEventType.ModelStreaming,
      { kind: "text_start", delta: "", done: false, assistantMessageId: "message-assistant-retry" },
      { turnId },
    );
    const beforeRetry = log.push(
      SessionEventType.ModelStreaming,
      { kind: "text_delta", delta: "部分", done: false },
      { turnId },
    );
    const scheduled = log.push(
      SessionEventType.ModelNetworkStatus,
      {
        timestamp: "2026-10-29T00:00:00.000Z",
        traceId: "trace-1",
        requestId: "request-retry",
        model: { providerId: "bigmodel", modelId: "glm-5.2" },
        transport: "sse",
        attempt: 1,
        maxAttempts: 11,
        type: "model_retry_scheduled",
        delayMs: 2_000,
        nextAttempt: 2,
        reason: "rate_limited",
        message: "rate limited",
        statusCode: 429,
      },
      { turnId },
    );
    const recovered = log.push(
      SessionEventType.ModelStreaming,
      { kind: "text_delta", delta: "恢复", done: false },
      { turnId },
    );

    const { deltasByEventId, snapshotByEventId } = replayAgainstReference(
      log.events,
      new Set([beforeRetry.id]),
      [userMessageId("retry")],
    );

    // After retry scheduling, apiRetry has a value, and this append clears it: the reduction result is not only row.delta, so it must materialize
    // (checked by the call assertion inside the comparison).
    expect(snapshotByEventId.get(scheduled.id)?.control.apiRetry).toMatchObject({
      reasonCode: "fault.provider.rateLimited",
    });
    expect(snapshotByEventId.get(recovered.id)?.control.apiRetry).toBeNull();
    const recoveredOps = (deltasByEventId.get(recovered.id) ?? []).map((delta) => delta.op);
    expect(recoveredOps).toEqual(expect.arrayContaining(["row.delta", "state.updated"]));
  });
});
