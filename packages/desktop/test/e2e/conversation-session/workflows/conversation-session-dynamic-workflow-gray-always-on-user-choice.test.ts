import { readFile } from "node:fs/promises";
import {
  TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_ITEM,
  TID_WORKFLOWS_OPEN_SETTINGS,
} from "@spark/shared";
import { TID_SETTINGS_SECTION_NAV, testId } from "@spark/shared/test-ids";
import {
  clearAppData,
  pinE2ELocale,
  readSettings,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E, startNewV4Draft } from "#e2e/helpers/v4-conversation";
import {
  AUTOMATIONS_CONTENT_SELECTOR,
  PLUS_GOAL_OPTION_ID,
  PLUS_WORKFLOW_OPTION_ID,
  SLASH_WORKFLOW_OPTION_ID,
  automationsPageTabTestId,
  closePlusMenu,
  closeSlashPanel,
  expectTestIdAbsentThroughout,
  openAutomationsPage,
  openDynamicWorkflowModeSelect,
  openAgentBehaviorSettings,
  openPlusMenu,
  openSlashPanelWithCatalogReady,
  readDynamicWorkflowGrayMockStatus,
  readDynamicWorkflowModeTriggerText,
  readPlusMenuAddOptionIds,
  selectDynamicWorkflowMode,
} from "#e2e/helpers/dynamic-workflow-gray";
import { sel } from "#e2e/helpers/selectors";

// DWG-23 (docs/dynamic-workflow/launch.md, "The user's choice"): the server issues alwaysOn (the filename hits the
// always-on tier), and after the user picks "关闭" (off) under Settings > Agent capabilities > Behavior and tools, the automation page falls back to "自动化" (automation) and the new draft's + menu loses workflows;
// picking "始终开启" (always on), the one with the "默认" (default) label, again deletes the choice from the settings file (following the server), and the workflow entries come back.
// E2E_DWF_GRAY: read-only entries, no prompt sent; the empty provider fixture is an intentional contract.
describe("动态工作流用户选择（服务端 alwaysOn）", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  afterEach(async () => {
    const capturePath = process.env.E2E_PROVIDER_CAPTURE_PATH?.trim();
    if (!capturePath) throw new Error("Missing provider capture evidence");
    expect(JSON.parse(await readFile(capturePath, "utf8")).records).toEqual([]);
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWG-23 设置行显示默认值；选关闭后入口消失，选回默认删除选择", async function () {
    this.timeout(240000);

    const status = await readDynamicWorkflowGrayMockStatus();
    expect(status.scenario).toBe("alwaysOn");
    await browser.waitUntil(
      async () => (await readDynamicWorkflowGrayMockStatus()).configRequests > 0,
      { timeout: 60000, timeoutMsg: "Host 没有向 case-local 配置网关请求 /client/configs" },
    );

    // 1) Settings > Agent capabilities > Behavior and tools: with nothing chosen it shows the server-issued "始终开启" (always on), the "默认" (default) label only on it.
    await openAutomationsPage();
    await $(sel(automationsPageTabTestId("workflow"))).click();
    const workflowSettings = $(sel(TID_WORKFLOWS_OPEN_SETTINGS));
    await workflowSettings.waitForDisplayed({ timeout: 30000 });
    await workflowSettings.click();
    await $(sel(testId(TID_SETTINGS_SECTION_NAV, "agentBehavior"))).waitForDisplayed();
    expect(
      await $(sel(testId(TID_SETTINGS_SECTION_NAV, "agentBehavior"))).getAttribute("aria-current"),
    ).toBe("page");
    await browser.waitUntil(
      async () => (await readDynamicWorkflowModeTriggerText()).includes("始终开启"),
      { timeout: 30000, timeoutMsg: "动态工作流模式行没有显示服务端默认的「始终开启」" },
    );
    await openDynamicWorkflowModeSelect();
    const itemText = (mode: string) =>
      $(sel(testId(TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_ITEM, mode))).getText();
    expect(await itemText("alwaysOn")).toContain("默认");
    expect(await itemText("onDemand")).not.toContain("默认");
    expect(await itemText("disabled")).not.toContain("默认");
    await browser.keys("Escape");

    // 2) Pick "关闭" (off): written into the settings file, the trigger immediately shows "关闭" (off).
    await selectDynamicWorkflowMode("disabled");
    await browser.waitUntil(async () => (await readSettings()).dynamicWorkflowMode === "disabled", {
      timeout: 15000,
      timeoutMsg: "选择「关闭」没有写进设置文件",
    });
    expect(await readDynamicWorkflowModeTriggerText()).toContain("关闭");

    // 3) The automation page falls back to the flat "自动化" (automation) title, and the "工作流" (workflows) tab never appears inside the observation window.
    // Bug root cause: the renderer snapshot rereads only after the Host resync completes (launch.md, "How a change travels"),
    // and sync takes up to 1s+ measured; the old version observed absence right after opening the page, hitting the stale snapshot.
    // Fix: first wait for the tab to disappear as the "snapshot reread" barrier, then confirm it does not come back inside the observation window.
    await openAutomationsPage();
    expect(await $(AUTOMATIONS_CONTENT_SELECTOR).isDisplayed()).toBe(true);
    await $(sel(automationsPageTabTestId("workflow"))).waitForExist({
      reverse: true,
      timeout: 15000,
      timeoutMsg: "选择「关闭」后自动化页的「工作流」切换没有消失",
    });
    await expectTestIdAbsentThroughout(automationsPageTabTestId("workflow"));

    // 4) The new draft's + menu: the target is still there (positive control), workflows are not, the CLI policy already re-issued per the user's choice.
    // Bug root cause: the old version toggled the + menu repeatedly inside waitUntil, and each open sent a fresh Plugin catalog request,
    // the backlog starving the new draft's catalog read; and "no workflows" would pass by misjudgment while the catalog had not arrived.
    // Fix: first wait for catalog delivery with the `/` panel, then open the + menu exactly once to read the snapshot.
    await startNewV4Draft();
    const slashIds = await openSlashPanelWithCatalogReady();
    expect(slashIds).not.toContain(SLASH_WORKFLOW_OPTION_ID);
    await closeSlashPanel();
    await openPlusMenu();
    const addIds = await readPlusMenuAddOptionIds();
    await closePlusMenu();
    expect(addIds).toContain(PLUS_GOAL_OPTION_ID);
    expect(addIds).not.toContain(PLUS_WORKFLOW_OPTION_ID);

    // 5) Pick "始终开启" (always on), the one with "默认" (default), again: the choice is deleted from the settings file (following the server), and the workflows tab comes back.
    await openAgentBehaviorSettings();
    await selectDynamicWorkflowMode("alwaysOn");
    await browser.waitUntil(async () => !("dynamicWorkflowMode" in (await readSettings())), {
      timeout: 15000,
      timeoutMsg: "选回默认模式后设置文件里仍留着 dynamicWorkflowMode",
    });
    await openAutomationsPage();
    await waitForTestIdByDom(automationsPageTabTestId("workflow"), {
      timeout: 30000,
      timeoutMsg: "选回默认模式后自动化页没有恢复「工作流」切换",
    });
  });
});
