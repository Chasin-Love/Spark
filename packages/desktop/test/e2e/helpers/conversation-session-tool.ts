import {
  TID_CHAT_ASSISTANT_HISTORY_CONTENT,
  TID_CHAT_ASSISTANT_HISTORY_TRIGGER,
  TID_CHAT_ASSISTANT_MESSAGE,
  TID_CHAT_TOOL_CALL_BLOCK,
  testId,
} from "@spark/shared/test-ids";
import {
  getLatestUpstreamToolResultByToolCallId,
  type UpstreamToolResultSnapshot,
} from "./conversation-session-network.js";
import {
  expandAssistantHistoriesWithContent,
  expandVisibleSummaryGroups,
  getToolCallDiagnostics,
  type ToolCallBlockSnapshot,
  type ToolCallDiagnostics,
  type ToolCallMatcher,
} from "./conversation-session-tool-diagnostics.js";

export { expandAssistantHistoriesWithContent } from "./conversation-session-tool-diagnostics.js";

interface AssistantHistoryOpenSnapshot {
  assistantText: string;
  contentExists: boolean;
  contentOpen: string | null;
  expanded: boolean;
  reason: string | null;
  triggerTestId: string | null;
}

export async function waitForToolCallBlockContaining(
  text: string,
  timeout = 20000,
): Promise<ToolCallBlockSnapshot> {
  return waitForToolCallBlock({ type: "text", value: text }, timeout);
}

export async function waitForToolCallBlockByToolName(
  toolName: string,
  timeout = 20000,
): Promise<ToolCallBlockSnapshot> {
  return waitForToolCallBlock({ type: "toolName", value: toolName }, timeout);
}

export async function waitForToolCallBlockByToolCallId(
  toolCallId: string,
  timeout = 20000,
): Promise<ToolCallBlockSnapshot> {
  return waitForToolCallBlock({ type: "toolCallId", value: toolCallId }, timeout);
}

/**
 * Return after the ended turn's tool cards collapse into the "工作记录" (work log).
 * Bug root cause: about 0.3 seconds after the turn ends (canStop=false), the cards collapse from the expanded area into the work log and remount;
 * waitForToolCallBlockByToolCallId may hit the old node before the collapse, and the caller's later DOM query by testid then
 * misses (runtime sampling: still present 213ms after the hit, gone at 319ms; the card returns with correct copy after expanding the work log).
 * Fix: take "the card sits inside the expanded work log content" as the collapse-done signal, then hand over to the generic waiter for the snapshot.
 * Used only for turns ending with text (verified at TS11/TS14 runtime); in-progress or stopped cards keep using the generic waiter.
 */
export async function waitForFoldedToolCallBlockByToolCallId(
  toolCallId: string,
  timeout = 20000,
): Promise<ToolCallBlockSnapshot> {
  await browser.waitUntil(
    async () => {
      await expandAssistantHistoriesWithContent();
      await expandVisibleSummaryGroups();
      return browser.execute(
        (contentPrefix, blockTestId) =>
          document.querySelector(
            `[data-testid^="${contentPrefix}-"] [data-testid="${blockTestId}"]`,
          ) !== null,
        TID_CHAT_ASSISTANT_HISTORY_CONTENT,
        testId(TID_CHAT_TOOL_CALL_BLOCK, toolCallId),
      );
    },
    { timeout, timeoutMsg: `工具卡片没有收进工作记录: ${toolCallId}` },
  );
  return waitForToolCallBlockByToolCallId(toolCallId, timeout);
}

/**
 * Expand a tool card's details in a completed round, until the trigger is truly expanded.
 *
 * Failure cause: after a round ends, completed rounds fold tool blocks into the collapsed assistant history, whose content is not mounted.
 * The two-step writing of finding the block and then clicking may see the block just before the fold, then click an already unmounted node,
 * while the history stays folded afterwards. Here every round expands the history and summary group first, then clicks the tool card,
 * until `aria-expanded="true"`, not depending on when the fold happens.
 */
