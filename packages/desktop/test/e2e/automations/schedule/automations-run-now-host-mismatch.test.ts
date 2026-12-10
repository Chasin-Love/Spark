import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  clickTestIdByWebDriver,
  DEFAULT_WORKSPACE,
  pinE2ELocale,
  setInputValueByTestIdDom,
  waitForDefaultWorkspaceReady,
} from "#e2e/helpers/desktop-app";
import { getToastMessages } from "#e2e/helpers/conversation-session-toast";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import {
  prepareV4ConversationE2E,
  selectV4TaskById,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";
import { UPSTREAM_MODEL, selectUpstreamModelById } from "#e2e/helpers/upstream-provider";

// Aligned with the same-named upstream fixture: the first run-now needs only one deterministic text reply, proving the normal path can dispatch.
const MARKER = "E2E_AUTOMATION_RUN_NOW_HOST_MISMATCH";
const RUN_PROMPT = `${MARKER} 回复一句确认`;
const AUTOMATION_TITLE = "E2E_RUN_NOW_HOST_MISMATCH_TASK";
const FINAL_TOKEN = "automation-run-now-host-mismatch-done";
// Ownership of a session row on a non-local Host; write only the tasks row, without creating hosts / project rows, simulating the state in the work order where the session row's host_id is wrong.
const FOREIGN_HOST_ID = "remote:server:e2e";
const HOST_MISMATCH_TOAST = "任务所属设备不符，无法运行";
const GENERIC_FAILED_TOAST = "触发运行失败";

describe("定时任务立即运行：会话归属不符提示 E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("正常立即运行提示不变；绑定会话 host_id 非本机时提示设备不符并记录 owner 诊断", async function () {
    this.timeout(240000);
    await waitForDefaultWorkspaceReady(90_000);
    await prepareV4ConversationE2E({ resetDraftBeforeProvider: true });
    // The first frame follows the host language; seedSettings has no effect on an already started renderer, so pinE2ELocale must be used.
    await pinE2ELocale("zh-CN");

    // 1) Create a manual task with a daily schedule through the UI.
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有出现定时任务入口" });
    await clickTestIdByWebDriver(TID_AUTOMATION_CREATE_MENU, {
      timeoutMsg: "定时任务创建下拉没有出现",
    });
    await clickTestIdByDom(TID_AUTOMATION_CREATE_MANUALLY, {
      timeoutMsg: "创建下拉没有出现手动创建入口",
    });
    await setInputValueByTestIdDom(TID_AUTOMATION_FORM_TITLE, AUTOMATION_TITLE);
    await setInputValueByTestIdDom(TID_AUTOMATION_FORM_PROMPT, RUN_PROMPT);
    await selectUpstreamModelById(UPSTREAM_MODEL, { afterModelItemClick: () => true });
    await clickTestIdByWebDriver(TID_AUTOMATION_SCHEDULE_ADD, {
      timeoutMsg: "定时任务创建页没有添加日程入口",
    });
    await clickTestIdByDom(testId(TID_AUTOMATION_FREQUENCY_OPTION, "daily"), {
      timeoutMsg: "添加日程菜单没有每天选项",
    });
    await clickTestIdByDom(TID_AUTOMATION_FORM_SUBMIT, {
      timeoutMsg: "定时任务创建按钮不可点击",
    });
    await waitForAutomationCardText(AUTOMATION_TITLE, "已运行 0 次");

    // 2) Normal path: run-now dispatches successfully, the prompt is still "Running", and no failure prompt appears.
    await clickAutomationCardByTitle(AUTOMATION_TITLE);
    await clickTestIdByDom(TID_AUTOMATION_RUN_NOW, {
      timeout: 15000,
      timeoutMsg: "定时任务编辑页没有立即运行按钮",
    });
    await waitForToast(`正在运行“${AUTOMATION_TITLE}”`, "正常立即运行没有出现运行中提示");
    expect((await getToastMessages()).some((text) => text.includes(GENERIC_FAILED_TOAST))).toBe(
      false,
    );
    const taskId = await waitForTaskItemContaining(MARKER);
    // Wait for the execution round to really finish and the manual claim to be released before restarting; otherwise the second trigger would be judged a duplicate.
    await selectV4TaskById(taskId);
    await waitForV4TimelineContaining(FINAL_TOKEN, 90000);
    await waitForV4Pane(
      (snapshot) => snapshot.sessionId === taskId && !snapshot.canStop,
      "首次立即运行的执行会话没有完成",
      90000,
    );

    // 3) Restart: the CLI runtime exits with the process, and the next run-now must cold-recover the session, so as to reach
    // the directory resolution of runtime-materialization. Change the database after the process exits, to avoid a late write from the old Host overwriting it.
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: () => bindAutomationToForeignHostTask(AUTOMATION_TITLE, taskId),
    });
    await pinE2ELocale("zh-CN");
    expect(readTaskHostId(taskId)).toBe(FOREIGN_HOST_ID);

    // 4) Bound session ownership mismatch: run-now fails, with a prompt giving the specific reason rather than a generic "Failed to trigger run".
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "重启后侧栏没有定时任务入口" });
    await clickAutomationCardByTitle(AUTOMATION_TITLE);
    await clickTestIdByDom(TID_AUTOMATION_RUN_NOW, {
      timeout: 15000,
      timeoutMsg: "重启后定时任务编辑页没有立即运行按钮",
    });
    await waitForToast(HOST_MISMATCH_TOAST, "会话归属不符时没有出现设备不符提示", 60000);
    expect((await getToastMessages()).some((text) => text.includes(GENERIC_FAILED_TOAST))).toBe(
      false,
    );

    // 5) Diagnostics: the project store logs a warn before throwing, with branch=owner and carrying this run's taskId.
    await waitForHostMismatchDiagnostic(taskId);
  });
});

