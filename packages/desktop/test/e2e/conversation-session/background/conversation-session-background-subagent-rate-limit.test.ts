import { TID_V4_SUBAGENT_OPEN_SIDE_PANE } from "@spark/shared/test-ids";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  getUpstreamRequestEvidence,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import {
  expandAssistantHistoriesWithContent,
  waitForToolCallBlockByToolCallId,
} from "#e2e/helpers/conversation-session-tool";
import { getToolCallDiagnostics } from "#e2e/helpers/conversation-session-tool-diagnostics";
import {
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";
import {
  beginConversationTelemetryCapture,
  readConversationReportRequests,
  waitForConversationReportInventory,
} from "#e2e/helpers/conversation-telemetry-parity-capture";

const BG26_TIMEOUT_MS = 240000;
const PARENT_MARKER = "E2E_BACKGROUND_SUBAGENT_RATE_LIMIT_PARENT";
const PARENT_DONE = "E2E_BACKGROUND_SUBAGENT_RATE_LIMIT_PARENT_DONE";
const CHILD_MARKER = "E2E_BACKGROUND_SUBAGENT_RATE_LIMIT_CHILD";
const TOOL_CALL_ID = "toolu_e2e_background_subagent_rate_limit_agent";
const RATE_LIMIT_ERROR_PREFIX =
  "Requests are too frequent. Please reduce your request frequency, wait a short moment, and retry your request. Request id: ";
const PROVIDER_ERROR = `${RATE_LIMIT_ERROR_PREFIX}e2e-background-subagent-rate-limit`;
const MERGED_PARENT_MARKER = "E2E_BG26_MERGED_PARENT";
const MERGED_PARENT_DONE = "E2E_BG26_MERGED_PARENT_DONE";
const MERGED_COMPLETED_RESULT = "E2E_BG26_MERGED_COMPLETED_RESULT";
const MERGED_COMPLETED_TOOL_CALL_ID = "toolu_e2e_bg26_merged_completing_agent";
const MERGED_FIRST_FAILED_AGENT = {
  toolCallId: "toolu_e2e_bg26_merged_first_failing_agent",
  providerError: `${RATE_LIMIT_ERROR_PREFIX}e2e-bg26-merged-first-failure`,
};
const MERGED_LAST_FAILED_AGENT = {
  toolCallId: "toolu_e2e_bg26_merged_last_failing_agent",
  providerError: `${RATE_LIMIT_ERROR_PREFIX}e2e-bg26-merged-last-failure`,
};
/** The body the first failing child wrote before the 429; the failure notification puts it into `<result>` as a partial report. */
const MERGED_FIRST_PARTIAL_REPORT = "E2E_BG26_MERGED_FIRST_PARTIAL_REPORT";

interface FailedAgentExpectation {
  toolCallId: string;
  providerError: string;
  /** Text that must not appear in this card's failure hover: results or reasons of other notifications in the same batch, and the partial report given only to the model for this task. */
  foreignTexts?: readonly string[];
  /** Turn of a single notification: the hover shows only the provider's original text, without the `Agent "…" failed:` prefix. */
  exactTooltip?: boolean;
}

describe("会话区 background subagent 429 错误展示 E2E", () => {
  before(async function () {
    this.timeout(BG26_TIMEOUT_MS);
    await prepareV4ConversationE2E();
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("BG26: 429 原始错误进入 subagent result、失败 hover 和 restore snapshot", async function () {
    this.timeout(BG26_TIMEOUT_MS);

    const telemetryCapture = await beginConversationTelemetryCapture();
    const prompt = `${PARENT_MARKER}: launch one background Agent and finish after its failed task notification with ${PARENT_DONE}.`;
    // Bug cause: v4 deleted chat-input/chat-view, and the old formal case waited in the before hook for
    // the legacy composer, so the real scenario never ran. Sending, timeline and session switching all go through the v4 contract.
    await sendV4Prompt(prompt);
    await waitForV4TimelineContaining(PARENT_MARKER, 60000);
    await waitForToolCallBlockByToolCallId(TOOL_CALL_ID, 60000);

    // Bug root cause: the old assertion waited directly for the parent notification; on failure it could not tell whether the child's physical request
    // whether it reached the replay server. First establish a child request barrier, so the shard log clearly distinguishes a network
    // send stall from a stall in the 429 terminal/notification projection.
    await waitForUpstreamRequest(
      { lastUserMessageIncludes: [CHILD_MARKER] },
      "background subagent child 请求没有到达 replay server",
      60000,
    );
    await waitForUpstreamRequest(
      {
        includes: [
          `<tool-use-id>${TOOL_CALL_ID}</tool-use-id>`,
          "<status>failed</status>",
          // The failure reason is only after "failed: " in the summary, and there is no <error> any more.
          `failed: ${PROVIDER_ERROR}</summary>`,
        ],
      },
      "background subagent failed notification 没有透传 provider 原始错误",
      90000,
    );
    // This task's notification block no longer carries <error>; a same-named tag elsewhere in the request does not affect the judgment.
    const [notificationRequest] = await getUpstreamRequestEvidence({
      includes: [`<tool-use-id>${TOOL_CALL_ID}</tool-use-id>`, "<status>failed</status>"],
    });
    const notificationBlock = taskNotificationBlocks(notificationRequest!.requestJson).find(
      (block) => block.includes(`<tool-use-id>${TOOL_CALL_ID}</tool-use-id>`),
    );
    expect(notificationBlock).toContain(`failed: ${PROVIDER_ERROR}</summary>`);
    expect(notificationBlock).not.toContain("<error>");
    await waitForV4TimelineContaining(PARENT_DONE, 90000);
    await waitForConversationReportInventory(telemetryCapture, {
      message_completion: 2,
    });
    const reports = await readConversationReportRequests(telemetryCapture);
    // The early staging assertion has no background step; the later first-terminal settlement already requires a failure to also report a zero-usage Agent summary.
    // A request returning 429 has no usage, so the failed call cannot be counted as confirmed billed usage.
    expect(
      reports.filter(
        (report) =>
          report.element_name === "agent_step" &&
          (report.event_extra_detail as Record<string, unknown> | undefined)?.agent_role ===
            "background subagent",
      ),
    ).toEqual([
      expect.objectContaining({
        event_extra_detail: expect.objectContaining({
          agent_role: "background subagent",
          tool_name: "Agent",
          status: "fail",
          // Reporting strips the error body per the privacy contract; the UI/restore below still verifies the same provider original text.
          error_msg: "[redacted]",
          error_type: "TOOL_EXEC_ERROR",
          model_request_count: "0",
          token_usage_scope: "",
          total_tokens: "0",
        }),
      }),
    ]);
    expect(
      reports.filter(
        (report) =>
          report.element_name === "message_completion" &&
          ["child_session_id", "parent_tool_call_id"].some((key) =>
            Object.hasOwn(
              (report.event_extra_detail as Record<string, unknown> | undefined) ?? {},
              key,
            ),
          ),
      ),
    ).toHaveLength(0);
    const idleSnapshot = await waitForV4Pane(
      (snapshot) =>
        snapshot.sessionId !== null && snapshot.sessionId !== "draft" && !snapshot.canStop,
      "background subagent 429 notification 后父会话没有回到 idle",
      60000,
    );
    if (!idleSnapshot.sessionId || idleSnapshot.sessionId === "draft") {
      throw new Error(`background subagent 429 case 缺少 taskId: ${JSON.stringify(idleSnapshot)}`);
    }

    const sourceTaskId = idleSnapshot.sessionId;
    const failedAgent = {
      toolCallId: TOOL_CALL_ID,
      providerError: PROVIDER_ERROR,
      exactTooltip: true,
    };
    await assertFailedAgentSurface("live", failedAgent);

    await switchAwayAndBack(sourceTaskId, PARENT_DONE);

    await assertFailedAgentSurface("restored", failedAgent);
  });

  it("BG26 合并通知：失败、完成、失败三条通知同批回传，各卡显示自己的终态", async function () {
    this.timeout(BG26_TIMEOUT_MS);

    await startNewV4Draft();
    await sendV4Prompt(
      `${MERGED_PARENT_MARKER}: launch three background Agents and finish after their task notifications with ${MERGED_PARENT_DONE}.`,
    );
    await waitForV4TimelineContaining(MERGED_PARENT_MARKER, 60000);
    for (const toolCallId of [
      MERGED_FIRST_FAILED_AGENT.toolCallId,
      MERGED_COMPLETED_TOOL_CALL_ID,
      MERGED_LAST_FAILED_AGENT.toolCallId,
    ]) {
      await waitForToolCallBlockByToolCallId(toolCallId, 60000);
    }
    // The three notifications must enter the same provider request, otherwise the projection of merged notifications cannot be tested.
    await waitForUpstreamRequest(
      {
        lastUserMessageIncludes: [
          `failed: ${MERGED_FIRST_FAILED_AGENT.providerError}</summary>`,
          MERGED_COMPLETED_RESULT,
          `failed: ${MERGED_LAST_FAILED_AGENT.providerError}</summary>`,
        ],
      },
      "三条 background Agent notification 没有合并到同一个 provider request",
      90000,
    );
    // The first failing child wrote a body before the 429: its failure notification carries a partial report, which the parent model can use to continue;
    // the last failing child never wrote a body, and carries no <result>.
    const [mergedNotificationRequest] = await getUpstreamRequestEvidence({
      lastUserMessageIncludes: [
        `<tool-use-id>${MERGED_FIRST_FAILED_AGENT.toolCallId}</tool-use-id>`,
        `<tool-use-id>${MERGED_LAST_FAILED_AGENT.toolCallId}</tool-use-id>`,
      ],
    });
    const mergedBlocks = taskNotificationBlocks(mergedNotificationRequest!.requestJson);
    const firstFailedBlock = mergedBlocks.find((block) =>
      block.includes(`<tool-use-id>${MERGED_FIRST_FAILED_AGENT.toolCallId}</tool-use-id>`),
    );
    const lastFailedBlock = mergedBlocks.find((block) =>
      block.includes(`<tool-use-id>${MERGED_LAST_FAILED_AGENT.toolCallId}</tool-use-id>`),
    );
    expect(firstFailedBlock).toContain(`<result>${MERGED_FIRST_PARTIAL_REPORT}</result>`);
    expect(lastFailedBlock).not.toContain("<result>");
    await waitForV4TimelineContaining(MERGED_PARENT_DONE, 90000);
    const idleSnapshot = await waitForV4Pane(
      (snapshot) =>
        snapshot.sessionId !== null && snapshot.sessionId !== "draft" && !snapshot.canStop,
      "合并通知消费后父会话没有回到 idle",
      60000,
    );
    if (!idleSnapshot.sessionId || idleSnapshot.sessionId === "draft") {
      throw new Error(`合并通知 case 缺少 taskId: ${JSON.stringify(idleSnapshot)}`);
    }

    const sourceTaskId = idleSnapshot.sessionId;
    await assertMergedAgentSurfaces("merged live");

    await switchAwayAndBack(sourceTaskId, MERGED_PARENT_DONE);

    await assertMergedAgentSurfaces("merged restored");
  });
});

async function switchAwayAndBack(sourceTaskId: string, doneMarker: string) {
  await startNewV4Draft();
  await selectV4TaskById(sourceTaskId);
  await waitForV4Pane(
    (snapshot) => snapshot.sessionId === sourceTaskId && !snapshot.canStop,
    "background subagent 429 case 切回后没有完成原 task snapshot restore",
    30000,
  );
  await waitForV4TimelineContaining(doneMarker, 60000);
}

async function assertMergedAgentSurfaces(stage: string) {
  // Bug cause: merged notifications once read tags across blocks. The reason on the first failure card took the <result> of a completed task in the same batch;
  // later notification blocks did not update the card, and the last failure card stayed at the launch ACK's completed.
  // The <result> of a failure notification is a partial report given only to the model; the merged turn has no structured reason, and if the App does not discard it,
  // the failure reason falls back to this body, and the hover is then no longer the failure reason.
  await assertFailedAgentSurface(stage, {
    ...MERGED_FIRST_FAILED_AGENT,
    foreignTexts: [
      MERGED_COMPLETED_RESULT,
      MERGED_LAST_FAILED_AGENT.providerError,
      MERGED_FIRST_PARTIAL_REPORT,
    ],
  });
  await assertFailedAgentSurface(stage, {
    ...MERGED_LAST_FAILED_AGENT,
    foreignTexts: [MERGED_COMPLETED_RESULT, MERGED_FIRST_FAILED_AGENT.providerError],
  });
  await waitForAgentCardStatus(MERGED_COMPLETED_TOOL_CALL_ID, "completed", stage);
}

async function waitForAgentCardStatus(toolCallId: string, status: string, stage: string) {
  let latestDiagnostics: Awaited<ReturnType<typeof getToolCallDiagnostics>> | null = null;
  try {
    await browser.waitUntil(
      async () => {
        // Bug root cause: after recovery the completed turn is collapsed by default, and the failed Agent row is not yet mounted; the old assertion
        // checked the block first and then expanded the history, so it misreported the persisted 429 state as a lost restore.
        await expandAssistantHistoriesWithContent();
        latestDiagnostics = await getToolCallDiagnostics({
          type: "toolCallId",
          value: toolCallId,
        });
        return latestDiagnostics.matchedBlock?.status === status;
      },
      {
        timeout: 30000,
        timeoutMsg: `${stage} Agent 卡没有进入 ${status}: ${toolCallId}`,
      },
    );
  } catch (error) {
    throw new Error(
      `${stage} Agent 卡没有进入 ${status}: ${toolCallId}; latest=${JSON.stringify(latestDiagnostics)}`,
      { cause: error },
    );
  }
}

async function assertFailedAgentSurface(stage: string, agent: FailedAgentExpectation) {
  // Bug cause: the child 429 and the parent failed notification were persisted successfully, but the v4 Agent
  // card projection still kept completed. Here the user-visible state is constrained directly, to avoid continuing to depend on the deleted
  // legacy renderer store projection and masking a real product regression.
  await waitForAgentCardStatus(agent.toolCallId, "failed", stage);

  const blockSnapshot = await waitForToolCallBlockByToolCallId(agent.toolCallId, 30000);
  // Bug root cause: the Agent card product contract has changed to "parent conversation one-line summary + right-side child session",
  // canToggle=false, and the expandable tool-summary-trigger is no longer rendered. The old E2E continuing to expand would necessarily
  // fail falsely; the original 429 error is constrained by two layers of evidence: the provider request and the failure-state tooltip.
  const sidePaneAction = await $(`[data-testid="${blockSnapshot.testId}"]`).$(
    `[data-testid^="${TID_V4_SUBAGENT_OPEN_SIDE_PANE}-"]`,
  );
  await sidePaneAction.waitForDisplayed({
    timeout: 10000,
    timeoutMsg: `${stage} Agent 卡没有右侧 child session 入口`,
  });
  // The tooltip trigger may render only an icon with no readable text; the visible copy is judged by the whole Agent card.
  expect(["执行失败", "Failed"].some((label) => blockSnapshot.text.includes(label))).toBe(true);
  const block = await $(`[data-testid="${blockSnapshot.testId}"]`);
  const failedStatus = await block.$('[data-slot="tooltip-trigger"]');
  await failedStatus.waitForDisplayed({
    timeout: 10000,
    timeoutMsg: `${stage} Agent 卡没有失败 tooltip trigger`,
  });
  // The E2E system language follows the runner; both supported languages must keep the existing failure copy and the same hover interaction.
  await hoverFailedAgentStatus(blockSnapshot.testId, stage, agent);
  await $('[data-testid^="v4-session-pane-"]').moveTo({
    xOffset: 20,
    yOffset: 20,
  });

  const current = await getV4PaneSnapshot();
  expect(current.canStop).toBe(false);
}

async function hoverFailedAgentStatus(
  blockTestId: string,
  stage: string,
  agent: FailedAgentExpectation,
  attempt = 1,
): Promise<void> {
  // Bug root cause: card expansion and stream finalization make the Radix trigger remount; in a long batch a single moveTo
  // may land on the old node, or the pointer may still be at the same coordinates with no new pointerenter. Each time, take the trigger from the current
  // DOM again, move out of the card first and then do a real hover, and accept only the currently visible tooltip.
  const pane = await $('[data-testid^="v4-session-pane-"]');
  await pane.moveTo({ xOffset: 20, yOffset: 20 });
  const currentBlock = await $(`[data-testid="${blockTestId}"]`);
  const currentTrigger = await currentBlock.$('[data-slot="tooltip-trigger"]');
  await currentTrigger.waitForDisplayed({ timeout: 3000 });
  await currentTrigger.moveTo();

  let latestTooltipText: string | null = null;
  const opened = await browser
    .waitUntil(
      async () => {
        latestTooltipText = await browser.execute(() => {
          const visibleTooltip = Array.from(
            document.querySelectorAll<HTMLElement>('[data-slot="tooltip-content"]'),
          ).find((element) => {
            const style = window.getComputedStyle(element);
            return (
              style.display !== "none" &&
              style.visibility !== "hidden" &&
              Number(style.opacity || "1") > 0 &&
              element.getClientRects().length > 0
            );
          });
          return visibleTooltip?.innerText ?? null;
        });
        // Radix maintains both the displayed content and an accessibility mirror, and innerText under some Chromium
        // timings returns two copies of the same text; the product constraint is that the visible tooltip fully contains the original error.
        return normalizeText(latestTooltipText ?? "").includes(normalizeText(agent.providerError));
      },
      {
        interval: 100,
        timeout: 3000,
        timeoutMsg: `${stage} 执行失败 hover 没有显示匹配的可见 tooltip`,
      },
    )
    .then(() => true)
    .catch(() => false);
  if (opened) {
    for (const foreignText of agent.foreignTexts ?? []) {
      expect(normalizeText(latestTooltipText ?? "")).not.toContain(normalizeText(foreignText));
    }
    if (agent.exactTooltip) {
      expect(collapseMirroredText(normalizeText(latestTooltipText ?? ""))).toBe(
        normalizeText(agent.providerError),
      );
    }
    return;
  }
  if (attempt >= 3) {
    throw new Error(
      `${stage} 执行失败 hover 没有显示可见 tooltip; latest=${JSON.stringify(latestTooltipText)}`,
    );
  }
  await hoverFailedAgentStatus(blockTestId, stage, agent, attempt + 1);
}

// Radix's accessibility mirror makes innerText return two copies of the same text; merge them into one before exact comparison.
function collapseMirroredText(value: string) {
  const half = value.slice(0, Math.floor((value.length - 1) / 2));
  return value === `${half} ${half}` ? half : value;
}

// Split out the notifications in the request by <task-notification> block, looking only at text blocks.
function taskNotificationBlocks(requestJson: unknown): string[] {
  const messages = (requestJson as { messages?: Array<{ content?: unknown }> }).messages ?? [];
  const text = messages
    .flatMap((message) =>
      typeof message.content === "string"
        ? [message.content]
        : Array.isArray(message.content)
          ? message.content.flatMap((block) => {
              const item = block as { text?: unknown; content?: unknown };
              if (typeof item.text === "string") return [item.text];
              return typeof item.content === "string" ? [item.content] : [];
            })
          : [],
    )
    .join("\n");
  return text.match(/<task-notification>[\s\S]*?<\/task-notification>/g) ?? [];
}

function normalizeText(value: string) {
  return value
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
