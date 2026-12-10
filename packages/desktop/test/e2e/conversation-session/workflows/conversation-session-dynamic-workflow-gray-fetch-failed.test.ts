import {
  clearAppData,
  pinE2ELocale,
  readSettings,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import {
  getV4PaneSnapshot,
  getV4SlashOptionIds,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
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
  expectActivatedWorkflowToolSurface,
  expectDeferredWorkflowToolSurface,
  openAutomationsPage,
  openPlusMenu,
  openSlashPanelWithCatalogReady,
  readDynamicWorkflowGrayMockStatus,
  readPlusMenuAddOptionIds,
  setComposerDraft,
} from "#e2e/helpers/dynamic-workflow-gray";

// DWG-24 (request-failure tier): the server's /client/configs returns HTTP 500, so the Host cannot read the gray config.
// A failed request says nothing about the server's intent, so "provided" degrades to on-demand (DYNAMIC_WORKFLOW_MODE_ON_FETCH_FAILURE = onDemand):
// all three entries are present, but the model tool surface is deferred to `/workflow`, and a new session's first round carries no ten workflow tools (no context spent).
// Distinguished from the DWG-08 disabled tier (successful response without the key -> off).
// The server shape picks the tier by this filename in dynamic-workflow-config-mock-server.ts;
// contract in docs/dynamic-workflow/launch.md, "Gray release: the `dynamicWorkflow` feature key"
// and "On demand: activation". case-local replay pins only the model answers; the tool surface is read from the real model requests sent.

const PLAIN_ASK = "E2E_DWG24_F1_ASK";
const WORKFLOW_ASK = "E2E_DWG24_F2_ASK";

/** Send one round: wait for the replayed answer to land on the timeline and the round to end, return the session id. */
async function runTurn(prompt: string, okMarker: string): Promise<string> {
  await sendV4Prompt(prompt);
  await waitForV4AssistantMessageContaining(okMarker, 60000);
  await waitForV4Pane((pane) => !pane.canStop, `${okMarker}: 轮次没有结束`, 60000);
  const { sessionId } = await getV4PaneSnapshot();
  if (!sessionId || sessionId === "draft") throw new Error(`${okMarker}: 没有真实 sessionId`);
  return sessionId;
}

describe("动态工作流灰度请求失败（按需加载）", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWG-24 配置请求失败时入口都在，新会话首轮不带工作流工具，/workflow 当轮带上", async function () {
    this.timeout(240000);

    // 0) Prove the Host did request the case-local gateway, and that this tier answered 500 (issuing no mode);
    //    the user never picked a mode, so the entries can only come from the Host's ruling on the request failure.
    const status = await readDynamicWorkflowGrayMockStatus();
    expect(status.scenario).toBe("fetchFailed");
    expect(status.mode).toBe(null);
    await browser.waitUntil(
      async () => (await readDynamicWorkflowGrayMockStatus()).configRequests > 0,
      { timeout: 60000, timeoutMsg: "Host 没有向 case-local 配置网关请求 /client/configs" },
    );
    expect((await readSettings()).dynamicWorkflowMode).toBeUndefined();

    // 1) The `/` panel: workflow present, immediately after goal.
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

    // 3) Automation page: both "自动化 / 工作流" (automation / workflows) tabs present.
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

    // 4) An ordinary round in a new session: the request carries the tool surface, but no workflow tools, and the Agent/Task descriptions have no CreateWorkflow line.
    await prepareV4ConversationE2E();
    const sessionId = await runTurn(`${PLAIN_ASK} 普通的第一轮。`, "E2E_DWG24_F1_OK");
    await expectDeferredWorkflowToolSurface(PLAIN_ASK);

    // 5) Send `/workflow` in the same session: activation happens before this round's execution, so the round's first model request already carries all workflow tools.
    expect(await runTurn(`/workflow ${WORKFLOW_ASK} 处理这件事`, "E2E_DWG24_F2_OK")).toBe(
      sessionId,
    );
    await expectActivatedWorkflowToolSurface(WORKFLOW_ASK);

    // 6) The user still never picked a mode: neither the entries nor the tool surface came from a settings write.
    expect((await readSettings()).dynamicWorkflowMode).toBeUndefined();
  });
});
