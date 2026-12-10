import { describe, expect, it, vi } from "vitest";
import { MessageHistoryImpl } from "../src/agent/message-history.js";
import { createSubagentMessageSink } from "../src/subagent/message-steering.js";
import { persistSubagentMessageCommand } from "../src/runtime/methods/subagent-messages.js";
import { persistBackgroundTaskNotificationBatch } from "../src/runtime/methods/background-notifications.js";
import { formatTaskNotification } from "../src/runtime-task/notification.js";

function runtime() {
  return {
    sessionId: "parent",
    ensureContextInitialized: vi.fn(),
    messageHistory: new MessageHistoryImpl(),
    persistSyntheticUserNoticeForSession: vi.fn(),
    sessionStore: undefined,
  };
}

describe("incoming message trusted producers", () => {
  it.each([undefined, " summary "])(
    "marks coordinator messages independently of summary=%s",
    async (summary) => {
      const steerTurn = vi.fn(async () => ({
        kind: "queued" as const,
        pendingInputId: "pending",
        queueLength: 1,
        turnId: "turn" as never,
      }));
      const sink = createSubagentMessageSink({ steerTurn }, { traceContext: {} as never });
      await sink.send({ id: "message", message: "raw body", summary } as never);
      expect(steerTurn).toHaveBeenCalledWith(
        expect.objectContaining({
          inputPresentation: "coordinator_steer",
          // summary is used only for the UI preview, and the subagent receives only message.
          input: "raw body",
        }),
      );
    },
  );
  it.each([false, true])("persists peer consumption timing midTurn=%s", async (midTurn) => {
    const target = runtime();
    await persistSubagentMessageCommand.call(
      target as never,
      {
        text: "<subagent-message>raw</subagent-message>",
        traceContext: {},
        id: "command",
        agentId: "child",
      } as never,
      midTurn,
    );
    const marker = midTurn ? "subagent_reply_steer" : "subagent_reply";
    expect(target.messageHistory.toRuntimeEntries()[0]?.metadata).toEqual({
      source: "legacy_synthetic",
      inputPresentation: marker,
    });
    expect(target.persistSyntheticUserNoticeForSession).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "<subagent-message>raw</subagent-message>",
        metadata: expect.objectContaining({ inputPresentation: marker }),
      }),
    );
  });
  // Each notification of an idle whole batch is stored as one text block of the same message, and the boundary does not rely on guessing from the body; this turn's input text is still joined with "\n\n".
  // Each in-turn notification is a separate entry, which does not come in batches in production, and keeps the original join string.
  it.each([false, true])(
    "keeps a background batch raw with one marker midTurn=%s",
    async (midTurn) => {
      const target = runtime();
      const persisted = await persistBackgroundTaskNotificationBatch.call(
        target as never,
        [
          { id: "1", text: "one", traceContext: {} },
          { id: "2", text: "two", traceContext: {} },
        ] as never,
        midTurn,
      );
      const content = midTurn
        ? "one\n\ntwo"
        : [
            { type: "text", text: "one" },
            { type: "text", text: "two" },
          ];
      expect(target.messageHistory.toRuntimeEntries()).toEqual([
        {
          message: { role: "user", content },
          metadata: {
            source: "legacy_synthetic",
            inputPresentation: midTurn ? "task_notification_steer" : "task_notification",
          },
        },
      ]);
      expect(target.persistSyntheticUserNoticeForSession).toHaveBeenCalledOnce();
      expect(target.persistSyntheticUserNoticeForSession).toHaveBeenCalledWith(
        expect.objectContaining({ text: midTurn ? "one\n\ntwo" : ["one", "two"] }),
      );
      expect(persisted.text).toBe("one\n\ntwo");
    },
  );
  it.each(["local_agent", "local_bash", "local_workflow", "monitor_mcp"] as const)(
    "stores only raw notification payload for %s",
    (taskType) => {
      const text = formatTaskNotification({
        taskId: "task",
        taskType,
        status: "completed",
        summary: "done",
      });
      expect(text).toMatch(/^<task-notification>/);
      expect(text).not.toContain("[SYSTEM NOTIFICATION");
    },
  );
});
