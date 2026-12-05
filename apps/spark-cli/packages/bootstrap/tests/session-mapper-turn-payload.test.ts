// The Legacy v3 boundary: TurnStarted beyond independent telemetry attribution, and the TurnSteerQueued compatibility fields still pass through;
// a strict schema missing a declaration makes the Host drop the whole event (the Bot receives no task_run_started, and the previous-round body bleeds into the next round).
import { describe, expect, it } from "vitest";
import {
  SessionEventType,
  type EventId,
  type SessionEvent,
  type SessionId,
  type TraceId,
  type TurnId,
  type TurnStartedPayloadBase,
} from "@spark/contracts";
import { sparkSessionEventSchema } from "@spark/shared";
import { mapSessionEvent } from "../src/zcode-protocol/session-mapper.js";

function turnEvent(type: SessionEventType, payload: Record<string, unknown>): SessionEvent {
  return {
    id: `legacy-${type}` as EventId,
    sessionId: "legacy-session" as SessionId,
    turnId: "turn-1" as TurnId,
    type,
    timestamp: new Date(1_700_000_000_000),
    traceId: "legacy-trace" as TraceId,
    sequenceNumber: 1,
    payload,
  };
}

describe("legacy turn payload 映射", () => {
  it("turn.started 保留 inputOrigin、workflowLaunch 与 epilogueStart", () => {
    const mapped = mapSessionEvent(
      turnEvent(SessionEventType.TurnStarted, {
        turnNumber: 1,
        input: "hello",
        inputId: "input-1",
        inputOrigin: "mobile",
        epilogueStart: 3,
        workflowLaunch: { runId: "run-1", toolCallId: "launch-1", name: "Daily" },
      }),
    );

    expect(sparkSessionEventSchema.safeParse(mapped).error?.issues ?? []).toEqual([]);
  });

  // Required<> lists every field the CLI declares: when the CLI adds a field, compilation fails here first, forcing the App schema to sync
  // (a missing declaration makes strict validation drop the whole turn.started, happened four times). isFirstMessage is removed by the mapper,
  // see session-mapper-legacy-strip.test.ts; the App tolerance of it is covered by the next case parsing the wire protocol directly.
  it("turn.started 映射后的 CLI 全部字段都被 App strict schema 接受", () => {
    const payload: Required<TurnStartedPayloadBase> = {
      isFirstMessage: true,
      inputOrigin: "desktop",
      executionStartedAt: 1_700_000_000_000.5,
      turnNumber: 2,
      input: "hello",
      messageId: "message-1" as TurnStartedPayloadBase["messageId"] & string,
      inputId: "input-1",
      foregroundExecutionId: "execution-1",
      queryId: "query-1" as TurnStartedPayloadBase["queryId"] & string,
      inputSource: "background_task",
      inputVisibility: "user-visible",
      workflowLaunch: { runId: "run-1", toolCallId: "launch-1", name: "Daily" },
      executionKind: "agent",
      epilogueStart: 3,
      originMeta: { backgroundSource: "subagent", workId: "work-1", title: "Agent" },
      backgroundSource: "subagent",
      targetId: "target-1",
      attachments: [{ fileName: "a.png", mime: "image/png", bytes: 1 }],
      intent: { planEnabled: true },
    };

    const mapped = mapSessionEvent(turnEvent(SessionEventType.TurnStarted, { ...payload }));

    expect(sparkSessionEventSchema.safeParse(mapped).error?.issues ?? []).toEqual([]);
  });

  // Regression (2026-11-17 mac E2E, review SG-01): a CLI after 8172e49580 and before 148827e6dc sends isFirstMessage
  // verbatim on turn.started, and with the App strict schema not declaring it the whole event is dropped (Bot round bleeding, running-summary ZodError).
  // The current CLI no longer sends it (mapper removes it); the App must still accept old senders. Here the mapper is bypassed and the wire-protocol event parsed directly,
  // and with the field deleted from the schema, the true/false pair fails.
  it.each([true, false, undefined])("App strict schema 接受旧 CLI 发送的 isFirstMessage=%s", (value) => {
    const wire = mapSessionEvent(
      turnEvent(SessionEventType.TurnStarted, { turnNumber: 1, input: "hello" }),
    ) as { payload: Record<string, unknown> };
    const legacySenderEvent = {
      ...wire,
      payload: { ...wire.payload, ...(value === undefined ? {} : { isFirstMessage: value }) },
    };

    expect(sparkSessionEventSchema.safeParse(legacySenderEvent).error?.issues ?? []).toEqual([]);
  });

  it("turn.steerQueued 保留 inputPresentation 与 automationId", () => {
    const mapped = mapSessionEvent(
      turnEvent(SessionEventType.TurnSteerQueued, {
        pendingInputId: "pending-1",
        input: "next",
        inputPreview: "next",
        inputSize: 4,
        inputPresentation: "user_steer",
        automationId: "automation-1",
        targetTurnId: "turn-1",
        queueLength: 1,
      }),
    );

    expect(sparkSessionEventSchema.safeParse(mapped).error?.issues ?? []).toEqual([]);
  });
});
