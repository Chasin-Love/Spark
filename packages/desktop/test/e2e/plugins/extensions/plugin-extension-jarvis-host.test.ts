// PLM-EXT-JARVISHOST: the host capabilities Jarvis needs (docs/plugins/extension-host.md §18.1, §18.4 Jarvis step 1).
// Isolated HOME: the pure-JS fixture extension e2e-ext-jarvis-host (test/e2e/fixtures/fs/plugins/plugin-extension-jarvis-host/)
// loaded via plugins.dirs. Messages are sent through replay (plugin-extension-jarvis-host-1 in common.json and plugin-extension-jarvis-host.json).
//   a H5 view App scope: open a scope "app" view from nav.primary; after switching to another session in the same workspace and back, the instance id is unchanged;
//     after entering another workspace via the global 「新建任务」 ("New task") and switching back to the original session's workspace, the instance id is still unchanged, and the page has only one tab of this view.
//     Creating a new task enters a new virtual workspace (another sidebar, the tab is not there), so the second session is created in the same workspace via Host's createSession (import history,
//     without calling the model), then switched to from the task list.
//   b H6 ctx.extension.dataPath: equals the CLI's plugin data directory (<E2E HOME>/.spark/cli/plugins/data/<plugin id>), already created before activation.
//   c H9 models.list: lists the E2E provider's models; the label is the model id.
//   d H11 navigation unread marker: 3 on activation; changed to 120 via the view tool (shows 99+), "dot", then cleared.
//   e H12 grants.request: the view tool asks the host to pop the grant dialog; cancel returns an empty level, confirm returns sessions.read, and re-requesting does not pop again.
//   f H8 notifications.show: Main's Notification.show is swapped for a recorder and window focus for a controlled reading (no real notifications pop on the test machine).
//     In sequence: window focused → focused; "Task notifications" off in settings → disabled; details page switch off → muted; all open → pops,
//     title carrying the plugin name prefix; a second one right after → rate-limited; triggering the recorded notification's click → opens that plugin's view.
// Runtime evidence: Main logs (the [extension-host] / [extensions] prefixes and the fixture-written E2E_JARVISHOST_*), and the view tab and page DOM.
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ServiceChannels } from "@spark/shared";
import {
  TID_CONFIRM_DIALOG_CONFIRM,
  TID_EXTENSION_GRANT_DIALOG,
  TID_EXTENSION_PERMISSIONS,
  TID_EXTENSION_PERMISSIONS_ACTION,
  TID_EXTENSION_PERMISSIONS_NOTIFICATIONS,
  TID_NAV_PRIMARY_ITEM,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_NEW_BUTTON,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  setCurrentElectronRendererContentSize,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import { callHandoffHost, installHandoffRpcProbe } from "#e2e/helpers/remote-project-handoff-probe";
import {
  UPSTREAM_MODEL,
  UPSTREAM_PROVIDER_ID,
  UPSTREAM_SECONDARY_MODEL,
} from "#e2e/helpers/upstream-provider";
import {
  createExtensionLog,
  evaluateInViewPage,
  openLauncher,
  readActiveSidePaneTab,
  reloadExtensionsFromCommandCenter,
  waitForViewPage,
  waitForViewPane,
  writePluginDirsConfig,
} from "#e2e/helpers/extension-host-views";
import {
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import {
  capturePluginManualReview,
  openInstalledPluginSettingsDetail,
  openPluginManagementSettings,
  requirePluginManualReview,
  setPluginPresentation,
} from "#e2e/helpers/plugin-management-lifecycle";

const CASE_ID = "PLM-EXT-JARVISHOST";
// WDIO runs with packages/desktop as cwd; paths resolve against cwd and stay valid after the spec is promoted and moved.
const FIXTURE_ROOT = resolve(
  process.cwd(),
  "test/e2e/fixtures/fs/plugins/plugin-extension-jarvis-host",
);
const PLUGIN = "e2e-ext-jarvis-host";
const PLUGIN_ID = `${PLUGIN}@inline`;
const HOME_VIEW = `${PLUGIN_ID}/home`;
const NAV_ITEM = `${PLUGIN_ID}/home`;
const PROMPT = `E2E_EXT_JARVIS_HOST: Reply with exactly "upstream-e2e-ok" and no other text.`;

/** Current workspace path (the Renderer's tab store). */
async function readActiveWorkspacePath(): Promise<string | null> {
  return browser.execute(
    () =>
      (
        window as Window & {
          __forgeTabStoreE2E?: { getState(): { activeWorkspacePath?: string | null } };
        }
      ).__forgeTabStoreE2E?.getState().activeWorkspacePath ?? null,
  );
}

const evidence: Record<string, unknown> = {};
const log = createExtensionLog();

function fixtureHome(): string {
  return join(getE2EAppDataPaths().homeDir, "fixtures", "extension-jarvis-host");
}

/** The extension process pid written by the fixture on activation (a state file next to the plugin directory). */
async function readFixturePid(): Promise<number | null> {
  return readFile(join(fixtureHome(), "e2e-ext-jarvis-host-state.json"), "utf8").then(
    (text) => Number((JSON.parse(text) as { pid?: number }).pid) || null,
    () => null,
  );
}

/** The previous and count of the latest E2E_JARVISHOST_DATA line. */
function parseDataLine(line: string): { previous: number; count: number } {
  return {
    previous: Number(/previous=(\d+)/.exec(line)?.[1]),
    count: Number(/count=(\d+)/.exec(line)?.[1]),
  };
}

async function seedFixture(): Promise<void> {
  const target = fixtureHome();
  await mkdir(target, { recursive: true });
  await cp(join(FIXTURE_ROOT, PLUGIN), join(target, PLUGIN), { recursive: true, force: true });
  await writePluginDirsConfig([join(target, PLUGIN)], [PLUGIN_ID]);
}

async function clickNavItem(itemId: string): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute(
        (itemTestId, id) => {
          const element = document.querySelector<HTMLElement>(
            `[data-testid="${itemTestId}"][data-extension-item="${id}"]`,
          );
          if (!element) return false;
          element.click();
          return true;
        },
        TID_NAV_PRIMARY_ITEM,
        itemId,
      ),
    { timeout: 30000, interval: 300, timeoutMsg: `nav item ${itemId} should be clickable` },
  );
}

