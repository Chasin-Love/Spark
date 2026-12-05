import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  connectSSHWorkspaceAndSendFirstTurn,
  prepareSSHLifecycle,
  readTaskRowInProject,
  removeRemoteProjectEntry,
  sendSSHFollowTurn,
  type SSHLifecycleProvider,
  type SSHLifecycleTask,
} from "#e2e/helpers/ssh-remote-lifecycle";
import { readHostProcesses, waitForRemoteTab } from "#e2e/helpers/ssh-remote-p0";

const CASE_MARKER = "E2E_SSH_P0_TASK_LIFECYCLE";

describe(`${CASE_MARKER}: remove one SSH project entry and continue another`, () => {
  let provider: SSHLifecycleProvider | null = null;

  after(async () => {
    await provider?.tunnel.close().catch(() => undefined);
    provider = null;
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("SSH-P0-TASK-02 移除 A 入口后 B 继续发送，重新加入原项目 A 复用共享 Host", async function () {
    this.timeout(30 * 60_000);
    const prepared = await prepareSSHLifecycle(CASE_MARKER);
    provider = prepared.provider;
    const [workspaceA, workspaceB] = prepared.config.workspacePaths;

    const taskA = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config: prepared.config,
      label: "A",
      provider,
      workspacePath: workspaceA,
    });
    const taskB = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config: prepared.config,
      label: "B",
      provider,
      workspacePath: workspaceB,
    });
    const hostBeforeClose = await readHostProcesses();
    expect(hostBeforeClose).toEqual(prepared.initialHosts);

    const originalProject = $(`[data-project-workspace-identity="${taskA.identity}"]`);
    const projectId = await originalProject.getAttribute("data-project-id");
    const hostId = await originalProject.getAttribute("data-project-host");
    await removeRemoteProjectEntry(workspaceA, CASE_MARKER);
    await sendSSHFollowTurn(taskB, CASE_MARKER, taskA.firstPrompt);
    await readTaskRowInProject(taskB, CASE_MARKER);
    expect(await readHostProcesses()).toEqual(hostBeforeClose);

    // Removal deletes only the local membership, does not close the Source attachment, and does not delete the remote project/history.
    // The original project must be re-added; creating another project from the same directory would lose this case's task ownership verification.
    // The old helper opens the directory browser; the existing project entry is independent, and the list shows both the name and the roots.
    await $('[data-testid="project-section"]').moveTo();
    await $('[data-testid="virtual-project-add"]').click();
    await $('[data-testid="virtual-project-device"]').click();
    await $(`[role="option"][data-device-id=${JSON.stringify(hostId)}]`).click();
    await $('[data-testid="virtual-project-existing"]').click();
    const pick = $(
      `[data-testid="remote-project-pick"][data-project-id=${JSON.stringify(projectId)}]`,
    );
    await pick.waitForDisplayed({ timeout: 30_000, timeoutMsg: "远端列表未显示原项目 A" });
    await pick.click();
    await $('[data-testid="remote-project-back"]').waitForExist({ reverse: true });
    const restoredProject = $(`[data-project-id="${projectId}"]`);
    await restoredProject.waitForDisplayed();
    expect(await restoredProject.getAttribute("data-project-workspace-identity")).toBe(
      taskA.identity,
    );
    await readTaskRowInProject(taskA, CASE_MARKER);
    const reopened = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedPath: workspaceA,
      expectedIdentity: taskA.identity,
      requireActive: false,
    });
    const reopenedTaskA: SSHLifecycleTask = {
      ...taskA,
      remoteSessionId: reopened.remoteSessionId!,
    };
    expect(reopened.remoteSessionId).toBe(taskA.remoteSessionId);
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskB.identity,
      expectedPath: workspaceB,
      expectedRemoteSessionId: taskB.remoteSessionId,
      requireActive: false,
    });
    await readTaskRowInProject(reopenedTaskA, CASE_MARKER);
    await sendSSHFollowTurn(reopenedTaskA, CASE_MARKER, taskB.firstPrompt);
    expect(await readHostProcesses()).toEqual(hostBeforeClose);
  });
});
