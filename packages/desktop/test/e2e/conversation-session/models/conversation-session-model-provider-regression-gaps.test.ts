import { dirname } from "node:path";
import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  setInputValueByTestIdDom,
} from "#e2e/helpers/desktop-app";
import {
  assertUpstreamRequestCapture,
  waitForUpstreamNetworkCapture,
} from "#e2e/helpers/upstream-capture";
import {
  UPSTREAM_MODEL,
  UPSTREAM_SECONDARY_MODEL,
  UPSTREAM_SECONDARY_THOUGHT_LEVEL,
  UPSTREAM_THOUGHT_LEVEL,
  ensureUpstreamModelForE2E,
  selectUpstreamModelById,
  selectUpstreamThoughtLevelValue,
  waitForUpstreamModelSelected,
} from "#e2e/helpers/upstream-provider";
import {
  E2E_REPLY_TOKEN,
  clickV4Stop,
  getV4Messages,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4ConversationState,
  waitForV4ComposerText,
  waitForV4UserMessageContaining,
} from "#e2e/helpers/v4-conversation";
import {
  getQueueItems,
  waitForQueueContaining,
  waitForQueueCount,
} from "#e2e/helpers/conversation-session-queue";
import { waitForUpstreamRequest } from "#e2e/helpers/conversation-session-network";
import {
  clickV4ComposerEditCancel,
  openV4QueueItemEditInComposer,
  waitForV4ComposerEditClosed,
} from "#e2e/helpers/v4-composer-edit";
import { getPassiveAgentStartupWorkspacePaths } from "#e2e/helpers/passive-agent-startup-fixture";
import {
  openWorkspaceDraftFromSidebar,
  waitForActiveWorkspacePath,
  waitForRestoredProjects,
} from "#e2e/helpers/workspace-agent-warmup";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart";

/**
 * Combinations in the catalog that are not fully covered by existing formal cases.
 *
 * Every test goes through the real selector, composer, Queue and restart paths; the provider fixture only pins down the
 * in-flight window and deterministic replies. The dual main window scenario stays pending, because the product has no user entry for it,
 * and creating windows inside Electron must not pass for a real E2E.
 */
