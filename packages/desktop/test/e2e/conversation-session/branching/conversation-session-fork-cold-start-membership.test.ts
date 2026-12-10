import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { openMobilePairingPage, seedMobileFixtureLogin } from "#e2e/helpers/mobile-pairing";
import { obtainUnreadPairingUrl, showMobileTaskHome } from "#e2e/helpers/web-remote-unread";
import { writeFile } from "node:fs/promises";
import { ServiceChannels } from "@spark/shared";
import type { VirtualProject } from "@spark/services";
import { callHandoffHost, installHandoffRpcProbe } from "#e2e/helpers/remote-project-handoff-probe";
import {
  TID_TASK_ITEM,
  TID_V4_COMPOSER_INPUT,
  TID_WORKSPACE_TITLE,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  setInputValueByTestIdDom,
} from "#e2e/helpers/desktop-app";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart";
import {
  clickFirstV4Fork,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4Fork,
  waitForV4MentionOptionPrefix,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const CASE_TIMEOUT_MS = 300_000;
const PARENT_MARKER = "E2E_FORK_COLD_START_PROJECT_ROW";
const PARENT_REPLY = "FORK_COLD_START_PROJECT_ROW_OK";
// Use a case-local title response; clearing/refilling the rename input would introduce a precondition race unrelated to fork.
const PARENT_TITLE = "Fork Cold Start E2E";
const CHILD_TITLE = `${PARENT_TITLE}(2)`;

describe("TSL19/TSL28/TSL41：fork child Project row 与冷启动 membership", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("fork 后无需重启即显示可点击 Project row，重启后仍能从会话目录找到 child", async function () {
    this.timeout(CASE_TIMEOUT_MS);

    await prepareV4ConversationE2E();
    await sendV4Prompt(`${PARENT_MARKER}: Reply with exactly "${PARENT_REPLY}" and no other text.`);
    await waitForV4TimelineContaining(PARENT_REPLY, 60_000);
    const parent = await waitForV4Pane(
      (snapshot) =>
        !snapshot.canStop && Boolean(snapshot.sessionId && snapshot.sessionId !== "draft"),
      "TSL19 parent 没有完成并绑定 session",
      60_000,
    );
    const parentId = requireSessionId(parent.sessionId, "parent");
    await waitForPersistedProjectTask(parentId);
    await waitForTitle(parentId, PARENT_TITLE);
    await installHandoffRpcProbe();
    const parentProject = await callHandoffHost<VirtualProject>(
      ServiceChannels.Project,
      "saveProject",
      [{ name: "Fork parent A", roots: [DEFAULT_WORKSPACE], primaryRoot: DEFAULT_WORKSPACE }],
    );
    const parentProjectId = parentProject.id;
    await callHandoffHost(ServiceChannels.Project, "moveTask", [
      { task: { workspacePath: DEFAULT_WORKSPACE, taskId: parentId }, projectId: parentProjectId },
    ]);
    expect(readTaskOwnership(parentId)?.project_id).toBe(parentProjectId);
    const otherProject = await callHandoffHost<VirtualProject>(
      ServiceChannels.Project,
      "saveProject",
      [
        {
          name: "Fork shared root B",
          roots: [DEFAULT_WORKSPACE],
          primaryRoot: DEFAULT_WORKSPACE,
        },
      ],
    );
    expect(otherProject.id).not.toBe(parentProjectId);

    await waitForV4Fork();
    expect(await clickFirstV4Fork()).toBe(true);
    const child = await waitForV4Pane(
      (snapshot) =>
        Boolean(
          snapshot.sessionId && snapshot.sessionId !== "draft" && snapshot.sessionId !== parentId,
        ),
      "TSL19 fork 后没有切换到 child",
      60_000,
    );
    const childId = requireSessionId(child.sessionId, "child");
    await waitForTitle(childId, CHILD_TITLE);
    expect(readCliSession(childId)).toEqual({
      parentId,
      taskType: "fork",
    });

    // Bug root cause: the conversation hydration of a fork child restores the pane, but the old gateway
    // did not publish the post-hydration non-draft summary to sessions-index. So the current pane is normal,
    // yet the task-index syncer never receives the child, and the Project can add the task row only after a restart goes back to the source.
    // Here, in a window with no restart and no resume, it must first be proven that both the persisted row and the unique DOM row have appeared.
    await waitForPersistedProjectTask(childId);
    // The original assertion only checked that the workspace had a row, and looked for the DOM across the whole page, which would mistake uncategorized for the parent project.
    await assertProjectOwnership(childId, parentProjectId, otherProject.id, "after-fork");
    await waitForSingleProjectRow(
      childId,
      "TSL28 fork child hydration 后 tasks-index 已落库，但 Project 没有唯一 child row",
    );

    // E01 title: consecutive forks only increment the trailing number of the parent title, and must not stack a prefix or query the number of existing siblings.
    await waitForV4Fork();
    expect(await clickFirstV4Fork()).toBe(true);
    const grandchild = await waitForV4Pane(
      (snapshot) =>
        Boolean(
          snapshot.sessionId && snapshot.sessionId !== "draft" && snapshot.sessionId !== childId,
        ),
      "连续 fork 没有切到新 child",
      60_000,
    );
    await waitForTitle(requireSessionId(grandchild.sessionId, "grandchild"), `${PARENT_TITLE}(3)`);

    // First leave the active child, then click back from the Project row, excluding the active pane/optimistic overlay
    // temporarily keeping the same row and causing a false green.
    await selectV4TaskById(parentId);
    await assertProjectOwnership(childId, parentProjectId, otherProject.id, "after-leave");
    await waitForSingleProjectRow(
      childId,
      "TSL28 离开 active child 后 Project child row 消失或重复",
    );
    await selectV4TaskById(childId);
    await waitForV4TimelineContaining(PARENT_REPLY, 30_000);

    // Bug root cause: the old cold-start query used parent_id is null in place of task type membership.
    // First switch back to an unsent draft, to avoid the App restart auto-resuming the current child and masking the missing cold seed.
    await startNewV4Draft();
    await waitForV4Pane(
      (snapshot) => snapshot.sessionId === "draft",
      "TSL19 重启前没有切回 draft",
      30_000,
    );
    await restartIntoWorkspacePreservingProfile();
    await waitForV4Pane(
      (snapshot) => snapshot.sessionId === "draft",
      "TSL19 冷启动错误恢复了 fork child",
      60_000,
    );

    // The mention directory reads sessions-index directly; see the exact session id before clicking the child,
    // proving the parented fork comes from cold-start membership, and not from an on-demand resume after select filling it into memory.
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "#", {
      timeout: 15_000,
      timeoutMsg: "TSL19 冷启动后 composer 不可输入",
    });
    expect(await waitForV4MentionOptionPrefix(`session:${childId}`, 30_000)).toBe(
      `session:${childId}`,
    );
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "");
    await assertProjectOwnership(childId, parentProjectId, otherProject.id, "after-restart");

    // After the first inheritance the user's move has the final say, and repeated recovery must not pull it back to the parent project.
    await installHandoffRpcProbe();
    await callHandoffHost(ServiceChannels.Project, "moveTask", [
      {
        task: { workspacePath: DEFAULT_WORKSPACE, taskId: childId },
        projectId: otherProject.id,
      },
    ]);
    await selectV4TaskById(childId);
    await waitForV4TimelineContaining(PARENT_REPLY, 30_000);
    await assertProjectOwnership(childId, otherProject.id, parentProjectId, "after-move-resume");
    await waitForTitle(childId, CHILD_TITLE);
    await verifyMobileFork(parentId, parentProjectId, otherProject.id);
  });
});

