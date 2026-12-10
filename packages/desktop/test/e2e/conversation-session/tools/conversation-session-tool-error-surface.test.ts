import { expandAssistantHistoriesWithContent } from "#e2e/helpers/conversation-session-tool-diagnostics";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
  waitForV4ComposerText,
  waitForV4UserMessageContaining,
} from "#e2e/helpers/v4-conversation";
import { waitForUpstreamRequest } from "#e2e/helpers/conversation-session-network";
import { waitForFoldedToolCallBlockByToolCallId } from "#e2e/helpers/conversation-session-tool";
import { getToolCallDiagnostics } from "#e2e/helpers/conversation-session-tool-diagnostics";

const PARENT_MARKER = "E2E_TOOL_ERROR_SURFACE_PARENT";
const STALE_CHILD_MARKER = "E2E_TOOL_ERROR_SURFACE_STALE_CHILD";
const HEALTHY_CHILD_MARKER = "E2E_TOOL_ERROR_SURFACE_HEALTHY_CHILD";
const HEALTHY_CHILD_DONE = "E2E_TOOL_ERROR_SURFACE_HEALTHY_OK";
const PARENT_DONE = "E2E_TOOL_ERROR_SURFACE_PARENT_DONE";
const STALE_AGENT_TYPE = "e2e-stale-error-reviewer";
const HEALTHY_AGENT_TYPE = "e2e-healthy-error-reviewer";
const STALE_PROVIDER_ID = "e2e-stale-provider";
const STALE_MODEL_ID = "e2e-stale-model";
const STALE_ERROR_TEXT = `reason=provider-not-found; selection=${STALE_PROVIDER_ID}/${STALE_MODEL_ID}`;
const GENERIC_TURN_ERROR_TEXT = "Turn execution failed";
const STALE_AGENT_TOOL_CALL_ID = "toolu_e2e_tool_error_surface_stale_agent";
const HEALTHY_AGENT_TOOL_CALL_ID = "toolu_e2e_tool_error_surface_healthy_agent";

describe("会话区 toolcall 错误展示 E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("Z01: Agent 失败工具卡展示真实 provider 根因且不阻断同轮 sibling Agent", async function () {
    this.timeout(180000);

    await prepareV4ConversationE2E();

    const runId = Date.now();
    const marker = `${PARENT_MARKER}_${runId}`;
    const prompt = [
      `${marker}: launch two Agent tools in the same assistant response.`,
      `One must use subagent_type "${STALE_AGENT_TYPE}" for ${STALE_CHILD_MARKER}.`,
      `The other must use subagent_type "${HEALTHY_AGENT_TYPE}" for ${HEALTHY_CHILD_MARKER}.`,
      `After both tool results return, reply with exactly ${PARENT_DONE}.`,
    ].join(" ");

    await sendV4Prompt(prompt);
    await waitForV4ComposerText("", "tool error surface 首发后输入框没有清空");
    await waitForV4UserMessageContaining(marker);

    // The final reply collapses tool history; confirm the round completed first, then the shared helper expands the history to check both cards.
    await waitForV4AssistantMessageContaining(PARENT_DONE);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
      "tool error surface case 完成后没有回到 idle",
      60000,
    );

    // Fix reason: the same component instance is kept after the last round ends, and about 0.3 seconds later the tool card folds into the work record and remounts;
    // a generic waiter may hit the old card before the fold, and the subsequent hover lands on the unmounted status text, so the tooltip never appears.
    await waitForFoldedToolCallBlockByToolCallId(STALE_AGENT_TOOL_CALL_ID, 60000);
    await waitForFoldedToolCallBlockByToolCallId(HEALTHY_AGENT_TOOL_CALL_ID, 60000);

    await waitForToolBlockStatus(STALE_AGENT_TOOL_CALL_ID, "failed");
    await waitForToolBlockStatus(HEALTHY_AGENT_TOOL_CALL_ID, "completed");

    // V4 does not write the old taskMessagesByTaskId; read the real failed card's hover, avoiding misreading the old Store's empty array
    // as a lost error. The Registry rejects an invalid Provider before startup, and the root cause carries the full model identity.
    // Fix reason: after the round ends the tool card folds into the "worked" collapse, and when the collapse closes the card unmounts from the DOM; expand first, then hover.
    await expandAssistantHistoriesWithContent();
    const failureStatus = $(`[data-tool-call-id="${STALE_AGENT_TOOL_CALL_ID}"] .cursor-help`);
    await failureStatus.waitForDisplayed({ timeout: 15000 });
    // Radix's role=tooltip is the screen reader copy; the visible content is in tooltip-content.
    const tooltip = $('[data-slot="tooltip-content"]');
    await hoverUntilTooltipDisplayed(failureStatus, tooltip);
    const errorText = await tooltip.getText();
    expect(errorText).toContain(STALE_ERROR_TEXT);
    expect(errorText).not.toContain(GENERIC_TURN_ERROR_TEXT);

    await waitForUpstreamRequest(
      {
        excludes: [GENERIC_TURN_ERROR_TEXT],
        includes: [
          marker,
          STALE_AGENT_TOOL_CALL_ID,
          HEALTHY_AGENT_TOOL_CALL_ID,
          STALE_ERROR_TEXT,
          HEALTHY_CHILD_DONE,
        ],
      },
      "父 continuation 没有同时收到真实失败 tool_result 和 sibling Agent 成功结果",
      60000,
    );
  });
});

async function waitForToolBlockStatus(toolCallId: string, status: string, timeout = 60000) {
  let latestStatus: string | null = null;
  await browser.waitUntil(
    async () => {
      const diagnostics = await getToolCallDiagnostics({
        type: "toolCallId",
        value: toolCallId,
      });
      latestStatus = diagnostics.matchedBlock?.status ?? null;
      return latestStatus === status;
    },
    {
      timeout,
      timeoutMsg: `toolCallId=${toolCallId} 没有进入 ${status}; latestStatus=${latestStatus}`,
    },
  );
}

/**
 * Hover the status text until the tooltip is visible.
 * Fix reason: after the tool card folds into the work record, the expanded work record content keeps scrolling for about 250ms (scrollTop animates to 0);
 * Radix Tooltip closes while an ancestor scrolls (runtime record: 60ms delayed-open, 72ms scroll, 77ms closed).
 * A pointer staying in place does not re-trigger open; Radix needs a pointerleave before responding to pointermove again.
 * Each round first moves the pointer 3px left of the status text (the gap before the failure icon, landing on no other tooltip trigger),
 * then moves back onto the status text, letting the hover after the scroll stops open the tooltip.
 */
async function hoverUntilTooltipDisplayed(
  trigger: ReturnType<typeof $>,
  tooltip: ReturnType<typeof $>,
  timeout = 15000,
) {
  await browser.waitUntil(
    async () => {
      const element = await trigger;
      const { width } = await element.getSize();
      await browser
        .action("pointer", { parameters: { pointerType: "mouse" } })
        .move({ origin: element, x: -(Math.floor(width / 2) + 3), y: 0 })
        .perform();
      await element.moveTo();
      return tooltip
        .waitForDisplayed({ timeout: 1000 })
        .then(() => true)
        .catch(() => false);
    },
    { timeout, interval: 0, timeoutMsg: "失败状态文字悬停后 tooltip 没有显示" },
  );
}
