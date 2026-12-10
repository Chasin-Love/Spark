// The attachment command side: the protocol-boundary mapping of AttachmentRef (reference model) -> core TurnAttachment.
//
// The two forms of a ref (dual to the projection-side buildUserInputRow comment "local path / artifact URI"):
// 1. URI ref (zcode-artifact:// and others with scheme:/) - a content reference staged via the attachment chunk transaction:
//    - Image: content carries the URI directly, and the core attachment-artifacts resolution chain reads back a data URL
//      at model request time (same shape as the externalizePromptAttachments product; not decoded inline here,
//      avoiding inflating memory on large images at the command layer).
//    - PDF: keep the URI for the core PDF resolver; other non-image: read back the artifact and decode
//      into <=64KiB text per the old decodeTextProtocolAttachment semantics
//      content (over limit/undecodable -> keep only display metadata, never forge content).
// 2. Local path ref (desktop passes an absolute path directly) - mapped as a path reference per the
//    localPath branch of the old mapProtocolPromptAttachment; core already has read thresholds and degradation policy.
import type { TurnAttachment } from "@spark/core";
import type { AttachmentRef } from "@spark/shared/zcode-protocol-v4";
import type { SparkApp } from "../../app/types.js";

const URI_REF_PATTERN = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//;
const INLINE_TEXT_ATTACHMENT_MAX_BYTES = 64 * 1024;

export function isUriAttachmentRef(ref: string): boolean {
  return URI_REF_PATTERN.test(ref);
}

function displayMetaOf(
  ref: AttachmentRef,
): Pick<TurnAttachment, "filename" | "mimeType" | "sizeBytes" | "sourceKind" | "messageCount"> {
  return {
    filename: ref.fileName,
    mimeType: ref.mime,
    sizeBytes: ref.bytes,
    ...(ref.sourceKind ? { sourceKind: ref.sourceKind, messageCount: ref.messageCount } : {}),
  };
}

function isImageRef(ref: AttachmentRef): boolean {
  return ref.mime.split(";", 1)[0]?.trim().toLowerCase().startsWith("image/") ?? false;
}

function isVideoRef(ref: AttachmentRef): boolean {
  return ref.mime.split(";", 1)[0]?.trim().toLowerCase().startsWith("video/") ?? false;
}

function isPdfRef(ref: AttachmentRef): boolean {
  return ref.mime.split(";", 1)[0]?.trim().toLowerCase() === "application/pdf";
}

/** data URL (data:<mime>;base64,<payload>) -> utf8 text; a non-base64 data URL returns its body as-is. */
function decodeDataUrlText(content: string): string | undefined {
  if (!content.startsWith("data:")) return content;
  const commaIndex = content.indexOf(",");
  if (commaIndex === -1) return undefined;
  const header = content.slice(0, commaIndex);
  const payload = content.slice(commaIndex + 1);
  if (!header.includes(";base64")) return decodeURIComponent(payload);
  try {
    return Buffer.from(payload, "base64").toString("utf8");
  } catch {
    return undefined;
  }
}

async function mapAttachmentRef(app: SparkApp, ref: AttachmentRef): Promise<TurnAttachment> {
  const displayMeta = displayMetaOf(ref);
  if (!isUriAttachmentRef(ref.ref)) {
    // Local path reference: handed to the core file/image read chain (thresholds and degradation built in).
    if (isVideoRef(ref)) {
      return { path: ref.ref, type: "video", ...displayMeta };
    }
    return {
      path: ref.ref,
      type: isImageRef(ref) ? "image" : isPdfRef(ref) ? "pdf" : "file",
      ...displayMeta,
    };
  }
  if (ref.sourceKind === "topic-history" || ref.sourceKind === "clipboard-text") {
    // A text material must keep the durable reference; decoding it as an ordinary small file would hide the injected full history again.
    return { content: ref.ref, type: "file", ...displayMeta };
  }
  if (isImageRef(ref)) {
    // Image URI ref: content carries the artifact URI, read back by resolveAttachmentDataUrl at model request stage
    // (same shape as the externalizePromptAttachments product, naturally exempt from a second externalization).
    return { content: ref.ref, path: ref.fileName, type: "image", ...displayMeta };
  }
  if (isVideoRef(ref)) {
    // video URI ref: same structure as image - content carries the artifact URI, read back as a data URL at model request stage.
    return { content: ref.ref, path: ref.fileName, type: "video", ...displayMeta };
  }
  if (isPdfRef(ref)) {
    // A PDF URI ref must keep the durable URI, handed to core to read a data URL; it must not be decoded as UTF-8 text.
    return { content: ref.ref, path: ref.fileName, type: "pdf", ...displayMeta };
  }
  // Non-image URI ref: restore <=64KiB text content per the old decodeTextProtocolAttachment semantics.
  if (ref.bytes > INLINE_TEXT_ATTACHMENT_MAX_BYTES) {
    return { type: "file", ...displayMeta };
  }
  try {
    const artifact = await app.readToolResultArtifact(ref.ref);
    const text = decodeDataUrlText(artifact.content);
    return text !== undefined
      ? { content: text, path: ref.fileName, type: "file", ...displayMeta }
      : { type: "file", ...displayMeta };
  } catch {
    // Reference invalidated (TTL reclaim/write failure): keep display metadata, never failing the whole send.
    return { type: "file", ...displayMeta };
  }
}

/**
 * Shared by sendText/createSession/editUserQuery: attachments reference array -> core TurnAttachment[].
 * Empty array/missing -> undefined (sendInput semantics: no attachments, no field).
 */
export async function mapAttachmentRefsToTurnAttachments(
  app: SparkApp,
  refs: readonly AttachmentRef[] | undefined,
): Promise<TurnAttachment[] | undefined> {
  if (!refs || refs.length === 0) return undefined;
  const mapped = await Promise.all(refs.map((ref) => mapAttachmentRef(app, ref)));
  return mapped.length > 0 ? mapped : undefined;
}
