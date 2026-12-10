import { clearAppData, waitForDefaultWorkspaceReady } from "#e2e/helpers/desktop-app";
import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import { assertPlainUserInput } from "#e2e/helpers/incoming-message-evidence";
import {
  getUpstreamRequestEvidence,
  waitForUpstreamRequest,
  waitForUpstreamRequestContaining,
} from "#e2e/helpers/conversation-session-network";
import {
  clickFirstQueueSendNow,
  waitForQueueOrderContaining,
} from "#e2e/helpers/conversation-session-queue";
import { waitForToolCallBlockByToolCallId } from "#e2e/helpers/conversation-session-tool";
import {
  clickV4Stop,
  getV4ComposerBackgroundWorkCounts,
  getV4ConversationState,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4ComposerText,
  waitForV4ConversationState,
  waitForV4UserMessageContaining,
} from "#e2e/helpers/v4-conversation";

// M07n: clicking "Send now" on a queue item while a foreground Agent is running, the subagent moves to the background and keeps running, and is not cancelled with the old turn.
// For the fixture see fixtures/upstream/conversation-session/conversation-session-running-send-now-subagent.json.

const M07N_TIMEOUT_MS = 240000;
const PARENT_MARKER = "E2E_SEND_NOW_SUBAGENT_PARENT";
const PARENT_DONE = "E2E_SEND_NOW_SUBAGENT_PARENT_DONE";
const CHILD_PROMPT_PREFIX = "E2E_SEND_NOW_SUBAGENT_CHILD: work slowly";
const CHILD_RESULT = "E2E_SEND_NOW_SUBAGENT_CHILD_RESULT";
const QUEUED_PROMPT = "E2E_SEND_NOW_SUBAGENT_QUEUED: reply after the send-now.";
const QUEUED_REPLY = "E2E_SEND_NOW_SUBAGENT_QUEUED_REPLY";
const TOOL_CALL_ID = "toolu_e2e_send_now_subagent_agent";
/** Controlled-stream fixture for the subagent reply: released only after the test asserts the running count. */
const CHILD_FIXTURE_ID = "running-send-now-subagent-child-held";
const ASYNC_LAUNCHED_TEXT = "Async agent launched successfully";
const USER_STOPPED_TOOL_RESULT_PREFIX = "The user doesn't want to proceed with this tool use.";
const INTERRUPT_MARKER_PREFIX = "[Request interrupted by user";

