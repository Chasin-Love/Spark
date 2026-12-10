/* oxlint-disable eslint(max-lines) -- UnifiedBrowserView centrally maintains the stable webview's navigation, events and guest lifecycle; the horizontal-scroll chain has sunk into its own hook. */
import { browserSearchTemplate } from "@/lib/browserSearchEngine.js";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  BrowserViewScreenshotSurfacePreparePayload,
  EmbeddedBrowserViewportPreference,
} from "@spark/shared";
import { browserPreviewSourceUrl, EmbeddedBrowserWebviewChannels } from "@spark/shared";
import { cn } from "@/components/lib/utils.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useWebElementPicker } from "@/hooks/useWebElementPicker.js";
import type { WebElementRect } from "@/lib/webElementContext.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { BrowserSiteSettingsEntry } from "@/browser-use/BrowserSiteSettingsEntry.js";
import { BrowserToolbar } from "@/EmbeddedBrowserPaneParts.js";
import { useBrowserPageExport } from "@/browser-use/useBrowserPageExport.js";
import { captureBrowserElementScreenshot } from "@/browser-use/browserElementScreenshot.js";
import { BrowserDesignInspector } from "@/browser-use/BrowserDesignInspector.js";
import { BrowserDesignToolbar } from "@/browser-use/BrowserDesignToolbar.js";
import { useBrowserDesignMode } from "@/browser-use/useBrowserDesignMode.js";
import { useBrowserFileLiveReload } from "@/browser-use/useBrowserFileLiveReload.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { EmbeddedBrowserPermissionPrompts } from "@/browser-use/EmbeddedBrowserPermissionPrompts.js";
import { BrowserViewportSurface } from "@/browser-use/BrowserViewportSurface.js";
import { BrowserViewportToolbar } from "@/browser-use/BrowserViewportToolbar.js";
import { useBrowserResizeOperationWarning } from "@/browser-use/useBrowserResizeOperationWarning.js";
import { useBrowserScreenshotSurfaceReady } from "@/browser-use/useBrowserScreenshotSurfaceReady.js";
import { useEmbeddedBrowserWheelChain } from "@/browser-use/useEmbeddedBrowserWheelChain.js";
import { useDesktopZoomFactor } from "@/browser-use/useDesktopZoomFactor.js";
import { useResponsiveBrowserViewportControl } from "@/browser-use/useResponsiveBrowserViewportControl.js";
import type { HumanBrowserViewportPreferenceChangeSource } from "@/browser-use/useResponsiveBrowserViewportControl.js";
import {
  getBrowserVisitScopeKey,
  isTrackableBrowserVisitUrl,
  recordBrowserVisit,
  removeBrowserRecentVisit,
  updateBrowserVisitMetadata,
  useBrowserRecentVisits,
} from "@/store/browserRecentVisitsStore.js";
import {
  DEFAULT_BROWSER_URL,
  INITIAL_BROWSER_STATE,
  displayBrowserUrl,
  isDefaultBrowserOpenableUrl,
  isRecoverableBrowserGuestExitReason,
  resolveBrowserInput,
  safeWebviewCall,
  type BrowserState,
} from "@/embeddedBrowserHelpers.js";

type PendingGuestNavigationCompletion = {
  resolve: () => void;
  url: string;
};

/**
 * UnifiedBrowserView - the unified browser view (`<webview>` + CDP-on-guest architecture).
 *
 * Web page pixels are rendered directly by the `<webview>` guest inside the renderer (composited within the DOM, coverable by DOM overlays,
 * which completely solves WebContentsView's native layer occluding menus). Human navigation goes through main's local-file admission,
 * and forward/back/refresh/element picking call webview methods directly; chrome state is driven by webview events.
 *
 * At did-attach it also reports the guest's webContentsId to main (browserViewAttachGuest),
 * letting main attach CDP to that guest (webContents.debugger) so the agent can control this tab over the protocol.
 *
 * The chrome reuses EmbeddedBrowserPaneParts' BrowserToolbar;
 * URL normalization / the not-mounted fallback reuse embeddedBrowserHelpers.
 */
