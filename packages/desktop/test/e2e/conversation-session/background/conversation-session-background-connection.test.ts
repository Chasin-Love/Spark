import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import {
  PlatformChannels,
  ServiceChannels,
  type SourceServerManagementSnapshot,
  buildServerRemoteWorkspaceIdentity,
  remoteHostIdFromWorkspaceIdentity,
} from "@spark/shared";
import {
  TID_TASK_SETTINGS_BUTTON,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_SECTION_NAV,
  TID_COMPOSER_WORKSPACE_TRIGGER,
  TID_COMPOSER_REMOTE_CONNECTION,
  TID_REMOTE_KIND_DOCKER,
  TID_VIRTUAL_PROJECT_CREATE_TASK,
  testId,
} from "@spark/shared/test-ids";
import type { RemoteProjectDirectory, ProjectTree, VirtualProject } from "@spark/services";
import { clearAppData, clickTestIdByDom } from "#e2e/helpers/desktop-app";
import { expandRemoteDeviceRowsNeedingAttention } from "#e2e/helpers/remote-project-actions";
import {
  prepareV4ConversationE2E,
  setV4ComposerText,
  getV4ComposerText,
  pasteV4ComposerFileAttachment,
  getV4ComposerAttachments,
  selectV4TaskById,
  sendV4PromptAndWaitAccepted,
  waitForV4AssistantMessageContaining,
} from "#e2e/helpers/v4-conversation";
import {
  installHandoffRpcProbe,
  callHandoffHost,
  restoreHandoffProbes,
} from "#e2e/helpers/remote-project-handoff-probe";
import {
  readSSHRuntimeConfig,
  fillSSHPasswordSettings,
  clickLastEnabledSSHDialogButton,
  waitForRemoteTab,
  waitForSSHDirectoryStep,
  runSSHCommand,
} from "#e2e/helpers/ssh-remote-p0";

import {
  createSSHLifecycleProvider,
  SSH_LIFECYCLE_MODEL_ID,
  type SSHLifecycleProvider,
} from "#e2e/helpers/ssh-remote-lifecycle";
import {
  selectUpstreamProviderModelById,
  selectUpstreamThoughtLevelValue,
} from "#e2e/helpers/upstream-provider";

const marker = "E2E_BACKGROUND_CONNECTION";
type Handler = (...args: unknown[]) => Promise<unknown>;
declare global {
  interface Window {
    __backgroundSourceReads?: {
      requests: { bytes: Uint8Array; port: MessagePort }[];
      restore(): void;
    };
  }
  var __backgroundConnectionProbe:
    | { held: boolean; code?: string; calls: number; release(): void; restore(): void }
    | undefined;
}
// Reason for the flakiness: when clicking "New task" on a project row the mouse rests on the row, and the project hover card that pops up after 300ms covers
// the composer's project selector; under high load the later click gets intercepted (element click intercepted). After the click move the mouse away and wait for the card to close.
async function leaveProjectRow() {
  await browser.action("pointer").move({ x: 0, y: 0, origin: "viewport" }).perform();
  await $('[data-testid="project-identity-details"]').waitForExist({
    reverse: true,
    timeout: 5000,
  });
}

/** Hold the real Source query request, verifying that an explicit continue is synchronously blocked from sending before the eligibility IO. */
async function holdSourceReads() {
  await browser.execute((channel) => {
    const original = MessagePort.prototype.postMessage;
    const requests: { bytes: Uint8Array; port: MessagePort }[] = [];
    window.__backgroundSourceReads = {
      requests,
      restore() {
        MessagePort.prototype.postMessage = original;
        for (const request of requests) original.call(request.port, request.bytes);
        delete window.__backgroundSourceReads;
      },
    };
    MessagePort.prototype.postMessage = function (message: unknown, options?: unknown) {
      const text = message instanceof Uint8Array ? new TextDecoder().decode(message) : "";
      if (text.includes(channel) && text.includes("getSnapshot")) {
        requests.push({ bytes: message as Uint8Array, port: this });
        return;
      }
      Reflect.apply(original, this, options === undefined ? [message] : [message, options]);
    };
  }, ServiceChannels.SourceServerManagement);
}
async function releaseSourceReads() {
  await browser.execute(() => window.__backgroundSourceReads?.restore());
}
const snapshot = () =>
  callHandoffHost<SourceServerManagementSnapshot>(
    ServiceChannels.SourceServerManagement,
    "getSnapshot",
  );