async function waitForTitle(taskId: string, title: string) {
  let observed: unknown;
  try {
    await browser.waitUntil(
      async () => {
        const actual = await browser.execute(
          (headerId, rowId) => {
            const header = document.querySelector<HTMLElement>(`[data-testid="${headerId}"]`);
            const row = document.querySelector<HTMLElement>(`[data-testid="${rowId}"]`);
            return { headerTitle: header?.getAttribute("title"), rowText: row?.innerText };
          },
          TID_WORKSPACE_TITLE,
          testId(TID_TASK_ITEM, taskId),
        );
        observed = actual;
        return actual.headerTitle === title && Boolean(actual.rowText?.includes(title));
      },
      { timeout: 30_000, timeoutMsg: `fork 标题未同步到 Header/侧栏：${title}` },
    );
  } finally {
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, `fork-title-${taskId}.json`),
      JSON.stringify({ taskId, expected: title, observed }, null, 2),
    );
    await browser.saveScreenshot(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, `fork-title-${taskId}.png`),
    );
  }
}

function readTaskOwnership(taskId: string) {
  const database = new DatabaseSync(join(homedir(), ".spark", "v2", "tasks-index.sqlite"), {
    readOnly: true,
  });
  try {
    return database
      .prepare(
        "SELECT project_id,host_id,workspace_key,forked_from_task_id FROM tasks WHERE workspace_key=? AND task_id=?",
      )
      .get(DEFAULT_WORKSPACE, taskId) as
      | {
          project_id: string | null;
          host_id: string;
          workspace_key: string;
          forked_from_task_id: string | null;
        }
      | undefined;
  } finally {
    database.close();
  }
}

