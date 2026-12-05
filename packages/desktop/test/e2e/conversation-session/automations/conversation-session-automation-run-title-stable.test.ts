import {
  TID_AUTOMATION_CARD,
  TID_AUTOMATION_CREATE_MANUALLY,
  TID_AUTOMATION_CREATE_MENU,
  TID_AUTOMATION_FORM_PROMPT,
  TID_AUTOMATION_FORM_SUBMIT,
  TID_AUTOMATION_FORM_TITLE,
  TID_AUTOMATION_FREQUENCY_OPTION,
  TID_AUTOMATION_RUN_NOW,
  TID_AUTOMATION_SCHEDULE_ADD,
  TID_AUTOMATIONS_OPEN,
  TID_TASK_ITEM,
  TID_WORKSPACE_TITLE,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  clickTestIdByWebDriver,
  pinE2ELocale,
  setInputValueByTestIdDom,
  waitForDefaultWorkspaceReady,
} from "#e2e/helpers/desktop-app";
import {
  countUpstreamTitleRequestsContaining,
  getUpstreamRequestToolNames,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import {
  prepareV4ConversationE2E,
  selectV4TaskById,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

import { UPSTREAM_MODEL, selectUpstreamModelById } from "#e2e/helpers/upstream-provider";

const INITIAL_PROMPT = "E2E_AUTOMATION_TITLE_STABLE 这条初始指令不应被执行";
const RUN_PROMPT = "E2E_AUTOMATION_TITLE_STABLE 随机介绍一位红楼梦人物";
const AUTOMATION_TITLE = "AUTOMATION_TITLE_STABLE_TASK";
const FINAL_TOKEN = "automation-title-stable-done";
const TELEMETRY_REPORT_PATH = "/api/v1/event/report";

type JsonRecord = Record<string, unknown>;

describe("automation run keeps the first-input session title", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("UI 手动任务立即运行完成后不发起 session_title，标题保持原 prompt", async function () {
    this.timeout(150000);
    await waitForDefaultWorkspaceReady(90_000);

    await prepareV4ConversationE2E({ resetDraftBeforeProvider: true });
    // The first frame follows the host language, which is English on the mac runner; seedSettings has no effect on an already started renderer, so pinE2ELocale must be used.
    await pinE2ELocale("zh-CN");
    const telemetryFetch = await browser.electron.mock("net", "fetch");
    await telemetryFetch.mockResolvedValue({ ok: true, status: 204 });
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, {
      timeoutMsg: "侧栏没有出现定时任务入口",
    });
    await clickTestIdByWebDriver(TID_AUTOMATION_CREATE_MENU, {
      timeoutMsg: "定时任务创建下拉没有出现",
    });
    await clickTestIdByDom(TID_AUTOMATION_CREATE_MANUALLY, {
      timeoutMsg: "创建下拉没有出现手动创建入口",
    });
    await setInputValueByTestIdDom(TID_AUTOMATION_FORM_TITLE, AUTOMATION_TITLE);
    await setInputValueByTestIdDom(TID_AUTOMATION_FORM_PROMPT, INITIAL_PROMPT);
    // The account mock provides a default GLM; the form explicitly selects the case's replay model and must not depend on the workspace default.
    await selectUpstreamModelById(UPSTREAM_MODEL, { afterModelItemClick: () => true });
    // The new-create state has no schedule by default; explicitly add daily, ensuring the case verifies the Run now tool boundary.
    await clickTestIdByWebDriver(TID_AUTOMATION_SCHEDULE_ADD, {
      timeoutMsg: "定时任务创建页没有添加日程入口",
    });
    await clickTestIdByDom(testId(TID_AUTOMATION_FREQUENCY_OPTION, "daily"), {
      timeoutMsg: "添加日程菜单没有每天选项",
    });
    await clickTestIdByDom(TID_AUTOMATION_FORM_SUBMIT, {
      timeoutMsg: "定时任务创建按钮不可点击",
    });

    const initialCardText = await waitForAutomationCardText(AUTOMATION_TITLE, "已运行 0 次");
    expect(initialCardText).toContain("下次运行");
    expect(initialCardText).not.toMatch(/已运行\s*0\s*\/\s*\d+\s*次/);
    await clickAutomationCardByTitle(AUTOMATION_TITLE);
    // Regression boundary: Run now on the edit page must first save the current uncommitted form and then dispatch the same payload, and must not execute an old snapshot.
    await setInputValueByTestIdDom(TID_AUTOMATION_FORM_PROMPT, RUN_PROMPT);
    await clickTestIdByDom(TID_AUTOMATION_RUN_NOW, {
      timeout: 15000,
      timeoutMsg: "定时任务编辑页没有立即运行按钮",
    });

    const taskId = await waitForTaskItemContaining(RUN_PROMPT);
    await selectV4TaskById(taskId);
    await waitForV4TimelineContaining(RUN_PROMPT);
    await waitForV4TimelineContaining(FINAL_TOKEN);
    await waitForV4Pane(
      (snapshot) => snapshot.sessionId === taskId && !snapshot.canStop,
      "定时任务执行会话没有完成",
      90000,
    );

    const telemetry = await waitForAutomationSessionTelemetry(telemetryFetch, taskId);
    assertAutomationSessionTelemetry(telemetry, taskId);

    // An automation execution turn can only read the task definition; write tools must be removed by the turn-scoped
    // denylist before being sent to the provider, to prevent a task from self-modifying, self-deleting or recursively creating new tasks at runtime.
    const runRequest = { lastUserMessageIncludes: [RUN_PROMPT] };
    await waitForUpstreamRequest(runRequest, "没有捕获到定时任务立即运行的 provider 请求");
    const runToolNames = await getUpstreamRequestToolNames(runRequest);
    expect(runToolNames).toContain("CronList");
    expect(runToolNames).not.toContain("CronCreate");
    expect(runToolNames).not.toContain("CronUpdate");
    expect(runToolNames).not.toContain("CronDelete");

    // Bugfix regression: the old implementation appended a session_title request after the main reply and changed the title to an entity in the reply.
    // Leave a completion window for the fast sidecar, then check both the request boundary and the two user-visible title projections.
    // Bug root cause: the V4 task list metadata has moved to taskQueryCacheStore, and the old case still read a third copy from
    // sparkSessionStore.taskListCache, so it stably got null and misjudged a product failure.
    await browser.pause(1500);
    expect(await countUpstreamTitleRequestsContaining(RUN_PROMPT)).toBe(0);
    await expectHeaderTitle(RUN_PROMPT);
    await expectTaskItemTitle(taskId, RUN_PROMPT);

    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, {
      timeoutMsg: "执行完成后无法返回定时任务列表",
    });
    const dispatchedCardText = await waitForAutomationCardText(AUTOMATION_TITLE, "已运行 1 次");
    expect(dispatchedCardText).toContain("下次运行");
    expect(dispatchedCardText).not.toMatch(/已运行\s*1\s*\/\s*\d+\s*次/);
  });
});

