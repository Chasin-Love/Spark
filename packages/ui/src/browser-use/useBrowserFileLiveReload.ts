import { useEffect, useRef, useState } from "react";
import type { IFileService, IFileWatcherService } from "@spark/services";
import { browserPreviewSourceUrl, type FileWatchEvent } from "@spark/shared";
import { getContainingDirectoryPath } from "@/lib/path.js";
import { safeWebviewCall } from "@/embeddedBrowserHelpers.js";
import { logger } from "@/logger.js";

// The embedded browser's file:// page auto-refresh (docs/browser-use/2026-11-03-browser-element-screenshot-and-live-reload-spec.md).
// Only the local resources the page actually loaded count: the main HTML + the file:// URLs in the performance resource list. The directories holding these resources are watched non-recursively;
// a changed path refreshes only if it belongs to the resource list; when the watcher merges multiple paths (no changedPath given), it verifies by mtime/size fingerprint.
// Fix reason: it used to watch the main HTML's directory recursively, and in a large directory like the Desktop, unrelated build output elsewhere would refresh the page over and over.

/** One Agent change often writes several files in a row; merged into a single refresh */
const LIVE_RELOAD_DEBOUNCE_MS = 300;
/** Changes in dependency and version-control directories are irrelevant to the page and high in volume; they do not trigger a refresh */
const IGNORED_PATH_SEGMENT_RE = /[\\/](?:node_modules|\.git)(?:[\\/]|$)/;
/** Both the resource list and the watched directories are capped: however many resources the page references, handles and stat calls stay bounded */
const MAX_TRACKED_RESOURCES = 200;
const MAX_WATCHED_DIRECTORIES = 16;

/**
 * Reads resource URLs inside the page. file:// loads do not enter Resource Timing (the performance list is empty), so DOM references
 * (link / script / img / source / video / audio / iframe / object) and same-origin stylesheets (including @import and url(...)) are scanned too;
 * the performance list supplies fetch / XHR and the like. Results are deduplicated host-side, file:// only, capped.
 */
const READ_RESOURCE_URLS_EXPRESSION = `(() => {
  const urls = [location.href, ...performance.getEntriesByType("resource").map((entry) => entry.name)];
  for (const element of document.querySelectorAll("link[href], script[src], img, source, video, audio, iframe[src], embed[src], object[data]")) {
    for (const value of [element.href, element.src, element.currentSrc, element.data, element.poster]) {
      if (typeof value === "string" && value) urls.push(value);
    }
  }
  const visit = (sheet, depth) => {
    if (!sheet || depth > 4 || urls.length > 2000) return;
    const base = sheet.href || location.href;
    if (sheet.href) urls.push(sheet.href);
    let rules;
    try { rules = sheet.cssRules; } catch { return; }
    for (const rule of rules) {
      if (rule.styleSheet) visit(rule.styleSheet, depth + 1);
      for (const match of rule.cssText.matchAll(/url\\(\\s*["']?([^"')]+)["']?\\s*\\)/g)) {
        try { urls.push(new URL(match[1], base).href); } catch {}
      }
    }
  };
  for (const sheet of document.styleSheets) visit(sheet, 0);
  return urls;
})()`;
/** Reads the resource list after load; when load is slow to arrive (a hanging subresource), reads what has loaded after 5 seconds */
const COLLECT_RESOURCES_SCRIPT = `new Promise((resolve) => {
  const collect = () => resolve(${READ_RESOURCE_URLS_EXPRESSION});
  if (document.readyState === "complete") collect();
  else { window.addEventListener("load", collect, { once: true }); setTimeout(collect, 5000); }
})`;
const READ_RESOURCES_NOW_SCRIPT = READ_RESOURCE_URLS_EXPRESSION;

const READ_SCROLL_SCRIPT = "({ x: window.scrollX, y: window.scrollY })";

