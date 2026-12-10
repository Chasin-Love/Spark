import { getDatabaseStartupPortPayload } from "./databaseStartupRelay.js";
import { randomUUID } from "node:crypto";
import { release as readPlatformRelease } from "node:os";
import { app, BrowserWindow, Menu, MessageChannelMain, nativeImage } from "electron";
import type { UtilityProcess as ElectronUtilityProcess } from "electron";
import { HostMessageTypes, InternalChannels, PlatformChannels, type Locale } from "@spark/shared";
import { scheduleArmsBrowserPerfLoadNudge } from "./armsBrowserPerfLoadNudge.js";
import { createBrowserWindow, isWindowHeld } from "./desktopWindowChrome.js";
import type { HostInitMessage, WindowBootstrapOptions } from "./desktopHostProcess.js";
import type { StartupWorkspaceWarmupTarget } from "./startupWorkspace.js";
import type { RemoteAssetDirs } from "./desktopRuntimeEnv.js";
import { handleDarwinWindowCloseRequest } from "./desktopDarwinCloseBehavior.js";
import { supportsNativeWindowsRoundedCorners } from "./desktopWindowChromeState.js";
import {
  createWindowsTaskbarOverlayApplier,
  maxWindowUnreadCounts,
  parseWindowUnreadCount,
  renderTaskbarStatusDotPixels,
  syncUnreadBadgeForPlatform,
} from "./unreadBadge.js";
import { attachDesktopWindowSizePersistence, type DesktopWindowSize } from "./desktopWindowSize.js";
import {
  registerMainApplicationWindow,
  unregisterMainApplicationWindow,
} from "./resourceManagerWindow.js";

const DEFAULT_RUNTIME_PROCESS_ENV_WAIT_TIMEOUT_MS = 4_500;

