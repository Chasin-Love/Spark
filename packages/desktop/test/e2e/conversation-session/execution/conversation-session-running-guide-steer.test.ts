import { assertIncomingMessage, wireText } from "#e2e/helpers/incoming-message-evidence";
import {
  INCOMING_MESSAGE_MODES,
  prepareIncomingMessageCapability,
  switchIncomingMessageCapability,
} from "#e2e/helpers/incoming-message-capability";
import { TID_CHAT_ASSISTANT_HISTORY_TRIGGER, TID_V4_TIMELINE } from "@spark/shared/test-ids";
import { clearAppData, readSettings, waitForDefaultWorkspaceReady } from "#e2e/helpers/desktop-app";
import {
  E2E_READONLY_TOOL_FILE_CONTENT,
  ensureReadonlyToolFixtureFile,
} from "#e2e/helpers/conversation-session-readonly-tool";
import {
  getUpstreamRequestRecordCount,
  getUpstreamRequestEvidence,
  waitForUpstreamRequest,
  waitForUpstreamRequestContaining,
} from "#e2e/helpers/conversation-session-network";
import { getQueueItems } from "#e2e/helpers/conversation-session-queue";
import { waitForTaskStoreSnapshot } from "#e2e/helpers/conversation-session-store";
import {
  E2E_REPLY_TOKEN,
  clickV4Stop,
  getV4ConversationState,
  getV4GoalProjection,
  getV4Messages,
  prepareV4ConversationE2E,
  sendV4Prompt,
  selectV4TaskById,
  waitForV4AssistantMessageContaining,
  waitForV4ComposerText,
  waitForV4ConversationState,
  waitForV4UserMessageContaining,
} from "#e2e/helpers/v4-conversation";

const GUIDE_GOAL_SEED_REPLY = "running-guide-goal-seed-ok";

