/* eslint-disable max-lines -- permission channel registration, the drag floating window, and foreground-app return waits share the same main-process session state */
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { app, BrowserWindow, ipcMain, nativeImage, screen } from "electron";
import { PlatformChannels, type CuaPermissionKind, type Locale } from "@spark/shared";
import {
  cuaHelperBundleFingerprintUnchanged,
  openCuaPermissionOnboarding,
  prepareCuaHelperPermissionDrag,
} from "./cuaAccessibilitySettings.js";
import {
  createCuaPermissionDragPanel,
  createRealCuaPermissionPanelWindow,
  type CuaPermissionDragPanel,
} from "./cuaPermissionDragPanel.js";
import { createSystemSettingsWindowWatcher } from "./cuaSystemSettingsWindowWatcher.js";

const execFileAsync = promisify(execFile);
const MACOS_SYSTEM_SETTINGS_BUNDLE_ID = "com.apple.systempreferences";
// A 1x1 transparent PNG. startDrag on macOS requires a non-empty icon (electron.d.ts: "The image must be non-empty
// on macOS"); it is the fallback when even the bundled Spark icon cannot be read - otherwise startDrag throws and the user cannot drag at all.
const CUA_HELPER_DRAG_ICON_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";
/** Both the drag cursor and the floating-window tile use 64pt, avoiding a huge cursor texture. */
const CUA_DRAG_ICON_SIZE = 64;

/**
 * The Spark icon shared by the drag cursor and the floating-window tile (module-level cache, avoiding a disk read on every drag).
 *
 * `nativeImage.createFromNamedImage("NSApplicationIcon")` cannot be used: it takes the **current host app**'s
 * icon, and under dev the host is Electron.app, so the drag would show Electron's default icon.
 * Instead, read the bundled Spark icon explicitly (electron-builder has packed build/icon.png to resources/icon.png).
 */
let cachedSparkAppIcon: Electron.NativeImage | null = null;

function resolveSparkAppIcon(): Electron.NativeImage {
  if (cachedSparkAppIcon && !cachedSparkAppIcon.isEmpty()) return cachedSparkAppIcon;
  const iconPath = app.isPackaged
    ? join(process.resourcesPath, "icon.png")
    : join(import.meta.dirname, "..", "..", "build", "icon.png");
  const image = nativeImage.createFromPath(iconPath);
  cachedSparkAppIcon = image.isEmpty()
    ? nativeImage.createFromDataURL(CUA_HELPER_DRAG_ICON_DATA_URL)
    : image;
  return cachedSparkAppIcon;
}

interface CuaApplicationReturnOptions {
  openSettings: () => Promise<void>;
  timeoutMs: number;
  signal: AbortSignal;
  resolveFrontmostBundleId?: () => Promise<string | null>;
}

async function resolveFrontmostBundleId(): Promise<string | null> {
  const { stdout: front } = await execFileAsync("/usr/bin/lsappinfo", ["front"], {
    encoding: "utf8",
    timeout: 2_000,
  });
  const asn = front.trim();
  if (!asn) return null;
  const { stdout: info } = await execFileAsync(
    "/usr/bin/lsappinfo",
    ["info", "-only", "bundleid", asn],
    { encoding: "utf8", timeout: 2_000 },
  );
  return info.match(/"CFBundleIdentifier"="([^"]+)"/)?.[1] ?? null;
}

/**
 * Listen to Electron main's app-level window signals, not the origin renderer's DOM focus. When the user initiates from window A and
 * returns to window B, A's original IPC must still advance; the listener is installed before openExternal, closing every race window.
 */