export function UnifiedBrowserView({
  browserKey,
  onOpenPermissionSettings,
  isResidencyRestore = false,
  isVisible,
  isSelected = isVisible,
  isCurrentTask = isSelected,
  initialUrl,
  faviconUrl,
  navigationRequest,
  automaticRestoreUrl,
  onUrlChange,
  onPageMetadataChange,
  onNavigationRequestHandled,
  workspacePath,
  workspaceIdentity,
  workspaceKey,
  remoteSessionId,
  sessionId,
  residencyGeneration,
  browserUseOperationUntil,
  browserResizeBaselineVersion,
  screenshotSurfaceRequest,
  deferEmptyGuest = false,
  initialHumanViewportPreference,
  onHumanViewportPreferenceChange,
}: {
  /** The controlled view key (= tab.id / sessionId, used by the agent to locate this tab). */
  browserKey: string;
  /** The address bar's site-settings entry: opens this site's permission-settings tab. */
  onOpenPermissionSettings?: (origin: string) => void;
  /** On budget restore, the bootstrap src is revoked right after guest creation; the first effective navigation is main's alone. */
  isResidencyRestore?: boolean;
  /** Whether the pane is visible (active + expanded). When hidden it is only removed from layout, without unmounting the webview, preserving the page and its history. */
  isVisible: boolean;
  /** The tab strip's selected state and the panel's shown state are orthogonal; selected survives collapsing. */
  isSelected?: boolean;
  /** The current task's tab, used by main for the eviction tier. */
  isCurrentTask?: boolean;
  /** The initial/restored URL navigated to on mount (a human tab's restore state). */
  initialUrl?: string | null;
  /** The tab shell's current favicon; persisted with the residency report. */
  faviconUrl?: string | null;
  /** An external request to navigate this tab to some URL ({id,url}); acknowledged with onNavigationRequestHandled once consumed. */
  navigationRequest?: { id: string; url: string } | null;
  /** A main-driven auto-restore URL; the visit ordering is skipped only when it matches its commit. */
  automaticRestoreUrl?: string | null;
  /** Reports current-URL changes back (human tab URL persistence). */
  onUrlChange?: (url: string) => void;
  /** Reports page title/favicon changes back (drives the tab label). */
  onPageMetadataChange?: (metadata: { title?: string; faviconUrl?: string | null }) => void;
  /** The acknowledgement once a navigationRequest is consumed. */
  onNavigationRequestHandled?: (requestId: string) => void;
  /** The workspace path element-picking needs to join the chat (passed by the human branch; the agent branch may omit it). */
  workspacePath?: string;
  /** The workspace identity the element-picking context belongs to (passed by the human branch). */
  workspaceIdentity?: string;
  /** The identity scope frozen at browser-use tab creation; when present it takes precedence over the current workspace ambient props. */
  workspaceKey?: string;
  remoteSessionId?: string;
  /** The conversation attribution frozen at tab creation; must not be backfilled from the active task at dom-ready time. */
  sessionId?: string;
  residencyGeneration?: number;
  /** The operation deadline shared with the tab's mouse icon; passed only by browser-use tabs. */
  browserUseOperationUntil?: number;
  browserResizeBaselineVersion?: number;
  /** Temporarily keeps a background guest's real layout before a screenshot; changes no active/focus semantics. */
  screenshotSurfaceRequest?: BrowserViewScreenshotSurfacePreparePayload | null;
  /** A human blank tab delays guest creation; agent/browser-use must keep attach at creation time. */
  deferEmptyGuest?: boolean;
  /** Passed only by the human Browser surface; Agent Browser Use must keep it undefined. */
  initialHumanViewportPreference?: EmbeddedBrowserViewportPreference;
  /** Receives only the human UI's active changes; an Agent viewport event must never call it. */
  onHumanViewportPreferenceChange?: (
    preference: EmbeddedBrowserViewportPreference,
    source: HumanBrowserViewportPreferenceChangeSource,
  ) => void;
}): React.JSX.Element {
  const platform = usePlatform();
  const { intl } = useSparkIntl();
  const desktopZoomFactor = useDesktopZoomFactor();
  const effectiveWorkspaceKey = workspaceKey ?? (workspaceIdentity?.trim() || workspacePath);
  const recentVisitsScopeKey = getBrowserVisitScopeKey({
    workspaceKey: effectiveWorkspaceKey ?? "",
    ...(remoteSessionId ? { remoteSessionId } : {}),
    sessionId: sessionId ?? "",
  });
  const recentVisits = useBrowserRecentVisits(recentVisitsScopeKey);

  const [addressValue, setAddressValue] = useState("");
  const [browserState, setBrowserState] = useState<BrowserState>(INITIAL_BROWSER_STATE);
  const hasInitialNavigation = Boolean(initialUrl && initialUrl !== DEFAULT_BROWSER_URL);
  const [hasNavigated, setHasNavigated] = useState(hasInitialNavigation);
  const [webviewGeneration, setWebviewGeneration] = useState(0);
  const [webview, setWebview] = useState<ElectronWebviewTag | null>(null);
  // The permission bubble's tab-attribution filter: read the guest webContents id after attach/dom-ready;
  // when unreadable, keep undefined (the component treats it as "request missing its attribution id -> render as fallback").
  const [permissionGuestWebContentsId, setPermissionGuestWebContentsId] = useState<
    number | undefined
  >(undefined);
  useEffect(() => {
    if (!webview || typeof webview.getWebContentsId !== "function") return;
    const id = safeWebviewCall(() => webview.getWebContentsId(), 0);
    setPermissionGuestWebContentsId(id > 0 ? id : undefined);
  }, [webview, browserState.isReady]);
  const [guestAttachRetryNonce, setGuestAttachRetryNonce] = useState(0);
  // A restore failure must not leave a "skip the next commit" state behind, or the user's first real visit would go unrecorded.
  // Crash recovery only suppresses the auto-reload of the already-committed page; it does not change the residency restore's consumption timing.
  const restoreVisitUrlRef = useRef<string | null>(
    isResidencyRestore && automaticRestoreUrl && isTrackableBrowserVisitUrl(automaticRestoreUrl)
      ? automaticRestoreUrl
      : null,
  );
  useEffect(() => {
    if (!isResidencyRestore) restoreVisitUrlRef.current = null;
  }, [isResidencyRestore]);
  useBrowserScreenshotSurfaceReady({
    request: screenshotSurfaceRequest ?? null,
    webview,
  });
  const shouldComposeSurface = Boolean(screenshotSurfaceRequest);
  const setGuestZoomFactor = useCallback((target: ElectronWebviewTag, targetZoomFactor: number) => {
    if (typeof target.setZoomFactor !== "function") return;
    safeWebviewCall(
      () => target.setZoomFactor(targetZoomFactor),
      undefined,
      (error) => {
        logger.debug("[browser-use] Skipping zoom sync for a webview that is not ready", {
          error: error instanceof Error ? error.message : String(error),
          targetZoomFactor,
        });
      },
    );
  }, []);
  const normalizeResponsiveGuestZoom = useCallback(() => {
    if (webview) setGuestZoomFactor(webview, 1);
  }, [setGuestZoomFactor, webview]);
  const {
    browserRegionRef,
    notifyBrowserViewportResize,
    prepareForAgentViewportChange,
    showResizeWarning,
  } = useBrowserResizeOperationWarning({
    browserKey,
    isVisible,
    operationUntil: browserUseOperationUntil,
    resizeBaselineVersion: browserResizeBaselineVersion,
  });
  const {
    isResponsiveMode,
    responsiveViewportSize,
    responsiveViewportZoom,
    setResponsiveViewportZoom,
    synchronizeInitialHumanViewport,
    toggleResponsiveMode,
    updateResponsiveViewportSize,
  } = useResponsiveBrowserViewportControl({
    browserKey,
    desktopZoomFactor,
    onAgentViewportChange: prepareForAgentViewportChange,
    onViewportSynchronized: normalizeResponsiveGuestZoom,
    onViewportResize: notifyBrowserViewportResize,
    initialHumanViewportPreference,
    onHumanViewportPreferenceChange,
    sessionId,
  });
  // What MediaRecorder captures is the WebView surface actually composited in the renderer. Following the user's Fit/50%
  // preview would leave the later canvas only able to upscale a low-resolution source to the target size. The recording lease therefore derives a 100% surface,
  // without modifying the user's free sizing, zoom choice or persisted state; once the request is released React naturally restores the original preview.
  const forceUnscaledSurface = screenshotSurfaceRequest?.surfaceScaleMode === "unscaled";
  // An ordinary background tab's fallback viewport may be larger than the window; passing only Fit would not enable layout,
  // and once the webview shrinks with the preparation layer it can never become ready. During screenshots, a responsive layout at the requested size is derived uniformly,
  // and release restores the user's mode and size, writing no preference and rebuilding no guest.
  const effectiveIsResponsiveMode = isResponsiveMode || Boolean(screenshotSurfaceRequest);
  const effectiveViewportSize = screenshotSurfaceRequest?.viewport ?? responsiveViewportSize;
  // An ordinary screenshot only changes layout temporarily; the fallback metrics' guest zoom is managed by main.
  // Treating the temporary Fit as a user-mode switch would make release wrongly restore desktop zoom, breaking later CDP coordinates.
  const shouldNormalizeGuestZoom = isResponsiveMode || forceUnscaledSurface;
  // A fixed 100%/200% preview does not shrink with the screenshot canvas, and on Windows high-DPI the guest raster
  // can still be cropped by the host's visible range. An ordinary screenshot takes a temporary Fit and restores the user's ratio on release; recording stays unscaled.
  const effectiveViewportZoom = forceUnscaledSurface
    ? "100"
    : screenshotSurfaceRequest
      ? "fit"
      : responsiveViewportZoom;
  useEmbeddedBrowserWheelChain({
    browserRegionRef,
    isResponsiveMode: effectiveIsResponsiveMode,
    webview,
  });

  // Navigation URLs queued before dom-ready; once the webview is ready they are loadURL'd together (<webview>'s src takes effect only on first mount).
  const pendingUrlRef = useRef<string | null>(null);
  const lastRequestedUrlRef = useRef<string | null>(null);
  // initialUrl / navigationRequest already consumed, avoiding repeat navigation.
  const lastAppliedInitialUrlRef = useRef<string | null>(null);
  const lastHandledNavigationRequestIdRef = useRef<string | null>(null);
  // Records only URLs the main frame has committed. An attachment URL starts a download without committing a page, and was once written into the restore state before navigation,
  // so every rebind / remount downloaded it once more.
  const lastRestorableUrlRef = useRef<string | null>(null);
  const guestRecoveryInProgressRef = useRef(false);
  // When a failed guest receives an external navigation, the acknowledgement must wait until the replacement guest has actually taken over the loadURL before completing.
  const pendingGuestNavigationCompletionRef = useRef<PendingGuestNavigationCompletion | null>(null);
  // guestId report dedup: did-attach and dom-ready fire back to back; re-report only when the guest or active state changes.
  const lastReportedGuestRef = useRef<{
    active: boolean;
    webContentsId: number;
    scopeFingerprint: string;
  } | null>(null);
  const wasResponsiveModeRef = useRef(false);
  // Guest-destruction attribution telemetry: before the production main-process UAF (EXC_BAD_ACCESS at
  // 0x10, a DevToolsSession in-flight notification touching an already-destructed client), the main log could only see
  // "cdp still attached on destroyed guest", with no way to tell who unmounted the webview node:
  // a residency suspend re-shell / a parent unmounting the whole tree / a shouldMountWebview condition flip / a generation change.
  // ref(null) is the first scene of React unmounting the <webview> node; together with the component-unmount telemetry and the suspend-shell ack logs,
  // it pins down the destroyer and the timing. Emitted only after the webview has actually existed, at a volume on par with the tab lifecycle.
  const webviewTeardownProbeRef = useRef({
    browserKey: "",
    generation: 0,
    hasNavigated: hasInitialNavigation,
    hadWebview: false,
  });
  webviewTeardownProbeRef.current.browserKey = browserKey;
  webviewTeardownProbeRef.current.generation = webviewGeneration;
  webviewTeardownProbeRef.current.hasNavigated = hasNavigated;
  const logWebviewTeardown = useCallback((trigger: string) => {
    const probe = webviewTeardownProbeRef.current;
    logger.info("[browser-use] The webview node left the DOM (the guest will be destroyed)", {
      browserKey: probe.browserKey,
      generation: probe.generation,
      guestReported: lastReportedGuestRef.current,
      hasNavigated: probe.hasNavigated,
      trigger,
    });
  }, []);
  const onPageMetadataChangeRef = useRef(onPageMetadataChange);
  onPageMetadataChangeRef.current = onPageMetadataChange;
  const activeCommittedUrlRef = useRef(DEFAULT_BROWSER_URL);
  const onUrlChangeRef = useRef(onUrlChange);
  onUrlChangeRef.current = onUrlChange;

  const completePendingGuestNavigation = useCallback(
    (completion?: PendingGuestNavigationCompletion | null) => {
      const pendingCompletion =
        completion === undefined ? pendingGuestNavigationCompletionRef.current : completion;
      if (!pendingCompletion || pendingGuestNavigationCompletionRef.current !== pendingCompletion) {
        return;
      }
      pendingGuestNavigationCompletionRef.current = null;
      pendingCompletion.resolve();
    },
    [],
  );

  const waitForGuestNavigationTakeover = useCallback((url: string) => {
    // A view keeps only one external navigation intent at a time; if future entries allow concurrency, a new request explicitly replaces the old one,
    // ending the old acknowledgement first, so the overwritten Promise never dangles forever.
    const replacedCompletion = pendingGuestNavigationCompletionRef.current;
    pendingGuestNavigationCompletionRef.current = null;
    replacedCompletion?.resolve();
    return new Promise<void>((resolve) => {
      pendingGuestNavigationCompletionRef.current = { resolve, url };
    });
  }, []);

  useEffect(
    () => () => {
      // A view being closed is an explicit cancellation; the upper layer's navigationRequest must not be left waiting forever.
      completePendingGuestNavigation();
    },
    [completePendingGuestNavigation],
  );

  useEffect(
    () => () => {
      // Component unmount means the <webview> necessarily leaves the DOM: residency suspend re-shell / parent panel closing /
      // a session switch remounting the whole tree. The time gap against the ref-null telemetry distinguishes "generation rebuild" from "real unmount".
      if (webviewTeardownProbeRef.current.hadWebview || lastReportedGuestRef.current) {
        webviewTeardownProbeRef.current.hadWebview = false;
        logWebviewTeardown("component-unmount");
      }
    },
    [logWebviewTeardown],
  );

  const reportBrowserGuest = useCallback(
    (active: boolean) => {
      if (!webview) return;
      if (typeof webview.getWebContentsId !== "function") return;
      const webContentsId = safeWebviewCall(() => webview.getWebContentsId(), 0);
      if (webContentsId <= 0) return;
      const effectiveWorkspaceKey = workspaceKey ?? (workspaceIdentity?.trim() || workspacePath);
      const scopeFingerprint = JSON.stringify({
        active,
        webContentsId,
        workspaceKey: effectiveWorkspaceKey ?? "",
        remoteSessionId: remoteSessionId ?? "",
        sessionId: sessionId ?? "",
        residencyGeneration: residencyGeneration ?? null,
      });
      const lastReported = lastReportedGuestRef.current;
      if (lastReported?.scopeFingerprint === scopeFingerprint) {
        return;
      }
      lastReportedGuestRef.current = { active, webContentsId, scopeFingerprint };
      const attachRequest = platform.browserViewAttachGuest?.({
        key: browserKey,
        webContentsId,
        active,
        ...(effectiveWorkspaceKey ? { workspaceKey: effectiveWorkspaceKey } : {}),
        ...(remoteSessionId ? { remoteSessionId } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(residencyGeneration === undefined ? {} : { residencyGeneration }),
      });
      if (!attachRequest) return;
      void attachRequest
        .then((result) => {
          // An old preload may still return only undefined; the compatibility semantics of a successful attach stay unchanged.
          if (!result || result.ok) {
            synchronizeInitialHumanViewport();
            return;
          }
          logger.warn("[browser-use] main rejected the guest attach, waiting to rebind by owner scope", {
            browserKey,
            reason: result.reason,
            recoveryRequested: result.recoveryRequested,
          });
          // main replays BrowserViewReady; clear the dedup flag so the same webContentsId can be reported again.
          if (result.recoveryRequested) {
            lastReportedGuestRef.current = null;
            setGuestAttachRetryNonce((current) => current + 1);
          }
        })
        .catch((error) => {
          logger.debug("[browser-use] Failed to report the guest webContentsId", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    },
    [
      browserKey,
      platform,
      remoteSessionId,
      residencyGeneration,
      sessionId,
      synchronizeInitialHumanViewport,
      webview,
      workspaceKey,
      workspaceIdentity,
      workspacePath,
    ],
  );

  const detachBrowserGuestBeforeReplacement = useCallback(async (): Promise<boolean> => {
    const lastReported = lastReportedGuestRef.current;
    // Before the guest is reported to main there is no native CDP session, and the Web side does not expose this desktop capability either.
    if (!lastReported || !platform.browserViewDetachGuest) return true;
    try {
      const detached = await platform.browserViewDetachGuest({
        key: browserKey,
        webContentsId: lastReported.webContentsId,
      });
      if (!detached) {
        logger.warn("[browser-use] main did not confirm that the old guest CDP disconnected, canceling the webview rebuild", {
          browserKey,
          webContentsId: lastReported.webContentsId,
        });
      }
      return detached;
    } catch (error) {
      logger.warn("[browser-use] Failed to ask main to disconnect the old guest CDP, canceling the webview rebuild", {
        browserKey,
        error: error instanceof Error ? error.message : String(error),
        webContentsId: lastReported.webContentsId,
      });
      return false;
    }
  }, [browserKey, platform]);

  // main crops a frame by the element rect, for the element token picked into the input box (the screenshot goes out with the message, taking no attachment row). When the host cannot capture frames (Web), only the text is carried.
  const captureGuestPage = platform.captureBrowserGuestPage;
  const captureElement = useMemo(
    () =>
      captureGuestPage
        ? (rect: WebElementRect) =>
            webview
              ? captureBrowserElementScreenshot({ captureGuestPage, rect, webview })
              : Promise.resolve(null)
        : undefined,
    [captureGuestPage, webview],
  );
  const {
    cancelPicking: cancelWebElementPicking,
    isPicking: isWebElementPicking,
    togglePicking: toggleWebElementPicking,
  } = useWebElementPicker({
    // The transport-agnostic exit: when the webview is ready it goes through <webview>.executeJavaScript(script, true);
    // while it is still null it returns cancelled (a legitimate pick result), staying a no-op.
    executeJs: (script) =>
      webview ? webview.executeJavaScript(script, true) : Promise.resolve({ status: "cancelled" }),
    workspacePath: workspacePath ?? "",
    workspaceIdentity: workspaceKey ?? workspaceIdentity,
  });
  // A human tab's "pick element" is design mode's click-pick; an Agent tab still uses the element-chip picker, and the two never intercept page clicks at the same time.
  const cancelPickingForDesign = useCallback(() => {
    void cancelWebElementPicking();
  }, [cancelWebElementPicking]);
  const isHumanBrowser = onHumanViewportPreferenceChange !== undefined;
  // file:// points at the local disk; auto-refresh and design-tool write-back always go through the local base host, regardless of whether the current workspace is remote.
  const { fileService: localFileService, fileWatcherService: localFileWatcherService } =
    useBaseWorkspaceServices();
  const designChipTarget = useMemo(
    () =>
      isHumanBrowser && workspacePath
        ? {
            workspacePath,
            ...((workspaceKey ?? workspaceIdentity)
              ? { workspaceIdentity: workspaceKey ?? workspaceIdentity }
              : {}),
          }
        : null,
    [isHumanBrowser, workspaceIdentity, workspaceKey, workspacePath],
  );
  const design = useBrowserDesignMode({
    captureElement,
    chipTarget: designChipTarget,
    currentUrl: browserState.currentUrl,
    fileService: localFileService,
    onSelectModeStart: cancelPickingForDesign,
    isVisible,
    probeEnabled: isHumanBrowser,
    remoteSessionId,
    workspaceIdentity,
    webview,
    webviewGeneration,
  });

  // ---- syncing chrome state from the webview (url / forward-back / title) ----
  const syncBrowserState = useCallback(
    (target: ElectronWebviewTag) => {
      // Before dom-ready, during navigation churn, or mid-reattach the guest is not attached, and synchronous methods throw
      // "must be attached to the DOM"; everything goes through the safeWebviewCall fallback, avoiding bubbling up to window.onerror.
      const onDetached = (error: unknown) => {
        logger.debug("[browser-use] Skipping state sync for a webview that is not ready", {
          error: error instanceof Error ? error.message : String(error),
        });
      };
      const currentUrl =
        safeWebviewCall(() => target.getURL(), "", onDetached) || DEFAULT_BROWSER_URL;
      const canGoBack = safeWebviewCall(() => target.canGoBack(), false, onDetached);
      const canGoForward = safeWebviewCall(() => target.canGoForward(), false, onDetached);
      const title = safeWebviewCall(() => target.getTitle(), "", onDetached);
      if (currentUrl !== DEFAULT_BROWSER_URL) {
        lastRestorableUrlRef.current = currentUrl;
      }
      setBrowserState((prev) => ({
        ...prev,
        canGoBack,
        canGoForward,
        currentUrl,
        isReady: true,
        title,
      }));
      onPageMetadataChangeRef.current?.({ title: title || undefined });
      updateBrowserVisitMetadata(recentVisitsScopeKey, currentUrl, {
        title,
        faviconUrl: null,
      });
      // The page url is untrusted: used only for display and tab persistence, taking part in no execution path.
      if (currentUrl !== DEFAULT_BROWSER_URL) {
        onUrlChangeRef.current?.(currentUrl);
      }
    },
    [recentVisitsScopeKey],
  );

  const downloadNavigationRef = useRef({ urls: new Set<string>(), failedUrl: "" });

  // After a navigation ends, the URL follows the committed URL again: download responses, ERR_ABORTED and ERR_FAILED all commit no page,
  // and after falling back, initialUrl / the restore URL no longer point at an attachment, so remounting does not download again.
  const settleRestorableUrl = useCallback((target: ElectronWebviewTag) => {
    const committedUrl = safeWebviewCall(() => target.getURL(), "") || DEFAULT_BROWSER_URL;
    lastRestorableUrlRef.current = committedUrl === DEFAULT_BROWSER_URL ? null : committedUrl;
    onUrlChangeRef.current?.(committedUrl);
    const { urls, failedUrl } = downloadNavigationRef.current;
    if (urls.has(failedUrl)) {
      // A download commits no page; with ordinary state backfill removed, the address must be restored explicitly once the download is confirmed.
      // The notification may arrive later than the rejection; replace only the original download address, never overwriting a later draft or a new navigation.
      setAddressValue((value) =>
        value === displayBrowserUrl(failedUrl) ? displayBrowserUrl(committedUrl) : value,
      );
    }
  }, []);

  const isDownloadNavigationFailure = useCallback((url: string, message: string) => {
    if (!message.includes("ERR_FAILED")) return false;
    downloadNavigationRef.current.failedUrl = url;
    return downloadNavigationRef.current.urls.has(url);
  }, []);

  const loadBrowserUrl = useCallback(
    async (target: ElectronWebviewTag, url: string) => {
      // file's extra read permission must converge at the main/session boundary, not just check the src of the first attach.
      if (!platform.browserViewLoadUrl) throw new Error("Browser navigation is unavailable");
      await platform.browserViewLoadUrl({ webContentsId: target.getWebContentsId(), url });
    },
    [platform],
  );

  // ---- webview event wiring + did-attach guestId report ----
  useEffect(() => {
    if (!webview) return;

    const stopDownloadSubscription = platform.onBrowserViewDownloadStarted?.((payload) => {
      if (safeWebviewCall(() => webview.getWebContentsId(), -1) !== payload.webContentsId) return;
      const navigation = downloadNavigationRef.current;
      payload.urls.forEach((url) => navigation.urls.add(url));
      // will-download and the loadURL rejection can arrive in either order; a late arrival converges the download error and the address for the same URL.
      if (navigation.urls.has(navigation.failedUrl)) {
        settleRestorableUrl(webview);
        setBrowserState((prev) => ({
          ...prev,
          errorMessage: null,
          loadErrorCode: null,
          isLoading: false,
        }));
      }
    });
    const handleDidAttach = () => {
      // navigationHistory.restore works only on a fresh guest that has never loaded a page. If the report waited until
      // dom-ready, the default about:blank would already be committed and it could only degrade to a URL reload; reporting right after attach
      // gives main the chance to restore the full Chromium pageState before the first navigation commits.
      if (isResidencyRestore) {
        // `<webview>` needs a src before it creates a guest, but a kept-around attribute would commit
        // about:blank again after attach and interrupt main's history restore. Once the guest exists, the bootstrap src is revoked immediately.
        webview.removeAttribute("src");
      }
      reportBrowserGuest(isSelected);
    };

    const handleDomReady = () => {
      // Electron/Chromium keeps propagating the main window's page zoom into the guest; compensating only the outer
      // transform still leaves guest innerWidth/DPR changing. Free sizing must pin the guest zoom to 1,
      // while normal mode stays with Electron's natural propagation, avoiding actively rewriting the web page's zoom.
      if (isResponsiveMode) setGuestZoomFactor(webview, 1);
      // did-attach is the earliest moment for full history restore; dom-ready is kept as an Electron-version compatibility fallback.
      reportBrowserGuest(isSelected);

      // <webview>'s src attribute takes effect only on first mount; all later navigation goes through the imperative loadURL: consume the queued URL.
      const pending = pendingUrlRef.current;
      if (pending) {
        const pendingCompletion = pendingGuestNavigationCompletionRef.current;
        pendingUrlRef.current = null;
        setBrowserState((prev) => ({ ...prev, isReady: true }));
        void (async () => {
          try {
            await loadBrowserUrl(webview, pending);
          } catch (loadError: unknown) {
            const message = loadError instanceof Error ? loadError.message : String(loadError);
            if (
              !message.includes("ERR_ABORTED") &&
              !isDownloadNavigationFailure(pending, message)
            ) {
              setBrowserState((prev) => ({
                ...prev,
                errorMessage: intl.formatMessage({ id: "browser.loadFailed" }, { message }),
                isLoading: false,
              }));
            }
          } finally {
            settleRestorableUrl(webview);
            // Writing the external request into pendingUrl and acknowledging right away is not enough: a failed guest will never consume it.
            // Only the replacement guest reaching dom-ready and completing one loadURL attempt counts as truly taking over that navigation intent.
            completePendingGuestNavigation(pendingCompletion);
          }
        })();
        return;
      }
      guestRecoveryInProgressRef.current = false;
      syncBrowserState(webview);
    };

    const handleDidStartLoading = () => {
      downloadNavigationRef.current = { urls: new Set(), failedUrl: "" };
      void cancelWebElementPicking();
      setBrowserState((prev) => ({
        ...prev,
        errorMessage: null,
        loadErrorCode: null,
        isLoading: true,
      }));
    };

    const handleDidStopLoading = () => {
      guestRecoveryInProgressRef.current = false;
      setBrowserState((prev) => ({ ...prev, isLoading: false }));
      syncBrowserState(webview);
    };

    const handleNavigation = (event: ElectronWebviewNavigationEvent) => {
      const isMainFrame = event.type === "did-navigate" || event.isMainFrame === true;
      if (isMainFrame) {
        // The first guest's about:blank commit lands earlier than the queued URL, and an ordinary load finish would also read the old address.
        // The address bar updates only with main-frame navigation commits, skipping the initial blank page that still has a pending navigation URL.
        if (event.url !== DEFAULT_BROWSER_URL || !pendingUrlRef.current) {
          setAddressValue(displayBrowserUrl(event.url));
        }
        activeCommittedUrlRef.current = event.url;
        if (isTrackableBrowserVisitUrl(event.url)) {
          // The restore suppression covers only the first recordable main-frame commit; a redirect commit also ends this restore lifecycle,
          // keeping the old restore URL from swallowing real visits in later page links, history or Agent navigation.
          const isAutomaticRestoreCommit = restoreVisitUrlRef.current === event.url;
          restoreVisitUrlRef.current = null;
          if (!isAutomaticRestoreCommit) {
            recordBrowserVisit(recentVisitsScopeKey, {
              url: event.url,
              title: "",
              faviconUrl: null,
              lastVisitedAt: Date.now(),
            });
          }
        }
      }
      syncBrowserState(webview);
    };

    const handleTitleUpdated = (event: ElectronWebviewTitleEvent) => {
      setBrowserState((prev) => ({ ...prev, title: event.title }));
      onPageMetadataChangeRef.current?.({ title: event.title || undefined });
      updateBrowserVisitMetadata(recentVisitsScopeKey, activeCommittedUrlRef.current, {
        title: event.title,
        faviconUrl: null,
      });
    };

    const handleDidFailLoad = (event: ElectronWebviewDidFailLoadEvent) => {
      // Ignore subframes, -3 (ERR_ABORTED, interrupted by a later navigation) and download failures.
      if (!event.isMainFrame) return;
      if (restoreVisitUrlRef.current === event.validatedURL) restoreVisitUrlRef.current = null;
      if (event.errorCode === -3) return;
      if (event.errorCode === -2 && isDownloadNavigationFailure(event.validatedURL, "ERR_FAILED"))
        return;
      logger.warn("[browser-use] Page load failed", {
        errorCode: event.errorCode,
        errorDescription: event.errorDescription,
        url: event.validatedURL,
      });
      // A failed main-frame navigation never committed and must not be treated as the current page URL: it would be reported by residency as the restore address,
      // and an attachment URL would then download once more on every restore round. The address bar and the error state still use validatedURL.
      setBrowserState((prev) => ({
        ...prev,
        errorMessage: intl.formatMessage(
          { id: "browser.loadFailed" },
          { message: event.errorDescription },
        ),
        loadErrorCode: event.errorCode,
        isLoading: false,
      }));
      setAddressValue(
        displayBrowserUrl(
          event.validatedURL || safeWebviewCall(() => webview.getURL(), "") || DEFAULT_BROWSER_URL,
        ),
      );
      guestRecoveryInProgressRef.current = false;
    };

    const handleRenderProcessGone = (event: ElectronWebviewRenderProcessGoneEvent) => {
      const { exitCode, reason } = event.details;
      if (!isRecoverableBrowserGuestExitReason(reason)) {
        logger.warn("[browser-use] The guest renderer exited abnormally and cannot recover automatically", {
          browserKey,
          exitCode,
          reason,
        });
        setBrowserState((prev) => ({
          ...prev,
          errorMessage: intl.formatMessage(
            { id: "browser.loadFailed" },
            { message: `renderer ${reason} (${exitCode})` },
          ),
          // After the renderer exits, the whole guest must be rebuilt; plain re-navigation cannot recover.
          // guestFailure makes the UI prefer showing the rebuild entry over the ordinary page-load error's retry entry.
          guestFailure: { exitCode, reason },
          isLoading: false,
          isReady: false,
        }));
        // If the replacement guest fails to start again, that is already a definitive failure result; end the wait so the upper layer stops holding the request forever.
        completePendingGuestNavigation();
        return;
      }
      if (guestRecoveryInProgressRef.current) return;

      guestRecoveryInProgressRef.current = true;
      const recoveryUrl = lastRestorableUrlRef.current;
      restoreVisitUrlRef.current =
        recoveryUrl && isTrackableBrowserVisitUrl(recoveryUrl) ? recoveryUrl : null;
      void cancelWebElementPicking();

      logger.warn("[browser-use] The guest renderer exited abnormally, rebuilding in place and restoring the latest URL", {
        browserKey,
        exitCode,
        reason,
        recoveryUrl,
      });
      void (async () => {
        const detached = await detachBrowserGuestBeforeReplacement();
        if (!detached) {
          guestRecoveryInProgressRef.current = false;
          restoreVisitUrlRef.current = null;
          setBrowserState((prev) => ({
            ...prev,
            errorMessage: null,
            loadErrorCode: null,
            guestFailure: { exitCode, reason },
            isLoading: false,
            isReady: false,
          }));
          completePendingGuestNavigation();
          return;
        }

        pendingUrlRef.current = recoveryUrl;
        lastRequestedUrlRef.current = null;
        lastAppliedInitialUrlRef.current = null;
        lastReportedGuestRef.current = null;
        setAddressValue(displayBrowserUrl(recoveryUrl ?? DEFAULT_BROWSER_URL));
        setHasNavigated(Boolean(recoveryUrl));
        setBrowserState((prev) => ({
          ...prev,
          canGoBack: false,
          canGoForward: false,
          currentUrl: recoveryUrl ?? DEFAULT_BROWSER_URL,
          errorMessage: null,
          loadErrorCode: null,
          guestFailure: null,
          isLoading: Boolean(recoveryUrl),
          isReady: false,
        }));
        // The renderer observed the guest exiting, but main's render-process-gone listener does not
        // necessarily arrive first every time. The key must not be bumped until the CDP detach ACK above lands; otherwise React unmounting the old
        // `<webview>` would make the Electron DevToolsSession touch an already-destructed client in an in-flight notification.
        setWebviewGeneration((current) => current + 1);
      })();
    };

    webview.addEventListener("did-attach", handleDidAttach);
    webview.addEventListener("dom-ready", handleDomReady);
    webview.addEventListener("did-start-loading", handleDidStartLoading);
    webview.addEventListener("did-stop-loading", handleDidStopLoading);
    webview.addEventListener("did-navigate", handleNavigation);
    webview.addEventListener("did-navigate-in-page", handleNavigation);
    webview.addEventListener("page-title-updated", handleTitleUpdated);
    webview.addEventListener("did-fail-load", handleDidFailLoad);
    webview.addEventListener("render-process-gone", handleRenderProcessGone);

    return () => {
      stopDownloadSubscription?.();
      webview.removeEventListener("did-attach", handleDidAttach);
      webview.removeEventListener("dom-ready", handleDomReady);
      webview.removeEventListener("did-start-loading", handleDidStartLoading);
      webview.removeEventListener("did-stop-loading", handleDidStopLoading);
      webview.removeEventListener("did-navigate", handleNavigation);
      webview.removeEventListener("did-navigate-in-page", handleNavigation);
      webview.removeEventListener("page-title-updated", handleTitleUpdated);
      webview.removeEventListener("did-fail-load", handleDidFailLoad);
      webview.removeEventListener("render-process-gone", handleRenderProcessGone);
    };
  }, [
    browserKey,
    cancelWebElementPicking,
    completePendingGuestNavigation,
    detachBrowserGuestBeforeReplacement,
    intl,
    isResidencyRestore,
    isDownloadNavigationFailure,
    isSelected,
    platform,
    recentVisitsScopeKey,
    reportBrowserGuest,
    setGuestZoomFactor,
    settleRestorableUrl,
    syncBrowserState,
    loadBrowserUrl,
    webview,
  ]);

  useEffect(() => {
    if (!webview) return;
    const wasResponsiveMode = wasResponsiveModeRef.current;
    wasResponsiveModeRef.current = shouldNormalizeGuestZoom;

    if (shouldNormalizeGuestZoom) {
      setGuestZoomFactor(webview, 1);
    } else if (wasResponsiveMode) {
      // The current app zoom is restored only when exiting free sizing; ordinary browsing keeps following Electron's native propagation.
      setGuestZoomFactor(webview, desktopZoomFactor);
    }
  }, [desktopZoomFactor, shouldNormalizeGuestZoom, setGuestZoomFactor, webview]);

  useEffect(() => {
    reportBrowserGuest(isSelected);
  }, [guestAttachRetryNonce, isSelected, reportBrowserGuest]);

  useEffect(() => {
    const effectiveWorkspaceKey = workspaceKey ?? (workspaceIdentity?.trim() || workspacePath);
    if (!effectiveWorkspaceKey || !sessionId) return;
    // The restore URL has exactly one data source, lastRestorableUrlRef (written only after a main-frame commit),
    // and no longer falls back to currentUrl: the latter may have been rewritten by an uncommitted navigation or a failure state.
    const restoreUrl = lastRestorableUrlRef.current;
    void platform
      .browserViewReportResidency?.({
        tabId: browserKey,
        workspaceKey: effectiveWorkspaceKey,
        ...(remoteSessionId ? { remoteSessionId } : {}),
        sessionId,
        selected: isSelected,
        visible: isVisible,
        currentTask: isCurrentTask,
        loading: browserState.isLoading,
        restoreUrl,
        title: browserState.title || null,
        // The favicon cannot live only in the renderer tab state: after a residency report misses it,
        // the shell obtained by suspend and cold-start restore necessarily falls back to the globe icon.
        ...(faviconUrl === undefined ? {} : { faviconUrl }),
      })
      .catch((error) => {
        logger.debug("[browser-use] Failed to report tab residency", {
          error: error instanceof Error ? error.message : String(error),
          tabId: browserKey,
        });
      });
  }, [
    browserKey,
    browserState.currentUrl,
    browserState.isLoading,
    browserState.title,
    faviconUrl,
    isCurrentTask,
    isSelected,
    isVisible,
    platform,
    remoteSessionId,
    sessionId,
    workspaceKey,
    workspaceIdentity,
    workspacePath,
  ]);

  const rebuildBrowserGuest = useCallback(
    async (
      recoveryUrl: string | null,
      trigger: "address-navigation" | "external-navigation" | "manual-retry",
    ): Promise<boolean> => {
      guestRecoveryInProgressRef.current = true;
      void cancelWebElementPicking();

      const detached = await detachBrowserGuestBeforeReplacement();
      if (!detached) {
        guestRecoveryInProgressRef.current = false;
        return false;
      }

      pendingUrlRef.current = recoveryUrl;
      lastRequestedUrlRef.current = null;
      lastAppliedInitialUrlRef.current = null;
      lastReportedGuestRef.current = null;

      logger.warn("[browser-use] Explicit navigation triggered a rebuild of the failed guest renderer", {
        browserKey,
        recoveryUrl,
        trigger,
      });
      setAddressValue(displayBrowserUrl(recoveryUrl ?? DEFAULT_BROWSER_URL));
      setHasNavigated(Boolean(recoveryUrl));
      setBrowserState((prev) => ({
        ...prev,
        canGoBack: false,
        canGoForward: false,
        currentUrl: recoveryUrl ?? DEFAULT_BROWSER_URL,
        errorMessage: null,
        loadErrorCode: null,
        guestFailure: null,
        isLoading: Boolean(recoveryUrl),
        isReady: false,
      }));
      setWebviewGeneration((current) => current + 1);
      return true;
    },
    [browserKey, cancelWebElementPicking, detachBrowserGuestBeforeReplacement],
  );

  // ---- navigation (human goes through main's admission; if not ready, queued for consumption at dom-ready) ----
  const openUrl = useCallback(
    async (input: string, source: "toolbar" | "restore" | "request" = "toolbar") => {
      const nextUrl = resolveBrowserInput(input, browserSearchTemplate());
      if (!nextUrl) {
        setBrowserState((prev) => ({
          ...prev,
          errorMessage: intl.formatMessage({ id: "browser.invalidUrl" }),
          // An invalid address has nothing to do with the previous network failure; not clearing it would leave the error state holding the old certificate guidance.
          loadErrorCode: null,
        }));
        return;
      }

      // An active navigation replaces the old restore intent, including a retry at the same target; an initialUrl sync does not represent a user action.
      if (source !== "restore") restoreVisitUrlRef.current = null;
      // If an external request can only queue for a not-yet-ready guest, the acknowledgement must wait until dom-ready has truly taken over the loadURL;
      // address-bar / restore navigation has no upstream consumption confirmation and does not wait for that lifecycle signal.
      const navigationTakenOver =
        source === "request" && (!webview || !browserState.isReady)
          ? waitForGuestNavigationTakeover(nextUrl)
          : null;

      // After launch-failed, isReady=false, and writing only the address-bar URL into pendingUrl is not enough:
      // the failed guest will never fire dom-ready again, and the failure state plus the queued navigation would both hang forever.
      if (browserState.guestFailure && (source === "toolbar" || source === "request")) {
        const rebuilt = await rebuildBrowserGuest(
          nextUrl,
          source === "request" ? "external-navigation" : "address-navigation",
        );
        if (!rebuilt) completePendingGuestNavigation();
        if (navigationTakenOver) await navigationTakenOver;
        return;
      }

      // Dedup: an external request and a restore may offer the same URL in the same beat, and back-to-back loadURL triggers ERR_ABORTED(-3).
      if (
        nextUrl === lastRequestedUrlRef.current &&
        (pendingUrlRef.current === nextUrl || browserState.isLoading)
      ) {
        setAddressValue(displayBrowserUrl(nextUrl));
        setHasNavigated(true);
        if (navigationTakenOver) await navigationTakenOver;
        return;
      }

      setAddressValue(displayBrowserUrl(nextUrl));
      setHasNavigated(true);
      setBrowserState((prev) => ({ ...prev, errorMessage: null, loadErrorCode: null }));
      lastRequestedUrlRef.current = nextUrl;

      if (!webview || !browserState.isReady) {
        pendingUrlRef.current = nextUrl;
        if (navigationTakenOver) await navigationTakenOver;
        return;
      }

      try {
        await loadBrowserUrl(webview, nextUrl);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("ERR_ABORTED") || isDownloadNavigationFailure(nextUrl, message))
          return;
        setBrowserState((prev) => ({
          ...prev,
          errorMessage: intl.formatMessage({ id: "browser.loadFailed" }, { message }),
          isLoading: false,
        }));
      } finally {
        settleRestorableUrl(webview);
      }
    },
    [
      browserState.guestFailure,
      browserState.isLoading,
      browserState.isReady,
      completePendingGuestNavigation,
      intl,
      isDownloadNavigationFailure,
      rebuildBrowserGuest,
      loadBrowserUrl,
      settleRestorableUrl,
      waitForGuestNavigationTakeover,
      webview,
    ],
  );

  // ---- on mount, navigate to the initial/restored URL (a human tab's restore state) ----
  useEffect(() => {
    if (!initialUrl || initialUrl === DEFAULT_BROWSER_URL) return;
    if (lastAppliedInitialUrlRef.current === initialUrl) return;
    if (browserState.currentUrl === initialUrl) {
      lastAppliedInitialUrlRef.current = initialUrl;
      setHasNavigated(true);
      setAddressValue(displayBrowserUrl(initialUrl));
      return;
    }
    lastAppliedInitialUrlRef.current = initialUrl;
    void openUrl(initialUrl, "restore");
  }, [browserState.currentUrl, initialUrl, openUrl]);

  // ---- external navigation request ({id,url}): navigate and acknowledge ----
  useEffect(() => {
    if (!navigationRequest) return;
    if (lastHandledNavigationRequestIdRef.current === navigationRequest.id) return;
    lastHandledNavigationRequestIdRef.current = navigationRequest.id;
    void openUrl(navigationRequest.url, "request").finally(() => {
      onNavigationRequestHandled?.(navigationRequest.id);
    });
  }, [navigationRequest, onNavigationRequestHandled, openUrl]);

  // ---- tool/navigation buttons (isReady gating + safeWebviewCall as fallback against the detach race at click time) ----
  const runWebviewAction = useCallback((action: () => void) => {
    safeWebviewCall(
      () => {
        action();
        return undefined;
      },
      undefined,
      (error) => {
        logger.debug("[browser-use] Skipping the operation for a webview that is not ready", {
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
  }, []);

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      void openUrl(addressValue);
    },
    [addressValue, openUrl],
  );

  const handleGoBack = useCallback(() => {
    if (!webview || !browserState.canGoBack) return;
    runWebviewAction(() => webview.goBack());
  }, [browserState.canGoBack, runWebviewAction, webview]);

  const handleGoForward = useCallback(() => {
    if (!webview || !browserState.canGoForward) return;
    runWebviewAction(() => webview.goForward());
  }, [browserState.canGoForward, runWebviewAction, webview]);

  const handleReload = useCallback(() => {
    if (!webview || !browserState.isReady) return;
    runWebviewAction(() => webview.reload());
  }, [browserState.isReady, runWebviewAction, webview]);

  const handleOpenDevTools = useCallback(() => {
    if (!webview || !browserState.isReady) return;
    runWebviewAction(() => webview.openDevTools());
  }, [browserState.isReady, runWebviewAction, webview]);

  // Opened only for human-user tabs: onHumanViewportPreferenceChange is passed only on tabs a human actively opened.
  useBrowserFileLiveReload({
    currentUrl: browserState.currentUrl,
    enabled: onHumanViewportPreferenceChange !== undefined,
    fileService: localFileService,
    fileWatcherService: localFileWatcherService,
    isOwnWrite: design.isOwnSourceWrite,
    isVisible,
    webview,
  });

  const pageExport = useBrowserPageExport({
    currentUrl: browserState.currentUrl,
    isReady: browserState.isReady,
    webview,
  });

  const handleOpenExternal = useCallback(() => {
    if (!webview || !browserState.isReady) return;
    runWebviewAction(() => {
      const currentUrl = browserPreviewSourceUrl(webview.getURL());
      // Security boundary: the system-default-browser entry allows only Web URLs and file URLs; inline schemes like about/data stay forbidden.
      if (!isDefaultBrowserOpenableUrl(currentUrl)) return;
      platform.openExternal(currentUrl);
    });
  }, [browserState.isReady, platform, runWebviewAction, webview]);

  const { stopSelecting: stopDesignSelecting, requestSelectMode: requestDesignSelectMode } = design;

  // Cmd/Ctrl + Z pressed inside the page: the guest preload fires only for a real keypress whose target is not a page input (page scripts cannot produce this one),
  // and only during click-picking does it undo / redo a write-back (!3450 CR-01); any local HTML page may have been written back to during picking, not only design drafts
  const { undo: undoDesignWrite, redo: redoDesignWrite } = design;
  const designUndoActive = design.mode === "select";
  useEffect(() => {
    if (!webview || !designUndoActive) return;
    const handleIpcMessage = (event: ElectronWebviewIpcMessageEvent) => {
      if (event.channel !== EmbeddedBrowserWebviewChannels.DesignUndoShortcut) return;
      const payload: unknown = event.args[0];
      const redo =
        typeof payload === "object" &&
        payload !== null &&
        "redo" in payload &&
        payload.redo === true;
      void (redo ? redoDesignWrite() : undoDesignWrite());
    };
    webview.addEventListener("ipc-message", handleIpcMessage);
    return () => webview.removeEventListener("ipc-message", handleIpcMessage);
  }, [designUndoActive, redoDesignWrite, undoDesignWrite, webview]);
  const isDesignToolsVisible = design.toolsVisible;
  // The adjust panel: a design-draft page, or picking in progress on any page (a human tab's "pick element" is unified into this picking, 11-06)
  const isDesignPanelAvailable = isDesignToolsVisible || design.mode !== "off";
  // Human tab: the address bar's "pick element" is the same picking on any page (click again or Esc in the page to exit), replacing the old element picker (11-06);
  // whether it can edit is decided by the page: local HTML edits directly in the adjust panel, other pages get a read-only panel handed to the Agent. An Agent tab still uses the element-chip picker.
  const handleTogglePicker = useCallback(() => {
    if (!webview || !browserState.isReady) return;
    if (isHumanBrowser) {
      void requestDesignSelectMode();
      return;
    }
    stopDesignSelecting();
    void toggleWebElementPicking().catch((error: unknown) => {
      setBrowserState((prev) => ({
        ...prev,
        errorMessage: intl.formatMessage(
          { id: "browser.elementPickerFailed" },
          { message: error instanceof Error ? error.message : String(error) },
        ),
      }));
    });
  }, [
    browserState.isReady,
    intl,
    isHumanBrowser,
    requestDesignSelectMode,
    stopDesignSelecting,
    toggleWebElementPicking,
    webview,
  ]);

  const handleToggleResponsiveMode = useCallback(() => {
    toggleResponsiveMode();
  }, [toggleResponsiveMode]);

  const handleResponsiveViewportSizeChange = updateResponsiveViewportSize;

  const handleResponsiveViewportInput = useCallback(
    (viewportSize: typeof responsiveViewportSize) => {
      notifyBrowserViewportResize();
      updateResponsiveViewportSize(viewportSize);
    },
    [notifyBrowserViewportResize, updateResponsiveViewportSize],
  );

  const faviconListenerRef = useRef<{
    node: ElectronWebviewTag;
    listener: (event: ElectronWebviewFaviconEvent) => void;
  } | null>(null);
  const handleWebviewRef = useCallback(
    (node: ElectronWebviewTag | null) => {
      const current = faviconListenerRef.current;
      if (current?.node === node) return;
      if (current) {
        current.node.removeEventListener("page-favicon-updated", current.listener);
        faviconListenerRef.current = null;
      }
      if (node) {
        const listener = (event: ElectronWebviewFaviconEvent) => {
          onPageMetadataChangeRef.current?.({
            faviconUrl: event.favicons[0] ?? null,
          });
          updateBrowserVisitMetadata(recentVisitsScopeKey, activeCommittedUrlRef.current, {
            title: "",
            faviconUrl: event.favicons[0] ?? null,
          });
        };

        // favicon is a guest event that may fire only once; by the time wiring happens in useEffect,
        // it may already have been emitted between the webview ref commit and the effect run. Listening synchronously in the ref phase seals that window.
        node.addEventListener("page-favicon-updated", listener);
        faviconListenerRef.current = { node, listener };
      } else if (webviewTeardownProbeRef.current.hadWebview) {
        // A generation change (controlled rebuild) and a parent unmount both arrive here first; a new node ref
        // callback right after means a generation change, otherwise a whole-tree/conditional unmount. See the webviewTeardownProbeRef comment for the destruction-attribution telemetry.
        webviewTeardownProbeRef.current.hadWebview = false;
        logWebviewTeardown("ref-null");
      }
      if (node) webviewTeardownProbeRef.current.hadWebview = true;
      setWebview(node);
    },
    [logWebviewTeardown],
  );

  const handleRetryGuest = useCallback(() => {
    void rebuildBrowserGuest(
      lastRestorableUrlRef.current ?? lastRequestedUrlRef.current,
      "manual-retry",
    );
  }, [rebuildBrowserGuest]);

  // A load failure is just this navigation being rejected, and the guest itself is still alive: rerunning openUrl suffices, no guest rebuild needed.
  const handleRetryLoad = useCallback(() => {
    const retryUrl =
      lastRequestedUrlRef.current ?? lastRestorableUrlRef.current ?? browserState.currentUrl;
    if (!retryUrl) return;
    void openUrl(retryUrl, "toolbar");
  }, [browserState.currentUrl, openUrl]);

  // After the addressValue draft entered the empty-state judgment, the user merely starting to type, before pressing Enter,
  // would hide the empty state early and bare the webview. The empty state is decided only by confirmed navigation and load/error state.
  const isEmptyBrowserState =
    !hasNavigated && !browserState.isLoading && !browserState.errorMessage;
  const shouldMountWebview =
    !deferEmptyGuest || isResidencyRestore || hasNavigated || hasInitialNavigation;
  const prevShouldMountWebviewRef = useRef(shouldMountWebview);
  useEffect(() => {
    const previous = prevShouldMountWebviewRef.current;
    prevShouldMountWebviewRef.current = shouldMountWebview;
    if (previous && !shouldMountWebview && webviewTeardownProbeRef.current.hadWebview) {
      logWebviewTeardown("should-mount-flip");
    }
  }, [logWebviewTeardown, shouldMountWebview]);

  let permissionOrigin: string | null = null;
  try {
    const url = new URL(browserState.currentUrl);
    if (["http:", "https:"].includes(url.protocol)) permissionOrigin = url.origin;
  } catch {
    /* A blank page has no site permissions. */
  }

  // An inactive display:none makes Electron keep the old compositor surface, and a background screenshot would tile by the old surface.
  // The flex during prepare exists only for compositing; the outer inert, pointer-events-none and aria-hidden isolate interaction and a11y.
  return (
    <div
      aria-hidden={!isVisible}
      data-browser-screenshot-webview-state={
        screenshotSurfaceRequest ? (webview ? "ready" : "missing") : undefined
      }
      className={cn(
        isVisible || shouldComposeSurface ? "flex" : "hidden",
        "relative h-full min-h-0 w-full min-w-0 flex-col overflow-hidden bg-background",
      )}
    >
      <BrowserToolbar
        addressValue={addressValue}
        browserState={browserState}
        permissionControl={
          permissionOrigin ? (
            <BrowserSiteSettingsEntry
              origin={permissionOrigin}
              onOpenSettings={onOpenPermissionSettings}
            />
          ) : null
        }
        onOpenSiteSettings={
          permissionOrigin && onOpenPermissionSettings
            ? () => onOpenPermissionSettings(permissionOrigin)
            : undefined
        }
        formatMessage={intl.formatMessage}
        onAddressChange={setAddressValue}
        onGoBack={handleGoBack}
        onGoForward={handleGoForward}
        onOpenExternal={handleOpenExternal}
        onOpenDevTools={handleOpenDevTools}
        canExport={pageExport.canExport}
        isExporting={pageExport.isExporting}
        onExportPdf={pageExport.exportPdf}
        onExportPng={pageExport.exportPng}
        onPickElement={handleTogglePicker}
        onReload={handleReload}
        onToggleResponsiveMode={handleToggleResponsiveMode}
        onSubmit={handleSubmit}
        isElementPickerActive={isHumanBrowser ? design.mode === "select" : isWebElementPicking}
        isResponsiveMode={isResponsiveMode}
      />
      {/* Permission prompt layer: mounted only on the visible tab (multiple tabs share the store, to avoid duplicate rendering and
          background requests being shown by mistake); permission requests are then filtered by guest ownership to the originating tab. */}
      {isVisible ? (
        <EmbeddedBrowserPermissionPrompts guestWebContentsId={permissionGuestWebContentsId} />
      ) : null}
      {isResponsiveMode && !isDesignToolsVisible ? (
        <BrowserViewportToolbar
          isVisible={isVisible}
          onViewportSizeChange={handleResponsiveViewportInput}
          onZoomChange={setResponsiveViewportZoom}
          viewportSize={responsiveViewportSize}
          zoom={responsiveViewportZoom}
        />
      ) : null}
      {isDesignToolsVisible ? (
        <BrowserDesignToolbar
          design={design}
          viewportControls={
            isResponsiveMode ? (
              <BrowserViewportToolbar
                embedded
                isVisible={isVisible}
                onViewportSizeChange={handleResponsiveViewportInput}
                onZoomChange={setResponsiveViewportZoom}
                viewportSize={responsiveViewportSize}
                zoom={responsiveViewportZoom}
              />
            ) : null
          }
        />
      ) : null}
      <div className="@container/browser-canvas relative flex min-h-0 flex-1">
        <BrowserViewportSurface
          browserRegionRef={browserRegionRef}
          browserState={browserState}
          desktopZoomFactor={desktopZoomFactor}
          isResidencyRestore={isResidencyRestore}
          formatMessage={intl.formatMessage}
          isEmptyBrowserState={isEmptyBrowserState}
          recentVisits={recentVisits}
          onOpenRecentVisit={(url) => void openUrl(url)}
          onRemoveRecentVisit={(url) => removeBrowserRecentVisit(recentVisitsScopeKey, url)}
          designCanvas={isDesignToolsVisible}
          designStage={isDesignToolsVisible && design.pageInfo?.stageBackdrop === true}
          isComposed={isVisible || shouldComposeSurface}
          isResponsiveMode={effectiveIsResponsiveMode}
          isViewportEmulated={
            effectiveIsResponsiveMode && screenshotSurfaceRequest?.viewportMode !== "natural"
          }
          onRetryGuest={handleRetryGuest}
          onRetryLoad={handleRetryLoad}
          onViewportResize={notifyBrowserViewportResize}
          onViewportSizeChange={handleResponsiveViewportSizeChange}
          onWebviewRef={handleWebviewRef}
          shouldMountWebview={shouldMountWebview}
          showResizeWarning={showResizeWarning}
          webviewGeneration={webviewGeneration}
          viewportSize={effectiveViewportSize}
          viewportZoom={effectiveViewportZoom}
        />
        {/* The adjustment panel floats at the top right of the canvas and does not fill a column (11-05 feedback) */}
        {isDesignPanelAvailable && design.panelOpen ? (
          <BrowserDesignInspector design={design} />
        ) : null}
      </div>
    </div>
  );
}