export function createWindow(options: {
  iconPath: string;
  preloadPath: string;
  logger: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
  forceQuitRef: { current: boolean };
  handleBeforeClose?: (win: BrowserWindow, label: string) => boolean;
  windowHostProcessMap: Map<number, ElectronUtilityProcess>;
  spawnHostProcess: (
    win: BrowserWindow,
    label: string,
    // Main uniformly injects forgeBuiltinProviderConfigFilePath at the wrapper layer (only Main knows the Electron install layout),
    // and the window lifecycle only assembles the remaining InitLocal fields.
    initMessage: Omit<HostInitMessage, "forgeBuiltinProviderConfigFilePath">,
  ) => ElectronUtilityProcess;
  disposeHostProcess: (
    child: ElectronUtilityProcess,
    label: string,
    forceKillDelayMs?: number,
  ) => void;
  syncAutoUpdaterStateToWindow: (win: BrowserWindow) => void;
  syncReadyUpdateToWindow: (win: BrowserWindow) => void;
  syncPostUpdateReleaseNotesToWindow: (win: BrowserWindow) => void;
  webRemoteControlManager: { disposeWindow(windowId: number): Promise<void> };
  disposeRemoteWorkspaceSessionsForWindow: (windowId: number, reason: string) => void;
  reattachRemoteWorkspaceSessionsForWindow: (win: BrowserWindow, reason: string) => void;
  bootstrap?: WindowBootstrapOptions;
  agentWarmupTargets?: readonly StartupWorkspaceWarmupTarget[];
  agentSpawnFallbackCwd: string;
  deviceMid: string;
  remoteAssets?: RemoteAssetDirs;
  initialDesktopZoomLevel?: number;
  initialWindowSize?: DesktopWindowSize;
  currentApplicationLocale?: () => Locale;
  /** The Agent reply language Main holds (null = unset); delivered with InitLocal at spawn. Required: missing it would make cold recovery wrongly send the clear announcement. */
  currentReplyLanguage: () => string | null;
  persistWindowSize?: (state: DesktopWindowSize) => Promise<void>;
  /** The async environment collection already started during Main module init; usually done before renderer dom-ready. */
  runtimeProcessEnvPatchPromise?: Promise<Record<string, string>>;
  /** The complete degradation patch computable without executing a shell; still injected into the Local Host on prewarm failure/timeout. */
  runtimeProcessEnvFallbackPatch: Record<string, string>;
  /** Only for the startup gate and test injection; past this time a Local Host must be created fail-open. */
  runtimeProcessEnvWaitTimeoutMs?: number;
  /**
   * The bounded rollout-decision gate before the first Local Host is created.
   *
   * When absent (undefined), no await is triggered at all and the dom-ready handler runs synchronously - guaranteeing zero regression
   * for existing callers and tests. Injected only by desktop main: wait for one rollout decision before spawnLocalHost,
   * avoiding a cold-start snapshot { enabled:false } being baked into the first Host env where a later async success cannot overwrite it.
   */
  awaitFirstHostSpawnDecision?: () => Promise<void>;
  /** Local Host map insertion completed; presentation facts can now be replayed safely. */
  onHostProcessReady?: (windowKey: number) => void;
  resolveBrowserViewOwner?: Parameters<typeof createBrowserWindow>[0]["resolveBrowserViewOwner"];
}) {
  const win = createBrowserWindow({
    iconPath: options.iconPath,
    preloadPath: options.preloadPath,
    bootstrap: {
      restoreSession: options.bootstrap?.restoreSession ?? true,
      supportsSettings: options.bootstrap?.supportsSettings ?? true,
      initialWorkspacePath: options.bootstrap?.initialWorkspacePath,
      initialWorkspacePurpose: options.bootstrap?.initialWorkspacePurpose,
      unavailableWorkspacePath: options.bootstrap?.unavailableWorkspacePath,
    },
    logger: options.logger,
    deviceMid: options.deviceMid,
    initialDesktopZoomLevel: options.initialDesktopZoomLevel,
    initialWindowSize: options.initialWindowSize,
    currentApplicationLocale: options.currentApplicationLocale,
    resolveBrowserViewOwner: options.resolveBrowserViewOwner,
  });
  const label = `local-${win.webContents.id}`;

  if (options.persistWindowSize) {
    attachDesktopWindowSizePersistence(win, options.persistWindowSize, (error) => {
      options.logger.warn("[desktop-window] failed to persist main window size", error);
    });
  }

  if (process.platform === "darwin") {
    win.on("close", (event) => {
      if (
        handleDarwinWindowCloseRequest({
          win,
          forceQuit: options.forceQuitRef.current,
          label,
          logger: options.logger,
        })
      ) {
        event.preventDefault();
      }
    });
  } else if (options.handleBeforeClose) {
    win.on("close", (event) => {
      if (options.handleBeforeClose?.(win, label)) {
        event.preventDefault();
      }
    });
  }

  const wcId = win.webContents.id;
  const browserWindowId = win.id;
  // Resource telemetry uses this to classify the main window's renderer as renderer_main; auxiliary windows and DevTools go to chromium_other.
  registerMainApplicationWindow(wcId);
  let domReadyGeneration = 0;
  let cancelRuntimeProcessEnvWait: (() => void) | null = null;
  scheduleArmsBrowserPerfLoadNudge(win.webContents);
  win.webContents.on("dom-ready", async () => {
    cancelRuntimeProcessEnvWait?.();
    cancelRuntimeProcessEnvWait = null;
    const currentDomReadyGeneration = ++domReadyGeneration;
    options.logger.info(`[createWindow] dom-ready fired (${label})`);

    if (process.platform === "win32" && !win.isDestroyed() && !isWindowHeld(win)) {
      win.show();
      win.focus();
    }

    const oldChild = options.windowHostProcessMap.get(wcId);
    // renderer refresh (reload)
    // used to unconditionally kill the old host process and rebuild it - the host died together with the CLI agent, and the running session vanished outright,
    // which is exactly the root of "session identity volatility". The host/CLI lifecycle belongs to the window, not the
    // renderer load cycle: a reload only needs to attach a new RPC MessagePort to the surviving host
    // (reusing the web remote-control AttachServicePort channel), and the renderer re-subscribes to restore the projection.
    // The old port's ChannelServer reclaims itself when the renderer context's destruction triggers close.
    if (oldChild && oldChild.pid !== undefined) {
      try {
        const startupPayload = getDatabaseStartupPortPayload(oldChild);
        if (!startupPayload) throw new Error("Previous Host startup binding is unavailable");
        const { port1, port2 } = new MessageChannelMain();
        oldChild.postMessage(
          {
            type: HostMessageTypes.AttachServicePort,
            requestId: randomUUID(),
            attachmentId: randomUUID(),
            clientMode: "desktop-continuous",
            scope: { kind: "local" },
          },
          [port2],
        );
        win.webContents.postMessage(InternalChannels.ServicePort, startupPayload, [port1]);
        options.logger.info(
          `[createWindow] renderer reloaded, reattached to existing host (${label}), pid=${oldChild.pid}`,
        );
        options.syncAutoUpdaterStateToWindow(win);
        options.syncReadyUpdateToWindow(win);
        options.syncPostUpdateReleaseNotesToWindow(win);
        options.reattachRemoteWorkspaceSessionsForWindow(win, `${label}:renderer-reload`);
        return;
      } catch (error) {
        options.logger.warn(
          `[createWindow] reattach to existing host failed (${label}), falling back to respawn:`,
          error,
        );
      }
    }
    if (oldChild) {
      options.logger.info(
        `[createWindow] killing previous host process for (${label}), pid=${oldChild.pid ?? "unknown"}`,
      );
      options.disposeHostProcess(oldChild, `${label}:reload`, 150);
    }

    // The bounded rollout-decision gate before the first Local Host is created. Guard with `if` rather than `await cb?.()` -
    // with cb absent no await triggers at all and the async handler finishes synchronously, guaranteeing zero regression for existing callers and tests.
    // Wait only on paths that need to spawn a new Host (the reattach early-exit path already returned above and does not trigger it).
    if (options.awaitFirstHostSpawnDecision) {
      await options.awaitFirstHostSpawnDecision();
    }

    const spawnLocalHost = (runtimeProcessEnvPatch: Record<string, string>) => {
      if (currentDomReadyGeneration !== domReadyGeneration || win.isDestroyed()) {
        return;
      }
      const primaryWarmupTarget = options.agentWarmupTargets?.[0];
      const child = options.spawnHostProcess(win, label, {
        type: HostMessageTypes.InitLocal,
        deviceMid: options.deviceMid,
        workspacePath: primaryWarmupTarget?.workspacePath,
        workspaceIdentity: primaryWarmupTarget?.workspaceIdentity,
        ...(options.agentWarmupTargets && options.agentWarmupTargets.length > 0
          ? { agentWarmupTargets: [...options.agentWarmupTargets] }
          : {}),
        runtimeProcessEnvPatch,
        // The same window background-indexes all restored workspaces, not only the active workspace at startup.
        // The fallback must stay resident with the local Host lifecycle, or a deleted non-active historical directory would spawn repeatedly with a dead cwd.
        agentSpawnFallbackCwd: options.agentSpawnFallbackCwd,
        remoteAssets: options.remoteAssets,
        // The Host's X-Client-Language follows Main's real-time UI language; it arrives in order over the same port as later change messages.
        ...(options.currentApplicationLocale ? { locale: options.currentApplicationLocale() } : {}),
        // Same for the reply language: InitLocal precedes the Host creating services and spawning the CLI, so the CLI never reads "not yet loaded".
        replyLanguage: options.currentReplyLanguage(),
      });
      options.windowHostProcessMap.set(wcId, child);
      options.onHostProcessReady?.(wcId);
      options.syncAutoUpdaterStateToWindow(win);
      options.syncReadyUpdateToWindow(win);
      options.syncPostUpdateReleaseNotesToWindow(win);
      options.reattachRemoteWorkspaceSessionsForWindow(win, `${label}:renderer-ready`);
    };

    if (!options.runtimeProcessEnvPatchPromise) {
      spawnLocalHost(options.runtimeProcessEnvFallbackPatch);
      return;
    }
    let settled = false;
    const waitTimeoutMs =
      options.runtimeProcessEnvWaitTimeoutMs ?? DEFAULT_RUNTIME_PROCESS_ENV_WAIT_TIMEOUT_MS;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const cancelWait = () => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeout) {
        clearTimeout(timeout);
      }
    };
    const completeWait = (runtimeProcessEnvPatch: Record<string, string>) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      if (cancelRuntimeProcessEnvWait === cancelWait) {
        cancelRuntimeProcessEnvWait = null;
      }
      spawnLocalHost(runtimeProcessEnvPatch);
    };
    cancelRuntimeProcessEnvWait = cancelWait;
    timeout = setTimeout(() => {
      options.logger.warn(
        `[createWindow] runtime env prewarm exceeded ${waitTimeoutMs}ms after dom-ready (${label}), using shell-free fallback`,
      );
      completeWait(options.runtimeProcessEnvFallbackPatch);
    }, waitTimeoutMs);
    void options.runtimeProcessEnvPatchPromise.then(completeWait, (error) => {
      options.logger.warn(
        `[createWindow] runtime env prewarm failed (${label}), using shell-free fallback:`,
        error,
      );
      // The old rejection branch passed undefined, and the Host then synchronously ran the same login shell,
      // possibly turning Main's white screen into a Host hang. The Main path always passes the precomputed fallback patch.
      completeWait(options.runtimeProcessEnvFallbackPatch);
    });
  });

  win.on("closed", () => {
    unregisterMainApplicationWindow(wcId);
    cancelRuntimeProcessEnvWait?.();
    cancelRuntimeProcessEnvWait = null;
    options.logger.info(`[createWindow] window closed, killing host process (${label})`);
    const child = options.windowHostProcessMap.get(wcId);
    if (child) {
      options.disposeHostProcess(child, `${label}:window-closed`);
      options.windowHostProcessMap.delete(wcId);
    }
    void options.webRemoteControlManager.disposeWindow(browserWindowId);
    options.disposeRemoteWorkspaceSessionsForWindow(wcId, `${label}:window-closed`);
  });

  return win;
}

