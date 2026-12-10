// Anthropic wire-protocol compatibility for Provider builtin tools (GLM's analyze_image / webReader etc.).
//
// After the server executes a builtin tool, it composes the multi-round results into one assistant message:
//   text("**🌐 ..." markdown) -> server_tool_use(unknown name) -> text("**Output:** ..." markdown) -> bare tool_result -> next round
// The AI SDK only knows a fixed list of server_tool_use names and never accepts a bare tool_result; both would be dropped,
// leaving only markdown in the text and the next request, and the model would pretend to call tools by copying the text.
// Here they are rewritten into the AI SDK's natively supported mcp_tool_use / mcp_tool_result (provider-executed, dynamic),
// and the markdown renderings duplicating the structured blocks are removed; an unpaired bare tool_result is still handed upward for dropping.
//
// The server's new format delivers SDK-native blocks directly, with the result summary moved after the result:
//   text("**🌐 ...") -> mcp_tool_use -> mcp_tool_result -> text("**Output:** ...") -> next round
// Native blocks pass through as-is; only the two markdown renderings are removed. Both formats appear before the full cutover.
// The server does not always honor the protocol: a missing server_name is filled on a native call, and an mcp_tool_result without a paired call is dropped;
// either would fail the whole round in the AI SDK (see docs/design/v2/model/anthropic-stream-compat.md).

/**
 * The server_name used for legacy-format rewrites and for filling upstream gaps. The AI SDK schema requires it to be a string;
 * downstream does not depend on its value (cards use the constant in core's provider-tool-rounds/cards.ts).
 */
export const PROVIDER_BUILTIN_TOOL_SERVER_NAME = "forge-provider-builtin";

// server_tool_use names @ai-sdk/anthropic 3.0.81 can parse itself stay as-is.
const SDK_KNOWN_SERVER_TOOL_NAMES = new Set([
  "web_fetch",
  "web_search",
  "code_execution",
  "text_editor_code_execution",
  "bash_code_execution",
  "tool_search_tool_regex",
  "tool_search_tool_bm25",
  "advisor",
]);

// The prefix of the server-rendered copies, picked by buffered role. No vendor name is written.
// The call header starts with "**🌐"; legacy-format results start with a bold label; new-format result summaries start with "**Output:**",
// and after the whole block is collected, identity is confirmed with the paired call's summary label (isRenderedSummary).
const RENDERING_PREFIX = { call: "**🌐", result: "**", summary: "**Output:**" } as const;

export function isProviderBuiltinServerToolUse(
  block: Record<string, unknown> | undefined,
): boolean {
  return (
    block?.type === "server_tool_use" &&
    typeof block.id === "string" &&
    typeof block.name === "string" &&
    !SDK_KNOWN_SERVER_TOOL_NAMES.has(block.name)
  );
}

function isUpstreamMcpToolUse(block: Record<string, unknown> | undefined): boolean {
  return block?.type === "mcp_tool_use" && typeof block.id === "string";
}

/**
 * For an upstream new-format call block, only the AI SDK schema-required server_name is filled; when present, the same object is returned as-is.
 * Fix reason: on 2026-11-05 production this field was missed, the SDK validation failed the whole round, and with the image left in history every later round failed.
 */
function withServerName(block: Record<string, unknown>): Record<string, unknown> {
  return typeof block.server_name === "string"
    ? block
    : { ...block, server_name: PROVIDER_BUILTIN_TOOL_SERVER_NAME };
}

/**
 * The identity of a new-format result summary: "**Output:**" immediately followed by the paired call's "**<tool name>_result_summary:**",
 * for example "**Output:**\n**analyze_image_result_summary:** ...".
 * Fix reason (review CR-01): no structural block after the summary can confirm it, and the model's next-round text also immediately follows the result;
 * matching by prefix alone would delete an entire model answer starting with **Output:**. The legacy format is confirmed by the paired tool_result after it;
 * the new format can only rely on the summary's own tool-name label; a label mismatch only under-deletes, never mis-deletes.
 */
function isRenderedSummary(text: string, toolName: string): boolean {
  const trimmed = text.trimStart();
  return (
    trimmed.startsWith(RENDERING_PREFIX.summary) &&
    trimmed
      .slice(RENDERING_PREFIX.summary.length)
      .trimStart()
      .startsWith(`**${toolName}_result_summary:**`)
  );
}

