import { describe, expect, it, vi } from "vitest";
import { SessionEventType, type SessionEvent } from "@spark/contracts";
import { persistHighspeedTimingOnTurnTerminal } from "../src/zcode-protocol/v4-bridge.js";

// Regression background: the turn terminal hook fires for every turn, and the projection writes model/tool durations for ordinary turns too,
// so a "return only on double undefined" guard is a dead letter - every ordinary turn terminal did one full
// sessionStore.messages() scan before returning for missing metadata.highspeed (an O(N) waste on the hot path).

function terminalEvent(): SessionEvent {
  return {
    id: "event-1",
    sessionId: "session-1",
    turnId: "turn-1",
    type: SessionEventType.TurnComplete,
    timestamp: new Date(1_700_000_000_000),
    traceId: "trace-1",
    sequenceNumber: 9,
    payload: {},
  } as unknown as SessionEvent;
}

function makeSnapshot(options: {
  highspeed: boolean;
  timing: boolean;
  fallbackAt?: number;
}): never {
  return {
    rows: {
      window: [
        {
          rowId: 1,
          turnId: "turn-1",
          entityId: "user-entity-1",
          createdAt: 1,
          createdAtSeq: 1,
          kind: "userInput",
          text: "加速这一轮",
          origin: "realUser",
          sourceCommandId: "cmd-1",
          ...(options.highspeed
            ? {
                highspeed: {
                  schemaVersion: 1,
                  cardId: "hsc-guard-1",
                  taskId: "session-1",
                  provider: "zai",
                  model: "glm-5",
                  issuedAt: 1,
                  expiresAt: 2,
                  ...(options.fallbackAt !== undefined ? { fallbackAt: options.fallbackAt } : {}),
                },
              }
            : {}),
        },
        {
          rowId: 2,
          turnId: "turn-1",
          entityId: "turn-entity-1",
          createdAt: 2,
          createdAtSeq: 2,
          kind: "turnHeader",
          origin: "userInput",
          sourceCommandId: "cmd-1",
          state: "completedSuccess",
          startedAt: 1,
          endedAt: 2,
          ...(options.timing ? { modelDurationMs: 1_000, toolDurationMs: 500 } : {}),
        },
      ],
      totalCount: 2,
      firstRowId: 1,
    },
  } as never;
}

function makeContext(messages: ReturnType<typeof vi.fn>): never {
  return {
    sessions: new Map([["session-1", { eventStore: {}, traceContext: { traceId: "trace-1" } }]]),
    deps: { sessionStore: { messages } },
    v4Gateway: undefined,
    logger: { warn: vi.fn() },
  } as never;
}

describe("highspeed turn terminal persistence guard", () => {
  it("普通 turn（user row 无 highspeed 身份，即使带耗时字段）不得触发 messages 全量扫描", () => {
    const messages = vi.fn(async () => []);
    persistHighspeedTimingOnTurnTerminal(
      makeContext(messages),
      "session-1",
      terminalEvent(),
      makeSnapshot({ highspeed: false, timing: true }),
    );
    expect(messages).not.toHaveBeenCalled();
  });

  it("加速 turn 终态仍进入持久化扫描链路", () => {
    const messages = vi.fn(async () => []);
    persistHighspeedTimingOnTurnTerminal(
      makeContext(messages),
      "session-1",
      terminalEvent(),
      makeSnapshot({ highspeed: true, timing: true }),
    );
    expect(messages).toHaveBeenCalledWith({ sessionID: "session-1" });
  });

  it("加速 turn 终态把 live 投影里的 fallbackAt 一并交给持久化", async () => {
    // CR-02 regression: fallbackAt exists only in the live projection; if the terminal state does not write it into the transcript with metadata,
    // HighspeedMetricsUpdated overwrites the row with a payload lacking fallbackAt, and cold hydration cannot recover it either.
    const highspeed = {
      schemaVersion: 1,
      cardId: "hsc-guard-1",
      taskId: "session-1",
      provider: "zai",
      model: "glm-5",
      issuedAt: 1,
      expiresAt: 2,
    };
    let saved: Record<string, unknown> | undefined;
    const messages = vi.fn(async () => [
      {
        info: {
          id: "user-1",
          sessionID: "session-1",
          role: "user",
          time: { created: 1 },
          agent: "default",
          model: { providerID: "zai", modelID: "glm-5" },
          metadata: { highspeed, conversationInputIntent: { sourceCommandId: "cmd-1", highspeed } },
        },
        parts: [],
      },
    ]);
    const context = {
      sessions: new Map([
        [
          "session-1",
          {
            eventStore: {
              getLatestSequenceNumber: vi.fn(async () => 0),
              append: vi.fn(async (event: unknown) => event),
            },
            traceContext: { traceId: "trace-1" },
          },
        ],
      ]),
      deps: {
        sessionStore: {
          messages,
          saveMessage: vi.fn(async (info: { metadata?: Record<string, unknown> }) => {
            saved = info.metadata;
          }),
        },
      },
      v4Gateway: undefined,
      logger: { warn: vi.fn() },
    } as never;

    persistHighspeedTimingOnTurnTerminal(
      context,
      "session-1",
      terminalEvent(),
      makeSnapshot({ highspeed: true, timing: true, fallbackAt: 1_700_000_301_000 }),
    );

    await vi.waitFor(() => expect(saved).toBeDefined());
    expect(saved?.highspeed).toMatchObject({
      fallbackAt: 1_700_000_301_000,
      modelDurationMs: 1_000,
      toolDurationMs: 500,
    });
  });
});
