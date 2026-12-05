import { useCallback, type RefObject } from "react";
import { BROWSER_VIEW_RESTORE_BOOTSTRAP_URL, type BrowserViewportSize } from "@spark/shared";
import { TID_BROWSER_WEBVIEW } from "@spark/shared/test-ids";
import { TriangleAlertIcon } from "lucide-react";
import { ResponsiveBrowserViewport } from "@/browser-use/ResponsiveBrowserViewport.js";
import {
  resolveResponsiveBrowserGuestLayout,
  type BrowserViewportZoom,
} from "@/browser-use/browserViewportZoom.js";
import { cn } from "@/components/lib/utils.js";
import type { BrowserVisitRecord } from "@/store/browserRecentVisitsStore.js";
import {
  BrowserEmptyState,
  BrowserGuestFailureState,
  BrowserLoadErrorState,
} from "@/EmbeddedBrowserPaneParts.js";
import {
  DEFAULT_BROWSER_URL,
  isCertificateBrowserLoadErrorCode,
  type BrowserState,
} from "@/embeddedBrowserHelpers.js";

export function BrowserViewportSurface({
  browserRegionRef,
  browserState,
  desktopZoomFactor,
  isResidencyRestore,
  formatMessage,
  isEmptyBrowserState,
  recentVisits = [],
  onOpenRecentVisit,
  onRemoveRecentVisit,
  designCanvas = false,
  designStage = false,
  isComposed,
  isResponsiveMode,
  isViewportEmulated = isResponsiveMode,
  onRetryGuest,
  onRetryLoad,
  onViewportResize,
  onViewportSizeChange,
  onWebviewRef,
  shouldMountWebview = true,
  showResizeWarning,
  webviewGeneration,
  viewportSize,
  viewportZoom,
}: {
  browserRegionRef: RefObject<HTMLDivElement | null>;
  browserState: BrowserState;
  desktopZoomFactor: number;
  isResidencyRestore: boolean;
  formatMessage: (descriptor: { id: string }, values?: Record<string, number | string>) => string;
  isEmptyBrowserState: boolean;
  recentVisits?: BrowserVisitRecord[];
  onOpenRecentVisit?: (url: string) => void;
  onRemoveRecentVisit?: (url: string) => void;
  /** The design-draft page: a dark dotted canvas (visible under free sizing) */
  designCanvas?: boolean;
  /** Stage-style design draft: the page's full-page background is already transparent in the preview; drop the viewport frame and the webview's white base so the artboard lands directly on the canvas */
  designStage?: boolean;
  isComposed: boolean;
  isResponsiveMode: boolean;
  isViewportEmulated?: boolean;
  onRetryGuest: () => void;
  onRetryLoad: () => void;
  onViewportResize: () => void;
  onViewportSizeChange: (viewportSize: BrowserViewportSize) => void;
  onWebviewRef: (node: ElectronWebviewTag | null) => void;
  shouldMountWebview?: boolean;
  showResizeWarning: boolean;
  webviewGeneration: number;
  viewportSize: BrowserViewportSize;
  viewportZoom: BrowserViewportZoom;
}): React.JSX.Element {
  const { guestFailure } = browserState;
  // A guest process-level failure outranks a load error: the former has no picture at all, the latter is just this navigation being rejected.
  const loadError = !guestFailure && browserState.errorMessage ? browserState.errorMessage : null;
  // A natural viewport has no metrics pinning its logical size; a temporary responsive frame does not mean the guest may expand.
  const responsiveGuestLayout = resolveResponsiveBrowserGuestLayout(desktopZoomFactor);
  const responsiveGuestLayoutScale = isViewportEmulated ? responsiveGuestLayout.layoutScale : 1;
  const responsiveGuestTransformScale = isViewportEmulated
    ? responsiveGuestLayout.transformScale
    : 1;
  const needsResponsiveGuestLayout = isResponsiveMode && responsiveGuestLayoutScale !== 1;
  const responsiveGuestLayoutSize = `calc(100% * ${responsiveGuestLayoutScale})`;
  const handleWebviewRef = useCallback(
    (node: ElectronWebviewTag | null) => {
      onWebviewRef(node);
    },
    [onWebviewRef],
  );

  return (
    <div
      ref={browserRegionRef}
      className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-background"
    >
      {showResizeWarning ? (
        <div
          role="status"
          aria-live="polite"
          data-browser-resize-warning="visible"
          className="pointer-events-none absolute top-2 right-2 left-2 z-20 mx-auto flex w-fit max-w-full items-center gap-2 rounded-xl border border-popover-border bg-popover px-3 py-2 text-ui-base font-medium text-foreground shadow-md"
        >
          <span
            aria-hidden="true"
            data-browser-resize-warning-accent="visible"
            className="h-5 w-0.5 shrink-0 rounded-full bg-warning"
          />
          <TriangleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-warning" />
          <span>{formatMessage({ id: "browser.resizeDuringOperationWarning" })}</span>
        </div>
      ) : null}
      <ResponsiveBrowserViewport
        active={isResponsiveMode}
        designCanvas={designCanvas}
        designStage={designStage}
        desktopZoomFactor={desktopZoomFactor}
        isComposed={isComposed}
        onResize={onViewportResize}
        onViewportSizeChange={onViewportSizeChange}
        viewportSize={viewportSize}
        zoom={viewportZoom}
      >
        {guestFailure ? (
          <BrowserGuestFailureState
            formatMessage={formatMessage}
            guestFailure={guestFailure}
            onRetry={onRetryGuest}
          />
        ) : loadError ? (
          <BrowserLoadErrorState
            errorMessage={loadError}
            formatMessage={formatMessage}
            isCertificateError={isCertificateBrowserLoadErrorCode(browserState.loadErrorCode)}
            onRetry={onRetryLoad}
          />
        ) : isEmptyBrowserState ? (
          <BrowserEmptyState
            key="empty-state"
            browserState={browserState}
            formatMessage={formatMessage}
            isGuestStarting={shouldMountWebview && !browserState.isReady}
            visits={recentVisits}
            onOpenRecentVisit={onOpenRecentVisit}
            onRemoveRecentVisit={onRemoveRecentVisit}
          />
        ) : null}
        {/* The free-size toggle changes only the CSS width and height of the stable frame, and must not conditionally replace the parent level of the webview;
            otherwise the Electron guest would be rebuilt and lose the page history. A blank page still hides the webview directly, to make sure the empty state is visible.
            Electron 41 also requires nodeintegrationinsubframes to be declared at guest creation, so a subframe that does a real navigation loads the fixed preload.
            If allowpopups were set with setAttribute only after the ref callback, the guest has already finished attach, and target=_blank would be silently swallowed at
            the Chromium permission boundary. React must output a string attribute before inserting the node; the type assertion is used only to
            get around the React DOM warning caused by @types/react modeling Electron boolean attributes as boolean.
            generation increments only when the guest renderer has exited abnormally; ordinary switching/resize must keep reusing the original node.
            When a new human tab and an about:blank guest mount in the same frame, Electron's separate compositing surface
            may paint a white first frame before the host hide style. So the human guest is created only after navigation is confirmed;
            a guest already created still keeps a stable mount. */}
        {shouldMountWebview ? (
          <webview
            key={`webview:${webviewGeneration}`}
            ref={handleWebviewRef}
            allowpopups={"" as unknown as boolean}
            src={isResidencyRestore ? BROWSER_VIEW_RESTORE_BOOTSTRAP_URL : DEFAULT_BROWSER_URL}
            partition="persist:spark-embedded-browser"
            nodeintegrationinsubframes="true"
            data-browser-compositor-scale={isResponsiveMode ? desktopZoomFactor : undefined}
            data-browser-layout-scale={isResponsiveMode ? responsiveGuestLayoutScale : undefined}
            data-browser-transform-scale={
              isResponsiveMode ? responsiveGuestTransformScale : undefined
            }
            data-testid={TID_BROWSER_WEBVIEW}
            data-browser-resize-dimmed={showResizeWarning ? "true" : undefined}
            className={cn(
              "browser-use-viewport h-full min-h-0 w-full",
              isEmptyBrowserState || guestFailure || loadError ? "hidden" : "inline-flex",
            )}
            // Electron's `<webview>` independent guest surface allocates its raster by layout size: both zoom-in and zoom-out first lay out at
            // 1 / zoom, then transform back into the frame, so the guest's natural viewport equals the target viewport.
            // absolute keeps the compensation layout from polluting Fit's scroll extent.
            // This changes only host layout/compositing; guest zoom, CSS viewport, DPR and Browser Use readback stay unchanged.
            style={{
              // The web canvas uses white by browser semantics by default; here only the webview node's base color is set,
              // with no overlay added and no styles injected into or overridden on the guest page.
              // The stage-style design draft is the exception: the page's base is already transparent, and a white base would pad a "page" back in
              backgroundColor: designStage ? "transparent" : "#fff",
              // An Electron guest surface may finish its first composite before the Tailwind hidden class,
              // making a new tab flash one white frame; inlining visibility during creation seals that timing window.
              ...(isEmptyBrowserState ? { visibility: "hidden" as const } : {}),
              ...(isResponsiveMode
                ? {
                    ...(needsResponsiveGuestLayout
                      ? {
                          height: responsiveGuestLayoutSize,
                          left: 0,
                          position: "absolute" as const,
                          top: 0,
                          width: responsiveGuestLayoutSize,
                        }
                      : {}),
                    ...(responsiveGuestTransformScale !== 1
                      ? {
                          transform: `scale(${responsiveGuestTransformScale})`,
                          transformOrigin: "top left",
                        }
                      : {}),
                  }
                : {}),
            }}
          />
        ) : null}
      </ResponsiveBrowserViewport>
    </div>
  );
}