interface NavBadgeReading {
  badge: string;
  label: string;
  text: string;
  hasDot: boolean;
}

async function readNavBadge(itemId: string): Promise<NavBadgeReading | null> {
  return browser.execute(
    (itemTestId, id) => {
      const element = document.querySelector<HTMLElement>(
        `[data-testid="${itemTestId}"][data-extension-item="${id}"]`,
      );
      if (!element) return null;
      return {
        badge: element.dataset.extensionBadge ?? "",
        label: element.getAttribute("aria-label") ?? "",
        text: element.textContent ?? "",
        hasDot: Boolean(element.querySelector(".bg-icon-blue")),
      };
    },
    TID_NAV_PRIMARY_ITEM,
    itemId,
  );
}

async function waitForNavBadge(
  itemId: string,
  predicate: (reading: NavBadgeReading) => boolean,
  message: string,
): Promise<NavBadgeReading> {
  let reading: NavBadgeReading | null = null;
  await browser.waitUntil(
    async () => {
      reading = await readNavBadge(itemId);
      return Boolean(reading && predicate(reading));
    },
    { timeout: 30000, interval: 300, timeoutMsg: `${message}: ${JSON.stringify(reading)}` },
  );
  return reading!;
}

/**
 * Call a view tool inside the view page (the page calls via window.forge, the same path as plugin pages).
 * When wait is false, do not wait for the result: grants.request returns only after the dialog closes.
 */
async function callViewTool(
  sandboxId: string,
  name: string,
  args: unknown,
  wait = true,
): Promise<void> {
  const call = `window.forge.callTool(${JSON.stringify(name)}, ${JSON.stringify(args)})`;
  await evaluateInViewPage(sandboxId, wait ? `${call}.then(() => true)` : `(void ${call}, true)`);
}

/** The ConfirmDialog's content layer (by testId). */
async function readDialog(dialogTestId: string): Promise<string | null> {
  return browser.execute((id) => {
    const dialog = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return dialog ? (dialog.innerText ?? "") : null;
  }, dialogTestId);
}

async function waitForDialog(dialogTestId: string, message: string): Promise<string> {
  let text: string | null = null;
  await browser.waitUntil(
    async () => {
      text = await readDialog(dialogTestId);
      return Boolean(text);
    },
    { timeout: 15000, interval: 200, timeoutMsg: message },
  );
  return text!;
}

async function closeDialog(dialogTestId: string, confirm: boolean): Promise<void> {
  if (confirm) {
    await browser.execute(
      (id, confirmTestId) => {
        document
          .querySelector<HTMLElement>(`[data-testid="${id}"] [data-testid="${confirmTestId}"]`)
          ?.click();
      },
      dialogTestId,
      TID_CONFIRM_DIALOG_CONFIRM,
    );
  } else {
    await browser.keys("Escape");
  }
  await browser.waitUntil(async () => (await readDialog(dialogTestId)) === null, {
    timeout: 15000,
    timeoutMsg: `${dialogTestId} should close`,
  });
}

// - H8: notification records and focus readings in Main -

interface RecordedNotification {
  title: string;
  body: string;
  silent: boolean;
}

