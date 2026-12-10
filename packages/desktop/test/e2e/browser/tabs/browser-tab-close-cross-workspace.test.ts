import { dirname } from "node:path";
import { PlatformChannels } from "@spark/shared";
import type { BrowserViewCloseTabNotification } from "@spark/shared";
import { DEFAULT_WORKSPACE, clearAppData, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";
import {
  SMALL_AGENT_WARMUP_SCENARIO,
  getPassiveAgentStartupWorkspacePaths,
} from "#e2e/helpers/passive-agent-startup-fixture";
import {
  openWorkspaceDraftFromSidebar,
  waitForActiveWorkspacePath,
  waitForRestoredProjects,
} from "#e2e/helpers/workspace-agent-warmup";
import {
  openFirstBrowserTab,
  readBrowserTabIds,
  waitForTabCount,
} from "#e2e/helpers/browser-side-pane";

/**
 * This spec guards the end-to-end scenario matching the fix's promise: when main closes a logical tab the user has already switched to another workspace,
 * and the notification must carry the original workspace's scope, so the renderer can write it into that workspace's persisted memory,
 * and when the user switches back no ghost tab is seen.
 *
 * Coverage boundary (drawn deliberately, to avoid over-claiming):
 * - Covers the renderer-side notification routing, the real workspace switch timing, side pane memory persistence, and IPC delivery;
 * - Does not cover the step where main assembles the payload from tab.owner - the notification is injected directly by the test here.
 *   The unit tests for field assembly and tab.owner have been retired; these two independent assertions remain a coverage gap, and cannot be counted in this E2E.
 */
describe("Browser tab 跨 workspace 关闭通知 E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("BTC02: 用户切到别的 workspace 时收到关闭通知，切回后不残留幽灵 tab", async function () {
    this.timeout(300_000);

    const workspacePaths = getPassiveAgentStartupWorkspacePaths(
      dirname(DEFAULT_WORKSPACE),
      SMALL_AGENT_WARMUP_SCENARIO.workspaceCount,
    );
    // The one active at startup is treated as workspace A, saving one switch; the remaining one is treated as workspace B.
    const workspaceA = workspacePaths[SMALL_AGENT_WARMUP_SCENARIO.activeWorkspaceIndex];
    const workspaceB = workspacePaths.find((path) => path !== workspaceA);
    if (!workspaceA || !workspaceB) throw new Error("跨 workspace 用例需要两个 workspace fixture");

    await waitForWorkspaceApp(workspaceA, 30_000);
    await waitForActiveWorkspacePath(workspaceA);
    await waitForRestoredProjects(workspacePaths);

    await openFirstBrowserTab();
    const [tabIdA] = await readBrowserTabIds();
    if (!tabIdA) throw new Error("workspace A 没有成功打开 Browser tab");

    // First do a dry run of "switch away and back": confirm A's tab is restored with the memory.
    // Without this step, the final "tab count 0 after switching back to A" might be only because A's panel was never restored, and the assertion would be a false green.
    await openWorkspaceDraftFromSidebar(workspaceB);
    await waitForTabCount(0);
    await openWorkspaceDraftFromSidebar(workspaceA);
    await waitForTabCount(1);
    expect(await readBrowserTabIds()).toEqual([tabIdA]);

    // Go back to B and also open a tab in B, to verify that A's notification does not affect B.
    await openWorkspaceDraftFromSidebar(workspaceB);
    await waitForTabCount(0);
    await openFirstBrowserTab();
    const [tabIdB] = await readBrowserTabIds();
    if (!tabIdB) throw new Error("workspace B 没有成功打开 Browser tab");
    expect(tabIdB).not.toEqual(tabIdA);

    // Routing must split by workspaceKey, not delete globally by tabId: a notification whose scope points to A should only go and edit A's
    // memory, and even if its tabId happens to be the one B is currently showing, B's tab must not disappear.
    await sendCloseTabNotification({ tabId: tabIdB, workspaceKey: workspaceA });
    await expectTabIdsStable([tabIdB]);

    // Real failure path: the Agent closes A's tab at this moment. The old implementation's notification carried no scope, and the renderer could only look in the currently active
    // workspace (B at this moment), and silently discarded it when not found, so the tab in A's memory became a ghost that cannot be closed.
    // Here workspaceKey uses the workspace absolute path directly - a local workspace has no workspaceIdentity,
    // and main simply echoes back as is the key the renderer reported on attach, so it equals the renderer's memory key.
    // This assertion also locks down the contract of "the shape of a local workspace's workspaceKey".
    await sendCloseTabNotification({ tabId: tabIdA, workspaceKey: workspaceA });
    await expectTabIdsStable([tabIdB]);

    await openWorkspaceDraftFromSidebar(workspaceA);
    await waitForTabCount(0);
  });
});

async function sendCloseTabNotification(
  notification: BrowserViewCloseTabNotification,
): Promise<void> {
  const deliveredCount = (await browser.electron.execute(
    (electron, channel, payload) => {
      const windows = electron.BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed());
      for (const win of windows) win.webContents.send(channel as string, payload);
      return windows.length;
    },
    PlatformChannels.BrowserViewCloseTab,
    notification,
  )) as unknown as number;
  if (!deliveredCount) throw new Error("主进程没有可投递关闭通知的窗口");
}

/** The notification is one-way IPC with no receipt to wait for; after giving ample processing time, confirm the tab list was not touched. */
async function expectTabIdsStable(expectedTabIds: string[]): Promise<void> {
  await browser.pause(1000);
  expect(await readBrowserTabIds()).toEqual(expectedTabIds);
}