function tasksDatabasePath(): string {
  return join(homedir(), ".spark", "v2", "tasks-index.sqlite");
}

function bindAutomationToForeignHostTask(title: string, taskId: string): void {
  // The built-in SQLite of Node provides only the synchronous DatabaseSync; here it is written once and closed inside the barrier after the Electron process exits.
  const database = new DatabaseSync(tasksDatabasePath());
  try {
    const bound = database
      .prepare("UPDATE automations SET target_task_id = ? WHERE title = ?")
      .run(taskId, title);
    if (bound.changes !== 1) throw new Error(`没有找到要绑定会话的定时任务：${title}`);
    const moved = database
      .prepare("UPDATE tasks SET host_id = ? WHERE task_id = ?")
      .run(FOREIGN_HOST_ID, taskId);
    if (moved.changes < 1) throw new Error(`tasks-index 中没有执行会话行：${taskId}`);
  } finally {
    database.close();
  }
}

function readTaskHostId(taskId: string): string | null {
  const database = new DatabaseSync(tasksDatabasePath(), { readOnly: true });
  try {
    const row = database.prepare("SELECT host_id FROM tasks WHERE task_id = ?").get(taskId) as
      | { host_id: string | null }
      | undefined;
    return row?.host_id ?? null;
  } finally {
    database.close();
  }
}

async function waitForHostMismatchDiagnostic(taskId: string): Promise<void> {
  const logDir = await browser.electron.execute(() => process.env.SPARK_E2E_RUNTIME_LOG_DIR);
  expect(logDir).toBeTruthy();
  let matched: string[] = [];
  await browser.waitUntil(
    async () => {
      const files = (await readdir(logDir!)).filter((name) => name.endsWith(".log"));
      const lines = (await Promise.all(files.map((name) => readFile(join(logDir!, name), "utf8"))))
        .join("\n")
        .split("\n");
      matched = lines.filter(
        (line) => line.includes("project_storage.host_mismatch") && line.includes(taskId),
      );
      return matched.length > 0;
    },
    { timeout: 15000, timeoutMsg: `运行日志没有 host-mismatch 诊断：${taskId}` },
  );
  const diagnostic = matched.join("\n");
  // Assert the branch precisely: every diagnostic carries the field name ownerHostId, and checking only "owner" cannot distinguish the project / fork-parent branches
  expect(diagnostic).toContain('"branch":"owner"');
  expect(diagnostic).toContain('"code":"project.host-mismatch.owner"');
  expect(diagnostic).toContain(`"rowHostId":"${FOREIGN_HOST_ID}"`);
}

async function waitForToast(expected: string, timeoutMsg: string, timeout = 20000) {
  let latest: string[] = [];
  await browser.waitUntil(
    async () => {
      latest = await getToastMessages();
      return latest.some((message) => message.includes(expected));
    },
    { timeout, timeoutMsg: `${timeoutMsg}; latest=${JSON.stringify(latest)}` },
  );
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
          return { clicked: Boolean(target), titles: cards.map((card) => card.innerText) };
        },
        TID_AUTOMATION_CARD,
        title,
      );
      latestTitles = result.titles;
      return result.clicked;
    },
    {
      timeout: 15000,
      timeoutMsg: `没有找到定时任务卡片：${title}; latest=${latestTitles.join(" | ")}`,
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
      timeout: 15000,
      timeoutMsg: `立即运行后侧栏没有出现执行会话：${title}; latest=${latestTitles.join(" | ")}`,
    },
  );
  if (!taskId) throw new Error("立即运行后缺少执行会话 taskId");
  return taskId;
}
