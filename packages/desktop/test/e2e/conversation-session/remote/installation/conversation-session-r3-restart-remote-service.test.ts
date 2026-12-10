import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseRemoteWorkspaceIdentity } from "@spark/shared";
import { TID_CONFIRM_DIALOG_CONFIRM, TID_SETTINGS_BACK_BUTTON } from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom } from "#e2e/helpers/desktop-app";
import { getToastMessages } from "#e2e/helpers/conversation-session-toast";
import {
  openRemoteDevicesSettings,
  waitForDeviceStatus,
} from "#e2e/helpers/remote-project-actions";
import {
  connectSSHWorkspaceAndSendFirstTurn,
  prepareSSHLifecycle,
  readRemoteCoreIdentity,
  readTaskRowInProject,
  sendSSHFollowTurn,
  type SSHLifecycleProvider,
  type SSHLifecycleTask,
} from "#e2e/helpers/ssh-remote-lifecycle";
import { readHostProcesses, runSSHCommand, waitForRemoteTab } from "#e2e/helpers/ssh-remote-p0";

const CASE_MARKER = "E2E_R3_RESTART_REMOTE_SERVICE";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-restart-remote-service",
);

/**
 * Record in the renderer every change of the device card status label: the "Connecting" during a restart lasts only a few seconds, and polling may miss it.
 * What is recorded is the status and copy visible on the DOM, and no internal state is read.
 */
async function startDeviceStatusRecorder(sourceId: string): Promise<void> {
  await browser.execute((id: string) => {
    const target = window as Window & {
      __rdlcStatuses?: string[];
      __rdlcObserver?: MutationObserver;
    };
    target.__rdlcObserver?.disconnect();
    const statuses: string[] = [];
    target.__rdlcStatuses = statuses;
    const record = () => {
      const tag = document.querySelector<HTMLElement>(
        `[data-source-server-card="${id}"] [data-remote-connection-status]`,
      );
      if (!tag) return;
      const entry = `${tag.getAttribute("data-remote-connection-status")}:${tag.innerText.trim()}`;
      if (statuses.at(-1) !== entry) statuses.push(entry);
    };
    record();
    target.__rdlcObserver = new MutationObserver(record);
    target.__rdlcObserver.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-remote-connection-status"],
    });
  }, sourceId);
}

async function stopDeviceStatusRecorder(): Promise<string[]> {
  return await browser.execute(() => {
    const target = window as Window & {
      __rdlcStatuses?: string[];
      __rdlcObserver?: MutationObserver;
    };
    target.__rdlcObserver?.disconnect();
    return target.__rdlcStatuses ?? [];
  });
}

function restartDialog() {
  return $('[role="dialog"][data-confirm-intent="source-server-restart"]');
}

