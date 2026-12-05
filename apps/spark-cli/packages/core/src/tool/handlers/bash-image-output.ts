import { readFile, stat } from "node:fs/promises";
import {
  READ_IMAGE_MAX_DIMENSION,
  detectImageMediaType,
  parseImageDataUrl,
  type TraceContext,
} from "@spark/contracts";
import type { ToolExecutionContext } from "../types.js";
import { stripClaudeCodeHintLines } from "./bash-semantics.js";

const MAX_IMAGE_FILE_BYTES = 20 * 1024 * 1024;
// The RIFF header: 4 bytes "RIFF" + 4 bytes of little-endian length, the length field recording the file's total length minus these 8 bytes.
const RIFF_SIZE_OFFSET = 4;
const RIFF_HEADER_BYTES = 8;

export interface BashImageSource {
  artifactPath?: string;
  artifactSize?: number;
  inline: string;
}

export async function prepareBashImageOutput(
  stdout: BashImageSource,
  context: ToolExecutionContext,
): Promise<{ stdout: string } | undefined> {
  const source = stripClaudeCodeHintLines(await readBashImageSource(stdout));
  const parsed = parseImageDataUrl(source);
  // The declared type must first agree with the magic bytes, for two reasons: the resize adapter passes WebP through as-is without decoding;
  // for other formats it decodes by content but returns the original bytes under the declared type. Without the check, arbitrary bytes declared image/webp,
  // or a mistyped image (e.g. a PNG labeled JPEG), would go to the provider carrying the wrong type.
  if (!parsed || detectImageMediaType(parsed.data) !== parsed.mediaType) return undefined;
  // WebP is not decoded, and a truncated WebP with an intact header passes the previous step; only the RIFF header's declared total file length reveals the truncation.
  if (parsed.mediaType === "image/webp" && isTruncatedRiff(parsed.data)) return undefined;
  if (!context.imageProcessorPort) return { stdout: parsed.dataUrl };

  try {
    const resized = await context.imageProcessorPort.resizeToFit(
      {
        data: parsed.data,
        maxDimension: READ_IMAGE_MAX_DIMENSION,
        mediaType: parsed.mediaType,
        trace: createToolTrace(context),
      },
      { signal: context.abortSignal },
    );
    return {
      stdout: `data:${resized.mediaType};base64,${Buffer.from(resized.data).toString("base64")}`,
    };
  } catch (error) {
    if (context.abortSignal.aborted) throw error;
    // Any resize failure falls back to text. It used to pass on magic bytes alone after a decode failure: a truncated or corrupted image
    // with an intact header would go out as an image block, and after the provider rejected it, the bad image replayed with the session history, failing every later request.
    return undefined;
  }
}

async function readBashImageSource(stdout: BashImageSource): Promise<string> {
  if (!stdout.artifactPath) return stdout.inline;

  try {
    const size = stdout.artifactSize ?? (await stat(stdout.artifactPath)).size;
    if (size > MAX_IMAGE_FILE_BYTES) return stdout.inline;
    return await readFile(stdout.artifactPath, "utf8");
  } catch {
    // Image recognition is a provider-visible enhancement; when the artifact temp file is missing, it falls back to inline output, keeping Bash's original result.
    return stdout.inline;
  }
}

// The magic bytes already confirmed WebP before the call, and the data is at least 12 bytes, so the length field is safe to read.
function isTruncatedRiff(data: Uint8Array): boolean {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return data.byteLength < view.getUint32(RIFF_SIZE_OFFSET, true) + RIFF_HEADER_BYTES;
}

function createToolTrace(context: ToolExecutionContext): TraceContext {
  return {
    traceId: context.traceId,
    spanId: context.spanId,
    parentSpanId: context.parentSpanId,
    sessionId: context.sessionId,
    turnId: context.turnId,
    attributes: {
      toolCallId: context.toolCallId,
      toolName: "Bash",
    },
  } as unknown as TraceContext;
}
