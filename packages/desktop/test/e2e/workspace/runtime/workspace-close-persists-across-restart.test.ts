import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  getE2EAppDataPaths,
  seedSettings,
  waitForDefaultWorkspaceReady,
} from "#e2e/helpers/desktop-app";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import {
  selectNativeProjectDirectories,
  openProjectMenuAction,
  projectSectionSelector,
  waitForProjectRow,
  waitForProjectRowGone,
} from "#e2e/helpers/project-sidebar";

describe("project removal persists across restart E2E", () => {
  const { homeDir } = getE2EAppDataPaths();
  const closedWorkspacePath = join(homeDir, "SparkProjectClosed");

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
    await rm(closedWorkspacePath, { recursive: true, force: true });
  });

  it("WCP01: 删除项目后，完整重启不会被旧 workspace 设置复活", async function () {
    this.timeout(240_000);
    await waitForDefaultWorkspaceReady(30_000);
    await mkdir(closedWorkspacePath, { recursive: true });
    await $('[data-testid="project-section"]').moveTo();
    await $('[data-testid="virtual-project-add"]').click();
    await $('[data-testid="virtual-project-name"]').setValue("SparkProjectClosed");
    await selectNativeProjectDirectories([closedWorkspacePath]);
    await $('[data-testid="virtual-project-save"]').click();
    await $('[data-testid="project-folder-trust-confirm"]').waitForDisplayed();
    await $('[data-testid="project-folder-trust-confirm"]').click();
    await waitForProjectRow(closedWorkspacePath);
    const projectId = await $(projectSectionSelector(closedWorkspacePath)).getAttribute(
      "data-project-id",
    );
    await openProjectMenuAction(closedWorkspacePath, "delete");
    await waitForProjectRowGone(closedWorkspacePath);

    const readDeletedProject = () => {
      const db = new DatabaseSync(join(homeDir, ".spark/v2/tasks-index.sqlite"), {
        readOnly: true,
      });
      try {
        return db
          .prepare("SELECT project_id, deleted_at FROM projects WHERE project_id=?")
          .get(projectId);
      } finally {
        db.close();
      }
    };
    expect(Number(readDeletedProject()?.deleted_at)).toBeGreaterThan(0);
    // Reason: project ownership is migrated once by Host; the old settings' directory snapshot must not regenerate deleted entries on restart.
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        await seedSettings({
          lastWorkspaceSession: [
            { kind: "local", workspacePath: DEFAULT_WORKSPACE },
            { kind: "local", workspacePath: closedWorkspacePath },
          ],
          lastActiveTabIndex: 0,
        });
      },
    });
    // Cold start may enter an unselected-project draft; the project list is the acceptance boundary for "not revived".
    await waitForProjectRow(DEFAULT_WORKSPACE);
    await waitForProjectRowGone(closedWorkspacePath);
    expect(Number(readDeletedProject()?.deleted_at)).toBeGreaterThan(0);
    // Refreshing triggers renderer recovery again, proving it is not merely the first frame failing to display.
    await browser.refresh();
    await waitForProjectRow(DEFAULT_WORKSPACE);
    await waitForProjectRowGone(closedWorkspacePath);
  });
});
