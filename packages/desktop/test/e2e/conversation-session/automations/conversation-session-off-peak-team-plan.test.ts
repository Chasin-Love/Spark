import { BUILTIN_MODEL_PROVIDER_IDS, ServiceChannels } from "@spark/shared";
import {
  installHandoffRpcProbe,
  callHandoffHost,
  restoreHandoffProbes,
} from "#e2e/helpers/remote-project-handoff-probe";
import {
  TID_AUTOMATIONS_OPEN,
  TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER,
  TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM,
  TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM,
  TID_MODEL_PROVIDER_CONNECTION_MODE_TRIGGER,
  TID_MODEL_PROVIDER_NAV_ITEM,
  TID_OFFPEAK_CARD,
  TID_OFFPEAK_CREATE_BUTTON,
  TID_OFFPEAK_EDIT_SUBMIT,
  TID_OFFPEAK_FORM_INSTRUCTIONS,
  TID_OFFPEAK_FORM_TITLE,
  TID_OFFPEAK_TAB,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  clickTestIdByWebDriver,
  setInputValueByTestIdDom,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import { sel } from "#e2e/helpers/selectors";

// The account Family is carried by the fixed Start Plan node; the old API Key template is no longer an account navigation entry.
const BIGMODEL_ACCOUNT_NAV_KEY = `preset:${BUILTIN_MODEL_PROVIDER_IDS.bigmodelStartPlan}`;
const TEAM_PLAN_KEY = "team:bigmodel:product-team-a:org-team-a:proj-team-a";

interface OffPeakRequestRecord {
  hasCodingPlanApiKey: boolean;
  model?: string;
  organization?: string;
  project?: string;
  ticketId: string;
}

/**
 * The real cross-feature chain of a Team Coding Plan off-peak task: structured Family connection selection → off-peak form →
 * scheduler → off-peak provider. The request must carry the Team scope and must not switch to personal credentials.
 */
describe("Team Coding Plan 闲时任务 E2E", () => {
  after(async () => {
    await restoreHandoffProbes();
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("F-OFFPEAK-002: Team 范围有效时闲时请求沿用 Team idle-plan 身份", async function () {
    this.timeout(240000);
    await prepareV4ConversationE2E({ skipProvider: true });
    await selectTeamPlanConnection();
    await installHandoffRpcProbe();
    console.log(
      "E2E_OFFPEAK_TEAM_SUPPORT",
      await callHandoffHost(ServiceChannels.OffPeakTask, "getCodingPlanSupport"),
    );
    await createOffPeakTask();

    const request = (await waitForOffPeakRequest()).at(-1);
    expect(request?.hasCodingPlanApiKey).toBe(true);
    expect(request?.organization).toBe("org-team-a");
    expect(request?.project).toBe("proj-team-a");
    expect(request?.ticketId).toMatch(/^mock-ticket-/u);
    expect(request?.model).toBeTruthy();

    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "无法重新打开 Automations" });
    await selectIdleTimeTab();
    await browser.waitUntil(
      async () => (await readCardTexts()).some((text) => text.includes("E2E_OFFPEAK_TEAM_")),
      { timeout: 30000, timeoutMsg: "Team 闲时任务完成后列表没有回显" },
    );
  });
});

async function selectTeamPlanConnection() {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeoutMsg: "没有找到设置入口" });
  await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeoutMsg: "设置页没有打开" });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "modelProvider"), {
    timeoutMsg: "模型供应商设置入口没有出现",
  });
  await clickTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, BIGMODEL_ACCOUNT_NAV_KEY), {
    timeoutMsg: "BigModel 供应商没有出现",
  });
  await clickTestIdByDom(TID_MODEL_PROVIDER_CONNECTION_MODE_TRIGGER, {
    timeoutMsg: "连接方式选择器没有出现",
  });
  const item = $(sel(testId(TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM, TEAM_PLAN_KEY)));
  await item.waitForDisplayed({ timeout: 30000, timeoutMsg: "Team Plan 连接方式没有出现" });
  await item.click();
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeoutMsg: "设置页返回按钮没有出现" });
  await browser.waitUntil(
    async () =>
      !(await $(sel(TID_SETTINGS_PAGE))
        .isDisplayed()
        .catch(() => false)),
    { timeout: 15000, timeoutMsg: "返回工作区失败" },
  );
}

async function createOffPeakTask() {
  await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有 Automations" });
  if (await $(sel(TID_OFFPEAK_TAB)).isExisting()) await selectIdleTimeTab();
  await clickTestIdByDom(TID_OFFPEAK_CREATE_BUTTON, { timeoutMsg: "闲时任务创建按钮没有出现" });
  // The new form does not guess a thinking level; complete the executable config according to the actual user selection.
  await clickTestIdByWebDriver(TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER);
  await clickTestIdByWebDriver(testId(TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM, "high"));
  await setInputValueByTestIdDom(TID_OFFPEAK_FORM_TITLE, `E2E_OFFPEAK_TEAM_${Date.now()}`);
  await setInputValueByTestIdDom(
    TID_OFFPEAK_FORM_INSTRUCTIONS,
    // Reuse the gateway's fixed-text branch, verifying only the Team headers/ticket, without triggering a subagent script or a real upstream.
    "E2E_OFFPEAK_SUBAGENT_CHILD_INHERIT: reply exactly E2E_OFFPEAK_SUBAGENT_CHILD_INHERIT_OK.",
  );
  await clickTestIdByDom(TID_OFFPEAK_EDIT_SUBMIT, { timeoutMsg: "闲时任务提交按钮不可用" });
}

async function waitForOffPeakRequest(): Promise<OffPeakRequestRecord[]> {
  const port = Number(process.env.SPARK_OFFPEAK_MOCK_PORT ?? "45197");
  let records: OffPeakRequestRecord[] = [];
  await browser.waitUntil(
    async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/__e2e/off-peak/requests`);
        if (!response.ok) return false;
        const body = (await response.json()) as { requests?: OffPeakRequestRecord[] };
        records = Array.isArray(body.requests) ? body.requests : [];
        return records.length > 0;
      } catch {
        return false;
      }
    },
    { timeout: 180000, interval: 1000, timeoutMsg: "Team 闲时任务没有发出 provider 请求" },
  );
  return records;
}

async function selectIdleTimeTab() {
  const tab = await browser.$(`[data-testid="${TID_OFFPEAK_TAB}"]`);
  for (const button of await tab.$$("button")) {
    if (/Idle-time task|闲时任务/u.test(await button.getText())) {
      await button.click();
      return;
    }
  }
  throw new Error("闲时任务 tab 没有出现");
}

async function readCardTexts(): Promise<string[]> {
  return browser.execute(
    (cardTestId) =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-testid]"))
        .filter((element) => element.dataset.testid === cardTestId)
        .map((element) => element.textContent?.trim() ?? ""),
    TID_OFFPEAK_CARD,
  );
}