export function showCurrentWindowFromDock(primaryWindowCoordinator: {
  ensurePrimaryWindow(reason: string): Promise<void>;
}) {
  if (process.platform === "darwin") {
    app.show();
  }

  void primaryWindowCoordinator.ensurePrimaryWindow("dock-show-current-window");
}

export function focusWorkspaceInExistingWindow(
  path: string,
  windowWorkspaceMap: Map<number, Set<string>>,
  options?: { skipWindowId?: number },
): { activated: boolean; winId?: number } {
  for (const [winId, pathSet] of windowWorkspaceMap) {
    if (options?.skipWindowId === winId) {
      continue;
    }
    if (!pathSet.has(path)) {
      continue;
    }

    const existingWin = BrowserWindow.fromId(winId);
    if (existingWin && !existingWin.isDestroyed()) {
      if (existingWin.isMinimized()) {
        existingWin.restore();
      }
      existingWin.focus();
      existingWin.webContents.send(PlatformChannels.FocusTab, path);
      return { activated: true, winId };
    }

    windowWorkspaceMap.delete(winId);
  }

  return { activated: false };
}

// The Electron-side assembly of the Windows taskbar overlay: pixel rendering lives in unreadBadge.ts (pure logic, unit-testable),
// and here only BrowserWindow enumeration and nativeImage construction happen. Spec: docs/desktop/windows-taskbar-unread-badge.md
const windowsTaskbarOverlayLayout = supportsNativeWindowsRoundedCorners(
  process.platform,
  readPlatformRelease(),
)
  ? "windows-11"
  : "windows-10";