export function toMcpToolUseBlock(block: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "mcp_tool_use",
    id: block.id,
    name: block.name,
    input: block.input ?? {},
    server_name: PROVIDER_BUILTIN_TOOL_SERVER_NAME,
  };
}

export function toMcpToolResultBlock(block: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "mcp_tool_result",
    tool_use_id: block.tool_use_id,
    is_error: block.is_error === true,
    content: toMcpResultContent(block.content),
  };
}

function toMcpResultContent(content: unknown): Array<{ type: "text"; text: string }> {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (Array.isArray(content)) {
    return content.map((item) => {
      const record = asRecord(item);
      if (record?.type === "text" && typeof record.text === "string") {
        return { type: "text", text: record.text };
      }
      return { type: "text", text: typeof item === "string" ? item : JSON.stringify(item) };
    });
  }
  return [{ type: "text", text: content === undefined ? "" : JSON.stringify(content) }];
}

// --- Streaming responses ----------------------------------------------------------

export interface SseFrame {
  frame: string;
  separator: string;
}

interface HeldTextBlock {
  index: number;
  frames: SseFrame[];
  text: string;
  /**
   * call: possibly the call-header copy; result: the first text block right after the server call, possibly the result copy;
   * summary: the first text block right after the paired mcp_tool_result, possibly the new-format result summary copy.
   */
  role: keyof typeof RENDERING_PREFIX;
  /** The server call a result role corresponds to; confirmed a copy only when what immediately follows is that call's paired result.*/
  resultForCallId?: string;
  /** The paired call's tool name for a summary role; the summary label must be this tool's to confirm a copy.*/
  summaryForToolName?: string;
  /** The prefix matched and the whole block is collected; call / result confirm keep-or-drop structurally when the next block starts (summary confirms when collected).*/
  complete: boolean;
}

/**
 * Rewrites frame by frame, keeping state per message. Returns the frames to keep passing downstream (possibly empty, possibly with extra frames filled in).
 * Only frames with parsed JSON are handled; the rest return as-is.
 */
export class ProviderBuiltinToolStreamRewriter {
  /**
   * Server call ids -> tool names in this message, awaiting paired results. Legacy-rewritten calls and upstream native calls share one set,
   * so they pair even when the server is mid-migration and emits both formats. The tool name confirms the new format's result summary; undefined when the upstream gave no name.
   */
  private readonly pendingResultIds = new Map<string, string | undefined>();
  /** The index of an mcp_tool_result with no paired call: start, delta, stop are all dropped.*/
  private readonly suppressedIndexes = new Set<number>();
  private held: HeldTextBlock | undefined;
  /** The id when the last started block was a server call; only a text immediately after it can be a result copy.*/
  private afterServerToolUseId: string | undefined;
  /** The call's tool name when the last started block was a paired mcp_tool_result; only a text immediately after it can be a result summary copy.*/
  private afterMcpToolResultName: string | undefined;