describe("Model Provider 回归目录缺口 E2E", () => {
  afterEach(async () => {
    await stopIfBusy();
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("F-APP-002/F-APP-005/F-HISTORY-001: 切换 workspace 后模型选择与历史不串", async function () {
    this.timeout(240000);
    await prepareV4ConversationE2E();
    await ensureUpstreamModelForE2E(UPSTREAM_SECONDARY_MODEL);

    const workspacePaths = getPassiveAgentStartupWorkspacePaths(dirname(DEFAULT_WORKSPACE), 2);
    await waitForRestoredProjects(workspacePaths, 60000);
    const workspaceA = DEFAULT_WORKSPACE;
    const workspaceB = workspacePaths[0];
    if (!workspaceB) throw new Error("workspace fixture 不完整");

    await openWorkspaceDraftFromSidebar(workspaceA);
    await waitForActiveWorkspacePath(workspaceA);
    await selectUpstreamModelById(UPSTREAM_MODEL);
    await selectUpstreamThoughtLevelValue(UPSTREAM_THOUGHT_LEVEL);
    const markerA = `E2E_CATALOG_WORKSPACE_A_${Date.now()}`;
    const promptA = `${markerA}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(promptA);
    await waitForV4UserMessageContaining(markerA);
    const taskA = await waitForV4ConversationState(
      (snapshot) => Boolean(snapshot.taskId),
      "workspace A 首发后没有绑定持久化 task",
    );
    if (!taskA.taskId) throw new Error("workspace A 首发后 taskId 为空");
    assertUpstreamRequestCapture(await waitForUpstreamNetworkCapture(markerA), {
      expectedText: promptA,
      model: UPSTREAM_MODEL,
    });

    await openWorkspaceDraftFromSidebar(workspaceB);
    await waitForActiveWorkspacePath(workspaceB);
    await selectUpstreamModelById(UPSTREAM_SECONDARY_MODEL);
    await selectUpstreamThoughtLevelValue(UPSTREAM_SECONDARY_THOUGHT_LEVEL);
    const markerB = `E2E_CATALOG_WORKSPACE_B_${Date.now()}`;
    const promptB = `${markerB}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(promptB);
    await waitForV4UserMessageContaining(markerB);
    assertUpstreamRequestCapture(await waitForUpstreamNetworkCapture(markerB), {
      expectedText: promptB,
      model: UPSTREAM_SECONDARY_MODEL,
    });

    await openWorkspaceDraftFromSidebar(workspaceA);
    await waitForActiveWorkspacePath(workspaceA);
    await selectV4TaskById(taskA.taskId, 30000);
    await waitForV4UserMessageContaining(markerA);
    const messagesA = await getV4Messages("user");
    expect(messagesA.map((message) => message.text).join("\n")).toContain(markerA);
    expect(messagesA.map((message) => message.text).join("\n")).not.toContain(markerB);
  });

  it("F-DRAFT-002/F-DRAFT-004: 预热和页面往返期间草稿选择以最后一次选择为准", async function () {
    this.timeout(220000);
    await prepareV4ConversationE2E();
    await ensureUpstreamModelForE2E(UPSTREAM_SECONDARY_MODEL);
    await startNewV4Draft();

    await Promise.allSettled([
      selectUpstreamModelById(UPSTREAM_MODEL),
      selectUpstreamModelById(UPSTREAM_SECONDARY_MODEL),
    ]);
    await selectUpstreamModelById(UPSTREAM_SECONDARY_MODEL);
    await selectUpstreamThoughtLevelValue(UPSTREAM_SECONDARY_THOUGHT_LEVEL);
    await waitForUpstreamModelSelected(UPSTREAM_SECONDARY_MODEL);

    const settingsButton = await $(`[data-testid="task-settings-button"]`);
    if (await settingsButton.isExisting()) {
      await settingsButton.click();
      await browser.waitUntil(async () => await $(`[data-testid="settings-page"]`).isDisplayed(), {
        timeout: 15000,
        timeoutMsg: "模型草稿 case 设置页没有打开",
      });
      const back = await $(`[data-testid="settings-back-button"]`);
      if (await back.isExisting()) await back.click();
    }
    await waitForUpstreamModelSelected(UPSTREAM_SECONDARY_MODEL);

    const marker = `E2E_CATALOG_DRAFT_PREWARM_${Date.now()}`;
    const prompt = `${marker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(prompt);
    await waitForV4ComposerText("", "草稿预热首发后输入框没有清空");
    assertUpstreamRequestCapture(await waitForUpstreamNetworkCapture(marker), {
      expectedText: prompt,
      model: UPSTREAM_SECONDARY_MODEL,
    });
  });

  it("F-SESSION-004/F-SESSION-006: 快速切换和重复选择收敛到最后一次模型", async function () {
    this.timeout(220000);
    // Consecutive cases may leave the previous test's active session in the current workspace; first enter
    // an empty draft, then initialize the provider, to ensure this model switch acts on the same new session.
    await prepareV4ConversationE2E({ resetDraftBeforeProvider: true });
    await ensureUpstreamModelForE2E(UPSTREAM_SECONDARY_MODEL);

    // Three consecutive real dropdown selections simulate the user quickly clicking A → B → A; each time wait for the UI
    // to project the committed selection back, to avoid concurrent WebDriver clicks themselves creating non-user-behavior
    // menu races.
    await selectUpstreamModelById(UPSTREAM_MODEL, { includePlainModelFallback: false });
    await selectUpstreamModelById(UPSTREAM_SECONDARY_MODEL, { includePlainModelFallback: false });
    await selectUpstreamModelById(UPSTREAM_MODEL, { includePlainModelFallback: false });
    await selectUpstreamModelById(UPSTREAM_SECONDARY_MODEL);
    await selectUpstreamModelById(UPSTREAM_SECONDARY_MODEL);
    // Thinking depth and model selection are covered separately by F-SESSION-003 and other formal cases; this case
    // verifies only the final identity of the quick model selection, to avoid merging two independent async states and masking a race.

    const marker = `E2E_CATALOG_SELECTION_CONVERGENCE_${Date.now()}`;
    const prompt = `${marker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(prompt);
    const capture = await waitForUpstreamNetworkCapture(marker);
    assertUpstreamRequestCapture(capture, {
      expectedText: prompt,
      model: UPSTREAM_SECONDARY_MODEL,
    });
  });

  it("F-APP-004/F-SESSION-002/F-USAGE-001: 生成中退出不会重发，恢复后保留明确会话", async function () {
    this.timeout(260000);
    await prepareV4ConversationE2E();
    await ensureUpstreamModelForE2E(UPSTREAM_SECONDARY_MODEL);
    await startNewV4Draft();
    await selectUpstreamModelById(UPSTREAM_MODEL);
    const marker = `E2E_CATALOG_EXIT_DURING_STREAM_${Date.now()}`;
    const prompt = `E2E_SLOW_STREAM ${marker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(prompt);
    await waitForUpstreamRequest({ includes: [marker] }, "退出前没有进入 provider 请求");
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "streaming",
      "退出前没有进入 streaming",
    );
    await waitForV4UserMessageContaining(marker);
    const beforeMessages = await getV4Messages("user");
    const beforeRestart = await waitForV4ConversationState(
      (snapshot) => Boolean(snapshot.taskId),
      "退出前没有绑定可恢复的会话",
    );
    if (!beforeRestart.taskId) throw new Error("退出前 taskId 为空");
    await restartIntoWorkspacePreservingProfile();
    // The restart helper has already waited for the original workspace to restore; here restore the original task, and do not re-initialize an empty draft.
    await selectV4TaskById(beforeRestart.taskId, 60000);
    await waitForV4ConversationState(
      (snapshot) =>
        snapshot.taskId === beforeRestart.taskId &&
        snapshot.state !== "submitting" &&
        snapshot.state !== "streaming",
      "重启后会话没有恢复到稳定状态",
      60000,
    );
    await waitForV4UserMessageContaining(marker);
    const afterRestart = await getV4Messages("user");
    expect(afterRestart.filter((message) => message.text.includes(marker))).toHaveLength(1);
    expect(afterRestart.length).toBeGreaterThanOrEqual(beforeMessages.length);
  });

  it("F-QUEUE-006: 多条 Queue 维持顺序，编辑动作只删除目标项并保留另一条", async function () {
    this.timeout(260000);
    await prepareV4ConversationE2E();
    await ensureUpstreamModelForE2E(UPSTREAM_SECONDARY_MODEL);
    await startNewV4Draft();
    await selectUpstreamModelById(UPSTREAM_MODEL);

    const runId = Date.now();
    const running = `E2E_QUEUE_CATALOG_RUNNING_${runId}`;
    await sendV4Prompt(
      `E2E_SLOW_STREAM ${running}: keep streaming before replying ${E2E_REPLY_TOKEN}`,
    );
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "streaming",
      "Queue running turn 没有开始",
    );
    await waitForUpstreamRequest({ includes: [running] }, "Queue running turn 没有进入 provider");

    const first = `E2E_QUEUE_CATALOG_FIRST_${runId}`;
    const second = `E2E_QUEUE_CATALOG_SECOND_${runId}`;
    const firstPrompt = `${first}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    const secondPrompt = `${second}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(firstPrompt);
    await sendV4Prompt(secondPrompt);
    await waitForQueueContaining(first);
    await waitForQueueContaining(second);
    expect(await waitForQueueCount(2)).toHaveLength(2);

    await clickV4Stop();
    await waitForV4ConversationState(
      (snapshot) => snapshot.state !== "streaming" && snapshot.queueCount === 2,
      "Queue running turn stop 后没有保留两条待消费消息",
    );
    const queueBeforeEdit = await getQueueItems();
    const firstItem = queueBeforeEdit.find((item) => item.content.includes(first));
    if (!firstItem) throw new Error("Queue 中没有找到待编辑的第一条消息");
    await openV4QueueItemEditInComposer(firstItem.id);
    const edited = `${first}_EDITED`;
    // The edit action in V4 freezes the queue item in place and edits in the bottom composer (docs/ui/composer-edit-mode.md),
    // with no input box embedded in the queue row. The in-place replacement after submit and the request assertions are covered by the formal v4 queue spec,
    // here we prove only that the queue is unchanged while frozen and unlocks after cancel.
    await waitForV4ComposerText(firstPrompt, "Queue 编辑态没有载入原消息");
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, edited);
    await waitForV4ComposerText(edited, "Queue 编辑态的 composer 没有写入新文本");
    const queueAfterEdit = await getQueueItems();
    expect(queueAfterEdit.map((item) => item.id)).toEqual(queueBeforeEdit.map((item) => item.id));
    expect(queueAfterEdit.some((item) => item.content.includes(second))).toBe(true);
    await clickV4ComposerEditCancel();
    await waitForV4ComposerEditClosed("Queue 编辑取消后没有退出编辑态");
  });
});

async function stopIfBusy() {
  const snapshot = await waitForV4ConversationState(() => true, "读取 chat 状态失败", 5000).catch(
    () => null,
  );
  if (snapshot?.state === "streaming" || snapshot?.state === "submitting") {
    await clickV4Stop().catch(() => undefined);
    await waitForV4ConversationState(
      (candidate) => candidate.state !== "streaming" && candidate.state !== "submitting",
      "清理 running session 失败",
      30000,
    ).catch(() => undefined);
  }
}
