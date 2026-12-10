import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { clearAppData, DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import { projectSectionSelector } from "#e2e/helpers/project-sidebar";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
} from "#e2e/helpers/remote-docker-target";
import {
  breakSessionDatabase,
  restoreSessionDatabase,
} from "#e2e/helpers/remote-session-database-fault";
import {
  connectSSHWorkspace,
  readRemoteTabSnapshot,
  readSSHRuntimeConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import { selectTaskOrganizeMode } from "#e2e/helpers/workspace-agent-warmup";

const MARKER = "E2E_REMOTE_PROJECT_READ_FAILED";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/remote-project-read-failed",
);
const FAILED_LABELS = ["连接失败", "Connection failed"];

/** Close the project tab: on reconnecting the device the project is no longer registered, leaving only the sidebar read as this one registration path. */
async function closeWorkspaceTab(workspaceIdentity: string): Promise<void> {
  await browser.execute((identity) => {
    const store = (
      window as Window & {
        __zcodeTabStoreE2E?: {
          getState(): {
            tabs: Array<{ id: string; workspaceIdentity?: string }>;
            closeTab(id: string, origin?: "user-close"): void;
          };
        };
      }
    ).__zcodeTabStoreE2E;
    const tab = store?.getState().tabs.find((item) => item.workspaceIdentity === identity);
    if (!store || !tab) throw new Error(`Missing remote workspace tab: ${identity}`);
    store.getState().closeTab(tab.id, "user-close");
  }, workspaceIdentity);
  await browser.waitUntil(
    async () => (await readRemoteTabSnapshot(workspaceIdentity)).workspaceIdentity === null,
    { timeout: 30_000, timeoutMsg: `${MARKER}: 远程项目 tab 没有关闭` },
  );
}

/** The sidebar read is triggered by events; window focus is the product's existing re-read entry, and no polling is added. */
async function refreshSidebarByFocus(): Promise<void> {
  await browser.execute(() => window.dispatchEvent(new Event("focus")));
}

