import { ensureProjectExpanded } from "#e2e/helpers/project-sidebar";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TID_TASK_ITEM, testId } from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  getE2EAppDataPaths,
  seedSettings,
  waitForDefaultWorkspaceReady,
} from "#e2e/helpers/desktop-app";
import { restartIntoWorkspace } from "#e2e/helpers/model-provider-restart";
import {
  getV4PaneSnapshot,
  getV4QueueItems,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4ConversationState,
  waitForV4QueueCount,
  waitForV4TimelineContaining,
  waitForLatestV4CommandAck,
} from "#e2e/helpers/v4-conversation";
import {
  waitForUpstreamNetworkCapture,
  waitForUpstreamNetworkRequestStarted,
} from "#e2e/helpers/upstream-capture";

const CASE_TIMEOUT_MS = 180_000;
const SOURCE_MARKER = "E2E_TURN_ERROR_HISTORY_ACTIVITY_SOURCE";
const QUEUED_MARKER = "E2E_TURN_ERROR_HISTORY_ACTIVITY_QUEUED";
const HISTORICAL_AGE_MS = 2 * 24 * 60 * 60 * 1000;

describe("turn error 后打开历史任务不刷新侧栏修改时间", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("冷恢复清理 persisted queue 后，历史 task 不变成刚刚", async function () {
    this.timeout(CASE_TIMEOUT_MS);
    await waitForDefaultWorkspaceReady(30_000);
    await prepareV4ConversationE2E();

    await sendV4Prompt(`${SOURCE_MARKER}: trigger a recoverable provider error.`);
    await waitForUpstreamNetworkRequestStarted(SOURCE_MARKER);
    await sendV4Prompt(`${QUEUED_MARKER}: this accepted queue must be discarded on resume.`);
    await waitForV4QueueCount(1);

    const failedRequest = await waitForUpstreamNetworkCapture(SOURCE_MARKER);
    expect(failedRequest.statusCode).toBe(500);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state !== "streaming" && snapshot.queueCount === 1,
      "turn error 后 queue 没有保留",
      30_000,
    );
    expect((await getV4QueueItems())[0]?.text).toContain(QUEUED_MARKER);

    const sessionId = (await getV4PaneSnapshot()).sessionId;
    if (!sessionId || sessionId === "draft") {
      throw new Error(`回归 case 缺少正式 sessionId: ${String(sessionId)}`);
    }
    await waitForTaskRow(sessionId);
    await waitForAdmittedQueueInput(sessionId);
    await startNewV4Draft();

    // Change the time after the process exits, to avoid late write-back from the old Host/Agent overwriting the regression sample.
    await restartIntoWorkspace({
      afterElectronProcessExit: async () => {
        agePersistedTask(sessionId);
        await seedSettings({ sparkInteractionBehavior: "guide" });
      },
    });
    await ensureProjectExpanded(DEFAULT_WORKSPACE);
    await waitForTaskRow(sessionId);
    await movePointerAwayFromTask(sessionId);
    expect(await readTaskRowText(sessionId)).toMatch(/\d+(天|d)/);
    // Observe only the config ACK after this click, to avoid the startup draft's sync making the assertion pass early.
    await browser.execute(() => {
      (window as Window & { __zcodeV4CommandAcksE2E?: unknown[] }).__zcodeV4CommandAcksE2E = [];
    });
    await selectV4TaskById(sessionId);
    await waitForV4TimelineContaining(SOURCE_MARKER, 60_000);
    await waitForV4ConversationState(
      (snapshot) => snapshot.sessionId === sessionId && snapshot.queueCount === 0,
      "冷恢复后 persisted queue 没有被清理",
      60_000,
    );
    // Reason for the fix: after cold recovery, a setFollowupMode sent first during runtime initialization is rejected by guard.runtimeInitializing,
    // and once ready the UI's followupMode sync effect resends with the new revision (SessionPane.tsx followupModeSyncKeyRef),
    // so wait for the accepted one, instead of asserting upon reading the first ACK.
    await waitForLatestV4CommandAck("setFollowupMode", 30_000, "accepted");

    await movePointerAwayFromTask(sessionId);
    const rowText = await readTaskRowText(sessionId);
    // Neither the restore nor the append mode config event may refresh the activity time; check after waiting for the config ACK, covering the auto-sync path.
    expect(rowText).not.toMatch(/刚刚|\bnow\b/);
    expect(rowText).toMatch(/\d+(天|d)/);
  });
});

async function waitForTaskRow(sessionId: string) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (taskTestId) => Boolean(document.querySelector(`[data-testid="${taskTestId}"]`)),
        testId(TID_TASK_ITEM, sessionId),
      ),
    { timeout: 30_000, timeoutMsg: `侧栏没有出现 task 行: ${sessionId}` },
  );
}

async function readTaskRowText(sessionId: string): Promise<string> {
  return browser.execute(
    (taskTestId) =>
      document.querySelector<HTMLElement>(`[data-testid="${taskTestId}"]`)?.innerText ?? "",
    testId(TID_TASK_ITEM, sessionId),
  );
}

async function movePointerAwayFromTask(sessionId: string) {
  await browser.execute(
    (taskTestId) => {
      const row = document.querySelector<HTMLElement>(`[data-testid="${taskTestId}"]`);
      row?.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
      row?.blur();
    },
    testId(TID_TASK_ITEM, sessionId),
  );
}

async function waitForAdmittedQueueInput(sessionId: string) {
  await browser.waitUntil(() => readQueueInputStatus(sessionId) === "admitted", {
    timeout: 30_000,
    timeoutMsg: "错误后的 queued input 没有持久化为 admitted",
  });
}

function readQueueInputStatus(sessionId: string): string | null {
  const { storageRoot } = getE2EAppDataPaths();
  const database = new DatabaseSync(join(storageRoot, "cli", "db", "db.sqlite"), {
    readOnly: true,
  });
  try {
    const row = database
      .prepare(
        `select status
           from session_input
          where session_id = ? and payload like ?
          order by admitted_sequence desc
          limit 1`,
      )
      .get(sessionId, `%${QUEUED_MARKER}%`) as { status?: string } | undefined;
    return row?.status ?? null;
  } finally {
    database.close();
  }
}

function agePersistedTask(sessionId: string) {
  const historicalAt = Date.now() - HISTORICAL_AGE_MS;
  const { storageRoot } = getE2EAppDataPaths();
  const sessionDatabase = new DatabaseSync(join(storageRoot, "cli", "db", "db.sqlite"));
  try {
    sessionDatabase
      .prepare("update session set time_updated = ? where id = ?")
      .run(historicalAt, sessionId);
  } finally {
    sessionDatabase.close();
  }

  const taskDatabase = new DatabaseSync(join(storageRoot, "v2", "tasks-index.sqlite"));
  try {
    const row = taskDatabase
      .prepare("select meta_json from tasks where task_id = ?")
      .get(sessionId) as { meta_json?: string } | undefined;
    if (!row?.meta_json) {
      throw new Error(`缺少 task index meta_json: ${sessionId}`);
    }
    const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    taskDatabase
      .prepare(
        "update tasks set cli_updated_at = ?, updated_at = ?, meta_json = ? where task_id = ?",
      )
      .run(
        historicalAt,
        historicalAt,
        JSON.stringify({ ...meta, updatedAt: historicalAt }),
        sessionId,
      );
  } finally {
    taskDatabase.close();
  }
}
