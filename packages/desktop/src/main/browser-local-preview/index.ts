import { BrowserWindow, ipcMain, webContents, type Session, type WebContents } from "electron";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BROWSER_LOCAL_PREVIEW_SCHEME, PlatformChannels } from "@spark/shared";
import type { BrowserLocalPreviewContract } from "@desktop/main/browser-local-preview/contract.js";

export const BROWSER_LOCAL_PREVIEW_PRIVILEGES = {
  scheme: BROWSER_LOCAL_PREVIEW_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
};

function isContained(root: string, path: string): boolean {
  const child = relative(root, path);
  return (
    child !== "" && !isAbsolute(child) && child.split(sep).every((part) => !part.startsWith("."))
  );
}

// Resources are now read via the handle and no longer go through net.fetch (which would reopen the file by path), so a MIME mapping comes along.
// No charset is written: the encoding of HTML/scripts/styles is still decided by the page meta or browser default, consistent with the original file protocol.
const PREVIEW_MIME_BY_EXTENSION: Record<string, string> = {
  ".html": "text/html",
  ".htm": "text/html",
  ".xhtml": "application/xhtml+xml",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".map": "application/json",
  ".wasm": "application/wasm",
  ".xml": "application/xml",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".pdf": "application/pdf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".apng": "image/apng",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  // The following fills in the types that net.fetch(file://) returned by extension on Electron 44 / macOS before the fix, avoiding these files
  // falling back to octet-stream + nosniff after the switch to handle reads, which would keep them from displaying or loading (review !3740 SG-01).
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".vtt": "text/vtt",
  ".yaml": "application/x-yaml",
  ".yml": "application/x-yaml",
  ".rtf": "text/rtf",
  ".zip": "application/zip",
  ".gltf": "model/gltf+json",
  ".glb": "model/gltf-binary",
  ".heic": "image/heic",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".opus": "audio/ogg",
  ".oga": "audio/ogg",
  ".weba": "audio/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  // Before the fix these three kinds relied on content sniffing for text/plain; given standard types, scripts and manifests load normally.
  ".log": "text/plain",
  ".cjs": "text/javascript",
  ".webmanifest": "application/manifest+json",
};

// O_NONBLOCK makes open of special files like FIFOs return immediately, after which fstat rejects them; otherwise open would block the handler.
// Windows has no such flag and no FIFO that can sit in an ordinary directory, so it is not added there.
const PREVIEW_OPEN_FLAGS =
  constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NONBLOCK);

/**
 * Open a preview resource and validate the file identity. On success return the bound handle, and all later reads use only it; on refusal close the handle and return null.
 *
 * Root cause (ZP-20261105-09): a hard link inside the subtree still realpaths to itself while sharing an inode with a file outside the subtree,
 * so a pure path-prefix check would let it through, and page JS could read .ssh/.env and such outside the subtree.
 * Fix:
 * 1. open binds the object first, and the path is never reopened afterwards, eliminating the "path swapped after the check passed" window;
 * 2. the real path must still be inside the preview root, and its (dev, ino) must match the handle's fstat result;
 * 3. the handle must be a regular file with exactly one name (nlink === 1) and a file index (ino !== 0).
 * On Windows, Node's fstat/stat is filled by libuv through NT interfaces: dev (volume serial number), ino (file index), nlink (NumberOfLinks),
 * compared with the same scheme as POSIX, so no per-platform branch is needed.
 */
async function openPreviewFile(
  root: string,
  path: string,
  warn: (message: string) => void,
): Promise<{ handle: FileHandle; size: number } | null> {
  const handle = await open(path, PREVIEW_OPEN_FLAGS);
  let accepted = false;
  try {
    const named = await realpath(path);
    if (!isContained(root, named)) return null;
    const namedStat = await stat(named, { bigint: true });
    // fstat sits after the identity comparison, keeping nlink's final judgment as close to the read as possible.
    const opened = await handle.stat({ bigint: true });
    if (opened.dev !== namedStat.dev || opened.ino !== namedStat.ino) {
      warn(`[browser-local-preview] opened file identity changed: ${path}`);
      return null;
    }
    if (!opened.isFile()) return null;
    if (opened.nlink !== 1n) {
      warn(`[browser-local-preview] rejected multi-link file (nlink=${opened.nlink}): ${path}`);
      return null;
    }
    if (opened.ino === 0n) {
      warn(`[browser-local-preview] file identity unavailable: ${path}`);
      return null;
    }
    accepted = true;
    return { handle, size: Number(opened.size) };
  } finally {
    if (!accepted) await handle.close();
  }
}

