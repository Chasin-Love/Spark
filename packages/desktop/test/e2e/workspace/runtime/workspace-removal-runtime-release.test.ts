import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clearAppData, getE2EAppDataPaths, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";
import { openProjectMenuAction, waitForProjectRowGone } from "#e2e/helpers/project-sidebar";
import { getPassiveAgentStartupWorkspacePaths } from "#e2e/helpers/passive-agent-startup-fixture";
import {
  openWorkspaceDraftFromSidebar,
  waitForRestoredProjects,
} from "#e2e/helpers/workspace-agent-warmup";
import { selectUpstreamModel, selectUpstreamThoughtLevel } from "#e2e/helpers/upstream-provider";
import {
  getV4PaneSnapshot,
  sendV4Prompt,
  waitForV4ComposerText,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";
import {
  collectProcessTreeByRootPids,
  listSystemProcesses,
} from "#e2e/helpers/e2e-process-cleanup";

const MARKER = "E2E_WORKSPACE_REMOVAL_RUNTIME_RELEASE";
const REPLY = "WRL_HISTORY_PRESERVED";

describe("项目软删除与应用退出 E2E", () => {
  after(async () => {
    await clearAppData();
  });

  it("WRL01: 删除项目保留会话，退出后释放进程树和目录占用", async function () {
    this.timeout(150000);
    const { homeDir } = getE2EAppDataPaths();
    const workspacePaths = getPassiveAgentStartupWorkspacePaths(homeDir, 2);
    const removable = workspacePaths[0];
    const active = workspacePaths[1];
    if (!removable || !active) throw new Error("WRL01: 缺少 workspace fixture");
    await writeFile(join(removable, "wrl-lock-probe.txt"), "runtime release probe", "utf8");
    await waitForWorkspaceApp(active, 30000);
    await waitForRestoredProjects(workspacePaths, 30000);
    await openWorkspaceDraftFromSidebar(removable);
    // This case uses two dedicated directories; it must not call the shared preparation entry that force-waits for the default SparkProject.
    await selectUpstreamModel();
    await selectUpstreamThoughtLevel();
    await sendV4Prompt(`${MARKER}: reply exactly ${REPLY}`);
    await waitForV4ComposerText("", "WRL01 首发未接受");
    await waitForV4AssistantMessageContaining(REPLY);
    await waitForV4ConversationState((state) => state.state === "idle", "WRL01 历史未完成");
    const taskId = (await getV4PaneSnapshot()).sessionId;
    if (!taskId || taskId === "draft") throw new Error("WRL01: 未创建真实会话");

    // Deletion currently only soft-deletes the project container; the old case immediately demanded zero Agents, conflating container and session lifecycles.
    await openProjectMenuAction(removable, "delete", { timeout: 30000 });
    await waitForProjectRowGone(removable, { timeout: 30000 });
    // Deleting a project with completed tasks needs no confirmation; the currently open session content must stay readable.
    await waitForV4AssistantMessageContaining(REPLY);
    expect((await getV4PaneSnapshot()).sessionId).toBe(taskId);

    const mainPid = await browser.electron.execute(() => process.pid);
    const treePids = collectProcessTreeByRootPids(await listSystemProcesses(), [mainPid]).map(
      (item) => item.pid,
    );
    expect(treePids).toContain(mainPid);
    await browser.electron.execute((electron) => electron.app.quit());
    // Runtime evidence: Main has exited yet lingers as Z/<defunct> until the ChromeDriver DELETE session reaps it.
    // kill(pid, 0) treats a zombie as alive; it holds no directory handles, so wait on real process state instead of force-killing to green.
    await browser.waitUntil(
      async () => {
        const remaining = (await listSystemProcesses()).filter(
          (item) => treePids.includes(item.pid) && !item.command.endsWith("<defunct>"),
        );
        return remaining.length === 0;
      },
      { timeout: 15000, interval: 100, timeoutMsg: "WRL01: 应用退出后仍有活跃进程" },
    );
    if (process.platform !== "win32") {
      const state = await promisify(execFile)("ps", [
        "-p",
        treePids.join(","),
        "-o",
        "pid=,ppid=,stat=,command=",
      ]).then(
        (result) => result.stdout,
        () => "所有跟踪进程已被回收",
      );
      await writeFile(join(process.env.SPARK_E2E_ARTIFACT_DIR!, "quit-process-state.txt"), state);
    }
    const renamed = `${removable}-renamed`;
    // Operate only once after the process-exit barrier; rename-retrying to mask unreleased resources is forbidden.
    await rename(removable, renamed);
    await rm(renamed, { recursive: true });
  });
});
