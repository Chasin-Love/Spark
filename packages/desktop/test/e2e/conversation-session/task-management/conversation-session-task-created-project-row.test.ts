import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TID_TASK_ITEM, testId } from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  waitForDefaultWorkspaceReady,
} from "#e2e/helpers/desktop-app";
import {
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4AssistantMessageContaining,
} from "#e2e/helpers/v4-conversation";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";

const CASE_TIMEOUT_MS = 150_000;
const PROMPT_MARKER = "E2E_TASK_CREATED_PROJECT_ROW";
const REPLY_MARKER = "TASK_CREATED_PROJECT_ROW_OK";

describe("TSL26：task_created 换代 Project task-row 快照", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("草稿首发后 optimistic 行收敛为唯一持久行且刷新不消失", async function () {
    this.timeout(CASE_TIMEOUT_MS);

    await prepareV4ConversationE2E();
    expect((await getV4PaneSnapshot()).sessionId).toBe("draft");
    expect(readWorkspaceTaskCount()).toBe(0);

    await sendV4Prompt(`${PROMPT_MARKER}: Reply with exactly "${REPLY_MARKER}" and no other text.`);
    const bound = await waitForV4Pane(
      (snapshot) => Boolean(snapshot.sessionId && snapshot.sessionId !== "draft"),
      "草稿首发后 pane 没有绑定正式 task",
      45_000,
    );
    const taskId = bound.sessionId;
    if (!taskId || taskId === "draft") {
      throw new Error(`TSL26 首发缺少正式 taskId: ${String(taskId)}`);
    }

    await waitForPersistedTask(taskId);
    await waitForSingleProjectRow(taskId, "task row 落库后 Project 没有立即显示唯一行");
    await waitForV4AssistantMessageContaining(REPLY_MARKER, 60_000);
    await waitForV4Pane((snapshot) => !snapshot.canStop, "TSL26 首轮没有完成", 60_000);

    // Bug root cause: relying only on the active optimistic overlay masks the stale task-row cache.
    // After switching back to the new draft the old task is no longer active; still being visible proves task_created has read the persisted row into the query result.
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForSingleProjectRow(taskId, "退出 active task 后持久 Project 行消失或重复");

    await browser.refresh();
    await waitForDefaultWorkspaceReady(45_000);
    await waitForV4Pane(
      (snapshot) => snapshot.sessionId === "draft",
      "renderer reload 后没有恢复未发送草稿",
      45_000,
    );
    await waitForSingleProjectRow(taskId, "renderer reload 后持久 Project 行消失或重复");
    expect(readWorkspaceTaskCount()).toBe(1);
  });
});

async function waitForPersistedTask(taskId: string) {
  await browser.waitUntil(() => readWorkspaceTaskIds().includes(taskId), {
    timeout: 30_000,
    timeoutMsg: `tasks-index 没有提交首发 task: ${taskId}`,
  });
}

async function waitForSingleProjectRow(taskId: string, timeoutMsg: string) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (taskItemTestId) =>
          document.querySelectorAll(`[data-testid="${taskItemTestId}"]`).length === 1,
        testId(TID_TASK_ITEM, taskId),
      ),
    { timeout: 30_000, timeoutMsg },
  );
}

function readWorkspaceTaskCount(): number {
  return readWorkspaceTaskIds().length;
}

function readWorkspaceTaskIds(): string[] {
  // Node's built-in SQLite currently provides only DatabaseSync; every E2E poll closes the read-only handle immediately.
  const database = new DatabaseSync(join(homedir(), ".spark", "v2", "tasks-index.sqlite"), {
    readOnly: true,
  });
  try {
    const rows = database
      // The task index may first register a Host metadata placeholder row; only rows with complete CLI creation facts belong to the product task list.
      .prepare(
        "select task_id from tasks where workspace_key = ? and deleted = 0 and coalesce(cli_deleted, 0) = 0 and cli_created_at is not null order by task_id",
      )
      .all(DEFAULT_WORKSPACE) as Array<{ task_id: string }>;
    return rows.map((row) => row.task_id);
  } finally {
    database.close();
  }
}