const directory = () =>
  callHandoffHost<RemoteProjectDirectory>(ServiceChannels.RemoteProjects, "readDirectory");

/** Hold only the real platform connection result; SSH/Docker and Host state still run through the real chain. */
async function holdConnection() {
  await browser.electron.execute((electron, channel) => {
    globalThis.__backgroundConnectionProbe?.restore();
    const handlers = (electron.ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const original = handlers.get(channel);
    if (!original) throw new Error("Remote connection handler is unavailable");
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const probe = {
      held: false,
      calls: 0,
      code: undefined as string | undefined,
      release,
      restore() {
        release();
        handlers.set(channel, original);
        delete globalThis.__backgroundConnectionProbe;
      },
    };
    handlers.set(channel, async (...args) => {
      probe.calls++;
      let value: unknown;
      let failure: unknown;
      try {
        value = await original(...args);
      } catch (cause) {
        failure = cause;
      }
      const response = value as { success?: boolean; reasonCode?: string } | undefined;
      probe.code =
        (failure as { code?: string } | undefined)?.code ??
        (response?.success === false ? (response.reasonCode ?? "connect-failed") : undefined);
      probe.held = true;
      await barrier;
      if (failure) throw failure;
      return value;
    });
    globalThis.__backgroundConnectionProbe = probe;
  }, PlatformChannels.ConnectRemote);
}
async function waitHeld() {
  await browser.waitUntil(
    () => browser.electron.execute(() => Boolean(globalThis.__backgroundConnectionProbe?.held)),
    { timeout: 120_000 },
  );
  return browser.electron.execute(() => globalThis.__backgroundConnectionProbe?.code);
}
async function releaseConnection() {
  await browser.electron.execute(() => globalThis.__backgroundConnectionProbe?.release());
}
async function restoreConnection() {
  await browser.electron.execute(() => globalThis.__backgroundConnectionProbe?.restore());
}
async function background() {
  await $('[data-testid="ssh-dialog"]')
    .$('.//button[contains(.,"后台") or contains(.,"Background") or contains(.,"收起")]')
    .click();
  await $('[data-testid="ssh-dialog"]').waitForExist({ reverse: true });
}
async function settings() {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "remoteDevices"));
}
async function back() {
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);
}
async function openConnectionEntry() {
  await $("[data-settings-content-frame]")
    .$('.//button[normalize-space(.)="新建连接" or normalize-space(.)="New connection"]')
    .click();
}
async function newConnection() {
  await openConnectionEntry();
  await $('[data-testid="ssh-host-input"]').waitForDisplayed();
}
async function readyProgress() {
  const card = $('[data-testid="remote-connection-minimized"]');
  await browser.waitUntil(
    async () => {
      // RDUX-13: the background connection progress block of a recognized device is in the expanded area; expand only the device row that prompts "needs handling".
      await expandRemoteDeviceRowsNeedingAttention();
      const text = (await card.isExisting()) ? await card.getText() : "";
      return text.includes("连接已完成") || text.includes("Connection complete");
    },
    { timeout: 90_000 },
  );
  expect(await $$('[data-testid="remote-connection-minimized"]').length).toBe(1);
  return card;
}
async function continueReady() {
  await (await readyProgress()).click();
}
async function assertUninterrupted(text: string, attachments = false) {
  // An explicit continue shows validation progress; after a successful return wait for the original Dialog's exit animation, and do not misjudge not-yet-unmounted as focus stealing.
  await $('[data-testid="ssh-dialog"]').waitForExist({ reverse: true });
  expect(await $('[data-testid="source-server-boundary-dialog"]').isExisting()).toBe(false);
  expect(await $('[data-testid="virtual-project-name"]').isDisplayed()).toBe(false);
  expect(await getV4ComposerText()).toBe(text);
  if (attachments)
    expect(await getV4ComposerAttachments()).toEqual([
      expect.objectContaining({
        uploadStatus: "ready",
        text: expect.stringContaining(`${marker}.txt`),
      }),
    ]);
}
async function openProjectForm(sourceId?: string) {
  await $('[data-testid="project-section"]').moveTo();
  await $('[data-testid="virtual-project-add"]').click();
  await $('[data-testid="virtual-project-name"]').setValue(marker);
  if (sourceId) {
    await $('[data-testid="virtual-project-device"]').click();
    await $(`[role="option"][data-device-id="remote:server:${sourceId}"]`).click();
  }
}
async function closeProjectForm() {
  await $('[data-testid="virtual-project-name"]').waitForDisplayed();
  await browser.keys("Escape");
  await $('[data-testid="virtual-project-name"]').waitForExist({ reverse: true });
}
async function settle() {
  await browser.executeAsync((done) => {
    void Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    ).then(() => requestAnimationFrame(() => done()));
  });
}

