import {
  startDraftFromProject,
  selectNativeProjectDirectories,
} from "#e2e/helpers/project-sidebar";
import { selectUpstreamModel } from "#e2e/helpers/upstream-provider";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  TID_SIDE_PANE_TOGGLE,
  TID_SIDE_PANE_FULL_VIEW_TOGGLE,
  TID_SIDE_PANE_FULL_VIEW_HOST,
} from "@spark/shared/test-ids";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import {
  getV4PaneSnapshot,
  waitForV4Pane,
  approveV4Permission,
  denyV4PermissionWithFeedback,
  waitForV4PermissionDialog,
  getV4ConfigProjection,
  setV4ComposerText,
  getV4ComposerText,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
} from "#e2e/helpers/v4-conversation";
import {
  PLUGIN_LIFECYCLE_ID,
  addLifecycleMarketplaceThroughUi,
  capturePluginManualReview,
  clickPluginControl,
  createPluginLifecycleFixture,
  getPluginList,
  getPluginOverview,
  installPluginThroughUi,
  openManageView,
  openPluginSettings,
  requirePluginManualReview,
  removeLifecyclePluginPayload,
  setPluginEnabledThroughUi,
  uninstallPluginThroughUi,
  waitForPluginControl,
} from "#e2e/helpers/plugin-management-lifecycle";
import {
  isElectronRecordingEncoderAvailable,
  startElectronWindowRecording,
} from "#e2e/helpers/electron-window-recorder";

const ARTIFACT_DIR = join(process.cwd(), ".e2e-artifacts", "plugin-management", "plm-ui-001");
// Pause after each review step's screenshot so the stable state is readable in the recording; also record timestamps for subtitle generation.
const STEP_HOLD_MS = 1500;
type DraftUiWindow = Window & {
  __forgeSessionStoreE2E?: {
    getState(): {
      getWorkspaceState(workspacePath: string): {
        pluginUiOpenRequest: unknown;
      };
    };
  };
};
declare global {
  interface Window {
    __draftPluginUiCreateGate?: { count: number; restore(): void };
  }
}

