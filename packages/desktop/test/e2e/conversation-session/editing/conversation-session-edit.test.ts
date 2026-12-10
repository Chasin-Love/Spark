import { clearAppData } from "#e2e/helpers/desktop-app";
import { waitForUpstreamNetworkCapture } from "#e2e/helpers/upstream-capture";
import {
  E2E_REPLY_TOKEN,
  assertVisibleV4UserMessagesNotContaining,
  clickV4Stop,
  clickV4QueueItemSendNow,
  prepareV4ConversationE2E,
  sendV4Prompt,
  startNewV4Draft,
  setV4ComposerText,
  clickV4Send,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
  waitForV4ComposerText,
  waitForV4UserMessageContaining,
  waitForLatestV4CommandAck,
} from "#e2e/helpers/v4-conversation";
import {
  buildReadonlyToolPrompt,
  ensureReadonlyToolFixtureFile,
} from "#e2e/helpers/conversation-session-readonly-tool";
import {
  countUpstreamRequestsContaining,
  expectNoUpstreamRequestForTextWithin,
  waitForUpstreamRequestContaining,
} from "#e2e/helpers/conversation-session-network";
import { editV4UserMessageContaining as editUserMessageContaining } from "#e2e/helpers/v4-message-actions";
import { getV4MessageAction, waitForV4MessageAction } from "#e2e/helpers/v4-message-actions";
import {
  getQueueItems,
  waitForQueueContaining,
  waitForQueueCount,
} from "#e2e/helpers/conversation-session-queue";
import { waitForCompactMarkerStatus } from "#e2e/helpers/conversation-session-compact";
import { waitForToastContaining } from "#e2e/helpers/conversation-session-toast";

const COMPACT_REQUEST_SENTINEL = "CRITICAL: Respond with TEXT ONLY";
const COMPACT_DUPLICATE_BLOCKED_TOAST_TEXTS = [
  "A compaction is already running or queued.",
  "已有压缩任务正在运行或排队。",
];
const EDIT_INTERRUPTED_SOURCE_REPLY_PREFIX = "deep";
const EDIT_INTERRUPTED_RERUN_REPLY_TOKEN = "upstream-e2e-edit-rerun-ok";