describe(`${CASE_MARKER}: 设备卡重启远端服务`, () => {
  let provider: SSHLifecycleProvider | null = null;

  after(async () => {
    await provider?.tunnel.close().catch(() => undefined);
    provider = null;
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("R3A-BLD-11 从设备卡「更多」重启远端服务：Supervisor 与 Core 都换代，设备回到已连接，已打开会话可继续发送", async function () {
    this.timeout(30 * 60_000);
    const prepared = await prepareSSHLifecycle(CASE_MARKER);
    provider = prepared.provider;
    const { config } = prepared;
    const [workspaceA] = config.workspacePaths;
    const facts: Record<string, unknown> = {};

    const taskA: SSHLifecycleTask = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config,
      label: "A",
      provider,
      workspacePath: workspaceA,
    });
    const sourceId = parseRemoteWorkspaceIdentity(taskA.identity)?.sourceServerId;
    if (!sourceId) throw new Error(`${CASE_MARKER}: 首连缺少设备身份`);
    const core0 = await readRemoteCoreIdentity(config, CASE_MARKER);
    expect(core0.state).toBe("ready");
    facts.before = core0;

    await openRemoteDevicesSettings();
    await waitForDeviceStatus(sourceId, "online", CASE_MARKER);

    // 1. "Restart remote service" is not destructive before stopping; the confirm popup is a danger confirmation.
    await $(`[data-source-server-card="${sourceId}"] button[aria-label="更多"]`).click();
    const item = $('[role="menu"] [data-source-server-lifecycle-action="restart"]');
    await item.waitForDisplayed({
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 缺少重启远端服务`,
    });
    expect(await item.getAttribute("data-disabled")).toBeNull();
    expect(await item.getAttribute("data-variant")).not.toBe("destructive");
    const actions = await browser.execute(() =>
      Array.from(
        document.querySelectorAll('[role="menu"] [data-source-server-lifecycle-action]'),
        (element) => element.getAttribute("data-source-server-lifecycle-action"),
      ),
    );
    // RDRI-01 added a reinstall between restart and stop; keep the full order assertions, and do not treat the new entry as a regression.
    expect(actions).toEqual(["restart", "reinstall", "stop"]);
    await item.click();
    await restartDialog().waitForDisplayed({ timeout: 15_000 });

    // 2. Confirm restart: the device only goes through "Connecting", then returns to connected and shows a success notice.
    await startDeviceStatusRecorder(sourceId);
    await clickTestIdByDom(TID_CONFIRM_DIALOG_CONFIRM, { timeout: 15_000 });
    let toasts: string[] = [];
    await browser.waitUntil(
      async () => {
        toasts = await getToastMessages();
        return toasts.some(
          (message) =>
            message.includes("已重启") || message.includes("Restarted the remote service"),
        );
      },
      {
        timeout: 120_000,
        timeoutMsg: `${CASE_MARKER}: 没有重启成功提示；latest=${JSON.stringify(toasts)}`,
      },
    );
    await waitForDeviceStatus(sourceId, "online", CASE_MARKER, 30_000);
    const statuses = await stopDeviceStatusRecorder();
    facts.deviceStatuses = statuses;
    expect(statuses.some((entry) => entry.startsWith("connecting:"))).toBe(true);
    expect(statuses.some((entry) => /^(failed|offline):/u.test(entry))).toBe(false);
    // Restart shows only "Connecting": no "Updating" and no automatic retry count.
    expect(statuses.some((entry) => /更新中|Updating|\d+\/\d+/u.test(entry))).toBe(false);

    // 3. The remote Supervisor and Core are both new processes and still run detached; the Window Host count is unchanged.
    const core1 = await readRemoteCoreIdentity(config, CASE_MARKER);
    expect(core1.state).toBe("ready");
    expect(core1.pid).not.toBe(core0.pid);
    expect(core1.supervisorPid).not.toBe(core0.supervisorPid);
    const status1 = JSON.parse(
      (await runSSHCommand(config, 'cat "$HOME/.spark/server/run/status.json"')).stdout,
    ) as { serviceRegistered: boolean; crashBudget: { crashCount: number } };
    expect(status1.serviceRegistered).toBe(false);
    expect(status1.crashBudget.crashCount).toBe(0);
    facts.after = core1;
    expect(await readHostProcesses()).toEqual(prepared.initialHosts);

    // 4. The already open conversation reattaches to the new remote session and can keep sending.
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 15_000 });
    const reattached = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskA.identity,
      expectedPath: workspaceA,
      requireActive: false,
    });
    expect(reattached.remoteSessionId).not.toBe(taskA.remoteSessionId);
    facts.reattached = reattached;
    const resumed: SSHLifecycleTask = { ...taskA, remoteSessionId: reattached.remoteSessionId! };
    await readTaskRowInProject(resumed, CASE_MARKER);
    await sendSSHFollowTurn(resumed, CASE_MARKER);

    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "restart-remote-service.json"),
      JSON.stringify(facts, null, 2),
    );
  });
});
