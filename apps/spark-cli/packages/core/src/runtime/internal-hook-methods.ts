import type { HookRunResult, Model, TraceContext, TurnState } from "./deps.js";

// Split out of internal-methods.ts, to keep that file from crossing the
// 400-line boundary (runtime-module-boundary test); the hooks group of methods forms its own section in a separate file.
export interface AgentRuntimeHookMethods {
  runSessionStartHooks(
    source: "startup" | "resume" | "fork" | "clear" | "compact",
    traceContext: TraceContext,
    signal?: AbortSignal,
    model?: Pick<Model, "providerId" | "modelId">,
  ): Promise<HookRunResult>;
  runUserPromptSubmitHooks(
    prompt: string,
    attachments: TurnState["attachments"] | undefined,
    traceContext: TraceContext,
    signal?: AbortSignal,
  ): Promise<HookRunResult>;
  runStopHooks(
    response: string,
    toolCallCount: number,
    traceContext: TraceContext,
    signal?: AbortSignal,
    stopHookActive?: boolean,
  ): Promise<HookRunResult>;
  shouldContinueAfterStopHooks(result: HookRunResult, continuationCount: number): boolean;
}