async function assertProjectOwnership(
  taskId: string,
  expectedProjectId: string,
  otherProjectId: string,
  stage: string,
) {
  const ownership = readTaskOwnership(taskId);
  await writeFile(
    join(process.env.SPARK_E2E_ARTIFACT_DIR!, `fork-ownership-${stage}.json`),
    JSON.stringify({ taskId, expectedProjectId, otherProjectId, ownership }, null, 2),
  );
  expect(ownership?.project_id).toBe(expectedProjectId);
  for (const projectId of [expectedProjectId, otherProjectId]) {
    const toggle = $(`[data-project-id="${projectId}"] [data-testid="virtual-project-toggle"]`);
    await toggle.waitForExist({ timeout: 30_000 });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  }
  await browser.waitUntil(
    () =>
      browser.execute(
        (taskTestId, expected, other) => {
          const selector = `[data-testid="${taskTestId}"]`;
          return (
            document.querySelectorAll(`[data-project-id="${expected}"] ${selector}`).length === 1 &&
            document.querySelectorAll(`[data-project-id="${other}"] ${selector}`).length === 0 &&
            document.querySelectorAll(`[data-testid="conversation-section"] ${selector}`).length ===
              0
          );
        },
        testId(TID_TASK_ITEM, taskId),
        expectedProjectId,
        otherProjectId,
      ),
    { timeout: 30_000, timeoutMsg: `TSL41 ${stage}: fork 行不在指定项目内或重复出现在其他区域` },
  );
  await browser.saveScreenshot(
    join(process.env.SPARK_E2E_ARTIFACT_DIR!, `fork-ownership-${stage}.png`),
  );
}

async function waitForPersistedProjectTask(taskId: string): Promise<void> {
  await browser.waitUntil(
    () => readWorkspaceTaskIds().filter((candidate) => candidate === taskId).length === 1,
    {
      timeout: 30_000,
      timeoutMsg: `TSL28 fork child 没有写入唯一 tasks-index row: ${taskId}`,
    },
  );
}

async function waitForSingleProjectRow(taskId: string, timeoutMsg: string): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(
        (taskItemTestId) =>
          document.querySelectorAll(`[data-testid="${taskItemTestId}"]`).length === 1,
        testId(TID_TASK_ITEM, taskId),
      ),
    {
      timeout: 30_000,
      timeoutMsg,
    },
  );
}

function readWorkspaceTaskIds(): string[] {
  // Node's current built-in SQLite provides only DatabaseSync; each E2E poll closes the read-only handle immediately.
  const database = new DatabaseSync(join(homedir(), ".spark", "v2", "tasks-index.sqlite"), {
    readOnly: true,
  });
  try {
    const rows = database
      .prepare("select task_id from tasks where workspace_key = ? and deleted = 0 order by task_id")
      .all(DEFAULT_WORKSPACE) as Array<{ task_id: string }>;
    return rows.map((row) => row.task_id);
  } finally {
    database.close();
  }
}

