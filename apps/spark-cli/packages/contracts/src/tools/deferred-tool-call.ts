import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const DEFERRED_TOOL_CALL_NAME = "DeferredToolCall";
export const DeferredToolCallInputSchema = z
  .object({
    name: z.string().min(1),
    input: z.record(z.string(), z.unknown()),
  })
  .strict();
export const DeferredToolCallInputJsonSchema = toToolJsonSchema(DeferredToolCallInputSchema);

// The original target name and arguments are kept by the call itself; only the wrapping marks needed to restore the model protocol are recorded.
export const ModelCallWrapperSchema = z.literal(DEFERRED_TOOL_CALL_NAME);
export type ModelCallWrapper = z.infer<typeof ModelCallWrapperSchema>;