function waitForCuaApplicationReturn({
  openSettings,
  timeoutMs,
  signal,
  resolveFrontmostBundleId: readFrontmostBundleId = resolveFrontmostBundleId,
}: CuaApplicationReturnOptions): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let settingsOpened = false;
    // The LaunchServices query is two subprocess round trips: it may already have read Settings' ASN, only returning the bundle id
    // after the Spark focus edge. Use monotonic sequence numbers to pair "probe started / blurred during probe" with
    // later focus events, neither losing a real return nor resurrecting a stale BrowserWindow.isFocused() snapshot.
    let applicationEventSequence = 0;
    let latestBlurSequence = 0;
    let latestSparkReturnSequence = 0;
    let observedSystemSettingsAfterSequence: number | null = null;
    let activeInspections = 0;
    let inspectionTimer: ReturnType<typeof setTimeout> | undefined;
    let observationTimer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (observationTimer) clearTimeout(observationTimer);
      if (inspectionTimer) clearTimeout(inspectionTimer);
      app.removeListener("browser-window-blur", onBlur);
      app.removeListener("browser-window-focus", onFocus);
      app.removeListener("activate", onFocus);
      app.removeListener("before-quit", onQuit);
      signal.removeEventListener("abort", onAbort);
    };
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error !== undefined) reject(error);
      else resolve();
    };
    const maybeFinishReturn = () => {
      if (
        settingsOpened &&
        observedSystemSettingsAfterSequence !== null &&
        latestSparkReturnSequence > observedSystemSettingsAfterSequence
      )
        finish();
    };
    const scheduleInspection = () => {
      if (settled || activeInspections > 0 || observedSystemSettingsAfterSequence !== null) return;
      if (inspectionTimer) clearTimeout(inspectionTimer);
      inspectionTimer = setTimeout(inspectFrontmost, 150);
    };
    const inspectFrontmost = (forceAtEventBoundary = false) => {
      if (
        settled ||
        observedSystemSettingsAfterSequence !== null ||
        (!forceAtEventBoundary && activeInspections > 0)
      )
        return;
      if (inspectionTimer) {
        clearTimeout(inspectionTimer);
        inspectionTimer = undefined;
      }
      const inspectionStartedAtSequence = applicationEventSequence;
      // Only sampling started within the away interval - "the latest app event is blur and no return focus has been seen" -
      // can establish evidence for this System Settings round-trip. A query triggered by the return focus itself may later
      // read LaunchServices' lagging Settings value, but it must not pair with that focus or clear the timeout.
      const inspectionStartedWhileAway = latestBlurSequence > latestSparkReturnSequence;
      activeInspections += 1;
      void readFrontmostBundleId().then(
        (bundleId) => {
          activeInspections -= 1;
          if (settled) return;
          if (
            bundleId === MACOS_SYSTEM_SETTINGS_BUNDLE_ID &&
            inspectionStartedWhileAway &&
            inspectionStartedAtSequence >= latestBlurSequence
          ) {
            // If another blur arrives during this query, that blur must also precede an acceptable Spark
            // return edge. This rules out an old focus from "switch windows inside Spark first, open Settings later".
            // A LaunchServices result may arrive before the Electron blur is delivered. If the pre-open probe reads
            // Settings first, and a Spark focus/activate happened just before the probe started, treating that old focus as a "return" would misjudge.
            // The probe must start after the latest blur and before the return focus: checking only "once blurred" would still borrow an
            // earlier internal window-switch blur; and a probe started after focus may read LaunchServices' lagging value and permanently
            // clear the timeout. Both kinds of results are ignored and left to the blur-bound / away-interval probe to confirm.
            observedSystemSettingsAfterSequence = Math.max(
              inspectionStartedAtSequence,
              latestBlurSequence,
            );
            // The old timer mistook the machine SLA "is System Settings open" for a user-operation deadline. Clear it as soon as the settings page
            // is confirmed in the foreground; however long the user stays there, return/restart is not lost - only explicit lifecycle signals end it.
            if (observationTimer) {
              clearTimeout(observationTimer);
              observationTimer = undefined;
            }
            maybeFinishReturn();
            return;
          }
          scheduleInspection();
        },
        () => {
          activeInspections -= 1;
          scheduleInspection();
        },
      );
    };
    const onBlur = () => {
      latestBlurSequence = ++applicationEventSequence;
      // The pre-open lsappinfo query may already have sampled Spark but be stuck in the second info subprocess.
      // Reusing the global single-flight would drop a full round trip where Settings opens and returns quickly into a blind window. The blur edge
      // must force-start a time-bound parallel sample; the ordinary 150ms polling stays single-flight, avoiding unbounded concurrency.
      inspectFrontmost(true);
    };
    const onFocus = () => {
      // After System Settings becomes foreground, BrowserWindow.isFocused() may briefly keep its old true.
      // Reading that stale snapshot when the foreground probe completes would misjudge "settings page just opened" as "user already returned".
      // focus/activate always records a sequence number first; if the corresponding Settings probe is still in flight, its delayed return can still
      // prove with the inspection-start snapshot that this is a later edge. The edge may also precede the openExternal resolve.
      latestSparkReturnSequence = ++applicationEventSequence;
      inspectFrontmost();
      maybeFinishReturn();
    };
    const onQuit = () => finish(new Error("Spark quit during CUA permission onboarding"));
    const onAbort = () =>
      finish(signal.reason ?? new Error("CUA permission onboarding origin window closed"));
    observationTimer = setTimeout(
      () =>
        finish(
          new Error(`System Settings did not return to Spark within ${Math.max(1, timeoutMs)}ms`),
        ),
      Math.max(1, timeoutMs),
    );

    app.on("browser-window-blur", onBlur);
    app.on("browser-window-focus", onFocus);
    app.on("activate", onFocus);
    app.on("before-quit", onQuit);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    // All listeners are installed before calling openExternal; from this moment on, poll LaunchServices for the real foreground app.
    // Only after System Settings is actually observed can a later Spark focus advance; internal window switches do not misjudge.
    inspectFrontmost();
    void openSettings().then(
      () => {
        settingsOpened = true;
        maybeFinishReturn();
      },
      (error) => finish(error),
    );
  });
}