describe("会话区立即发送时前台子代理转后台 E2E", () => {
  before(async function () {
    this.timeout(M07N_TIMEOUT_MS);
    await prepareV4ConversationE2E();
  });

  afterEach(async () => {
    const snapshot = await getV4ConversationState().catch(() => null);
    if (snapshot?.state === "streaming") await clickV4Stop().catch(() => undefined);
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("M07n：前台 Agent 运行中点立即发送，Agent 转后台，完成后通知回到父模型", async function () {
    this.timeout(M07N_TIMEOUT_MS);

    await sendV4Prompt(`${PARENT_MARKER}: launch one foreground Agent and wait for it.`);
    await waitForV4ComposerText("", "M07n 父消息发送后输入框没有清空");
    await waitForToolCallBlockByToolCallId(TOOL_CALL_ID, 60000);
    // The subagent request has reached the replay server, and the reply is held by the controlled stream: at this point the parent turn waits on the foreground Agent.
    await waitForUpstreamRequest(
      { lastUserMessageIncludes: [CHILD_PROMPT_PREFIX] },
      "M07n 子代理请求没有到达 replay server",
      60000,
    );
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "streaming",
      "M07n 前台 Agent 运行中父会话没有保持 running",
      15000,
    );

    await sendV4Prompt(QUEUED_PROMPT);
    await waitForV4ComposerText("", "M07n 排队消息发送后输入框没有清空");
    const queued = await waitForQueueOrderContaining(
      ["E2E_SEND_NOW_SUBAGENT_QUEUED"],
      "M07n 点立即发送前没有形成 text queue",
    );
    const sentNow = await clickFirstQueueSendNow();
    expect(sentNow.id).toBe(queued[0]?.id);

    await waitForUpstreamRequestContaining("E2E_SEND_NOW_SUBAGENT_QUEUED:", 30000);
    await waitForV4UserMessageContaining("E2E_SEND_NOW_SUBAGENT_QUEUED");
    await waitForV4AssistantMessageContaining(QUEUED_REPLY, 30000);

    // New turn request: the Agent's result is a successful async_launched, not stop text, and has no interrupt marker;
    // the clicked message is plain user text after this batch of tool_result. The tool description already contains <task-notification>,
    // so take the first request containing the clicked message in request order, and do not exclude notifications by body.
    const [queuedRequest] = await getUpstreamRequestEvidence({
      includes: ["E2E_SEND_NOW_SUBAGENT_QUEUED:"],
      excludes: ["Generate a concise title"],
    });
    expect(queuedRequest).toBeDefined();
    const queuedRequestText = JSON.stringify(queuedRequest!.requestJson);
    expect(queuedRequestText).toContain(TOOL_CALL_ID);
    expect(queuedRequestText).toContain(ASYNC_LAUNCHED_TEXT);
    expect(queuedRequestText).not.toContain(USER_STOPPED_TOOL_RESULT_PREFIX);
    expect(queuedRequestText).not.toContain(INTERRUPT_MARKER_PREFIX);
    await assertPlainUserInput(queuedRequest!.requestJson, {
      body: QUEUED_PROMPT,
      evidenceLabel: "send-now-subagent",
    });

    // The parent session is idle, and the subagent still runs in the background (the running-subagent count of the Activity capsule); the Agent card is a successful launch, not stopped.
    await waitForV4ConversationState(
      (snapshot) => snapshot.state !== "streaming" && snapshot.queueCount === 0,
      "M07n 被点消息回复后父会话没有回到 idle",
      30000,
    );
    expect(await readRunningSubagentCount()).toBe(1);
    expect((await waitForToolCallBlockByToolCallId(TOOL_CALL_ID, 10000)).status).toBe("completed");

    // Fix reason: the subagent reply used to have a fixed 20 second delay, which on a slow machine could finish before the count assertion above, making the count 0.
    // Changed to a controlled stream: release the subagent only after the count assertion is done, so the assertion no longer depends on the clock.
    await releaseControlledReplay(CHILD_FIXTURE_ID);

    // After the subagent is released it returns a result: the completed notification goes back to the parent model.
    await waitForUpstreamRequest(
      {
        includes: [
          PARENT_MARKER,
          CHILD_RESULT,
          `<tool-use-id>${TOOL_CALL_ID}</tool-use-id>`,
          "<status>completed</status>",
        ],
        lastUserMessageIncludes: ["<task-notification>", "<status>completed</status>"],
      },
      "M07n 后台子代理完成通知没有进入父模型请求",
      60000,
    );
    await waitForV4AssistantMessageContaining(PARENT_DONE, 60000);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state !== "streaming",
      "M07n 完成通知轮次没有回到 idle",
      30000,
    );
    await browser.waitUntil(async () => (await readRunningSubagentCount()) === 0, {
      timeout: 30000,
      timeoutMsg: "M07n 子代理完成后 Activity 胶囊仍显示运行中的子代理",
    });
    expect((await waitForToolCallBlockByToolCallId(TOOL_CALL_ID, 10000)).status).toBe("completed");

    // Cold recovery: after restarting the app, rebuild from the persisted record the event group "foreground Agent -> async_launched -> background completion".
    // Restart only after the subagent has completed; restarting while running would end the agent process, and what is tested would become crash recovery.
    const sessionId = (await getV4ConversationState()).taskId!;
    await browser.reloadSession();
    await waitForDefaultWorkspaceReady(60_000);
    await selectV4TaskById(sessionId);
    await waitForV4ConversationState(
      (snapshot) => snapshot.taskId === sessionId,
      "M07n 冷恢复没有回到原会话",
      30_000,
    );
    await waitForV4UserMessageContaining("E2E_SEND_NOW_SUBAGENT_QUEUED");
    await waitForV4AssistantMessageContaining(QUEUED_REPLY, 30000);
    await waitForV4AssistantMessageContaining(PARENT_DONE, 30000);
    expect((await waitForToolCallBlockByToolCallId(TOOL_CALL_ID, 30000)).status).toBe("completed");
    expect(await readRunningSubagentCount()).toBe(0);
  });
});

// Fix reason: it used to read data-running-agent-count of the top-right status panel; staging 0876b488d3 retired that panel,
// so the count was always 0. Now read the running-subagent count of the Composer Activity capsule; with no running item the capsule shows no count, recorded as 0.
async function readRunningSubagentCount(): Promise<number> {
  return (await getV4ComposerBackgroundWorkCounts())?.subagentCount ?? 0;
}
