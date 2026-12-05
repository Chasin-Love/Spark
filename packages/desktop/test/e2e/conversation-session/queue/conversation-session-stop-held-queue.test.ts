import { clearAppData } from "#e2e/helpers/desktop-app";
import { waitForUpstreamNetworkCapture } from "#e2e/helpers/upstream-capture";
import {
  E2E_REPLY_TOKEN,
  clickV4Stop,
  getV4QueueAutoDrain,
  getV4QueueItems,
  prepareV4ConversationE2E,
  sendV4Prompt,
  setV4ComposerText,
  waitForV4PausedQueueSendDialog,
  waitForV4ConversationState,
  waitForV4AssistantMessageContaining,
  waitForV4ComposerText,
} from "#e2e/helpers/v4-conversation";
import {
  clickFirstQueueSendNow,
  waitForQueueContaining,
  waitForQueueCount,
} from "#e2e/helpers/conversation-session-queue";
import {
  countUpstreamRequestsContaining,
  expectNoUpstreamRequestForTextWithin,
} from "#e2e/helpers/conversation-session-network";

describe("会话区 Stop 与 Held Queue E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("stop 后应保留 queue 且默认不自动消费，立即发送才触发下一轮", async function () {
    this.timeout(150000);

    await prepareV4ConversationE2E();

    const runId = Date.now();
    const firstPrompt = `E2E_SLOW_STREAM E2E_STOP_HELD_RUNNING_${runId}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(firstPrompt);
    await waitForV4ComposerText("", "首轮发送后输入框没有清空");
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "streaming",
      "首轮发送后 chat-view 没有进入 streaming",
      30000,
    );

    // The running projection is earlier than the first model delta; wait for a real answer first, so cancelling the first send is not taken as a stream interruption.
    await waitForV4AssistantMessageContaining("deep");

    const queuedPrompt = `E2E_STOP_HELD_QUEUE_FIRST_${runId}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(queuedPrompt);
    await waitForQueueContaining(`E2E_STOP_HELD_QUEUE_FIRST_${runId}`);
    await waitForQueueCount(1);

    const secondQueuedPrompt = `E2E_STOP_HELD_QUEUE_SECOND_${runId}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(secondQueuedPrompt);
    await waitForQueueContaining(`E2E_STOP_HELD_QUEUE_SECOND_${runId}`);
    await waitForQueueCount(2);

    const thirdQueuedPrompt = `E2E_STOP_HELD_QUEUE_THIRD_${runId}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(thirdQueuedPrompt);
    await waitForQueueContaining(`E2E_STOP_HELD_QUEUE_THIRD_${runId}`);
    await waitForQueueCount(3);

    // V4's Stop control and the queue/goal projection are the current source of state; the old runtimeStatus is no longer written.
    await clickV4Stop();
    await waitForV4ConversationState(
      (snapshot) => snapshot.state !== "streaming" && snapshot.queueCount === 3,
      // Fix reason: when the stop ACK is earlier than the task terminal projection, the later queue assertion would run into
      // a runtime still wrapping up, and misjudge it as the held queue being auto-consumed or lost.
      "stop 后没有退出 streaming 并保留 3 条 queue",
      30000,
    );
    await expectNoUpstreamRequestForTextWithin(`E2E_STOP_HELD_QUEUE_FIRST_${runId}`, 900);

    const appendedPrompt = `E2E_STOP_HELD_QUEUE_APPEND_${runId}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    const appendedRequestsBefore = await countUpstreamRequestsContaining(
      `E2E_STOP_HELD_QUEUE_APPEND_${runId}`,
    );
    await sendV4Prompt(appendedPrompt);
    // B06: under a paused queue a normal send asks for confirmation first; cancel must keep the draft and the original queue.
    await waitForV4PausedQueueSendDialog();
    await browser.keys("Escape");
    await waitForV4ComposerText(appendedPrompt, "取消确认后草稿丢失");
    await waitForQueueCount(3);
    await expectNoUpstreamRequestForTextWithin(`E2E_STOP_HELD_QUEUE_APPEND_${runId}`, 900);
    expect(await countUpstreamRequestsContaining(`E2E_STOP_HELD_QUEUE_APPEND_${runId}`)).toBe(
      appendedRequestsBefore,
    );

    await setV4ComposerText("");
    const sentNowItem = await clickFirstQueueSendNow();
    expect(sentNowItem.content).toContain(`E2E_STOP_HELD_QUEUE_FIRST_${runId}`);
    // Fix reason: observing only that the request appears and the item leaves the queue would take a 500 from a missing fixture as success;
    // B08 must prove the explicit send closes out successfully, and that automatic consumption of the other paused items is not resumed.
    const sentRequest = await waitForUpstreamNetworkCapture(`E2E_STOP_HELD_QUEUE_FIRST_${runId}`);
    expect(sentRequest.statusCode).toBe(200);
    await waitForV4AssistantMessageContaining(E2E_REPLY_TOKEN);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 2,
      "立即发送没有完成，或意外消费了其余暂停项",
    );
    expect(await getV4QueueAutoDrain()).toBe(false);
    const remainingItems = await getV4QueueItems();
    expect(remainingItems.map((item) => item.text)).toEqual([
      expect.stringContaining(`E2E_STOP_HELD_QUEUE_SECOND_${runId}`),
      expect.stringContaining(`E2E_STOP_HELD_QUEUE_THIRD_${runId}`),
    ]);
    expect(await countUpstreamRequestsContaining(`E2E_STOP_HELD_QUEUE_SECOND_${runId}`)).toBe(0);
    expect(await countUpstreamRequestsContaining(`E2E_STOP_HELD_QUEUE_THIRD_${runId}`)).toBe(0);
  });
});
