import {
  TID_AUTOMATION_CARD,
  TID_AUTOMATION_FORM_TITLE,
  TID_AUTOMATION_SCHEDULE_PREVIEW,
  TID_AUTOMATIONS_LIST,
  TID_CONFIRM_DIALOG_CONFIRM,
  TID_CRON_CREATE_CARD,
  TID_CRON_CREATE_OPEN,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  pinE2ELocale,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { expandAssistantHistoriesWithContent } from "#e2e/helpers/conversation-session-tool-diagnostics";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

// Aligned with fixtures/upstream/conversation-session/conversation-session-automation-cron-relative.json:
// The marker in the prompt triggers the replayed relative-time CronCreate (delayMinutes=5, no cron, one-shot).
const MARKER = "E2E_AUTOMATION_CRON_RELATIVE";
const AUTOMATION_TITLE = "E2E_CRON_RELATIVE_ONESHOT";

/**
 * In-session relative-time CronCreate (delayMinutes) → host converts and persists the schedule → detail/list one-shot semantics, end to end.
 *
 * The model response goes through upstream replay; CronCreate really executes, and the host uses the real clock to convert delayMinutes into
 * a future one-shot schedule. It does not wait for the task to really fire (delayMinutes=5 is far longer than the case), so it is deterministic.
 */
describe("会话内相对时间一次性定时任务 E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("delayMinutes 创建一次性任务 → 详情与列表显示自定义而非重复频率", async function () {
    this.timeout(150000);

    await prepareV4ConversationE2E({ resetDraftBeforeProvider: true });
    // The first frame follows the host language, which is English on the mac runner; seedSettings has no effect on an already started renderer, so pinE2ELocale must be used.
    await pinE2ELocale("zh-CN");

    // 1) Trigger the replayed relative-time CronCreate and approve the side-effect permission, then wait for the tool to really execute and persist.
    await sendV4Prompt(`${MARKER} remind me to drink water in 5 minutes`);
    await waitForV4TimelineContaining(MARKER);
    await approveV4Permission();
    await waitForV4Pane(
      (snapshot) =>
        snapshot.sessionId !== null && snapshot.sessionId !== "draft" && !snapshot.canStop,
      "会话内相对时间 CronCreate 没有完成",
      90000,
    );

    // 2) A CronCreate card appears in the chat and shows the task title.
    await expandAssistantHistoriesWithContent();
    await waitForTestIdByDom(TID_CRON_CREATE_CARD, {
      timeout: 15000,
      timeoutMsg: "会话内没有渲染相对时间 CronCreate 定时任务卡片",
    });
    await browser.waitUntil(
      async () => (await readTestIdText(TID_CRON_CREATE_CARD)).includes(AUTOMATION_TITLE),
      {
        timeout: 10000,
        timeoutMsg: `CronCreate 卡片没有显示定时任务标题：${AUTOMATION_TITLE}`,
      },
    );

    // 3) Direct to detail: for a relative-time task the host generates a compatible cron + minute scheduleRule,
    // and the read-only summary must show "Custom", and must not echo it as a visual repeat frequency.
    await clickTestIdByDom(TID_CRON_CREATE_OPEN, {
      timeoutMsg: "CronCreate 卡片没有可点击的「去到定时任务」按钮",
    });
    await browser.waitUntil(
      async () => (await readTestIdValue(TID_AUTOMATION_FORM_TITLE)) === AUTOMATION_TITLE,
      {
        timeout: 15000,
        timeoutMsg: `任务详情没有回显会话创建的标题：${AUTOMATION_TITLE}`,
      },
    );
    await waitForTestIdByDom(TID_AUTOMATION_SCHEDULE_PREVIEW, {
      timeout: 10000,
      timeoutMsg: "相对时间任务详情没有显示只读调度摘要",
    });
    expect(await readTestIdText(TID_AUTOMATION_SCHEDULE_PREVIEW)).toBe("自定义");

    // 4) Regression: a one-shot task detail with no modification must return directly to the list, with no "unsaved" confirmation dialog.
    // The detail page back navigation has moved to the Settings header breadcrumb; it mounts outside the edit page, and the sidebar test id
    // does not exist on the current surface, so the real breadcrumb must be clicked to return to the list.
    await clickAutomationsBreadcrumbBack();
    expect(await hasVisibleTestId(TID_CONFIRM_DIALOG_CONFIRM)).toBe(false);
    await waitForTestIdByDom(TID_AUTOMATIONS_LIST, {
      timeout: 15000,
      timeoutMsg: "无修改返回没有直接回到任务列表（疑似误弹未保存确认框）",
    });

    // 5) Regression: a one-shot task list card shows "Custom · next run ...", and must not wrongly show a repeating "every 5 minutes".
    const badgeText = await readScheduleBadgeText();
    expect(badgeText).toContain("自定义");
    expect(badgeText).toContain("下次运行");
    expect(badgeText).not.toContain("每 ");
    const cardText = await readTestIdText(TID_AUTOMATION_CARD);
    // The Card shows the cumulative count of scheduled and immediate runs; a one-shot task's maxRuns must not be used as the denominator, to avoid misleading users.
    expect(cardText).toContain("已运行 0 次");
    expect(cardText).not.toContain("0/1");
  });
});

/** The Automations breadcrumb in the Settings header is the real entry for returning from the task detail to the list. */
async function clickAutomationsBreadcrumbBack(): Promise<void> {
  const buttons = await browser.$$("nav[aria-label] button");
  for (const button of buttons) {
    if (/Automations|自动化/u.test(await button.getText())) {
      await button.click();
      return;
    }
  }
  throw new Error("任务详情没有返回 Automations 列表的 breadcrumb 入口");
}

/** Read the visible text of an element by test id. */
async function readTestIdText(currentTestId: string): Promise<string> {
  return browser.execute((tid) => {
    const el = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
      (item) => item.dataset.testid === tid,
    );
    return el?.textContent?.trim() ?? "";
  }, currentTestId);
}

/** Read the current value of an input/textarea, to avoid misjudging a controlled form via textContent. */
async function readTestIdValue(currentTestId: string): Promise<string> {
  return browser.execute((tid) => {
    const element = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[data-testid="${tid}"]`,
    );
    return element?.value ?? "";
  }, currentTestId);
}

/** Whether an element with a test id is currently mounted (used to assert the confirmation dialog did not appear). */
async function hasVisibleTestId(currentTestId: string): Promise<boolean> {
  return browser.execute(
    (tid) => Boolean(document.querySelector(`[data-testid="${tid}"]`)),
    currentTestId,
  );
}

/** Read the schedule badge text of a list card (the schedule-text inside AutomationScheduleBadge). */
async function readScheduleBadgeText(): Promise<string> {
  return browser.execute(
    () =>
      document
        .querySelector<HTMLElement>('[data-testid="automation-schedule-text"]')
        ?.textContent?.trim() ?? "",
  );
}
