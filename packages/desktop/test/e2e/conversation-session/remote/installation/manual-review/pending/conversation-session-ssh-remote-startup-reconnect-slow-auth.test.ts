import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  readSettings,
  seedSettings,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
} from "#e2e/helpers/remote-docker-target";
import {
  clickLastEnabledSSHDialogButton,
  fillSSHPasswordSettings,
  openRemoteConnectionSelection,
  readSSHRuntimeConfig,
  waitForSSHDirectoryStep,
} from "#e2e/helpers/ssh-remote-p0";
import { waitForRendererAfterColdRestart } from "#e2e/helpers/ssh-remote-lifecycle";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// Real SSH verification of the 3.16.2 ticket ZCT-2112827425880723456 (local Docker runner):
// The startup auto-reconnect has a 10-second budget per device; when SSH has received the banner but authentication has not finished, the timeout cancels, ssh2 does not emit error,
// the connection never ends, the device stays "Connecting", and later manual connections also wait on this attempt, so only restarting the App helps.
// Injection method: add a 50-second pam_exec delay at the very front of the remote sshd PAM authentication stack (the banner is sent as usual,
// password authentication gets slow but is still shorter than the 60-second handshake timeout), then cold start the App. Before the fix the device stayed "Connecting" until sshd ended
// PAM and disconnected on its own (about 50 seconds in the container; on the ticket site the connection never disconnected, for over 25 minutes).
const MARKER = "E2E_SSH_STARTUP_RECONNECT_SLOW_AUTH";
const SLOW_AUTH_LINE = "auth optional pam_exec.so quiet /bin/sleep 50";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/ssh-remote-startup-reconnect-slow-auth",
);

async function readCardStatus(sourceServerId: string): Promise<string | null> {
  return browser.execute(
    (id) =>
      document
        .querySelector(`[data-source-server-card="${id}"] [data-remote-connection-status]`)
        ?.getAttribute("data-remote-connection-status") ?? null,
    sourceServerId,
  );
}

/** Records device card state changes until the condition is met; on timeout carries the full timeline (timeoutMsg is evaluated before the wait). */
async function recordCardStatusUntil(
  sourceServerId: string,
  done: (status: string | null) => boolean,
  timeout: number,
  description: string,
): Promise<Array<{ atMs: number; status: string | null }>> {
  const startedAt = Date.now();
  const timeline: Array<{ atMs: number; status: string | null }> = [];
  try {
    await browser.waitUntil(
      async () => {
        const status = await readCardStatus(sourceServerId);
        if (timeline.length === 0 || timeline.at(-1)!.status !== status)
          timeline.push({ atMs: Date.now() - startedAt, status });
        return done(status);
      },
      { timeout, interval: 500 },
    );
  } catch {
    throw new Error(`${MARKER}: ${description}；状态时间线 ${JSON.stringify(timeline)}`);
  }
  return timeline;
}

async function openRemoteDevicesSettings(): Promise<void> {
  if (!(await $(`[data-testid="${TID_SETTINGS_PAGE}"]`).isDisplayed())) {
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 30_000 });
  }
  await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 30_000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "remoteDevices"), { timeout: 30_000 });
}

describe(`${MARKER}: 启动重连遇到慢认证`, () => {
  const facts: Record<string, unknown> = {};
  let container: string | undefined;

  after(async () => {
    if (container) {
      await execInRemoteContainer(
        container,
        ["sh", "-c", `sed -i '\\|${SLOW_AUTH_LINE}|d' /etc/pam.d/sshd`],
        { user: "0" },
      ).catch(() => undefined);
    }
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "ssh-remote-startup-reconnect-slow-auth.json"),
      JSON.stringify(facts, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("SRSA-01 启动超时后设备进入失败而非一直连接中；手动连接新建尝试并上线", async function () {
    this.timeout(15 * 60_000);
    const config = readSSHRuntimeConfig(MARKER);
    container = readRemoteDockerContainer(MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });

    // 1) Connect to the device normally, making it a startup reconnect candidate that was "online in the last 7 days".
    await openRemoteConnectionSelection();
    await fillSSHPasswordSettings(config);
    await clickLastEnabledSSHDialogButton(MARKER);
    await waitForSSHDirectoryStep(MARKER, undefined, { allowBoundaryAcknowledgement: true });
    const source = (await readSettings()).sourceServers?.[0];
    if (!source) throw new Error(`${MARKER}: 首次连接没有登记 Source`);
    const sourceServerId = source.sourceServerId;

    // 2) Make the remote password authentication slow (>10-second startup budget, <60-second handshake timeout), then cold start the App.
    await execInRemoteContainer(
      container,
      ["sh", "-c", `sed -i '1i ${SLOW_AUTH_LINE}' /etc/pam.d/sshd`],
      { user: "0" },
    );
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        await seedSettings({ remoteStartupAutoReconnectEnabled: true });
      },
    });
    const restartedAt = Date.now();
    await waitForRendererAfterColdRestart(MARKER);
    await openRemoteDevicesSettings();

    // 3) After the 10-second startup reconnect timeout, the device must quickly leave "Connecting": counted from the restart, the 10-second budget + cold start overhead,
    //    with a 25-second upper limit. Before the fix it stayed at connecting until sshd disconnected on its own.
    const timeline = await recordCardStatusUntil(
      sourceServerId,
      (status) => Boolean(status && status !== "connecting"),
      Math.max(1_000, restartedAt + 25_000 - Date.now()),
      "启动重连超时后设备仍是“连接中”",
    );
    facts.startupTimeline = timeline;
    expect(timeline.at(-1)!.status).toBe("failed");

    // 4) Connect manually after removing the delay: it must create a new attempt and come online, and must not wait on the old startup attempt.
    await execInRemoteContainer(
      container,
      ["sh", "-c", `sed -i '\\|${SLOW_AUTH_LINE}|d' /etc/pam.d/sshd`],
      { user: "0" },
    );
    const clicked = await browser.execute((id) => {
      const card = document.querySelector(`[data-source-server-card="${id}"]`);
      const button = Array.from(card?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
        (item) =>
          item.getClientRects().length > 0 &&
          !item.disabled &&
          ["重试", "连接", "重新连接"].includes(item.textContent?.trim() ?? ""),
      );
      button?.click();
      return button?.textContent?.trim() ?? null;
    }, sourceServerId);
    facts.manualAction = clicked;
    if (!clicked) throw new Error(`${MARKER}: 设备卡没有可用的连接入口`);
    const manualTimeline = await recordCardStatusUntil(
      sourceServerId,
      (status) => status === "online",
      90_000,
      "手动连接没有上线",
    );
    facts.manualTimeline = manualTimeline;
  });
});
