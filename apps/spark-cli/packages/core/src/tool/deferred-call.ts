import {
  DEFERRED_TOOL_CALL_NAME,
  DeferredToolCallInputSchema,
  TOOL_SEARCH_NAME,
  type ToolSearchExecutionContext,
} from "@spark/contracts";
import type { ExecutableToolCall } from "./types.js";
import type { ToolRegistry } from "./registry.js";
import { deferredToolCallEntry } from "./handlers/deferred-tool-call.js";
import { createToolHandlerFailureError } from "./executor/errors.js";
import {
  createUnparsedToolInputError,
  validateInitialModelToolInput,
} from "./executor/validation.js";

/** The admission failure's error code; the executor wraps it by ToolHandlerFailure into <tool_use_error>.*/
const DEFERRED_TOOL_CALL_REJECTED_CODE = 1;

// Scheduling, streaming admission and the executor share one resolution boundary; a failure keeps its wrapped identity and never triggers the target lifecycle.
export function resolveDeferredToolCall<T extends ExecutableToolCall>(
  call: T,
  search: ToolSearchExecutionContext | undefined,
  registry: Pick<ToolRegistry, "get">,
): { call: T; error?: Error } {
  const original = call;
  if (original.name !== DEFERRED_TOOL_CALL_NAME) return { call };
  // Fix reason: an admission failure is the same kind as an unknown tool but used to be a plain untagged error; it is now wrapped as <tool_use_error> like an unknown tool, text unchanged.
  const reject = (message: string) => ({
    call: original,
    error: createToolHandlerFailureError(original, {
      result: false,
      errorCode: DEFERRED_TOOL_CALL_REJECTED_CODE,
      message,
    }),
  });
  if (
    !search?.enabled ||
    search.mode !== "local" ||
    !search.catalog.some((tool) => tool.name === DEFERRED_TOOL_CALL_NAME)
  )
    return reject("DeferredToolCall is not available for this request.");
  const validation =
    createUnparsedToolInputError(DEFERRED_TOOL_CALL_NAME, original.input) ??
    validateInitialModelToolInput(original.input, deferredToolCallEntry);
  if (validation) return { call: original, error: validation };
  const parsed = DeferredToolCallInputSchema.safeParse(original.input);
  if (!parsed.success) return reject("Invalid DeferredToolCall input.");
  const { name, input } = parsed.data;
  const candidate = search.catalog.find((tool) => tool.name === name);
  const entry = registry.get(name);
  if (!candidate || !entry) return reject(`Tool not available in this request: ${name}`);
  if (
    name === TOOL_SEARCH_NAME ||
    name === DEFERRED_TOOL_CALL_NAME ||
    entry.providerNative ||
    !candidate.deferred
  ) {
    return reject(
      `Call ${name} directly using its normal tool call; DeferredToolCall only accepts deferred tools.`,
    );
  }
  return {
    call: {
      ...original,
      name,
      input,
      modelCallWrapper: DEFERRED_TOOL_CALL_NAME,
    },
  };
}
