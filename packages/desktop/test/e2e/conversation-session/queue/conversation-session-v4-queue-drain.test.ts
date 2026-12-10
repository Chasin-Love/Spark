// catalog C02 (queueAutoDrain) + queuedPromptMessagePreserved acceptance (case catalog campaign).
// Evidence layer L3: enqueue while running -> after the current stream ends the runtime auto-drains the queue head (the second roundtrip
// of the same turn) -> the queued text must land in the timeline as a visible user row (live projection fix regression,
// see the fix(protocol-v4) heldQueueDisposition/drained user row commit), and the reply appears and the queue empties.
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  getV4QueueItems,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4QueueCount,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("v4 catalog C02：queue 自动消费与消息保留", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("running 中入队 → 自动 drain → 排队文本落为可见 user row + 回复出现", async () => {
    await prepareV4ConversationE2E();

    // The first turn is an 8s slow stream, leaving an enqueue window
    await sendV4Prompt("E2E_V4_DRAIN_SLOW 慢慢回答");
    await waitForV4TimelineContaining("V4_DRAIN_STREAMING", 45000);
    await waitForV4Pane(
      (s) => s.canStop && s.sessionId !== "draft" && s.sessionId !== null,
      "首轮没有进入 running（canStop）",
      45000,
    );

    // Enqueue one while running (autoDrain defaults to true)
    await sendV4Prompt("E2E_V4_DRAIN_Q1 排队等答的问题");
    await waitForV4QueueCount(1, 30000);

    // After the slow stream ends it auto-drains: the reply appears
    await waitForV4TimelineContaining("V4_DRAIN_Q1_REPLY", 60000);
    await waitForV4QueueCount(0, 15000);

    // queuedPromptMessagePreserved: the drained queued text must stay in the visible history (user row),
    // and must not vanish from the queue leaving only the assistant reply.
    const snapshot = await waitForV4Pane(
      (s) => s.timelineText.includes("E2E_V4_DRAIN_Q1"),
      "drained 排队文本没有以可见 user row 落入 timeline",
      15000,
    );
    expect(snapshot.timelineText).toContain("V4_DRAIN_Q1_REPLY");
    expect(await getV4QueueItems()).toHaveLength(0);

    // The whole turn wraps up
    await waitForV4Pane((s) => !s.canStop, "drain 后没有回到 idle", 45000);
  });
});
