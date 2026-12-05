import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseRemoteWorkspaceIdentity } from "@spark/shared";
import { TID_SSH_DIALOG, TID_SSH_ERROR } from "@spark/shared/test-ids";
import { readConnectRemoteFailures } from "#e2e/helpers/connect-remote-error-log";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
  writeRemoteContainerFile,
} from "#e2e/helpers/remote-docker-target";
import {
  disconnectRemoteSource,
  requestRemoteProjectConnection,
} from "#e2e/helpers/remote-project-actions";
import { installAndStartRemoteDaemon } from "#e2e/helpers/remote-restart-stale-daemon";
import {
  connectSSHWorkspace,
  readSSHRuntimeConfig,
  waitForRemoteTab,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// Real SSH verification of the 3.16.2 remote regression R8 (#12) (local Docker runner): when the remote read of the project directory never returns,
// a connection with a directory must end after 30 seconds with "the remote read of the project directory did not respond", and the connection screen marks "Open project directory" as failed;
// after the remote recovers a retry can open the same project. The test seam affects only the admission call by which the remote Core reads that directory.
const MARKER = "E2E_REMOTE_WORKSPACE_FOLDER_UNRESPONSIVE_SSH";
const HANG_DIR = "/home/dev/e2e-hang-project";
const HANG_FLAG = "/home/dev/.e2e-hang-on";
const SEAM_SCRIPT = "/home/dev/.e2e-hang-readdir.cjs";
const DEADLINE_MS = 30_000;
const desktopRoot = process.cwd();
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/remote-workspace-folder-unresponsive-ssh",
);

// While the marker file exists, Core reading HANG_DIR/. (the probe path of Host admission) does not return; the directory browser reading
// HANG_DIR itself is unaffected. When the remote recovers the suspended system calls return with it: after the marker is deleted, the suspended read goes on to run the real read
// (an unreturned read on the same path is reused, see ZCT-2113660144497782784). Named exports of ESM built-in modules need
// syncBuiltinESMExports to see the replacement.
const SEAM = `if (/server-core\\.js$/.test(process.argv[1] || "")) {
  const fs = require("node:fs");
  const fsp = require("node:fs/promises");
  const original = fsp.readdir;
  fsp.readdir = function (path, ...rest) {
    if (String(path) === ${JSON.stringify(`${HANG_DIR}/.`)} && fs.existsSync(${JSON.stringify(HANG_FLAG)})) {
      return new Promise((resolve, reject) => {
        const timer = setInterval(() => {
          if (fs.existsSync(${JSON.stringify(HANG_FLAG)})) return;
          clearInterval(timer);
          original.call(this, path, ...rest).then(resolve, reject);
        }, 200);
      });
    }
    return original.call(this, path, ...rest);
  };
  require("node:module").syncBuiltinESMExports();
}
`;

async function readStages(): Promise<Array<{ text: string; failed: boolean; active: boolean }>> {
  return browser.execute(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="remote-connection-stages"] > li'),
    ).map((item) => ({
      text: item.innerText.trim(),
      failed: Boolean(item.querySelector(".text-destructive, .border-destructive")),
      active: item.classList.contains("bg-surface"),
    })),
  );
}

async function clickDialogRetry(): Promise<void> {
  const clicked = await browser.execute((errorTestId) => {
    const button = Array.from(
      document.querySelectorAll<HTMLButtonElement>(`[data-testid="${errorTestId}"] button`),
    ).find((item) => /^(重试|Retry)$/u.test(item.innerText.trim()) && !item.disabled);
    button?.click();
    return Boolean(button);
  }, TID_SSH_ERROR);
  if (!clicked) throw new Error(`${MARKER}: 错误块里没有可用的重试按钮`);
}

