// Synthesis of originMeta for a batch round (docs/dynamic-workflow/transcript-and-notifications.md "The pipeline and cold restore").
//
// A single notification: originMeta is passed through whole, and the manifest payload (workflowNotification) rides along for free.
// A batch round (several notifications merged into one round, the title synthesized as `a · b · +N`): workflowNotification is **deliberately dropped** -
// the correspondence "one round <-> one manifest" does not hold under batching, and misreporting the first one's payload is worse than the whole round falling back to a bare title line.
// This discipline is pinned by a test, to guard against a later regression of "merging the payload too while at it".
import { describe, expect, it } from "vitest";
import { createRootTraceContext, createSessionId } from "@spark/contracts";
import type { BackgroundResultOriginMeta } from "@spark/contracts";
import { resolveBackgroundTaskNotificationOriginMeta } from "../src/runtime/methods/background-notifications.js";
import {
  createRuntimeCommandId,
  type TaskNotificationRuntimeCommand,
} from "../src/runtime/command-queue.js";

function makeCommand(originMeta?: BackgroundResultOriginMeta): TaskNotificationRuntimeCommand {
  return {
    branchGeneration: 0,
    createdAt: new Date(),
    id: createRuntimeCommandId(),
    mode: "task-notification",
    priority: "next",
    source: "background_task",
    text: "notification body",
    traceContext: createRootTraceContext({ sessionId: createSessionId("bg-notif-test") }),
    ...(originMeta ? { originMeta } : {}),
  };
}

const workflowOriginMeta: BackgroundResultOriginMeta = {
  backgroundSource: "workflow",
  title: "nightly audit",
  workId: "dwfrun-1",
  workflowNotification: {
    kind: "terminal",
    status: "completed",
    summary: "nightly audit",
    result: "done",
    resultForm: "prose",
  },
};

describe("resolveBackgroundTaskNotificationOriginMeta", () => {
  it("单条：originMeta 整体透传，manifest 载荷保留", () => {
    const resolved = resolveBackgroundTaskNotificationOriginMeta([makeCommand(workflowOriginMeta)]);
    expect(resolved).toEqual(workflowOriginMeta);
  });

  it("批量轮：合成 title，刻意丢弃 workflowNotification（退回三基字段）", () => {
    const resolved = resolveBackgroundTaskNotificationOriginMeta([
      makeCommand(workflowOriginMeta),
      makeCommand({
        backgroundSource: "workflow",
        title: "hourly sweep",
        workId: "dwfrun-2",
        workflowNotification: {
          kind: "escalation",
          qid: "dwfq-2",
          actor: "poet",
          question: "继续吗？",
        },
      }),
    ]);
    // Reuse the first task's display anchor, with the title synthesized as `a · b`.
    expect(resolved).toEqual({
      backgroundSource: "workflow",
      title: "nightly audit · hourly sweep",
      workId: "dwfrun-1",
    });
    // The payload must not ride along with a batch round - "one round, one manifest" does not hold under batching.
    expect(resolved?.workflowNotification).toBeUndefined();
  });
});
