import {
  TID_CHAT_TOOL_CALL_BLOCK,
  TID_CHAT_LOADING,
  TID_V4_COMPOSER_SEND,
  TID_V4_TIMELINE_LOAD_OLDER,
} from "@spark/shared/test-ids";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  getV4TimelineScrollState,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const PROMPT_MARKER = "E2E_UNREGISTERED_TOOL_COLD_SNAPSHOT";
const FINAL_MARKER = `${PROMPT_MARKER}_DONE`;
const SNAPSHOT_TAIL_ROW_COUNT = 60;

describe("O17/CHL09 未注册工具终态冷快照", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("HLP01/CHL09：同一 turn 被尾窗截断后自动补齐且保持终态", async function () {
    this.timeout(120000);

    await prepareV4ConversationE2E();
    await sendV4Prompt(`${PROMPT_MARKER} 构造未注册 Grep 工具批次并在 continuation 后结束`);
    await waitForV4TimelineContaining(FINAL_MARKER, 60000);

    const terminal = await waitForV4Pane(
      (snapshot) =>
        snapshot.sessionId !== null &&
        snapshot.sessionId !== "draft" &&
        !snapshot.canStop &&
        snapshot.timelineText.includes(FINAL_MARKER),
      "未注册工具批次完成后会话没有进入 terminal",
      60000,
    );
    if (!terminal.sessionId || terminal.sessionId === "draft") {
      throw new Error("terminal 会话缺少 session id");
    }
    const sessionId = terminal.sessionId;

    const liveRows = await getV4TimelineScrollState();
    expect(liveRows.totalRowCount).toBeGreaterThan(SNAPSHOT_TAIL_ROW_COUNT);
    expect(await readTerminalUiState()).toMatchObject({
      loadingCount: 0,
      sendButtonExists: true,
    });

    // Reproduction key: renderer refresh creates a brand-new subscription, and the cold snapshot carries only the last 60 rows;
    // the same turn's turnHeader is already outside the window, so a leftover tool row must not be re-derived as running.
    await browser.refresh();
    await waitForV4Pane(
      (snapshot) => snapshot.sessionId === sessionId && !snapshot.canStop,
      "refresh 后 pane 没有恢复已完成会话",
      60000,
    );
    // HLP01 regression contract: the wire snapshot still has only the 60-row tail, but once the renderer sees the first
    // turn missing its header it must backfill transparently. The old implementation stayed stuck at 60 rows and showed "load earlier";
    // the user could only realign the virtual list with extra reverse scrolling to see the real-user query.
    await browser.waitUntil(
      async () => {
        const rows = await getV4TimelineScrollState();
        return (
          rows.totalRowCount > SNAPSHOT_TAIL_ROW_COUNT && rows.windowRowCount === rows.totalRowCount
        );
      },
      {
        timeout: 15000,
        timeoutMsg: "refresh 后同一 turn 的 60-row cold tail 没有自动补齐，仍需要手动或反向滚动",
      },
    );
    expect(
      await browser.execute(
        (testId) => Boolean(document.querySelector(`[data-testid="${testId}"]`)),
        TID_V4_TIMELINE_LOAD_OLDER,
      ),
    ).toBe(false);
    await waitForV4TimelineContaining(PROMPT_MARKER, 15000);
    await waitForV4TimelineContaining(FINAL_MARKER, 30000);
    await browser.pause(500);

    const restored = await readTerminalUiState();
    expect(restored.sendButtonExists).toBe(true);
    expect(restored.activeToolCount).toBe(0);
    expect(restored.loadingCount).toBe(0);
  });
});

function readTerminalUiState(): Promise<{
  activeToolCount: number;
  loadingCount: number;
  sendButtonExists: boolean;
}> {
  return browser.execute(
    (chatLoadingTestId, sendButtonTestId, toolCallBlockTestId) => {
      const sendButton = document.querySelector<HTMLButtonElement>(
        `[data-testid="${sendButtonTestId}"]`,
      );
      const toolSelector = `[data-testid^="${toolCallBlockTestId}-"]`;
      return {
        activeToolCount: document.querySelectorAll(
          `${toolSelector}[data-status="pending"],${toolSelector}[data-status="in_progress"]`,
        ).length,
        loadingCount: document.querySelectorAll(`[data-testid="${chatLoadingTestId}"]`).length,
        sendButtonExists: Boolean(sendButton),
      };
    },
    TID_CHAT_LOADING,
    TID_V4_COMPOSER_SEND,
    TID_CHAT_TOOL_CALL_BLOCK,
  );
}
