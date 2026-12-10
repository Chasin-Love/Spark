import {
  SPARK_MCP_BROWSER_SCREENSHOT_CONTENT_INDICES_META_KEY,
  SPARK_MCP_NODE_REPL_BROWSER_USE_META_KEY,
  SPARK_MCP_NODE_REPL_COMPUTER_USE_META_KEY,
  SPARK_MCP_NODE_REPL_CUA_APP_META_KEY,
} from "@spark/contracts/mcp";
import {
  isOfficialCuaImageRefText,
  OFFICIAL_CUA_FRAME_INTEGRITY_META_KEY,
} from "@spark/cua/frame-contract";
import { CUA_APP_ASSOCIATIONS_META_KEY } from "@spark/cua/host-display-contract";
import {
  matchBrowserScreenshotImageIndices,
  type NodeReplRunResult,
  type NodeReplStructuredResult,
} from "@spark/core/repl";
import type { NodeReplCallFacts } from "./call-ledger/contract.js";
import type { CallToolResult } from "@modelcontextprotocol/server";

type EmbeddedContentBlock = CallToolResult["content"][number];

interface EmbeddedMcpResult {
  content: EmbeddedContentBlock[];
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

function parseEmbeddedMcpResult(value: string): EmbeddedMcpResult | undefined {
  const trimmed = value.trim();
  const json = trimmed.startsWith("=>") ? trimmed.slice(2).trim() : trimmed;
  if (!json.startsWith("{")) return undefined;
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== "object") return undefined;
    const candidate = parsed as Record<string, unknown>;
    if (!Array.isArray(candidate.content)) return undefined;
    if (
      candidate.content.some(
        (block) => !block || typeof block !== "object" || typeof (block as { type?: unknown }).type !== "string",
      )
    ) {
      return undefined;
    }
    return {
      content: candidate.content as EmbeddedContentBlock[],
      ...(typeof candidate.isError === "boolean" ? { isError: candidate.isError } : {}),
      ...(candidate.structuredContent && typeof candidate.structuredContent === "object"
        ? { structuredContent: candidate.structuredContent as Record<string, unknown> }
        : {}),
      ...(candidate._meta && typeof candidate._meta === "object"
        ? { _meta: candidate._meta as Record<string, unknown> }
        : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * Multiple observations with screenshots in one cell: only the **last** raster goes to the model.
 *
 * The model called an observation-with-screenshot twice in one cell, so the result has two images,
 * and the exact-raster gate atomically vetoes the whole frame per only-one-final-raster-per-result - the model got neither.
 *
 * Latest-wins is the established producer semantics: coordinates are only valid for the latest raster
 * (the frame-pixel-latest-only test of zcode-cua is exactly this contract); older frames have no use value for the model.
 * So here the last image/authority pair is kept and earlier ones dropped, consistent with the contract, not a gate relaxation -
 * two genuinely different rasters being valid at once is still not allowed.
 *
 * Only handles the CUA image-plus-adjacent-authority atomic pair; images without authority (like Browser Use screenshots) are unaffected.
 */
function keepLatestCuaFrame(results: NodeReplStructuredResult[]) {
  const blocks: EmbeddedContentBlock[] = [];
  const frames: number[][] = [];
  let frameIntegrity: unknown;
  for (const result of results) {
    const content = result.content as EmbeddedContentBlock[];
    const offset = blocks.length;
    let lastFrame: number[] | undefined;
    for (const [index, block] of content.entries()) {
      const next = content[index + 1];
      if (block.type === "image" && next?.type === "text" && isOfficialCuaImageRefText(next.text)) {
        lastFrame = [offset + index, offset + index + 1];
        frames.push(lastFrame);
        frameIntegrity = result._meta?.[OFFICIAL_CUA_FRAME_INTEGRITY_META_KEY];
      }
    }
    // The compact metadata of old frames also goes stale; bind the copies of the same result to the last frame of that result, keeping other text and error details.
    if (lastFrame && result.isError !== true) {
      const metadataText = JSON.stringify(result.structuredContent);
      for (const [index, block] of content.entries()) {
        if (block.type === "text" && block.text === metadataText) lastFrame.push(offset + index);
      }
    }
    blocks.push(...content);
  }
  if (frames.length <= 1) return { content: blocks, frameIntegrity };
  const dropped = new Set(frames.slice(0, -1).flat());
  return { content: blocks.filter((_, index) => !dropped.has(index)), frameIntegrity };
}

const NO_CALL_FACTS: NodeReplCallFacts = {
  cuaApps: [],
  browserScreenshots: [],
  browserUse: false,
  computerUse: false,
};

/**
 * Assembles the MCP tool result. run comes from the Worker result message, which a cell can impersonate, so it is treated only as content;
 * trusted keys only take the facts recorded by the main-thread ledger (20-node-repl-call-ledger.md, Result assembly).
 */
export function toMcpRunResult(
  run: NodeReplRunResult,
  facts: NodeReplCallFacts = NO_CALL_FACTS,
): CallToolResult {
  const textParts: string[] = [];
  // After the SDK result is written through the dedicated sink, no second copy may be parsed from run.result/console logs.
  // Otherwise the model JSON.stringify would degrade the image base64 into plain text, breaking the image/image_ref adjacency.
  const structuredResults = run.structuredResults ?? [];
  const embedded =
    structuredResults.length === 0 && !run.error && run.result !== undefined
      ? parseEmbeddedMcpResult(run.result)
      : undefined;
  const responseMeta = { ...run.responseMeta };
  for (const structured of structuredResults) {
    if (structured._meta) Object.assign(responseMeta, structured._meta);
  }
  if (embedded?._meta) Object.assign(responseMeta, embedded._meta);
  // This key decides whether core persists the original image to disk; REPL code must not be allowed to
  // forge the source via setResponseMeta; only indices matched against real screenshots in the ledger are accepted (see below).
  delete responseMeta[SPARK_MCP_BROWSER_SCREENSHOT_CONTENT_INDICES_META_KEY];
  // Same treatment: the producer app metadata decides which App name and icon the tool card shows. It reaches
  // the merge loop above via `projectToHost` -> `nodeRepl.emitStructuredResult`, and that API hangs on the model-
  // visible REPL globals - a cell emitting one itself could make the card claim it operated another app. So here
  // it is unconditionally dropped; only the identity the main-thread CUA broker recorded in the ledger is accepted.
  // Reason for the fix (MR !3207 review CR-01): it used to read run.cuaApp and run.browserScreenshotImageIndices, but run is
  // the Worker result message, which a cell can impersonate via worker_threads; these two fields are now always ignored.
  delete responseMeta[CUA_APP_ASSOCIATIONS_META_KEY];
  delete responseMeta[SPARK_MCP_NODE_REPL_CUA_APP_META_KEY];
  const cuaApp = facts.cuaApps.at(-1);
  if (cuaApp) responseMeta[SPARK_MCP_NODE_REPL_CUA_APP_META_KEY] = cuaApp;
  // Same treatment: core tags the session browser_use / computer_use based on these two keys. Same-named keys written by a cell via the writable meta channel
  // are always dropped; only the facts recorded by the two brokers in the ledger are written back (session-features-header.md, the supplementary rules for BUA/CUA tags).
  delete responseMeta[SPARK_MCP_NODE_REPL_BROWSER_USE_META_KEY];
  delete responseMeta[SPARK_MCP_NODE_REPL_COMPUTER_USE_META_KEY];
  if (facts.browserUse) responseMeta[SPARK_MCP_NODE_REPL_BROWSER_USE_META_KEY] = true;
  if (facts.computerUse) responseMeta[SPARK_MCP_NODE_REPL_COMPUTER_USE_META_KEY] = true;
  const { content: structuredContent, frameIntegrity } = keepLatestCuaFrame(structuredResults);
  // Silent screenshots also carry validation info; merging in call order would overwrite the visible frame; only take the validation info from the same result as the kept image.
  if (frameIntegrity !== undefined && !run.error) {
    responseMeta[OFFICIAL_CUA_FRAME_INTEGRITY_META_KEY] = frameIntegrity;
  } else if (structuredResults.length > 0) {
    delete responseMeta[OFFICIAL_CUA_FRAME_INTEGRITY_META_KEY];
  }
  const structuredContentResult = [...structuredResults]
    .reverse()
    .find((structured) => structured.structuredContent !== undefined);
  const structuredIsError = structuredResults.some((structured) => structured.isError === true);
  if (run.error) {
    // If node_repl hid the generic MCP failure prefix with message-only, the analysis chain
    // consuming only model result text cannot tell success from failure. Returns error.message and the recovery note of the failed tool;
    // the generic bridge projects stable markers based on isError; error type, stack and pre-failure logs stay omitted.
    textParts.push(run.error.message);
  } else {
    if (run.logs) textParts.push(run.logs);
    if (structuredResults.length === 0 && run.result !== undefined && !embedded) {
      textParts.push(`=> ${run.result}`);
    }
  }

  // After the SDK throws, the recovery note of the failed tool still needs to be passed, excluding duplicate error messages and frame references that lost their images.
  const failedContent = structuredResults
    .filter((result) => result.isError === true)
    .flatMap((result) => result.content as EmbeddedContentBlock[])
    .filter(
      (block) =>
        block.type === "text" &&
        typeof block.text === "string" &&
        block.text !== run.error?.message &&
        !isOfficialCuaImageRefText(block.text),
    );

  const content = [
    ...(run.error
      ? failedContent
      : structuredResults.length > 0
        ? structuredContent
        : (run.images ?? []).map((image) => ({
            type: "image" as const,
            data: image.base64,
            mimeType: image.mimeType,
          }))),
    ...(structuredResults.length > 0
      ? // A structured observation already carries the screenshot; when the model emitImage the same image again, only the copy in the structured result is kept.
        // Dedup must be byte-equal: keep the original pixels of the screenshot and its frame_id binding; different images are still rejected by frame validation.
        (run.images ?? [])
          .filter(
            (image) =>
              !structuredContent.some(
                (block) =>
                  block.type === "image" &&
                  (block as { data?: string }).data === image.base64,
              ),
          )
          .map((image) => ({
            type: "image" as const,
            data: image.base64,
            mimeType: image.mimeType,
          }))
      : []),
    ...(embedded?.content ?? []),
    ...(textParts.length > 0 ? [{ type: "text" as const, text: textParts.join("\n") }] : []),
  ];

  // Text leading would make some compatible gateways drop the following images; when moving, keep the image-plus-adjacent-frame-reference atomic pair.
  const mediaBlocks: EmbeddedContentBlock[] = [];
  const remainingBlocks: EmbeddedContentBlock[] = [];
  for (const [index, block] of content.entries()) {
    const isFrameReference =
      block.type === "text" &&
      content[index - 1]?.type === "image" &&
      isOfficialCuaImageRefText(block.text);
    if (block.type === "image" || isFrameReference) mediaBlocks.push(block);
    else remainingBlocks.push(block);
  }
  const orderedContent = [...mediaBlocks, ...remainingBlocks];
  // Only use ledger-confirmed screenshot bytes, writing indices back by final position, avoiding mislabeling other images after sorting.
  const images = orderedContent.flatMap((block, index) =>
    block.type === "image" ? [{ index, base64: block.data, mimeType: block.mimeType }] : [],
  );
  const browserScreenshotContentIndices = matchBrowserScreenshotImageIndices(
    images,
    facts.browserScreenshots,
  ).map((index) => images[index]!.index);

  return {
    content:
      orderedContent.length > 0 ? orderedContent : [{ type: "text" as const, text: "(no output)" }],
    ...(run.error || embedded?.isError || structuredIsError ? { isError: true } : {}),
    ...(structuredContentResult?.structuredContent !== undefined
      ? { structuredContent: structuredContentResult.structuredContent }
      : embedded?.structuredContent !== undefined
        ? { structuredContent: embedded.structuredContent }
        : {}),
    ...(Object.keys(responseMeta).length > 0 ||
    (run.images?.length ?? 0) > 0 ||
    structuredContent.some((block) => block.type === "image")
      ? {
          _meta: {
            ...responseMeta,
            ...((run.images?.length ?? 0) > 0 || structuredContent.some((block) => block.type === "image")
              ? { "zcode/nodeReplEmittedImage": true }
              : {}),
            ...(browserScreenshotContentIndices && browserScreenshotContentIndices.length > 0
              ? {
                  [SPARK_MCP_BROWSER_SCREENSHOT_CONTENT_INDICES_META_KEY]:
                    browserScreenshotContentIndices,
                }
              : {}),
          },
        }
      : {}),
  };
}