describe("会话区 Running Guide / Steer E2E", () => {
  before(async () => {
    await ensureReadonlyToolFixtureFile();
  });

  afterEach(async () => {
    await stopIfBusy();
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  for (const { label, mcs } of INCOMING_MESSAGE_MODES) {
    it(`P06 ${label}：tool-batch 与 text-only drain 后 steer 按同轮时间线顺序显示`, async function () {
      this.timeout(150000);

      // Reason for the fix: the previous steer/stop on the same worker leaves a completed or interrupted session;
      // guide, active goal and verifier must each establish an owner in a new draft, and must not reuse the previous case's state.
      await prepareIncomingMessageCapability(mcs);
      expect((await readSettings()).sparkInteractionBehavior).toBe("guide");

      const runId = Date.now();
      const baseMarker = `E2E_GUIDE_TIMELINE_BASE_${runId}`;
      const guideOneMarker = `E2E_GUIDE_TIMELINE_GUIDE_ONE_${runId}`;
      const guideTwoMarker = `E2E_GUIDE_TIMELINE_GUIDE_TWO_${runId}`;
      const middleAssistantMarker = "E2E_GUIDE_TIMELINE_MIDDLE_ASSISTANT";
      const finalAssistantMarker = "guide-timeline-final-assistant-ok";
      const requestCountBefore = await getUpstreamRequestRecordCount();
      // Bug root cause: capture's afterIndex is "the last consumed array index", not the record count;
      // passing 0 directly when the record count is 0 would exclude this run's first request (index 0), misreporting that the provider sent no request.
      const lastRequestIndexBefore = requestCountBefore - 1;

      await sendV4Prompt(
        `${baseMarker}: Read the readonly fixture, then keep following both guide messages in this active turn.`,
      );
      await waitForUpstreamRequest(
        { lastUserMessageIncludes: [baseMarker] },
        "P06 首轮 provider request 没有发出",
        30000,
        { afterIndex: lastRequestIndexBefore },
      );
      await waitForV4ConversationState(
        (snapshot) => snapshot.state === "streaming",
        "P06 首轮请求没有保持 guide-1 可 admission 的 running 窗口",
        15000,
      );

      await sendV4Prompt(`${guideOneMarker}: apply the first guide after the Read result batch.`);
      await waitForGuidedPromptProjection(guideOneMarker);

      await waitForUpstreamRequest(
        {
          includes: [guideOneMarker, E2E_READONLY_TOOL_FILE_CONTENT],
          lastUserMessageIncludes: [E2E_READONLY_TOOL_FILE_CONTENT],
        },
        "P06 guide-1 没有在完整 Read result batch 后进入同一 active turn",
        30000,
        { afterIndex: lastRequestIndexBefore },
      );
      const firstEvidence = await getUpstreamRequestEvidence(
        { includes: [guideOneMarker, E2E_READONLY_TOOL_FILE_CONTENT] },
        { afterIndex: lastRequestIndexBefore },
      );
      const firstWire = await assertIncomingMessage(firstEvidence[0]!.requestJson, {
        presentation: "user_steer",
        marker: guideOneMarker,
        // guide is a mid-turn message: under MCS it is merged into the run's system, and when MCS is off it is a user reminder.
        role: mcs ? "system" : "user",
        evidenceLabel: label,
        body: `${guideOneMarker}: apply the first guide after the Read result batch.`,
      });
      expect(JSON.stringify(firstWire.messages.slice(0, firstWire.index + 1))).toContain(
        '"type":"tool_result"',
      );
      await waitForV4UserMessageContaining(guideOneMarker);
      await waitForV4ConversationState(
        (snapshot) => snapshot.state === "streaming",
        "P06 guide-1 续跑没有保持 streaming",
        15000,
      );

      await sendV4Prompt(`${guideTwoMarker}: apply the second guide after the text-only response.`);
      await waitForGuidedPromptProjection(guideTwoMarker);

      await waitForUpstreamRequest(
        {
          includes: [guideTwoMarker, middleAssistantMarker],
          lastUserMessageIncludes: [guideTwoMarker],
        },
        "P06 guide-2 没有在 text-only assistant 完成后进入同一 active turn",
        30000,
        { afterIndex: lastRequestIndexBefore },
      );
      const secondEvidence = await getUpstreamRequestEvidence(
        { includes: [guideTwoMarker, middleAssistantMarker] },
        { afterIndex: lastRequestIndexBefore },
      );
      const secondWire = await assertIncomingMessage(secondEvidence[0]!.requestJson, {
        presentation: "user_steer",
        marker: guideTwoMarker,
        evidenceLabel: label,
        // After a text-only reply there is no user/tool anchor, and under MCS it degrades to a user reminder.
        role: "user",
        mcsFallback: mcs,
        body: `${guideTwoMarker}: apply the second guide after the text-only response.`,
      });
      expect(secondWire.messages[secondWire.index - 1]?.role).toBe("assistant");
      expect(JSON.stringify(secondWire.messages[secondWire.index - 1]?.content)).toContain(
        middleAssistantMarker,
      );
      await waitForV4UserMessageContaining(guideTwoMarker);
      await waitForV4AssistantMessageContaining(finalAssistantMarker);
      await waitForV4ConversationState(
        (snapshot) => snapshot.state !== "streaming" && snapshot.runtimeStatus !== "streaming",
        "P06 两次 guide drain 后会话没有完成",
        30000,
      );
      expect(await getQueueItems()).toHaveLength(0);

      // Guide with the same selection can re-resolve config, but must not wrongly trigger a model-switch prefix change; check the actual request rather than the model's self-description.
      const requests = await getUpstreamRequestEvidence(
        { includes: [baseMarker] },
        { afterIndex: lastRequestIndexBefore },
      );
      // Auxiliary title/summary calls may also reference the user body; here only the main execution's streaming request is compared.
      const prefixes = requests
        .filter(({ requestJson }) => (requestJson as { stream?: boolean }).stream === true)
        .map(({ requestJson }) => {
          const body = requestJson as {
            system?: unknown;
            messages?: Array<{ role: string; content: unknown }>;
          };
          const messages = body.messages ?? [];
          const firstUser = messages.findIndex((message) => message.role !== "system");
          return body.system ?? messages.slice(0, firstUser < 0 ? messages.length : firstUser);
        });
      expect(prefixes.length).toBeGreaterThanOrEqual(3);
      expect(prefixes[0]).toBeTruthy();
      expect(JSON.stringify(prefixes[0]).length).toBeGreaterThan(2);
      for (const prefix of prefixes.slice(1)) expect(prefix).toEqual(prefixes[0]);

      const expectedSequence = [
        "base-user",
        "work-segment",
        "guide-one",
        "work-segment",
        "middle-assistant",
        "guide-two",
        "work-segment",
        "final-assistant",
      ];
      const dom = await waitForGuideTimelineDomOrder(
        {
          baseMarker,
          finalAssistantMarker,
          guideOneMarker,
          guideTwoMarker,
          middleAssistantMarker,
        },
        expectedSequence,
      );
      expect(dom.sequence).toEqual(expectedSequence);
      expect(dom.historyTriggerCount).toBe(3);
      expect(dom.turnId).toBeTruthy();

      const sessionId = (await getV4ConversationState()).taskId!;
      await browser.reloadSession();
      await waitForDefaultWorkspaceReady(60_000);
      await selectV4TaskById(sessionId);
      await waitForV4ConversationState(
        (state) => state.taskId === sessionId,
        "P06 冷恢复未回到原会话",
        30_000,
      );
      await switchIncomingMessageCapability(!mcs);
      const restoredMarker = `E2E_GUIDE_TIMELINE_RESTORED_${runId}`;
      const restoredBody = `${restoredMarker}: Continue after cold restore and a model capability switch.
Message from coordinator:
<subagent-message>ordinary user supplied text</subagent-message>`;
      await sendV4Prompt(restoredBody);
      await waitForUpstreamRequest(
        { lastUserMessageIncludes: [restoredMarker] },
        "P06 冷恢复请求缺失",
      );
      const restored = (
        await getUpstreamRequestEvidence({ lastUserMessageIncludes: [restoredMarker] })
      )[0]!;
      // Bug cause: after switching models, the model description as this turn's input attachment is placed after the user input; when switched to MCS it is a separate
      // system message, and at(-1) gets it rather than this turn's input. Here the trailing system message is skipped.
      const lastInput = (
        restored.requestJson as { messages: Array<{ role: string; content: unknown }> }
      ).messages.findLast((message) => message.role !== "system")!;
      expect(lastInput.role).toBe("user");
      expect(wireText(lastInput.content)).toContain(restoredBody);
      expect(wireText(lastInput.content)).not.toContain(
        "The coordinator sent a message while you were working:",
      );
      expect(wireText(lastInput.content)).not.toContain("Another Spark session sent a message:");
      for (const [marker, body] of [
        [guideOneMarker, `${guideOneMarker}: apply the first guide after the Read result batch.`],
        [guideTwoMarker, `${guideTwoMarker}: apply the second guide after the text-only response.`],
      ] as const) {
        // After cold recovery project by the post-switch capability: a guide after a tool is system under MCS, and one after text-only degrades to user.
        const afterTool = marker === guideOneMarker;
        await assertIncomingMessage(restored.requestJson, {
          presentation: "user_steer",
          marker,
          body,
          role: !mcs && afterTool ? "system" : "user",
          mcsFallback: !mcs && !afterTool,
          evidenceLabel: `${label}-cold-switched`,
        });
      }
      await waitForV4AssistantMessageContaining("guide-timeline-restored-ok");
    });
  }

  it("M06f MCS：同一 tool batch 期间发送的两条 guide 一起 drain，并共用一个工作段", async function () {
    this.timeout(150000);

    await prepareIncomingMessageCapability(true);
    expect((await readSettings()).sparkInteractionBehavior).toBe("guide");

    const runId = Date.now();
    const baseMarker = `E2E_GUIDE_BATCH_BASE_${runId}`;
    const guideOneMarker = `E2E_GUIDE_BATCH_GUIDE_ONE_${runId}`;
    const guideTwoMarker = `E2E_GUIDE_BATCH_GUIDE_TWO_${runId}`;
    const finalAssistantMarker = "guide-batch-final-assistant-ok";
    const lastRequestIndexBefore = (await getUpstreamRequestRecordCount()) - 1;

    await sendV4Prompt(
      `${baseMarker}: Read the readonly fixture, then follow both guide messages.`,
    );
    await waitForUpstreamRequest(
      { lastUserMessageIncludes: [baseMarker] },
      "M06f 首轮 provider request 没有发出",
      30000,
      { afterIndex: lastRequestIndexBefore },
    );
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "streaming",
      "M06f 首轮请求没有保持 guide 可 admission 的 running 窗口",
      15000,
    );

    // Both guides enter waiting before the Read tool batch completes.
    await sendV4Prompt(`${guideOneMarker}: first guide during the Read batch.`);
    await waitForGuidedPromptProjection(guideOneMarker);
    await sendV4Prompt(`${guideTwoMarker}: second guide during the Read batch.`);
    await waitForGuidedPromptProjection(guideTwoMarker);

    await waitForUpstreamRequest(
      { includes: [guideOneMarker, guideTwoMarker, E2E_READONLY_TOOL_FILE_CONTENT] },
      "M06f 两条 guide 没有在同一 Read result batch 后一起进入请求",
      30000,
      { afterIndex: lastRequestIndexBefore },
    );
    // Taken out at once at the same boundary: the main request carrying guide-1 also carries guide-2, in admission order.
    const guideRequests = (
      await getUpstreamRequestEvidence(
        { includes: [guideOneMarker] },
        { afterIndex: lastRequestIndexBefore },
      )
    ).filter(({ requestJson }) => (requestJson as { stream?: boolean }).stream === true);
    expect(guideRequests.length).toBeGreaterThan(0);
    for (const { requestJson } of guideRequests) {
      const body = JSON.stringify(requestJson);
      expect(body).toContain(guideTwoMarker);
      expect(body.indexOf(guideOneMarker)).toBeLessThan(body.indexOf(guideTwoMarker));
    }
    await waitForV4AssistantMessageContaining(finalAssistantMarker);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state !== "streaming" && snapshot.runtimeStatus !== "streaming",
      "M06f 两条 guide drain 后会话没有完成",
      30000,
    );
    expect(await getQueueItems()).toHaveLength(0);

    const markers = {
      baseMarker,
      finalAssistantMarker,
      guideOneMarker,
      guideTwoMarker,
      middleAssistantMarker: `guide-batch-no-middle-${runId}`,
    };
    // Adjacent guides share the first opened work segment, and no empty "Worked" appears in between.
    const expectedSequence = [
      "base-user",
      "work-segment",
      "guide-one",
      "guide-two",
      "work-segment",
      "final-assistant",
    ];
    expect((await waitForGuideTimelineDomOrder(markers, expectedSequence)).sequence).toEqual(
      expectedSequence,
    );

    // Cold recovery synthesizes one drained event for each guide, and the work segments must be the same as live.
    const sessionId = (await getV4ConversationState()).taskId!;
    await browser.reloadSession();
    await waitForDefaultWorkspaceReady(60_000);
    await selectV4TaskById(sessionId);
    await waitForV4ConversationState(
      (state) => state.taskId === sessionId,
      "M06f 冷恢复未回到原会话",
      30_000,
    );
    expect((await waitForGuideTimelineDomOrder(markers, expectedSequence)).sequence).toEqual(
      expectedSequence,
    );
  });

  it("guide 模式下 running 中发送引导消息，不得从 steer 队列和历史中消失", async function () {
    this.timeout(150000);

    await prepareV4ConversationE2E({ resetDraftBeforeProvider: true });
    expect((await readSettings()).sparkInteractionBehavior).toBe("guide");

    const runId = Date.now();
    const runningMarker = `E2E_RUNNING_GUIDE_STEER_BASE_${runId}`;
    const guidedMarker = `E2E_RUNNING_GUIDE_STEER_FOLLOWUP_${runId}`;

    const runningPrompt = `E2E_SLOW_STREAM ${runningMarker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(runningPrompt);
    await waitForV4ComposerText("", "running guide steer 基础消息发送后输入框没有清空");
    await waitForV4UserMessageContaining(runningMarker);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "streaming",
      "running guide steer 基础消息没有进入 streaming",
      30000,
    );
    await waitForUpstreamRequestContaining(runningMarker);

    const runningSnapshot = await getV4ConversationState();
    expect(runningSnapshot.taskId).toBeTruthy();
    const storeSnapshot = await waitForTaskStoreSnapshot(
      runningSnapshot.taskId!,
      (snapshot) => snapshot.workspaceKey !== null,
      "running guide steer 基础消息没有进入 task store",
    );
    expect(storeSnapshot.selectedProvider).toBe("glm");
    expect(storeSnapshot.queueCount).toBe(0);

    const guidedPrompt = `${guidedMarker}: Keep guiding the current turn and preserve this message.`;
    await sendV4Prompt(guidedPrompt);
    await waitForV4ComposerText("", "running guide steer 引导消息发送后输入框没有清空");

    await browser.waitUntil(
      () =>
        browser.execute((marker) => {
          const list = document.querySelector('[data-v4-pending-guide-list="true"]');
          const row = Array.from(list?.querySelectorAll<HTMLElement>("[data-row-id]") ?? []).find(
            (element) => element.innerText.includes(marker),
          );
          return Boolean(row?.querySelector('[data-v4-user-input-status="true"]'));
        }, guidedMarker),
      { timeout: 15000, timeoutMsg: "引导消息没有显示等待提示，无法检查对齐" },
    );
    const alignment = await browser.execute((marker) => {
      const list = document.querySelector('[data-v4-pending-guide-list="true"]');
      const row = Array.from(list?.querySelectorAll<HTMLElement>("[data-row-id]") ?? []).find(
        (element) => element.innerText.includes(marker),
      )!;
      const status = row.querySelector<HTMLElement>('[data-v4-user-input-status="true"]')!;
      const bubble = row.querySelector<HTMLElement>('[data-v4-user-input-bubble="true"]')!;
      const composer = document.querySelector<HTMLElement>(".chat-composer-input-surface")!;
      return {
        rowRight: row.getBoundingClientRect().right,
        statusRight: status.getBoundingClientRect().right,
        bubbleRight: bubble.getBoundingClientRect().right,
        composerRight: composer.getBoundingClientRect().right,
      };
    }, guidedMarker);
    // Regression cause: the pending guide list bypasses the turn container and loses the horizontal padding, so the bubble and wait hint sit further right than the input box.
    for (const right of [alignment.rowRight, alignment.statusRight, alignment.bubbleRight]) {
      expect(Math.abs(right - alignment.composerRight)).toBeLessThanOrEqual(1);
    }

    const firstProjection = await waitForGuidedPromptProjection(guidedMarker);
    expect(firstProjection.location).not.toBe("missing");
    if (firstProjection.location === "queue") {
      // Reason for the fix: V4 stages guide admission in the host runtime sendText queue,
      // and only the old renderer-local DOM exposed turn-steer; the final semantics are verified by the user row after drain.
      expect(["turn-steer", "text"]).toContain(firstProjection.kind);
      expect(["submitting", "queued"]).toContain(firstProjection.status);
    }

    // Reason for the fix: what the user reported is that in guide/steer mode a message appears briefly and is then lost;
    // so it is not enough to verify the moment of enqueue; also wait a short while to confirm it is still in the steer queue,
    // has been turned into an ordinary local queue, or has already been projected into a user message.
    await browser.pause(1500);
    const stableProjection = await getGuidedPromptProjection(guidedMarker);
    expect(stableProjection.location).not.toBe("missing");
  });

  it("guide 模式下 active goal 运行中发送引导消息，不得 stop active target", async function () {
    this.timeout(150000);

    await prepareV4ConversationE2E({ resetDraftBeforeProvider: true });
    expect((await readSettings()).sparkInteractionBehavior).toBe("guide");

    const runId = Date.now();
    await establishGuideGoalSession(`E2E_RUNNING_GUIDE_GOAL_SEED_ACTIVE_${runId}`);
    const goalMarker = `E2E_RUNNING_GUIDE_GOAL_ACTIVE_${runId}`;
    const guidedMarker = `E2E_RUNNING_GUIDE_GOAL_STEER_${runId}`;
    const requestCountBefore = await getUpstreamRequestRecordCount();
    const lastRequestIndexBefore = requestCountBefore - 1;

    const goalPrompt = `/goal E2E_SLOW_STREAM ${goalMarker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(goalPrompt);
    await waitForV4ComposerText("", "running guide goal steer 目标消息发送后输入框没有清空");
    await waitForV4UserMessageContaining(goalMarker);
    await waitForUpstreamRequest(
      {
        includes: [goalMarker, "Continue working toward the active session goal"],
      },
      "running guide goal steer active goal continuation request 没有发出",
      30000,
      { afterIndex: lastRequestIndexBefore },
    );
    await waitForV4GoalProjection(
      goalMarker,
      ["active"],
      "running guide goal steer 没有形成 active goal 投影",
    );

    const guidedPrompt = `${guidedMarker}: Guide the active goal without stopping it.`;
    await sendV4Prompt(guidedPrompt);
    await waitForV4ComposerText("", "running guide goal steer 引导消息发送后输入框没有清空");

    const firstProjection = await waitForGuidedPromptProjection(guidedMarker);
    expect(firstProjection.location).not.toBe("missing");
    if (firstProjection.location === "queue") {
      expect(["turn-steer", "text"]).toContain(firstProjection.kind);
      expect(["submitting", "queued"]).toContain(firstProjection.status);
    }

    await waitForUpstreamRequestContaining(guidedMarker, 30000);
    const afterGuide = await getV4ConversationState();
    expect(afterGuide.stopRequested).toBe(false);
    const goalAfterGuide = await waitForV4GoalProjection(
      goalMarker,
      ["active", "verifying"],
      "running guide goal steer drain 后 active goal 投影丢失",
    );
    expect(goalAfterGuide.objective).toContain(goalMarker);

    await browser.pause(1500);
    const stableProjection = await getGuidedPromptProjection(guidedMarker);
    expect(stableProjection.location).not.toBe("missing");
    const stableSnapshot = await getV4ConversationState();
    expect(stableSnapshot.stopRequested).toBe(false);
    const stableGoal = await getV4GoalProjection();
    expect(stableGoal?.status).toBe("active");
    expect(stableGoal?.objective).toContain(goalMarker);
  });

  it("guide 模式下 goal verifier 运行中发送消息，应保留为 future queue 且不 stop active target", async function () {
    this.timeout(150000);

    await prepareV4ConversationE2E({ resetDraftBeforeProvider: true });
    expect((await readSettings()).sparkInteractionBehavior).toBe("guide");

    const runId = Date.now();
    await establishGuideGoalSession(`E2E_RUNNING_GUIDE_GOAL_SEED_VERIFY_${runId}`);
    const goalMarker = `E2E_RUNNING_GUIDE_GOAL_VERIFY_${runId}`;
    const guidedMarker = `E2E_RUNNING_GUIDE_GOAL_VERIFY_QUEUE_${runId}`;
    const requestCountBefore = await getUpstreamRequestRecordCount();
    const lastRequestIndexBefore = requestCountBefore - 1;

    const goalPrompt = `/goal ${goalMarker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`;
    await sendV4Prompt(goalPrompt);
    await waitForV4ComposerText(
      "",
      "running guide goal verifier steer 目标消息发送后输入框没有清空",
    );
    await waitForV4UserMessageContaining(goalMarker);
    await waitForUpstreamRequest(
      {
        includes: [goalMarker, "Verify whether the active session goal"],
      },
      "running guide goal verifier steer 没有进入 verifier request",
      90000,
      { afterIndex: lastRequestIndexBefore },
    );
    await waitForV4GoalProjection(
      goalMarker,
      ["active", "verifying"],
      "running guide goal verifier steer 没有形成 verifier goal 投影",
    );

    const guidedPrompt = `${guidedMarker}: Queue guidance while the active verifier keeps running.`;
    await sendV4Prompt(guidedPrompt);
    await waitForV4ComposerText(
      "",
      "running guide goal verifier steer 引导消息发送后输入框没有清空",
    );

    const firstProjection = await waitForGuidedPromptProjection(guidedMarker);
    expect(firstProjection.location).toBe("queue");
    if (firstProjection.location !== "queue") {
      throw new Error(
        `running guide goal verifier queue 投影位置不正确: ${JSON.stringify(firstProjection)}`,
      );
    }
    expect(firstProjection.kind).toBe("text");
    expect(firstProjection.status).toBe("queued");

    const afterGuide = await getV4ConversationState();
    expect(afterGuide.stopRequested).toBe(false);
    const goalAfterGuide = await getV4GoalProjection();
    expect(["active", "verifying"]).toContain(goalAfterGuide?.status);
    expect(goalAfterGuide?.objective).toContain(goalMarker);
  });
});

async function establishGuideGoalSession(seedMarker: string) {
  // Reason for the fix: draft prewarm is not a product precondition state of active goal/goal verifier; using /goal directly
  // as the first input would mix prewarm admission into the assertion. First establish a stable session, then verify the goal chain.
  await sendV4Prompt(
    `${seedMarker}: Reply with exactly "${GUIDE_GOAL_SEED_REPLY}" and no other text.`,
  );
  await waitForV4ComposerText("", "running guide goal seed 发送后输入框没有清空");
  await waitForV4UserMessageContaining(seedMarker);
  await waitForV4AssistantMessageContaining(GUIDE_GOAL_SEED_REPLY);
  await waitForV4ConversationState(
    (snapshot) =>
      snapshot.taskId !== null &&
      snapshot.state !== "streaming" &&
      snapshot.runtimeStatus !== "streaming",
    "running guide goal seed 没有建立稳定 session",
    30000,
  );
}

async function waitForV4GoalProjection(
  marker: string,
  statuses: readonly string[],
  timeoutMsg: string,
) {
  let latest = await getV4GoalProjection();
  try {
    await browser.waitUntil(
      async () => {
        latest = await getV4GoalProjection();
        return (
          latest?.objective?.includes(marker) === true &&
          latest.status !== null &&
          statuses.includes(latest.status)
        );
      },
      { timeout: 30000, timeoutMsg },
    );
  } catch (error) {
    latest = await getV4GoalProjection();
    throw new Error(`${timeoutMsg}; latest=${JSON.stringify(latest)}`, { cause: error });
  }
  if (!latest) {
    throw new Error(`${timeoutMsg}; latest=null`);
  }
  return latest;
}

type GuidedPromptProjection =
  | { location: "queue"; kind: string | null; status: string | null }
  | { location: "user-message"; id: string | null }
  | { location: "missing"; queue: unknown[]; userMessages: unknown[] };

interface GuideTimelineMarkers {
  baseMarker: string;
  finalAssistantMarker: string;
  guideOneMarker: string;
  guideTwoMarker: string;
  middleAssistantMarker: string;
}

interface GuideTimelineDomSnapshot {
  historyTriggerCount: number;
  sequence: string[];
  turnId: string | null;
}

async function waitForGuideTimelineDomOrder(
  markers: GuideTimelineMarkers,
  expectedSequence: string[],
): Promise<GuideTimelineDomSnapshot> {
  let latest: GuideTimelineDomSnapshot = {
    historyTriggerCount: 0,
    sequence: [],
    turnId: null,
  };
  try {
    await browser.waitUntil(
      async () => {
        latest = await getGuideTimelineDomSnapshot(markers);
        return JSON.stringify(latest.sequence) === JSON.stringify(expectedSequence);
      },
      {
        timeout: 30000,
        timeoutMsg: "P06 steer 与工作段没有按 CLI row 全序渲染",
      },
    );
  } catch (error) {
    latest = await getGuideTimelineDomSnapshot(markers);
    throw new Error(
      `P06 steer DOM 顺序错误; expected=${JSON.stringify(expectedSequence)}; latest=${JSON.stringify(latest)}`,
      { cause: error },
    );
  }
  return latest;
}

function getGuideTimelineDomSnapshot(
  markers: GuideTimelineMarkers,
): Promise<GuideTimelineDomSnapshot> {
  return browser.execute(
    (timelineTestId, historyTriggerPrefix, expectedMarkers) => {
      const normalizeText = (value: string) => value.replace(/\u00a0/g, " ").trim();
      const timeline = document.querySelector<HTMLElement>(`[data-testid="${timelineTestId}"]`);
      const rowElements = Array.from(
        timeline?.querySelectorAll<HTMLElement>("[data-row-id]") ?? [],
      );
      const baseRow = rowElements.find(
        (element) =>
          element.classList.contains("group/user-row") &&
          normalizeText(element.innerText).includes(expectedMarkers.baseMarker),
      );
      const turn = baseRow?.closest<HTMLElement>("[data-turn-id]") ?? null;
      if (!turn) {
        return { historyTriggerCount: 0, sequence: [], turnId: null };
      }

      const sequence = Array.from(
        turn.querySelectorAll<HTMLElement>(
          `[data-row-id],[data-testid^="${historyTriggerPrefix}-"]`,
        ),
      )
        .map((element) => {
          const testIdValue = element.getAttribute("data-testid") ?? "";
          if (testIdValue.startsWith(`${historyTriggerPrefix}-`)) return "work-segment";
          const text = normalizeText(element.innerText);
          if (text.includes(expectedMarkers.baseMarker)) return "base-user";
          if (text.includes(expectedMarkers.guideOneMarker)) return "guide-one";
          if (text.includes(expectedMarkers.middleAssistantMarker)) return "middle-assistant";
          if (text.includes(expectedMarkers.guideTwoMarker)) return "guide-two";
          if (text.includes(expectedMarkers.finalAssistantMarker)) return "final-assistant";
          return null;
        })
        .filter((item) => item !== null);

      return {
        historyTriggerCount: sequence.filter((item) => item === "work-segment").length,
        sequence,
        turnId: turn.getAttribute("data-turn-id"),
      };
    },
    TID_V4_TIMELINE,
    TID_CHAT_ASSISTANT_HISTORY_TRIGGER,
    markers,
  );
}

async function waitForGuidedPromptProjection(marker: string): Promise<GuidedPromptProjection> {
  let latest: GuidedPromptProjection = {
    location: "missing",
    queue: [],
    userMessages: [],
  };
  await browser.waitUntil(
    async () => {
      latest = await getGuidedPromptProjection(marker);
      return latest.location !== "missing";
    },
    {
      timeout: 30000,
      timeoutMsg: `running guide steer 没有观察到引导消息投影: ${marker}`,
    },
  );
  return latest;
}

async function getGuidedPromptProjection(marker: string): Promise<GuidedPromptProjection> {
  const queue = await getQueueItems();
  const queued = queue.find((item) => item.content.includes(marker));
  if (queued) {
    return {
      kind: queued.kind,
      location: "queue",
      status: queued.status,
    };
  }

  const userMessages = await getV4Messages("user");
  const message = userMessages.find((candidate) => candidate.text.includes(marker));
  if (message) {
    return {
      id: message.id,
      location: "user-message",
    };
  }

  return {
    location: "missing",
    queue,
    userMessages,
  };
}

async function stopIfBusy() {
  const snapshot = await getV4ConversationState().catch(() => null);
  // Reason for the fix: while the goal verifier runs, the ChatView ordinary message state may already be idle,
  // but the task runtime is still streaming; the cleanup phase must stop it additionally by the runtime state.
  if (snapshot?.state !== "streaming" && snapshot?.runtimeStatus !== "streaming") {
    return;
  }
  await clickV4Stop().catch(() => undefined);
  await waitForV4ConversationState(
    (candidate) => candidate.state !== "streaming" && candidate.runtimeStatus !== "streaming",
    "running guide steer 清理阶段没有退出 streaming",
    30000,
  ).catch(() => undefined);
  await getQueueItems().catch(() => []);
}