describe(`${MARKER}: 设备在线但项目读取失败`, () => {
  let container: string | undefined;
  const facts: Record<string, unknown> = {};
  after(async () => {
    if (container) await restoreSessionDatabase(container);
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "read-failed.json"), JSON.stringify(facts, null, 2));
    await clearAppData();
  });

  it("RDUX-SIDEBAR-READ-FAILED / VPR07 读取失败显示连接失败与原因，已删项目不以缓存复现，恢复后回到在线", async function () {
    this.timeout(15 * 60_000);
    const config = readSSHRuntimeConfig(MARKER);
    container = readRemoteDockerContainer(MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });
    const kept = await connectSSHWorkspace({
      caseMarker: MARKER,
      config,
      workspacePath: config.workspacePaths[0],
    });
    const removed = await connectSSHWorkspace({
      caseMarker: MARKER,
      config,
      workspacePath: config.workspacePaths[1],
    });
    await selectTaskOrganizeMode(["项目", "Project"]);
    const localRow = $(`${projectSectionSelector(DEFAULT_WORKSPACE)}[data-project-host="local"]`);
    await localRow.waitForDisplayed({ timeout: 30_000 });
    const localProjectId = await localRow.getAttribute("data-project-id");
    facts.localProjectId = localProjectId;
    const keptRow = $(`[data-project-workspace-identity="${kept.workspaceIdentity}"]`);
    await keptRow.waitForDisplayed({ timeout: 30_000 });
    const removedRow = $(`[data-project-workspace-identity="${removed.workspaceIdentity}"]`);
    await removedRow.waitForDisplayed({ timeout: 30_000 });

    // VPR07: an online delete only soft-deletes the remote project and keeps the local entry, and the refresh writes the deleted state into the entry cache.
    await removedRow.$('[data-testid="virtual-project-row"]').click({ button: "right" });
    await $('[data-testid="virtual-project-delete"]').click();
    await removedRow.waitForExist({ reverse: true, timeout: 30_000 });

    // The remote identity registration is cached per physical connection (a13711c127), and a re-read on the same connection no longer opens the session library.
    // First close the project tab (reconnecting no longer registers the open project), then on the remote disconnect dev's SSH session,
    // so automatic recovery switches to another physical connection; only when the sidebar read registers again is the corrupt library really opened, while the device itself stays online.
    // A manual "Connect" registers once against the device directory and fails directly, so it cannot be used to produce "device online, project read failed".
    await closeWorkspaceTab(kept.workspaceIdentity!);
    await keptRow.waitForDisplayed({ timeout: 30_000 });
    await breakSessionDatabase(container);
    await execInRemoteContainer(container, ["pkill", "-f", "sshd: dev"], { user: "0" });
    const status = keptRow.$('[data-testid="project-status-label"]');
    // Before the fix the read failure was dropped, the device was online while the project was unresolved, and the row kept showing "Connecting".
    await browser.waitUntil(
      async () => {
        await refreshSidebarByFocus();
        return (await status.isExisting()) && FAILED_LABELS.includes(await status.getText());
      },
      {
        timeout: 120_000,
        interval: 2_000,
        timeoutMsg: `${MARKER}: 项目读取失败后没有显示连接失败`,
      },
    );
    facts.statusLabel = await status.getText();
    // The device connection itself is normal; the failure comes only from the project read, and is not written back to the device state.
    expect(await keptRow.getAttribute("data-connection-state")).toBe("online");
    expect(await localRow.isDisplayed()).toBe(true);
    expect(await localRow.getAttribute("data-project-id")).toBe(localProjectId);
    facts.localProjectVisibleDuringFailure = true;
    // Before the fix the fallback cache hard-coded a deleted project as not deleted, and on a read failure it would reappear as a failed row.
    expect(await removedRow.isExisting()).toBe(false);

    await keptRow.$('[data-testid="virtual-project-toggle"]').moveTo();
    const failure = $(
      '[data-testid="remote-identity-details"] [data-testid="remote-connection-failure"]',
    );
    await failure.waitForDisplayed({ timeout: 10_000 });
    facts.failureDetails = await failure.getText();
    expect(await failure.$('[data-testid="remote-connection-copy-error"]').isDisplayed()).toBe(
      true,
    );
    // The spec requires the original text to be obtained by copy, so a failure must not be misjudged because the details show only the error category.
    // Replace the old clipboard value first, to avoid a false pass because the last test already copied the same error; read the real system clipboard.
    const previousClipboard = await browser.electron.execute((electron) =>
      electron.clipboard.readText(),
    );
    try {
      await browser.electron.execute(
        (electron, text) => electron.clipboard.writeText(text),
        MARKER,
      );
      await failure.$('[data-testid="remote-connection-copy-error"]').click();
      await browser.waitUntil(
        async () =>
          (await browser.electron.execute((electron) => electron.clipboard.readText())).includes(
            "file is not a database",
          ),
        { timeout: 10_000, timeoutMsg: `${MARKER}: 系统剪贴板没有本次数据库读取错误` },
      );
      facts.copiedError = await browser.electron.execute((electron) =>
        electron.clipboard.readText(),
      );
      expect(facts.copiedError).toContain("file is not a database");
    } finally {
      await browser.electron.execute(
        (electron, text) => electron.clipboard.writeText(text),
        previousClipboard,
      );
    }
    await mkdir(artifactDir, { recursive: true });
    await browser.saveScreenshot(resolve(artifactDir, "read-failed-details.png"));
    const outside = await browser.execute(() => ({ x: innerWidth - 24, y: 24 }));
    await browser.action("pointer").move(outside).perform();
    await $('[data-testid="remote-identity-details"]').waitForDisplayed({ reverse: true });

    await restoreSessionDatabase(container);
    await refreshSidebarByFocus();
    await status.waitForExist({
      reverse: true,
      timeout: 60_000,
      timeoutMsg: `${MARKER}: 恢复后项目行没有回到在线`,
    });
    expect(await localRow.isDisplayed()).toBe(true);
    expect(await localRow.getAttribute("data-project-id")).toBe(localProjectId);
    facts.localProjectVisibleAfterRecovery = true;
    expect(await removedRow.isExisting()).toBe(false);
    await browser.saveScreenshot(resolve(artifactDir, "read-failed-recovered.png"));
  });
});
