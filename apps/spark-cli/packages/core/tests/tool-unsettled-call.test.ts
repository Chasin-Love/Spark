import { describe, expect, it } from "vitest";
import {
  CoreErrorType,
  createRootTraceContext,
  createSessionId,
  createToolCallId,
  createTurnId,
} from "@spark/contracts";
import { PermissionService, defaultPermissionConfig } from "../src/permission/service.js";
import { createToolExecutor } from "../src/tool/executor.js";
import { createToolRegistry } from "../src/tool/registry.js";
import { modelContentForToolResult } from "../src/runtime/helpers/tool-result.js";
import type { ToolEntry, ToolExecutionContext } from "../src/tool/types.js";

/**
 * Spec 0.15: when a call times out or is cancelled before the handler returns, the tool may append a reconciliation note to the error text.
 *
 * Write tools of session control hand the request identity to the model through a receipt; when the receipt cannot be delivered back, the model sees only "timed out" and, without
 * the identity, can only start a new request, and so creates a session twice or sends a message twice. On these two kinds of error the executor calls
 * `describeUnsettledCall`, so that the identity reaches the model along with the same error.
 */
const NOTE = "requestId=R1; pass it as retryOf to retry this exact request.";

function entry(input: {
  name: string;
  timeoutMs: number;
  handler: (context: ToolExecutionContext) => Promise<unknown>;
  describeUnsettledCall?: ToolEntry["describeUnsettledCall"];
}): ToolEntry {
  return {
    capability: "test",
    metadata: {
      name: input.name,
      description: "test tool",
      readOnly: false,
      destructive: false,
      concurrentSafe: false,
      timeoutMs: input.timeoutMs,
      maxOutputBytes: 1000,
      sideEffectScope: "none",
      riskLevel: "low",
      needsApproval: false,
    },
    handler: (_input: unknown, context: ToolExecutionContext) => input.handler(context),
    inputSchema: { type: "object", properties: {} },
    outputSchema: { type: "object", properties: {} },
    ...(input.describeUnsettledCall ? { describeUnsettledCall: input.describeUnsettledCall } : {}),
  } as unknown as ToolEntry;
}

/** A handler that never returns: only a timeout or cancellation can end it.*/
const hang = (context: ToolExecutionContext) =>
  new Promise<never>((_resolve, reject) => {
    context.abortSignal.addEventListener("abort", () => reject(context.abortSignal.reason));
  });

async function run(tool: ToolEntry, options: { signal?: AbortSignal } = {}) {
  const sessionId = createSessionId("unsettled-call");
  const turnId = createTurnId("unsettled-call");
  const traceContext = createRootTraceContext({ sessionId, turnId });
  const registry = createToolRegistry();
  registry.register(tool);
  const executor = createToolExecutor({
    emitEvent: async () => undefined,
    permissionService: new PermissionService(defaultPermissionConfig),
    registry,
    sessionId,
    turnId,
    traceContext,
  });
  const callId = createToolCallId("unsettled-call");
  const result = await executor.execute(
    { id: callId, input: { probe: true }, name: tool.metadata.name },
    { traceContext, ...options },
  );
  return { result, callId, text: String(modelContentForToolResult(result)) };
}

describe("describeUnsettledCall", () => {
  it("appends the note to a timeout and passes the call's input and id", async () => {
    const seen: unknown[] = [];
    const { result, callId, text } = await run(
      entry({
        name: "TimesOut",
        timeoutMs: 20,
        handler: hang,
        describeUnsettledCall: (input, toolCallId) => {
          seen.push({ input, toolCallId });
          return NOTE;
        },
      }),
    );
    expect(result.success).toBe(false);
    expect(result.error?.type).toBe(CoreErrorType.ToolTimeout);
    expect(text).toContain("timed out after 20ms");
    expect(text).toContain(NOTE);
    expect(seen).toEqual([{ input: { probe: true }, toolCallId: callId }]);
  });

  it("appends the note when the call is cancelled mid-execution", async () => {
    const controller = new AbortController();
    const pending = run(
      entry({
        name: "Cancelled",
        timeoutMs: 60_000,
        handler: (context) => {
          // Cancelled only after the handler is already executing (the request may have been submitted): this is exactly the moment the identity is needed.
          setTimeout(() => controller.abort(), 10);
          return hang(context);
        },
        describeUnsettledCall: () => NOTE,
      }),
      { signal: controller.signal },
    );
    const { result, text } = await pending;
    expect(result.success).toBe(false);
    expect(result.error?.type).toBe(CoreErrorType.ToolCancelled);
    expect(text).toContain(NOTE);
  });

  it("leaves a timeout untouched for tools that do not declare it", async () => {
    const { result, text } = await run(
      entry({ name: "PlainTimeout", timeoutMs: 20, handler: hang }),
    );
    expect(result.error?.type).toBe(CoreErrorType.ToolTimeout);
    expect(text).not.toContain("requestId");
  });

  // Applies only to timeouts and cancellations: an error thrown by the handler itself happens where it could return a structured result,
  // and session control turns an exception after submission into a receipt with a requestId, so it should not be appended again here.
  it("does not touch errors the handler throws itself", async () => {
    const { result, text } = await run(
      entry({
        name: "Throws",
        timeoutMs: 60_000,
        handler: async () => {
          throw new Error("owner refused");
        },
        describeUnsettledCall: () => NOTE,
      }),
    );
    expect(result.success).toBe(false);
    expect(text).toContain("owner refused");
    expect(text).not.toContain(NOTE);
  });

  it("skips the note when the tool returns nothing to add", async () => {
    const { text } = await run(
      entry({
        name: "NothingToAdd",
        timeoutMs: 20,
        handler: hang,
        describeUnsettledCall: () => undefined,
      }),
    );
    expect(text).toContain("timed out after 20ms");
    expect(text).not.toContain("requestId");
  });
});
