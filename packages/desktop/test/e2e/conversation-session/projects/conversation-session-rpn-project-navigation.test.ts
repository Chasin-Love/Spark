import { DatabaseSync } from "node:sqlite";
import { createRemoteProjectService } from "@spark/services/node";
import { requestRemoteProjectConnection } from "#e2e/helpers/remote-project-actions";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { appSettingsSchema } from "@spark/shared";
import {
  TID_PROJECT_SECTION,
  TID_CONVERSATION_SECTION,
  TID_SSH_DIALOG,
  TID_SSH_PASSWORD_INPUT,
  TID_SSH_ERROR,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  getE2EAppDataPaths,
  readSettings,
  seedSettings,
} from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import { waitForRendererAfterColdRestart } from "#e2e/helpers/ssh-remote-lifecycle";
import { openSSHRemoteDialog, readRemoteTabSnapshot } from "#e2e/helpers/ssh-remote-p0";
import { selectTaskOrganizeMode } from "#e2e/helpers/workspace-agent-warmup";

const CASE_MARKER = "E2E_RPN_PROJECT_NAVIGATION";
const SOURCE_A = "25db8db2-d27b-40de-a23e-697b3c127234";
const SOURCE_B = "f6a0d063-3c52-4ce2-abf1-cb456d87f542";
const PROJECT_PATH = "/srv/project";
const CHAT_PATH = "/home/e2e/.spark/workspace/default";
const IDENTITY_A = `remote:server:${SOURCE_A}:${PROJECT_PATH}`;
const IDENTITY_B = `remote:server:${SOURCE_B}:${PROJECT_PATH}`;
const CHAT_IDENTITY = `remote:server:${SOURCE_A}:${CHAT_PATH}`;

async function dialogButton(
  labels: readonly string[],
  partial = false,
): Promise<WebdriverIO.Element> {
  const dialog = $(`[data-testid="${TID_SSH_DIALOG}"]`);
  let matched: WebdriverIO.Element | undefined;
  // When the advanced area is expanded the button mounts first while the text is still clipped by the animation; wait for the actual visible copy, and this frame must not be taken as a missing option.
  await browser.waitUntil(
    async () => {
      for (const button of await dialog.$$("button")) {
        const text = (await button.getText()).trim();
        if (
          (await button.isDisplayed()) &&
          labels.some((label) => (partial ? text.includes(label) : text === label))
        ) {
          matched = button;
          return true;
        }
      }
      return false;
    },
    { timeout: 10_000, timeoutMsg: `${CASE_MARKER}: 没有找到向导按钮 ${labels.join(" / ")}` },
  );
  return matched!;
}

async function completeInitialOnboarding() {
  const page = $('[data-testid="onboarding-page"]');
  await page.waitForDisplayed({ timeout: 30_000 });
  // After first-time career onboarding was merged, the isolated profile has no completion record; first go through the real save chain, so the later cold reload can verify project restore.
  await page.$("footer > div > button").click();
  const codingMode = page.$('.//button[.//span[text()="编程模式" or text()="Coding mode"]]');
  await codingMode.waitForDisplayed();
  await codingMode.click();
  await page.$("footer > div > button").click();
  await browser.waitUntil(
    async () =>
      ["开始使用", "Get started"].includes(await page.$("footer > div > button").getText()),
    { timeout: 10_000, timeoutMsg: `${CASE_MARKER}: 引导未进入偏好页` },
  );
  // Choosing "Skip" on the preferences page still persists the completion record, and turns off proactive recommendations and memory unrelated to navigation.
  await page.$("footer > button").click();
  await page.waitForDisplayed({ reverse: true, timeout: 10_000 });
}

