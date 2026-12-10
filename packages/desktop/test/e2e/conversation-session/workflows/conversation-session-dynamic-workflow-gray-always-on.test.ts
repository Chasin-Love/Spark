import { readFile } from "node:fs/promises";
import { clearAppData, pinE2ELocale, waitForTestIdByDom } from "#e2e/helpers/desktop-app";
import {
  getV4SlashOptionIds,
  prepareV4ConversationE2E,
  waitForV4SlashOption,
} from "#e2e/helpers/v4-conversation";
import {
  AUTOMATIONS_CONTENT_SELECTOR,
  PLUS_GOAL_OPTION_ID,
  PLUS_WORKFLOW_OPTION_ID,
  SLASH_GOAL_OPTION_ID,
  SLASH_WORKFLOW_OPTION_ID,
  automationsPageTabTestId,
  closePlusMenu,
  closeSlashPanel,
  openAutomationsPage,
  openPlusMenu,
  openSlashPanelWithCatalogReady,
  readDynamicWorkflowGrayMockStatus,
  readPlusMenuAddOptionIds,
  setComposerDraft,
} from "#e2e/helpers/dynamic-workflow-gray";

// DWG-08 (alwaysOn tier): the server's /client/configs issues dynamicWorkflow.mode = "alwaysOn",
// all three entries present at once: the `+` menu's "工作流" (workflows), the `/` panel's workflow, and the automation page's "工作流" (workflows) tab.
// Shares the same set of actions with the disabled tier, only the assertions inverted; the server shape picks the tier by this filename.
// Contract in docs/dynamic-workflow/launch.md, "Gray release: the `dynamicWorkflow` feature key".
// E2E_DWF_GRAY: read-only entries, no prompt sent; the empty provider fixture is an intentional contract.
describe("动态工作流灰度命中（alwaysOn）", () => {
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

  it("DWG-08 命中时 + 菜单、/ 面板与自动化页都提供工作流入口", async function () {
    this.timeout(180000);

    // 0) Confirm this round uses the same case-local gateway, and that it issues alwaysOn.
    const status = await readDynamicWorkflowGrayMockStatus();
    expect(status.scenario).toBe("alwaysOn");
    expect(status.mode).toBe("alwaysOn");
    await browser.waitUntil(
      async () => (await readDynamicWorkflowGrayMockStatus()).configRequests > 0,
      { timeout: 60000, timeoutMsg: "Host 没有向 case-local 配置网关请求 /client/configs" },
    );

    // 1) The `/` panel: workflow present, immediately after goal as the product requires (the order of APP_PROTOCOL_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES).
    //    Use goal as the catalog barrier first, then wait for workflow in the same panel, not rewriting the draft repeatedly.
    await openSlashPanelWithCatalogReady();
    await waitForV4SlashOption(SLASH_WORKFLOW_OPTION_ID, 60000);
    const slashIds = await getV4SlashOptionIds();
    expect(slashIds.indexOf(SLASH_WORKFLOW_OPTION_ID)).toBe(
      slashIds.indexOf(SLASH_GOAL_OPTION_ID) + 1,
    );
    await closeSlashPanel();

    // 2) The `+` menu: workflows present and ordered after the target.
    await setComposerDraft("");
    await openPlusMenu();
    await $(`[data-trigger="+"] [data-option-id="${PLUS_WORKFLOW_OPTION_ID}"]`).waitForDisplayed();
    const addIds = await readPlusMenuAddOptionIds();
    expect(addIds.indexOf(PLUS_WORKFLOW_OPTION_ID)).toBe(addIds.indexOf(PLUS_GOAL_OPTION_ID) + 1);
    await closePlusMenu();

    // 3) Automation page: the title is the switch, both "自动化 / 工作流" (automation / workflows) tabs present.
    await openAutomationsPage();
    expect(await $(AUTOMATIONS_CONTENT_SELECTOR).isDisplayed()).toBe(true);
    await waitForTestIdByDom(automationsPageTabTestId("workflow"), {
      timeout: 30000,
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });
    await waitForTestIdByDom(automationsPageTabTestId("automation"), {
      timeout: 30000,
      timeoutMsg: "自动化页标题没有「自动化」切换",
    });
  });
});