describe(`${MARKER}: 远端读取项目目录无响应`, () => {
  const facts: Record<string, unknown> = {};

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "workspace-folder-unresponsive.json"),
      JSON.stringify(facts, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("R8 目录无响应时 30 秒后在“打开项目目录”报错，恢复后重试可以打开", async function () {
    this.timeout(15 * 60_000);
    const config = readSSHRuntimeConfig(MARKER);
    const container = readRemoteDockerContainer(MARKER);
    const appVersion = (
      JSON.parse(readFileSync(resolve(desktopRoot, "../../package.json"), "utf8")) as {
        version: string;
      }
    ).version;
    await prepareV4ConversationE2E({ skipProvider: true });
    await execInRemoteContainer(container, ["mkdir", "-p", HANG_DIR]);
    await writeRemoteContainerFile(container, SEAM_SCRIPT, SEAM);
    await installAndStartRemoteDaemon(
      container,
      { user: "dev", home: "/home/dev" },
      { desktopRoot, appVersion, nodeOptions: `--require=${SEAM_SCRIPT}` },
    );

    // 1. Seam not enabled: create the project normally and open it.
    const tab = await connectSSHWorkspace({ config, caseMarker: MARKER, workspacePath: HANG_DIR });
    const identity = tab.workspaceIdentity!;
    const sourceServerId = parseRemoteWorkspaceIdentity(identity)?.sourceServerId;
    if (!sourceServerId) throw new Error(`${MARKER}: 项目身份里没有 sourceServerId`);
    await disconnectRemoteSource(sourceServerId, MARKER, { workspaceIdentities: [identity] });

    // 2. After enabling the seam, reconnect from the project row: the device comes online quickly, the connection with a directory fails after the deadline, and no longer hangs forever.
    //    The project row's data-connection-state is the device state; here the result of this connection request is what counts.
    await execInRemoteContainer(container, ["touch", HANG_FLAG]);
    const failuresBefore = (await readConnectRemoteFailures()).length;
    const reconnectStartedAt = Date.now();
    await requestRemoteProjectConnection(identity, MARKER);
    let reconnectFailure: Awaited<ReturnType<typeof readConnectRemoteFailures>>[number] | undefined;
    try {
      await browser.waitUntil(
        async () => {
          reconnectFailure = (await readConnectRemoteFailures()).slice(failuresBefore).at(-1);
          return Boolean(reconnectFailure);
        },
        { timeout: DEADLINE_MS + 45_000, interval: 500 },
      );
    } finally {
      facts.reconnectFailure = reconnectFailure ?? null;
      facts.reconnectElapsedMs = Date.now() - reconnectStartedAt;
    }
    expect(reconnectFailure?.code).toBe("remote-workspace-directory-unresponsive");
    expect(facts.reconnectElapsedMs as number).toBeGreaterThanOrEqual(DEADLINE_MS - 1_000);
    // The disconnect banner of the project tab gives the project-level reason (the project row's state is the device state, and the device is online at this point).
    const banner = $('[data-testid="remote-conversation-banner"]');
    await browser.waitUntil(
      async () =>
        (await banner.isDisplayed()) && (await banner.getText()).includes("远端读取项目目录"),
      { timeout: 30_000, timeoutMsg: `${MARKER}: 断线横幅没有显示目录无响应` },
    );
    facts.bannerText = await banner.getText();
    facts.bannerState = await banner.getAttribute("data-connection-state");
    expect(facts.bannerText).toContain("远端读取项目目录 30 秒没有响应");
    await browser.saveScreenshot(resolve(artifactDir, "banner-failed.png"));

    // 3. The banner's "Reconnect" hands the failed project to the wizard: the connection screen has the "Open project directory" step, and it has failed.
    await banner
      .$('.//button[normalize-space(.)="重新连接" or normalize-space(.)="Reconnect"]')
      .click();
    await $(`[data-testid="${TID_SSH_DIALOG}"]`).waitForDisplayed({ timeout: 30_000 });
    await $('[data-testid="remote-connection-stages"]').waitForDisplayed({ timeout: 30_000 });
    facts.handoffStages = await readStages();
    expect((facts.handoffStages as Array<{ text: string; failed: boolean }>).at(-1)).toMatchObject({
      failed: true,
    });
    expect((facts.handoffStages as Array<{ text: string }>).at(-1)?.text).toMatch(/打开项目目录/u);
    await browser.saveScreenshot(resolve(artifactDir, "handoff-failed.png"));

    // 4. When still hung, retry in the wizard: step 5 is first in progress, then after the deadline is marked failed and shows the specific reason.
    await clickDialogRetry();
    await browser.waitUntil(
      async () => {
        const stages = await readStages();
        return stages.length === 5 && stages[4]!.active && !stages[4]!.failed;
      },
      { timeout: 30_000, timeoutMsg: `${MARKER}: 重试后“打开项目目录”没有进入进行中` },
    );
    const wizardStartedAt = Date.now();
    facts.activeStages = await readStages();
    expect((facts.activeStages as Array<{ text: string }>)[4]?.text).toContain(HANG_DIR);
    await browser.saveScreenshot(resolve(artifactDir, "workspace-active.png"));
    const error = $(`[data-testid="${TID_SSH_DIALOG}"] [data-testid="${TID_SSH_ERROR}"]`);
    await error.waitForDisplayed({ timeout: DEADLINE_MS + 15_000 });
    facts.wizardElapsedMs = Date.now() - wizardStartedAt;
    facts.wizardError = await error.getText();
    facts.failedStages = await readStages();
    await browser.saveScreenshot(resolve(artifactDir, "workspace-failed.png"));
    expect(facts.wizardError).toContain("远端读取项目目录 30 秒没有响应");
    expect((facts.failedStages as Array<{ failed: boolean }>)[4]?.failed).toBe(true);

    // 5. Retry after the remote recovers: open the same project.
    await execInRemoteContainer(container, ["rm", "-f", HANG_FLAG]);
    await clickDialogRetry();
    const restored = await waitForRemoteTab({
      caseMarker: MARKER,
      expectedIdentity: identity,
      expectedPath: HANG_DIR,
      timeoutMs: 120_000,
    });
    facts.restored = { remoteSessionId: restored.remoteSessionId };
    expect(restored.remoteSessionId).toBeTruthy();
  });
});
