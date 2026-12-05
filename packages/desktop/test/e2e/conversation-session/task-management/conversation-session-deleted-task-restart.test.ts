import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  TID_CONFIRM_DIALOG_CONFIRM,
  TID_TASK_ARCHIVE,
  TID_TASK_ITEM,
  TID_V4_COMPOSER_INPUT,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  setInputValueByTestIdDom,
} from "#e2e/helpers/desktop-app";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4MentionOptionPrefix,
  waitForV4AssistantMessageContaining,
} from "#e2e/helpers/v4-conversation";
import { ensureProjectExpanded, startDraftFromProject } from "#e2e/helpers/project-sidebar";

const CASE_TIMEOUT_MS = 180_000;
const PROMPT_MARKER = "E2E_DELETED_TASK_RESTART";
const REPLY_MARKER = "DELETED_TASK_RESTART_OK";

describe("TSL20：永久删除后冷启动不复活", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("真实归档/永久删除清除持久数据且重启不进入任何任务列表", async function () {
    this.timeout(CASE_TIMEOUT_MS);

    await prepareV4ConversationE2E();
    await sendV4Prompt(`${PROMPT_MARKER}: Reply with exactly "${REPLY_MARKER}" and no other text.`);
    // The prompt also contains the answer marker; the old barrier archived and closed the runtime before the real answer, causing a title bypass error.
    // This case requires deletion in the completed state, so the assistant body must be observed first; user input cannot count as completion evidence.
    await waitForV4AssistantMessageContaining(REPLY_MARKER, 60_000);
    const completed = await waitForV4Pane(
      (snapshot) =>
        !snapshot.canStop && Boolean(snapshot.sessionId && snapshot.sessionId !== "draft"),
      "TSL20 前置任务没有完成",
      60_000,
    );
    const taskId = requireTaskId(completed.sessionId);
    await waitForProjectRow(taskId, true, "Project 没有显示待删除任务");

    await archiveProjectTask(taskId);
    await waitForProjectRow(taskId, false, "归档后任务仍停留在 Project");
    const archivedState = readTaskIndexState(taskId);
    expect(archivedState).toMatchObject({ archived: 1, cli_deleted: 0 });

    await toggleArchivedView();
    await waitForArchivedRow(taskId, true, "Archived 没有显示刚归档的任务");
    await deleteArchivedTask(taskId);
    await waitForArchivedRow(taskId, false, "永久删除后 Archived 仍显示任务");

    // Archive permanent deletion is now physical deletion; check the index and the body together, so deleting only the list row cannot pass.
    expect(readTaskIndexState(taskId)).toBeNull();
    expect(readCliSessionState(taskId)).toEqual({ session: 0, message: 0, part: 0 });

    await $('[data-testid="settings-back-button"]').click();
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await sendV4Prompt(`${PROMPT_MARKER}: active control; reply with ${REPLY_MARKER}.`);
    await waitForV4AssistantMessageContaining(REPLY_MARKER, 60000);
    const control = await waitForV4Pane(
      (snapshot) =>
        !snapshot.canStop && Boolean(snapshot.sessionId && snapshot.sessionId !== "draft"),
      "TSL20 普通对照任务未完成",
    );
    const controlId = requireTaskId(control.sessionId);
    expect(controlId).not.toBe(taskId);
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await restartIntoWorkspacePreservingProfile();
    await waitForV4Pane(
      (snapshot) => snapshot.sessionId === "draft",
      "TSL20 冷启动没有进入 draft",
      60_000,
    );

    // Verify the persisted facts first, then expand the list for the negative check; the deleted CLI session is no longer shown as a # candidate.
    expect(readCliSessionState(taskId)).toEqual({ session: 0, message: 0, part: 0 });

    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "#", {
      stabilizeLexicalCaretAtEnd: true,
    });
    await waitForV4MentionOptionPrefix(`session:${controlId}`, 30000);
    expect(await $(`[data-option-id="session:${taskId}"]`).isExisting()).toBe(false);
    await browser.keys("Escape");
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "");

    // Cold start may restore the workspace collapsed state; it must be expanded before the negative assertion,
    // otherwise no task row being rendered would create a false positive of the deletion not reviving.
    await ensureProjectExpanded(DEFAULT_WORKSPACE);
    await waitForProjectRow(controlId, true, "TSL20 冷启动未恢复普通对照任务");
    await waitForProjectRow(taskId, false, "CLI summary 已恢复后 deleted task 在 Project 复活");
    await toggleArchivedView();
    await waitForArchivedRow(taskId, false, "CLI summary 已恢复后 deleted task 在 Archived 复活");
    expect(readTaskIndexState(taskId)).toBeNull();
    expect(readCliSessionState(taskId)).toEqual({ session: 0, message: 0, part: 0 });
  });
});

