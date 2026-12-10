import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  AgentErrorCode,
  CoreErrorType,
  SEND_MESSAGE_TOOL_NAME,
  SessionEventType,
  createSessionEvent,
  createSessionId,
  createToolCallId,
  createTraceId,
  createTurnId,
  isCoreError,
  readAgentFailureHandback,
  type Logger,
  type SessionEvent,
  type SessionId,
} from "@spark/contracts";
import { createTurnFailureError } from "../src/runtime/helpers/turn-errors.js";
import {
  createExploreSubagentPort,
  type ExploreSubagentPortOptions,
} from "../src/subagent/runner.js";
import { createErrorResult } from "../src/tool/executor/errors.js";
import { agentToolEntry } from "../src/tool/handlers/agent.js";
import { createRecordingSubagentSessionStore } from "./subagent-test-store.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";

// Regression 2026-11-09: after a synchronous subagent ran dozens of steps the provider rate-limited, and the parent model received only the raw 429 text with no agentId,
// so it could not continue with SendMessage. The tool call is still a failure; only the text given to the model gets a partial report (when there is a body), an agentId line and usage appended.
const PROVIDER_FAILURE = "Provider rate limited the request (HTTP 429)";
const PARTIAL_OUTPUT_NOTE = "Everything below is PARTIAL output recovered from the agent";
const AGENT_ID_LINE =
  /agentId: (agent_[\w-]+) \(use SendMessage with to: '\1', summary: '<5-10 word recap>' to continue this agent\)/;

function createFailingChildScenario(childSteps: (step: number) => unknown) {
  const sessionId = createSessionId(`runtime-sync-subagent-failure-${crypto.randomUUID()}`);
  const eventStore = createTestSessionEventStore();
  const parentRequests: any[] = [];
  let parentCallCount = 0;
  let childCallCount = 0;
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      mode: "build",
      workingDirectory: "/workspace/project",
      // These cases are written for a foreground Agent, so turn off the "Agent always in the background" switch (07-subagent.md "Spark current implementation").
      subagents: { alwaysBackground: false },
    },
    {
      eventStore,
      sessionStore: createRecordingSubagentSessionStore(),
      modelFactory: createTestModelFactory({
        async generateText(request: any) {
          const toolNames = (request.tools ?? []).map((tool: any) => tool.name);
          if (toolNames.includes("Agent")) {
            parentRequests.push(request);
            parentCallCount++;
            if (parentCallCount === 1) {
              return {
                finishReason: "tool-calls",
                providerMetadata: undefined,
                text: "",
                toolCalls: [
                  {
                    id: "call_failing_explore",
                    name: "Agent",
                    input: {
                      description: "Review module",
                      prompt: "Review the module and report findings.",
                      subagent_type: "Explore",
                    },
                  },
                ],
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
              };
            }
            return {
              finishReason: "stop",
              providerMetadata: undefined,
              text: "parent saw the failure",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          }
          childCallCount++;
          return childSteps(childCallCount);
        },
      } as never),
    },
  );
  return { eventStore, parentRequests, runtime, sessionId };
}

function childTodoStep(text: string, id: string) {
  return {
    finishReason: "tool-calls",
    providerMetadata: undefined,
    text,
    toolCalls: [
      {
        id,
        name: "TodoWrite",
        input: {
          todos: [{ content: "Review the module", priority: "high", status: "in_progress" }],
        },
      },
    ],
    usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
  };
}

const FAILED_AGENT_TOOL_CALL = { id: "call_failed_agent", input: {}, name: "Agent" };

// Port-level scenario: stub out runExploreAgent and drive the runner's failure branch directly.
async function runPortChild(
  agentId: string,
  runExploreAgent: ExploreSubagentPortOptions["runExploreAgent"],
  options: Partial<ExploreSubagentPortOptions> = {},
) {
  const port = createExploreSubagentPort({
    createAgentId: () => agentId,
    outputRootDir: await mkdtemp(join(tmpdir(), "forge-subagent-sync-failure-")),
    async emitParentEvent() {},
    runExploreAgent,
    ...options,
  });
  const sessionId = createSessionId(`parent_${agentId}`);
  const turnId = createTurnId(`turn_${agentId}`);
  const rejection = port
    .run({
      agentType: "Explore",
      description: "Port child",
      parentToolCallId: createToolCallId(`call_${agentId}`),
      prompt: "Review the module.",
      sessionId,
      trace: { traceId: createTraceId(), sessionId, turnId },
      turnId,
      workingDirectory: "/tmp",
      workspaceRoot: "/tmp",
    })
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  return { port, rejection };
}

