import {
  TID_AUTOMATION_ACTION_DELETE,
  TID_AUTOMATION_ACTION_TOGGLE,
  TID_AUTOMATION_CARD,
  TID_AUTOMATION_CARD_MENU,
  TID_AUTOMATION_CREATE_MANUALLY,
  TID_AUTOMATION_FORM_PROMPT,
  TID_AUTOMATION_FORM_SUBMIT,
  TID_AUTOMATION_FORM_TITLE,
  TID_AUTOMATION_FREQUENCY_OPTION,
  TID_AUTOMATION_SCHEDULE_ADD,
  TID_AUTOMATIONS_LIST,
  TID_AUTOMATIONS_OPEN,
  TID_CONFIRM_DIALOG_CONFIRM,
  TID_CHAT_MODEL_SELECT_TRIGGER,
  TID_CHAT_MODEL_SELECT_GROUP,
  TID_CHAT_MODEL_SELECT_ITEM,
  TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER,
  TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  clickTestIdByWebDriver,
  hoverTestIdByWebDriver,
  setInputValueByTestIdDom,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { prepareConversationE2E } from "#e2e/helpers/conversation-session";
import { UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL } from "#e2e/helpers/upstream-provider";

/**
 * Scheduled task "form create → edit → pause/resume → delete" end to end.
 *
 * Throughout it touches only the UI + local sqlite: it sends no prompt, does not depend on model replay, and does not depend on the 20s polling scheduler,
 * so it is deterministic. For the in-session CronCreate card echo path, see the independent cases under conversation-session/.
 */
describe("定时任务表单创建与管理 E2E", () => {
  afterEach(async function () {
    if (this.currentTest?.state === "failed") {
      console.info("[SR87 form diagnosis]", await browser.execute(() => document.body.innerText));
    }
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("表单创建后可编辑、暂停、恢复并删除", async function () {
    this.timeout(150000);

    // The shared fixture only sets up the vendor and the session choice, and promises no global default model. The form chooses explicitly by itself.
    await prepareConversationE2E();

    // 1) Open the scheduled tasks main view.
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, {
      timeoutMsg: "侧栏没有出现定时任务入口",
    });

    // 2) The default create button goes directly into the UI edit form; session creation remains only in the dropdown menu.
    await clickTestIdByDom(TID_AUTOMATION_CREATE_MANUALLY, {
      timeoutMsg: "创建定时任务主按钮没有出现",
    });

    // The form now uses the virtual project Select; the old session menu locator would time out before reaching the business assertions.
    await clickTestIdByWebDriver("automation-project-select", {
      timeoutMsg: "定时任务创建页没有项目选择器",
    });
    const workspaceMenuItems = await readWorkspaceMenuItems();
    expect(workspaceMenuItems).toEqual(["SparkProject"]);
    await selectWorkspaceMenuItem("SparkProject");
    await clickTestIdByWebDriver(TID_CHAT_MODEL_SELECT_TRIGGER);
    await clickTestIdByWebDriver(
      testId(TID_CHAT_MODEL_SELECT_GROUP, `registry-provider:${UPSTREAM_PROVIDER_ID}`),
    );
    await clickTestIdByWebDriver(
      testId(TID_CHAT_MODEL_SELECT_ITEM, `custom:${UPSTREAM_PROVIDER_ID}:${UPSTREAM_MODEL}`),
    );
    await clickTestIdByWebDriver(TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER);
    await clickTestIdByWebDriver(testId(TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM, "high"));

    // 3) The current product does not preset a schedule for new tasks; only after explicitly choosing a project and adding a schedule is it a submittable
    // manually created task. Here the real required-field path is verified, to avoid taking an old default as the success criterion.
    await clickTestIdByWebDriver(TID_AUTOMATION_SCHEDULE_ADD, {
      timeoutMsg: "新建定时任务没有添加调度入口",
    });
    await clickTestIdByWebDriver(testId(TID_AUTOMATION_FREQUENCY_OPTION, "daily"), {
      timeoutMsg: "添加调度菜单没有出现每日频率",
    });
    const title = `E2E_AUTOMATION_${Date.now()}`;
    const editedTitle = `${title}_EDITED`;
    await setInputValueByTestIdDom(TID_AUTOMATION_FORM_TITLE, title, {
      timeoutMsg: "定时任务标题输入没有出现",
    });
    await setInputValueByTestIdDom(TID_AUTOMATION_FORM_PROMPT, "总结今天的进展并生成一份简报", {
      timeoutMsg: "定时任务 prompt 输入没有出现",
    });
    await clickTestIdByDom(TID_AUTOMATION_FORM_SUBMIT, {
      timeoutMsg: "定时任务提交按钮不可点击",
    });

    // 4) Back to the list, assert that one card containing that title appears.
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

    // 5) Click the card to enter editing, and after saving the title and prompt return to the list, proving the closed loop of update and persisted echo.
    await clickTestIdByDom(TID_AUTOMATION_CARD, {
      timeoutMsg: "无法点击新建任务卡片进入编辑",
    });
    await setInputValueByTestIdDom(TID_AUTOMATION_FORM_TITLE, editedTitle, {
      timeoutMsg: "编辑页标题输入没有出现",
    });
    await setInputValueByTestIdDom(TID_AUTOMATION_FORM_PROMPT, "总结今天的进展、风险和下一步计划", {
      timeoutMsg: "编辑页 prompt 输入没有出现",
    });
    await clickTestIdByDom(TID_AUTOMATION_FORM_SUBMIT, {
      timeoutMsg: "编辑保存按钮不可点击",
    });
    await browser.waitUntil(
      async () => (await automationCardTitles()).some((text) => text.includes(editedTitle)),
      {
        timeout: 15000,
        timeoutMsg: `编辑后列表没有回显新标题：${editedTitle}`,
      },
    );

    // 6) Pause: the flip of the "Pause/Resume" text in the menu proves the enabled state has switched (independent of language).
    // Bug root cause: at the desktop breakpoint the menu button is visible only on card group-hover, and directly waiting for the button to be
    // clickable would misjudge normal hover interaction as not clickable.
    await hoverTestIdByWebDriver(TID_AUTOMATION_CARD, {
      timeoutMsg: "新建的定时任务卡片不可悬停",
    });
    await clickTestIdByWebDriver(TID_AUTOMATION_CARD_MENU, {
      timeoutMsg: "卡片操作菜单没有出现",
    });
    const toggleLabelBefore = await readTestIdText(TID_AUTOMATION_ACTION_TOGGLE);
    await clickTestIdByDom(TID_AUTOMATION_ACTION_TOGGLE, {
      timeoutMsg: "卡片操作菜单没有「暂停/恢复」项",
    });
    await hoverTestIdByWebDriver(TID_AUTOMATION_CARD, {
      timeoutMsg: "停用后的定时任务卡片不可悬停",
    });
    await clickTestIdByWebDriver(TID_AUTOMATION_CARD_MENU, {
      timeoutMsg: "停用后重新打开卡片菜单失败",
    });
    await browser.waitUntil(
      async () => {
        const now = await readTestIdText(TID_AUTOMATION_ACTION_TOGGLE);
        return now.length > 0 && now !== toggleLabelBefore;
      },
      {
        timeout: 10000,
        timeoutMsg: "停用后「暂停/恢复」文案没有翻转，enabled 状态未切换",
      },
    );

    // 7) Resume: execute toggle again, and confirm the menu text returns to what it was before pausing, so the old case does not cover only one-way disabling.
    await clickTestIdByDom(TID_AUTOMATION_ACTION_TOGGLE, {
      timeoutMsg: "停用后菜单没有恢复入口",
    });
    await hoverTestIdByWebDriver(TID_AUTOMATION_CARD, {
      timeoutMsg: "恢复后的定时任务卡片不可悬停",
    });
    await clickTestIdByWebDriver(TID_AUTOMATION_CARD_MENU, {
      timeoutMsg: "恢复后重新打开卡片菜单失败",
    });
    await browser.waitUntil(
      async () => (await readTestIdText(TID_AUTOMATION_ACTION_TOGGLE)) === toggleLabelBefore,
      {
        timeout: 10000,
        timeoutMsg: "恢复后暂停/恢复文案没有回到初始状态",
      },
    );

    // 8) Delete: with the menu still open, click delete → second confirmation → the card disappears.
    await clickTestIdByDom(TID_AUTOMATION_ACTION_DELETE, {
      timeoutMsg: "卡片操作菜单没有「删除」项",
    });
    await clickTestIdByDom(TID_CONFIRM_DIALOG_CONFIRM, {
      timeoutMsg: "删除二次确认弹窗没有出现",
    });
    await browser.waitUntil(
      async () => !(await automationCardTitles()).some((t) => t.includes(editedTitle)),
      {
        timeout: 15000,
        timeoutMsg: `删除后卡片仍然存在：${editedTitle}`,
      },
    );
  });
});

/** Read the visible text of an element by test id (used for language-independent state flip assertions). */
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

/** Read the selectable rows of the project selection menu; menu actions and the search box are not candidates. */
async function readWorkspaceMenuItems(): Promise<string[]> {
  return browser.execute(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
      .map((item) => item.innerText.trim())
      .filter(Boolean),
  );
}

/** Select the current workspace from the project menu, establishing the explicit ownership of a manually created task. */
async function selectWorkspaceMenuItem(label: string): Promise<void> {
  // Use the same visible-text definition as the menu enumeration, to avoid WebDriver getText returning an empty string for nested tags.
  const selected = await browser.execute((text) => {
    const item = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (candidate) => candidate.innerText.trim() === text,
    );
    item?.click();
    return Boolean(item);
  }, label);
  if (!selected) throw new Error(`项目菜单没有可选择的当前工作区：${label}`);
}
