import { mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseRemoteWorkspaceIdentity } from "@spark/shared";
import { TID_SSH_DIALOG, TID_SSH_ERROR } from "@spark/shared/test-ids";
import {
  countRemoteWorkspaceUnresponsiveFailures,
  readConnectRemoteFailures,
} from "#e2e/helpers/connect-remote-error-log";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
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
  clickLastEnabledSSHDialogButton,
  connectSSHWorkspace,
  fillSSHPasswordSettings,
  openSSHRemoteDialog,
  openSSHSourceDirectory,
  readSSHRuntimeConfig,
  selectSSHRemoteDirectory,
  waitForRemoteTab,
  waitForSSHDirectoryStep,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// Real SSH verification of ZCT-2113660144497782784 (local Docker runner): the remote read of the project directory hangs, and each hung call really occupies
// one libuv thread of Core (Node defaults to 4, and file calls cannot be canceled). Before the fix, after a hung project was retried a few times the thread pool filled up, and all
// file operations of the same device stopped returning: other projects could not be opened, the sidebar stayed "Connecting", and new tasks kept spinning. After the fix an unreturned call on the same path is reused,
// the home directory check returns as "inaccessible" after 30 seconds; other projects open as usual, and after the remote recovers the hung project can be reopened.
const MARKER = "E2E_REMOTE_WORKSPACE_FOLDER_THREAD_EXHAUSTION_SSH";
const HANG_DIR = "/home/dev/e2e-exhaust-hang";
const OK_DIR = "/home/dev/e2e-exhaust-ok";
const LATE_DIR = "/home/dev/e2e-exhaust-late";
const HANG_FLAG = "/home/dev/.e2e-exhaust-hang-on";
const HANG_FIFO = "/home/dev/.e2e-exhaust-hang.fifo";
const SEAM_SCRIPT = "/home/dev/.e2e-exhaust-seam.cjs";
const HUNG_ATTEMPTS = 4;
const DEADLINE_MS = 30_000;
const desktopRoot = process.cwd();
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ??
    ".e2e-artifacts/remote-workspace-folder-thread-exhaustion-ssh",
);

// While the marker file exists, Core's readdir on HANG_DIR/. (the admission probe) and stat on HANG_DIR (the home directory check) first call open() on a FIFO that has no
// writer: this really blocks one thread in the libuv thread pool, the same as when the remote waits for authorization or a network disk does not respond.
// On recovery the test opens the FIFO writer to release the suspended calls, and then runs the real file calls. It affects only the server-core process.
const SEAM = `if (/server-core\\.js$/.test(process.argv[1] || "")) {
  const fs = require("node:fs");
  const fsp = require("node:fs/promises");
  const flag = ${JSON.stringify(HANG_FLAG)};
  const fifo = ${JSON.stringify(HANG_FIFO)};
  const gate = (name, matches) => {
    const original = fsp[name];
    fsp[name] = function (path, ...rest) {
      if (matches(String(path)) && fs.existsSync(flag)) {
        return fsp.open(fifo, "r").then(async (handle) => {
          await handle.close();
          return original.call(this, path, ...rest);
        });
      }
      return original.call(this, path, ...rest);
    };
  };
  gate("readdir", (path) => path === ${JSON.stringify(`${HANG_DIR}/.`)});
  gate("stat", (path) => path === ${JSON.stringify(HANG_DIR)});
  require("node:module").syncBuiltinESMExports();
}
`;

/** Waits until this connection ends with "directory not responding": a new connection and a retry on an existing connection take different paths, so judge uniformly by the increase in failure count. */
async function waitForUnresponsiveFailure(before: number, label: string): Promise<void> {
  await browser.waitUntil(async () => (await countRemoteWorkspaceUnresponsiveFailures()) > before, {
    timeout: DEADLINE_MS + 45_000,
    interval: 500,
    timeoutMsg: `${MARKER}: ${label} 没有以目录无响应结束`,
  });
}

async function clickDialogRetry(): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute((errorTestId) => {
        const button = Array.from(
          document.querySelectorAll<HTMLButtonElement>(`[data-testid="${errorTestId}"] button`),
        ).find((item) => /^(重试|Retry)$/u.test(item.innerText.trim()) && !item.disabled);
        button?.click();
        return Boolean(button);
      }, TID_SSH_ERROR),
    { timeout: 30_000, timeoutMsg: `${MARKER}: 错误块里没有可用的重试按钮` },
  );
}

async function closeDialog(): Promise<void> {
  const dialog = $(`[data-testid="${TID_SSH_DIALOG}"]`);
  if (!(await dialog.isDisplayed())) return;
  await browser.keys("Escape");
  await dialog.waitForDisplayed({ reverse: true, timeout: 15_000 });
}

