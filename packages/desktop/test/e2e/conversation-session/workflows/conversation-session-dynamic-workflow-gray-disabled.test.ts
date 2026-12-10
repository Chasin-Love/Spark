import { readFile } from "node:fs/promises";
import { TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_ITEM } from "@spark/shared";
import { testId } from "@spark/shared/test-ids";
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
  SLASH_GOAL_OPTION_ID,
  SLASH_WORKFLOW_OPTION_ID,
  automationsPageTabTestId,
  closePlusMenu,
  closeSlashPanel,
  expectTestIdAbsentThroughout,
  hasTestIdInDom,
  openAutomationsPage,
  openDynamicWorkflowModeSelect,
  openAgentBehaviorSettings,
  openPlusMenu,
  openSlashPanelWithCatalogReady,
  readDynamicWorkflowGrayMockStatus,
  readDynamicWorkflowModeTriggerText,
  readPlusMenuAddOptionIds,
  selectDynamicWorkflowMode,
  setComposerDraft,
} from "#e2e/helpers/dynamic-workflow-gray";
import { sel } from "#e2e/helpers/selectors";

// DWG-08 (disabled tier): the server's /client/configs does not issue the dynamicWorkflow key,
// and all three entries must disappear at once: the `+` menu's "工作流" (workflows), the `/` panel's workflow, and the automation page's "工作流" (workflows) tab.
// DWG-23 (disabled tier): the server only gives the default, the mode row under Settings > Agent capabilities > Behavior and tools still appears, and the entries come back after the user picks "始终开启" (always on).
// The server shape picks the tier by this filename in dynamic-workflow-config-mock-server.ts;
// contract in docs/dynamic-workflow/launch.md, "Gray release: the `dynamicWorkflow` feature key".
// E2E_DWF_GRAY: read-only entries, no prompt sent; the empty provider fixture is an intentional contract.
describe("动态工作流灰度未命中（disabled）", () => {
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

  it("DWG-08 关闭时 + 菜单、/ 面板与自动化页都没有工作流入口", async function () {
    this.timeout(180000);

    // 0) First prove the Host did fetch a gray snapshot from the case-local gateway, and that this tier issued no key;
    //    otherwise the three "absent" assertions below may only prove the app never connected to this mock at all.
    const status = await readDynamicWorkflowGrayMockStatus();
    expect(status.scenario).toBe("disabled");
    expect(status.mode).toBe(null);
    await browser.waitUntil(
      async () => (await readDynamicWorkflowGrayMockStatus()).configRequests > 0,
      { timeout: 60000, timeoutMsg: "Host 没有向 case-local 配置网关请求 /client/configs" },
    );

    // 1) The `/` panel: the catalog was delivered (goal present) but workflow was removed as a whole.
    const slashIds = await openSlashPanelWithCatalogReady();
    expect(slashIds).toContain(SLASH_GOAL_OPTION_ID);
    expect(slashIds).not.toContain(SLASH_WORKFLOW_OPTION_ID);
    await closeSlashPanel();

    // 2) The `+` menu: the target is still there (positive control), workflows are not. Snapshot the catalog the moment the menu opens;
    //    the previous step's barrier guarantees what is read here is the delivered catalog.
    await setComposerDraft("");
    await openPlusMenu();
    const addIds = await readPlusMenuAddOptionIds();
    expect(addIds).toContain(PLUS_GOAL_OPTION_ID);
    expect(addIds).not.toContain(PLUS_WORKFLOW_OPTION_ID);
    await closePlusMenu();

    // 3) Automation page: the page rendered, but the title fell back to a flat h1, both tab buttons absent,
    //    and they do not show up late inside the observation window.
    await openAutomationsPage();
    expect(await $(AUTOMATIONS_CONTENT_SELECTOR).isDisplayed()).toBe(true);
    expect(await hasTestIdInDom(automationsPageTabTestId("workflow"))).toBe(false);
    expect(await hasTestIdInDom(automationsPageTabTestId("automation"))).toBe(false);
    await expectTestIdAbsentThroughout(automationsPageTabTestId("workflow"));
  });

  it("DWG-23 默认关闭时设置行照样出现，选「始终开启」后工作流入口回来", async function () {
    this.timeout(240000);

    // 1) Settings > Agent capabilities > Behavior and tools: the server issued no key, the row is still there, showing "关闭" (off), the "默认" (default) label only on "关闭" (off).
    await openAgentBehaviorSettings();
    await browser.waitUntil(
      async () => (await readDynamicWorkflowModeTriggerText()).includes("关闭"),
      { timeout: 30000, timeoutMsg: "服务端默认关闭时动态工作流模式行没有出现或没有显示「关闭」" },
    );
    await openDynamicWorkflowModeSelect();
    const itemText = (mode: string) =>
      $(sel(testId(TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_ITEM, mode))).getText();
    expect(await itemText("disabled")).toContain("默认");
    expect(await itemText("onDemand")).not.toContain("默认");
    expect(await itemText("alwaysOn")).not.toContain("默认");
    await browser.keys("Escape");

    // 2) Pick "始终开启" (always on): not equal to the default, so written into the settings file as-is.
    await selectDynamicWorkflowMode("alwaysOn");
    await browser.waitUntil(async () => (await readSettings()).dynamicWorkflowMode === "alwaysOn", {
      timeout: 15000,
      timeoutMsg: "选择「始终开启」没有写进设置文件",
    });

    // 3) The automation page restores the "工作流" (workflows) switch: the renderer snapshot has reread per the user's choice.
    await openAutomationsPage();
    await waitForTestIdByDom(automationsPageTabTestId("workflow"), {
      timeout: 30000,
      timeoutMsg: "选「始终开启」后自动化页没有出现「工作流」切换",
    });

    // 4) The new draft's + menu shows "工作流" (workflows): the Host has re-issued the enabled:true policy to the CLI per the user's choice.
    // Bug root cause: the old version toggled the + menu repeatedly inside waitUntil; each open sent a fresh Plugin catalog
    // request (about 1s), the backlog starving the new draft's workspace/readPresentation, the catalog not arriving within 30s.
    // Fix: same as DWG-08, first wait for catalog delivery with the `/` panel, then open the + menu exactly once to read the snapshot.
    await startNewV4Draft();
    const slashIds = await openSlashPanelWithCatalogReady();
    expect(slashIds).toContain(SLASH_WORKFLOW_OPTION_ID);
    await closeSlashPanel();
    await openPlusMenu();
    const addIds = await readPlusMenuAddOptionIds();
    await closePlusMenu();
    expect(addIds).toContain(PLUS_GOAL_OPTION_ID);
    expect(addIds).toContain(PLUS_WORKFLOW_OPTION_ID);
  });
});