export async function expandToolCallDetails(toolCallId: string, timeout = 30000): Promise<void> {
  const trigger = `[data-tool-call-id="${toolCallId}"] [role="button"][aria-expanded]`;
  await browser.waitUntil(
    async () => {
      await expandAssistantHistoriesWithContent();
      await expandVisibleSummaryGroups();
      return browser.execute((selector: string) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (!element) return false;
        if (element.getAttribute("aria-expanded") === "true") return true;
        element.click();
        return false;
      }, trigger);
    },
    { timeout, interval: 250, timeoutMsg: `工具卡没有展开：${toolCallId}` },
  );
}

export async function listToolCallBlocks(): Promise<ToolCallBlockSnapshot[]> {
  const diagnostics = await getToolCallDiagnostics(null);
  return diagnostics.blocks;
}

export interface SuccessfulToolCallSnapshot {
  output: string;
  status: "completed";
  toolCallId: string;
  toolName: string | null;
}

export async function assertToolCallNotFailedByToolCallId(toolCallId: string): Promise<void> {
  const diagnostics = await getToolCallDiagnostics({
    type: "toolCallId",
    value: toolCallId,
  });
  const toolCall = findRendererStoreToolCall(diagnostics, toolCallId);
  if (toolCall?.status === "failed" || diagnostics.matchedBlock?.status === "failed") {
    throw createToolCallFailure(toolCallId, toolCall, diagnostics.matchedBlock);
  }
  const providerResult = await getLatestUpstreamToolResultByToolCallId(toolCallId);
  if (providerResult?.isError) {
    // Bug root cause: the V4 history projection may briefly keep showing pending after the tool already returned is_error;
    // read the tool_result the model actually received directly, avoiding the error degrading into a guest/UI timeout again.
    throw createProviderToolResultFailure(providerResult);
  }
}

