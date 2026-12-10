import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createSessionId,
  createTraceId,
  createTurnId,
  type Logger,
  type SessionId,
} from "@spark/contracts";
import {
  createExploreSubagentPort,
  readSubagentRunMetadata,
  type ExploreSubagentPortOptions,
  type ExploreSubagentRuntimeRequest,
} from "../src/subagent/runner.js";
import { createRecordingSubagentSessionStore } from "./subagent-test-store.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";

// Regression 2026-11-10: the registry lives only in process memory, so after an App restart, a process crash or a session closed for idleness and reopened, the earlier
// subagents are no longer in the registry, and SendMessage used to just return not found. The new port simulates the new runtime after a cold resume,
// and the two ports share only the output directory (metadata.json); the new port can find it only from the output file recorded in the transcript.

const PARENT_SESSION = createSessionId("parent_cold_resume");

function requestBase(name: string, sessionId: SessionId = PARENT_SESSION) {
  const turnId = createTurnId(`turn_${name}`);
  return {
    sessionId,
    trace: { traceId: createTraceId(), sessionId, turnId },
    turnId,
    workingDirectory: "/tmp",
    workspaceRoot: "/tmp",
  };
}

function sendRequest(agentId: string, sessionId: SessionId = PARENT_SESSION) {
  return {
    ...requestBase(`send_${agentId}`, sessionId),
    message: "Continue the review.",
    parentToolCallId: `call_send_${agentId}`,
    to: agentId,
  };
}

// The previous generation's runtime left a subagent behind; running means it was still running when the process crashed, and metadata.json stopped at running.
// Return its output file: in a real run, settlement writes it into the Agent part of the parent transcript.
async function leaveAgent(kind: "completed" | "failed" | "stopped" | "running", agentId: string) {
  const outputRootDir = await mkdtemp(join(tmpdir(), "forge-subagent-cold-resume-"));
  const runExploreAgent: ExploreSubagentPortOptions["runExploreAgent"] = async (request, opts) => {
    await request.onSessionReady?.();
    if (kind === "failed") throw new Error("Provider rate limited the request (HTTP 429)");
    if (kind === "completed") return { events: [], response: "Done.", traceId: "trace_done" };
    // stopped waits until it is stopped; running never ends.
    return new Promise((_, reject) =>
      opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
    );
  };
  const port = createExploreSubagentPort({
    createAgentId: () => agentId,
    emitParentEvent: async () => {},
    enqueueParentTaskNotification: () => {},
    outputRootDir,
    runExploreAgent,
  });
  const run = {
    ...requestBase(`run_${agentId}`),
    agentType: "general-purpose",
    description: `Review for ${agentId}`,
    parentToolCallId: `call_agent_${agentId}`,
    prompt: "Review the module.",
  };
  if (kind === "completed" || kind === "failed") {
    await port.run(run).catch(() => undefined);
  } else {
    await port.start?.(run);
    if (kind === "stopped") await port.stopTask?.(agentId, { initiator: "user" });
  }
  return { agentId, outputFile: join(outputRootDir, PARENT_SESSION, agentId, "output.txt") };
}

// The new runtime after a cold resume: the registry is empty; the agentId → outputFile index built from the transcript when the parent session resumes
// is given directly here (inTranscript=false means the transcript does not have it). The child session's last write time is given by the session store,
// and "missing" means there is no such child session. The new port uses a different output root: the path can only come from the index and is not derived from configuration.
function nextPort(
  previous: { agentId: string; outputFile: string },
  childUpdatedAt: number | "missing",
  { inTranscript = true }: { inTranscript?: boolean } = {},
) {
  const resumed: ExploreSubagentRuntimeRequest[] = [];
  const info = vi.fn();
  const port = createExploreSubagentPort({
    emitParentEvent: async () => {},
    enqueueParentTaskNotification: () => {},
    findTranscriptAgentOutputFile: (agentId) =>
      inTranscript && agentId === previous.agentId ? previous.outputFile : undefined,
    logger: { debug() {}, info, warn() {}, error() {} } as unknown as Logger,
    outputRootDir: join(tmpdir(), `forge-subagent-cold-resume-other-${crypto.randomUUID()}`),
    readChildSessionUpdatedAt: async () =>
      childUpdatedAt === "missing" ? undefined : childUpdatedAt,
    runExploreAgent: async (request) => {
      resumed.push(request);
      await request.onSessionReady?.();
      return { events: [], response: "Resumed findings.", traceId: "trace_cold_resumed" };
    },
  });
  // The recovery result looks only at the one cold_restore info log.
  const coldRestoreLogs = () =>
    info.mock.calls
      .map(([, context]) => context as Record<string, unknown>)
      .filter((context) => context?.event === "subagent.send_message.cold_restore");
  return { coldRestoreLogs, port, resumed };
}

