import { getPluginSandboxHost } from "./pluginSandbox/index.js";
/* eslint-disable max-lines -- desktop command dispatching shares window and platform context; keeping it together is easier to maintain consistently */
import { readSparkStdioTapDevState, setSparkStdioTapDevEnabled } from "@spark/services/node";
import {
  buildSparkEndpointUrls,
  DEFAULT_SPARK_ENDPOINT_ORIGIN,
  DesktopCommandIds,
  REWARDS_PARTITION,
  TEST_SPARK_ENDPOINT_ORIGIN,
  getCommunityUrlFromConfigs,
  getFeedbackUrlFromConfig,
  normalizeSparkEndpointOrigin,
  PlatformChannels,
  resolveHelpAppConfig,
  resolveSparkEndpointOrigin,
  SPARK_ENV,
  SPARK_PRODUCT_FLAVOR,
  type AppSettings,
  type DesktopCommandId,
  type Locale,
} from "@spark/shared";
import type { MessageBoxOptions } from "electron";
import { app, BrowserWindow, dialog, screen, session, shell } from "electron";
import { toggleOwnedMaximize } from "./desktopOwnedMaximize.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { showAboutDialog } from "./about.js";
import { checkForUpdateMenuClick } from "./autoUpdater.js";
import { resolveCuaOsSupport } from "./cuaOsSupport.js";
import { syncWindowControlsOverlayForZoomLevel } from "./desktopWindowButtonPosition.js";
import {
  DEFAULT_DESKTOP_WINDOW_HEIGHT,
  DEFAULT_DESKTOP_WINDOW_WIDTH,
} from "./desktopWindowSize.js";
import {
  clampDesktopZoomLevel,
  resolveDesktopZoomFactorForLevel,
  resolveDesktopZoomLevelFromFactor,
} from "./desktopZoom.js";
import { exportLogs } from "./exportLogs.js";
import { openResourceManager } from "./resourceManagerWindow.js";
import { isHttpOrHttpsUrl } from "./desktopSafetyPolicy.js";


/** N7: vendor endpoints off is expected, not a failure. */

import { isVendorOffError } from "./vendorOffError.js";

export const HELP_TOGGLE_DEV_TOOLS_MENU_ID = "help.toggle-dev-tools";
export const HELP_TOGGLE_SPARK_STDIO_TAP_MENU_ID = "help.toggle-zcode-stdio-tap";
const SPARK_ENDPOINT_PROMPT_WIDTH = 460;
const SPARK_ENDPOINT_PROMPT_HEIGHT = 210;
const CODING_PLAN_WEBVIEW_PARTITION = "persist:spark-coding-plan";

let crashRestartRequested = false;
let crashRecoveryDialogOpen = false;

const CRASH_RECOVERY_MESSAGES: Record<
  Locale,
  { message: string; detail: string; restart: string; later: string }
> = {
  "zh-CN": {
    message: "The app window has crashed",
    detail: "Restart Spark to continue. All app windows will close. Unsaved changes may be lost.",
    restart: "Restart app",
    later: "Later",
  },
  "en-US": {
    message: "The app window has crashed",
    detail: "Restart Spark to continue. All app windows will close. Unsaved changes may be lost.",
    restart: "Restart app",
    later: "Later",
  },
  "ja-JP": {
    message: "The app window has crashed",
    detail: "Restart Spark to continue. All app windows will close. Unsaved changes may be lost.",
    restart: "Restart app",
    later: "Later",
  },
  "ru-RU": {
    message: "The app window has crashed",
    detail: "Restart Spark to continue. All app windows will close. Unsaved changes may be lost.",
    restart: "Restart app",
    later: "Later",
  },
  "ko-KR": {
    message: "The app window has crashed",
    detail: "Restart Spark to continue. All app windows will close. Unsaved changes may be lost.",
    restart: "Restart app",
    later: "Later",
  },
};

export function restartAppAfterCrash(logger: { info: (...args: unknown[]) => void }) {
  if (crashRestartRequested) return;
  crashRestartRequested = true;
  try {
    logger.info("[crash-recovery] restarting application");
    // After a crash the renderer or Host may fail to complete the exit barrier; on an emergency restart the user chose, exit directly,
    // skipping the normal quit's confirmation and cleanup waits - otherwise the restart button can still hang.
    app.relaunch();
    app.exit(0);
  } catch (error) {
    crashRestartRequested = false;
    throw error;
  }
}