  push(input: SseFrame, parsed: Record<string, unknown> | undefined): SseFrame[] {
    // Non-JSON frames (comments, keepalive) and pings do not affect block boundaries; they pass straight through without interrupting buffering.
    if (!parsed) return [input];
    const type = typeof parsed.type === "string" ? parsed.type : undefined;
    const index = typeof parsed.index === "number" ? parsed.index : undefined;
    if (type === "ping") return [input];

    if (type === "message_start") {
      const flushed = this.flushHeld();
      this.pendingResultIds.clear();
      this.suppressedIndexes.clear();
      this.afterServerToolUseId = undefined;
      this.afterMcpToolResultName = undefined;
      return [...flushed, input];
    }

    if (index !== undefined && this.suppressedIndexes.has(index)) {
      if (type === "content_block_stop") this.suppressedIndexes.delete(index);
      return [];
    }

    if (this.held && index === this.held.index) {
      return this.pushHeld(input, parsed, type);
    }

    if (type === "content_block_start" && index !== undefined) {
      const block = asRecord(parsed.content_block);
      const afterServerToolUseId = this.afterServerToolUseId;
      const afterMcpToolResultName = this.afterMcpToolResultName;
      this.afterServerToolUseId = undefined;
      this.afterMcpToolResultName = undefined;
      if (isProviderBuiltinServerToolUse(block)) {
        // A call-header copy is confirmed a copy only when what immediately follows is the server call.
        this.dropConfirmedCopy("call");
        const flushed = this.flushHeld();
        this.pendingResultIds.set(block!.id as string, block!.name as string);
        this.afterServerToolUseId = block!.id as string;
        return [
          ...flushed,
          rewriteFrame(input, { ...parsed, content_block: toMcpToolUseBlock(block!) }),
        ];
      }
      if (isUpstreamMcpToolUse(block)) {
        // New-format native blocks are not rewritten; a call-header copy likewise needs the server call immediately after it to be confirmed.
        // With parallel calls a call is immediately followed by the next call header, so a later text is not treated as a result copy here.
        this.dropConfirmedCopy("call");
        const flushed = this.flushHeld();
        this.pendingResultIds.set(
          block!.id as string,
          typeof block!.name === "string" ? block!.name : undefined,
        );
        const normalized = withServerName(block!);
        return [
          ...flushed,
          normalized === block
            ? input
            : rewriteFrame(input, { ...parsed, content_block: normalized }),
        ];
      }
      if (block?.type === "mcp_tool_result") {
        const flushed = this.flushHeld();
        // Fix reason: the AI SDK looks up the call record directly by tool_use_id and throws TypeError on a miss, failing the whole stream.
        // The server does not guarantee pairing; an unpaired result is dropped whole by index, and the call side is converged by core as interrupted.
        const toolUseId = typeof block.tool_use_id === "string" ? block.tool_use_id : undefined;
        if (toolUseId === undefined || !this.pendingResultIds.has(toolUseId)) {
          this.suppressedIndexes.add(index);
          return flushed;
        }
        // Only a text immediately after the paired result can be a result summary copy, and the summary label must match this call's tool name.
        this.afterMcpToolResultName = this.pendingResultIds.get(toolUseId);
        this.pendingResultIds.delete(toolUseId);
        return [...flushed, input];
      }
      if (block?.type === "tool_result" && typeof block.tool_use_id === "string") {
        const paired = this.pendingResultIds.delete(block.tool_use_id);
        // A result copy is confirmed a copy only when what immediately follows is the paired tool_result; otherwise it passes as-is.
        if (paired) this.dropConfirmedCopy("result", block.tool_use_id);
        const flushed = this.flushHeld();
        if (!paired) return [...flushed, input];
        return [
          ...flushed,
          rewriteFrame(input, { ...parsed, content_block: toMcpToolResultBlock(block) }),
        ];
      }
      const flushed = this.flushHeld();
      if (block?.type === "text") {
        this.held = {
          index,
          frames: [input],
          text: typeof block.text === "string" ? block.text : "",
          role: afterServerToolUseId ? "result" : afterMcpToolResultName ? "summary" : "call",
          ...(afterServerToolUseId ? { resultForCallId: afterServerToolUseId } : {}),
          ...(afterMcpToolResultName ? { summaryForToolName: afterMcpToolResultName } : {}),
          complete: false,
        };
        return [...flushed, ...this.decideHeldPrefix()];
      }
      return [...flushed, input];
    }

    return [...this.flushHeld(), input];
  }

  /** At stream end, emits the frames still buffered.*/
  finish(): SseFrame[] {
    return this.flushHeld();
  }

  private pushHeld(
    input: SseFrame,
    parsed: Record<string, unknown>,
    type: string | undefined,
  ): SseFrame[] {
    const held = this.held!;
    held.frames.push(input);
    const delta = asRecord(parsed.delta);
    if (type === "content_block_delta" && delta?.type === "text_delta") {
      held.text += typeof delta.text === "string" ? delta.text : "";
    }
    if (type === "content_block_stop") {
      const decided = this.decideHeldPrefix(true);
      if (this.held !== held) return decided;
      held.complete = true;
      if (held.role !== "summary") return decided;
      // A new-format result summary has no structural block after it: identity is confirmed by the paired call's summary label when the whole block is collected; if unconfirmed it passes immediately,
      // without waiting for the next block, and text order is unchanged.
      this.held = undefined;
      return held.summaryForToolName !== undefined &&
        isRenderedSummary(held.text, held.summaryForToolName)
        ? []
        : held.frames;
    }
    return this.decideHeldPrefix();
  }

