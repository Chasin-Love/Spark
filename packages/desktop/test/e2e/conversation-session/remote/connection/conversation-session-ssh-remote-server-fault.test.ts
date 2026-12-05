import { reconnectRemoteProject } from "#e2e/helpers/remote-project-actions";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  connectSSHWorkspaceAndSendFirstTurn,
  listRemoteSparkServerPids,
  prepareSSHLifecycle,
  readTaskRowInProject,
  sendSSHFollowTurn,
  stopOwnedSSHServer,
  waitForRemoteWorkspaceFaultSettled,
  type SSHLifecycleProvider,
  type SSHLifecycleTask,
} from "#e2e/helpers/ssh-remote-lifecycle";
import {
  readHostProcesses,
  readRemoteTabSnapshot,
  runSSHCommand,
  waitForRemoteTab,
} from "#e2e/helpers/ssh-remote-p0";

const CASE_MARKER = "E2E_SSH_P0_SERVER_FAULT";

describe(`${CASE_MARKER}: SSH zcode-server fault and grouped reconnect`, () => {
  let provider: SSHLifecycleProvider | null = null;

  after(async () => {
    await provider?.tunnel.close().catch(() => undefined);
    provider = null;
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("SSH-P0-LIFE-02 只终止本 case 新建的 zcode-server 后，重连 A 恢复 A/B", async function () {
    this.timeout(35 * 60_000);
    const prepared = await prepareSSHLifecycle(CASE_MARKER);
    provider = prepared.provider;
    const [workspaceA, workspaceB] = prepared.config.workspacePaths;
    const serverPidsBefore = await listRemoteSparkServerPids(prepared.config);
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
    const hostBeforeFault = await readHostProcesses();
    expect(await listRemoteSparkServerPids(prepared.config)).toEqual(
      expect.arrayContaining(serverPidsBefore),
    );

    // Record the sessionId of both tabs before fault injection: only by comparing with the value at timeout can we tell
    // "the product did not detect the remote server died" from "the product has already self-healed and reconnected (with a new session)".
    const sessionsBeforeFault = {
      A: (await readRemoteTabSnapshot(taskA.identity).catch(() => null))?.remoteSessionId ?? null,
      B: (await readRemoteTabSnapshot(taskB.identity).catch(() => null))?.remoteSessionId ?? null,
    };
    await stopOwnedSSHServer(prepared.config, serverPidsBefore, CASE_MARKER);
    const faultContext = async () => ({
      sessionsBeforeFault,
      remoteServerPids: await listRemoteSparkServerPids(prepared.config).catch(
        () => "probe-failed",
      ),
      remoteServerStatus:
        (
          await runSSHCommand(
            prepared.config,
            'cat "$HOME/.spark/server/run/status.json" 2>/dev/null | tr -d "\\n " | cut -c1-200',
          ).catch(() => null)
        )?.stdout.trim() ?? null,
    });
    const settledA = await waitForRemoteWorkspaceFaultSettled(
      taskA.identity,
      CASE_MARKER,
      sessionsBeforeFault.A,
      faultContext,
    );
    const settledB = await waitForRemoteWorkspaceFaultSettled(
      taskB.identity,
      CASE_MARKER,
      sessionsBeforeFault.B,
      faultContext,
    );

    // On the self-heal path the workspace is already online again and the sidebar has no "Reconnect" entry; manual reconnect applies only to the retained state.
    // Both paths must land on the same group of assertions below: the session must be new, the host process count unchanged, and the task can continue.
    const manuallyReconnected =
      settledA === "retained-disconnected" || settledB === "retained-disconnected";
    if (manuallyReconnected) {
      await reconnectRemoteProject(taskA.identity, CASE_MARKER);
    }
    const reconnectedA = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskA.identity,
      expectedPath: workspaceA,
      // "A is the active tab" is only a side effect of manual reconnect; on the self-heal path the active tab is still B, the last opened
      // (in the field activeWorkspaceIdentity points to workspace-b). This case's acceptance point is that both tabs
      // recover and the session is new, not who is in the foreground.
      requireActive: manuallyReconnected,
    });
    const reconnectedB = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskB.identity,
      expectedPath: workspaceB,
      requireActive: false,
    });
    expect(reconnectedA.remoteSessionId).not.toBe(taskA.remoteSessionId);
    expect(reconnectedB.remoteSessionId).not.toBe(taskB.remoteSessionId);
    expect(await readHostProcesses()).toEqual(hostBeforeFault);
    // After recovery it still stays in the remote project; below verify A/B by task identity, and do not wait for a local project that was never switched to.

    const resumedA: SSHLifecycleTask = {
      ...taskA,
      remoteSessionId: reconnectedA.remoteSessionId!,
    };
    const resumedB: SSHLifecycleTask = {
      ...taskB,
      remoteSessionId: reconnectedB.remoteSessionId!,
    };
    await readTaskRowInProject(resumedA, CASE_MARKER);
    await readTaskRowInProject(resumedB, CASE_MARKER);
    await sendSSHFollowTurn(resumedB, CASE_MARKER, taskA.firstPrompt);
    await sendSSHFollowTurn(resumedA, CASE_MARKER, taskB.firstPrompt);
    await readTaskRowInProject(resumedA, CASE_MARKER);
    await readTaskRowInProject(resumedB, CASE_MARKER);
  });
});
