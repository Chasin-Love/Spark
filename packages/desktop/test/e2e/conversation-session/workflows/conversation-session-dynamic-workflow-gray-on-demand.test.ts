import {
  countUpstreamRequests,
  getLatestUpstreamToolResultByToolCallId,
  getUpstreamRequestToolNames,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import { reloadElectronSessionSafely } from "#e2e/helpers/e2e-electron-reload";
import {
  AUTOMATIONS_CONTENT_SELECTOR,
  DYNAMIC_WORKFLOW_TOOL_NAMES,
  PLUS_WORKFLOW_OPTION_ID,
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
  setComposerDraft,
} from "#e2e/helpers/dynamic-workflow-gray";
import { clearAppData, pinE2ELocale, waitForTestIdByDom } from "#e2e/helpers/desktop-app";
import {
  approveV4Permission,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4CompactMarker,
  waitForV4Pane,
  waitForV4SlashOption,
} from "#e2e/helpers/v4-conversation";

// The onDemand gray tier (docs/dynamic-workflow/launch.md, "What each mode means", "On demand: activation"):
// the entries are the same as alwaysOn, only the tool surface the model sees is deferred to the session's first `/workflow`. Here the real model requests are read,
// walking the whole chain: server mode -> Host -> CLI session -> registration gate -> tools in the request.
//
// case-local replay decides only the model answers; registration, activation, compaction, cold restore and workflow runs all go through the product chain.
// The tool surface assertions (ten workflow tools and the Agent/Task description rows) are shared with DWG-24, see helpers/dynamic-workflow-gray.ts.
const DIGEST = '[data-workflow-run-digest="true"]';

let neverActivatedSession = "";
let commandActivatedSession = "";
let firstTurnActivatedSession = "";

function askMarker(tag: string): string {
  return `E2E_DWO_${tag}_ASK`;
}

/** Send one plain-text round: wait for the replayed answer to land on the timeline and the round to end, return the session id. */
async function runTextTurn(prompt: string, tag: string): Promise<string> {
  await sendV4Prompt(prompt);
  await waitForV4AssistantMessageContaining(`E2E_DWO_${tag}_OK`, 60_000);
  await waitForV4Pane((pane) => !pane.canStop, `${tag}: 轮次没有结束`, 60_000);
  const { sessionId } = await getV4PaneSnapshot();
  if (!sessionId || sessionId === "draft") throw new Error(`${tag}: 没有真实 sessionId`);
  return sessionId;
}

async function expectDeferredSurface(tag: string) {
  await expectDeferredWorkflowToolSurface(askMarker(tag));
}

async function expectActivatedSurface(tag: string) {
  await expectActivatedWorkflowToolSurface(askMarker(tag));
}

/** Reopen the session after a full restart: Electron, Host and CLI are all new processes, so the tool surface can only recover from persisted records. */
async function reopenSession(sessionId: string) {
  if ((await getV4PaneSnapshot()).sessionId !== sessionId) {
    await selectV4TaskById(sessionId, 60_000);
  }
  await waitForV4Pane(
    (snapshot) => snapshot.sessionId === sessionId,
    `没有重新打开会话 ${sessionId}`,
    60_000,
  );
}

describe("动态工作流灰度 · onDemand", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWO-01 新会话入口都在，但模型请求里没有工作流工具，散文要求工作流也不激活", async function () {
    this.timeout(240_000);

    const status = await readDynamicWorkflowGrayMockStatus();
    expect(status.scenario).toBe("onDemand");
    expect(status.mode).toBe("onDemand");
    await browser.waitUntil(
      async () => (await readDynamicWorkflowGrayMockStatus()).configRequests > 0,
      { timeout: 60_000, timeoutMsg: "Host 没有向 case-local 配置网关请求 /client/configs" },
    );

    // The three entries are the same as alwaysOn (DWG-08).
    await openSlashPanelWithCatalogReady();
    await waitForV4SlashOption(SLASH_WORKFLOW_OPTION_ID, 60_000);
    await closeSlashPanel();
    await setComposerDraft("");
    await openPlusMenu();
    await $(`[data-trigger="+"] [data-option-id="${PLUS_WORKFLOW_OPTION_ID}"]`).waitForDisplayed();
    await closePlusMenu();
    await openAutomationsPage();
    expect(await $(AUTOMATIONS_CONTENT_SELECTOR).isDisplayed()).toBe(true);
    await waitForTestIdByDom(automationsPageTabTestId("workflow"), {
      timeout: 30_000,
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });
    await prepareV4ConversationE2E();

    // Prose mentioning workflows is not a trigger: before activation the model holds no CreateWorkflow.
    neverActivatedSession = await runTextTurn(`${askMarker("N1")} 请使用工作流处理这件事。`, "N1");
    await expectDeferredSurface("N1");
    // The skill is still discoverable: the command's `skills:` preamble must be loadable the moment the command runs.
    expect(
      await countUpstreamRequests({
        lastUserMessageIncludes: [askMarker("N1")],
        includes: ["dynamic-workflows"],
      }),
    ).toBeGreaterThan(0);
  });

  it("DWO-02 /workflow 激活：当轮请求就带上工具与描述行，之后的轮次和压缩都不再收回", async function () {
    this.timeout(240_000);
    await prepareV4ConversationE2E();

    commandActivatedSession = await runTextTurn(`${askMarker("A1")} 普通的第一轮。`, "A1");
    await expectDeferredSurface("A1");

    // Activation happens before executeTurn: the command round's first model request already carries the tools.
    expect(await runTextTurn(`/workflow ${askMarker("A2")} 处理这件事`, "A2")).toBe(
      commandActivatedSession,
    );
    await expectActivatedSurface("A2");

    await runTextTurn(`${askMarker("A3")} 后面的普通一轮。`, "A3");
    await expectActivatedSurface("A3");

    // Compaction closes the skill gate, not the activation.
    await sendV4Prompt("/compact");
    await waitForUpstreamRequest(
      { includes: ["CRITICAL: Respond with TEXT ONLY"] },
      "/compact 没有发起摘要请求",
      60_000,
    );
    await waitForV4CompactMarker({ origin: "manual", status: "success" });
    await waitForV4Pane((pane) => !pane.canStop, "压缩轮没有结束", 60_000);
    await runTextTurn(`${askMarker("A4")} 压缩之后的一轮。`, "A4");
    await expectActivatedSurface("A4");
  });

  it("DWO-03 /workflow 作为会话首轮：工具当轮可用，真实工作流跑到完成，通知轮仍带工具", async function () {
    this.timeout(300_000);
    await prepareV4ConversationE2E();

    await sendV4Prompt(`/workflow ${askMarker("W1")} 跑一个记录工作流`);
    await approveV4Permission();
    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwo_w_create"))?.isError === false,
      { timeout: 60_000, timeoutMsg: "CreateWorkflow 未执行成功" },
    );
    await expectActivatedSurface("W1");

    await browser.waitUntil(
      async () =>
        browser.execute(
          (selector) =>
            document.querySelector<HTMLElement>(selector)?.dataset.workflowRunStatus ===
            "completed",
          DIGEST,
        ),
      { timeout: 120_000, timeoutMsg: "run 卡没有走到已完成" },
    );
    await waitForV4AssistantMessageContaining("E2E_DWO_W_DONE", 120_000);
    await waitForV4Pane((pane) => !pane.canStop, "终态通知轮没有结束", 60_000);
    const notified = await getUpstreamRequestToolNames({
      includes: ["toolu_dwo_w_create"],
      lastUserMessageIncludes: ["<task-notification>"],
    });
    expect(DYNAMIC_WORKFLOW_TOOL_NAMES.filter((name) => !notified.includes(name))).toEqual([]);

    const { sessionId } = await getV4PaneSnapshot();
    if (!sessionId || sessionId === "draft") throw new Error("首轮 /workflow 没有真实 sessionId");
    firstTurnActivatedSession = sessionId;
  });

  it("DWO-04 完整重启后：激活过的会话首个请求就带工具，从未激活的会话仍然没有", async function () {
    this.timeout(300_000);
    if (!neverActivatedSession || !commandActivatedSession || !firstTurnActivatedSession) {
      throw new Error("前面的用例没有留下三个会话");
    }

    await reloadElectronSessionSafely(browser);
    await pinE2ELocale("zh-CN");

    await reopenSession(commandActivatedSession);
    await runTextTurn(`${askMarker("A5")} 重启之后的一轮。`, "A5");
    await expectActivatedSurface("A5");

    await reopenSession(firstTurnActivatedSession);
    await runTextTurn(`${askMarker("W2")} 重启之后的一轮。`, "W2");
    await expectActivatedSurface("W2");

    await reopenSession(neverActivatedSession);
    await runTextTurn(`${askMarker("N2")} 重启之后的一轮。`, "N2");
    await expectDeferredSurface("N2");
  });
});