describe(marker, () => {
  let provider: SSHLifecycleProvider | undefined;
  afterEach(async function () {
    if (this.currentTest?.state === "failed") {
      await browser.saveScreenshot(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, "background-failure.png"),
      );
      const details = $('//summary[contains(.,"组件堆栈")]');
      if (await details.isExisting()) await details.click();
      await writeFile(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, "background-failure.txt"),
        await $("body").getText(),
      );
    }
    await restoreConnection();
    await releaseSourceReads();
  });
  after(async () => {
    await provider?.tunnel.close();
    await restoreHandoffProbes();
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });
  it("RDUX15-19/20 four origins preserve navigation and resume the exact project intent", async function () {
    this.timeout(20 * 60_000);
    const config = readSSHRuntimeConfig(marker);
    await prepareV4ConversationE2E({ skipProvider: true });
    provider = await createSSHLifecycleProvider(config, marker);
    await selectUpstreamProviderModelById(SSH_LIFECYCLE_MODEL_ID, {
      providerId: provider.id,
      providerName: provider.name,
    });
    await selectUpstreamThoughtLevelValue("disabled");
    await installHandoffRpcProbe();
    await browser.execute(() =>
      (
        window as Window & { __testActions?: { setLocale(value: string): void } }
      ).__testActions?.setLocale("zh-CN"),
    );
    await openProjectForm();
    await $('[data-testid="virtual-project-name"]').setValue(`${marker}_LOCAL`);
    await $('[data-testid="virtual-project-save"]').click();
    const localRow = $(`[data-project-name="${marker}_LOCAL"]`);
    await localRow.waitForDisplayed();
    await localRow.moveTo();
    await localRow.$(`[data-testid="${TID_VIRTUAL_PROJECT_CREATE_TASK}"]`).click();
    await leaveProjectRow();
    await browser.waitUntil(async () =>
      Boolean(
        (await callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree")).projects.find(
          (project) => project.name === `${marker}_LOCAL`,
        )?.roots.length,
      ),
    );
    const localProject = (
      await callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree")
    ).projects.find((project) => project.name === `${marker}_LOCAL`)!;
    const localPath = localProject.roots[0]!.rootPath;
    const created = await callHandoffHost<{ session: { sessionId: string } }>(
      ServiceChannels.SparkAgent,
      "createSession",
      [
        {
          workspacePath: localPath,
          projectId: localProject.id,
          persistence: "immediate",
          importedHistory: {
            source: "claudeCode",
            title: marker,
            messages: [
              { role: "user", content: marker },
              { role: "assistant", content: "Original task remains local" },
            ],
          },
        },
      ],
    );
    const taskId = created.session.sessionId;
    await callHandoffHost(ServiceChannels.SparkTask, "resumeTask", [
      { taskId, workspacePath: localPath },
    ]);
    const toggle = localRow.$('[data-testid="virtual-project-toggle"]');
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await selectV4TaskById(taskId);
    await localRow.moveTo();
    await localRow.$(`[data-testid="${TID_VIRTUAL_PROJECT_CREATE_TASK}"]`).click();
    await leaveProjectRow();
    const text = `${marker} retained local draft`;
    await setV4ComposerText(text);
    await pasteV4ComposerFileAttachment(`${marker}.txt`, {
      base64: "YXR0YWNobWVudCBzdGF5cyBsb2NhbA==",
      mimeType: "text/plain",
    });
    await browser.waitUntil(
      async () => (await getV4ComposerAttachments())[0]?.uploadStatus === "ready",
    );
    await settings();
    await newConnection();
    await fillSSHPasswordSettings(config);
    await holdConnection();
    await clickLastEnabledSSHDialogButton(marker);
    await background();
    await back();
    const code = await waitHeld();
    await releaseConnection();
    await assertUninterrupted(text, true);
    await settings();
    if (code === "source-server-install-required") {
      const card = $('[data-testid="remote-connection-minimized"]');
      await card.waitForDisplayed();
      await browser.waitUntil(
        async () =>
          (await card.getText()).includes("处理") || (await card.getText()).includes("等待"),
      );
      await card.click();
      await holdConnection();
      await $('[data-testid="ssh-dialog"]').$('.//button[normalize-space(.)="安装并继续"]').click();
      await background();
      await back();
      expect(await waitHeld()).toBeUndefined();
      await releaseConnection();
      await assertUninterrupted(text, true);
      await settings();
    } else expect(code).toBeUndefined();
    // The ordinary Settings entry must also consume the completed background flow, and must not show only an empty connection progress page.
    await readyProgress();
    await openConnectionEntry();
    expect(await waitForSSHDirectoryStep(marker)).toBe("closed");
    await $('[data-testid="remote-connection-minimized"]').waitForExist({ reverse: true });
    const sourceId = (await snapshot()).servers[0]!.sourceServerId;
    expect((await directory()).entries).toHaveLength(0);
    const originalTask = (
      await callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree")
    ).tasks.find((task) => task.taskId === taskId);
    expect(originalTask?.hostId).toBe("local");
    expect(originalTask?.projectId).toBe(localProject.id);
    expect(originalTask?.workspacePath).toBe(localPath);
    await $(`[data-source-server-card="${sourceId}"]`).waitForDisplayed();

    // When the result is still in flight, reopening from the same ordinary entry must, after release, complete in the foreground, and must not wait again for a hidden continue.
    await newConnection();
    await fillSSHPasswordSettings(config);
    await holdConnection();
    await clickLastEnabledSSHDialogButton(marker);
    await background();
    expect(await waitHeld()).toBeUndefined();
    await openConnectionEntry();
    await $('[data-testid="ssh-dialog"]').waitForDisplayed();
    await releaseConnection();
    await $('[data-testid="ssh-dialog"]').waitForExist({ reverse: true });
    await $('[data-testid="remote-connection-minimized"]').waitForExist({ reverse: true });
    expect(
      await browser.electron.execute(() => globalThis.__backgroundConnectionProbe?.calls),
    ).toBe(1);
    expect((await directory()).entries).toHaveLength(0);
    expect((await snapshot()).servers.map((server) => server.sourceServerId)).toContain(sourceId);
    for (const close of await $$('#zcode-toast-host button[aria-label="关闭"]'))
      await close.click();
    await back();

    // Project add: the original form keeps the same owner behind Settings; neither complete nor continue auto-saves.
    await openProjectForm();
    await $('[data-testid="virtual-project-device"]').click();
    await $('//*[@role="option" and contains(.,"添加远程设备")]').click();
    await fillSSHPasswordSettings(config);
    await holdConnection();
    await clickLastEnabledSSHDialogButton(marker);
    await background();
    await back();
    expect(await waitHeld()).toBeUndefined();
    await releaseConnection();
    await assertUninterrupted(text, true);
    const noticeContinue = $('//div[@id="zcode-toast-host"]//button[normalize-space(.)="继续"]');
    await noticeContinue.waitForDisplayed({ timeout: 90_000 });
    await browser.saveScreenshot(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "background-completion-notice.png"),
    );
    await noticeContinue.click();
    await $('[data-testid="virtual-project-name"]').waitForDisplayed();
    expect(await $('[data-testid="virtual-project-name"]').getValue()).toBe(marker);
    expect((await directory()).entries).toHaveLength(0);
    await closeProjectForm();

    // Cancelling the configuration in the background must not make the hidden project dialog reappear over Settings.
    await openProjectForm();
    await $('[data-testid="virtual-project-device"]').click();
    await $('//*[@role="option" and contains(.,"添加远程设备")]').click();
    await background();
    await $("[data-background-connection]").$('.//button[normalize-space(.)="取消此连接"]').click();
    expect(await $('[data-testid="virtual-project-name"]').isDisplayed()).toBe(false);
    expect(await $("[data-settings-content-frame]").isDisplayed()).toBe(true);
    await back();
    expect(await $('[data-testid="virtual-project-name"]').getValue()).toBe(marker);
    await closeProjectForm();

    // Same offline device: choosing a directory and an existing project must keep different follow-up actions.
    for (const action of ["virtual-project-browse", "virtual-project-existing"]) {
      await callHandoffHost(ServiceChannels.SourceServerManagement, "disconnectSource", [sourceId]);
      await openProjectForm(sourceId);
      await browser.waitUntil(async () =>
        (await $('[data-testid="virtual-project-device"]').getText()).includes("离线"),
      );
      await holdConnection();
      await $(`[data-testid="${action}"]`).click();
      await $('[data-testid="ssh-dialog"]').waitForDisplayed();
      // An existing device connection must stay on the original project page; the background only collapses the same flow.
      expect(await $("[data-settings-content-frame]").isDisplayed()).toBe(false);
      await background();
      expect(await $("[data-settings-content-frame]").isDisplayed()).toBe(false);
      expect(await waitHeld()).toBeUndefined();
      await releaseConnection();
      await assertUninterrupted(text, true);
      await settings();
      await continueReady();
      if (action === "virtual-project-existing") {
        await $('[data-testid="remote-project-back"]').waitForDisplayed();
        expect(await $('[data-testid="virtual-project-directory-browser"]').isExisting()).toBe(
          false,
        );
        await $('[data-testid="remote-project-back"]').click();
      } else {
        const browserPanel = $('[data-testid="virtual-project-directory-browser"]');
        await browserPanel.waitForDisplayed();
        await browserPanel.$('.//button[normalize-space(.)="取消"]').click();
      }
      await $('[data-testid="virtual-project-name"]').waitForDisplayed();
      expect(await $('[data-testid="virtual-project-name"]').getValue()).toBe(marker);
      expect((await directory()).entries).toHaveLength(0);
      await closeProjectForm();
    }

    // Chat source: the background does not lock the original draft, and completion only notifies; an explicit continue must confirm the directory, then manually send the first message.
    const hostId = remoteHostIdFromWorkspaceIdentity(
      buildServerRemoteWorkspaceIdentity({ serverId: sourceId, workspacePath: "/" }),
    )!;
    const remotePath = `${config.workspacePaths[0]!}/background-folder-${Date.now()}`;
    expect(
      (await runSSHCommand(config, "mkdir -p -- '" + remotePath.replaceAll("'", "'\\''") + "'"))
        .code,
    ).toBe(0);
    const existing = await callHandoffHost<VirtualProject>(ServiceChannels.Project, "saveProject", [
      { hostId, roots: [remotePath], name: marker + " remote existing" },
    ]);
    const beforeRemote = await callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree", [
      { hostId },
    ]);
    const beforeLocal = await callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree", [
      { hostId: "local" },
    ]);
    await $(`[data-testid="${TID_COMPOSER_WORKSPACE_TRIGGER}"]`).click();
    await $(`[data-testid="${TID_COMPOSER_REMOTE_CONNECTION}"]`).click();
    await fillSSHPasswordSettings(config);
    await holdConnection();
    await clickLastEnabledSSHDialogButton(marker);
    await background();
    await back();
    await assertUninterrupted(text, true);
    expect(await $('[data-testid="v4-composer-send"]').isEnabled()).toBe(true);
    expect(await waitHeld()).toBeUndefined();
    await releaseConnection();
    await assertUninterrupted(text, true);
    expect(await $('[data-testid="chat-remote-folder"]').isExisting()).toBe(false);
    await settings();
    await continueReady();
    const picker = $('[data-testid="chat-remote-folder"]');
    await picker.waitForDisplayed();
    expect(await getV4ComposerText()).toBe(text);
    expect(await $('[data-testid="v4-composer-send"]').isEnabled()).toBe(false);
    await browser.execute(() =>
      document
        .querySelector<HTMLButtonElement>('[data-testid="v4-composer-send"]')
        ?.form?.requestSubmit(),
    );
    expect(
      (
        await callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree", [
          { hostId: "local" },
        ])
      ).tasks,
    ).toEqual(beforeLocal.tasks);
    // Cancelling the first continue only restores the original target; the Source and other used connections still exist.
    await browser.keys("Escape");
    await picker.waitForExist({ reverse: true });
    await assertUninterrupted(text, true);
    expect(await $('[data-testid="chat-restored-target"]').getText()).toContain(localProject.name);
    expect(
      (await snapshot()).states.some(
        (state) => state.sourceServerId === sourceId && state.state === "online",
      ),
    ).toBe(true);
    expect((await directory()).entries).toHaveLength(0);

    // An abandoned original draft cannot be resumed by the old background, and cannot lock a new task.
    await $(`[data-testid="${TID_COMPOSER_WORKSPACE_TRIGGER}"]`).click();
    await $(`[data-testid="${TID_COMPOSER_REMOTE_CONNECTION}"]`).click();
    await fillSSHPasswordSettings(config);
    await holdConnection();
    await clickLastEnabledSSHDialogButton(marker);
    await background();
    await back();
    await selectV4TaskById(taskId);
    expect(await waitHeld()).toBeUndefined();
    await releaseConnection();
    await settings();
    await continueReady();
    await $('[data-testid="remote-connection-minimized"]').waitForExist({ reverse: true });
    expect(await picker.isExisting()).toBe(false);
    expect(await $("[data-settings-content-frame]").isDisplayed()).toBe(true);
    await back();
    await localRow.moveTo();
    await localRow.$(`[data-testid="${TID_VIRTUAL_PROJECT_CREATE_TASK}"]`).click();
    await leaveProjectRow();
    await setV4ComposerText(text);
    await $(`[data-testid="${TID_COMPOSER_WORKSPACE_TRIGGER}"]`).click();
    await $(`[data-testid="${TID_COMPOSER_REMOTE_CONNECTION}"]`).click();
    await fillSSHPasswordSettings(config);
    await holdConnection();
    await clickLastEnabledSSHDialogButton(marker);
    await background();
    await back();
    expect(await waitHeld()).toBeUndefined();
    await releaseConnection();
    await assertUninterrupted(text);
    const continueNotice = $(
      '(//div[@id="zcode-toast-host"]//button[normalize-space(.)="继续"])[last()]',
    );
    await continueNotice.waitForDisplayed({ timeout: 90_000 });
    await holdSourceReads();
    await continueNotice.click();
    await browser.waitUntil(() =>
      browser.execute(() => Boolean(window.__backgroundSourceReads?.requests.length)),
    );
    expect(await $('[data-testid="v4-composer-send"]').isEnabled()).toBe(false);
    await $('[data-testid="ssh-dialog"]').waitForDisplayed();
    // Foreground focus belongs to the connection dialog, so pressing Enter directly would legitimately trigger "collapse"; send the event to the original input in a targeted way to verify the submit gate.
    await browser.execute(() => {
      document.querySelector('[data-testid="v4-composer-input"]')?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      document
        .querySelector<HTMLButtonElement>('[data-testid="v4-composer-send"]')
        ?.form?.requestSubmit();
    });
    expect(await $('[data-testid="ssh-dialog"]').isDisplayed()).toBe(true);
    expect(
      (
        await callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree", [
          { hostId: "local" },
        ])
      ).tasks,
    ).toEqual(beforeLocal.tasks);
    await browser.saveScreenshot(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "background-resume-validation-pending.png"),
    );
    await releaseSourceReads();
    await picker.waitForDisplayed();
    await picker.$("input").setValue(remotePath);
    await picker.$('button[type="submit"]').click();
    const confirmFolder = picker.$('[data-testid="directory-browser-confirm"]');
    await confirmFolder.waitForEnabled();
    await browser.saveScreenshot(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "background-explicit-folder.png"),
    );
    await confirmFolder.click();
    const identity = buildServerRemoteWorkspaceIdentity({
      serverId: sourceId,
      workspacePath: remotePath,
    });
    await waitForRemoteTab({
      caseMarker: marker,
      expectedPath: remotePath,
      expectedIdentity: identity,
    });
    await picker.waitForExist({ reverse: true });
    expect(await $(`[data-testid="${TID_COMPOSER_WORKSPACE_TRIGGER}"]`).getText()).toContain(
      existing.name,
    );
    await selectUpstreamProviderModelById(SSH_LIFECYCLE_MODEL_ID, {
      providerId: provider.id,
      providerName: provider.name,
    });
    await selectUpstreamThoughtLevelValue("disabled");
    await sendV4PromptAndWaitAccepted(
      marker + " remote first message",
      marker,
      "后台继续后首发必须提交到远程项目",
    );
    await waitForV4AssistantMessageContaining("SSH_P0_TASK_LIFECYCLE_REPLY");
    const afterRemote = await callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree", [
      { hostId },
    ]);
    const sent = afterRemote.tasks.find((task) => task.projectId === existing.id)!;
    expect(sent).toMatchObject({
      hostId,
      projectId: existing.id,
      workspacePath: remotePath,
      workspaceIdentity: identity,
    });
    expect(afterRemote.projects.map((project) => project.id).sort()).toEqual(
      beforeRemote.projects.map((project) => project.id).sort(),
    );
    expect(
      (await directory()).entries.filter(
        (entry) => entry.projectId === existing.id && entry.hostId === hostId,
      ),
    ).toHaveLength(1);
    expect(
      (
        await callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree", [
          { hostId: "local" },
        ])
      ).tasks,
    ).toEqual(beforeLocal.tasks);
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "background-remote-first-submission.json"),
      JSON.stringify({ project: existing, task: sent }, null, 2),
    );
    await localRow.moveTo();
    await localRow.$(`[data-testid="${TID_VIRTUAL_PROJECT_CREATE_TASK}"]`).click();
    await leaveProjectRow();
    await assertUninterrupted(text, true);

    await settings();
    // A background error stays in Settings without a dialog; viewing does not resend, and cancelling does not restore the old project/chat UI.
    await newConnection();
    // Fill in the target first and then the passphrase: changing the username clears credentials per product rules; a different username prevents reuse of online authentication.
    await fillSSHPasswordSettings({
      ...config,
      username: `${config.username}-missing`,
      password: `${config.password}-wrong`,
    });
    await holdConnection();
    await clickLastEnabledSSHDialogButton(marker);
    await background();
    await back();
    expect(await waitHeld()).toBeTruthy();
    await releaseConnection();
    await assertUninterrupted(text, true);
    await settings();
    const failed = $('[data-testid="remote-connection-minimized"]');
    await browser.waitUntil(async () => (await failed.getText()).includes("失败"));
    for (const locale of ["zh-CN", "en-US"])
      for (const theme of ["light", "dark"]) {
        await browser.execute(
          (language, color) => {
            const actions = (
              window as Window & {
                __testActions?: { setLocale(value: string): void; setTheme(value: string): void };
              }
            ).__testActions;
            actions?.setLocale(language);
            actions?.setTheme(color);
          },
          locale,
          theme,
        );
        await browser.electron.execute((electron) =>
          electron.BrowserWindow.getAllWindows()
            .find((window) => window.isVisible())
            ?.setSize(480, 900),
        );
        await settle();
        await browser.saveScreenshot(
          join(process.env.SPARK_E2E_ARTIFACT_DIR!, `background-${locale}-${theme}.png`),
        );
        expect(await failed.isDisplayed()).toBe(true);
      }
    await failed.click();
    expect(
      await browser.electron.execute(() => globalThis.__backgroundConnectionProbe?.calls),
    ).toBe(1);
    await browser.keys("Escape");
    expect(await $('[data-testid="remote-connection-minimized"]').isExisting()).toBe(false);
    await back();
    // Docker uses an independent remote environment; the same Host is accepted serially with the previous source.
    const container = process.env.SPARK_E2E_SSH_CONTAINER;
    if (!container) throw new Error("Dedicated Docker container is required");
    await browser.electron.execute((electron) =>
      electron.BrowserWindow.getAllWindows()
        .find((window) => window.isVisible())
        ?.setSize(1440, 900),
    );
    await browser.execute(() =>
      (
        window as Window & { __testActions?: { setLocale(value: string): void } }
      ).__testActions?.setLocale("zh-CN"),
    );
    await setV4ComposerText("Docker background draft");
    await settings();
    await newConnection();
    await clickTestIdByDom(TID_REMOTE_KIND_DOCKER);
    await $('[data-testid="ssh-dialog"]')
      .$('.//button[normalize-space(.)="选择运行中的容器"]')
      .click();
    await $('[data-testid="docker-container-select"]').click();
    // Reason for the flakiness: the container list comes from the local docker ps, which returns after more than the default 5 seconds when several runners run concurrently,
    // and a direct click would report the entry not found (the entry had appeared in the last recording frame). Explicitly wait for the list to load.
    const containerItem = $(
      `//*[@cmdk-item and .//*[normalize-space(.)=${JSON.stringify(container)}]]`,
    );
    await containerItem.waitForDisplayed({ timeout: 30_000 });
    await containerItem.click();
    await holdConnection();
    await clickLastEnabledSSHDialogButton(marker);
    await background();
    await back();
    let dockerCode = await waitHeld();
    await releaseConnection();
    await assertUninterrupted("Docker background draft");
    await settings();
    if (dockerCode === "source-server-install-required") {
      await $('[data-testid="remote-connection-minimized"]').click();
      await holdConnection();
      await $('[data-testid="ssh-dialog"]').$('.//button[normalize-space(.)="安装并继续"]').click();
      await background();
      await back();
      dockerCode = await waitHeld();
      await releaseConnection();
      await assertUninterrupted("Docker background draft");
      await settings();
    }
    expect(dockerCode).toBeUndefined();
    await continueReady();
    await $('[data-testid="remote-connection-minimized"]').waitForExist({ reverse: true });
    expect(
      (await snapshot()).profiles.some(
        (profile) => profile.transport === "docker" && profile.sourceServerId,
      ),
    ).toBe(true);
    expect((await directory()).entries).toHaveLength(1);
    await browser.saveScreenshot(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "background-docker-complete.png"),
    );
  });
});
