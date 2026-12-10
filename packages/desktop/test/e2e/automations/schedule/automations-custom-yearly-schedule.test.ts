import {
  TID_AUTOMATION_CARD,
  TID_AUTOMATION_CREATE_MANUALLY,
  TID_AUTOMATION_CUSTOM_CONFIRM,
  TID_AUTOMATION_CUSTOM_UNIT_OPTION,
  TID_AUTOMATION_CUSTOM_UNIT_SELECT,
  TID_AUTOMATION_FORM_PROMPT,
  TID_AUTOMATION_FORM_SUBMIT,
  TID_AUTOMATION_FORM_TITLE,
  TID_AUTOMATION_FREQUENCY_OPTION,
  TID_AUTOMATION_SCHEDULE_ADD,
  TID_AUTOMATION_SCHEDULE_PREVIEW,
  TID_AUTOMATION_YEAR_DAY_OPTION,
  TID_AUTOMATION_YEAR_MONTH_OPTION,
  TID_AUTOMATION_YEAR_MONTHDAY,
  TID_AUTOMATIONS_LIST,
  TID_AUTOMATIONS_OPEN,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  clickTestIdByWebDriver,
  setInputValueByTestIdDom,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { prepareConversationE2E } from "#e2e/helpers/conversation-session";
import { sel } from "#e2e/helpers/selectors";

/**
 * Scheduled task "Custom → Yearly" inline month/day picker end to end.
 *
 * Covers the newly added capability: under Custom + yearly frequency, the schedule row shows month/day pills; after changing month/day the schedule summary updates accordingly;
 * after saving, return to the list and re-enter edit, and the pills are restored from the persisted scheduleRule.months/monthDays.
 * Throughout it touches only the UI + local sqlite (no prompt sent, no dependence on scheduler polling), so it is deterministic.
 *
 * The target value is deliberately March 20: unrelated to "today", to avoid the default value happening to equal the target and distorting the assertion.
 */
describe("定时任务自定义年度月/日选择器 E2E", () => {
  const TARGET_MONTH = "3";
  const TARGET_DAY = "20";

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("Custom+年度出现月/日选择器，改值更新摘要并可保存复原", async function () {
    this.timeout(150000);

    await prepareConversationE2E({ skipProvider: true });

    // 1) Enter the scheduled tasks main view → default UI create, entering the edit form.
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, {
      timeoutMsg: "侧栏没有出现定时任务入口",
    });
    await clickTestIdByDom(TID_AUTOMATION_CREATE_MANUALLY, {
      timeoutMsg: "创建定时任务主按钮没有出现",
    });

    // 2) Fill in title + prompt.
    const title = `E2E_AUTOMATION_YEARLY_${Date.now()}`;
    await setInputValueByTestIdDom(TID_AUTOMATION_FORM_TITLE, title, {
      timeoutMsg: "定时任务标题输入没有出现",
    });
    await setInputValueByTestIdDom(TID_AUTOMATION_FORM_PROMPT, "每年生成一次年度总结", {
      timeoutMsg: "定时任务 prompt 输入没有出现",
    });

    // 3) First add a schedule row explicitly. A new task has no schedule by default, and the frequency selector belongs only to rows already added.
    await clickTestIdByWebDriver(TID_AUTOMATION_SCHEDULE_ADD, {
      timeoutMsg: "新建定时任务没有添加调度入口",
    });
    // 4) The "Add schedule" menu itself is the frequency selector. In the current UI, choosing Custom directly opens
    // the custom repeat dialog, without first rendering an ordinary frequency Select; the old case mistook a deleted intermediate state for the contract.
    await clickTestIdByWebDriver(testId(TID_AUTOMATION_FREQUENCY_OPTION, "custom"), {
      timeoutMsg: "添加调度菜单没有出现 Custom 选项",
    });

    // 5) In the dialog switch the unit to "Year", and confirm.
    await selectRadixOption(
      TID_AUTOMATION_CUSTOM_UNIT_SELECT,
      testId(TID_AUTOMATION_CUSTOM_UNIT_OPTION, "yearly"),
      "自定义重复弹窗没有出现「年」单位选项",
    );
    await clickTestIdByDom(TID_AUTOMATION_CUSTOM_CONFIRM, {
      timeoutMsg: "自定义重复弹窗没有出现确认按钮",
    });

    // 6) Unique to yearly: the inline row shows month/day pills (the core of this change).
    await waitForTestIdByDom(TID_AUTOMATION_YEAR_MONTHDAY, {
      timeoutMsg: "Custom+年度没有出现月/日选择器",
    });

    // 7) Open the pill (a Radix Popover opens on click), choose month=3, day=20.
    await clickTestIdByDom(TID_AUTOMATION_YEAR_MONTHDAY, {
      timeoutMsg: "月/日选择器无法点开",
    });
    await clickTestIdByDom(testId(TID_AUTOMATION_YEAR_MONTH_OPTION, TARGET_MONTH), {
      timeoutMsg: "月份列没有出现目标月份",
    });
    await clickTestIdByDom(testId(TID_AUTOMATION_YEAR_DAY_OPTION, TARGET_DAY), {
      timeoutMsg: "日期列没有出现目标日期",
    });

    // 8) The schedule summary updates with the chosen month/day (describeCronBuilder → customYearly text, containing 20 in a language-independent way).
    await browser.waitUntil(
      async () => {
        const preview = await readTestIdText(TID_AUTOMATION_SCHEDULE_PREVIEW);
        return preview.includes(TARGET_DAY) && preview.includes(TARGET_MONTH);
      },
      {
        timeout: 10000,
        timeoutMsg: "改月/日后调度摘要没有反映所选的 3 月 20 日",
      },
    );
    // The pill's own text should also echo the chosen value.
    const pillText = await readTestIdText(TID_AUTOMATION_YEAR_MONTHDAY);
    expect(pillText).toContain(TARGET_DAY);
    expect(pillText).toContain(TARGET_MONTH);

    // 8) Save → back to the list, and the task card appears.
    await clickTestIdByDom(TID_AUTOMATION_FORM_SUBMIT, {
      timeoutMsg: "定时任务提交按钮不可点击",
    });
    await waitForTestIdByDom(TID_AUTOMATIONS_LIST, {
      timeoutMsg: "创建后没有回到定时任务列表",
    });
    await browser.waitUntil(
      async () => (await automationCardTitles()).some((t) => t.includes(title)),
      {
        timeout: 15000,
        timeoutMsg: `定时任务列表没有回显新建卡片：${title}`,
      },
    );

    // 9) Re-enter edit: the pills are restored from the persisted scheduleRule (months=[3], monthDays=[20]).
    await clickTestIdByDom(TID_AUTOMATION_CARD, {
      timeoutMsg: "无法点击卡片重新进入编辑",
    });
    await waitForTestIdByDom(TID_AUTOMATION_YEAR_MONTHDAY, {
      timeoutMsg: "重新进入编辑没有复原年度月/日选择器",
    });
    const restoredPill = await readTestIdText(TID_AUTOMATION_YEAR_MONTHDAY);
    expect(restoredPill).toContain(TARGET_DAY);
    expect(restoredPill).toContain(TARGET_MONTH);
  });
});

/**
 * Generic Radix Select driver: the unit selection of the custom repeat dialog uses a real WebDriver click,
 * ensuring the trigger first enters the interactive viewport even when it sits in a scrolling container.
 */
async function selectRadixOption(
  triggerTestId: string,
  itemTestId: string,
  timeoutMsg: string,
): Promise<void> {
  const trigger = $(sel(triggerTestId));
  await trigger.scrollIntoView();
  await trigger.waitForClickable({ timeout: 30000 });
  await trigger.click();
  const item = $(sel(itemTestId));
  try {
    await item.scrollIntoView();
    await item.waitForClickable({ timeout: 15000 });
  } catch (error) {
    throw new Error(timeoutMsg, { cause: error });
  }
  await item.click();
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

/** The text of all scheduled task cards in the current list (including titles). */
async function automationCardTitles(): Promise<string[]> {
  return browser.execute((cardTid) => {
    return Array.from(document.querySelectorAll<HTMLElement>("[data-testid]"))
      .filter((item) => item.dataset.testid === cardTid)
      .map((item) => item.textContent?.trim() ?? "");
  }, TID_AUTOMATION_CARD);
}