/** Swap Main's Notification.show for a recorder and make the window focus reading controlled (the real value is used when focused is null). */
async function installMainNotificationProbe(): Promise<void> {
  await browser.electron.execute((electron) => {
    const scope = globalThis as typeof globalThis & {
      __e2eExtNotifications?: Array<InstanceType<typeof electron.Notification>>;
      __e2eFocusOverride?: boolean | null;
      __e2eRestoreNotificationProbe?: () => void;
    };
    if (scope.__e2eRestoreNotificationProbe) return;
    scope.__e2eExtNotifications = [];
    scope.__e2eFocusOverride = null;
    const notificationProto = electron.Notification.prototype;
    const windowProto = electron.BrowserWindow.prototype;
    const originalShow = notificationProto.show;
    const originalFocused = windowProto.isFocused;
    notificationProto.show = function () {
      scope.__e2eExtNotifications!.push(this);
    };
    windowProto.isFocused = function () {
      return scope.__e2eFocusOverride ?? originalFocused.call(this);
    };
    scope.__e2eRestoreNotificationProbe = () => {
      notificationProto.show = originalShow;
      windowProto.isFocused = originalFocused;
      delete scope.__e2eRestoreNotificationProbe;
    };
  });
}

async function setMainFocus(focused: boolean | null): Promise<void> {
  await browser.electron.execute((_electron, value) => {
    (globalThis as typeof globalThis & { __e2eFocusOverride?: boolean | null }).__e2eFocusOverride =
      value;
  }, focused);
}

async function readRecordedNotifications(): Promise<RecordedNotification[]> {
  return browser.electron.execute(() =>
    (
      (
        globalThis as typeof globalThis & {
          __e2eExtNotifications?: Array<{ title: string; body: string; silent: boolean }>;
        }
      ).__e2eExtNotifications ?? []
    ).map((item) => ({ title: item.title, body: item.body, silent: item.silent })),
  );
}

async function clickRecordedNotification(index: number): Promise<void> {
  await browser.electron.execute((_electron, at) => {
    (
      globalThis as typeof globalThis & {
        __e2eExtNotifications?: Array<{ emit(event: string): void }>;
      }
    ).__e2eExtNotifications?.[at]?.emit("click");
  }, index);
}

async function restoreMainNotificationProbe(): Promise<void> {
  await browser.electron
    .execute(() => {
      (
        globalThis as typeof globalThis & { __e2eRestoreNotificationProbe?: () => void }
      ).__e2eRestoreNotificationProbe?.();
    })
    .catch(() => undefined);
}

/** Open a section of the settings page. */
async function openSettingsSection(section: string): Promise<void> {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, {
    timeout: 15000,
    timeoutMsg: "the settings button should be visible",
  });
  await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 15000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, section), {
    timeout: 15000,
    timeoutMsg: `settings should expose the ${section} section`,
  });
}

async function closeSettings(): Promise<void> {
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
    timeout: 15000,
    timeoutMsg: "the settings back button should be visible",
  });
}

/** The switch on the settings page's 「任务通知」 ("Task notifications") row (the global system notification switch): set to checked. */
async function setTaskNotificationSwitch(checked: boolean): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute((wanted) => {
        const label = Array.from(document.querySelectorAll<HTMLElement>("body *")).find(
          (element) =>
            element.childElementCount === 0 &&
            /^(任务通知|Task notifications)$/.test(element.textContent?.trim() ?? ""),
        );
        let row: HTMLElement | null = label ?? null;
        let control: HTMLElement | null = null;
        while (row && !control) {
          control = row.querySelector<HTMLElement>('[role="switch"]');
          row = row.parentElement;
        }
        if (!control) return false;
        if ((control.getAttribute("aria-checked") === "true") !== wanted) control.click();
        return (control.getAttribute("aria-checked") === "true") === wanted;
      }, checked),
    {
      timeout: 15000,
      interval: 300,
      timeoutMsg: `the task notification switch should be ${checked}`,
    },
  );
}

async function readNotificationsSwitch(pluginId: string): Promise<boolean | null> {
  return browser.execute(
    (switchTestId, id) => {
      const element = document.querySelector<HTMLElement>(
        `[data-testid="${switchTestId}"][data-plugin-id="${id}"]`,
      );
      return element ? element.getAttribute("aria-checked") === "true" : null;
    },
    TID_EXTENSION_PERMISSIONS_NOTIFICATIONS,
    pluginId,
  );
}

async function readPermissionActions(pluginId: string): Promise<string[]> {
  return browser.execute(
    (sectionTestId, actionTestId, id) =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          `[data-testid="${sectionTestId}"][data-plugin-id="${id}"] [data-testid="${actionTestId}"]`,
        ),
      ).map((row) => row.dataset.capability ?? ""),
    TID_EXTENSION_PERMISSIONS,
    TID_EXTENSION_PERMISSIONS_ACTION,
    pluginId,
  );
}

