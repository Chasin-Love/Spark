import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_TASK_ITEM,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";
import {
  getUpstreamRequestRecordCount,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import { sel } from "#e2e/helpers/selectors";
import {
  connectSSHWorkspaceAndSendFirstTurn,
  prepareSSHLifecycle,
  SSH_LIFECYCLE_TURN_TIMEOUT_MS,
  type SSHLifecycleProvider,
  type SSHLifecycleTask,
} from "#e2e/helpers/ssh-remote-lifecycle";
import { waitForRemoteTab } from "#e2e/helpers/ssh-remote-p0";
import {
  selectV4TaskById,
  sendV4PromptAndWaitAccepted,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";
import { projectSectionSelector } from "#e2e/helpers/project-sidebar";

const CASE_MARKER = "E2E_SSH_P0_SETTINGS_OVERLAY_SIDEBAR";

interface SidebarRowIndicator {
  exists: boolean;
  inWorkspace: boolean;
  running: boolean;
  error: boolean;
}

/** Read the leading indicator of this task row in the sidebar "Projects" view: running = spinner (sessions-index phase running/prewarming). */
function readSidebarRowIndicator(task: SSHLifecycleTask): Promise<SidebarRowIndicator> {
  return browser.execute(
    (taskTestId, workspaceTestId) => {
      const taskRow = document.querySelector<HTMLElement>(taskTestId);
      const workspaceRow = document.querySelector<HTMLElement>(workspaceTestId);
      return {
        exists: Boolean(taskRow),
        inWorkspace: Boolean(taskRow && workspaceRow?.contains(taskRow)),
        running: Boolean(taskRow?.querySelector(".animate-spin")),
        error: Boolean(taskRow?.querySelector('[data-error-indicator="true"]')),
      };
    },
    // querySelector takes a CSS selector; a bare test id would be treated as a tag name and never find the task.
    sel(testId(TID_TASK_ITEM, task.taskId)),
    projectSectionSelector(task.workspacePath),
  );
}

async function waitForSidebarRowRunning(task: SSHLifecycleTask, running: boolean): Promise<void> {
  let latest: SidebarRowIndicator | null = null;
  try {
    await browser.waitUntil(
      async () => {
        latest = await readSidebarRowIndicator(task);
        return latest.exists && latest.inWorkspace && !latest.error && latest.running === running;
      },
      {
        timeout: 30_000,
        interval: 100,
        timeoutMsg: `${CASE_MARKER}: 侧栏 task 行 running 期望 ${String(running)}`,
      },
    );
  } catch (cause) {
    throw new Error(
      `${CASE_MARKER}: 侧栏 task 行 running 期望 ${String(running)}，实际 ${JSON.stringify(latest)}`,
      { cause },
    );
  }
}

async function openAndCloseSettingsPage(task: SSHLifecycleTask): Promise<void> {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, {
    timeout: 15_000,
    timeoutMsg: `${CASE_MARKER}: 没有找到设置页入口`,
  });
  await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15_000 });
  await waitForSidebarRowRunning(task, true);
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
    timeout: 15_000,
    timeoutMsg: `${CASE_MARKER}: 设置页没有返回入口`,
  });
  await waitForWorkspaceApp(task.workspacePath, 30_000);
}

describe(`${CASE_MARKER}: opening Settings must not detach the remote sidebar sessions-index`, () => {
  let provider: SSHLifecycleProvider | null = null;

  after(async () => {
    await provider?.tunnel.close().catch(() => undefined);
    provider = null;
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  // Bug root cause (user feedback 2026-09-04): when the Settings tab covers a remote workspace, Root drops remoteSessionId,
  // the completion notification hook builds another sessions-index subscription with the __base__ key, and the CLI keeps only the latest subscription for the same connection/topic,
  // the sidebar subscription is silently knocked out -> a running task spins forever, the time freezes at the moment the settings page opened, while the chat area has already completed.
  it("SSH-P0-TASK-03 运行中开关设置页后，侧栏任务行仍随任务完成收敛", async function () {
    this.timeout(30 * 60_000);
    const prepared = await prepareSSHLifecycle(CASE_MARKER);
    provider = prepared.provider;
    const [workspaceA] = prepared.config.workspacePaths;

    const task = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config: prepared.config,
      label: "A",
      provider,
      workspacePath: workspaceA,
    });
    await waitForSidebarRowRunning(task, false);

    // The follow-up send is kept running by a controlled fixture, and released only after the settings page toggle and the running-state assertion are done.
    await selectV4TaskById(task.taskId, 30_000);
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: task.identity,
      expectedPath: task.workspacePath,
      expectedRemoteSessionId: task.remoteSessionId,
    });
    const requestStart = await getUpstreamRequestRecordCount();
    await sendV4PromptAndWaitAccepted(
      `${task.followPrompt}: 只回复 ${task.followReply}`,
      task.followPrompt,
      `${CASE_MARKER}: 续发没有被接受`,
    );
    await waitForV4ConversationState(
      (snapshot) => snapshot.taskId === task.taskId && snapshot.state === "streaming",
      `${CASE_MARKER}: 续发没有进入 streaming`,
      SSH_LIFECYCLE_TURN_TIMEOUT_MS,
    );
    // The sidebar must first prove it is tracking the live phase (running spinner), otherwise the later convergence assertion is meaningless.
    await waitForSidebarRowRunning(task, true);

    await openAndCloseSettingsPage(task);
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: task.identity,
      expectedPath: task.workspacePath,
      expectedRemoteSessionId: task.remoteSessionId,
    });

    await waitForUpstreamRequest(
      { lastUserMessageIncludes: [task.followPrompt] },
      `${CASE_MARKER}: 续发没有到达 provider`,
      SSH_LIFECYCLE_TURN_TIMEOUT_MS,
      { afterIndex: requestStart - 1 },
    );
    await waitForV4ConversationState(
      (snapshot) => snapshot.taskId === task.taskId && snapshot.state === "streaming",
      `${CASE_MARKER}: 设置页关闭前任务已经结束，未覆盖运行中的订阅恢复`,
      15_000,
    );
    await waitForSidebarRowRunning(task, true);
    await releaseControlledReplay("ssh-settings-overlay-a-follow");
    await waitForV4AssistantMessageContaining(task.followReply, SSH_LIFECYCLE_TURN_TIMEOUT_MS);
    await waitForV4ConversationState(
      (snapshot) =>
        snapshot.taskId === task.taskId && snapshot.state === "idle" && snapshot.queueCount === 0,
      `${CASE_MARKER}: 续发没有回到 idle`,
      SSH_LIFECYCLE_TURN_TIMEOUT_MS,
    );

    // Before the fix: the sidebar subscription has been knocked out by the settings page, and here the spinner stays until timeout; after the fix it converges in sync with the chat area.
    await waitForSidebarRowRunning(task, false);
  });
});
