/**
 * provider-builtin-tool-compat standard call example: frames go to the rewriter one by one in the SSE transform, and buffered frames are emitted at stream end.
 */
import { ProviderBuiltinToolStreamRewriter, type SseFrame } from "./contract.js";

export function exampleRewriteFrames(
  frames: ReadonlyArray<{ frame: SseFrame; parsed: Record<string, unknown> | undefined }>,
): SseFrame[] {
  const rewriter = new ProviderBuiltinToolStreamRewriter();
  const output: SseFrame[] = [];
  for (const { frame, parsed } of frames) output.push(...rewriter.push(frame, parsed));
  output.push(...rewriter.finish());
  return output;
}