export async function waitForSuccessfulToolCallByToolCallId(
  toolCallId: string,
  expectedOutputIncludes: readonly string[] = [],
  timeout = 20000,
): Promise<SuccessfulToolCallSnapshot> {
  const deadline = Date.now() + timeout;
  let latest: ReturnType<typeof findRendererStoreToolCall> = null;
  while (Date.now() <= deadline) {
    const diagnostics = await getToolCallDiagnostics({
      type: "toolCallId",
      value: toolCallId,
    });
    latest = findRendererStoreToolCall(diagnostics, toolCallId);
    const block = diagnostics.matchedBlock;
    if (latest?.status === "failed" || block?.status === "failed") {
      // Bug root cause: after Browser went stateless, the old fixture's cross-cell binding directly fails the tool,
      // but the old E2E kept waiting on guest/UI and ended up reporting only a focus timeout. Tool errors must surface immediately at the real boundary.
      throw createToolCallFailure(toolCallId, latest, block);
    }
    const providerResult = await getLatestUpstreamToolResultByToolCallId(toolCallId);
    if (providerResult?.isError) {
      throw createProviderToolResultFailure(providerResult);
    }
    if (latest?.status === "completed") {
      const output = latest.output ?? "";
      assertToolResultContains(toolCallId, output, expectedOutputIncludes);
      return {
        output,
        status: "completed",
        toolCallId: latest.toolId ?? toolCallId,
        toolName: latest.toolName,
      };
    }
    if (providerResult) {
      assertToolResultContains(toolCallId, providerResult.content, expectedOutputIncludes);
      return {
        output: providerResult.content,
        status: "completed",
        toolCallId,
        toolName: block?.toolName ?? latest?.toolName ?? null,
      };
    }
    if (block?.status === "completed" && expectedOutputIncludes.length === 0) {
      // The V4 history case's renderer-store old message projection may be empty, but the DOM tool block is the
      // real execution terminal state; when a marker is required, keep waiting for the provider tool_result the model actually received.
      return {
        output: block.text,
        status: "completed",
        toolCallId: block.toolCallId ?? toolCallId,
        toolName: block.toolName,
      };
    }
    await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error(
    `toolCallId=${toolCallId} 没有在 ${timeout}ms 内成功完成; latest=${JSON.stringify(latest)}`,
  );
}

export async function openAssistantHistoryForAssistantContaining(
  text: string,
  timeout = 15000,
): Promise<AssistantHistoryOpenSnapshot> {
  let latest: AssistantHistoryOpenSnapshot | null = null;
  try {
    await browser.waitUntil(
      async () => {
        latest = await clickAssistantHistoryForAssistantContaining(text);
        return latest.expanded;
      },
      {
        timeout,
        timeoutMsg: `没有展开包含指定内容的 assistant history: ${text}`,
      },
    );
  } catch {
    latest = await safeClickAssistantHistoryForAssistantContaining(text, latest);
    throw new Error(
      `没有展开包含指定内容的 assistant history: ${text}; latest=${JSON.stringify(latest)}`,
    );
  }
  const result = await clickAssistantHistoryForAssistantContaining(text);
  if (!result.expanded) {
    throw new Error(`assistant history 等待后仍未展开: ${text}; latest=${JSON.stringify(result)}`);
  }
  return result;
}

export function getToolCallBlockContaining(text: string): Promise<ToolCallBlockSnapshot | null> {
  return getMatchingToolCallBlock({ type: "text", value: text });
}

export function getToolCallBlockByToolName(
  toolName: string,
): Promise<ToolCallBlockSnapshot | null> {
  return getMatchingToolCallBlock({ type: "toolName", value: toolName });
}

export function getToolCallBlockByToolCallId(
  toolCallId: string,
): Promise<ToolCallBlockSnapshot | null> {
  return getMatchingToolCallBlock({ type: "toolCallId", value: toolCallId });
}

async function waitForToolCallBlock(
  matcher: ToolCallMatcher,
  timeout: number,
): Promise<ToolCallBlockSnapshot> {
  let latest: ToolCallDiagnostics | null = null;
  let matchedBlock: ToolCallBlockSnapshot | null = null;
  try {
    await browser.waitUntil(
      async () => {
        latest = await getToolCallDiagnostics(matcher);
        if (latest.matchedBlock?.exists === true) {
          matchedBlock = latest.matchedBlock;
          return true;
        }
        await expandAssistantHistoriesWithContent();
        await expandVisibleSummaryGroups();
        return false;
      },
      {
        timeout,
        timeoutMsg: `没有出现匹配的 tool call block: ${JSON.stringify(matcher)}`,
      },
    );
  } catch {
    latest = await safeGetToolCallDiagnostics(matcher, latest);
    throw new Error(
      `没有出现匹配的 tool call block: ${JSON.stringify(
        matcher,
      )}; diagnostics=${JSON.stringify(latest)}`,
    );
  }
  if (!matchedBlock) {
    latest = await safeGetToolCallDiagnostics(matcher, latest);
    throw new Error(
      `tool call block 等待后仍不存在: ${JSON.stringify(
        matcher,
      )}; diagnostics=${JSON.stringify(latest)}`,
    );
  }
  // Fix reason: a tool block may be folded into the assistant history right after being hit. Re-querying the DOM
  // would misjudge a successfully observed short-lived node as missing; return the snapshot captured by the successful poll instead.
  return matchedBlock;
}

async function getMatchingToolCallBlock(
  matcher: ToolCallMatcher,
): Promise<ToolCallBlockSnapshot | null> {
  const diagnostics = await getToolCallDiagnostics(matcher);
  return diagnostics.matchedBlock;
}

function findRendererStoreToolCall(diagnostics: ToolCallDiagnostics, toolCallId: string) {
  for (const message of diagnostics.rendererStore.messages) {
    const match = message.toolCalls.find(
      (toolCall) =>
        toolCall.toolId === toolCallId || toolCall.toolId?.startsWith(`${toolCallId}:`) === true,
    );
    if (match) return match;
  }
  return null;
}

function createToolCallFailure(
  toolCallId: string,
  toolCall: ReturnType<typeof findRendererStoreToolCall>,
  block: ToolCallBlockSnapshot | null,
): Error {
  return new Error(
    `toolCallId=${toolCallId} 执行失败; error=${JSON.stringify(toolCall?.error)}; ` +
      `rawError=${JSON.stringify(toolCall?.rawErrorMessage ?? toolCall?.rawErrorDetail)}; ` +
      `output=${JSON.stringify(toolCall?.output)}; block=${JSON.stringify(block)}`,
  );
}

function createProviderToolResultFailure(result: UpstreamToolResultSnapshot): Error {
  return new Error(
    `toolCallId=${result.toolCallId} 执行失败; providerToolResult=${JSON.stringify(
      result.content,
    )}; isError=true`,
  );
}

function assertToolResultContains(
  toolCallId: string,
  output: string,
  expectedOutputIncludes: readonly string[],
): void {
  const missing = expectedOutputIncludes.filter((value) => !output.includes(value));
  if (missing.length > 0) {
    throw new Error(
      `toolCallId=${toolCallId} 已返回 tool_result，但结果缺少 ${JSON.stringify(
        missing,
      )}; output=${output}`,
    );
  }
}

async function safeGetToolCallDiagnostics(
  matcher: ToolCallMatcher,
  fallback: ToolCallDiagnostics | null,
): Promise<ToolCallDiagnostics | null> {
  try {
    return await getToolCallDiagnostics(matcher);
  } catch {
    return fallback;
  }
}

function clickAssistantHistoryForAssistantContaining(
  text: string,
): Promise<AssistantHistoryOpenSnapshot> {
  return browser.execute(
    (assistantMessagePrefix, historyTriggerPrefix, historyContentPrefix, expectedText) => {
      const normalizeText = (value: string) => value.replace(/\u00a0/g, " ").trim();
      const assistantMessages = Array.from(
        document.querySelectorAll<HTMLElement>(`[data-testid^="${assistantMessagePrefix}-"]`),
      );
      const assistantMessage = assistantMessages.find((message) =>
        normalizeText(message.innerText).includes(expectedText),
      );
      if (!assistantMessage) {
        return {
          assistantText: assistantMessages
            .map((message) => normalizeText(message.innerText))
            .join("\n---\n"),
          contentExists: false,
          contentOpen: null,
          expanded: false,
          reason: "assistant-not-found",
          triggerTestId: null,
        };
      }

      const trigger = assistantMessage.querySelector<HTMLElement>(
        `[data-testid^="${historyTriggerPrefix}-"]`,
      );
      if (!trigger) {
        return {
          assistantText: normalizeText(assistantMessage.innerText),
          contentExists: false,
          contentOpen: null,
          expanded: false,
          reason: "history-trigger-not-found",
          triggerTestId: null,
        };
      }

      const stateKey = trigger.getAttribute("data-history-state-key");
      const content =
        stateKey !== null
          ? document.querySelector<HTMLElement>(
              `[data-testid^="${historyContentPrefix}-"][data-history-state-key="${stateKey}"]`,
            )
          : null;
      const expanded =
        trigger.getAttribute("aria-expanded") === "true" ||
        trigger.getAttribute("data-history-open") === "true";
      if (!expanded) {
        trigger.click();
      }

      return {
        assistantText: normalizeText(assistantMessage.innerText),
        contentExists: Boolean(content),
        contentOpen: content?.getAttribute("data-history-open") ?? null,
        expanded,
        reason: expanded ? null : "clicked-history-trigger",
        triggerTestId: trigger.getAttribute("data-testid"),
      };
    },
    TID_CHAT_ASSISTANT_MESSAGE,
    TID_CHAT_ASSISTANT_HISTORY_TRIGGER,
    TID_CHAT_ASSISTANT_HISTORY_CONTENT,
    text,
  );
}

async function safeClickAssistantHistoryForAssistantContaining(
  text: string,
  fallback: AssistantHistoryOpenSnapshot | null,
): Promise<AssistantHistoryOpenSnapshot | null> {
  try {
    return await clickAssistantHistoryForAssistantContaining(text);
  } catch {
    return fallback;
  }
}
