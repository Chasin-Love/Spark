import { openWorkspaceDraftFromSidebar } from "#e2e/helpers/workspace-agent-warmup";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { disconnectRemoteSource } from "#e2e/helpers/remote-project-actions";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseRemoteWorkspaceIdentity } from "@spark/shared";
import { clearAppData, readSettings, seedSettings } from "#e2e/helpers/desktop-app";
import { waitForRendererAfterColdRestart } from "#e2e/helpers/ssh-remote-lifecycle";
import {
  connectSSHWorkspace,
  openSSHSourceDirectory,
  readHostProcesses,
  readSSHRuntimeConfig,
  selectSSHRemoteDirectory,
  waitForRemoteTab,
  waitForSSHDirectoryStep,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_RDUX_14_DEVICE_ONLINE_RESTORES_STALE_TABS";
const STALE_AGE_MS = 20 * 24 * 60 * 60_000;
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/rdux-14-device-online-restores-stale-tabs",
);

describe(`${CASE_MARKER}: 设备上线后挂回不再按工作区年龄过滤`, () => {
  const facts: Record<string, unknown> = {};

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "rdux-14.json"), JSON.stringify(facts, null, 2));
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  // The new version restores only the active B; set the age of the authoritative active field directly, and do not modify only the old compatibility projection.
  it("RDUX-14 活动目录早于 7 天仍自动恢复，其他项目按需打开", async function () {
    this.timeout(25 * 60_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    const [workspaceA, workspaceB] = config.workspacePaths;
    await prepareV4ConversationE2E({ skipProvider: true });

    const tabA = await connectSSHWorkspace({
      caseMarker: CASE_MARKER,
      config,
      workspacePath: workspaceA,
    });
    await openSSHSourceDirectory(config, CASE_MARKER);
    await waitForSSHDirectoryStep(CASE_MARKER);
    await selectSSHRemoteDirectory(workspaceB, CASE_MARKER);
    const tabB = await waitForRemoteTab({ caseMarker: CASE_MARKER, expectedPath: workspaceB });
    const sourceId = parseRemoteWorkspaceIdentity(tabA.workspaceIdentity!)?.sourceServerId ?? "";
    expect(sourceId).toBeTruthy();
    await disconnectRemoteSource(sourceId, CASE_MARKER, {
      workspaceIdentities: [tabA.workspaceIdentity!, tabB.workspaceIdentity!],
    });

    // Disconnect via the real UI, persist, then quit, and change B's lastOpenedAt to 20 days ago.
    // Neither Host nor Renderer restore should leave B disconnected because of workspace age.
    // The restart helper first reads the profile via CDP and flushes to disk, then ends the old process; it must not quit beforehand,
    // or the test bridge would be disconnected before the expired workspace is constructed. Seeding inside the exit barrier also avoids the Host overwriting the test settings.
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        const before = await readSettings();
        const lastWorkspaceSession = (before.lastWorkspaceSession ?? []).map((entry) =>
          entry.kind === "remote" && entry.workspacePath === workspaceB
            ? { ...entry, lastOpenedAt: Date.now() - STALE_AGE_MS }
            : entry,
        );
        expect(
          lastWorkspaceSession.some(
            (entry) =>
              entry.kind === "remote" &&
              entry.workspacePath === workspaceB &&
              entry.lastOpenedAt < Date.now() - 7 * 24 * 60 * 60_000,
          ),
        ).toBe(true);
        const active = before.lastActiveWorkspace;
        if (active?.kind !== "remote" || active.workspacePath !== workspaceB)
          throw new Error("缺少活动远程目录 B");
        const lastActiveWorkspace = { ...active, lastOpenedAt: Date.now() - STALE_AGE_MS };
        await seedSettings({ lastWorkspaceSession, lastActiveWorkspace });
        facts.activeSeeded = lastActiveWorkspace;
        facts.seeded = lastWorkspaceSession;
      },
    });
    await waitForRendererAfterColdRestart(CASE_MARKER);

    const restoredB = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: tabB.workspaceIdentity!,
      expectedPath: workspaceB,
      requireActive: false,
    });
    // B's automatic restore has completed, and A's later opening must not pass as automatic restore evidence.
    await openWorkspaceDraftFromSidebar(workspaceA);
    const restoredA = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: tabA.workspaceIdentity!,
      expectedPath: workspaceA,
      requireActive: false,
    });
    facts.restored = { restoredA, restoredB };
    expect(restoredA.remoteSessionId).not.toBe(tabA.remoteSessionId);
    expect(restoredB.remoteSessionId).not.toBe(tabB.remoteSessionId);
    expect(await readHostProcesses()).toHaveLength(1);
  });
});