function buildRestoreScrollScript(x: number, y: number): string {
  // At dom-ready, images and other subresources may not have expanded the page height yet, and a direct scrollTo would be clipped to a smaller position; scroll after load.
  return `new Promise((resolve) => {
  const restore = () => { window.scrollTo(${x}, ${y}); resolve(true); };
  if (document.readyState === "complete") restore();
  else window.addEventListener("load", restore, { once: true });
})`;
}

/** file URL -> local path; null when it is not a file URL or cannot be parsed. Windows drive letters and UNC paths stay acceptable to fs.watch. */
export function fileUrlToLocalPath(url: string): string | null {
  let parsed: URL;
  try {
    // Bugfix: after local HTML switched to loading via the zcode-html:// preview protocol (c3bb5e783a), both the address-bar state and the page's resource URLs are preview addresses,
    // and recognizing only file:// here would get no path at all, breaking auto-refresh entirely. Swap back to the source file:// address first (file:// returns as-is).
    parsed = new URL(browserPreviewSourceUrl(url));
  } catch {
    return null;
  }
  if (parsed.protocol !== "file:") return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (parsed.host) return `//${parsed.host}${pathname}`;
  // file:///C:/dir/a.html's pathname is /C:/dir/a.html
  return /^\/[a-zA-Z]:\//.test(pathname) ? pathname.slice(1) : pathname || null;
}

export function shouldLiveReloadForChange(changedPath: string | undefined): boolean {
  return !changedPath || !IGNORED_PATH_SEGMENT_RE.test(changedPath);
}