/** Add a project on the same device: when the wizard is collapsed, enter directory selection from the registered device. */
async function addProjectOnSameDevice(
  config: ReturnType<typeof readSSHRuntimeConfig>,
  workspacePath: string,
) {
  await openSSHRemoteDialog(MARKER);
  await fillSSHPasswordSettings(config);
  await clickLastEnabledSSHDialogButton(MARKER);
  if ((await waitForSSHDirectoryStep(MARKER)) === "closed")
    await openSSHSourceDirectory(config, MARKER);
  await selectSSHRemoteDirectory(workspacePath, MARKER);
  return waitForRemoteTab({ caseMarker: MARKER, expectedPath: workspacePath });
}

function projectRowSelector(identity: string): string {
  return `[data-project-workspace-identity=${JSON.stringify(identity)}]`;
}

async function readProjectRow(identity: string) {
  return browser.execute((selector) => {
    const row = document.querySelector<HTMLElement>(selector);
    return {
      exists: Boolean(row),
      primaryRootStatus: row?.dataset.primaryRootStatus ?? null,
      connectionState: row?.dataset.connectionState ?? null,
      statusLabel:
        row?.querySelector<HTMLElement>('[data-testid="project-status-label"]')?.innerText.trim() ??
        null,
      createTaskDisabled:
        row?.querySelector<HTMLButtonElement>('[data-testid="virtual-project-create-task"]')
          ?.disabled ?? null,
    };
  }, projectRowSelector(identity));
}

async function releaseHungCalls(container: string): Promise<void> {
  await execInRemoteContainer(container, ["rm", "-f", HANG_FLAG]);
  // Open the writer to release all calls blocked on the reader's open(); with no reader, the timeout ends this writer wait.
  await execInRemoteContainer(container, [
    "sh",
    "-c",
    `for i in $(seq 1 40); do timeout 0.2 sh -c ': > ${HANG_FIFO}' 2>/dev/null; done; true`,
  ]);
}