describe("PLM-UI-001 UI 插件市场与项目配置", () => {
  after(async () => {
    await browser.execute(() => window.__draftPluginUiCreateGate?.restore());
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("在真实 MCP 沙箱打开界面，关闭不卸载，项目暂停不影响全局和其他项目", async function () {
    // Fix reason: this case serially walks 17 review steps (each pausing STEP_HOLD_MS after its screenshot); cold start plus
    // install/uninstall on Windows already approach 240s, and the run was actually cut off by the mocha timeout after step 12 rather than hung; relaxed to 480s.
    this.timeout(480000);
    requirePluginManualReview();
    const fixture = await createPluginLifecycleFixture("1.0.0", true);
    await mkdir(ARTIFACT_DIR, { recursive: true });
    // Fix reason: the recording is only manual review evidence; when the Windows runner has no ffmpeg, stop() encoding reports
    // spawn ffmpeg ENOENT, recording an evidence-channel failure as a behavior failure. Do not record when no encoder is available.
    const recording = (await isElectronRecordingEncoderAvailable())
      ? await startElectronWindowRecording({
          frameIntervalMs: 200,
          outputPath: join(ARTIFACT_DIR, "plm-ui-001.webm"),
        })
      : null;
    const recordingStartedAt = Date.now();
    const chapters: Array<{ label: string; atMs: number }> = [];
    const step = async (label: string) => {
      await capturePluginManualReview("PLM-UI-001", label);
      chapters.push({ label, atMs: Date.now() - recordingStartedAt });
      await browser.pause(STEP_HOLD_MS);
    };
    try {
      await openPluginSettings();
      await waitForPluginControl("plugin-store-list");
      await browser.$('[data-testid="plugin-store-card"]').waitForDisplayed({ timeout: 60000 });
      // Screenshots are numbered by PRD section for item-by-item comparison (PRD: plugin market & Side Pane interaction adjustments).
      await step("01-market-header-public");
      await addLifecycleMarketplaceThroughUi(fixture);
      await clickPluginControl("plugin-store-segment-community");
      await step("02-market-community");
      await clickPluginControl("plugin-store-segment-personal");
      await waitForPluginControl("plugin-store-ui-section");
      await step("03-market-personal-ui-section");
      // A missing source package must keep a retryable error, never pretending to be installed or opening the UI.
      await removeLifecyclePluginPayload(fixture);
      try {
        await clickPluginControl("plugin-store-install", { pluginId: PLUGIN_LIFECYCLE_ID });
        await waitForPluginControl("plugin-store-error");
        expect(
          (await getPluginList()).plugins.some((plugin) => plugin.id === PLUGIN_LIFECYCLE_ID),
        ).toBe(false);
        await step("04-install-failure-before-retry");
      } finally {
        await createPluginLifecycleFixture("1.0.0", true);
      }
      await installPluginThroughUi(PLUGIN_LIFECYCLE_ID);
      await step("05-installed-ui-card");
      await startDraftFromProject(getE2EAppDataPaths().workspace);
      await prepareV4ConversationE2E();
      await startDraftFromProject(getE2EAppDataPaths().workspace);
      await selectUpstreamModel();
      expect((await getV4PaneSnapshot()).sessionId).toBe("draft");
      let sessionId: string | undefined;
      // The main navigation market enters the root draft; the right-side market uses its owning pane.
      const openSidePaneMarket = async (stepLabel?: string) => {
        if (sessionId) await selectV4TaskById(sessionId);
        const addTab = browser.$("[data-side-pane-add-tab-trigger]");
        if (await addTab.isDisplayed().catch(() => false)) {
          await addTab.click();
          await browser.$('[data-state="active"] [data-testid="side-pane-plugin-market"]').click();
        } else {
          // Multiple workspaces keep hidden panes; only click the currently visible button, avoiding layout-overflow misjudgments after switching to an old pane.
          await clickPluginControl(TID_SIDE_PANE_TOGGLE);
          await waitForPluginControl("side-pane-ui-recommendations");
          // The launch page content must fall fully inside the window: the right edge of 「查看所有插件」 ("View all plugins") must not be clipped by the panel.
          await browser.waitUntil(
            async () =>
              browser.execute(() => {
                const button = Array.from(
                  document.querySelectorAll<HTMLElement>('[data-testid="side-pane-plugin-market"]'),
                ).find((element) => element.checkVisibility());
                const rect = button?.getBoundingClientRect();
                return Boolean(rect && rect.width > 0 && rect.right <= window.innerWidth);
              }),
            { timeout: 10000, timeoutMsg: "Side Pane 启动页内容超出窗口" },
          );
          if (stepLabel) await step(stepLabel);
          await clickPluginControl("side-pane-plugin-market");
        }
        await waitForPluginControl("plugin-store-root");
        await clickPluginControl("plugin-store-segment-personal");
        await waitForPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
      };
      const selectMainWorkspaceScope = async () => {
        await browser.$('[data-testid="plugin-settings-scope-trigger"]').click();
        // Projects have moved into the device submenu; expand this machine's projects first, still selecting by the original workspace identity.
        const projects = browser.$(
          '[data-scope-projects-trigger="true"][data-scope-device="local"]',
        );
        await projects.waitForDisplayed();
        await projects.click();
        await browser.$('[data-testid^="plugin-settings-scope-option"]').waitForDisplayed();
        await browser.execute((workspacePath) => {
          const option = Array.from(
            document.querySelectorAll<HTMLElement>('[data-testid^="plugin-settings-scope-option"]'),
          ).find((item) => item.dataset.pluginScopeKey === workspacePath);
          if (!option) throw new Error("项目管理缺少原工作区");
          option.click();
        }, getE2EAppDataPaths().workspace);
        await browser.waitUntil(
          async () =>
            (await browser.$('[data-testid="plugin-settings-scope-trigger"]').getText()).includes(
              "SparkProject",
            ),
          { timeout: 10000 },
        );
      };
      const openCardDetail = async () => {
        await clickPluginControl("plugin-store-card", { pluginId: PLUGIN_LIFECYCLE_ID });
        await waitForPluginControl("plugin-store-detail");
      };
      const waitForSandboxReady = () =>
        browser.waitUntil(
          async () =>
            (await browser.electron.execute(async (electron) => {
              const guests = electron.webContents
                .getAllWebContents()
                .filter((guest) => guest.getURL().startsWith("spark-sandbox://"));
              for (const guest of guests) {
                for (const frame of guest.mainFrame.frames) {
                  const ready = await frame
                    .executeJavaScript('document.getElementById("market-ui-ready")?.textContent')
                    .catch(() => null);
                  if (ready === "PLUGIN_MARKET_UI_READY") return true;
                }
              }
              return false;
            })) === true,
          { timeout: 60000, timeoutMsg: "真实插件沙箱没有完成握手" },
        );

      // Do not send the first message; open the plugin directly from the main navigation, preserving the original input.
      await setV4ComposerText("unsent draft text");
      await openPluginSettings();
      await clickPluginControl("plugin-store-segment-personal");
      await waitForPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
      await clickPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
      await waitForSandboxReady();
      await waitForV4Pane((snapshot) => snapshot.sessionId === "draft", "市场没有返回根草稿");
      const guestId = await browser.electron.execute(async (electron) => {
        for (const guest of electron.webContents.getAllWebContents()) {
          if (!guest.getURL().startsWith("spark-sandbox://")) continue;
          for (const frame of guest.mainFrame.frames) {
            const ready = await frame
              .executeJavaScript('document.getElementById("market-ui-ready")?.textContent')
              .catch(() => null);
            if (ready !== "PLUGIN_MARKET_UI_READY") continue;
            await frame.executeJavaScript(
              'void window.forge.callTool("version_marker", {}).then(result => { window.__draftToolResult = result; }, error => { window.__draftToolResult = {error:String(error)}; })',
            );
            await frame.executeJavaScript('window.__draftUiMarker = "unsaved"');
            return guest.id;
          }
        }
        throw new Error("缺少插件 guest");
      });
      expect(await approveV4Permission()).toBe(true);
      const evaluateGuest = (script: string) =>
        browser.electron.execute(
          async (electron, id, code) => {
            const guest = electron.webContents.fromId(id);
            const frame = guest?.mainFrame.frames.find((item) =>
              item.url.startsWith("spark-sandbox://plugin-"),
            );
            if (!frame) throw new Error("原插件 frame 已释放");
            return frame.executeJavaScript(code);
          },
          guestId,
          script,
        );
      await browser.waitUntil(
        async () =>
          String(await evaluateGuest("JSON.stringify(window.__draftToolResult)")).includes("1.0.0"),
        { timeout: 15000, timeoutMsg: "批准后未收到工具结果" },
      );
      await evaluateGuest(
        'void window.forge.callTool("version_marker", {}).then(result => { window.__draftDeniedResult = result; }, error => { window.__draftDeniedResult = {error:String(error)}; })',
      );
      await denyV4PermissionWithFeedback("deny draft test");
      await browser.waitUntil(
        async () =>
          Boolean(
            await evaluateGuest(
              "window.__draftDeniedResult?.error || window.__draftDeniedResult?.isError",
            ),
          ),
        { timeout: 15000, timeoutMsg: "拒绝没有回传给原插件" },
      );
      // A real draft has no session parent row; full access must not create a formal task early to bypass the foreign key.
      const draftTabId = await browser
        .$('[data-side-pane-tab-id^="plugin-ui:"]')
        .getAttribute("data-side-pane-tab-id");
      if (!draftTabId) throw new Error("缺少草稿插件标签身份");
      const draftSessionId = decodeURIComponent(draftTabId.split(":")[2]!);
      const readDraftRows = () => {
        const db = new DatabaseSync(
          join(getE2EAppDataPaths().storageRoot, "cli", "db", "db.sqlite"),
          { readOnly: true },
        );
        try {
          return {
            sessions: db
              .prepare("select count(*) as n from session where id = ?")
              .get(draftSessionId)!.n,
            entries: db
              .prepare("select count(*) as n from session_entry where session_id = ?")
              .get(draftSessionId)!.n,
          };
        } finally {
          db.close();
        }
      };
      await evaluateGuest(
        'void window.forge.callTool("version_marker", {}).then(result => { window.__draftFullAccessResult = result; }, error => { window.__draftFullAccessResult = {error:String(error)}; })',
      );
      await waitForV4PermissionDialog();
      // New approvals default to guarded; explicitly choose full access first, then verify the risk confirmation and that the draft is not persisted.
      await browser.$('[data-testid="permission-target-picker"]').click();
      await browser.$('[data-testid="permission-target-yolo"]').click();
      const fullAccess = browser.$('[data-testid="permission-allow-switch"]');
      await fullAccess.click();
      const confirmation = browser.$('[data-testid="yolo-confirmation-dialog"]');
      await confirmation.waitForDisplayed({ timeout: 15000 });
      const confirmGrant = browser.$('[data-testid="yolo-confirmation-confirm"]');
      expect(await confirmGrant.isEnabled()).toBe(false);
      expect((await getV4ConfigProjection()).mode).not.toBe("yolo");
      await browser.$('[data-testid="yolo-confirmation-risk"]').click();
      await confirmGrant.waitForClickable();
      await confirmGrant.click();
      await confirmation.waitForDisplayed({ reverse: true });
      await browser.waitUntil(
        async () =>
          String(await evaluateGuest("JSON.stringify(window.__draftFullAccessResult)")).includes(
            "1.0.0",
          ),
        { timeout: 15000, timeoutMsg: "草稿完全访问审批失败" },
      );
      await browser.waitUntil(async () => (await getV4ConfigProjection()).mode === "yolo", {
        timeout: 10000,
        timeoutMsg: "草稿输入框未同步完全访问",
      });
      expect(readDraftRows()).toEqual({ sessions: 0, entries: 0 });
      await evaluateGuest(
        'void window.forge.callTool("version_marker", {}).then(result => { window.__draftAfterGrantResult = result; })',
      );
      await browser.waitUntil(
        async () =>
          String(await evaluateGuest("JSON.stringify(window.__draftAfterGrantResult)")).includes(
            "1.0.0",
          ),
        { timeout: 15000, timeoutMsg: "授权后再次调用仍被审批阻塞" },
      );
      await step("06a-draft-full-access-without-task");
      await evaluateGuest(
        'window.forge.updateModelContext({content:[{type:"text",text:"draft-plugin-context"}]})',
      );
      expect((await getV4PaneSnapshot()).sessionId).toBe("draft");
      expect((await getV4PaneSnapshot()).rowCount).toBe(0);
      expect(await getV4ComposerText()).toBe("unsent draft text");
      await step("06-main-nav-opens-draft-ui");
      // The draft's right-side market reuses the same page; closing the visible tab does not release the guest.
      await browser.$('[data-side-pane-tab-id^="plugin-ui:"] button').click();
      await openSidePaneMarket();
      await clickPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
      await browser.$('[data-side-pane-tab-id^="plugin-ui:"]').waitForDisplayed();
      expect(await evaluateGuest("window.__draftUiMarker")).toBe("unsaved");
      await browser.execute(() =>
        document
          .querySelector<HTMLButtonElement>('[data-side-pane-tab-id="plugin-market"] button')
          ?.click(),
      );
      // The full view only changes layout; it must not rebuild the draft plugin or lose unsent input.
      for (const mode of ["floating", "normal"]) {
        await browser.$(`[data-testid="${TID_SIDE_PANE_FULL_VIEW_TOGGLE}"]`).click();
        await browser.waitUntil(
          async () =>
            (await browser
              .$(`[data-testid="${TID_SIDE_PANE_FULL_VIEW_HOST}"]`)
              .getAttribute("data-side-pane-full-view-host")) === mode,
          { timeout: 5_000, timeoutMsg: `完整视图未切换到 ${mode}` },
        );
        expect(await evaluateGuest("window.__draftUiMarker")).toBe("unsaved");
      }
      expect(await getV4ComposerText()).toBe("unsent draft text");
      expect((await getV4PaneSnapshot()).rowCount).toBe(0);
      await step("06b-full-view-preserves-draft-ui");
      // Truly switch workspaces so the original pane unloads, then return.
      const draftOther = join(getE2EAppDataPaths().homeDir, "fixtures", "draft-other");
      await mkdir(draftOther, { recursive: true });
      await browser.$('[data-testid="project-section"]').moveTo();
      await browser.$('[data-testid="virtual-project-add"]').click();
      await browser.$('[data-testid="virtual-project-name"]').waitForDisplayed();
      await browser.$('[data-testid="virtual-project-name"]').setValue("draft-other");
      await selectNativeProjectDirectories([draftOther]);
      await browser.$('[data-testid="virtual-project-save"]').click();
      await browser.$('[data-testid="project-folder-trust-confirm"]').waitForDisplayed();
      await browser.$('[data-testid="project-folder-trust-confirm"]').click();
      await startDraftFromProject(draftOther);
      await startDraftFromProject(getE2EAppDataPaths().workspace);
      await waitForV4Pane((snapshot) => snapshot.sessionId === "draft", "没有回到原工作区草稿");
      expect(await evaluateGuest("window.__draftUiMarker")).toBe("unsaved");
      expect(await getV4ComposerText()).toBe("unsent draft text");
      await browser.$('[data-testid="plugin-ui-model-context-chip"]').waitForDisplayed();
      // Leaving and returning to the draft must not create a new guest; the first-send promotion keeps using the original page.
      await openPluginSettings();
      await clickPluginControl("plugin-store-segment-personal");
      await clickPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
      await waitForSandboxReady();
      await waitForV4Pane((snapshot) => snapshot.sessionId === "draft", "市场没有返回根草稿");
      expect(await getV4ComposerText()).toBe("unsent draft text");
      await sendV4Prompt("E2E_PLUGIN_MARKET_SESSION_READY");
      await waitForV4AssistantMessageContaining("plugin-market-session-ready");
      sessionId = (await getV4PaneSnapshot()).sessionId ?? "draft";
      if (!sessionId || sessionId === "draft") throw new Error("草稿没有提升为正式会话");
      expect(sessionId).toBe(draftSessionId);
      expect((await getV4ConfigProjection()).mode).toBe("yolo");
      expect(readDraftRows().sessions).toBe(1);
      await evaluateGuest(
        'void window.forge.callTool("version_marker", {}).then(result => { window.__promotedToolResult = result; })',
      );
      await browser.waitUntil(
        async () =>
          String(await evaluateGuest("JSON.stringify(window.__promotedToolResult)")).includes(
            "1.0.0",
          ),
        { timeout: 15000, timeoutMsg: "首发后权限回退或原插件失效" },
      );
      expect(
        await browser.electron.execute(async (electron, id) => {
          const guest = electron.webContents.fromId(id);
          if (!guest) return false;
          for (const frame of guest.mainFrame.frames) {
            if (
              await frame
                .executeJavaScript('window.__draftUiMarker === "unsaved"')
                .catch(() => false)
            )
              return true;
          }
          return false;
        }, guestId),
      ).toBe(true);
      await step("07-draft-promoted-with-same-guest");

      // Pause the real warmup RPC, then leave with a real navigation; the stale request must not land on the next draft of the same project.
      for (const [boundary, navigateAway] of [
        ["task", () => selectV4TaskById(sessionId!)],
        ["workspace", () => startDraftFromProject(draftOther)],
      ] as const) {
        await selectV4TaskById(sessionId);
        await browser.execute(() => {
          const original = MessagePort.prototype.postMessage;
          const held: Array<() => void> = [];
          const gate = {
            count: 0,
            restore() {
              MessagePort.prototype.postMessage = original;
              held.splice(0).forEach((send) => send());
              delete window.__draftPluginUiCreateGate;
            },
          };
          MessagePort.prototype.postMessage = function (
            this: MessagePort,
            ...args: [unknown, (Transferable[] | StructuredSerializeOptions)?]
          ) {
            const forward = () => Reflect.apply(original, this, args);
            const data = args[0];
            const bytes =
              data instanceof ArrayBuffer
                ? new Uint8Array(data)
                : ArrayBuffer.isView(data)
                  ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                  : null;
            const wire = bytes ? new TextDecoder().decode(bytes) : "";
            if (
              wire.includes("sendConversationCommandV4") &&
              wire.includes('"type":"createSession"')
            ) {
              gate.count++;
              held.push(forward);
            } else forward();
          };
          window.__draftPluginUiCreateGate = gate;
        });
        try {
          await openPluginSettings();
          await clickPluginControl("plugin-store-segment-personal");
          await clickPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
          await browser.waitUntil(
            () => browser.execute(() => Boolean(window.__draftPluginUiCreateGate?.count)),
            { timeout: 15000, timeoutMsg: "未拦住草稿预热" },
          );
          expect(
            await browser.execute(
              (workspacePath) =>
                Boolean(
                  (window as DraftUiWindow)
                    .__forgeSessionStoreE2E!.getState()
                    .getWorkspaceState(workspacePath).pluginUiOpenRequest,
                ),
              getE2EAppDataPaths().workspace,
            ),
          ).toBe(true);
          await navigateAway();
          expect(
            await browser.execute(
              (workspacePath) =>
                (window as DraftUiWindow)
                  .__forgeSessionStoreE2E!.getState()
                  .getWorkspaceState(workspacePath).pluginUiOpenRequest,
              getE2EAppDataPaths().workspace,
            ),
          ).toBeNull();
        } finally {
          await browser.execute(() => window.__draftPluginUiCreateGate?.restore());
        }
        await startDraftFromProject(getE2EAppDataPaths().workspace);
        await waitForV4Pane((snapshot) => snapshot.sessionId === "draft", "未返回新草稿");
        // The launch page recommendation section is controlled by a valid plugin session; the old draftRuntime does not represent V4 warmup readiness.
        if (
          !(await browser
            .$("[data-side-pane-add-tab-trigger]")
            .isDisplayed()
            .catch(() => false))
        )
          await clickPluginControl(TID_SIDE_PANE_TOGGLE);
        await waitForPluginControl("side-pane-ui-recommendations");
        expect(
          await browser
            .$('[data-side-pane-tab-id^="plugin-ui:"]')
            .isDisplayed()
            .catch(() => false),
        ).toBe(false);
        expect(await evaluateGuest("window.__draftUiMarker")).toBe("unsaved");
        await step(`07b-stale-open-cancelled-on-${boundary}`);
      }

      // Session right-side market: the card has an extra 「打开」 ("Open"), opening the UI in the current session's right-side tab.
      await openSidePaneMarket("08-side-pane-launcher");
      await step("09-side-pane-market-open-button");
      await clickPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
      await browser.$('[data-side-pane-tab-id^="plugin-ui:"]').waitForDisplayed({ timeout: 30000 });
      await waitForSandboxReady();
      await step("10-ui-opened-in-session");
      await browser.execute(() => {
        const tab = document.querySelector<HTMLElement>('[data-side-pane-tab-id^="plugin-ui:"]');
        const close = tab?.querySelector<HTMLButtonElement>("button");
        if (!close) throw new Error("UI 面板缺少关闭按钮");
        close.click();
      });
      expect(
        (await getPluginOverview()).installedPlugins.some(
          (plugin) => plugin.id === PLUGIN_LIFECYCLE_ID,
        ),
      ).toBe(true);
      await browser.$('[data-side-pane-tab-id="plugin-market"]').click();
      await openManageView();
      expect(await browser.$$('[role="tab"][id$="-trigger-mcps"]')).toHaveLength(0);
      // The management list loads asynchronously: wait for 「打开」 ("Open") to appear inside the plugin row, avoiding a screenshot of 「加载中」 ("Loading").
      await browser
        .$(
          `[data-testid="plugin-settings-plugin-row"][data-plugin-id="${PLUGIN_LIFECYCLE_ID}"] [data-testid="plugin-store-open-ui"]`,
        )
        .waitForDisplayed({ timeout: 15000 });
      await step("11-side-pane-manage-open-button");
      await clickPluginControl("plugin-store-manage-back");
      await browser.$('[data-side-pane-tab-id="plugin-market"] button').click();

      // Paused inside a project: the market reads and writes the User layer, and with the project override disabled it still shows 「打开」 ("Open") per User; when it cannot open, it prompts and guides to plugin management without rewriting the project override.
      await openPluginSettings();
      await openManageView();
      await selectMainWorkspaceScope();
      await waitForPluginControl("plugin-settings-plugin-row", { pluginId: PLUGIN_LIFECYCLE_ID });
      await setPluginEnabledThroughUi(PLUGIN_LIFECYCLE_ID, false, "manage");
      const { workspace, homeDir } = getE2EAppDataPaths();
      const other = join(homeDir, "fixtures", "other-project");
      await mkdir(other, { recursive: true });
      expect(
        (await getPluginList(workspace, undefined, "user")).plugins.find(
          (plugin) => plugin.id === PLUGIN_LIFECYCLE_ID,
        )?.enabled,
      ).toBe(true);
      expect(
        (await getPluginList(other)).plugins.find((plugin) => plugin.id === PLUGIN_LIFECYCLE_ID)
          ?.enabled,
      ).toBe(true);
      await browser.$('[data-testid="plugin-store-manage-back"]').scrollIntoView();
      await step("12-project-override");
      await clickPluginControl("plugin-store-manage-back");
      await clickPluginControl("plugin-store-segment-personal");
      await openCardDetail();
      expect(
        (await getPluginList()).plugins.find((plugin) => plugin.id === PLUGIN_LIFECYCLE_ID)
          ?.enabled,
      ).toBe(false);
      await waitForPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
      await step("13-paused-main-nav-detail");
      await openSidePaneMarket();
      await step("14-side-pane-project-disabled-open-button");
      await clickPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
      const manageAction = browser.$(
        '//*[@id="spark-toast-host"]//button[normalize-space(.)="插件管理" or normalize-space(.)="Manage plugins"]',
      );
      await manageAction.waitForDisplayed({ timeout: 15000 });
      expect(await browser.$("#spark-toast-host").getText()).toMatch(
        /当前项目已禁用|disabled in this project/,
      );
      expect(
        (await getPluginList()).plugins.find((plugin) => plugin.id === PLUGIN_LIFECYCLE_ID)
          ?.enabled,
      ).toBe(false);
      expect(
        (await getPluginList(workspace, undefined, "user")).plugins.find(
          (plugin) => plugin.id === PLUGIN_LIFECYCLE_ID,
        )?.enabled,
      ).toBe(true);
      expect(await browser.$$('[data-side-pane-tab-id^="plugin-ui:"]')).toHaveLength(0);
      await step("15-project-disabled-guidance");
      await manageAction.click();
      await waitForPluginControl("plugin-settings-plugin-row", { pluginId: PLUGIN_LIFECYCLE_ID });
      await browser.waitUntil(
        async () =>
          (await browser.$('[data-testid="plugin-settings-scope-trigger"]').getText()).includes(
            "SparkProject",
          ),
        { timeout: 10000, timeoutMsg: "引导进入的插件管理没有定位到当前项目" },
      );
      await step("15b-guided-to-project-manage");

      const findLifecycle = (list: Awaited<ReturnType<typeof getPluginList>>) =>
        list.plugins.find((plugin) => plugin.id === PLUGIN_LIFECYCLE_ID);
      // With a project override present, the market switch does not change the effective view; the write completion can only be confirmed against the User view.
      const setUserEnabledThroughSidePaneMarket = async (enabled: boolean) => {
        await clickPluginControl("plugin-store-manage-back");
        await clickPluginControl("plugin-store-segment-personal");
        await clickPluginControl("plugin-store-enabled-switch", { pluginId: PLUGIN_LIFECYCLE_ID });
        await browser.waitUntil(
          async () =>
            findLifecycle(await getPluginList(workspace, undefined, "user"))?.enabled === enabled,
          { timeout: 30000, timeoutMsg: `市场开关没有把 User 写成 ${enabled}` },
        );
      };
      const visibleOpenUiLabel = () =>
        browser.execute((pluginId) => {
          const button = Array.from(
            document.querySelectorAll<HTMLElement>(
              `[data-testid="plugin-store-open-ui"][data-plugin-id="${pluginId}"]`,
            ),
          ).find((element) => element.checkVisibility());
          return button?.textContent?.trim() ?? "";
        }, PLUGIN_LIFECYCLE_ID);

      // User off x project off: 「启用」 ("Enable") and the switch write User at the same layer first; the panel is still blocked by the project override, then it prompts and guides.
      await setUserEnabledThroughSidePaneMarket(false);
      expect(await visibleOpenUiLabel()).toMatch(/启用|Enable/);
      await clickPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
      await manageAction.waitForDisplayed({ timeout: 15000 });
      expect(findLifecycle(await getPluginList(workspace, undefined, "user"))?.enabled).toBe(true);
      expect(findLifecycle(await getPluginList())).toMatchObject({
        enabled: false,
        enabledSource: "workspace",
      });
      expect(await browser.$$('[data-side-pane-tab-id^="plugin-ui:"]')).toHaveLength(0);
      await step("15c-enable-writes-user-then-guides");

      // Regression: the button shows 「启用」 ("Enable") per User; it once used the effective state to decide whether to write User, skipping the write when the project override was enabled.
      // User off x project on: the click must write User, the project override stays enabled, and the panel opens.
      // Without waiting for the sandbox handshake: step 10's page stays in the background, is revoked at step 12's disable and parks in the error state, and reopening the same panel does not auto-rebuild it.
      // This is a known issue, see also docs/issues/plugin-ui-page-lifecycle/01-disabled-page-stays-error-after-reenable.md.
      await manageAction.click();
      await waitForPluginControl("plugin-settings-plugin-row", { pluginId: PLUGIN_LIFECYCLE_ID });
      await setPluginEnabledThroughUi(PLUGIN_LIFECYCLE_ID, true, "manage");
      await setUserEnabledThroughSidePaneMarket(false);
      expect(await visibleOpenUiLabel()).toMatch(/启用|Enable/);
      await clickPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
      await browser.$('[data-side-pane-tab-id^="plugin-ui:"]').waitForDisplayed({ timeout: 30000 });
      expect(findLifecycle(await getPluginList(workspace, undefined, "user"))?.enabled).toBe(true);
      expect(findLifecycle(await getPluginList())).toMatchObject({
        enabled: true,
        enabledSource: "workspace",
      });
      await step("15d-enable-user-with-project-enabled-opens-ui");
      await browser.execute(() => {
        const tab = document.querySelector<HTMLElement>('[data-side-pane-tab-id^="plugin-ui:"]');
        const close = tab?.querySelector<HTMLButtonElement>("button");
        if (!close) throw new Error("UI 面板缺少关闭按钮");
        close.click();
      });
      await browser.$('[data-side-pane-tab-id="plugin-market"]').click();
      await browser.waitUntil(async () => /打开|Open/.test(await visibleOpenUiLabel()), {
        timeout: 10000,
        timeoutMsg: "写入 User 后市场按钮没有变为「打开」",
      });
      // Closing the right-side market tab: the session view stays mounted behind the main navigation, and two markets existing at once would make a testid lookup hit the hidden one.
      // The inactive tab's close button is covered, so click via the DOM.
      await browser.execute(() => {
        const close = document.querySelector<HTMLButtonElement>(
          '[data-side-pane-tab-id="plugin-market"] button',
        );
        if (!close) throw new Error("右侧市场标签缺少关闭按钮");
        close.click();
      });
      await browser
        .$('[data-side-pane-tab-id="plugin-market"]')
        .waitForExist({ reverse: true, timeout: 10000 });

      // Rows on the management page likewise enter details as a whole row, then restore inheritance and uninstall from details.
      await openPluginSettings();
      await openManageView();
      await selectMainWorkspaceScope();
      expect(await browser.$$('[data-testid="plugin-settings-ui-details"]')).toHaveLength(0);
      await waitForPluginControl("plugin-store-open-ui", { pluginId: PLUGIN_LIFECYCLE_ID });
      // The list reloads after switching scopes; wait for the plugin row to appear before clicking.
      await waitForPluginControl("plugin-settings-plugin-row", { pluginId: PLUGIN_LIFECYCLE_ID });
      await browser.execute((pluginId) => {
        const row = document.querySelector(
          `[data-testid="plugin-settings-plugin-row"][data-plugin-id="${pluginId}"] [data-testid="plugin-store-card"]`,
        );
        if (!(row instanceof HTMLElement)) throw new Error("管理页缺少插件行");
        row.click();
      }, PLUGIN_LIFECYCLE_ID);
      await waitForPluginControl("plugin-store-detail");
      await clickPluginControl("plugin-store-reset-config");
      await browser.waitUntil(
        async () => {
          const plugin = (await getPluginList()).plugins.find(
            (item) => item.id === PLUGIN_LIFECYCLE_ID,
          );
          return plugin?.enabled === true && plugin.enabledSource === "user";
        },
        { timeout: 30000, timeoutMsg: "项目配置没有恢复继承全局" },
      );
      await clickPluginControl("plugin-store-item-menu", { pluginId: PLUGIN_LIFECYCLE_ID });
      await step("16-more-menu");
      await browser.keys(["Escape"]);
      // Run the uninstall helper only after the menu finishes closing, otherwise the helper's click toggles the still-closing menu back to closed.
      await browser
        .$('[data-testid="plugin-store-menu-uninstall"]')
        .waitForDisplayed({ reverse: true, timeout: 10000 });
      await uninstallPluginThroughUi(PLUGIN_LIFECYCLE_ID, false);
      await uninstallPluginThroughUi(PLUGIN_LIFECYCLE_ID, true);
    } finally {
      if (recording) {
        const result = await recording.stop({ tailDurationMs: 500 });
        await writeFile(
          join(ARTIFACT_DIR, "plm-ui-001.chapters.json"),
          JSON.stringify(
            { videoPath: result.videoPath, frameCount: result.frameCount, chapters },
            null,
            2,
          ),
        );
      }
    }
  });
});