/** The path key used for comparison: separators unified to /, case-insensitive (neither Windows nor macOS default volumes are case-sensitive; on Linux it costs at most one extra refresh) */
export function liveReloadPathKey(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export interface LiveReloadResources {
  /** Path key -> local path; the main HTML is always first */
  paths: Map<string, string>;
  /** Path key -> `mtimeMs:size`, "missing" when stat fails; used for verification when the watcher cannot give a concrete path */
  fingerprints: Map<string, string>;
}

/** Main HTML + the resource URLs the page reports -> deduplicated, capped local-path list (file:// only; http(s) / data: etc. ignored) */
export function collectLiveReloadResourcePaths(mainFilePath: string, urls: unknown): string[] {
  const result = new Map<string, string>([[liveReloadPathKey(mainFilePath), mainFilePath]]);
  if (Array.isArray(urls)) {
    for (const url of urls) {
      if (result.size >= MAX_TRACKED_RESOURCES) break;
      if (typeof url !== "string") continue;
      const path = fileUrlToLocalPath(url);
      if (path && shouldLiveReloadForChange(path)) result.set(liveReloadPathKey(path), path);
    }
  }
  return [...result.values()];
}

/** The directories the resources live in (the main HTML's directory first), deduplicated, capped */
export function resolveLiveReloadWatchDirectories(paths: readonly string[]): string[] {
  const directories = new Map<string, string>();
  for (const path of paths) {
    if (directories.size >= MAX_WATCHED_DIRECTORIES) break;
    const directory = getContainingDirectoryPath(path);
    if (directory) directories.set(liveReloadPathKey(directory), directory);
  }
  return [...directories.values()];
}

/** FNV-1a: a short fingerprint of the main HTML's content */
function hashContent(content: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * Resource fingerprint: mtime + size. The main HTML additionally gets a content hash: when an external write uses same-size content and the mtime is preserved or restored,
 * metadata alone would read as unchanged and skip the refresh (!3450 CR-02). When the main HTML's text is unreadable (non-UTF-8 etc.), fall back to metadata only.
 */
async function fingerprintPath(
  fileService: IFileService | undefined,
  path: string,
  withContent = false,
) {
  if (!fileService) return "unknown";
  try {
    const stat = await fileService.stat({ path });
    const meta = `${stat.mtimeMs ?? ""}:${stat.size ?? ""}`;
    if (!withContent) return meta;
    try {
      const { content } = await fileService.readDesignSourceFile({ path });
      return `${meta}:${hashContent(content)}`;
    } catch {
      return meta;
    }
  } catch {
    return "missing";
  }
}

export async function fingerprintLiveReloadResources(
  fileService: IFileService | undefined,
  paths: readonly string[],
): Promise<LiveReloadResources> {
  // The first one is the main HTML
  const fingerprints = await Promise.all(
    paths.map((path, index) => fingerprintPath(fileService, path, index === 0)),
  );
  return {
    paths: new Map(paths.map((path) => [liveReloadPathKey(path), path])),
    fingerprints: new Map(
      paths.map((path, index) => [liveReloadPathKey(path), fingerprints[index]!]),
    ),
  };
}

/**
 * Whether this directory change touched page resources. With a changedPath given, check the list directly; without one (multiple paths in the same debounce window,
 * the platform gave no filename, the directory was moved away), re-stat the resources under that directory, counting only those whose fingerprint differs from load time.
 */
export async function isLiveReloadResourceChange(
  event: FileWatchEvent,
  resources: LiveReloadResources,
  fileService: IFileService | undefined,
): Promise<boolean> {
  if (event.changedPath) {
    return (
      shouldLiveReloadForChange(event.changedPath) &&
      resources.paths.has(liveReloadPathKey(event.changedPath))
    );
  }
  // When stat is unobtainable, the only option is a conservative refresh
  if (!fileService) return true;
  const directoryKey = liveReloadPathKey(event.dirPath);
  const candidates = [...resources.paths].filter(([, path]) => {
    const directory = getContainingDirectoryPath(path);
    return directory !== null && liveReloadPathKey(directory) === directoryKey;
  });
  const mainKey = [...resources.paths.keys()][0];
  const current = await Promise.all(
    candidates.map(([key, path]) => fingerprintPath(fileService, path, key === mainKey)),
  );
  return candidates.some(([key], index) => resources.fingerprints.get(key) !== current[index]);
}

export interface BrowserLiveReloadWebview {
  reload(): void;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  addEventListener(type: "dom-ready", listener: () => void): void;
  removeEventListener(type: "dom-ready", listener: () => void): void;
}

function readScroll(value: unknown): { x: number; y: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const { x, y } = value as { x?: unknown; y?: unknown };
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)
    ? { x, y }
    : null;
}

/**
 * Opened only for human users' tabs (an Agent tab's page state is controlled by the Agent, and auto-refresh would interrupt its operations).
 * A hidden tab only notes "there were changes" and refreshes once when visible again, without repeated reloads in the background.
 * When the webview is rebuilt (webviewGeneration changes), the webview reference changes along with it, and any pending scroll restore is voided.
 * On every page dom-ready (including after auto-refresh), the resource list and fingerprints are re-read, and the watched directories update accordingly.
 */
export function useBrowserFileLiveReload({
  currentUrl,
  enabled,
  fileService,
  fileWatcherService,
  isOwnWrite,
  isVisible,
  webview,
}: {
  currentUrl: string;
  enabled: boolean;
  /** Whether this main-HTML change was written by the design tools themselves (the page already looks post-write); if so, no refresh */
  isOwnWrite?: (path: string) => Promise<boolean>;
  fileService: IFileService | undefined;
  fileWatcherService: IFileWatcherService | undefined;
  isVisible: boolean;
  webview: BrowserLiveReloadWebview | null;
}): void {
  const filePath = enabled ? fileUrlToLocalPath(currentUrl) : null;
  const pendingRef = useRef(false);
  const reloadRef = useRef<() => void>(() => {});
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;
  const fileServiceRef = useRef(fileService);
  fileServiceRef.current = fileService;
  const isOwnWriteRef = useRef(isOwnWrite);
  isOwnWriteRef.current = isOwnWrite;
  const resourcesRef = useRef<LiveReloadResources | null>(null);
  /** Reads only the page's current resource paths, no stat; used to recognize resources fetched / lazy-loaded after the page's load */
  const readResourcePathsRef = useRef<() => Promise<string[]>>(async () => []);
  const [watchDirectories, setWatchDirectories] = useState<readonly string[]>([]);

  useEffect(() => {
    if (!webview) {
      reloadRef.current = () => {};
      return;
    }
    let disposed = false;
    let restoreListener: (() => void) | null = null;
    const clearRestoreListener = () => {
      if (restoreListener) webview.removeEventListener("dom-ready", restoreListener);
      restoreListener = null;
    };
    reloadRef.current = () => {
      pendingRef.current = false;
      void webview
        .executeJavaScript(READ_SCROLL_SCRIPT)
        .catch(() => null)
        .then((value) => {
          if (disposed) return;
          const scroll = readScroll(value);
          clearRestoreListener();
          if (scroll && (scroll.x !== 0 || scroll.y !== 0)) {
            const listener = () => {
              clearRestoreListener();
              void webview
                .executeJavaScript(buildRestoreScrollScript(scroll.x, scroll.y))
                .catch(() => {});
            };
            restoreListener = listener;
            webview.addEventListener("dom-ready", listener);
          }
          safeWebviewCall(() => webview.reload(), undefined);
        });
    };
    return () => {
      disposed = true;
      clearRestoreListener();
      reloadRef.current = () => {};
    };
  }, [webview]);

  useEffect(() => {
    if (!webview || !filePath) {
      resourcesRef.current = null;
      readResourcePathsRef.current = async () => [];
      setWatchDirectories([]);
      return;
    }
    let disposed = false;
    let generation = 0;
    const apply = async (urls: unknown) => {
      const current = ++generation;
      const paths = collectLiveReloadResourcePaths(filePath, urls);
      const resources = await fingerprintLiveReloadResources(fileServiceRef.current, paths);
      if (disposed || current !== generation) return;
      resourcesRef.current = resources;
      const directories = resolveLiveReloadWatchDirectories(paths);
      setWatchDirectories((previous) =>
        previous.length === directories.length &&
        previous.every((directory, index) => directory === directories[index])
          ? previous
          : directories,
      );
    };
    const collect = () =>
      webview
        .executeJavaScript(COLLECT_RESOURCES_SCRIPT)
        .catch(() => null)
        .then((urls) => (disposed ? undefined : apply(urls)));
    // Before the page has reported resources, only the main HTML counts
    void apply(null);
    void collect();
    const handleDomReady = () => void collect();
    webview.addEventListener("dom-ready", handleDomReady);
    readResourcePathsRef.current = () =>
      webview
        .executeJavaScript(READ_RESOURCES_NOW_SCRIPT)
        .catch(() => null)
        .then((urls) => collectLiveReloadResourcePaths(filePath, urls));
    return () => {
      disposed = true;
      webview.removeEventListener("dom-ready", handleDomReady);
      readResourcePathsRef.current = async () => [];
    };
  }, [filePath, webview]);

  useEffect(() => {
    if (watchDirectories.length === 0 || !fileWatcherService) return;
    let cancelled = false;
    const watcherIds: string[] = [];
    const subscriptions: { dispose(): void }[] = [];
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleReload = () => {
      pendingRef.current = true;
      if (!isVisibleRef.current) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (!cancelled && isVisibleRef.current && pendingRef.current) reloadRef.current();
      }, LIVE_RELOAD_DEBOUNCE_MS);
    };
    const handleChange = async (event: FileWatchEvent) => {
      const resources = resourcesRef.current;
      if (!resources) return;
      if (await isLiveReloadResourceChange(event, resources, fileServiceRef.current)) {
        if (cancelled) return;
        const mainFilePath = [...resources.paths.values()][0];
        const mainKey = mainFilePath === undefined ? null : liveReloadPathKey(mainFilePath);
        // Bugfix (!3450 CR-01): merged events without a changedPath (multiple files changed in the same debounce window, tmp + rename) used to be treated directly as
        // "the main HTML changed", and the main HTML happened to be exactly the self-written copy, would swallow the CSS / JS changed along with it and skip the refresh.
        // Now all resources' fingerprints are recomputed, and the refresh is skipped only when "only the main HTML changed, and it was written by this tab itself".
        const refreshed = await fingerprintLiveReloadResources(fileServiceRef.current, [
          ...resources.paths.values(),
        ]);
        if (cancelled) return;
        const changedKeys = event.changedPath
          ? [liveReloadPathKey(event.changedPath)]
          : [...refreshed.fingerprints].flatMap(([key, fingerprint]) =>
              resources.fingerprints.get(key) === fingerprint ? [] : [key],
            );
        const onlyMainChanged =
          mainKey !== null && changedKeys.length > 0 && changedKeys.every((key) => key === mainKey);
        // Duplicate notifications of the same write: the main HTML's fingerprint (including the content hash) matches the one recorded last time, the content is unchanged - no refresh and no re-asking whether it was self-written
        // (the self-write record was consumed on the previous match; asking again would be taken as an external change)
        const mainFingerprint = mainKey === null ? undefined : refreshed.fingerprints.get(mainKey);
        if (
          onlyMainChanged &&
          mainKey !== null &&
          mainFingerprint !== undefined &&
          mainFingerprint !== "unknown" &&
          mainFingerprint !== "missing" &&
          mainFingerprint === resources.fingerprints.get(mainKey)
        ) {
          return;
        }
        if (mainFilePath && onlyMainChanged && (await isOwnWriteRef.current?.(mainFilePath))) {
          // A design-tool write-back change: the page already looks that way, so no refresh (selection and scroll position are kept).
          // Only the main HTML's fingerprint is swapped for the post-write one (!3450 SG-01): other resources may already have been changed at this point with their events not yet arrived,
          // and swapping them together would make that change read as "unchanged" in later comparisons.
          const fingerprint = refreshed.fingerprints.get(mainKey);
          if (!cancelled && resourcesRef.current === resources && fingerprint !== undefined) {
            const fingerprints = new Map(resources.fingerprints);
            fingerprints.set(mainKey, fingerprint);
            resourcesRef.current = { ...resources, fingerprints };
          }
          return;
        }
        if (!cancelled) scheduleReload();
        return;
      }
      // A file outside the list appears in a resource directory: it may be a resource the page requested only after load, so read the current list once before judging.
      const changedPath = event.changedPath;
      if (!changedPath || cancelled || !shouldLiveReloadForChange(changedPath)) return;
      const changedKey = liveReloadPathKey(changedPath);
      const paths = await readResourcePathsRef.current();
      if (!cancelled && paths.some((path) => liveReloadPathKey(path) === changedKey)) {
        scheduleReload();
      }
    };

    for (const directory of watchDirectories) {
      void fileWatcherService
        .watch({ path: directory, recursive: false })
        .then(({ id }) => {
          if (cancelled) {
            void fileWatcherService.unwatch({ id });
            return;
          }
          watcherIds.push(id);
          subscriptions.push(
            fileWatcherService.onDynamicChange(id)((event) => void handleChange(event)),
          );
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          // Auto-refresh is only a convenience; when watching fails the page works as usual and the user can still refresh manually.
          logger.warn("[browser-use] Failed to watch the local page resource folder, auto refresh is unavailable for it", {
            error: error instanceof Error ? error.message : String(error),
          });
        });
    }

    return () => {
      cancelled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      for (const subscription of subscriptions) subscription.dispose();
      for (const id of watcherIds) void fileWatcherService.unwatch({ id }).catch(() => {});
    };
    // setWatchDirectories keeps the old array when the content is unchanged, so a dom-ready re-read does not rebuild the watcher
  }, [watchDirectories, fileWatcherService]);

  useEffect(() => {
    pendingRef.current = false;
  }, [filePath]);

  useEffect(() => {
    if (isVisible && pendingRef.current) reloadRef.current();
  }, [isVisible]);
}
