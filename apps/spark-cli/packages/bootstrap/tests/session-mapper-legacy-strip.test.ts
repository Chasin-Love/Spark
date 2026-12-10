// The boundary of Legacy v1 session events (session-mapper.ts): fields added later in CLI events must be stripped at the source, never leaking into the App strict schema.
// Regression evidence (2026-11-06 PLM-JARVIS-2 runtime evidence; the example plugin Jarvis has moved out to the marketplace repo and that E2E was deleted,
// so the test here guards the regression): the App readSession(view:"summary") reads events via session/events, and whole-page safeParse fails -
// tool.updated(started) gained readOnly, sideEffectScope, and permission.requested gained fullAccessSupported.
// A running session that called tools could therefore not read executionId and could not be interrupted.
import { describe, expect, it } from "vitest";
import {
  SessionEventType,
  type EventId,
  type SessionEvent,
  type SessionId,
  type ToolCallId,
  type TraceId,
} from "@spark/contracts";
import { sparkSessionEventSchema, type SparkDeliveryKind } from "@spark/shared";
import { mapSessionEvent } from "../src/forge-protocol/session-mapper.js";

function event(type: SessionEvent["type"], payload: Record<string, unknown>): SessionEvent {
  return {
    id: "legacy-strip-event" as EventId,
    sessionId: "legacy-strip-session" as SessionId,
    type,
    timestamp: new Date(1_700_000_000_000),
    traceId: "legacy-strip-trace" as TraceId,
    sequenceNumber: 1,
    payload,
  } as SessionEvent;
}

describe("legacy 会话事件剥掉后加的字段", () => {
  it.each([undefined, "desktop-continuous", "web-remote-replayable"] as const)(
    "turn.started 不向 %s 透出首条归因，内部事件保持不变",
    (deliveryKind: SparkDeliveryKind | undefined) => {
      for (const isFirstMessage of [undefined, true, false]) {
        const source = event(SessionEventType.TurnStarted, {
          turnNumber: 1,
          input: "hello",
          foregroundExecutionId: "execution-1",
          ...(isFirstMessage === undefined ? {} : { isFirstMessage }),
        });
        const mapped = mapSessionEvent(source, deliveryKind);

        expect(sparkSessionEventSchema.safeParse(mapped).success).toBe(true);
        expect(mapped.payload).not.toHaveProperty("isFirstMessage");
        expect(mapped.payload).toMatchObject({ foregroundExecutionId: "execution-1" });
        expect(source.payload).toEqual({
          turnNumber: 1,
          input: "hello",
          foregroundExecutionId: "execution-1",
          ...(isFirstMessage === undefined ? {} : { isFirstMessage }),
        });
      }
    },
  );

  it("tool.updated(started) 不带 readOnly 与 sideEffectScope，整条事件过 strict schema", () => {
    const mapped = mapSessionEvent(
      event(SessionEventType.ToolCallStarted, {
        toolCallId: "tc-started" as ToolCallId,
        toolName: "ListSessions",
        startedAt: new Date(1_700_000_000_500),
        readOnly: true,
        sideEffectScope: "session",
      }),
    );

    expect(sparkSessionEventSchema.safeParse(mapped).success).toBe(true);
    expect(mapped.payload).not.toHaveProperty("readOnly");
    expect(mapped.payload).not.toHaveProperty("sideEffectScope");
    expect(mapped.payload).toMatchObject({ kind: "started", toolCallId: "tc-started" });
  });

  it("permission.requested 不带 fullAccessSupported，整条事件过 strict schema", () => {
    const mapped = mapSessionEvent(
      event(SessionEventType.PermissionRequested, {
        requestId: "req-full-access",
        toolCallId: "tc-full-access" as ToolCallId,
        toolName: "SendToSession",
        riskLevel: "medium",
        reason: "sendToSession",
        input: { sessionId: "sess_target", prompt: "hi" },
        fullAccessSupported: true,
      }),
    );

    expect(sparkSessionEventSchema.safeParse(mapped).success).toBe(true);
    expect(mapped.payload).not.toHaveProperty("fullAccessSupported");
    expect(mapped.payload).toMatchObject({
      toolCallId: "tc-full-access",
      toolName: "SendToSession",
    });
  });
});