function requireSessionId(value: string | null, label: string): string {
  if (!value || value === "draft") {
    throw new Error(`TSL19 缺少 ${label} sessionId: ${String(value)}`);
  }
  return value;
}

function readCliSession(sessionId: string): {
  parentId: string | null;
  taskType: string | null;
} | null {
  // Node's current built-in SQLite provides only DatabaseSync; E2E reads once and closes the handle immediately.
  const database = new DatabaseSync(join(homedir(), ".spark", "cli", "db", "db.sqlite"), {
    readOnly: true,
  });
  try {
    const row = database
      .prepare("select parent_id, task_type from session where id = ?")
      .get(sessionId) as { parent_id: string | null; task_type: string | null } | undefined;
    return row ? { parentId: row.parent_id, taskType: row.task_type } : null;
  } finally {
    database.close();
  }
}

async function verifyMobileFork(parentId: string, projectId: string, otherProjectId: string) {
  const pairingUrl = await obtainUnreadPairingUrl(
    new URL(process.env.SPARK_WEB_REMOTE_CONTROL_URL!).origin,
  );
  const webBrowser = await chromium.launch({
    executablePath: process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE,
    headless: true,
    args: ["--no-sandbox"],
  });
  try {
    const context = await webBrowser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
    });
    await seedMobileFixtureLogin(context);
    const page = await context.newPage();
    const projectSelector = `[data-project-id="${projectId}"]`;
    await openMobilePairingPage(page, pairingUrl, {
      artifactDir: process.env.SPARK_E2E_ARTIFACT_DIR!,
      caseMarker: "TSL41",
      phase: "fork",
      readySelector: projectSelector,
    });
    const toggle = page.locator(projectSelector).getByTestId("virtual-project-toggle");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.tap();
    await page.locator(projectSelector).getByTestId(testId(TID_TASK_ITEM, parentId)).tap();
    await page.locator(`[data-session-id="${parentId}"]`).waitFor();
    await page.locator('[data-testid^="v4-fork-"]').first().tap();
    await page.waitForFunction((parentId) => {
      const id = document.querySelector("[data-session-id]")?.getAttribute("data-session-id");
      return id && id !== "draft" && id !== parentId;
    }, parentId);
    const childId = (await page.locator("[data-session-id]").getAttribute("data-session-id"))!;
    expect(readCliSession(childId)?.parentId).toBe(parentId);
    // E01 title: forking the same parent task again from the phone is still (2); the existing desktop fork does not count.
    await page.waitForFunction(
      ({ headerId, title }) =>
        document.querySelector(`[data-testid="${headerId}"]`)?.getAttribute("title") === title,
      { headerId: TID_WORKSPACE_TITLE, title: CHILD_TITLE },
    );
    await waitForPersistedProjectTask(childId);
    expect(readTaskOwnership(childId)?.project_id).toBe(projectId);
    await showMobileTaskHome(page);
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.tap();
    await page.locator(projectSelector).getByTestId(testId(TID_TASK_ITEM, childId)).waitFor();
    await page.waitForFunction(
      ({ rowId, title }) =>
        document.querySelector<HTMLElement>(`[data-testid="${rowId}"]`)?.innerText.includes(title),
      { rowId: testId(TID_TASK_ITEM, childId), title: CHILD_TITLE },
    );
    expect(
      await page
        .locator(`[data-project-id="${otherProjectId}"]`)
        .getByTestId(testId(TID_TASK_ITEM, childId))
        .count(),
    ).toBe(0);
    expect(
      await page
        .locator('[data-testid="conversation-section"]')
        .getByTestId(testId(TID_TASK_ITEM, childId))
        .count(),
    ).toBe(0);
    await page.screenshot({
      path: join(process.env.SPARK_E2E_ARTIFACT_DIR!, "fork-ownership-mobile.png"),
      fullPage: true,
    });
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "fork-ownership-mobile.json"),
      JSON.stringify(
        { parentId, childId, projectId, ownership: readTaskOwnership(childId) },
        null,
        2,
      ),
    );
  } finally {
    await webBrowser.close();
  }
}