const applyWindowsTaskbarOverlay = createWindowsTaskbarOverlayApplier({
  getAllWindows: () => BrowserWindow.getAllWindows(),
  // Windows always shows the overlay at 16x16. Passing a hard-edged 32px circle for the Shell to scale blurs it,
  // with edges looking notched; provide native 1x(16px) + 2x(32px) pure-red anti-aliased representations here.
  // The label is only for the accessibility description; screen readers still announce the concrete count.
  createBadgeImage: () => {
    const image = nativeImage.createEmpty();
    image.addRepresentation({
      scaleFactor: 1,
      width: 16,
      height: 16,
      buffer: Buffer.from(renderTaskbarStatusDotPixels(1, windowsTaskbarOverlayLayout)),
    });
    image.addRepresentation({
      scaleFactor: 2,
      width: 32,
      height: 32,
      buffer: Buffer.from(renderTaskbarStatusDotPixels(2, windowsTaskbarOverlayLayout)),
    });
    return image;
  },
});

export function syncApplicationUnreadBadge(windowUnreadCountMap: Map<number, number>) {
  const totalUnreadCount = maxWindowUnreadCounts(windowUnreadCountMap);
  syncUnreadBadgeForPlatform({
    platform: process.platform,
    totalUnreadCount,
    setBadgeCount: (count) => {
      app.setBadgeCount(count);
    },
    applyOverlay: applyWindowsTaskbarOverlay,
  });
}

