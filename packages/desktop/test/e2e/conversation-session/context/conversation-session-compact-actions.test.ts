import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  E2E_REPLY_TOKEN,
  assertVisibleV4UserMessagesNotContaining,
  clickV4Send,
  getV4Messages,
  prepareV4ConversationE2E,
  sendV4Prompt,
  setV4ComposerText,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
  waitForV4ComposerText,
  waitForV4UserMessageContaining,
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
import { waitForCompactMarkerStatus } from "#e2e/helpers/conversation-session-compact";
import { waitForToastContaining } from "#e2e/helpers/conversation-session-toast";
import { waitForQueueContaining, waitForQueueCount } from "#e2e/helpers/conversation-session-queue";

const COMPACT_REQUEST_SENTINEL = "CRITICAL: Respond with TEXT ONLY";
const COMPACT_DUPLICATE_BLOCKED_TOAST_TEXTS = [
  "A compaction is already running or queued.",
  "已有压缩任务正在运行或排队。",
];

describe("会话区 Compacting Actions E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("手动 compacting 中普通输入和 /goal 只入队、重复 /compact 不抢占；compact 完成后继续消费 queue", async function () {
    this.timeout(240000);

    await prepareV4ConversationE2E();
    // Reason: the old aggregate helper implicitly created a read-only file; the V4 case explicitly keeps the tool-execution precondition.
    await ensureReadonlyToolFixtureFile();

    // First prepare two completed sessions with readonly tool_result turns, so that the later manual /compact
    // stably enters a real compaction window; short plain-text history is judged by the agent as not needing compaction, so the case would test only a no-op.
    const runId = Date.now();
    const prepPromptOne = buildReadonlyToolPrompt(`E2E_COMPACTING_ACTIONS_PREP_ONE_${runId}`);
    await sendV4Prompt(prepPromptOne);
    await waitForV4ComposerText("", "compacting actions 第一轮发送后输入框没有清空");
    await waitForUpstreamRequestContaining(`E2E_COMPACTING_ACTIONS_PREP_ONE_${runId}`);
    await browser.waitUntil(
      async () =>
        (await getV4Messages("assistant")).filter((message) =>
          message.text.includes(E2E_REPLY_TOKEN),
        ).length >= 1,
      { timeout: 60_000, timeoutMsg: "第一轮真实 Read 的完成回复未出现" },
    );
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
      "compacting actions 第一轮预置消息没有完成",
      90000,
    );

    const prepPromptTwo = buildReadonlyToolPrompt(`E2E_COMPACTING_ACTIONS_PREP_TWO_${runId}`);
    await sendV4Prompt(prepPromptTwo);
    await waitForV4ComposerText("", "compacting actions 第二轮发送后输入框没有清空");
    await waitForUpstreamRequestContaining(`E2E_COMPACTING_ACTIONS_PREP_TWO_${runId}`);
    await browser.waitUntil(
      async () =>
        (await getV4Messages("assistant")).filter((message) =>
          message.text.includes(E2E_REPLY_TOKEN),
        ).length >= 2,
      { timeout: 60_000, timeoutMsg: "第二轮真实 Read 的完成回复未出现" },
    );
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
      "compacting actions 第二轮预置消息没有完成",
      90000,
    );

    const compactRequestsBefore = await countUpstreamRequestsContaining(COMPACT_REQUEST_SENTINEL);
    await sendV4Prompt("/compact");
    await waitForV4ComposerText("", "/compact 发送后输入框没有清空");

    // Reason: a fixed delay cannot guarantee that the actions all land in compacting; the replay waits for an explicit release inside the summary stream.
    const startedMarker = await waitForCompactMarkerStatus("started", "manual");
    expect(startedMarker.inputId).toBeTruthy();
    await browser.waitUntil(
      async () =>
        (await countUpstreamRequestsContaining(COMPACT_REQUEST_SENTINEL)) ===
        compactRequestsBefore + 1,
      {
        timeout: 10000,
        timeoutMsg: "没有捕获到 compacting actions 的手动 compact 请求",
      },
    );

    // While compacting the history is not yet stable, and the assistant fork must be disabled, to avoid forking from half-finished history.
    expect(
      await browser.execute(() =>
        Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid^="v4-fork-"]')).some(
          (button) => !button.disabled && button.getAttribute("aria-disabled") !== "true",
        ),
      ),
    ).toBe(false);

    // Continuing to send ordinary text during compacting must not interrupt the compact; it should enter the queue as future input.
    const queuedTextPrompt = `E2E_COMPACTING_ACTIONS_TEXT_${runId}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(queuedTextPrompt);
    await waitForV4ComposerText("", "compacting 中普通文本发送后输入框没有清空");
    await waitForQueueContaining(`E2E_COMPACTING_ACTIONS_TEXT_${runId}`);
    let queue = await waitForQueueCount(1);
    expect(queue[0]?.kind).toBe("text");

    // /goal, like ordinary text, is only queued behind the current compact, and does not preempt the compression in progress.
    const queuedGoalMarker = `E2E_COMPACTING_ACTIONS_GOAL_${runId}`;
    const queuedGoalPrompt = `/goal ${queuedGoalMarker}`;
    await sendV4Prompt(queuedGoalPrompt);
    await waitForV4ComposerText("", "compacting 中 /goal 发送后输入框没有清空");
    await waitForQueueContaining(`E2E_COMPACTING_ACTIONS_GOAL_${runId}`);
    queue = await waitForQueueCount(2);
    expect(queue.map((item) => item.kind)).toEqual(["text", "goal"]);

    // Sending /compact again while already compacting is an invalid action: it adds no compact request, and is not shown as a user message.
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
    await waitForQueueCount(2);
    await assertVisibleV4UserMessagesNotContaining("/compact");

    await releaseControlledReplay("upstream-compact-actions-slow");
    const completedMarker = await waitForCompactMarkerStatus(
      "completed",
      "manual",
      startedMarker.inputId,
    );
    expect(completedMarker.inputId).toBe(startedMarker.inputId);
    await waitForUpstreamRequestContaining(`E2E_COMPACTING_ACTIONS_TEXT_${runId}`);
    await waitForV4UserMessageContaining(queuedTextPrompt);
    await waitForV4ConversationState(
      (snapshot) =>
        snapshot.state === "idle" &&
        snapshot.queueCount === 0 &&
        (snapshot.targetObjective ?? "").includes(queuedGoalMarker),
      "manual compact 完成后没有继续消费 compacting 期间追加的 text/goal queue",
      120000,
    );
  });
});
