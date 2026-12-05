import { useEffect, useMemo, useRef, useState } from "react";
import { PROTOCOL_V4_LIMITS } from "@spark/shared/zcode-protocol-v4";
import { logger } from "@/logger.js";
import { useV4Conversation } from "@/v4/V4ConversationContext.js";

/**
 * Byte reading for content artifacts (`file` / `markdown`).
 *
 * It follows the chunking idiom of `attachmentRead` word for word: one chunk is ≤ 512 KiB, and a null `nextOffset` means the read is done.
 * The upper bound for assembling everything in memory is `ARTIFACT_CAPS.maxFileBytes` (= 20 MiB, same level as attachments),
 * and at this scale a one-shot Blob is much simpler than having every viewer do its own range reads: the viewers are all existing leaf components,
 * and what they want is a Blob / ArrayBuffer, not a cursor.
 *
 * ```
 * offset 0 ──read──▶ {dataBase64, mediaType, totalBytes, nextOffset}
 *        ◀──────────  decode into a Uint8Array and push into chunks[]
 *   nextOffset ──read──▶ …  until null
 *        ▼
 *   join into one Uint8Array ─▶ Blob ─▶ objectUrl (revoked on unmount / version change)
 * ```
 */

/** Bytes per chunk. It uses the same constant as attachments and does not mint another: the gateway's upper bound is that one. */
const CHUNK_BYTES = PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes;

/**
 * The maximum number of chunks read for one artifact. 20 MiB / 512 KiB = 40 chunks, with a 2x margin as an infinite-loop brake:
 * an implementation that refuses to converge `nextOffset` to null should not lock up the render thread.
 */
const MAX_CHUNKS = 96;

interface WorkflowRunArtifactBytesState {
  bytes: Uint8Array<ArrayBuffer> | null;
  blob: Blob | null;
  /** The Blob's object URL; used by `<img src>` / PdfViewer. Revoked automatically on unmount and on version change. */
  objectUrl: string | null;
  /** The contentType on the journal record (not the one the store re-sniffed): the exact-match contract for renderer dispatch. */
  mediaType: string | null;
  totalBytes: number | null;
  loading: boolean;
  error: string | null;
  /**
   * Which version `bytes` belongs to. After a version change, before the effect clears the old state, there is one frame in which `version` is already the new value while `bytes`
   * is still the old version's; a viewer flashing for one frame is harmless, but the copy for "Open as file" is written only once, and wrong bytes would be wrong forever:
   * such consumers must check it, rather than trust "the currently rendered version".
   */
  bytesVersion: number | null;
}

function emptyState(): WorkflowRunArtifactBytesState {
  return {
    bytes: null,
    blob: null,
    objectUrl: null,
    mediaType: null,
    totalBytes: null,
    loading: false,
    error: null,
    bytesVersion: null,
  };
}

/** base64 → bytes. `atob` is always present in the renderer (Electron and browsers are both Chromium). */
function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * bytes → base64. The office viewer takes only `FileBinaryPreview.dataBase64`, so this return path is necessary.
 *
 * In segments (8 KiB) instead of `String.fromCharCode(...bytes)`: the latter blows up on 20 MiB with
 * "Maximum call stack size exceeded", because it spreads into 20 million arguments.
 */
export function encodeBytesToBase64(bytes: Uint8Array<ArrayBuffer>): string {
  const step = 0x2000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
  }
  return btoa(binary);
}

export function useWorkflowRunArtifactBytes(options: {
  sessionId: string;
  runId: string;
  artifactId: string;
  version: number;
  /** When turned off nothing is read and no object URL is left behind (the preset dashboard and the collapsed state both rely on it to skip the whole chain). */
  enabled?: boolean;
}): WorkflowRunArtifactBytesState {
  const { workflowRunArtifactRead } = useV4Conversation();
  const [state, setState] = useState<WorkflowRunArtifactBytesState>(emptyState);
  // Object URLs already issued: they must be revoked on unmount and on version change, otherwise every version flip leaks 20 MiB.
  const objectUrlRef = useRef<string | null>(null);

  const { artifactId, runId, sessionId, version } = options;
  const enabled =
    options.enabled !== false &&
    sessionId.length > 0 &&
    runId.length > 0 &&
    artifactId.length > 0 &&
    version > 0;

  useEffect(() => {
    const revokePrevious = () => {
      if (objectUrlRef.current !== null) {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(objectUrlRef.current);
        }
        objectUrlRef.current = null;
      }
    };
    revokePrevious();
    setState(emptyState());
    if (!enabled) return;

    let alive = true;
    setState((current) => ({ ...current, loading: true }));
    void (async () => {
      try {
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let offset = 0;
        let mediaType = "application/octet-stream";
        let totalBytes = 0;
        for (let index = 0; index < MAX_CHUNKS; index += 1) {
          const result = await workflowRunArtifactRead({
            sessionId,
            runId,
            artifactId,
            version,
            offset,
            limit: CHUNK_BYTES,
          });
          if (!alive) return;
          mediaType = result.mediaType;
          totalBytes = result.totalBytes;
          chunks.push(decodeBase64(result.dataBase64));
          if (result.nextOffset === null) break;
          offset = result.nextOffset;
        }
        if (!alive) return;
        const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
        const bytes = new Uint8Array(size);
        let cursor = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, cursor);
          cursor += chunk.length;
        }
        const blob = new Blob([bytes], { type: mediaType });
        // There is no createObjectURL in jsdom: not getting a URL is not an error, it only means the `<img>` path cannot be used,
        // and the Blob / bytes paths still work (that is what PdfViewer and the office viewer read).
        const objectUrl =
          typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
            ? URL.createObjectURL(blob)
            : null;
        objectUrlRef.current = objectUrl;
        setState({
          bytes,
          blob,
          objectUrl,
          mediaType,
          totalBytes,
          loading: false,
          error: null,
          bytesVersion: version,
        });
      } catch (caught) {
        if (!alive) return;
        const message = caught instanceof Error ? caught.message : String(caught);
        logger.warn("[workflow-artifacts] Failed to read the artifact bytes", {
          artifactId,
          error: message,
          runId,
          sessionId,
          version,
        });
        setState({ ...emptyState(), error: message });
      }
    })();

    return () => {
      alive = false;
      revokePrevious();
    };
  }, [artifactId, enabled, runId, sessionId, version, workflowRunArtifactRead]);

  return useMemo(() => state, [state]);
}