// The SendMessage resume request for that runPortChild subagent, with the same parent session as runPortChild.
function continueRequest(agentId: string) {
  const sessionId = createSessionId(`parent_${agentId}`);
  const turnId = createTurnId(`turn_continue_${agentId}`);
  return {
    message: "Continue the review.",
    parentToolCallId: createToolCallId(`call_continue_${agentId}`),
    sessionId,
    to: agentId,
    trace: { traceId: createTraceId(), sessionId, turnId },
    turnId,
    workingDirectory: "/tmp",
    workspaceRoot: "/tmp",
  };
}

function childModelStep(sessionId: SessionId, text: string, toolCallCount: number) {
  return createSessionEvent(SessionEventType.ModelComplete, sessionId, {
    content: text,
    querySource: "subagent",
    toolCallCount,
    usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
  });
}

describe("sync subagent failure hand-back", () => {
  it("gives the parent model the partial report and agentId while the call stays failed", async () => {
    const { eventStore, parentRequests, runtime, sessionId } = createFailingChildScenario(
      (step) => {
        if (step === 1) return childTodoStep("Interim findings: module A is fine.", "call_todo_1");
        if (step === 2) return childTodoStep("", "call_todo_2");
        throw new Error(PROVIDER_FAILURE);
      },
    );

    const result = await runtime.executeTurn("Use an explore agent to review the module");
    const parentToolMessage = parentRequests[1].messages.find(
      (message: any) => message.role === "tool",
    );
    const modelText = String(parentToolMessage.content);

    expect(result.response).toBe("parent saw the failure");
    expect(modelText.startsWith(PROVIDER_FAILURE)).toBe(true);
    expect(modelText).toContain(PARTIAL_OUTPUT_NOTE);
    expect(modelText).toContain("[Subagent hand-back]");
    expect(modelText).toContain("  Interim findings: module A is fine.");
    expect(modelText).toMatch(AGENT_ID_LINE);
    expect(modelText).toContain("<usage>subagent_tokens: 14\ntool_uses: 2\nduration_ms: ");
    // The truncation note comes after the original text and before the partial report; the agentId line comes after the partial report.
    expect(modelText.indexOf(PARTIAL_OUTPUT_NOTE)).toBeLessThan(
      modelText.indexOf("[Subagent hand-back]"),
    );
    expect(modelText.indexOf("Interim findings")).toBeLessThan(modelText.search(AGENT_ID_LINE));

    // The error summary read by the UI and the App is unchanged: only the provider's original text, with no agentId or partial report.
    const events = await eventStore.getEvents(sessionId);
    const toolError = events.find((event) => event.type === SessionEventType.ToolCallError);
    expect((toolError?.payload as any)?.error?.message).toBe(PROVIDER_FAILURE);
    expect(JSON.stringify(toolError?.payload)).not.toContain("agentId:");
    expect(JSON.stringify(toolError?.payload)).not.toContain("Interim findings");
    const stopped = events.find((event) => event.type === SessionEventType.SubagentStopped);
    expect((stopped?.payload as any)?.status).toBe("failed");
  });

  it("still gives the agentId when the child failed before writing any text", async () => {
    const { parentRequests, runtime } = createFailingChildScenario(() => {
      throw new Error(PROVIDER_FAILURE);
    });

    await runtime.executeTurn("Use an explore agent to review the module");
    const parentToolMessage = parentRequests[1].messages.find(
      (message: any) => message.role === "tool",
    );
    const modelText = String(parentToolMessage.content);

    expect(modelText.startsWith(PROVIDER_FAILURE)).toBe(true);
    expect(modelText).toMatch(AGENT_ID_LINE);
    expect(modelText).toContain("tool_uses: 0");
    expect(modelText).not.toContain(PARTIAL_OUTPUT_NOTE);
    expect(modelText).not.toContain("[Subagent hand-back]");
  });

  it("adds no hand-back when the child fails before its session is ready", async () => {
    const { rejection } = await runPortChild("agent_pre_ready_failure", async () => {
      throw new Error(PROVIDER_FAILURE);
    });
    const error = await rejection;

    expect(error).toBeInstanceOf(Error);
    expect(readAgentFailureHandback(error)).toBeUndefined();
    expect(agentToolEntry.formatErrorModelContent?.(error)).toBeUndefined();
  });

  it("keeps the original CoreError, its stack and its UI summary when it attaches the hand-back", async () => {
    // Regression from review P1: the error used to be copied and then have data attached, and Node's stack accessor read undefined on the copy.
    const providerError = Object.assign(new Error(PROVIDER_FAILURE), {
      code: "model_rate_limited",
      name: "AiSdkModelAdapterError",
    });
    const turnError = createTurnFailureError(providerError, undefined, "Turn execution failed");
    const originalStack = turnError.stack;
    const uiErrorBefore = createErrorResult(FAILED_AGENT_TOOL_CALL, turnError).error;
    const { rejection } = await runPortChild("agent_core_error_failure", async (request) => {
      await request.onSessionReady?.();
      request.onEvent?.(childModelStep(request.sessionId, "Core error findings.", 1));
      throw turnError;
    });
    const error = await rejection;

    expect(error).toBe(turnError);
    expect(typeof originalStack).toBe("string");
    expect((error as Error).stack).toBe(originalStack);
    expect(Object.keys(error as object)).not.toContain("agentFailureHandback");
    expect(readAgentFailureHandback(error)).toMatchObject({
      agentId: "agent_core_error_failure",
      report: "Core error findings.",
      totalTokens: 5,
      totalToolUseCount: 1,
    });
    const result = createErrorResult(FAILED_AGENT_TOOL_CALL, error as Error, 0, {
      modelNote: agentToolEntry.formatErrorModelContent?.(error),
    });
    expect(result.error).toEqual(uiErrorBefore);
    expect(String(result.modelContent).startsWith(PROVIDER_FAILURE)).toBe(true);
    expect(String(result.modelContent)).toContain("  Core error findings.");
  });

  it("attaches the hand-back to the lifecycle wrapper when the child throws a plain error", async () => {
    const { rejection } = await runPortChild("agent_plain_error_failure", async (request) => {
      await request.onSessionReady?.();
      request.onEvent?.(childModelStep(request.sessionId, "Wrapper findings.", 2));
      throw new Error(PROVIDER_FAILURE);
    });
    const error = await rejection;

    expect(isCoreError(error)).toBe(true);
    if (!isCoreError(error)) return;
    expect(error.type).toBe(CoreErrorType.ToolExecutionFailed);
    expect(error.context?.code).toBe(AgentErrorCode.CHILD_RUNTIME_FAILED);
    expect(typeof error.stack).toBe("string");
    expect(readAgentFailureHandback(error)).toMatchObject({
      report: "Wrapper findings.",
      totalToolUseCount: 2,
    });
    const result = createErrorResult(FAILED_AGENT_TOOL_CALL, error, 0, {
      modelNote: agentToolEntry.formatErrorModelContent?.(error),
    });
    expect(result.error?.message).toBe(PROVIDER_FAILURE);
    expect(result.error?.stack).toBe(error.stack);
    expect(String(result.modelContent)).toContain(PARTIAL_OUTPUT_NOTE);
    expect(String(result.modelContent)).toMatch(AGENT_ID_LINE);
  });

  it("counts billed failed requests and ignores events from other sessions in the hand-back", async () => {
    // Regression from review P3-1 / P3-2: the usage accounting is the same as synchronous completion and counts the failed request that was billed;
    // the sink also forwards events from other sessions, and only the steps of this child session count.
    const { rejection } = await runPortChild("agent_usage_failure", async (request) => {
      await request.onSessionReady?.();
      request.onEvent?.(childModelStep(request.sessionId, "Own findings.", 1));
      request.onEvent?.(
        createSessionEvent(SessionEventType.ModelNetworkStatus, request.sessionId, {
          type: "model_request_failed",
          usage: { inputTokens: 6, outputTokens: 3, totalTokens: 9 },
        }),
      );
      request.onEvent?.(
        childModelStep(createSessionId("sess_other_session"), "Foreign findings.", 4),
      );
      throw new Error(PROVIDER_FAILURE);
    });

    const error = await rejection;

    expect(readAgentFailureHandback(error)).toMatchObject({
      report: "Own findings.",
      totalTokens: 14,
      totalToolUseCount: 1,
    });
  });

  it("records the provider text, not the turn wrapper, in the failed task and its artifacts", async () => {
    // Regression: the synchronous failure branch used to read error.message directly, and the child turn's wrapper text "Turn execution failed"
    // covered the provider's original text, so TaskOutput, metadata.json, the output file and SubagentStopped could not see the real cause.
    const events: SessionEvent[] = [];
    const { port, rejection } = await runPortChild(
      "agent_failure_artifacts",
      async (request) => {
        await request.onSessionReady?.();
        throw createTurnFailureError(
          new Error(PROVIDER_FAILURE),
          undefined,
          "Turn execution failed",
        );
      },
      {
        async emitParentEvent(event) {
          events.push(event);
        },
      },
    );
    await rejection;

    const task = await port.getTask?.("agent_failure_artifacts");
    expect(task).toMatchObject({ status: "failed", error: PROVIDER_FAILURE });
    const outputDir = dirname(task!.outputFile!);
    const metadata = JSON.parse(await readFile(join(outputDir, "metadata.json"), "utf8"));
    expect(metadata).toMatchObject({ status: "failed", error: PROVIDER_FAILURE });
    expect(await readFile(task!.outputFile!, "utf8")).toBe(PROVIDER_FAILURE);
    expect(await readFile(join(outputDir, "task.output"), "utf8")).toBe(PROVIDER_FAILURE);
    expect(
      events.find((event) => event.type === SessionEventType.SubagentStopped)?.payload,
    ).toMatchObject({ status: "failed", error: PROVIDER_FAILURE });
  });

  it("adds no hand-back when the user stops the child", async () => {
    let markRunning!: () => void;
    const running = new Promise<void>((resolve) => {
      markRunning = resolve;
    });
    const { port, rejection } = await runPortChild(
      "agent_user_stopped",
      async (request, options) => {
        await request.onSessionReady?.();
        request.onEvent?.(childModelStep(request.sessionId, "Findings before the stop.", 1));
        markRunning();
        return new Promise((_, reject) => {
          options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
            once: true,
          });
        });
      },
    );
    await running;
    await port.stopTask?.("agent_user_stopped", { initiator: "user" });
    const error = await rejection;

    expect(isCoreError(error) && error.type).toBe(CoreErrorType.ToolCancelled);
    expect(readAgentFailureHandback(error)).toBeUndefined();
  });

  it("attaches the hand-back and keeps the timeout type when the inactivity watchdog fails the child", async () => {
    const { rejection } = await runPortChild(
      "agent_inactive_failure",
      async (request) => {
        await request.onSessionReady?.();
        request.onEvent?.(childModelStep(request.sessionId, "Findings before going quiet.", 1));
        return new Promise(() => {});
      },
      { inactivityTimeoutMs: 20 },
    );
    const error = await rejection;

    expect(isCoreError(error) && error.type).toBe(CoreErrorType.ToolTimeout);
    expect(readAgentFailureHandback(error)?.report).toBe("Findings before going quiet.");
    expect(agentToolEntry.formatErrorModelContent?.(error)).toMatch(AGENT_ID_LINE);
  });

  it("refuses SendMessage while the watchdog-failed child is still stopping, then resumes it", async () => {
    // Regression: after a watchdog timeout the task is first recorded as failed and the parent model immediately gets an agentId; the child may not have finished after receiving the abort,
    // and resuming at that moment would run two runtimes on the same child session.
    const prompts: string[] = [];
    let releaseFirstRun!: () => void;
    const info = vi.fn();
    const { port, rejection } = await runPortChild(
      "agent_still_stopping",
      async (request) => {
        prompts.push(request.prompt);
        await request.onSessionReady?.();
        if (prompts.length > 1) {
          return { events: [], response: "Resumed findings.", traceId: "trace_resumed" };
        }
        // The first run does not respond to the abort until the test releases it.
        await new Promise<void>((resolve) => {
          releaseFirstRun = resolve;
        });
        throw new Error("The aborted run finally stopped");
      },
      {
        inactivityTimeoutMs: 20,
        logger: { debug() {}, info, warn() {}, error() {} } as unknown as Logger,
      },
    );
    const error = await rejection;
    expect(isCoreError(error) && error.type).toBe(CoreErrorType.ToolTimeout);

    const refused = await port.sendMessage!(continueRequest("agent_still_stopping"));
    expect(refused).toMatchObject({ status: "failed" });
    expect(refused.error).toContain("its previous run is still stopping");
    expect(info).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        agentId: "agent_still_stopping",
        event: "subagent.send_message.resume_refused",
        reason: "previous_run_stopping",
      }),
    );
    expect(prompts).toHaveLength(1);
    expect((await port.getTask?.("agent_still_stopping"))?.status).toBe("failed");

    releaseFirstRun();
    // A stub throwing, an execution promise rejecting, and the port removing the run record all go only through microtasks, and waiting one macrotask completes all of them.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const resumed = await port.sendMessage!(continueRequest("agent_still_stopping"));
    expect(resumed).toMatchObject({ status: "success", delivery: "resumed_background" });
    expect((await port.waitForTask?.("agent_still_stopping"))?.status).toBe("completed");
    expect(prompts).toEqual(["Review the module.", "Continue the review."]);
  });

  it("lets the parent continue the failed child through SendMessage with the handed-back agentId", async () => {
    const sessionId = createSessionId(`runtime-sync-subagent-continue-${crypto.randomUUID()}`);
    const resumedChildRequests: string[] = [];
    const sendMessageResults: string[] = [];
    const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
    let continuedAgentId = "";
    let parentCalls = 0;
    let childCalls = 0;
    const toolMessageText = (request: any) =>
      (request.messages ?? [])
        .filter((message: any) => message.role === "tool")
        .map((message: any) => String(message.content))
        .join("\n");
    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "build",
        workingDirectory: "/workspace/project",
        // These cases are written for a foreground Agent, so turn off the "Agent always in the background" switch (07-subagent.md "Spark current implementation").
        subagents: { alwaysBackground: false },
      },
      {
        eventStore: createTestSessionEventStore(),
        sessionStore: createRecordingSubagentSessionStore(),
        modelFactory: createTestModelFactory({
          async generateText(request: any, observation: any) {
            if (observation.invocationContext?.metadata?.querySource !== "subagent") {
              parentCalls++;
              if (parentCalls === 1) {
                return {
                  finishReason: "tool-calls",
                  text: "",
                  toolCalls: [
                    {
                      id: "call_failing_explore",
                      name: "Agent",
                      input: {
                        description: "Review module",
                        prompt: "Review the module and report findings.",
                        subagent_type: "Explore",
                      },
                    },
                  ],
                  usage,
                };
              }
              if (parentCalls === 2) {
                // The parent model can read the agentId only from the failed Agent result, and then uses it to send SendMessage.
                continuedAgentId = toolMessageText(request).match(AGENT_ID_LINE)?.[1] ?? "";
                return {
                  finishReason: "tool-calls",
                  text: "",
                  toolCalls: [
                    {
                      id: "call_continue_child",
                      name: SEND_MESSAGE_TOOL_NAME,
                      input: {
                        to: continuedAgentId,
                        summary: "continue the review",
                        message: "Continue the review from where you stopped.",
                      },
                    },
                  ],
                  usage,
                };
              }
              // Record only the call right after SendMessage; the background notification after the subagent finishes opens yet another round of parent-session calls.
              if (parentCalls === 3) sendMessageResults.push(toolMessageText(request));
              return { finishReason: "stop", text: "parent done", usage };
            }
            childCalls++;
            if (childCalls === 1) {
              return childTodoStep("Interim findings: module A is fine.", "call_todo_1");
            }
            if (childCalls === 2) throw new Error(PROVIDER_FAILURE);
            resumedChildRequests.push(JSON.stringify(request.messages));
            return { finishReason: "stop", text: "Final review report.", usage };
          },
        } as never),
      },
    );
    const subagentPort = (runtime as unknown as { subagentPort: any }).subagentPort;

    const result = await runtime.executeTurn("Use an explore agent to review the module");
    const resumed = await subagentPort.waitForTask(continuedAgentId);

    expect(result.response).toBe("parent done");
    expect(continuedAgentId).toMatch(/^agent_/);
    expect(sendMessageResults.join("\n")).toContain("resumed it in the background");
    expect(resumed).toMatchObject({ agentId: continuedAgentId, status: "completed" });
    expect(childCalls).toBe(3);
    expect(resumedChildRequests[0]).toContain("Interim findings: module A is fine.");
    expect(resumedChildRequests[0]).toContain("Continue the review from where you stopped.");
  });
});