describe("PLM-EXT-JARVISHOST Jarvis 要的宿主能力", () => {
  after(async () => {
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR ?? process.cwd(), "plm-ext-jarvishost-evidence.json"),
      JSON.stringify(evidence, null, 2),
    ).catch(() => undefined);
    await restoreMainNotificationProbe();
    await clearAppData();
  });

  it("App 作用域视图、数据目录与模型列表", async function () {
    this.timeout(600000);
    requirePluginManualReview();
    expect(process.env.E2E_PROVIDER_CAPTURE_MODE).toBe("replay");
    await seedFixture();
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: () => log.mark(),
    });
    await prepareV4ConversationE2E();
    await setCurrentElectronRendererContentSize(1400, 900);
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    await log.waitFor(
      (line) => line.includes(`[${PLUGIN_ID}] activated in`),
      "the fixture extension should activate",
      60000,
    );

    // (b) H6: the data directory comes from the CLI's plugins/list and exists before activation.
    const dataLine = await log.waitFor(
      (line) => line.includes("E2E_JARVISHOST_DATAPATH "),
      "the fixture should report its data path",
    );
    const reported = JSON.parse(
      dataLine.slice(dataLine.indexOf("{", dataLine.indexOf("E2E_JARVISHOST_DATAPATH"))),
    ) as {
      dataPath: string;
      isDirectory: boolean;
    };
    evidence.dataPath = reported;
    expect(reported.dataPath).toBe(
      join(getE2EAppDataPaths().homeDir, ".spark", "cli", "plugins", "data", PLUGIN_ID),
    );
    expect(reported.isDirectory).toBe(true);

    // (c) H9: the configured models, the same view as the input box's model selector.
    const modelsLine = await log.waitFor(
      (line) => line.includes("E2E_JARVISHOST_MODELS "),
      "the fixture should report models.list",
      60000,
    );
    expect(modelsLine).toContain("E2E_JARVISHOST_MODELS ok ");
    const okMarker = "E2E_JARVISHOST_MODELS ok ";
    const models = JSON.parse(
      modelsLine.slice(modelsLine.indexOf(okMarker) + okMarker.length),
    ) as Array<{
      id: string;
      providerId: string;
      modelId: string;
      label: string;
      providerName: string;
    }>;
    evidence.models = models;
    expect(models.length).toBeGreaterThan(0);
    expect(models.map((model) => model.id)).toContain(`${UPSTREAM_PROVIDER_ID}/${UPSTREAM_MODEL}`);
    // The second configured model is also in the list (previously asserted only by the sample plugin case PLM-JARVIS-2).
    expect(models.map((model) => model.id)).toContain(
      `${UPSTREAM_PROVIDER_ID}/${UPSTREAM_SECONDARY_MODEL}`,
    );
    for (const model of models) {
      expect(model.id).toBe(`${model.providerId}/${model.modelId}`);
      expect(model.label).toBe(model.modelId);
      expect(model.providerName.length).toBeGreaterThan(0);
    }

    // (a) H5: send a message first to build a formal session, then open the App-scope view from the navigation.
    await sendV4Prompt(PROMPT);
    const session = await waitForV4Pane(
      (snapshot) => Boolean(snapshot.sessionId && snapshot.sessionId !== "draft"),
      "the draft should become a session after the first send",
      60000,
    );
    const sessionId = session.sessionId ?? "";
    evidence.sessionId = sessionId;
    await waitForV4AssistantMessageContaining("deepseek-e2e-ok");
    await clickNavItem(NAV_ITEM);
    const pane = await waitForViewPane(
      HOME_VIEW,
      (item) => item.phase === "running" && item.displayed,
      "the app-scoped view should be running",
    );
    evidence.appPane = pane;
    expect(pane.scope).toBe("app");
    const page = await waitForViewPage(
      HOME_VIEW,
      (item) => item.dataset.ready === "1",
      "the app-scoped view page should render",
    );
    evidence.appPage = page.dataset;
    expect(page.dataset.scope).toBe("app");
    expect(page.dataset.instance).toBe(pane.instance);
    const opened = await log.waitFor(
      (line) => line.includes(`E2E_JARVISHOST_VIEW_OPEN instance=${pane.instance}`),
      "onDidOpen should run for the app-scoped view",
    );
    expect(opened).toContain("scope=app session=none");
    await capturePluginManualReview(CASE_ID, "app-view-zh-CN-zai-light");

    // The second session in the same workspace: created by importing history, no model call; switching to it from the task list changes the focused session, the instance is not rebuilt.
    await installHandoffRpcProbe();
    const workspace = await browser.execute(() => {
      const tabs = (
        window as Window & {
          __forgeTabStoreE2E?: {
            getState(): {
              activeWorkspacePath: string | null;
              activeWorkspaceIdentity: string | null;
            };
          };
        }
      ).__forgeTabStoreE2E!.getState();
      return { path: tabs.activeWorkspacePath!, identity: tabs.activeWorkspaceIdentity };
    });
    const created = await callHandoffHost<{ session: { sessionId: string } }>(
      ServiceChannels.SparkAgent,
      "createSession",
      [
        {
          workspacePath: workspace.path,
          ...(workspace.identity ? { workspaceIdentity: workspace.identity } : {}),
          persistence: "immediate",
          importedHistory: {
            source: "claudeCode",
            title: "E2E_JARVISHOST_SECOND_SESSION",
            messages: [
              { role: "user", content: "E2E_JARVISHOST_SECOND_SESSION" },
              { role: "assistant", content: "second session for the app-scoped view check" },
            ],
          },
        },
      ],
    );
    const secondSessionId = created.session.sessionId;
    evidence.secondSessionId = secondSessionId;
    await callHandoffHost(ServiceChannels.SparkTask, "resumeTask", [
      { taskId: secondSessionId, workspacePath: workspace.path },
    ]);
    await selectV4TaskById(secondSessionId, 30000);
    await browser.pause(1500);
    const afterSecond = await waitForViewPane(
      HOME_VIEW,
      (item) => item.phase === "running",
      "the app-scoped view should stay after switching to another session",
    );
    evidence.afterSecond = afterSecond;
    expect(afterSecond.instance).toBe(pane.instance);
    // Switch back to the original session: the instance is still unchanged.
    await selectV4TaskById(sessionId);
    await waitForV4Pane((snapshot) => snapshot.sessionId === sessionId, "back to the session");
    await browser.pause(1500);
    const afterSwitch = await waitForViewPane(
      HOME_VIEW,
      (item) => item.phase === "running",
      "the app-scoped view should stay after switching sessions",
    );
    evidence.afterSwitch = afterSwitch;
    expect(afterSwitch.instance).toBe(pane.instance);
    // Switching workspaces (§18.1 H5 "kept across workspaces"): the global 「新建任务」 ("New task") enters a new virtual workspace, the tab moves along, the instance is not rebuilt;
    // then switch back to the original session from the task list (back to the original workspace), the instance is still unchanged.
    await clickTestIdByDom(TID_TASK_NEW_BUTTON, {
      timeout: 15000,
      timeoutMsg: "the global new task button should be visible",
    });
    let otherWorkspace = "";
    await browser.waitUntil(
      async () => {
        otherWorkspace = (await readActiveWorkspacePath()) ?? "";
        return Boolean(otherWorkspace) && otherWorkspace !== workspace.path;
      },
      { timeout: 30000, timeoutMsg: "the global new task should enter another workspace" },
    );
    evidence.otherWorkspace = otherWorkspace;
    await browser.pause(1500);
    const afterWorkspace = await waitForViewPane(
      HOME_VIEW,
      (item) => item.phase === "running",
      "the app-scoped view should move to the other workspace",
    );
    evidence.afterWorkspace = afterWorkspace;
    expect(afterWorkspace.instance).toBe(pane.instance);
    await selectV4TaskById(sessionId);
    await browser.waitUntil(async () => (await readActiveWorkspacePath()) === workspace.path, {
      timeout: 30000,
      timeoutMsg: "selecting the first session should return to its workspace",
    });
    await waitForV4Pane((snapshot) => snapshot.sessionId === sessionId, "back to the session");
    await browser.pause(1500);
    const afterWorkspaceBack = await waitForViewPane(
      HOME_VIEW,
      (item) => item.phase === "running" && item.displayed,
      "the app-scoped view should come back with the first workspace",
    );
    evidence.afterWorkspaceBack = afterWorkspaceBack;
    expect(afterWorkspaceBack.instance).toBe(pane.instance);
    // The tab lives only in the current workspace's sidebar: the page has only one tab of this view.
    const paneCount = await browser.execute(
      (viewId) => document.querySelectorAll(`[data-extension-view-id="${viewId}"]`).length,
      HOME_VIEW,
    );
    evidence.paneCountAfterWorkspaceBack = paneCount;
    expect(paneCount).toBe(1);
    const opens = (await log.lines()).filter((line) => line.includes("E2E_JARVISHOST_VIEW_OPEN"));
    evidence.viewOpens = opens;
    expect(opens).toHaveLength(1);
    await setPluginPresentation({ locale: "en-US", theme: "zai-dark", width: 1400, height: 900 });
    await capturePluginManualReview(CASE_ID, "app-view-en-US-zai-dark");
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    // (d) H11: the nav entry's unread marker. The extension sets it to 3 on activation.
    const initialBadge = await waitForNavBadge(
      NAV_ITEM,
      (reading) => reading.badge === "3",
      "the nav item should show the badge set on activation",
    );
    evidence.initialBadge = initialBadge;
    expect(initialBadge.text).toContain("3");
    expect(initialBadge.label).toContain("3 条未读");
    const sandbox = afterSwitch.sandbox ?? "";
    await callViewTool(sandbox, "setBadge", { badge: 120 });
    const cappedBadge = await waitForNavBadge(
      NAV_ITEM,
      (reading) => reading.badge === "120",
      "the nav badge should update to 120",
    );
    expect(cappedBadge.text).toContain("99+");
    await callViewTool(sandbox, "setBadge", { badge: "dot" });
    const dotBadge = await waitForNavBadge(
      NAV_ITEM,
      (reading) => reading.badge === "dot",
      "the nav badge should become a dot",
    );
    evidence.dotBadge = dotBadge;
    expect(dotBadge.hasDot).toBe(true);
    expect(dotBadge.label).toContain("有新内容");
    await capturePluginManualReview(CASE_ID, "nav-badge-dot-zh-CN-zai-light");
    await callViewTool(sandbox, "setBadge", { badge: 5 });
    await setPluginPresentation({ locale: "en-US", theme: "zai-dark", width: 1400, height: 900 });
    const englishBadge = await waitForNavBadge(
      NAV_ITEM,
      (reading) => reading.badge === "5" && reading.label.includes("5 unread"),
      "the nav badge should be localized",
    );
    evidence.englishBadge = englishBadge;
    await capturePluginManualReview(CASE_ID, "nav-badge-count-en-US-zai-dark");
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    await callViewTool(sandbox, "setBadge", { badge: null });
    const cleared = await waitForNavBadge(
      NAV_ITEM,
      (reading) => reading.badge === "",
      "the nav badge should clear",
    );
    expect(cleared.hasDot).toBe(false);
    expect(cleared.label).not.toContain("·");

    // (e) H12: the view asks the host to pop the grant dialog. Cancel is not an error; it returns an empty level.
    const grantLines = async () =>
      (await log.lines()).filter((line) => line.includes("E2E_JARVISHOST_GRANTS "));
    await callViewTool(sandbox, "requestGrants", {}, false);
    const dialogText = await waitForDialog(
      TID_EXTENSION_GRANT_DIALOG,
      "grants.request should open the consent dialog",
    );
    evidence.grantDialog = dialogText;
    expect(dialogText).toContain(`允许「${PLUGIN}」读取会话？`);
    await capturePluginManualReview(CASE_ID, "grants-request-dialog-zh-CN-zai-light");
    await closeDialog(TID_EXTENSION_GRANT_DIALOG, false);
    await browser.waitUntil(async () => (await grantLines()).length === 1, {
      timeout: 15000,
      timeoutMsg: "grants.request should return after cancelling",
    });
    expect((await grantLines())[0]).toContain("E2E_JARVISHOST_GRANTS ok granted=");
    expect((await grantLines())[0]).not.toContain("sessions.read");
    // Confirm: returns sessions.read.
    await callViewTool(sandbox, "requestGrants", {}, false);
    await waitForDialog(TID_EXTENSION_GRANT_DIALOG, "grants.request should ask again");
    await closeDialog(TID_EXTENSION_GRANT_DIALOG, true);
    await browser.waitUntil(async () => (await grantLines()).length === 2, {
      timeout: 15000,
      timeoutMsg: "grants.request should return after granting",
    });
    expect((await grantLines())[1]).toContain("E2E_JARVISHOST_GRANTS ok granted=sessions.read");
    // Already granted: no dialog pops, it returns directly.
    await callViewTool(sandbox, "requestGrants", {});
    await browser.waitUntil(async () => (await grantLines()).length === 3, {
      timeout: 15000,
      timeoutMsg: "grants.request should return at once when already granted",
    });
    expect((await grantLines())[2]).toContain("E2E_JARVISHOST_GRANTS ok granted=sessions.read");
    expect(await readDialog(TID_EXTENSION_GRANT_DIALOG)).toBeNull();
    evidence.grantResults = await grantLines();
    evidence.grantRelayLog = (await log.lines()).filter((line) => line.includes("grants.request"));
    expect(dialogText).toContain("系统通知");
    expect((await grantLines())[1]).toContain("granted=sessions.read,notifications");

    // (f) H8: system notifications. Each time the view tool notify calls notifications.show, read the result in the logs.
    await installMainNotificationProbe();
    const notifyResults = async () =>
      (await log.lines()).filter((line) => line.includes("E2E_JARVISHOST_NOTIFY "));
    const notify = async (args: Record<string, unknown>) => {
      const before = (await notifyResults()).length;
      const current = await waitForViewPane(
        HOME_VIEW,
        (item) => item.phase === "running" && Boolean(item.sandbox),
        "the view should be running before notify",
      );
      await waitForViewPage(HOME_VIEW, (item) => item.dataset.ready === "1", "view page ready");
      await callViewTool(current.sandbox ?? "", "notify", args);
      await browser.waitUntil(async () => (await notifyResults()).length > before, {
        timeout: 15000,
        timeoutMsg: "notifications.show should return",
      });
      return (await notifyResults()).at(-1)!;
    };
    // Window focused: does not pop.
    await setMainFocus(true);
    expect(await notify({})).toContain(
      'E2E_JARVISHOST_NOTIFY ok {"shown":false,"reason":"focused"}',
    );
    await setMainFocus(false);
    // 「任务通知」 ("Task notifications") off in settings: does not pop.
    await openSettingsSection("general");
    await setTaskNotificationSwitch(false);
    await closeSettings();
    expect(await notify({})).toContain(
      'E2E_JARVISHOST_NOTIFY ok {"shown":false,"reason":"disabled"}',
    );
    await openSettingsSection("general");
    await setTaskNotificationSwitch(true);
    await closeSettings();
    // Details page switch (on by default) turned off: does not pop, and recent actions gains a row.
    await openPluginManagementSettings();
    await openInstalledPluginSettingsDetail(PLUGIN_ID);
    await browser.waitUntil(async () => (await readNotificationsSwitch(PLUGIN_ID)) === true, {
      timeout: 15000,
      timeoutMsg: "the notifications switch should default to on",
    });
    await capturePluginManualReview(CASE_ID, "notifications-switch-zh-CN-zai-light");
    await setPluginPresentation({ locale: "en-US", theme: "zai-dark", width: 1400, height: 900 });
    await capturePluginManualReview(CASE_ID, "notifications-switch-en-US-zai-dark");
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    await browser.execute(
      (switchTestId, id) =>
        document
          .querySelector<HTMLElement>(`[data-testid="${switchTestId}"][data-plugin-id="${id}"]`)
          ?.click(),
      TID_EXTENSION_PERMISSIONS_NOTIFICATIONS,
      PLUGIN_ID,
    );
    await browser.waitUntil(async () => (await readNotificationsSwitch(PLUGIN_ID)) === false, {
      timeout: 15000,
      timeoutMsg: "the notifications switch should turn off",
    });
    await browser.waitUntil(
      async () => (await readPermissionActions(PLUGIN_ID)).includes("grants.notifications.off"),
      { timeout: 15000, timeoutMsg: "recent actions should show the switch change" },
    );
    await closeSettings();
    expect(await notify({})).toContain('E2E_JARVISHOST_NOTIFY ok {"shown":false,"reason":"muted"}');
    await openPluginManagementSettings();
    await openInstalledPluginSettingsDetail(PLUGIN_ID);
    await browser.execute(
      (switchTestId, id) =>
        document
          .querySelector<HTMLElement>(`[data-testid="${switchTestId}"][data-plugin-id="${id}"]`)
          ?.click(),
      TID_EXTENSION_PERMISSIONS_NOTIFICATIONS,
      PLUGIN_ID,
    );
    await browser.waitUntil(async () => (await readNotificationsSwitch(PLUGIN_ID)) === true, {
      timeout: 15000,
      timeoutMsg: "the notifications switch should turn back on",
    });
    await closeSettings();
    // All open: pops; the host prefixes the title with the plugin name, muted.
    expect(await notify({ view: "home" })).toContain('E2E_JARVISHOST_NOTIFY ok {"shown":true}');
    const recorded = await readRecordedNotifications();
    evidence.recordedNotifications = recorded;
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      title: `${PLUGIN}：E2E title`,
      body: "E2E body",
      silent: true,
    });
    // A second one right after: rate-limited, does not pop.
    expect(await notify({})).toContain(
      'E2E_JARVISHOST_NOTIFY ok {"shown":false,"reason":"rate-limited"}',
    );
    expect(await readRecordedNotifications()).toHaveLength(1);
    // Notification clicked: opens the view the plugin declares (switch to the launch page first, proving the click opened it).
    await openLauncher();
    const beforeClick = await readActiveSidePaneTab();
    evidence.activeTabBeforeClick = beforeClick;
    expect(beforeClick).not.toBe(`extension-view:${HOME_VIEW}`);
    await clickRecordedNotification(0);
    await browser.waitUntil(
      async () => (await readActiveSidePaneTab()) === `extension-view:${HOME_VIEW}`,
      { timeout: 15000, timeoutMsg: "clicking the notification should open the plugin view" },
    );
    evidence.notificationClickLog = await log.waitFor(
      (line) => line.includes("[extension-slots] notification click"),
      "the renderer should log the notification click",
    );
    expect(String(evidence.notificationClickLog)).toContain('"opened":true');
    evidence.notifyResults = await notifyResults();
    evidence.notificationLogs = (await log.lines()).filter(
      (line) => line.includes("notifications.show") || line.includes("show-extension-notification"),
    );
    // The logs carry neither the title nor the body.
    expect(JSON.stringify(evidence.notificationLogs)).not.toContain("E2E title");
    expect(JSON.stringify(evidence.notificationLogs)).not.toContain("E2E body");
    await setMainFocus(null);
  });

  // The host behaviors below were previously asserted only by the sample plugin cases PLM-JARVIS-1 and 2 (Jarvis is an App-scope view, stores data, requests full access).
  it("换代后的 App 作用域视图、App 重启后的数据目录、经 grants.request 申请完全访问", async function () {
    this.timeout(600000);
    requirePluginManualReview();

    // (h) Kill the extension process: the App-scope view rebuilds at the new generation (new instance id), and the page becomes ready again.
    await clickNavItem(NAV_ITEM);
    const before = await waitForViewPane(
      HOME_VIEW,
      (item) => item.phase === "running" && item.displayed,
      "the app-scoped view should be open before the kill",
    );
    const pid = await readFixturePid();
    expect(pid).toBeGreaterThan(0);
    process.kill(pid!, "SIGKILL");
    const rebuilt = await waitForViewPane(
      HOME_VIEW,
      (item) => Number(item.gen) > Number(before.gen) && item.phase === "running",
      "the app-scoped view should be rebuilt by the new generation",
      90000,
    );
    evidence.appViewAfterKill = { before, rebuilt };
    expect(rebuilt.scope).toBe("app");
    expect(rebuilt.instance).not.toBe(before.instance);
    await waitForViewPage(
      HOME_VIEW,
      (page) => page.dataset.ready === "1",
      "the rebuilt app-scoped view page should be ready",
    );
    await capturePluginManualReview(CASE_ID, "app-view-after-kill-zh-CN-zai-light");

    // (i) H6: after restarting the app, the data written last time is still in dataPath (the previous read on activation equals the count from before the restart).
    const beforeRestart = parseDataLine(
      (await log.lines()).filter((line) => line.includes("E2E_JARVISHOST_DATA ")).at(-1) ?? "",
    );
    evidence.dataBeforeRestart = beforeRestart;
    expect(beforeRestart.count).toBeGreaterThanOrEqual(2);
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: () => log.mark(),
    });
    await prepareV4ConversationE2E();
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });
    const afterRestartLine = await log.waitFor(
      (line) => line.includes("E2E_JARVISHOST_DATA "),
      "the fixture should read its data after the App restarts",
      90000,
    );
    evidence.dataAfterRestart = afterRestartLine;
    expect(parseDataLine(afterRestartLine)).toEqual({
      previous: beforeRestart.count,
      count: beforeRestart.count + 1,
    });

    // (j) H12 + full access: after the manifest is changed to request sessions.fullAccess and the 「重新加载扩展」 ("Reload extension") command runs, it returns to pending grant; the view asks the host
    // via grants.request to pop the grant dialog, whose body writes full access as its own row; the level returned after confirming includes full access.
    const manifestPath = join(fixtureHome(), PLUGIN, ".forge-plugin", "plugin.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      extension: { grants: string[] };
    };
    manifest.extension.grants = ["sessions.fullAccess", "notifications"];
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const beforeReload = (await log.lines()).length;
    await reloadExtensionsFromCommandCenter();
    await browser.waitUntil(
      async () =>
        (await log.lines())
          .slice(beforeReload)
          .some((line) => line.includes(`[${PLUGIN_ID}] activated in`)),
      { timeout: 90000, interval: 500, timeoutMsg: "the fixture should activate after reloading" },
    );
    await clickNavItem(NAV_ITEM);
    const view = await waitForViewPane(
      HOME_VIEW,
      (item) => item.phase === "running" && item.displayed && Boolean(item.sandbox),
      "the view should be running after reloading",
      60000,
    );
    await waitForViewPage(HOME_VIEW, (page) => page.dataset.ready === "1", "view page ready");
    const grantLines = async () =>
      (await log.lines())
        .slice(beforeReload)
        .filter((line) => line.includes("E2E_JARVISHOST_GRANTS "));
    await callViewTool(view.sandbox ?? "", "requestGrants", {}, false);
    const fullDialog = await waitForDialog(
      TID_EXTENSION_GRANT_DIALOG,
      "grants.request should ask for full access",
    );
    evidence.fullAccessGrantDialog = fullDialog;
    expect(fullDialog).toContain(`允许「${PLUGIN}」读取和操作会话？`);
    expect(fullDialog).toContain("完全访问：插件可以把它项目里的会话切到完全访问");
    expect(fullDialog).toContain("系统通知");
    await capturePluginManualReview(CASE_ID, "grants-request-full-access-zh-CN-zai-light");
    await closeDialog(TID_EXTENSION_GRANT_DIALOG, true);
    await browser.waitUntil(async () => (await grantLines()).length === 1, {
      timeout: 15000,
      timeoutMsg: "grants.request should return after granting full access",
    });
    evidence.fullAccessGrantResult = (await grantLines())[0];
    expect((await grantLines())[0]).toContain(
      "E2E_JARVISHOST_GRANTS ok granted=sessions.fullAccess,notifications",
    );
  });
});