  /** A prefix mismatch passes through; a match keeps buffering for structural confirmation (dropConfirmedCopy).*/
  private decideHeldPrefix(stopped = false): SseFrame[] {
    const held = this.held!;
    const text = held.text.trimStart();
    // When the server omits the summary and the next call follows the result directly, what follows the result is a call header: switch to call waiting for the next block to confirm.
    // Reason: summary only recognizes **Output:**; otherwise this call header would stay in the text, which the legacy format removes in the same order.
    if (held.role === "summary" && text.startsWith(RENDERING_PREFIX.call)) held.role = "call";
    const prefix = RENDERING_PREFIX[held.role];
    const decidable = stopped || text.length >= prefix.length;
    if (!decidable) return [];
    if (!text.startsWith(prefix)) return this.flushHeld();
    return [];
  }

  /**
   * When the next block structurally confirms the buffered block is a server-rendered copy, it is dropped (call / result; summary confirms when pushHeld collects the whole block);
   * in all other cases flushHeld passes it as-is.
   */
  private dropConfirmedCopy(role: "call" | "result", resultForCallId?: string): void {
    const held = this.held;
    if (!held?.complete || held.role !== role) return;
    if (role === "result" && held.resultForCallId !== resultForCallId) return;
    this.held = undefined;
  }

  private flushHeld(): SseFrame[] {
    const held = this.held;
    this.held = undefined;
    return held ? held.frames : [];
  }
}

function rewriteFrame(input: SseFrame, data: Record<string, unknown>): SseFrame {
  const lineEnding = input.frame.includes("\r\n")
    ? "\r\n"
    : input.frame.includes("\r")
      ? "\r"
      : "\n";
  const type = typeof data.type === "string" ? data.type : "message";
  return {
    frame: `event: ${type}${lineEnding}data: ${JSON.stringify(data)}`,
    separator: input.separator,
  };
}

// --- Non-streaming JSON responses ----------------------------------------------------------

export function rewriteProviderBuiltinToolContent(content: readonly unknown[]): {
  changed: boolean;
  content: unknown[];
} {
  const output: unknown[] = [];
  const pendingResultIds = new Set<string>();
  let changed = false;
  let previousServerToolUseId: string | undefined;
  for (const [position, value] of content.entries()) {
    const block = asRecord(value);
    const afterServerToolUseId = previousServerToolUseId;
    previousServerToolUseId = undefined;
    if (isProviderBuiltinServerToolUse(block)) {
      const previous = asRecord(output.at(-1));
      if (isRenderingText(previous, RENDERING_PREFIX.call)) output.pop();
      pendingResultIds.add(block!.id as string);
      output.push(toMcpToolUseBlock(block!));
      previousServerToolUseId = block!.id as string;
      changed = true;
      continue;
    }
    // The new format has no markdown rendering when non-streaming; only the same two defenses as streaming apply.
    if (isUpstreamMcpToolUse(block)) {
      pendingResultIds.add(block!.id as string);
      const normalized = withServerName(block!);
      if (normalized !== block) changed = true;
      output.push(normalized);
      continue;
    }
    if (block?.type === "mcp_tool_result") {
      if (typeof block.tool_use_id === "string" && pendingResultIds.delete(block.tool_use_id)) {
        output.push(value);
      } else {
        changed = true;
      }
      continue;
    }
    if (block?.type === "tool_result") {
      changed = true;
      if (typeof block.tool_use_id === "string" && pendingResultIds.delete(block.tool_use_id)) {
        output.push(toMcpToolResultBlock(block));
      }
      continue;
    }
    // A result copy must sit between the server call and its paired tool_result; the bold prefix alone is not enough.
    const next = asRecord(content[position + 1]);
    if (
      afterServerToolUseId !== undefined &&
      isRenderingText(block, RENDERING_PREFIX.result) &&
      next?.type === "tool_result" &&
      next.tool_use_id === afterServerToolUseId
    ) {
      changed = true;
      continue;
    }
    output.push(value);
  }
  return { changed, content: changed ? output : [...content] };
}

function isRenderingText(block: Record<string, unknown> | undefined, prefix: string): boolean {
  return (
    block?.type === "text" &&
    typeof block.text === "string" &&
    block.text.trimStart().startsWith(prefix)
  );
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