export function createBrowserLocalPreview(
  warn: (message: string) => void = () => {},
): BrowserLocalPreviewContract {
  // A full exit clears the browser tabs; sharing the signing key within the process supports refresh and guest recovery, no second persisted state needed.
  const key = randomBytes(32);
  const sign = (rootUrl: string) => createHmac("sha256", key).update(rootUrl).digest("hex");
  return {
    async resolveNavigation(input) {
      const source = new URL(input);
      if (source.protocol !== "file:") return input;
      if (source.host || !/\.html?$/i.test(source.pathname))
        throw new Error("Only local HTML can be previewed");
      const path = fileURLToPath(source);
      const root = await realpath(dirname(path));
      const file = await realpath(path);
      if (
        dirname(root) === root ||
        basename(root).startsWith(".") ||
        !isContained(root, file) ||
        !(await stat(file)).isFile()
      ) {
        throw new Error("HTML is outside the preview directory");
      }
      const rootUrl = pathToFileURL(root + sep).href;
      // A Windows junction can also point a local path at a UNC; network shares must still be rejected after resolution.
      if (new URL(rootUrl).host) throw new Error("Network files cannot be previewed");
      const url = new URL(
        `${BROWSER_LOCAL_PREVIEW_SCHEME}://${sign(rootUrl)}/${encodeURIComponent(rootUrl)}/${encodeURIComponent(basename(path))}`,
      );
      url.search = source.search;
      url.hash = source.hash;
      return url.href;
    },
    async respond(request) {
      try {
        if (request.method !== "GET" && request.method !== "HEAD")
          return new Response(null, { status: 405 });
        const url = new URL(request.url);
        const [, encodedRoot, ...encodedSegments] = url.pathname.split("/");
        const rootUrl = decodeURIComponent(encodedRoot ?? "");
        if (
          url.protocol !== `${BROWSER_LOCAL_PREVIEW_SCHEME}:` ||
          url.port ||
          url.username ||
          url.password ||
          !/^[a-f0-9]{64}$/.test(url.hostname) ||
          !timingSafeEqual(Buffer.from(url.hostname, "hex"), Buffer.from(sign(rootUrl), "hex"))
        ) {
          return new Response(null, { status: 403 });
        }
        const root = fileURLToPath(rootUrl);
        const canonicalRoot = await realpath(root);
        if (resolve(root) !== canonicalRoot) return new Response(null, { status: 403 });
        const segments = encodedSegments.map(decodeURIComponent);
        if (
          !segments.length ||
          segments.some(
            (part) => !part || part.startsWith(".") || part.includes("\0") || /[\\/:]/.test(part),
          )
        ) {
          return new Response(null, { status: 403 });
        }
        // A file page's original cross-file permission is not sandbox-restricted; the preview only hands resources that passed handle identity validation to the loader.
        const path = resolve(canonicalRoot, ...segments);
        const opened = await openPreviewFile(canonicalRoot, path, warn);
        if (!opened) return new Response(null, { status: 403 });
        const { handle, size } = opened;
        const headers = new Headers({
          "Content-Type":
            PREVIEW_MIME_BY_EXTENSION[extname(path).toLowerCase()] ?? "application/octet-stream",
          "Content-Length": String(size),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        if (request.method === "HEAD" || size === 0) {
          await handle.close();
          return new Response(request.method === "HEAD" ? null : new Uint8Array(0), {
            status: 200,
            headers,
          });
        }
        // Reads go only through the validated handle; the FileHandle closes automatically when the stream ends or is canceled.
        // Read only up to the length from fstat: Content-Length comes from the same fstat, and if a dev server rewrites the file mid-read,
        // reading to EOF would make the actual byte count disagree with the declared one, and Chromium judges ERR_CONTENT_LENGTH_MISMATCH (review !3740).
        // Empty files already returned above, because end: -1 is not a valid range.
        return new Response(
          Readable.toWeb(handle.createReadStream({ start: 0, end: size - 1 })) as ReadableStream,
          { status: 200, headers },
        );
      } catch {
        return new Response(null, { status: 404 });
      }
    },
  };
}

export function installBrowserLocalPreview(
  browserSession: Session,
  warn?: (message: string) => void,
): void {
  // Only acts on the built-in browser partition; raw file is sealed first, and an initialization failure must not fall back to the unrestricted loader.
  browserSession.protocol.handle("file", () => Response.error());
  const preview = createBrowserLocalPreview(warn);
  browserSession.protocol.handle(BROWSER_LOCAL_PREVIEW_SCHEME, (request) =>
    preview.respond(request),
  );
  const generations = new WeakMap<WebContents, number>();
  ipcMain.handle(PlatformChannels.BrowserViewLoadUrl, async (event, payload: unknown) => {
    if (
      !payload ||
      typeof payload !== "object" ||
      !("webContentsId" in payload) ||
      !("url" in payload) ||
      typeof payload.webContentsId !== "number" ||
      !Number.isSafeInteger(payload.webContentsId) ||
      typeof payload.url !== "string"
    ) {
      throw new TypeError("Invalid browser navigation");
    }
    const win = BrowserWindow.fromWebContents(event.sender);
    const guest = webContents.fromId(payload.webContentsId);
    if (
      !win ||
      win.webContents !== event.sender ||
      event.senderFrame !== event.sender.mainFrame ||
      !guest ||
      guest.hostWebContents !== event.sender ||
      guest.session !== browserSession
    ) {
      throw new Error("Browser navigation owner mismatch");
    }
    const protocol = new URL(payload.url).protocol;
    if (
      !["about:", "data:", "file:", "http:", "https:", `${BROWSER_LOCAL_PREVIEW_SCHEME}:`].includes(
        protocol,
      )
    )
      throw new Error("Unsupported browser URL");
    const generation = (generations.get(guest) ?? 0) + 1;
    generations.set(guest, generation);
    const isCurrent = () => !guest.isDestroyed() && generations.get(guest) === generation;
    try {
      const url = await preview.resolveNavigation(payload.url);
      // File IO may finish later than the next navigation; a stale result must not take the user back to the old page.
      if (isCurrent()) await guest.loadURL(url);
    } catch (error) {
      // A file error superseded by a new navigation must not write back to the UI either, avoiding an old error covering a new page that already succeeded.
      if (isCurrent()) throw error;
    }
  });
}
