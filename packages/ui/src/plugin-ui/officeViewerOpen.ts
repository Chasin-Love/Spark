import { pluginUiPages } from "@/plugin-ui/adapters/pluginUiPageRegistry.js";
import { logger } from "@/logger.js";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import { decodeFilePathUriEscapes, isAbsoluteFilePath, joinFilePath } from "@/lib/path.js";

/**
 * The routing table for opening `.xlsx` files in the built-in viewer panel: extension → plugin surface.
 * This is a data-driven constant of the UI layer, ranked before viewers declared by plugin manifests (file.viewer); the two are merged in the file routing of
 * hooks/useAppPanels.ts (docs/plugins/extension-host.md §16.5),
 * and this module does not depend on extension-slots. The two sources, queued pending documents and open_document delivery, share it.
 * For product boundaries (entry scope, fallback semantics) see the entry routing chapter of docs/ui/office-file-preview.md.
 */
const OFFICE_VIEWER_SURFACE_ROUTES = [
  {
    extensions: [".xlsx"],
    pluginId: "spreadsheets@spark-plugins-official",
    surfaceId: "spreadsheets",
  },
] as const;

export type OfficeViewerSurfaceRoute = (typeof OFFICE_VIEWER_SURFACE_ROUTES)[number];

const OFFICE_VIEWER_ROUTE_BY_EXTENSION = new Map<string, OfficeViewerSurfaceRoute>(
  OFFICE_VIEWER_SURFACE_ROUTES.flatMap((route) =>
    route.extensions.map((extension) => [extension, route] as const),
  ),
);

export function matchOfficeViewerSurfaceRoute(path: string): OfficeViewerSurfaceRoute | null {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return null;
  return OFFICE_VIEWER_ROUTE_BY_EXTENSION.get(path.slice(dot).toLowerCase()) ?? null;
}

/**
 * Strictly resolves a file path into a workspace-relative posix path; a path not inside the workspace (a file outside the workspace,
 * a cross-workspace path, `..` escaping) returns null and never degrades to the file name: open_document resolves with the current
 * workspace as root, and degrading to a file name would silently open a report.xlsx outside the workspace as another file of the same name inside the workspace
 * (a successful open does not trigger fallback, which is worse than an error).
 * Path semantics align with the PreviewPane read chain: URI escape restoration + joining the relative path to the workspace.
 */
export function resolveOfficeViewerDocumentPath(params: {
  workspacePath: string;
  filePath: string;
}): string | null {
  const decoded = decodeFilePathUriEscapes(params.filePath.trim());
  if (!decoded || decoded.includes("\0")) return null;
  const absolute = isAbsoluteFilePath(decoded)
    ? decoded
    : joinFilePath(params.workspacePath, decoded);
  // The normalization rules match normalizeForRelativePath in workspace-file-tree/model.ts: unify backslashes, strip trailing slashes.
  const normalize = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
  const workspace = normalize(params.workspacePath);
  const target = normalize(absolute);
  if (target === workspace) return null;
  if (!target.startsWith(`${workspace}/`)) return null;
  const relative = target.slice(workspace.length + 1);
  return relative.startsWith("../") || relative.includes("/../") ? null : relative;
}

/** Upper limit for waiting for the panel to be ready; a timeout means the sandbox or the plugin server did not start, and the old Preview Pane path is the fallback. */
const OFFICE_VIEWER_PANEL_READY_TIMEOUT_MS = 30_000;
/** The tool by which the office viewer panel loads workspace files; the server resolves by workspace-relative path and checks for escaping. */
const OFFICE_VIEWER_OPEN_DOCUMENT_TOOL = "open_document";

interface OfficeViewerPendingOpen {
  seq: number;
  relativePath: string;
  source: CodeViewerSource;
  onFallback: () => void;
}

const pendingByTabId = new Map<string, OfficeViewerPendingOpen>();
const pendingListenersByTabId = new Map<string, Set<() => void>>();
let pendingSeq = 0;
/** The sequence number of the most recently queued item per tab; a request already updated by the time open_document returns is dropped entirely (a success is not redelivered, a failure does not fall back). */
const latestSeqByTabId = new Map<string, number>();

function notifyPendingListeners(tabId: string): void {
  for (const listener of pendingListenersByTabId.get(tabId) ?? []) listener();
}

/**
 * Records "the file to load after the panel tab opens". The panel side consumes it via
 * subscribeOfficeViewerPendingOpen while the page is running; if not consumed before the timeout, the old path is the fallback.
 */
export function queueOfficeViewerPendingOpen(params: {
  tabId: string;
  relativePath: string;
  source: CodeViewerSource;
  onFallback: () => void;
}): void {
  const seq = ++pendingSeq;
  pendingByTabId.set(params.tabId, {
    seq,
    relativePath: params.relativePath,
    source: params.source,
    onFallback: params.onFallback,
  });
  latestSeqByTabId.set(params.tabId, seq);
  // After the timeout, if seq does not match (already consumed or overwritten) it naturally idles, with no extra cancellation needed.
  setTimeout(() => {
    const pending = pendingByTabId.get(params.tabId);
    if (!pending || pending.seq !== seq) return;
    pendingByTabId.delete(params.tabId);
    logger.warn("[office-viewer] Timed out waiting for the panel, falling back to the Preview Pane preview", {
      path: pending.relativePath,
    });
    pending.onFallback();
  }, OFFICE_VIEWER_PANEL_READY_TIMEOUT_MS);
  notifyPendingListeners(params.tabId);
}

/** The panel side subscribes to this tab's pending file; the current value is delivered once immediately on subscribe. */
export function subscribeOfficeViewerPendingOpen(tabId: string, listener: () => void): () => void {
  const listeners = pendingListenersByTabId.get(tabId) ?? new Set();
  listeners.add(listener);
  pendingListenersByTabId.set(tabId, listeners);
  listener();
  return () => {
    listeners.delete(listener);
    if (!listeners.size) pendingListenersByTabId.delete(tabId);
  };
}

/**
 * Called after the panel page is running: drives `open_document` with the pending file, and the successful result is redelivered through the panel
 * notification channel (the panel loads by its existing snapshot logic, with zero change to office-runtime).
 * When the page is not ready the pending item is kept until the next trigger; returns whether a call was made.
 */
export function deliverOfficeViewerDocumentIfReady(tabId: string, pageKey: string): boolean {
  const pending = pendingByTabId.get(tabId);
  if (!pending) return false;
  const page = pluginUiPages.get(pageKey);
  // notifyToolResult silently drops before attached, so it must wait for phase=running.
  if (!page || page.snapshot().phase !== "running") return false;
  // Atomic take: repeated triggers (phase flapping, resubscribing) do not open it twice.
  pendingByTabId.delete(tabId);
  const { seq, relativePath, onFallback, source } = pending;
  void (async () => {
    try {
      const result = await page.callPanelTool(OFFICE_VIEWER_OPEN_DOCUMENT_TOOL, {
        path: relativePath,
      });
      if (latestSeqByTabId.get(tabId) !== seq) return;
      if (result.isError) {
        logger.warn("[office-viewer] open_document failed, falling back to the Preview Pane preview", {
          path: relativePath,
          source,
        });
        onFallback();
        return;
      }
      page.notifyPanelToolResult(result);
    } catch (error) {
      if (latestSeqByTabId.get(tabId) !== seq) return;
      logger.warn("[office-viewer] open_document call error, falling back to the Preview Pane preview", {
        path: relativePath,
        message: error instanceof Error ? error.message : String(error),
      });
      onFallback();
    }
  })();
  return true;
}