export async function showRendererCrashDialog(options: {
  window: BrowserWindow;
  locale: Locale;
  isQuitting: () => boolean;
  logger: { info: (...args: unknown[]) => void; error: (...args: unknown[]) => void };
}): Promise<void> {
  const { window: win, logger } = options;
  if (crashRecoveryDialogOpen || crashRestartRequested || win.isDestroyed() || options.isQuitting())
    return;
  crashRecoveryDialogOpen = true;
  try {
    const messages = CRASH_RECOVERY_MESSAGES[options.locale];
    if (win.isMinimized()) win.restore();
    win.show();
    const result = await dialog.showMessageBox(win, {
      type: "error",
      title: "Spark",
      message: messages.message,
      detail: messages.detail,
      buttons: [messages.restart, messages.later],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    // While the dialog waits, the user may have closed the window, refreshed, or quit; a stale response must not restart an already-recovered instance.
    if (
      result.response === 0 &&
      !win.isDestroyed() &&
      win.webContents.isCrashed() &&
      !options.isQuitting()
    ) {
      restartAppAfterCrash(logger);
    }
  } catch (error) {
    logger.error("[crash-recovery] recovery dialog failed:", error);
  } finally {
    crashRecoveryDialogOpen = false;
  }
}

function resolveTargetWindow(senderWindow?: BrowserWindow | null) {
  if (senderWindow && !senderWindow.isDestroyed()) {
    return senderWindow;
  }

  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
}
export function updateDesktopZoomLevel(
  targetWindow: BrowserWindow | null | undefined,
  action: "reset" | "in" | "out",
) {
  if (!targetWindow || targetWindow.isDestroyed()) {
    return;
  }

  const currentLevel = resolveDesktopZoomLevelFromFactor(targetWindow.webContents.getZoomFactor());
  const nextLevel =
    action === "reset" ? 0 : clampDesktopZoomLevel(currentLevel + (action === "in" ? 1 : -1));

  // System zoom shortcuts need to work, but zoom must not grow/shrink unbounded and lose control of the UI.
  // Electron zoomLevel's real ratio is 1.2^level; switch to zoomFactor here so every step is uniformly 1.1.
  targetWindow.webContents.setZoomFactor(resolveDesktopZoomFactorForLevel(nextLevel));
  syncWindowControlsOverlayForZoomLevel(targetWindow, nextLevel);
  targetWindow.webContents.send(PlatformChannels.DesktopZoomLevelChanged, { zoomLevel: nextLevel });
  return nextLevel;
}

function showMessageBoxWithOptionalParent(
  parentWindow: BrowserWindow | null | undefined,
  options: MessageBoxOptions,
) {
  return parentWindow
    ? dialog.showMessageBox(parentWindow, options)
    : dialog.showMessageBox(options);
}
async function clearAllDataAndRelaunch(options: {
  credentialsDir: string;
  beforeClearAllData: () => Promise<void>;
  logger: {
    info: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
}) {
  const { response } = await dialog.showMessageBox({
    type: "warning",
    buttons: ["Cancel", "Clear All"],
    defaultId: 0,
    cancelId: 0,
    title: "Clear All Data",
    message: "Clear all data?",
    detail:
      "This deletes ~/.spark/v2 (settings, credentials, logs) and the browser cache (localStorage). It cannot be undone, and the app restarts automatically afterwards.",
  });
  if (response !== 1) {
    return;
  }

  // The old entry called exit directly, skipping the preloaded process teardown; stop the writing side first, then clear v2, avoiding a late write at exit.
  await options.beforeClearAllData();
  await getPluginSandboxHost()?.clearBrowserData();
  const { rm } = await import("node:fs/promises");
  try {
    await rm(options.credentialsDir, { recursive: true, force: true });
    options.logger.info("[clear-all-data] deleted ~/.spark/v2");
  } catch (error) {
    options.logger.error("[clear-all-data] failed to delete ~/.spark/v2:", error);
  }

  for (const win of BrowserWindow.getAllWindows()) {
    try {
      await win.webContents.executeJavaScript("localStorage.clear()");
    } catch {
      // The window may already be destroyed, ignore
    }
  }

  try {
    const session = BrowserWindow.getAllWindows()[0]?.webContents.session;
    if (session) {
      await session.clearStorageData();
      options.logger.info("[clear-all-data] cleared session storage data");
    }
  } catch (error) {
    options.logger.error("[clear-all-data] failed to clear session data:", error);
  }

  app.relaunch();
  app.exit(0);
}

export async function clearCodingPlanWebviewStorage(options: {
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
}) {
  try {
    // The Coding Plan webview uses a separate persistent partition; the default window's session.clearStorageData()
    // does not cover it; sign-out/data cleanup must clear it explicitly, or the old account token would be read by the next official-site first paint.
    await session.fromPartition(CODING_PLAN_WEBVIEW_PARTITION).clearStorageData();
    await session.fromPartition(REWARDS_PARTITION).clearStorageData();
    options.logger.info("[coding-plan-webview] cleared persistent partition storage");
  } catch (error) {
    options.logger.warn(
      "[coding-plan-webview] failed to clear persistent partition storage:",
      error,
    );
  }
}

async function fetchRemoteAppConfig(fetchRemoteConfig?: () => Promise<unknown>): Promise<unknown> {
  if (!fetchRemoteConfig) throw new Error("Help config reader is unavailable");
  return fetchRemoteConfig();
}

export function resolveLocalAppConfigPath(options?: {
  appPath?: string;
  isPackaged?: boolean;
  resourcesPath?: string;
}): string {
  const isPackaged = options?.isPackaged ?? app.isPackaged;
  if (isPackaged) {
    // app.getAppPath() points at resources/app.asar in a production package, and two levels up would misread
    // Contents/config. The bundled config is placed by electron-builder at resources/config, so it must be resolved from resourcesPath.
    return join(options?.resourcesPath ?? process.resourcesPath, "config/default.json");
  }
  return join(options?.appPath ?? app.getAppPath(), "../../config/default.json");
}

async function readLocalAppConfig(readLocalConfig?: () => unknown): Promise<unknown> {
  const localConfigPath = resolveLocalAppConfigPath();
  return readLocalConfig?.() ?? JSON.parse(await readFile(localConfigPath, "utf-8"));
}

async function resolveRemoteAppConfigValue(options: {
  fetchRemoteConfig?: () => Promise<unknown>;
  readLocalConfig?: () => unknown;
  resolveFromConfig: (config: unknown) => string | undefined;
  logPrefix: "feedback" | "community";
  logger: {
    warn: (...args: unknown[]) => void;
  };
}): Promise<string | undefined> {
  try {
    const remoteConfig = await fetchRemoteAppConfig(options.fetchRemoteConfig);
    const remoteResolvedValue = options.resolveFromConfig(remoteConfig);
    if (remoteResolvedValue) {
      return remoteResolvedValue;
    }
  } catch (error) {
    if (isVendorOffError(error)) options.logger.warn(`[${options.logPrefix}] remote config skipped (vendor off)`);
    else options.logger.warn(`[${options.logPrefix}] failed to fetch remote config:`, error);
  }

  try {
    const localConfig = await readLocalAppConfig(options.readLocalConfig);
    const localResolvedValue = options.resolveFromConfig(localConfig);
    if (localResolvedValue) {
      return localResolvedValue;
    }
  } catch (error) {
    options.logger.warn(`[${options.logPrefix}] failed to read local config:`, error);
  }

  return undefined;
}

export async function resolveFeedbackUrl(options: {
  fetchRemoteConfig?: () => Promise<unknown>;
  readLocalConfig?: () => unknown;
  logger: {
    warn: (...args: unknown[]) => void;
  };
}): Promise<string | undefined> {
  return resolveRemoteAppConfigValue({
    ...options,
    logPrefix: "feedback",
    resolveFromConfig: getFeedbackUrlFromConfig,
  });
}

export async function resolveCommunityUrl(options: {
  locale: Locale;
  fetchRemoteConfig?: () => Promise<unknown>;
  readLocalConfig?: () => unknown;
  logger: {
    warn: (...args: unknown[]) => void;
  };
}): Promise<string | undefined> {
  let remoteConfig: unknown;
  try {
    remoteConfig = await fetchRemoteAppConfig(options.fetchRemoteConfig);
  } catch (error) {
    if (isVendorOffError(error)) options.logger.warn("[community] remote config skipped (vendor off)");
    else options.logger.warn("[community] failed to fetch remote config:", error);
  }

  let localConfig: unknown;
  try {
    localConfig = await readLocalAppConfig(options.readLocalConfig);
  } catch (error) {
    options.logger.warn("[community] failed to read local config:", error);
  }

  return getCommunityUrlFromConfigs(remoteConfig, localConfig, options.locale);
}

async function openFeedback(
  logger: { warn: (...args: unknown[]) => void; error: (...args: unknown[]) => void },
  targetWindow?: BrowserWindow | null,
  fetchRemoteConfig?: () => Promise<unknown>,
) {
  let remoteConfig: unknown;
  let localConfig: unknown;
  try {
    remoteConfig = await fetchRemoteAppConfig(fetchRemoteConfig);
  } catch (error) {
    if (isVendorOffError(error)) logger.warn("[feedback] remote config skipped (vendor off)");
    else logger.warn("[feedback] failed to fetch remote config:", error);
  }
  try {
    localConfig = await readLocalAppConfig();
  } catch (error) {
    logger.warn("[feedback] failed to read local config:", error);
  }
  const config = resolveHelpAppConfig(remoteConfig, localConfig);
  if (!config.feedback_use_external_form) {
    resolveTargetWindow(targetWindow)?.webContents.send(PlatformChannels.OpenFeedbackDialog);
    return;
  }
  if (config.feedback_url) await openHelpLinkExternally(config.feedback_url, "feedback");
}

/** Help links may come from remote config: open only http(s) links. */
async function openHelpLinkExternally(url: string, label: string): Promise<void> {
  if (!isHttpOrHttpsUrl(url)) {
    console.warn(`[help] refusing to open a non-http(s) ${label} link`);
    return;
  }
  await shell.openExternal(url);
}

async function openCommunity(
  locale: Locale,
  logger: {
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  },
  fetchRemoteConfig?: () => Promise<unknown>,
) {
  const communityUrl = await resolveCommunityUrl({ locale, logger, fetchRemoteConfig });
  if (!communityUrl) {
    logger.warn("[community] community_urls is missing from both remote and local config");
    return;
  }
  await openHelpLinkExternally(communityUrl, "community");
}

async function promptCustomSparkEndpoint(
  targetWindow: BrowserWindow | null | undefined,
  currentValue: string,
): Promise<string | undefined> {
  return showSparkEndpointPromptWindow({
    currentValue,
    parentWindow: targetWindow && !targetWindow.isDestroyed() ? targetWindow : undefined,
  });
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function buildSparkEndpointPromptHtml(currentValue: string): string {
  const value = escapeHtmlAttribute(currentValue);
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Spark Endpoint</title>
    <style>
      :root { color-scheme: light dark; }
      body { margin: 0; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
      label { display: block; margin-bottom: 8px; font-size: 13px; font-weight: 600; }
      input { box-sizing: border-box; width: 100%; height: 34px; padding: 6px 8px; font: inherit; }
      .hint { margin-top: 8px; color: #6b7280; font-size: 12px; }
      .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
      button { min-width: 78px; height: 30px; font: inherit; }
    </style>
  </head>
  <body>
    <form id="form">
      <label for="endpoint">Spark endpoint origin</label>
      <input id="endpoint" value="${value}" placeholder="http://localhost:8080" spellcheck="false" />
      <div class="hint">Use an http or https origin, for example http://localhost:8080.</div>
      <div class="actions">
        <button id="cancel" type="button">Cancel</button>
        <button type="submit">Save</button>
      </div>
    </form>
    <script>
      const input = document.getElementById("endpoint");
      const submit = (value) => { document.title = "zcode-endpoint-submit:" + encodeURIComponent(value); };
      document.getElementById("form").addEventListener("submit", (event) => {
        event.preventDefault();
        submit(input.value);
      });
      document.getElementById("cancel").addEventListener("click", () => {
        document.title = "zcode-endpoint-cancel";
      });
      input.focus();
      input.select();
    </script>
  </body>
</html>`;
}

function showSparkEndpointPromptWindow(options: {
  currentValue: string;
  parentWindow?: BrowserWindow;
}): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const promptWindow = new BrowserWindow({
      width: SPARK_ENDPOINT_PROMPT_WIDTH,
      height: SPARK_ENDPOINT_PROMPT_HEIGHT,
      parent: options.parentWindow,
      modal: Boolean(options.parentWindow),
      resizable: false,
      minimizable: false,
      maximizable: false,
      title: "Spark Endpoint",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    const finish = (value: string | undefined) => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(value);
      if (!promptWindow.isDestroyed()) {
        promptWindow.close();
      }
    };

    promptWindow.on("closed", () => finish(undefined));
    promptWindow.on("page-title-updated", (event, title) => {
      if (title === "zcode-endpoint-cancel") {
        event.preventDefault();
        finish(undefined);
        return;
      }
      if (!title.startsWith("zcode-endpoint-submit:")) {
        return;
      }
      event.preventDefault();
      finish(decodeURIComponent(title.slice("zcode-endpoint-submit:".length)));
    });

    // Electron menu commands fire in the main process, and calling the renderer's window.prompt may be disabled or unfocused, showing as a dead click.
    // Instead, the main process creates a controlled modal input window, ensuring Custom... always has a visible interaction entry.
    void promptWindow.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        buildSparkEndpointPromptHtml(options.currentValue),
      )}`,
    );
  });
}

async function setSparkEndpointOverride(options: {
  value: string | undefined;
  settingService: { update(patch: { sparkEndpointOrigin?: string | undefined }): Promise<void> };
  onSparkEndpointChanged: () => Promise<void> | void;
  logger: { warn: (...args: unknown[]) => void };
}) {
  if (SPARK_ENV === "production") {
    return;
  }
  const normalized = options.value ? normalizeSparkEndpointOrigin(options.value) : undefined;
  await options.settingService.update({ sparkEndpointOrigin: normalized });
  await options.onSparkEndpointChanged();
}

async function persistDesktopZoomLevel(options: {
  zoomLevel: number;
  logger: { warn: (...args: unknown[]) => void };
  settingService: { update(patch: Pick<AppSettings, "desktopZoomLevel">): Promise<void> };
}) {
  try {
    // Desktop zoom commands used to only change the current BrowserWindow, with no source of recovery after restart.
    // After the command succeeds, write the clamped step into setting.json, so shortcuts, the View menu, and the sidebar menu share one persisted source of truth.
    await options.settingService.update({ desktopZoomLevel: options.zoomLevel });
  } catch (error) {
    options.logger.warn("[desktop-zoom] persist zoom level failed:", error);
  }
}

function toggleSparkStdioTapDevProxy(options: {
  logger: { info: (...args: unknown[]) => void };
  updateSparkStdioTapDevMenuState: () => void;
}) {
  const current = readSparkStdioTapDevState();
  const next = setSparkStdioTapDevEnabled(!current.enabled);
  options.updateSparkStdioTapDevMenuState();
  options.logger.info("[stdio-tap] dev proxy toggled", {
    enabled: next.enabled,
    visible: next.visible,
    logDir: next.logDir,
  });
}

function resolveChangelogUrl(
  locale: Locale,
  endpointOrigin = DEFAULT_SPARK_ENDPOINT_ORIGIN,
): string {
  // The help menu's external link used to have only a fixed English address, so a Chinese UI still landed on the English changelog.
  // Consolidate into the main process, routing by the current app language, avoiding handwritten branches in the menu template drifting apart again later.
  const origin = buildSparkEndpointUrls(endpointOrigin).origin;
  return locale === "zh-CN" ? `${origin}/cn/changelog` : `${origin}/en/changelog`;
}

export async function openChangelog(
  locale: Locale,
  endpointOrigin = DEFAULT_SPARK_ENDPOINT_ORIGIN,
) {
  await openHelpLinkExternally(resolveChangelogUrl(locale, endpointOrigin), "changelog");
}

async function resolveCurrentSparkEndpointOrigin(settingService: {
  get(): Promise<{ sparkEndpointOrigin?: string }>;
  envBaseOrigin?: string | null;
}): Promise<string> {
  const settings = await settingService.get();
  return resolveSparkEndpointOrigin({
    env: SPARK_ENV,
    envBaseOrigin: settingService.envBaseOrigin,
    overrideOrigin: settings.sparkEndpointOrigin,
  });
}

export async function executeDesktopCommand(options: {
  command: DesktopCommandId;
  fetchHelpConfig?: () => Promise<unknown>;
  senderWindow?: BrowserWindow | null;
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
  updateSparkStdioTapDevMenuState: () => void;
  onDesktopZoomChanged?: (zoomLevel: number) => Promise<void> | void;
  onSparkEndpointChanged: () => Promise<void> | void;
  onRelaunchApp: () => Promise<void>;
  beforeClearAllData: () => Promise<void>;
  settingService: {
    get(): Promise<Pick<AppSettings, "sparkEndpointOrigin" | "desktopZoomLevel">>;
    update(
      patch: Partial<Pick<AppSettings, "sparkEndpointOrigin" | "desktopZoomLevel">>,
    ): Promise<void>;
  };
  zcodeEndpointEnvBaseOrigin?: string | null;
  credentialsDir: string;
  currentApplicationLocale: Locale;
  /** Remote-control diagnostics: pull logs from the paired phone and export them (the window id is the command's source window). */
  pullMobileLogs?: (windowId: number | undefined) => Promise<unknown>;
}) {
  const targetWindow = resolveTargetWindow(options.senderWindow);
  options.logger.info(
    `[desktop-command] execute ${options.command} windowId=${targetWindow?.id ?? "<none>"}`,
  );

  switch (options.command) {
    case DesktopCommandIds.NewTask:
      targetWindow?.webContents.send(PlatformChannels.NewTask);
      return;
    case DesktopCommandIds.OpenWorkspace:
      targetWindow?.webContents.send(PlatformChannels.OpenWorkspace);
      return;
    case DesktopCommandIds.CloseActiveContext:
      targetWindow?.webContents.send(PlatformChannels.CloseActiveContextRequest);
      return;
    case DesktopCommandIds.CloseWindow:
      targetWindow?.close();
      return;
    case DesktopCommandIds.MinimizeWindow:
      targetWindow?.minimize();
      return;
    case DesktopCommandIds.ToggleMaximizeWindow:
      if (
        targetWindow &&
        process.platform === "win32" &&
        toggleOwnedMaximize(targetWindow, (bounds) => screen.getDisplayMatching(bounds).workArea)
      ) {
        return;
      }
      if (targetWindow?.isMaximized()) {
        targetWindow.unmaximize();
      } else {
        targetWindow?.maximize();
      }
      return;
    case DesktopCommandIds.ToggleFullScreen:
      if (targetWindow) {
        targetWindow.setFullScreen(!targetWindow.isFullScreen());
      }
      return;
    case DesktopCommandIds.ResetWindowSize:
      if (targetWindow) {
        if (targetWindow.isFullScreen()) targetWindow.setFullScreen(false);
        if (targetWindow.isMaximized()) targetWindow.unmaximize();
        targetWindow.setSize(DEFAULT_DESKTOP_WINDOW_WIDTH, DEFAULT_DESKTOP_WINDOW_HEIGHT, true);
      }
      return;
    case DesktopCommandIds.ResetZoom:
      {
        const nextZoomLevel = updateDesktopZoomLevel(targetWindow, "reset");
        if (nextZoomLevel !== undefined) {
          await persistDesktopZoomLevel({
            zoomLevel: nextZoomLevel,
            logger: options.logger,
            settingService: options.settingService,
          });
          await options.onDesktopZoomChanged?.(nextZoomLevel);
        }
      }
      return;
    case DesktopCommandIds.ZoomIn:
      {
        const nextZoomLevel = updateDesktopZoomLevel(targetWindow, "in");
        if (nextZoomLevel !== undefined) {
          await persistDesktopZoomLevel({
            zoomLevel: nextZoomLevel,
            logger: options.logger,
            settingService: options.settingService,
          });
          await options.onDesktopZoomChanged?.(nextZoomLevel);
        }
      }
      return;
    case DesktopCommandIds.ZoomOut:
      {
        const nextZoomLevel = updateDesktopZoomLevel(targetWindow, "out");
        if (nextZoomLevel !== undefined) {
          await persistDesktopZoomLevel({
            zoomLevel: nextZoomLevel,
            logger: options.logger,
            settingService: options.settingService,
          });
          await options.onDesktopZoomChanged?.(nextZoomLevel);
        }
      }
      return;
    case DesktopCommandIds.ShowAbout:
      await showAboutDialog(targetWindow ?? undefined, options.currentApplicationLocale);
      return;
    case DesktopCommandIds.OpenChangelog:
      await openChangelog(
        options.currentApplicationLocale,
        await resolveCurrentSparkEndpointOrigin({
          ...options.settingService,
          envBaseOrigin: options.zcodeEndpointEnvBaseOrigin,
        }),
      );
      return;
    case DesktopCommandIds.CheckForUpdates:
      // Gate by product identity, not backend environment: a Preview on the production backend likewise has no updater.
      if (false && SPARK_PRODUCT_FLAVOR === "production") { // Spark v145: vendor update check is off
        checkForUpdateMenuClick(targetWindow);
      } else {
        options.logger.info("[auto-update] Preview has the manual update check disabled");
      }
      return;
    case DesktopCommandIds.RelaunchApp:
      await options.onRelaunchApp();
      return;
    case DesktopCommandIds.RestartAfterCrash:
      restartAppAfterCrash(options.logger);
      return;
    case DesktopCommandIds.OpenFeedback:
      await openFeedback(options.logger, targetWindow, options.fetchHelpConfig);
      return;
    case DesktopCommandIds.OpenCommunity:
      await openCommunity(
        options.currentApplicationLocale,
        options.logger,
        options.fetchHelpConfig,
      );
      return;
    case DesktopCommandIds.ExportLogs:
      await exportLogs();
      return;
    case DesktopCommandIds.PullMobileLogs:
      await options.pullMobileLogs?.(targetWindow?.id);
      return;
    case DesktopCommandIds.ToggleDevTools:
      targetWindow?.webContents.toggleDevTools();
      return;
    case DesktopCommandIds.OpenResourceManager:
      openResourceManager();
      return;
    case DesktopCommandIds.ToggleSparkStdioTapDevProxy:
      toggleSparkStdioTapDevProxy({
        logger: options.logger,
        updateSparkStdioTapDevMenuState: options.updateSparkStdioTapDevMenuState,
      });
      return;
    case DesktopCommandIds.SetSparkEndpointProduction:
      await setSparkEndpointOverride({
        value: DEFAULT_SPARK_ENDPOINT_ORIGIN,
        settingService: options.settingService,
        onSparkEndpointChanged: options.onSparkEndpointChanged,
        logger: options.logger,
      });
      return;
    case DesktopCommandIds.SetSparkEndpointTest:
      await setSparkEndpointOverride({
        value: TEST_SPARK_ENDPOINT_ORIGIN,
        settingService: options.settingService,
        onSparkEndpointChanged: options.onSparkEndpointChanged,
        logger: options.logger,
      });
      return;
    case DesktopCommandIds.SetSparkEndpointCustom: {
      const current =
        (await options.settingService.get()).sparkEndpointOrigin ?? DEFAULT_SPARK_ENDPOINT_ORIGIN;
      const value = await promptCustomSparkEndpoint(targetWindow, current);
      if (!value) {
        return;
      }
      try {
        await setSparkEndpointOverride({
          value,
          settingService: options.settingService,
          onSparkEndpointChanged: options.onSparkEndpointChanged,
          logger: options.logger,
        });
      } catch (error) {
        await showMessageBoxWithOptionalParent(targetWindow, {
          type: "error",
          title: "Spark Endpoint",
          message: "Invalid endpoint",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    case DesktopCommandIds.ResetSparkEndpoint:
      await setSparkEndpointOverride({
        value: undefined,
        settingService: options.settingService,
        onSparkEndpointChanged: options.onSparkEndpointChanged,
        logger: options.logger,
      });
      return;
    case DesktopCommandIds.ClearAllData:
      await clearCodingPlanWebviewStorage({ logger: options.logger });
      await clearAllDataAndRelaunch({
        credentialsDir: options.credentialsDir,
        beforeClearAllData: options.beforeClearAllData,
        logger: options.logger,
      });
      return;
    case DesktopCommandIds.ClearCodingPlanWebviewStorage:
      await clearCodingPlanWebviewStorage({ logger: options.logger });
      return;
    case DesktopCommandIds.GetCuaOsSupport:
      return resolveCuaOsSupport();
  }
}
