import { describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionId, SessionEventType, type SessionId } from "@spark/contracts";
import { createRecordingSubagentSessionStore } from "./subagent-test-store.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";

// Regression 2026-11-10: subagent facts used not to be persisted, and the parent transcript had only the model-visible text's `agentId:`, `output_file:`
// lines and the launch receipt prefix. Cold-load rebuilding of Agent rows, child-session directory queries and crash reconciliation could only regex-search the text; the part of a synchronous failure
// is in the error state, and the `agentId:` line lives only in metadata.modelContent, which a cold load cannot read, so the row identity fell back to the tool call id with no
// child-session entry. Now the identity and the background-launch facts are written in structured form into part.metadata of the Agent tool part.

const AGENT_CALL_ID = "call_identity_agent";
const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };

async function runParentAgentCall(
  agentInput: Record<string, unknown>,
  child: (parentTurnDone: Promise<void>) => Promise<unknown>,
  subagents: { autoBackgroundMs?: number } = {},
) {
  const sessionId = createSessionId(`runtime-agent-part-identity-${crypto.randomUUID()}`);
  const outputRootDir = await mkdtemp(join(tmpdir(), "forge-agent-part-identity-"));
  const eventStore = createTestSessionEventStore();
  const sessionStore = createRecordingSubagentSessionStore();
  const parentTurnDone = Promise.withResolvers<void>();
  let parentCalls = 0;
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      mode: "build",
      workingDirectory: "/workspace/project",
      // These cases are written for a foreground Agent, so turn off the "Agent always in the background" switch (07-subagent.md "Spark current implementation").
      subagents: { outputRootDir, alwaysBackground: false, ...subagents },
    },
    {
      eventStore,
      sessionStore,
      modelFactory: createTestModelFactory({
        async generateText(_request: unknown, observation: any) {
          if (observation.invocationContext?.metadata?.querySource === "subagent") {
            return child(parentTurnDone.promise);
          }
          parentCalls++;
          if (parentCalls > 1) return { finishReason: "stop", text: "parent done", usage };
          return {
            finishReason: "tool-calls",
            text: "",
            toolCalls: [{ id: AGENT_CALL_ID, name: "Agent", input: agentInput }],
            usage,
          };
        },
      } as never),
    },
  );
  await runtime.executeTurn("Use an agent to review the module");
  parentTurnDone.resolve();
  await (
    runtime as unknown as { subagentPort?: { waitForIdle?: () => Promise<void> } }
  ).subagentPort?.waitForIdle?.();
  const messages = await sessionStore.messages({ sessionID: sessionId });
  // The test store appends a copy on every save, while the real store overwrites by part id: take the last saved one.
  const agentPart = messages
    .flatMap((message) => message.parts)
    .filter((part) => part.type === "tool" && part.callID === AGENT_CALL_ID)
    .at(-1);
  const spawned = (await eventStore.getEvents(sessionId)).find(
    (event) => event.type === SessionEventType.SubagentSpawned,
  );
  await runtime.close();
  return {
    agentPart: agentPart as
      | { metadata?: Record<string, unknown>; state: { status: string } }
      | undefined,
    outputDirOf: (agentId: string | undefined) => join(outputRootDir, sessionId, agentId ?? ""),
    spawned: spawned?.payload as { agentId?: string; childSessionId?: SessionId } | undefined,
  };
}

const reviewInput = {
  description: "Review module",
  prompt: "Review the module.",
  subagent_type: "general-purpose",
};

describe("Agent tool part subagent facts", () => {
  it.each([
    [
      "a completed sync agent",
      reviewInput,
      async () => ({ finishReason: "stop", text: "Findings: module A is fine.", usage }),
      {},
      "completed",
      false,
    ],
    [
      "a sync agent that failed after its child session was ready",
      reviewInput,
      async () => {
        throw new Error("Provider rate limited the request (HTTP 429)");
      },
      {},
      "error",
      false,
    ],
    [
      "a background agent launch",
      { ...reviewInput, run_in_background: true },
      async () => ({ finishReason: "stop", text: "Background findings.", usage }),
      {},
      "completed",
      true,
    ],
    [
      "a foreground agent moved to the background",
      reviewInput,
      async (parentTurnDone: Promise<void>) => {
        // The child does not return before the parent turn ends: the foreground wait is certain to be interrupted first by the automatic move to the background.
        await parentTurnDone;
        return { finishReason: "stop", text: "Findings after moving.", usage };
      },
      { autoBackgroundMs: 1 },
      "completed",
      true,
    ],
  ] as const)(
    "stores the facts on %s",
    async (_name, input, child, subagents, partStatus, background) => {
      const { agentPart, outputDirOf, spawned } = await runParentAgentCall(input, child, subagents);

      expect(agentPart?.state.status).toBe(partStatus);
      expect(spawned?.agentId).toMatch(/^agent_/);
      // The same value as SubagentSpawned: both identities come from the same moment the child session becomes ready. Both synchronous and background record the output file the runner
      // fixed for this run (metadata.json is in the same directory), and a cold resume finds it by that and does not derive it from the current storage configuration.
      expect(agentPart?.metadata).toMatchObject({
        agentId: spawned?.agentId,
        childSessionId: spawned?.childSessionId,
        outputFile: join(outputDirOf(spawned?.agentId), "output.txt"),
      });
      expect(spawned?.childSessionId).toBe(createSessionId(`subagent_${spawned?.agentId}`));
      if (background) {
        expect(agentPart?.metadata).toMatchObject({ background: true });
      } else {
        expect(agentPart?.metadata).not.toHaveProperty("background");
      }
    },
  );

  it("stores no facts when the agent fails before a child session exists", async () => {
    const { agentPart, spawned } = await runParentAgentCall(
      { ...reviewInput, subagent_type: "missing-agent-type" },
      async () => {
        throw new Error("a child must not start");
      },
    );

    expect(agentPart?.state.status).toBe("error");
    expect(spawned).toBeUndefined();
    expect(agentPart?.metadata).not.toHaveProperty("agentId");
    expect(agentPart?.metadata).not.toHaveProperty("childSessionId");
    expect(agentPart?.metadata).not.toHaveProperty("outputFile");
  });
});