function requireTaskId(value: string | null): string {
  if (!value || value === "draft") {
    throw new Error(`TSL20 缺少 taskId: ${String(value)}`);
  }
  return value;
}

async function archiveProjectTask(taskId: string) {
  const row = await $(`[data-testid="${testId(TID_TASK_ITEM, taskId)}"]`);
  await row.moveTo();
  await clickTestIdByDom(testId(TID_TASK_ARCHIVE, taskId), {
    timeout: 15_000,
    timeoutMsg: "TSL20 归档按钮没有出现",
  });
  await browser.waitUntil(
    () =>
      browser.execute(
        (id) => {
          const button = document.querySelector(`[data-testid="${id}"]`);
          return Boolean(button?.closest("[data-archive-confirming-task-id]"));
        },
        testId(TID_TASK_ARCHIVE, taskId),
      ),
    { timeout: 10_000, timeoutMsg: "TSL20 归档没有进入确认态" },
  );
  await clickTestIdByDom(testId(TID_TASK_ARCHIVE, taskId), {
    timeout: 10_000,
    timeoutMsg: "TSL20 归档确认按钮没有出现",
  });
}

async function toggleArchivedView() {
  await $('[data-testid="task-settings-button"]').click();
  await $('[data-testid="settings-section-nav-archives"]').click();
  await $('[data-testid="archive-management"]').waitForDisplayed();
  for (const toggle of await $$('[data-testid="archive-group-toggle"]')) {
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  }
}

async function deleteArchivedTask(taskId: string) {
  // Titles refresh independently in CLI and Host; locating the delete target must use the stable taskId, never matching a truncated title.
  await $(
    `[data-testid="archive-task"][data-task-id="${taskId}"] [data-testid="archive-delete"]`,
  ).click();
  await clickTestIdByDom(TID_CONFIRM_DIALOG_CONFIRM, {
    timeout: 10000,
    timeoutMsg: "TSL20 删除确认未出现",
  });
}

async function waitForProjectRow(taskId: string, expected: boolean, timeoutMsg: string) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (taskItemTestId, shouldExist) =>
          Boolean(document.querySelector(`[data-testid="${taskItemTestId}"]`)) === shouldExist,
        testId(TID_TASK_ITEM, taskId),
        expected,
      ),
    { timeout: 30_000, timeoutMsg },
  );
}

async function waitForArchivedRow(taskId: string, expected: boolean, timeoutMsg: string) {
  await browser.waitUntil(
    async () =>
      (await $(`[data-testid="archive-task"][data-task-id="${taskId}"]`).isExisting()) === expected,
    { timeout: 30000, timeoutMsg },
  );
}

function readTaskIndexState(taskId: string): {
  archived: number;
  cli_deleted: number;
  title: string;
} | null {
  // Node's built-in SQLite currently provides only DatabaseSync; E2E reads one row at a time and closes the handle immediately.
  const database = new DatabaseSync(join(homedir(), ".spark", "v2", "tasks-index.sqlite"), {
    readOnly: true,
  });
  try {
    return (database
      .prepare("select archived, cli_deleted, title from tasks where task_id = ?")
      .get(taskId) ?? null) as {
      archived: number;
      cli_deleted: number;
      title: string;
    } | null;
  } finally {
    database.close();
  }
}

function readCliSessionState(taskId: string) {
  const database = new DatabaseSync(join(homedir(), ".spark", "cli", "db", "db.sqlite"), {
    readOnly: true,
  });
  try {
    return {
      session: database.prepare("SELECT count(*) AS count FROM session WHERE id = ?").get(taskId)
        ?.count,
      message: database
        .prepare("SELECT count(*) AS count FROM message WHERE session_id = ?")
        .get(taskId)?.count,
      part: database.prepare("SELECT count(*) AS count FROM part WHERE session_id = ?").get(taskId)
        ?.count,
    };
  } finally {
    database.close();
  }
}