// The child had stopped writing before this process started: running was interrupted by the process exit.
const BEFORE_THIS_PROCESS = performance.timeOrigin - 1_000;

describe("SendMessage after a cold resume", () => {
  it.each([
    ["completed", "completed", 0],
    ["failed", "failed", 0],
    ["stopped", "killed", 0],
    ["running", "failed", BEFORE_THIS_PROCESS],
  ] as const)(
    "resumes a %s agent of the previous runtime from its metadata",
    async (kind, status, childUpdatedAt) => {
      const agentId = `agent_cold_${kind}`;
      const previous = await leaveAgent(kind, agentId);
      const { coldRestoreLogs, port, resumed } = nextPort(previous, childUpdatedAt);

      const result = await port.sendMessage!(sendRequest(agentId));

      expect(result).toMatchObject({ status: "success", delivery: "resumed_background" });
      expect(coldRestoreLogs()).toEqual([
        expect.objectContaining({
          agentId,
          metadataStatus: kind,
          outcome: "snapshot_rebuilt",
          restoredStatus: status,
        }),
      ]);
      expect(result.message).toContain(`was stopped (${status})`);
      expect(resumed).toHaveLength(1);
      expect(resumed[0]).toMatchObject({
        prompt: "Continue the review.",
        resumeFromStore: true,
        sessionId: createSessionId(`subagent_${agentId}`),
      });
      expect((await port.waitForTask?.(agentId))?.status).toBe("completed");
      // The resumed run writes back to the original output directory: the next cold resume reads the latest state from the same path recorded in the transcript.
      expect(await readFile(previous.outputFile, "utf8")).toContain("Resumed findings.");
      expect(await readSubagentRunMetadata(previous)).toMatchObject({ status: "completed" });
    },
  );

  it.each([
    [
      "that the transcript does not record",
      "completed",
      PARENT_SESSION,
      0,
      false,
      { outcome: "not_in_transcript" },
    ],
    // The path comes from the transcript and does not change with the request's session: if parentSessionId in metadata.json does not match, it is not resumed.
    [
      "of another parent session",
      "completed",
      createSessionId("other"),
      0,
      true,
      { mismatch: ["parentSessionId"], outcome: "metadata_mismatch" },
    ],
    [
      "without a child session",
      "completed",
      PARENT_SESSION,
      "missing",
      true,
      { outcome: "child_session_missing" },
    ],
    // The child still wrote after this process started: another process may be running it.
    [
      "still written after this process started",
      "running",
      PARENT_SESSION,
      Date.now(),
      true,
      { outcome: "may_be_running_elsewhere" },
    ],
  ] as const)(
    "does not find an agent %s",
    async (_case, kind, sessionId, childUpdatedAt, inTranscript, expectedLog) => {
      const { coldRestoreLogs, port, resumed } = nextPort(
        await leaveAgent(kind, "agent_cold_lookup"),
        childUpdatedAt,
        { inTranscript },
      );

      const result = await port.sendMessage!(sendRequest("agent_cold_lookup", sessionId));

      expect(result).toMatchObject({ status: "failed" });
      expect(result.error).toBe(
        "No agent named 'agent_cold_lookup' is reachable.\nUse the agentId returned in the Agent result to message a local agent.",
      );
      expect(resumed).toHaveLength(0);
      expect(coldRestoreLogs()).toEqual([
        expect.objectContaining({ agentId: "agent_cold_lookup", ...expectedLog }),
      ]);
    },
  );

  it("does not find an agent whose metadata.json is gone", async () => {
    const previous = await leaveAgent("completed", "agent_cold_cleaned");
    await rm(join(dirname(previous.outputFile), "metadata.json"));
    const { coldRestoreLogs, port, resumed } = nextPort(previous, 0);

    const result = await port.sendMessage!(sendRequest(previous.agentId));

    expect(result.error).toBe(
      `No agent named '${previous.agentId}' is reachable.\nUse the agentId returned in the Agent result to message a local agent.`,
    );
    expect(resumed).toHaveLength(0);
    expect(coldRestoreLogs()).toEqual([expect.objectContaining({ outcome: "no_metadata" })]);
  });

  it("starts one runtime when two SendMessage calls race for the same cold agent", async () => {
    const { port, resumed } = nextPort(await leaveAgent("completed", "agent_cold_race"), 0);

    const results = await Promise.all([
      port.sendMessage!(sendRequest("agent_cold_race")),
      port.sendMessage!(sendRequest("agent_cold_race")),
    ]);

    expect(resumed).toHaveLength(1);
    expect(results.map((result) => result.status)).toEqual(["success", "success"]);
    expect(results.filter((result) => result.delivery === "resumed_background")).toHaveLength(1);
  });

  it("continues the child history after the parent runtime is closed and opened again", async () => {
    // The two runtimes share only the session store and the output directory: after the first one closes (App restart, session closed for idleness),
    // the second one's registry is empty, and its event store is also new.
    const sessionId = createSessionId(`runtime-cold-resume-${crypto.randomUUID()}`);
    const sessionStore = createRecordingSubagentSessionStore();
    const config = {
      mode: "build" as const,
      workingDirectory: "/workspace/project",
      subagents: { outputRootDir: await mkdtemp(join(tmpdir(), "forge-subagent-cold-runtime-")) },
    };
    const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
    let parentCalls = 0;
    const first = createTestAgentRuntime(sessionId, config, {
      eventStore: createTestSessionEventStore(),
      sessionStore,
      modelFactory: createTestModelFactory({
        async generateText(_request: unknown, observation: any) {
          if (observation.invocationContext?.metadata?.querySource === "subagent") {
            return { finishReason: "stop", text: "Findings: module A is fine.", usage };
          }
          parentCalls++;
          if (parentCalls > 1) return { finishReason: "stop", text: "parent done", usage };
          const input = { description: "Review", prompt: "Review.", subagent_type: "Explore" };
          return {
            finishReason: "tool-calls",
            text: "",
            toolCalls: [{ id: "call_cold_explore", name: "Agent", input }],
            usage,
          };
        },
      } as never),
    });
    await first.executeTurn("Use an explore agent to review the module");
    // Agent spawned before compact: after resume the active branch starts from the compact point, and the index finds it only by using all messages.
    await first.executeTurn("/compact");
    const [agentId] = Object.keys(
      (first as unknown as { runtimeTaskRegistry: { all(): object } }).runtimeTaskRegistry.all(),
    );
    await first.close();

    const resumedChildMessages: string[] = [];
    const second = createTestAgentRuntime(sessionId, config, {
      eventStore: createTestSessionEventStore(),
      sessionStore,
      modelFactory: createTestModelFactory({
        async generateText(request: { messages: unknown }) {
          resumedChildMessages.push(JSON.stringify(request.messages));
          return { finishReason: "stop", text: "Final review report.", usage };
        },
      } as never),
    });
    // The cold-resume index is built from the parent transcript at resume: only then can the previous generation's subagent be found by agentId.
    await second.resumeFromStore();
    const subagentPort = (second as unknown as { subagentPort: any }).subagentPort;

    const result = await subagentPort.sendMessage(sendRequest(agentId!, sessionId));

    expect(result).toMatchObject({ status: "success", delivery: "resumed_background" });
    expect(await subagentPort.waitForTask(agentId)).toMatchObject({ status: "completed" });
    expect(resumedChildMessages[0]).toContain("Findings: module A is fine.");
    expect(resumedChildMessages[0]).toContain("Continue the review.");
    await second.close();
  });
});