// Verify only the navigation contract, send no prompt and connect no real remote; the local closed port is used to isolate the manual failure entry.
describe(`${CASE_MARKER}: 项目平铺与远程无项目入口停用`, () => {
  afterEach(async () => {
    const artifactDir = resolve(
      process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/rpn-project-navigation",
    );
    await mkdir(artifactDir, { recursive: true });
    await browser.saveScreenshot(resolve(artifactDir, "rpn-final.png"));
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("RPN-01/02/04/09/10/14 keeps offline projects visible and distinct without restoring remote conversations", async function () {
    this.timeout(180_000);
    await completeInitialOnboarding();
    await prepareV4ConversationE2E({ skipProvider: true });
    const before = await readSettings();
    const sources = [SOURCE_A, SOURCE_B];
    const names = ["alpha-device", "beta-device"];
    const profiles = sources.map((sourceServerId, index) => ({
      profileId: ["294224b4-a6ad-4424-97ad-37f58c833e0f", "2abca774-d38f-44ca-95bf-cc659ab1183b"][
        index
      ]!,
      sourceServerId,
      displayName: names[index]!,
      transport: "ssh" as const,
      lifecycleState: "active" as const,
      createdAt: 1,
      target: {
        kind: "ssh" as const,
        host: "127.0.0.1",
        port: index + 1,
        username: "e2e",
        assetInstallMode: "remote-download" as const,
      },
    }));
    const entries = profiles.map((profile, index) => ({
      kind: "remote" as const,
      workspacePath: PROJECT_PATH,
      workspaceIdentity: index === 0 ? IDENTITY_A : IDENTITY_B,
      workspacePurpose: "project" as const,
      target: profile.target,
      lastOpenedAt: 1,
      lastConnectionStatus: "failed" as const,
    }));
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      // The old Host's tab persistence would overwrite the direct seed; write after the exit barrier, to ensure the new process reads the full project list.
      afterElectronProcessExit: async () => {
        await seedSettings(
          appSettingsSchema.parse({
            ...before,
            remoteStartupAutoReconnectEnabled: false,
            sourceServerDirectoryMigrationVersion: 1,
            sourceServers: sources.map((sourceServerId, index) => ({
              sourceServerId,
              displayName: names[index]!,
              installState: "installed" as const,
              preferredProfileId: profiles[index]!.profileId,
              declaredWorkspaces: [],
            })),
            connectionProfiles: profiles,
            sourceServerWorkspaceHistory: entries.map((entry, index) => ({
              workspacePath: entry.workspacePath,
              workspaceIdentity: entry.workspaceIdentity,
              sourceServerId: sources[index]!,
              profileId: profiles[index]!.profileId,
              lastOpenedAt: 1,
            })),
            remoteConversationWorkspaceBySourceServerId: {
              [SOURCE_A]: { workspacePath: CHAT_PATH, lastResolvedAt: 1 },
            },
            lastWorkspaceSession: [
              ...(before.lastWorkspaceSession ?? []).filter((entry) => entry.kind === "local"),
              ...entries,
              {
                ...entries[0]!,
                workspaceIdentity: CHAT_IDENTITY,
                workspacePath: CHAT_PATH,
                workspacePurpose: "conversation",
              },
            ],
          }),
        );
        // The project entry authority has moved to SQLite; writing only the old tab/history does not create membership.
        // node:sqlite provides only synchronous connections, and at this point the old App has exited, so there is no concurrent write to the database with the Host.
        const db = new DatabaseSync(join(getE2EAppDataPaths().appDataDir, "tasks-index.sqlite"));
        try {
          const projects = createRemoteProjectService({ database: async () => db });
          for (const [index, profile] of profiles.entries()) {
            const host = await projects.saveHost({
              id: `remote:server:${profile.sourceServerId}`,
              target: profile.target,
            });
            await projects.addEntry({
              hostId: host.id,
              expectedMembershipId: host.membershipId,
              project: {
                projectId: `rpn-project-${index}`,
                name: "project",
                roots: [{ rootPath: PROJECT_PATH, isPrimary: true, position: 0 }],
              },
            });
          }
        } finally {
          db.close();
        }
      },
    });
    await waitForRendererAfterColdRestart(CASE_MARKER);
    await selectTaskOrganizeMode(["项目", "Project"]);
    await browser.waitUntil(
      async () => (await $$("[data-project-workspace-identity]").length) === 2,
      {
        timeout: 30_000,
        timeoutMsg: `${CASE_MARKER}: 离线项目应直接展示为两条独立项目行`,
      },
    );
    expect(await $$("[data-source-group-key]")).toHaveLength(0);
    expect(await $$(`[data-testid="${TID_PROJECT_SECTION}"]`)).toHaveLength(1);
    expect(await $$(`[data-testid="${TID_CONVERSATION_SECTION}"]`)).toHaveLength(1);
    expect((await readRemoteTabSnapshot(CHAT_IDENTITY)).workspacePath).toBeNull();
    // Group is retired; switching the current timeline/project view must not implicitly connect or lose offline membership.
    // The Radix menu depends on pointerdown; a DOM click does not open the menu, and so cannot be used to misreport the timeline entry as gone.
    // When the menu of the previous view selection is still exiting, a trigger click is swallowed; wait for the menu to unmount first.
    await $('[role="menu"]').waitForExist({ reverse: true, timeout: 10_000 });
    await $('[data-testid="sidebar-view-menu"]').click();
    await $('[data-testid="sidebar-view-timeline"]').waitForDisplayed();
    await $('[data-testid="sidebar-view-timeline"]').click();
    // Wait for the timeline menu to exit first, and then start the next selection, to avoid the close animation swallowing the immediately following trigger click.
    await $('[role="menu"]').waitForExist({ reverse: true, timeout: 10_000 });
    expect((await readRemoteTabSnapshot(IDENTITY_A)).remoteSessionId).toBeNull();
    expect((await readRemoteTabSnapshot(IDENTITY_B)).remoteSessionId).toBeNull();
    await selectTaskOrganizeMode(["项目", "Project"]);
    expect(await $$("[data-project-workspace-identity]")).toHaveLength(2);
    for (const identity of [IDENTITY_A, IDENTITY_B]) {
      const row = $(`[data-project-workspace-identity="${identity}"]`);
      expect(await row.getAttribute("data-connection-state")).toBe("offline");
      // The device's full name has moved to the hover details, and the in-row label no longer carries a title; judge whether the device is distinguishable by the visible text.
      expect(await row.$('[data-testid="project-device"]').getText()).toBe(
        identity === IDENTITY_A ? "alpha-device" : "beta-device",
      );
      await row.moveTo();
      await row.$('[data-testid="virtual-project-menu"]').click();
      await $('[data-testid="virtual-project-connect"]').waitForDisplayed();
      // RPN-17: an offline remote project can also enter device settings from the menu.
      await $('[data-testid="virtual-project-device-settings"]').waitForDisplayed();
      expect(await row.$('[data-testid="virtual-project-create-task"]').isExisting()).toBe(false);
      // After hovering 300ms the identity details overlay the menu; Escape closes by layer, closing the details first and then the menu.
      await browser.waitUntil(
        async () => {
          await browser.keys("Escape");
          return !(await $('[role="menu"]').isDisplayed());
        },
        { timeout: 5_000, interval: 300, timeoutMsg: `${CASE_MARKER}: Escape 未关闭项目菜单` },
      );
    }
    expect((await readRemoteTabSnapshot(IDENTITY_A)).remoteSessionId).toBeNull();
    expect((await readRemoteTabSnapshot(IDENTITY_B)).remoteSessionId).toBeNull();
    // Data retention is judged by the canonical history mapping, and whether the UI open-set is kept must not be mistaken for a task file being deleted.
    expect(
      (await readSettings()).remoteConversationWorkspaceBySourceServerId?.[SOURCE_A]?.workspacePath,
    ).toBe(CHAT_PATH);
    const artifactDir = resolve(
      process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/rpn-project-navigation",
    );
    await mkdir(artifactDir, { recursive: true });
    await browser.saveScreenshot(resolve(artifactDir, "rpn-project-sidebar.png"));
    // The project title only expands history; the connection must be initiated from the project menu, and then verify the existing failure handoff and credential isolation.
    await requestRemoteProjectConnection(IDENTITY_A, CASE_MARKER);
    await $(`[data-testid="${TID_SSH_DIALOG}"]`).waitForDisplayed({ timeout: 20_000 });
    expect((await readRemoteTabSnapshot(CHAT_IDENTITY)).workspacePath).toBeNull();

    // RPN-06/08: the real form must isolate device credentials and keep the existing route download method; no network connection is initiated.
    await $(`[data-testid="${TID_SSH_ERROR}"]`).waitForDisplayed({ timeout: 10_000 });
    await (await dialogButton(["返回配置", "Back to configuration"])).click();
    const password = $(`[data-testid="${TID_SSH_PASSWORD_INPUT}"]`);
    await password.waitForDisplayed();
    await password.setValue("E2E_RPN_SECRET_FOR_DEVICE_A");
    await (await dialogButton(["关闭", "Close"])).click();
    await $(`[data-testid="${TID_SSH_DIALOG}"]`).waitForDisplayed({ reverse: true });
    await requestRemoteProjectConnection(IDENTITY_B, CASE_MARKER);
    await $(`[data-testid="${TID_SSH_ERROR}"]`).waitForDisplayed({ timeout: 10_000 });
    await (await dialogButton(["返回配置", "Back to configuration"])).click();
    await password.waitForDisplayed();
    expect(await password.getValue()).toBe("");
    await (await dialogButton(["高级选项", "Advanced options"])).click();
    expect(
      await (
        await dialogButton(["远端服务器下载", "Download on remote server"])
      ).getAttribute("aria-pressed"),
    ).toBe("true");

    // The current three-screen flow has dropped the old two back/next steps; closing clears the old intent, then a new SSH project is created directly from the project entry.
    await (await dialogButton(["关闭", "Close"])).click();
    await $(`[data-testid="${TID_SSH_DIALOG}"]`).waitForExist({ reverse: true });
    await openSSHRemoteDialog(CASE_MARKER);
    await password.waitForDisplayed();
    expect(await password.getValue()).toBe("");
    await (await dialogButton(["高级选项", "Advanced options"])).click();
    expect(
      await (
        await dialogButton(["本地下载后上传", "Download locally, then upload"])
      ).getAttribute("aria-pressed"),
    ).toBe("true");
    await browser.saveScreenshot(resolve(artifactDir, "rpn-connection-intent-isolation.png"));
    await (await dialogButton(["关闭", "Close"])).click();
    await $(`[data-testid="${TID_SSH_DIALOG}"]`).waitForExist({ reverse: true });
    // The SSH wizard is entered from "Create project", and closing returns to that dialog; cancel first, so the overlay does not intercept sidebar clicks.
    await browser.keys("Escape");
    await $('[data-slot="dialog-overlay"]').waitForExist({ reverse: true });

    // RPN-17: the project menu's "Remote device settings" only navigates: it expands only the device row that owns the project, focuses and highlights it, and starts no connection.
    const rowB = $(`[data-project-workspace-identity="${IDENTITY_B}"]`);
    await rowB.moveTo();
    await rowB.$('[data-testid="virtual-project-menu"]').click();
    const deviceSettings = $('[data-testid="virtual-project-device-settings"]');
    await deviceSettings.waitForDisplayed();
    await deviceSettings.click();
    await $(`[data-source-server-card="${SOURCE_B}"]`).waitForDisplayed({ timeout: 15_000 });
    await browser.waitUntil(
      () =>
        browser.execute((id) => {
          const card = document.querySelector(`[data-source-server-card="${id}"]`);
          const toggle = card?.querySelector("[data-source-server-toggle]");
          return (
            document.activeElement === toggle &&
            toggle?.getAttribute("aria-expanded") === "true" &&
            card?.hasAttribute("data-highlighted") === true
          );
        }, SOURCE_B),
      { timeout: 10_000, timeoutMsg: `${CASE_MARKER}: 设置页没有定位到项目所属设备行` },
    );
    // Expand only the target device; other devices stay collapsed.
    expect(
      await browser.execute(
        () =>
          [...document.querySelectorAll('[data-source-server-toggle][aria-expanded="true"]')]
            .length,
      ),
    ).toBe(1);
    expect((await readRemoteTabSnapshot(IDENTITY_B)).remoteSessionId).toBeNull();
    await browser.saveScreenshot(resolve(artifactDir, "rpn-project-device-settings.png"));
  });
});