describe(`${MARKER}: 卡住的远端目录不能占满 Core 线程池`, () => {
  const facts: Record<string, unknown> = {};

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "workspace-folder-thread-exhaustion.json"),
      JSON.stringify(facts, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("卡住项目反复重试后，同设备其他项目照常打开，侧栏标为无法访问，恢复后可重新打开", async function () {
    this.timeout(25 * 60_000);
    const config = readSSHRuntimeConfig(MARKER);
    const container = readRemoteDockerContainer(MARKER);
    const appVersion = (
      JSON.parse(readFileSync(resolve(desktopRoot, "../../package.json"), "utf8")) as {
        version: string;
      }
    ).version;
    await prepareV4ConversationE2E({ skipProvider: true });
    await execInRemoteContainer(container, ["mkdir", "-p", HANG_DIR, OK_DIR]);
    await execInRemoteContainer(container, [
      "sh",
      "-c",
      `rm -f ${HANG_FIFO} && mkfifo ${HANG_FIFO}`,
    ]);
    await writeRemoteContainerFile(container, SEAM_SCRIPT, SEAM);
    await installAndStartRemoteDaemon(
      container,
      { user: "dev", home: "/home/dev" },
      { desktopRoot, appVersion, nodeOptions: `--require=${SEAM_SCRIPT}` },
    );

    // 1. Seam not enabled: create two projects on the same device; open the hung project last, keeping it as the current tab.
    const ok = await connectSSHWorkspace({ config, caseMarker: MARKER, workspacePath: OK_DIR });
    const hung = await addProjectOnSameDevice(config, HANG_DIR);
    const hungIdentity = hung.workspaceIdentity!;
    const okIdentity = ok.workspaceIdentity!;
    const sourceServerId = parseRemoteWorkspaceIdentity(hungIdentity)?.sourceServerId;
    if (!sourceServerId) throw new Error(`${MARKER}: 项目身份里没有 sourceServerId`);
    expect(parseRemoteWorkspaceIdentity(okIdentity)?.sourceServerId).toBe(sourceServerId);
    await disconnectRemoteSource(sourceServerId, MARKER, {
      workspaceIdentities: [hungIdentity, okIdentity],
    });

    // 2. After enabling the seam, repeatedly open the hung project: each time it reports no response after 30 seconds, and the device stays online.
    //    The 1st time connects from the project row; afterwards enter the original wizard retry from the banner of that project tab, consistent with a user clicking repeatedly.
    await execInRemoteContainer(container, ["touch", HANG_FLAG]);
    const attempts: number[] = [];
    for (let attempt = 1; attempt <= HUNG_ATTEMPTS; attempt++) {
      const before = await countRemoteWorkspaceUnresponsiveFailures();
      const startedAt = Date.now();
      if (attempt === 1) {
        await requestRemoteProjectConnection(hungIdentity, MARKER);
      } else {
        if (!(await $(`[data-testid="${TID_SSH_DIALOG}"]`).isDisplayed())) {
          // The banner belongs to the current tab (the hung project); "Reconnect" hands the failed project to the wizard, and the retry in the wizard reads that project directory.
          const banner = $('[data-testid="remote-conversation-banner"]');
          await banner.waitForDisplayed({ timeout: 30_000, timeoutMsg: `${MARKER}: 没有断线横幅` });
          await banner
            .$('.//button[normalize-space(.)="重新连接" or normalize-space(.)="Reconnect"]')
            .click();
          await $(`[data-testid="${TID_SSH_DIALOG}"]`).waitForDisplayed({ timeout: 30_000 });
        }
        await clickDialogRetry();
      }
      await waitForUnresponsiveFailure(before, `卡住项目第 ${attempt} 次连接`);
      attempts.push(Date.now() - startedAt);
    }
    // Each time it ends at the deadline per R8, rather than failing immediately or hanging forever.
    facts.hungAttemptElapsedMs = attempts;
    expect(attempts.every((elapsedMs) => elapsedMs >= DEADLINE_MS - 1_000)).toBe(true);
    await browser.saveScreenshot(resolve(artifactDir, "hung-attempts.png"));
    await closeDialog();

    // 3. Add a project on the same device: the directory picker reading the directory and the project admission both complete as usual.
    //    Before the fix: the thread pool was full of hung calls, reading the directory likewise no longer returned, and the new project could not be opened.
    await execInRemoteContainer(container, ["mkdir", "-p", LATE_DIR]);
    const lateFailuresBefore = (await readConnectRemoteFailures()).length;
    const lateUnresponsiveBefore = await countRemoteWorkspaceUnresponsiveFailures();
    try {
      const late = await addProjectOnSameDevice(config, LATE_DIR);
      facts.lateProject = {
        workspaceIdentity: late.workspaceIdentity,
        remoteSessionId: late.remoteSessionId,
      };
    } finally {
      facts.lateFailures = (await readConnectRemoteFailures()).slice(lateFailuresBefore);
      facts.lateUnresponsive =
        (await countRemoteWorkspaceUnresponsiveFailures()) - lateUnresponsiveBefore;
      await browser.saveScreenshot(resolve(artifactDir, "late-project.png"));
    }
    expect(facts.lateFailures).toEqual([]);
    expect(facts.lateUnresponsive).toBe(0);

    // 4. The sidebar is no longer stuck at "Connecting": the hung project is marked inaccessible with new disabled, and other projects are normally usable.
    let rows:
      | {
          hung: Awaited<ReturnType<typeof readProjectRow>>;
          ok: Awaited<ReturnType<typeof readProjectRow>>;
        }
      | undefined;
    try {
      await browser.waitUntil(
        async () => {
          rows = { hung: await readProjectRow(hungIdentity), ok: await readProjectRow(okIdentity) };
          return (
            rows.hung.primaryRootStatus === "unavailable" &&
            rows.hung.createTaskDisabled === true &&
            rows.ok.primaryRootStatus === "available" &&
            rows.ok.statusLabel === null
          );
        },
        { timeout: DEADLINE_MS + 45_000, interval: 1000 },
      );
    } finally {
      facts.sidebarRows = rows ?? null;
    }
    await browser.saveScreenshot(resolve(artifactDir, "sidebar-unavailable.png"));

    // 5. The remote recovers: release the suspended calls; when the user switches back to the window the sidebar re-reads (focus refresh), and the hung project becomes usable again,
    //    creating a task from the sidebar can enter that project (prepareSession rechecks the home directory, and the project admission completes).
    await releaseHungCalls(container);
    await browser.waitUntil(
      async () => {
        await browser.execute(() => window.dispatchEvent(new Event("focus")));
        return (await readProjectRow(hungIdentity)).primaryRootStatus === "available";
      },
      { timeout: 60_000, interval: 2000, timeoutMsg: `${MARKER}: 恢复后主目录仍不可用` },
    );
    await startDraftFromProject(HANG_DIR, { workspaceIdentity: hungIdentity });
    const restored = await waitForRemoteTab({
      caseMarker: MARKER,
      expectedIdentity: hungIdentity,
      expectedPath: HANG_DIR,
      timeoutMs: 120_000,
    });
    facts.hungRestored = { remoteSessionId: restored.remoteSessionId };
    expect(restored.remoteSessionId).toBeTruthy();
    await browser.saveScreenshot(resolve(artifactDir, "restored.png"));
  });
});
