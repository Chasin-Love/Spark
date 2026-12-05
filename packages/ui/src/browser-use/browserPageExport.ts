import type {
  CaptureBrowserGuestPageRequest,
  CaptureBrowserGuestPageResult,
  SaveFileRequest,
  SaveFileResult,
} from "@spark/shared";
import { isDefaultBrowserOpenableUrl } from "@/embeddedBrowserHelpers.js";

// The embedded browser human user's "export PNG / PDF" (docs/browser-use/2026-10-16-browser-device-presets-and-export-spec.md).
// PDF is produced by the renderer calling <webview>.printToPDF directly; PNG must go through main for frame capture (renderer-side capturePage would
// natively crash the renderer - the same pit Agent screenshots avoid). Both land on disk via the existing saveFile, without changing guest metrics.

export type BrowserPageExportKind = "pdf" | "png";

export type BrowserPageExportResult =
  | { status: "saved"; path: string }
  | { status: "canceled" }
  | { status: "failed"; error: string };

export interface BrowserPageExportWebview {
  /** The guest webContents id; valid after dom-ready, main captures frames by it */
  getWebContentsId(): number;
  printToPDF(options: {
    printBackground?: boolean;
    preferCSSPageSize?: boolean;
  }): Promise<Uint8Array>;
  getTitle(): string;
}

const MAX_FILE_STEM_LENGTH = 120;
// Characters disallowed in filenames on both Windows and macOS, plus control characters (including newline and tab).
const UNSAFE_FILE_NAME_CHARS = /[\\/:*?"<>|\p{Cc}]+/gu;

/** Suggests a filename from the page title: strips disallowed characters, folds whitespace, truncates; falls back to page when empty. */
export function browserExportFileName(title: string, kind: BrowserPageExportKind): string {
  const stem = title
    .replace(UNSAFE_FILE_NAME_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_FILE_STEM_LENGTH)
    .trim();
  return `${stem || "page"}.${kind}`;
}

/** The same availability condition as "open in default browser": only Web URLs and file URLs are allowed. */
export function canExportBrowserPage(url: string): boolean {
  return Boolean(url) && isDefaultBrowserOpenableUrl(url);
}

function toOwnedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  // A Uint8Array may be a view over a larger buffer; copy out an independent ArrayBuffer before the IPC structured clone.
  return Uint8Array.from(bytes).buffer;
}

async function readExportBytes({
  captureGuestPage,
  kind,
  webview,
}: {
  captureGuestPage: (
    request: CaptureBrowserGuestPageRequest,
  ) => Promise<CaptureBrowserGuestPageResult>;
  kind: BrowserPageExportKind;
  webview: BrowserPageExportWebview;
}): Promise<ArrayBuffer> {
  if (kind === "pdf") {
    return toOwnedArrayBuffer(
      await webview.printToPDF({ printBackground: true, preferCSSPageSize: true }),
    );
  }
  const webContentsId = webview.getWebContentsId();
  if (!(webContentsId > 0)) throw new Error("guest_not_ready");
  const captured = await captureGuestPage({ webContentsId });
  if (!captured.success || !captured.data) throw new Error(captured.error ?? "capture_failed");
  return captured.data;
}

export async function exportBrowserPage({
  captureGuestPage,
  kind,
  saveFile,
  webview,
}: {
  captureGuestPage: (
    request: CaptureBrowserGuestPageRequest,
  ) => Promise<CaptureBrowserGuestPageResult>;
  kind: BrowserPageExportKind;
  saveFile: (request: SaveFileRequest) => Promise<SaveFileResult>;
  webview: BrowserPageExportWebview;
}): Promise<BrowserPageExportResult> {
  try {
    const data = await readExportBytes({ captureGuestPage, kind, webview });
    const saved = await saveFile({
      data,
      suggestedName: browserExportFileName(webview.getTitle(), kind),
    });
    if (saved.canceled) return { status: "canceled" };
    if (!saved.success || !saved.path)
      return { status: "failed", error: saved.error ?? "save_failed" };
    return { status: "saved", path: saved.path };
  } catch (error) {
    return { status: "failed", error: error instanceof Error ? error.message : String(error) };
  }
}