async function waitForAutomationSessionTelemetry(
  telemetryFetch: Awaited<ReturnType<typeof browser.electron.mock>>,
  taskId: string,
): Promise<JsonRecord[]> {
  let latest: JsonRecord[] = [];
  await browser.waitUntil(
    async () => {
      await telemetryFetch.update();
      latest = telemetryFetch.mock.calls
        .map((call) => parseTelemetryRequest(call))
        .filter((request): request is JsonRecord => request !== null)
        .filter((request) => request.talk_id === taskId);
      return (
        latest.some((request) => request.element_name === "agent_step") &&
        latest.some((request) => request.element_name === "session_create") &&
        latest.some((request) => request.element_name === "message_completion")
      );
    },
    {
      timeout: 30000,
      timeoutMsg: "新建定时任务立即运行后没有捕获到 agent_step / message_completion",
    },
  );
  return latest;
}

function assertAutomationSessionTelemetry(telemetry: JsonRecord[], taskId: string): void {
  const steps = telemetry.filter((request) => request.element_name === "agent_step");
  const completions = telemetry.filter((request) => request.element_name === "message_completion");
  const sends = telemetry.filter((request) => request.element_name === "send_btn");

  expect(steps.length).toBeGreaterThanOrEqual(1);
  expect(completions).toHaveLength(1);
  expect(sends).toHaveLength(0);
  const creations = telemetry.filter((request) => request.element_name === "session_create");
  expect(creations).toHaveLength(1);
  expect(creations[0]).toMatchObject({
    talk_id: taskId,
    event_extra_detail: {
      create_source: "automation_scheduled",
      client_kind: "desktop",
      workspace_kind: "local",
      remote_kind: "",
    },
  });
  expect(creations[0]!.event_id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );

  const completion = completions[0]!;
  const completionDetail = completion.event_extra_detail as JsonRecord;
  expect(completion.talk_id).toBe(taskId);
  expect(completionDetail).toMatchObject({
    message_source: "scheduled_task",
    task_trigger: "manual",
  });
  const automationId = String(completionDetail.automation_id ?? "");
  const messageId = String(completion.message_id ?? "");
  expect(creations[0]!.message_id).toBe(messageId);
  expect(automationId).not.toBe("");
  expect(messageId.startsWith(`${automationId}:manual:`)).toBe(true);

  for (const step of steps) {
    expect(step).toMatchObject({ talk_id: taskId, message_id: messageId });
    expect(step.event_extra_detail as JsonRecord).toMatchObject({
      message_source: "scheduled_task",
      task_trigger: "manual",
      automation_id: automationId,
    });
  }
  expect(completionDetail.agent_step_cnt).toBe(String(steps.length));
}