function normalizePermissionList(value: unknown): CuaPermissionKind[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const set = new Set<CuaPermissionKind>();
  for (const permission of value) {
    if (permission === "accessibility" || permission === "screen_recording") {
      set.add(permission);
    }
  }
  return [...set];
}

function normalizeOnboardingOperationId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= 128 ? normalized : null;
}

/**
 * Build the floating window (including the snap data source) for one onboarding session.
 *
 * When the watcher cannot get bounds (binary not shipped, build without swiftc, settings page not open, process crashed),
 * `getSettingsBounds` returns null -> the positioner takes the fail-open branch and centers the panel at the screen bottom.
 * Snapping is a visual enhancement and must never become a usability prerequisite for the authorization onboarding.
 */
function createDragPanelForSession(
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  },
  getLocale: () => Locale,
): CuaPermissionDragPanel {
  const watcher = createSystemSettingsWindowWatcher({
    binaryPath: resolveWindowBoundsBinaryPath(),
    logger,
  });
  watcher.start();

  return createCuaPermissionDragPanel({
    createWindow: createRealCuaPermissionPanelWindow({
      BrowserWindow,
      app,
      preloadPath: join(import.meta.dirname, "../preload/cuaPermissionPanel.cjs"),
      rendererDir: join(import.meta.dirname, "../renderer"),
      rendererDevUrl: process.env["ELECTRON_RENDERER_URL"],
    }),
    getDisplayWorkArea: () => screen.getPrimaryDisplay().workArea,
    getSettingsBounds: () => watcher.latest(),
    stopSettingsBounds: () => watcher.stop(),
    getLocale,
    // The tile uses the real Spark icon, matching the icon on that row in System Settings' permission list, so the user can
    // connect "the thing to drag" with "the entry that should appear in the list".
    getIconDataUrl: () =>
      resolveSparkAppIcon()
        .resize({ width: CUA_DRAG_ICON_SIZE, height: CUA_DRAG_ICON_SIZE })
        .toDataURL(),
    logger,
  });
}

