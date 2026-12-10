// M4 gate: sendQueuedNow (catalog group B).
// Evidence layer L3: enqueue one item during a running turn -> click "Send now" -> the sendQueuedNow command ->
// v4-bridge: read the original text -> remove from the queue -> stop the current turn -> resend with the original text (stop barrier) ->
// the item is consumed as a new turn, and the reply appears. This proves the whole chain of stop-barrier + immediate consumption.
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  clickV4QueueItemSendNow,
  getV4QueueItems,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4QueueCount,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

import {
  beginConversationTelemetryCapture,
  waitForConversationReportInventory,
} from "#e2e/helpers/conversation-telemetry-parity-capture";

describe("v4 M4 门禁：sendQueuedNow", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("running 中入队 → 立即发送 → stop 当前 + 该项以新 turn 消费", async () => {
    await prepareV4ConversationE2E();
    const capture = await beginConversationTelemetryCapture();

    await sendV4Prompt("E2E_V4_SENDNOW_SLOW 慢慢回答");
    await waitForV4TimelineContaining("V4_SENDNOW_STREAMING", 45000);
    await waitForV4Pane(
      (s) => s.canStop && s.sessionId !== "draft" && s.sessionId !== null,
      "首轮没有进入 running（canStop）",
      45000,
    );

    await sendV4Prompt("E2E_V4_SENDNOW_ITEM 立即发我");
    await waitForV4QueueCount(1, 30000);
    const before = await getV4QueueItems();
    const queueItemId = before[0]!.queueItemId;

    // Send this queue item now -> stop the current one + consume this item
    const clicked = await clickV4QueueItemSendNow(queueItemId);
    expect(clicked).toBe(true);

    // The queue is cleared (the item is consumed) + the reply of this item appears
    await waitForV4QueueCount(0, 30000);
    await waitForV4TimelineContaining("V4_SENDNOW_ITEM_REPLY", 60000);
    expect(await getV4QueueItems()).toHaveLength(0);
    await waitForV4Pane((state) => !state.canStop, "排队消息未结束", 45000);
    const reports = await waitForConversationReportInventory(capture, { message_completion: 2 });
    const completions = reports.filter((report) => report.element_name === "message_completion");
    expect(completions).toHaveLength(2);
    expect(completions.map((report) => report.event_extra_detail)).toEqual([
      expect.objectContaining({
        is_first_message: "1",
        send_mode: "direct",
        ttft_input_tokens: "",
        ttft_cached_input_tokens: "",
        ttft_output_kind: "text",
      }),
      expect.objectContaining({
        is_first_message: "0",
        send_mode: "queued",
        ttft_output_kind: "text",
      }),
    ]);
    expect(completions[0]!.talk_id).toBe(completions[1]!.talk_id);
    expect(completions[0]!.message_id).not.toBe(completions[1]!.message_id);
  });
});