describe("会话区 Edit User Query E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("user query edit 应立即重跑；held queue 存在时仍保留 queue，running latest edit 可抢占", async function () {
    this.timeout(220000);

    await prepareV4ConversationE2E();
    // Reason: the old aggregate helper implicitly created a read-only file; the V4 case explicitly keeps the tool-execution precondition.
    await ensureReadonlyToolFixtureFile();

    const runId = Date.now();
    const originalPrompt = `E2E_EDIT_ORIGINAL_${runId}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(originalPrompt);
    await waitForUpstreamNetworkCapture(`E2E_EDIT_ORIGINAL_${runId}`);
    await waitForV4AssistantMessageContaining(E2E_REPLY_TOKEN);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
      "edit 前首轮没有完成",
      90000,
    );

    expect((await getV4MessageAction("assistant", "edit", E2E_REPLY_TOKEN))?.exists).not.toBe(true);

    const editedPrompt = buildReadonlyToolPrompt(`E2E_EDIT_RERUN_${runId}`);
    await editUserMessageContaining(`E2E_EDIT_ORIGINAL_${runId}`, editedPrompt);
    // Already reproduced: a single click then resync with no model request; record the ACK, and do not attribute a command rejection to a missing model response.
    const editAck = await waitForLatestV4CommandAck("editUserQuery");
    if (editAck.status !== "accepted") {
      throw new Error(`首次编辑提交未接纳: ${JSON.stringify(editAck)}`);
    }
    await waitForV4ComposerText("", "edit 提交后输入框没有清空");
    await waitForUpstreamNetworkCapture(`E2E_EDIT_RERUN_${runId}`);
    await waitForV4UserMessageContaining(`E2E_EDIT_RERUN_${runId}`);
    await assertVisibleV4UserMessagesNotContaining(`E2E_EDIT_ORIGINAL_${runId}`);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
      "edit 重跑完成后会话没有回到 idle",
      90000,
    );

    await startNewV4Draft();

    const slowPrompt = `E2E_SLOW_STREAM E2E_EDIT_HELD_RUNNING_${runId}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(slowPrompt);
    await waitForV4ComposerText("", "held queue 场景首轮发送后输入框没有清空");
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "streaming",
      "held queue 场景首轮没有进入 streaming",
      30000,
    );

    const heldPrompt = `E2E_EDIT_HELD_QUEUE_${runId}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(heldPrompt);
    await waitForQueueContaining(`E2E_EDIT_HELD_QUEUE_${runId}`);
    const heldQueue = await waitForQueueCount(1);
    const heldQueueItemId = heldQueue[0]?.id;
    expect(heldQueueItemId).toBeTruthy();

    await clickV4Stop();
    await waitForV4ConversationState(
      (snapshot) => snapshot.state !== "streaming" && snapshot.queueCount === 1,
      "stop 后没有保留 held queue",
      30000,
    );
    await expectNoUpstreamRequestForTextWithin(`E2E_EDIT_HELD_QUEUE_${runId}`, 900);

    // Reason for the fix: the edit rerun must hit the case-local controlled stream exactly;
    // otherwise it falls back to the legacy 90.2s slow stream, and is misreported as a product bug at the 90s wait boundary.
    const heldEditPrompt = `E2E_SLOW_STREAM E2E_EDIT_HELD_RERUN_${runId}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await editUserMessageContaining(`E2E_EDIT_HELD_RUNNING_${runId}`, heldEditPrompt);
    await waitForUpstreamRequestContaining(`E2E_EDIT_HELD_RERUN_${runId}`);
    await waitForV4UserMessageContaining(`E2E_EDIT_HELD_RERUN_${runId}`);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "streaming" && snapshot.queueCount === 1,
      "held queue 存在时 edit 没有立即重跑并保留 queue",
      30000,
    );
    expect((await getQueueItems())[0]?.id).toBe(heldQueueItemId);

    await waitForV4MessageAction("user", "edit", `E2E_EDIT_HELD_RERUN_${runId}`);

    const followupPrompt = `E2E_EDIT_RUNNING_FOLLOWUP_${runId}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(followupPrompt);
    await waitForQueueContaining(`E2E_EDIT_RUNNING_FOLLOWUP_${runId}`);
    await waitForQueueCount(2);

    const goalPrompt = `/goal E2E_EDIT_RUNNING_GOAL_${runId}`;
    await sendV4Prompt(goalPrompt);
    await waitForQueueContaining(`E2E_EDIT_RUNNING_GOAL_${runId}`);
    let queue = await waitForQueueCount(3);
    expect(queue.map((item) => item.kind)).toEqual(["text", "text", "goal"]);
    await expectNoUpstreamRequestForTextWithin(`E2E_EDIT_RUNNING_GOAL_${runId}`, 800);

    await waitForV4ConversationState(
      (snapshot) => snapshot.state !== "streaming" && snapshot.queueCount === 3,
      "edit 重跑完成后没有稳定保留 3 条 queue",
      90000,
    );

    const compactRequestsBefore = await countUpstreamRequestsContaining(COMPACT_REQUEST_SENTINEL);
    await sendV4Prompt("/compact");
    await waitForV4ComposerText("", "held queue 下手动 compact 发送后输入框没有清空");
    // A paused queue does not auto-execute maintenance commands; explicitly send now from the compact queue item, keeping the original three.
    const compactQueue = await waitForQueueCount(4);
    expect(compactQueue[3]?.kind).toBe("compact");
    await clickV4QueueItemSendNow(compactQueue[3]!.id);
    const startedMarker = await waitForCompactMarkerStatus("started", "manual");
    expect(startedMarker.inputId).toBeTruthy();
    await browser.waitUntil(
      async () =>
        (await countUpstreamRequestsContaining(COMPACT_REQUEST_SENTINEL)) ===
        compactRequestsBefore + 1,
      {
        timeout: 10000,
        timeoutMsg: "held queue 下没有捕获到手动 compact 请求",
      },
    );
    queue = await waitForQueueCount(3);
    expect(queue.map((item) => item.kind)).toEqual(["text", "text", "goal"]);

    const duplicateCompactRequestsBefore =
      await countUpstreamRequestsContaining(COMPACT_REQUEST_SENTINEL);
    await setV4ComposerText("/compact");
    await clickV4Send();
    await waitForToastContaining(
      COMPACT_DUPLICATE_BLOCKED_TOAST_TEXTS,
      "compacting 中重复 /compact 没有弹出 duplicate blocked toast",
    );
    await expectNoUpstreamRequestForTextWithin(COMPACT_REQUEST_SENTINEL, 800);
    expect(await countUpstreamRequestsContaining(COMPACT_REQUEST_SENTINEL)).toBe(
      duplicateCompactRequestsBefore,
    );
    queue = await waitForQueueCount(3);
    expect(queue.map((item) => item.kind)).toEqual(["text", "text", "goal"]);
    await assertVisibleV4UserMessagesNotContaining("/compact");

    const completedMarker = await waitForCompactMarkerStatus(
      "completed",
      "manual",
      startedMarker.inputId,
    );
    expect(completedMarker.inputId).toBe(startedMarker.inputId);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state !== "streaming" && snapshot.queueCount === 3,
      "held queue 下手动 compact 完成后没有继续保留 queue",
      90000,
    );
  });

  it("中断模型回答后编辑已发送 user query 并重新提交，不应触发 turnIndex 解析错误", async function () {
    this.timeout(160000);

    await prepareV4ConversationE2E();
    await ensureReadonlyToolFixtureFile();

    const runId = Date.now();
    const sourceMarker = `E2E_EDIT_INTERRUPTED_RESUBMIT_SOURCE_${runId}`;
    const rerunMarker = `E2E_EDIT_INTERRUPTED_RESUBMIT_RERUN_${runId}`;
    const rerunReplyToken = EDIT_INTERRUPTED_RERUN_REPLY_TOKEN;
    const sourcePrompt = `E2E_SLOW_STREAM ${sourceMarker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(sourcePrompt);
    await waitForV4ComposerText("", "interrupted resubmit 源 prompt 发送后输入框没有清空");
    const runningSnapshot = await waitForV4ConversationState(
      (snapshot) =>
        snapshot.state === "streaming" && Boolean(snapshot.sessionId || snapshot.taskId),
      "interrupted resubmit 源 prompt 没有进入 streaming",
      30000,
    );
    const taskId = runningSnapshot.sessionId || runningSnapshot.taskId;
    if (!taskId) {
      throw new Error("interrupted resubmit 源 prompt 缺少 taskId/sessionId");
    }

    // Reason for the fix: default replay triggers stream recovery when stopped before the first assistant delta;
    // under real capture, waiting for the full reply may miss the stop button, so interrupt immediately after the first delta.
    await waitForV4AssistantMessageContaining(EDIT_INTERRUPTED_SOURCE_REPLY_PREFIX);
    await clickV4Stop();
    await waitForV4UserMessageContaining(sourceMarker);
    await waitForV4ConversationState(
      (snapshot) =>
        (snapshot.sessionId || snapshot.taskId) === taskId &&
        snapshot.state !== "streaming" &&
        snapshot.queueCount === 0,
      "interrupted resubmit stop 后没有进入可编辑的 completed(interrupted) 状态",
      30000,
    );

    // Reason for the fix: the interrupted edit scenario needs different replies to tell the old assistant from the post-edit rerun result,
    // otherwise, seeing the same tokens on the UI, one cannot tell whether the new query was really executed.
    const editedPrompt = `${rerunMarker}: Reply with exactly "${rerunReplyToken}" and no other text.`;
    await editUserMessageContaining(sourceMarker, editedPrompt);
    await waitForV4ComposerText("", "interrupted resubmit edit 提交后输入框没有清空");
    await waitForUpstreamRequestContaining(rerunMarker);
    await waitForV4UserMessageContaining(rerunMarker);
    await assertVisibleV4UserMessagesNotContaining(sourceMarker);
    await waitForV4AssistantMessageContaining(rerunReplyToken);
    await waitForV4ConversationState(
      (snapshot) =>
        (snapshot.sessionId || snapshot.taskId) === taskId &&
        snapshot.state === "idle" &&
        snapshot.queueCount === 0,
      "interrupted resubmit edit 重跑后没有回到 idle",
      90000,
    );
  });
});