function parseTelemetryRequest(call: unknown[]): JsonRecord | null {
  const [input, init] = call;
  if (!String(input ?? "").includes(TELEMETRY_REPORT_PATH) || !isRecord(init)) return null;
  if (typeof init.body !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(init.body);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function clickAutomationCardByTitle(title: string): Promise<void> {
  let latestTitles: string[] = [];
  await browser.waitUntil(
    async () => {
      const result = await browser.execute(
        (cardTestId, expectedTitle) => {
          const cards = Array.from(
            document.querySelectorAll<HTMLElement>(`[data-testid="${cardTestId}"]`),
          );
          const target = cards.find((card) => card.innerText.includes(expectedTitle));
          target?.click();
          return {
            clicked: Boolean(target),
            titles: cards.map((card) => card.innerText),
          };
        },
        TID_AUTOMATION_CARD,
        title,
      );
      latestTitles = result.titles;
      return result.clicked;
    },
    {
      timeout: 15000,
      timeoutMsg: `没有找到刚创建的定时任务卡片：${title}; latest=${latestTitles.join(" | ")}`,
    },
  );
}

async function waitForAutomationCardText(title: string, expectedText: string): Promise<string> {
  let latestText = "";
  await browser.waitUntil(
    async () => {
      latestText = await browser.execute(
        (cardTestId, expectedTitle) => {
          const cards = Array.from(
            document.querySelectorAll<HTMLElement>(`[data-testid="${cardTestId}"]`),
          );
          return cards.find((card) => card.innerText.includes(expectedTitle))?.innerText ?? "";
        },
        TID_AUTOMATION_CARD,
        title,
      );
      return latestText.includes(expectedText);
    },
    {
      timeout: 15000,
      timeoutMsg: `定时任务 Card 未显示“${expectedText}”：${title}; latest=${latestText}`,
    },
  );
  return latestText;
}

async function waitForTaskItemContaining(title: string): Promise<string> {
  let taskId: string | null = null;
  let latestTitles: string[] = [];
  await browser.waitUntil(
    async () => {
      const result = await browser.execute(
        (baseTestId, expectedTitle) => {
          const prefix = `${baseTestId}-`;
          const items = Array.from(
            document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"]`),
          );
          const target = items.find((item) => item.innerText.includes(expectedTitle));
          return {
            taskId: target?.dataset.testid?.slice(prefix.length) ?? null,
            titles: items.map((item) => item.innerText),
          };
        },
        TID_TASK_ITEM,
        title,
      );
      taskId = result.taskId;
      latestTitles = result.titles;
      return Boolean(taskId);
    },
    {
      // Regression boundary: run_now must be dispatched directly by the current host, and must not wait again for the 20-second scheduler tick.
      timeout: 12000,
      timeoutMsg: `立即运行未直接派发，12 秒内侧栏没有出现执行会话：${title}; latest=${latestTitles.join(" | ")}`,
    },
  );
  if (!taskId) throw new Error("立即运行后缺少执行会话 taskId");
  return taskId;
}

async function expectHeaderTitle(expectedTitle: string): Promise<void> {
  const actual = await browser.execute((titleTestId) => {
    const header = document.querySelector<HTMLElement>(`[data-testid="${titleTestId}"]`);
    return header?.getAttribute("title") ?? header?.innerText.trim() ?? null;
  }, TID_WORKSPACE_TITLE);
  expect(actual).toBe(expectedTitle);
}

async function expectTaskItemTitle(taskId: string, expectedTitle: string): Promise<void> {
  const actual = await browser.execute(
    (taskItemTestId) => {
      const item = document.querySelector<HTMLElement>(`[data-testid="${taskItemTestId}"]`);
      return item?.innerText ?? null;
    },
    testId(TID_TASK_ITEM, taskId),
  );
  expect(actual).toContain(expectedTitle);
}