export function handleWindowUnreadCountSync(
  win: BrowserWindow | null,
  payload: unknown,
  windowUnreadCountMap: Map<number, number>,
  logger: { warn: (...args: unknown[]) => void },
) {
  const unreadCount = parseWindowUnreadCount(payload);
  if (unreadCount == null) {
    logger.warn("[sync-window-unread-count] invalid payload:", payload);
    return false;
  }

  if (!win) {
    return false;
  }

  if (unreadCount === 0) {
    windowUnreadCountMap.delete(win.id);
  } else {
    windowUnreadCountMap.set(win.id, unreadCount);
  }
  syncApplicationUnreadBadge(windowUnreadCountMap);
  return true;
}

export function configureDockMenu(getLabel: () => string, onShowCurrentWindow: () => void) {
  if (process.platform !== "darwin" || app.dock == null) {
    return;
  }

  const dockMenu = Menu.buildFromTemplate([
    {
      label: getLabel(),
      click: onShowCurrentWindow,
    },
  ]);

  app.dock.setMenu(dockMenu);
}

export function handleDesktopWindowCloseRequest(options: {
  platform: NodeJS.Platform;
  forceQuit: boolean;
  explicitQuitRequested?: boolean;
  closeToTray?: boolean;
  /**
   * Linux close-to-resident tray capability (spec: docs/desktop/linux-close-to-tray.md).
   * On GNOME and other desktops without StatusNotifierWatcher the tray neither renders nor errors, so the capability must be explicitly confirmed before hiding;
   * a null value takes the safe default "unavailable" and goes through the confirm-exit path, avoiding losing contact after the window hides.
   */
  closeToTraySupported?: boolean;
  isLastWindow: boolean;
  label: string;
  logger: { info: (...args: unknown[]) => void };
  shouldConfirmQuit?: boolean;
  confirmQuit: () => boolean;
  /**
   * Confirmation when only closing the window (not quitting the app): returns the user's choice when this window's Host has items that cannot recover after closing,
   * and true directly when there are none (docs/git/worktree.md section 3.9). Absent means no confirmation needed.
   */
  confirmWindowClose?: () => boolean;
  requestQuit: () => void;
  hideWindow?: () => void;
}) {
  // CR fix: win32 must not short-circuit and drop closeToTraySupported - it carries resolveCloseToTraySupported's
  // merged ruling (Windows = tray instance created successfully). Hiding the window when tray creation failed means losing contact, consistent with the spec's
  // "the close-window branch and the settings-page capability query read the same merged result".
  const canHideToTray =
    (options.platform === "win32" || options.platform === "linux") &&
    options.closeToTraySupported === true;
  if (
    canHideToTray &&
    options.closeToTray &&
    !options.forceQuit &&
    !options.explicitQuitRequested
  ) {
    options.logger.info(`[createWindow] window close hidden to tray (${options.label}); click the tray icon to reopen it`);
    options.hideWindow?.();
    return true;
  }

  if (options.forceQuit) return false;
  if (options.platform === "darwin" || !options.isLastWindow) {
    // Closing the window ends that window's Host; items in flight inside the Host that cannot recover need user confirmation.
    if (options.confirmWindowClose && !options.confirmWindowClose()) {
      options.logger.info(`[createWindow] window close canceled by user (${options.label})`);
      return true;
    }
    return false;
  }

  if (options.shouldConfirmQuit === false) {
    options.logger.info(
      `[createWindow] last window close skipped confirmation, quitting app (${options.label})`,
    );
    options.requestQuit();
    return true;
  }

  if (!options.confirmQuit()) {
    options.logger.info(`[createWindow] last window close canceled by user (${options.label})`);
    return true;
  }

  options.logger.info(
    `[createWindow] last window close confirmed, quitting app (${options.label})`,
  );
  options.requestQuit();
  return true;
}