/** Production uses extraResources inside the signed package; dev uses the build artifact in the checkout. */
function resolveWindowBoundsBinaryPath(): string {
  const relative = join("macos-window-bounds", "spark-window-bounds");
  return app.isPackaged
    ? join(process.resourcesPath, relative)
    : join(import.meta.dirname, "..", "..", "resources", relative);
}

export function registerCuaPermissionIpcHandlers(options: {
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
  currentApplicationLocale: () => Locale;
}) {
  // operationId is valid only within the same webContents id namespace, preventing another renderer that guesses an id from canceling
  // a participant it does not own. A terminal invoke always deletes it; the destroyed case is still covered by the existing signal path.
  const onboardingControllers = new Map<string, AbortController>();
  const operationKey = (senderId: number, operationId: string) => `${senderId}\0${operationId}`;

  // The verified Helper.app path plus a byte-fingerprint cache. A native file drag must call event.sender.startDrag()
  // *synchronously* inside the dragstart event chain; it cannot wait for async I/O like install/verify (otherwise the OS drag gesture window
  // is missed and the user cannot drag any file out). So warm up with prepare when the floating window mounts, and dragstart only reads the cache plus does a microsecond-scale sync fingerprint check.
  let verifiedHelperAppPath: string | null = null;
  let verifiedHelperFingerprint: string | null = null;
  // The Helper's bundle display name. The floating-window tile shows it rather than a hardcoded string - this value is exactly
  // the name on that row in macOS' permission list (with a Dev suffix under dev), and only when both sides match can the user confirm "what I dragged in is it".
  let verifiedHelperDisplayName: string | null = null;
  // The current session's floating window. After the drag lands it must be told to freeze its position, and since StartDrag and onboarding are two separate
  // handlers, it is shared up at this layer; session terminal states set it back to null.
  let activeDragPanel: CuaPermissionDragPanel | null = null;

  function cacheVerifiedHelper(
    helperAppPath: string,
    verifiedFingerprint: string,
    displayName: string | null,
  ): void {
    verifiedHelperAppPath = helperAppPath;
    verifiedHelperFingerprint = verifiedFingerprint;
    verifiedHelperDisplayName = displayName;
  }

  function clearVerifiedHelper(): void {
    verifiedHelperAppPath = null;
    verifiedHelperFingerprint = null;
    verifiedHelperDisplayName = null;
  }

  async function refreshVerifiedHelperAppPath(): Promise<void> {
    const result = await prepareCuaHelperPermissionDrag({ logger: options.logger });
    if (result.success && result.helperAppPath && result.helperBundleFingerprint) {
      cacheVerifiedHelper(
        result.helperAppPath,
        result.helperBundleFingerprint,
        result.helperDisplayName ?? null,
      );
    } else {
      clearVerifiedHelper();
      options.logger.warn("[cua-permission-onboarding] prepare helper drag failed", result.error);
    }
  }

  // Called when the floating window mounts: asynchronously install+verify and cache the verified path + fingerprint, preparing for later synchronous drags.
  ipcMain.handle(PlatformChannels.PrepareCuaHelperPermissionDrag, async () => {
    await refreshVerifiedHelperAppPath();
    // The fingerprint is main-side synchronous TOCTOU evidence and never crosses IPC back to the renderer.
    return {
      success: verifiedHelperAppPath !== null,
      ...(verifiedHelperAppPath !== null ? { helperAppPath: verifiedHelperAppPath } : {}),
      ...(verifiedHelperDisplayName !== null
        ? { helperDisplayName: verifiedHelperDisplayName }
        : {}),
      ...(verifiedHelperAppPath === null ? { error: "helper drag preparation failed" } : {}),
    };
  });

  ipcMain.on(PlatformChannels.StartCuaHelperPermissionDrag, (event) => {
    const helperAppPath = verifiedHelperAppPath;
    const fingerprint = verifiedHelperFingerprint;
    if (!helperAppPath || !fingerprint) {
      // Not warmed up yet: asynchronous install/verify must never happen here (it would miss the drag gesture). Backfill one in the background so the next drag works;
      // this one is skipped (mounting the floating window already triggered prepare, so normally this path is not reached).
      options.logger.warn(
        "[cua-permission-onboarding] helper drag not prepared yet; verifying in background for next drag",
      );
      void refreshVerifiedHelperAppPath();
      return;
    }
    // TOCTOU gate: between prepare (signature check) and now, a same-UID attacker may overwrite Helper.app, and TCC authorization binds exactly the identity
    // of the dragged-in bundle. Synchronously compare byte fingerprints (ino/ctime/size, ctime not user-rewindable); on mismatch,
    // refuse the drag + clear the cache and re-prepare - never drag a possibly-replaced bundle into Accessibility/Screen Recording.
    // The comparison is synchronous (microsecond-scale) and does not miss the drag gesture.
    if (!cuaHelperBundleFingerprintUnchanged(helperAppPath, fingerprint)) {
      options.logger.warn(
        "[cua-permission-onboarding] cached helper changed since verification; refusing to drag a possibly-tampered bundle",
      );
      clearVerifiedHelper();
      void refreshVerifiedHelperAppPath();
      return;
    }
    const icon = resolveSparkAppIcon().resize({
      width: CUA_DRAG_ICON_SIZE,
      height: CUA_DRAG_ICON_SIZE,
    });
    try {
      // Start the native file drag synchronously - only then does the OS actually drag Helper.app out into System Settings.
      event.sender.startDrag({ file: helperAppPath, icon });
    } catch (error) {
      options.logger.warn(
        "[cua-permission-onboarding] helper drag failed",
        error instanceof Error ? error.message : String(error),
      );
    }
    // The drag has landed: System Settings will pop a modal hint next, and continuing to track the window would make the floating window chase the hint box and get tucked beneath it.
    activeDragPanel?.freezePosition();
    // A later dragend/mouseup would retract the floating window directly (see the handler below); freeze is the backstop when that signal
    // never arrives - at least the floating window stops chasing the system hint box.
    // Refresh the cache in the background (the Helper may be reinstalled/upgraded in the background), keeping the next drag on the latest verified path + fingerprint.
    void refreshVerifiedHelperAppPath();
  });

  // The drag gesture ended - the authorization has landed, and the floating window yields to the settings page and the system's restart hint. Use hide, not destroy:
  // the next permission stage reuses the same window. hide is idempotent, and duplicate dragend/mouseup notifications are harmless.
  ipcMain.on(PlatformChannels.NotifyCuaHelperPermissionDragEnded, () => {
    activeDragPanel?.hide();
  });

  ipcMain.on(PlatformChannels.CancelCuaPermissionOnboarding, (event, payload) => {
    const senderId = event.sender?.id;
    const operationId = normalizeOnboardingOperationId(
      payload && typeof payload === "object"
        ? (payload as Record<string, unknown>).operationId
        : undefined,
    );
    if (!Number.isInteger(senderId) || !operationId) return;
    onboardingControllers
      .get(operationKey(senderId, operationId))
      ?.abort(new Error("CUA permission onboarding surface closed"));
  });

  ipcMain.handle(PlatformChannels.OpenCuaPermissionOnboarding, async (event, payload) => {
    // Open the corresponding System Settings pane directly (no more confirmation dialog, no more Finder tile reveal/animation).
    const payloadRecord =
      payload && typeof payload === "object" ? (payload as Record<string, unknown>) : undefined;
    const operationId = normalizeOnboardingOperationId(payloadRecord?.operationId);
    const requiredPermissions = normalizePermissionList(payloadRecord?.requiredPermissions);
    const originController = new AbortController();
    const sender = event.sender as {
      id?: number;
      isDestroyed?: () => boolean;
      once?: (event: "destroyed", listener: () => void) => void;
      removeListener?: (event: "destroyed", listener: () => void) => void;
    };
    const senderId =
      typeof sender.id === "number" && Number.isInteger(sender.id) ? sender.id : null;
    const participantOperationKey =
      senderId !== null && operationId ? operationKey(senderId, operationId) : null;
    if (participantOperationKey && onboardingControllers.has(participantOperationKey)) {
      return {
        success: false,
        canceled: true,
        error: "duplicate CUA permission onboarding operation id",
      };
    }
    if (participantOperationKey) {
      onboardingControllers.set(participantOperationKey, originController);
    }
    const abortForDestroyedOrigin = () =>
      originController.abort(new Error("CUA permission onboarding origin window closed"));
    if (sender.isDestroyed?.()) abortForDestroyedOrigin();
    else sender.once?.("destroyed", abortForDestroyedOrigin);

    // Lazy creation: the floating window is meaningful only in macOS' actual onboarding flow, and it must be created/destroyed per session (no singleton,
    // avoiding a leftover window from the previous session being reused by the next). It stays null on non-darwin, and every call site short-circuits with ?.
    //
    // Must be wrapped in try/catch: creating the floating window resolves a binary path, spawns the watcher subprocess, and builds a BrowserWindow;
    // an exception from any step must not blow through the whole authorization onboarding - that would leave the user unable to even open the settings page, while without the floating window
    // the settings page still works (the user can drag the .app into the list from Finder themselves). Degradation beats total failure.
    let dragPanel: CuaPermissionDragPanel | null = null;
    if (process.platform === "darwin") {
      try {
        dragPanel = createDragPanelForSession(options.logger, options.currentApplicationLocale);
      } catch (error) {
        options.logger.warn(
          "[cua-permission-onboarding] drag panel unavailable; continuing with settings pane only",
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    activeDragPanel = dragPanel;

    let result: Awaited<ReturnType<typeof openCuaPermissionOnboarding>>;
    try {
      result = await openCuaPermissionOnboarding({
        initialPermission:
          payloadRecord?.initialPermission === "screen_recording"
            ? "screen_recording"
            : "accessibility",
        ...(requiredPermissions !== undefined ? { requiredPermissions } : {}),
        ...(typeof sender.id === "number" && Number.isInteger(sender.id)
          ? { participantKey: `webContents:${sender.id}` }
          : {}),
        signal: originController.signal,
        // Each stage: pop the drag floating window while opening the settings page (the only way the Helper enters the TCC list),
        // and retract it when that stage's wait ends. Terminal cleanup for the whole session is in the finally below.
        openSettingsAndWaitForReturn: async (stage) => {
          try {
            await waitForCuaApplicationReturn({
              ...stage,
              openSettings: async () => {
                await stage.openSettings();
                dragPanel?.show(stage.permission);
              },
            });
          } finally {
            dragPanel?.hide();
          }
        },
        logger: options.logger,
      });
    } finally {
      // Session terminal states (success/cancel/timeout/origin destroyed) always destroy the floating window. The PiP panel once stayed resident out of nowhere
      // for lack of this unconditional cleanup; here it sits in finally, depending on no success path.
      dragPanel?.destroy();
      if (activeDragPanel === dragPanel) activeDragPanel = null;
      sender.removeListener?.("destroyed", abortForDestroyedOrigin);
      if (
        participantOperationKey &&
        onboardingControllers.get(participantOperationKey) === originController
      ) {
        onboardingControllers.delete(participantOperationKey);
      }
    }
    // During onboarding the user may stay in System Settings for a long time; the old signature-verification evidence from stage start must not keep counting as a
    // "verified fingerprint" after return. On success, run a fresh prepare binding verify+fingerprint for the next drag.
    if (result.success) void refreshVerifiedHelperAppPath();
    return result;
  });

  // The 2026-08 audit once deleted Prepare/StartCuaHelperPermissionDrag as dead paths (at that time the renderer had no callers,
  // and permission guidance relied on a native dialog so the Helper entered the TCC list automatically). After the dialog was removed, dragging became
  // the only way for the Helper to enter the permission list, so the two channels were restored above.
}
