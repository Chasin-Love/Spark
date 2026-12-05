import type { SaveFileRequest, SaveFileResult } from "@spark/shared";

const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;
const DOWNLOAD_URL_RETENTION_MS = 40_000;

async function readDownloadBytes(url: string): Promise<ArrayBuffer> {
  const parsed = new URL(url, window.location.href);
  if (!["https:", "http:", "data:", "blob:"].includes(parsed.protocol))
    throw new Error("download_failed");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const response = await fetch(parsed.href, { signal: controller.signal });
    if (!response.ok) throw new Error("download_failed");
    if (Number(response.headers.get("content-length")) > MAX_DOWNLOAD_BYTES)
      throw new Error("file_too_large");
    if (!response.body) {
      const data = await response.arrayBuffer();
      if (data.byteLength > MAX_DOWNLOAD_BYTES) throw new Error("file_too_large");
      return data;
    }
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_DOWNLOAD_BYTES) throw new Error("file_too_large");
      chunks.push(next.value);
    }
    const data = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      data.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return data.buffer;
  } finally {
    clearTimeout(timeout);
    controller.abort();
    await reader?.cancel().catch(() => undefined);
  }
}

export async function saveBrowserFile(payload: SaveFileRequest): Promise<SaveFileResult> {
  let objectUrl: string | undefined;
  let anchor: HTMLAnchorElement | undefined;
  let dispatched = false;
  try {
    const data = payload.data ?? (await readDownloadBytes(payload.sourceUrl));
    if (data.byteLength > MAX_DOWNLOAD_BYTES) throw new Error("file_too_large");
    // the file name comes from an upstream artifact; strip paths and platform-illegal characters so the browser does not treat it as a target directory.
    const leafName = payload.suggestedName.split(/[\\/]/).pop() || "download";
    const filename =
      Array.from(leafName, (character) =>
        character.charCodeAt(0) < 32 || '<>:"|?*'.includes(character) ? "_" : character,
      )
        .join("")
        .trim() || "download";
    objectUrl = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
    anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    dispatched = true;
    // browser downloads have no reliable on-disk receipt; success only means the bytes were handed to the downloader.
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error && error.message === "file_too_large"
          ? "file_too_large"
          : "save_failed",
    };
  } finally {
    anchor?.remove();
    if (objectUrl) {
      const completedUrl = objectUrl;
      // Safari may wait for a download confirmation after click; revoking on the next task would expire the download link early.
      // downloads have no completion receipt; keep it for a bounded time for the browser to consume, and release immediately if dispatch fails.
      if (dispatched)
        setTimeout(() => URL.revokeObjectURL(completedUrl), DOWNLOAD_URL_RETENTION_MS);
      else URL.revokeObjectURL(completedUrl);
    }
  }
}
