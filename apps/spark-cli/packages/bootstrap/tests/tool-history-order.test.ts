import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSqliteSessionStore } from "@spark/adapters/storage";
import {
  InMemorySessionEventStore,
  createRootTraceContext,
  createSessionId,
  type ModelRequest,
  type ToolPart,
} from "@spark/contracts";
import { AgentRuntime, createToolRegistry } from "@spark/core";
import { createTestModelFactory } from "../../core/tests/test-runtime-model.js";

const scenarios = [
  "success",
  "tool-error",
  "stream-failure",
  "slow-pending",
  "failed-pending",
  "stop",
] as const;

// The arrival order of tool_calls in the stream: write, native (provider-executed), read, sharing one block ordinal counter.
const BLOCK_INDEX: Record<string, number> = { write: 0, native: 1, read: 2 };

describe("tool order through runtime and SQLite", () => {
  it.each(scenarios)(
    "preserves history and streaming behavior: %s",
    async (scenario) => {
      const root = await mkdtemp(join(tmpdir(), "zcode-tool-order-"));
      const dbPath = join(root, "session.sqlite");
      const sessionId = createSessionId("tool-order");
      // Merge adaptation: the SQLite store now opens asynchronously; wait for initialization before injecting the persistence failure.
      let store = await createSqliteSessionStore({ dbPath });
      const writes: ToolPart[] = [];
      const writeStatuses = (callID: string) =>
        writes.filter((part) => part.callID === callID).map((part) => part.state.status);
      const pendingStarted = Promise.withResolvers<void>();
      const pendingRelease = Promise.withResolvers<void>();
      const readStarted = Promise.withResolvers<void>();
      const executionOrder: string[] = [];
      const requests: ModelRequest[] = [];
      let pendingAttempts = 0;
      let firstStreamFinished = false;
      let readStartedBeforeFinish = false;
      let laterStreamEventConsumed = false;
      const originalSavePart = store.savePart.bind(store);
      store.savePart = async (part) => {
        if (part.type === "tool") {
          if (
            part.callID === "read" &&
            part.state.status === "pending" &&
            pendingAttempts++ === 0
          ) {
            pendingStarted.resolve();
            if (scenario === "slow-pending" || scenario === "stop") await pendingRelease.promise;
            if (scenario === "failed-pending") throw new Error("injected pending write failure");
          }
          writes.push(structuredClone(part));
        }
        await originalSavePart(part);
      };
      const createRegistry = () => {
        const registry = createToolRegistry();
        for (const name of ["DeferredWrite", "EarlyRead"]) {
          registerFixtureTool(registry, name, name === "EarlyRead", async (_input, context) => {
            executionOrder.push(name);
            if (name === "EarlyRead") {
              readStartedBeforeFinish = !firstStreamFinished;
              readStarted.resolve();
              context.recordReadFileStateMetadata?.({
                content: "EarlyRead result",
                isPartialView: false,
                mtimeMs: 1,
                path: join(root, "early-read.txt"),
                readAtMs: 1,
                revisionId: "rev:early-read",
                schemaVersion: 1,
                sizeBytes: 16,
                tool: "Read",
              });
            }
            if (name === "DeferredWrite" && scenario === "tool-error")
              throw new Error("tool error");
            return `${name} result`;
          });
        }
        return registry;
      };
      const abort = new AbortController();
      const modelFactory = createTestModelFactory({
        async *streamText(request) {
          requests.push(structuredClone(request));
          if (requests.length === 1) {
            yield {
              type: "tool_call",
              toolCall: { id: "write", name: "DeferredWrite", input: {} },
            };
            yield {
              type: "tool_call",
              toolCall: { id: "native", name: "NativeSearch", input: {}, providerExecuted: true },
            };
            yield { type: "tool_call", toolCall: { id: "read", name: "EarlyRead", input: {} } };
            // A repeated declaration takes no second ordinal. Provider-executed calls and local tools share block ordinals
            // (write=0, native=1, read=2, see apps/spark-cli/docs/design/v2/model/assistant-block-order.md).
            yield { type: "tool_call", toolCall: { id: "read", name: "EarlyRead", input: {} } };
            if (scenario === "slow-pending" || scenario === "stop") {
              await pendingStarted.promise;
              yield { type: "text_delta", text: "tail while pending is blocked" };
              laterStreamEventConsumed = true;
              if (scenario === "stop") abort.abort();
              pendingRelease.resolve();
            } else if (scenario !== "failed-pending") {
              await readStarted.promise;
            }
            firstStreamFinished = true;
            if (scenario === "stream-failure") throw new Error("Model request timed out.");
            yield { type: "finish", finishReason: "tool-calls", usage: {} };
            return;
          }
          yield { type: "text_delta", text: "done" };
          yield { type: "finish", finishReason: "stop", usage: {} };
        },
      });
      const createRuntime = () =>
        new AgentRuntime(
          sessionId,
          {
            mode: "yolo",
            modelStreaming: "on",
            workingDirectory: root,
            modelSelection: { providerId: "test", modelId: "tool-order" },
          },
          {
            modelFactory,
            sessionStore: store,
            toolRegistry: createRegistry(),
            eventStore: new InMemorySessionEventStore({ retention: "unbounded" }),
          },
        );
      let runtime = createRuntime();
      try {
        const turn = runtime.executeTurn("declare write then read", [], {
          abortSignal: abort.signal,
        });
        if (scenario === "stop") {
          await expect(turn).rejects.toThrow("Turn was cancelled");
          expect(laterStreamEventConsumed).toBe(true);
          expect(executionOrder).toEqual([]);
          // The original streaming path wrote running first, then the executor checked cancellation; this fix keeps that record set.
          // A server-side call with no result at cancel closes as interrupted, the card written once with an error terminal (anthropic-stream-compat.md
          // "Interrupted closure"); its order against the read write depends on timing, so assert by callID separately.
          expect(writeStatuses("read")).toEqual(["pending", "running"]);
          expect(writeStatuses("native")).toEqual(["error"]);
          expect(writes.every((part) => part.blockIndex === BLOCK_INDEX[part.callID])).toBe(true);
          return;
        }
        await turn;
        expect(requests).toHaveLength(2);
        expect(pendingAttempts).toBe(scenario === "failed-pending" ? 2 : 1);
        const live = toolHistory(requests[1]!);
        expect(live.calls.map((call) => call.id)).toEqual(["write", "read"]);
        // A server-side call with no result replays live as tool_use + an interrupted error result, ordered before the local tool.
        // An attempt voided by a broken-stream retry does not replay the server-side round (anthropic-stream-compat.md "Replay").
        expect(live.results.map((result) => result.toolCallId)).toEqual(
          scenario === "stream-failure" ? ["write", "read"] : ["native", "write", "read"],
        );
        if (scenario !== "stream-failure") {
          expect(live.results[0]).toMatchObject({ toolCallId: "native", isError: true });
        }
        expect(executionOrder.filter((name) => name === "EarlyRead")).toHaveLength(1);
        expect(executionOrder.filter((name) => name === "DeferredWrite")).toHaveLength(
          scenario === "stream-failure" ? 0 : 1,
        );
        if (scenario === "slow-pending") expect(laterStreamEventConsumed).toBe(true);
        if (["success", "tool-error", "stream-failure"].includes(scenario)) {
          expect(readStartedBeforeFinish).toBe(true);
          // read executed early, persisted before the earlier-declared write: the physical order differs from the declaration order, the premise of this case.
          const firstWrite = (callID: string) => writes.findIndex((part) => part.callID === callID);
          expect(firstWrite("read")).toBeLessThan(firstWrite("write"));
          // The read boundary sorts by blockIndex, reading back stream order, not persistence order.
          const parts = (await store.messages({ sessionID: sessionId }))
            .flatMap((message) => message.parts)
            .filter((part) => part.type === "tool");
          expect(parts.map((part) => part.callID)).toEqual(["write", "native", "read"]);
          // The read-state snapshot ordinal is saved into SQLite inside state.metadata with the completed write, still present after readback.
          const read = parts.find((part) => part.callID === "read");
          expect(
            read?.state.status === "completed" ? read.state.metadata?.readFileState : undefined,
          ).toMatchObject({ snapshotIndex: expect.any(Number) });
        }
        expect(writes.length).toBeGreaterThan(0);

        // Cold recovery truly closes and reopens the database, then observes the new ModelFactory request.
        runtime.beginShutdown();
        store.close();
        store = await createSqliteSessionStore({ dbPath });
        runtime = createRuntime();
        await runtime.resumeFromStore();
        await runtime.executeTurn("later user query");
        // Known issue (docs/issues/stream-recovery-provider-round/01-cold-resume-replays-dropped-provider-round.md):
        // broken-stream recovery with a local tool already committed: live carries no server-side round, yet cold recovery replays it. Here the current difference is asserted;
        // after the fix, delete this branch and return to cold recovery equals live.
        const coldExpected =
          scenario === "stream-failure"
            ? {
                ...live,
                results: [
                  expect.objectContaining({ toolCallId: "native", isError: true }),
                  ...live.results,
                ],
              }
            : live;
        expect(toolHistory(requests.at(-1)!)).toEqual(coldExpected);
        const laterUser = (await store.messages({ sessionID: sessionId })).findLast(
          (message) => message.info.role === "user",
        );
        expect(laterUser).toBeDefined();
        await runtime.rewindConversationToMessage({
          events: [],
          targetMessageId: laterUser!.info.id,
          traceContext: createRootTraceContext({ sessionId }),
        });
        await runtime.executeTurn("edited later user query");
        expect(toolHistory(requests.at(-1)!)).toEqual(coldExpected);
        expect(writes.every((part) => part.blockIndex === BLOCK_INDEX[part.callID])).toBe(true);
      } finally {
        pendingRelease.resolve();
        runtime.beginShutdown();
        store.close();
        await rm(root, { recursive: true, force: true });
      }
    },
    15_000,
  );

  it("commits live tool results in blockIndex order when tool_call arrival differs", async () => {
    // openai-compatible emits tool_calls by index at stream end; when the latter call name arrives first, tool_input_start
    // (which allocates blockIndex) and tool_call (arrival order) disagree. live must execute and submit results by blockIndex,
    // same order as cold recovery, otherwise the request bytes differ after a restart.
    const root = await mkdtemp(join(tmpdir(), "zcode-tool-order-arrival-"));
    const dbPath = join(root, "session.sqlite");
    const sessionId = createSessionId("tool-order-arrival");
    let store = await createSqliteSessionStore({ dbPath });
    const requests: ModelRequest[] = [];
    const modelFactory = createTestModelFactory({
      async *streamText(request) {
        requests.push(structuredClone(request));
        if (requests.length === 1) {
          yield { type: "tool_input_start", id: "second", toolName: "ToolB" };
          yield { type: "tool_input_start", id: "first", toolName: "ToolA" };
          yield { type: "tool_call", toolCall: { id: "first", name: "ToolA", input: {} } };
          yield { type: "tool_call", toolCall: { id: "second", name: "ToolB", input: {} } };
          yield { type: "finish", finishReason: "tool-calls", usage: {} };
          return;
        }
        yield { type: "text_delta", text: "done" };
        yield { type: "finish", finishReason: "stop", usage: {} };
      },
    });
    const createRuntime = () => {
      const registry = createToolRegistry();
      for (const name of ["ToolA", "ToolB"]) {
        registerFixtureTool(registry, name, false, async () => `${name} result`);
      }
      return new AgentRuntime(
        sessionId,
        {
          mode: "yolo",
          modelStreaming: "on",
          workingDirectory: root,
          modelSelection: { providerId: "test", modelId: "tool-order" },
        },
        {
          modelFactory,
          sessionStore: store,
          toolRegistry: registry,
          eventStore: new InMemorySessionEventStore({ retention: "unbounded" }),
        },
      );
    };
    let runtime = createRuntime();
    try {
      await runtime.executeTurn("run both tools");
      const live = toolHistory(requests[1]!, ["first", "second"]);
      expect(live.calls.map((call) => call.id)).toEqual(["second", "first"]);
      expect(live.results.map((result) => result.toolCallId)).toEqual(["second", "first"]);

      runtime.beginShutdown();
      store.close();
      store = await createSqliteSessionStore({ dbPath });
      runtime = createRuntime();
      await runtime.resumeFromStore();
      await runtime.executeTurn("later user query");
      expect(toolHistory(requests.at(-1)!, ["first", "second"])).toEqual(live);
    } finally {
      runtime.beginShutdown();
      store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

type ToolRegistry = ReturnType<typeof createToolRegistry>;

function registerFixtureTool(
  registry: ToolRegistry,
  name: string,
  readOnly: boolean,
  handler: Parameters<ToolRegistry["register"]>[0]["handler"],
) {
  const sideEffectScope = readOnly ? "none" : "workspace";
  registry.register({
    capability: "Return a fixed result for tool-history regression",
    inputSchema: {},
    outputSchema: { type: "string" },
    permission: {
      permission: "test",
      reason: "In-process fixture",
      riskLevel: "low",
      sideEffectScope,
      needsApproval: false,
      patternSources: ["none"],
      denyPriority: "beforeAsk",
    },
    resultBudget: { strategy: "inline", maxInlineBytes: 1024, maxModelBytes: 1024 },
    timeout: { kind: "none" },
    cancellation: { supported: true, cleanup: "none", userVisibleMessage: "Cancelled" },
    trace: {
      required: true,
      propagateToAdapters: false,
      recordInput: "none",
      recordOutput: "none",
    },
    metadata: {
      name,
      concurrentSafe: true,
      destructive: false,
      needsApproval: false,
      readOnly,
      riskLevel: "low",
      sideEffectScope,
    },
    handler,
  });
}

function toolHistory(request: ModelRequest, localCallIds: readonly string[] = ["write", "read"]) {
  return {
    calls: request.messages
      .flatMap((message) => message.toolCalls ?? [])
      .filter((call) => localCallIds.includes(call.id)),
    results: request.messages
      .filter((message) => message.role === "tool")
      .map(({ toolCallId, content, isError }) => ({ toolCallId, content, isError })),
  };
}
