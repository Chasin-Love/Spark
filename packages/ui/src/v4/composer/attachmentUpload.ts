// Attachment command surface (UI side): SparkPromptAttachment (composer serialization output) -> AttachmentRef
// (the v4 sendText/createSession attachments reference model).
//
// Dispatch rules (the dual of the CLI attachment-refs.ts mapping):
// - localPath (desktop mainstream: native picker / drag-and-drop getPathForFile / long-paste temp file /
//   oversized image path downgrade) -> the ref carries the absolute path directly, zero upload;
// - dataBase64 (inline images such as pasted screenshots) -> high-level put (internally begin/chunk/commit) -> artifact ref;
// - textContent (text without a path, web fallback surface) -> encode, then also go through put;
// - none of the three (metadata only) -> drop with a warning (no content to send, no forged reference).
import type { SparkPromptAttachment } from "@spark/shared";
import type {
  AttachmentRef,
  V4AttachmentPutParams,
  V4AttachmentPutResult,
} from "@spark/shared/forge-protocol-v4";
import { logger } from "@/logger.js";
import type { AttachmentUploadOptions } from "@/v4/attachmentUploadTransaction.js";

export type AttachmentPutFn = (
  params: V4AttachmentPutParams,
  options?: AttachmentUploadOptions,
) => Promise<V4AttachmentPutResult>;

function encodeTextToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function base64ByteLength(dataBase64: string): number {
  const padding = dataBase64.endsWith("==") ? 2 : dataBase64.endsWith("=") ? 1 : 0;
  return Math.floor((dataBase64.length * 3) / 4) - padding;
}

/** A single attachment -> AttachmentRef (via a chunk transaction when upload is needed). Returns null = no content to send (dropped). */
export async function uploadComposerAttachment(
  put: AttachmentPutFn,
  sessionId: string,
  attachment: SparkPromptAttachment,
  options?: AttachmentUploadOptions,
): Promise<AttachmentRef | null> {
  const fileName = attachment.filename;
  const mime = attachment.mimeType;
  const source =
    attachment.kind === "file" && attachment.sourceKind
      ? { sourceKind: attachment.sourceKind, messageCount: attachment.messageCount }
      : {};
  // The audio variant has no sizeBytes field; read it uniformly via narrowing.
  const sizeBytes =
    "sizeBytes" in attachment && typeof attachment.sizeBytes === "number"
      ? attachment.sizeBytes
      : undefined;
  if (attachment.localPath) {
    return {
      ...source,
      ref: attachment.localPath,
      fileName,
      mime,
      bytes: sizeBytes ?? 0,
    };
  }
  const dataBase64 =
    "dataBase64" in attachment && attachment.dataBase64
      ? attachment.dataBase64
      : "textContent" in attachment && attachment.textContent !== undefined
        ? encodeTextToBase64(attachment.textContent)
        : null;
  if (dataBase64 === null) {
    logger.warn(
      `[v4-composer] The attachment has no content to send (no localPath/dataBase64/textContent), dropped: ${fileName}`,
    );
    return null;
  }
  const { ref } = await put({ sessionId, fileName, mime, dataBase64 }, options);
  return {
    ...source,
    ref,
    fileName,
    mime,
    bytes: sizeBytes ?? base64ByteLength(dataBase64),
  };
}

/**
 * Attachment array -> AttachmentRef[] (order preserved). A put failure is thrown as is (the caller aborts the send, the draft is kept).
 */
export async function uploadComposerAttachments(
  put: AttachmentPutFn,
  sessionId: string,
  attachments: readonly SparkPromptAttachment[],
): Promise<AttachmentRef[]> {
  const refs: AttachmentRef[] = [];
  for (const attachment of attachments) {
    const ref = await uploadComposerAttachment(put, sessionId, attachment);
    if (ref) {
      refs.push(ref);
    }
  }
  return refs;
}
