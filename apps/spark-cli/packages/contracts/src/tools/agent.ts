// ============================================================
// Agent Tool - Subagent orchestration tool
// ============================================================
// Supports configuration-based subagents and async launch.

import { z } from "zod";
import type { ToolCallId, TraceId } from "../interfaces/shared.js";
import type { ModelUsage } from "../model/index.js";
import { toToolJsonSchema } from "./json-schema.js";

export const AgentType = {
  GeneralPurpose: "general-purpose",
  Explore: "Explore",
} as const;

export type AgentType = string;

// The input when Agent always runs in the background (the switch on, the default); no run_in_background (07-subagent.md "Spark current implementation").
// Cannot be made strict: models and plugin instructions still pass this field, and a non-strict parse drops it instead of reporting an argument error.
export const AgentInputSchema = z.object({
  description: z.string().describe("A short (3-5 word) description of the task"),
  prompt: z.string().describe("The task for the agent to perform"),
  subagent_type: z
    .string()
    .optional()
    .describe("The type of specialized agent to use for this task"),
  // The subagent model is decided uniformly by Settings / Markdown profile; exposing the call-level
  // model to the parent model would keep historical tool calls generating the old override and clobbering the current configuration.
});

// The input when the switch is off: optional run_in_background, foreground when omitted. The field sits last, byte-identical to the schema from before the switch existed.
export const AgentInputWithBackgroundSchema = AgentInputSchema.extend({
  run_in_background: z
    .boolean()
    .optional()
    .describe(
      "Set to true to run this agent in the background. You will be notified when it completes.",
    ),
});

export type AgentInput = z.infer<typeof AgentInputWithBackgroundSchema>;

export const AgentInputJsonSchema = toToolJsonSchema(AgentInputSchema);

export const AgentInputWithBackgroundJsonSchema = toToolJsonSchema(AgentInputWithBackgroundSchema);

export interface AgentTextContentBlock {
  type: "text";
  text: string;
}

export interface AgentCompletedOutput {
  status: "completed";
  agentId: string;
  agentType: AgentType;
  description: string;
  prompt: string;
  content: AgentTextContentBlock[];
  totalToolUseCount: number;
  totalDurationMs: number;
  totalTokens?: number;
  usage?: ModelUsage;
}

export interface AgentBackgroundedOutput {
  status: "async_launched";
  isAsync: true;
  agentId: string;
  agentType: AgentType;
  description: string;
  prompt: string;
  childSessionId: string;
  backgroundTaskId: string;
  outputFile: string;
  canReadOutputFile: boolean;
}

export type AgentOutput = AgentCompletedOutput | AgentBackgroundedOutput;

export const AgentTextContentBlockSchema = z
  .object({
    type: z.literal("text"),
    text: z.string(),
  })
  .strict();

export const AgentCompletedOutputSchema = z
  .object({
    status: z.literal("completed"),
    agentId: z.string(),
    agentType: z.string(),
    description: z.string(),
    prompt: z.string(),
    content: z.array(AgentTextContentBlockSchema),
    totalToolUseCount: z.number().int().nonnegative(),
    totalDurationMs: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative().optional(),
    usage: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const AgentBackgroundedOutputSchema = z
  .object({
    status: z.literal("async_launched"),
    isAsync: z.literal(true),
    agentId: z.string(),
    agentType: z.string(),
    description: z.string(),
    prompt: z.string(),
    childSessionId: z.string(),
    backgroundTaskId: z.string(),
    outputFile: z.string(),
    canReadOutputFile: z.boolean(),
  })
  .strict();

export const AgentOutputSchema = z.union([
  AgentCompletedOutputSchema,
  AgentBackgroundedOutputSchema,
]);

export const AgentOutputJsonSchema = toToolJsonSchema(AgentOutputSchema);

/**
 * The handoff data the runner hands to the Agent tool, for the model only, when a synchronous subagent fails after starting.
 * Attached to the thrown error as non-enumerable, never placed in `context`: logging serializes `context`, the UI summary reads the cause chain,
 * and neither side should carry the partial report.
 */
export const AgentFailureHandbackSchema = z
  .object({
    agentId: z.string(),
    report: z.string().optional(),
    totalToolUseCount: z.number().int().nonnegative(),
    totalDurationMs: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative().optional(),
  })
  .strict();

export type AgentFailureHandback = z.infer<typeof AgentFailureHandbackSchema>;

const AGENT_FAILURE_HANDBACK_PROPERTY = "agentFailureHandback";

/**
 * Attaches the handoff data onto the original error and returns the same object.
 * The reason for the fix: it once copied the error with `Object.create` + `getOwnPropertyDescriptors` before attaching the data. Node `stack`
 * is an accessor reading an internal slot of the original object; the copy read undefined, and the stack in `tool_call_error` and the result went with it.
 * Now it adds one non-enumerable property and changes no existing field, so error identity and stack are unchanged; when the object is non-extensible it does not attach.
 */
export function withAgentFailureHandback<T extends Error>(
  error: T,
  handback: AgentFailureHandback,
): T {
  Reflect.defineProperty(error, AGENT_FAILURE_HANDBACK_PROPERTY, {
    configurable: true,
    enumerable: false,
    value: handback,
  });
  return error;
}

export function readAgentFailureHandback(error: unknown): AgentFailureHandback | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const parsed = AgentFailureHandbackSchema.safeParse(
    (error as Record<string, unknown>)[AGENT_FAILURE_HANDBACK_PROPERTY],
  );
  return parsed.success ? parsed.data : undefined;
}

export interface AgentToolCall {
  id: ToolCallId;
  name: "Agent";
  input: AgentInput;
  traceId: TraceId;
  startedAt: Date;
}

export interface AgentToolResult {
  toolCallId: ToolCallId;
  output: AgentOutput;
  traceId: TraceId;
  durationMs: number;
}

export const AgentErrorCode = {
  SUBAGENT_UNAVAILABLE: "agent_subagent_unavailable",
  BACKGROUND_UNAVAILABLE: "agent_background_unavailable",
  UNKNOWN_AGENT_TYPE: "agent_unknown_type",
  CHILD_RUNTIME_FAILED: "agent_child_runtime_failed",
} as const;

export type AgentErrorCode = (typeof AgentErrorCode)[keyof typeof AgentErrorCode];
