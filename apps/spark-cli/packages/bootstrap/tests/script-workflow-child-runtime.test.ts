import * as executionAdapters from "@spark/adapters/exec";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNodeFileSystemAdapter } from "@spark/adapters/fs";
import { createInMemorySessionEventStore, createSqliteSessionStore } from "@spark/adapters/storage";
import { type AgentRuntime, PermissionService, defaultPermissionConfig } from "@spark/core";
import { createModelTelemetry } from "@spark/telemetry";
import {
  createRootTraceContext,
  createSessionId,
  createToolCallId,
  createTraceId,
  CREATE_WORKFLOW_TOOL_NAME,
  ESCALATE_TOOL_NAME,
  EVAL_WORKFLOW_SNIPPET_TOOL_NAME,
  LIST_SAVED_WORKFLOWS_TOOL_NAME,
  LIST_WORKFLOW_RUNS_TOOL_NAME,
  type McpConnectionSnapshot,
  type McpServerToolSnapshot,
  type Model,
  type ModelResult,
  type ModelSelection,
  type PermissionBrokerRequest,
  SessionEventType,
  SUBMIT_RESULT_TOOL_NAME,
  type SessionEvent,
  type SessionEventStorePort,
  type SessionStorePort,
  type SkillRoot,
  type WorkflowEscalatePort,
  type WorkflowSubmitPort,
} from "@spark/contracts";
import {
  createScriptWorkflowAgentRuntime,
  createWorkflowChildSkillPort,
  type ScriptWorkflowAgentRuntimeDeps,
} from "../src/app/script-workflow-child-runtime.js";
import { createProtocolBrowserControlBroker } from "../src/zcode-protocol/browser-control-broker.js";
import type { ZCodeProtocolAgentServerContext } from "../src/zcode-protocol/server-types.js";
import {
  parseWorkflowSubagentPermissionMode,
  workflowActorInteractionDescription,
  workflowActorPermissionPolicy,
  type WorkflowSubagentPermissionMode,
} from "../src/app/workflow-actor-permission.js";
import { workflowActorToolPolicy } from "../src/app/workflow-actor-tools.js";
import {
  createTestAgentRuntime,
  createTestModelFactory,
  createTestModelFactoryFromAdapter,
} from "./helpers/test-agent-runtime.js";

/**
 * The live channel of the actor transcript (same as the subagent one). Three things pinned:
 * a shared event store, a construction-time sink seeing everything from seq 1, events exactly one copy in the shared store.
 */
describe("script workflow child runtime — actor transcript 直播通道", () => {
  const parentSessionId = createSessionId("dwf-parent");
  const actorSessionId = createSessionId("dwf-actor-a-1");

  let tempRoot: string;
  let parentStore: SessionEventStorePort;
  let sessionStore: SessionStorePort;
  let parentRuntime: AgentRuntime;
  let forwarded: SessionEvent[];

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "zcode-actor-transcript-"));
    parentStore = createInMemorySessionEventStore();
    sessionStore = await createSqliteSessionStore({ dbPath: ":memory:" });
    forwarded = [];
    parentRuntime = createTestAgentRuntime(
      parentSessionId,
      { workingDirectory: tempRoot },
      {
        eventStore: parentStore,
        fileSystemPort: createNodeFileSystemAdapter(),
        modelFactory: scriptedModelFactory,
      },
    );
    // What the protocol server listens on is the parent record own runtime subscription (server-operations.ts
    // `record.unsubscribe = app.runtime.subscribeEvents(...)`), where the detached child sessionId
    // gets routed into a live topic. The test therefore breaks on that same face, not on any injected bypass.
    parentRuntime.subscribeEvents({
      onSessionEvent: (event) => {
        forwarded.push(event);
      },
    });
  });

  afterEach(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  // The parent session model factory: in production child and main turn share the one create-app built (see
  // deps.modelFactory of script-workflow-child-runtime.ts).
  const scriptedModelFactory = createTestModelFactoryFromAdapter({
    async generateText() {
      return {
        finishReason: "stop",
        providerMetadata: undefined,
        text: "actor done",
        usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
      } as unknown as ModelResult;
    },
  });

  function makeDeps(): ScriptWorkflowAgentRuntimeDeps {
    return {
      agentTelemetry: createModelTelemetry().agentExecution,
      appOptions: { env: process.env },
      appVersion: "0.0.0-test",
      configResult: {
        config: {
          features: { skill: false },
          modelStream: { idleTimeoutMs: 0 },
          network: {},
          skillOverrides: {},
          skills: { enabled: false, roots: [] },
        },
      },
      fileSystemPort: createNodeFileSystemAdapter(),
      imageProcessorPort: {},
      logger: undefined,
      modelFactory: scriptedModelFactory,
      permissionService: new PermissionService(defaultPermissionConfig),
      runtime: parentRuntime,
      runtimeConfig: { workingDirectory: tempRoot },
      sessionId: parentSessionId,
      sessionStore,
      storageRoot: tempRoot,
      workingDirectory: tempRoot,
    } as unknown as ScriptWorkflowAgentRuntimeDeps;
  }

  async function makeActorRuntime(): Promise<AgentRuntime> {
    return createScriptWorkflowAgentRuntime({
      childSessionId: actorSessionId,
      deps: makeDeps(),
      request: { opts: {} } as never,
      traceContext: createRootTraceContext({ sessionId: parentSessionId }),
    });
  }

  it("borrows the parent's current MCP directory without reconciling or closing its connections", async () => {
    const startup = Promise.withResolvers<McpConnectionSnapshot>();
    const connect = vi.fn(() => startup.promise);
    const close = vi.fn(async () => {});
    const live: Record<string, McpServerToolSnapshot> = {
      current: {
        status: { status: "connected", transport: "stdio", toolCount: 1, updatedAt: "now" },
        toolsVersion: "1",
        tools: [{ serverName: "current", toolName: "ping", inputSchema: { type: "object" } }],
      },
    };
    const port = {
      connectConfiguredServers: connect,
      close,
      getToolSnapshot: () => live,
      connectServer: vi.fn(),
      disconnectServer: vi.fn(),
      status: async () => ({}),
      listTools: async () => [],
      callTool: vi.fn(),
    };
    parentRuntime = createTestAgentRuntime(
      parentSessionId,
      {
        workingDirectory: tempRoot,
        mcp: { enabled: true, servers: { current: { type: "stdio", command: "current" } } },
      },
      { eventStore: parentStore, modelFactory: scriptedModelFactory, mcpPort: port },
    );
    const deps = makeDeps();
    deps.runtimeConfig.mcp = {
      enabled: true,
      servers: { stale: { type: "stdio", command: "old" } },
    };
    // The parent startup never completes: a child without scope does not wait for the whole startup; it borrows the currently connected directory directly.
    const actor = await createScriptWorkflowAgentRuntime({
      childSessionId: actorSessionId,
      deps,
      request: { opts: {} } as never,
      traceContext: createRootTraceContext({ sessionId: parentSessionId }),
    });
    try {
      await actor.executeTurn("go");
      expect(connect).toHaveBeenCalledTimes(1);
      expect(actor.getToolRegistry().has("mcp__current__ping")).toBe(true);
      expect(actor.getToolRegistry().has("mcp__stale__ping")).toBe(false);
    } finally {
      actor.beginShutdown();
      parentRuntime.beginShutdown();
      startup.resolve({ statuses: {}, tools: [] });
    }
    expect(close).not.toHaveBeenCalled();
  });

  it("actor runtime 与父 runtime 共享 event store", async () => {
    const execution = vi.spyOn(executionAdapters, "createNodeExecutionAdapter");
    const actorRuntime = await makeActorRuntime();
    expect(execution).toHaveBeenCalledWith(
      expect.objectContaining({
        bashOutputTempDir: tmpdir(),
        outputRootDir: join(tempRoot, "cli", "exec"),
      }),
    );
    execution.mockRestore();
    expect(actorRuntime.getSessionEventStore()).toBe(parentStore);

    await actorRuntime.ensureSessionPersistedForExternalActivity("workflow actor a#1@1");
    await actorRuntime.executeTurn("go");

    // What v4 loadPersistedEvents reads is record.eventStore, fetched by actorSessionId;
    // with a privately built in-memory store it is always empty here, and the transcript stays blank forever.
    const stored = await parentStore.getEvents(actorSessionId);
    expect(stored.length).toBeGreaterThan(1);
    // The session row also lands on the shared sessionStore (the premise of v4 cold hydration).
    expect(await sessionStore.getSession(actorSessionId)).toBeDefined();
  });

  it("转发流从 sequenceNumber 1（SessionTitleUpdated）起，保留 actor 的 sessionId", async () => {
    const actorRuntime = await makeActorRuntime();

    await actorRuntime.ensureSessionPersistedForExternalActivity("workflow actor a#1@1");
    await actorRuntime.executeTurn("go");

    expect(forwarded.length).toBeGreaterThan(1);
    // The sink mounts at construction, so the seq 1 title event is in the stream too. The old subscription mounting after persist could only start from
    // seq 2, and the v4 gateway drains only continuous seqs - it would wait forever for a seq 1 that never comes again.
    expect(forwarded[0]!.type).toBe(SessionEventType.SessionTitleUpdated);
    expect(forwarded[0]!.sequenceNumber).toBe(1);
    expect(forwarded.every((event) => event.sessionId === actorSessionId)).toBe(true);
    expect(forwarded.map((event) => event.sequenceNumber)).toEqual(
      forwarded.map((_event, index) => index + 1),
    );
  });

  it("恰好一次：每条 actor 事件在共享 store 里只有一份，父会话不被污染", async () => {
    const actorRuntime = await makeActorRuntime();

    await actorRuntime.ensureSessionPersistedForExternalActivity("workflow actor a#1@1");
    await actorRuntime.executeTurn("go");

    const stored = await parentStore.getEvents(actorSessionId);
    expect(stored.length).toBeGreaterThan(1);
    const idCounts = new Map<string, number>();
    for (const event of stored) idCounts.set(event.id, (idCounts.get(event.id) ?? 0) + 1);
    expect([...idCounts.values()].filter((count) => count !== 1)).toEqual([]);

    // Forwarding is "notify only, no append": forwarded count matches persisted count, no second write.
    expect(forwarded.map((event) => event.id)).toEqual(stored.map((event) => event.id));
    // The parent session itself has not one event: actor bodies must not land on the parent timeline.
    expect(await parentStore.getEvents(parentSessionId)).toEqual([]);
  });

  /**
   * The two control ports of the actor session -> two control tools (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md).
   *
   * This line is the **entire lifeline** of escalate: the port flows from the run service through create-app createActorRuntime
   * to here, and core registers the tools gated on "the port is present". Breaking at the registry rather than at argument passthrough, because
   * if any link in the middle went missing (unwired, name misspelled, gate criterion inverted), the passthrough assertions would still pass green while the actor help channel
   * is already gone - hitting a broken gate, it could only grind on or speculatively bypass.
   */
  describe("script workflow child runtime — actor 的控制工具面", () => {
    const submitPort: WorkflowSubmitPort = { respond: async () => ({ accept: true }) };
    const escalatePort: WorkflowEscalatePort = {
      escalate: async () => ({ kind: "answered", answer: "ok", qid: "dwfq-x-1" }),
    };

    function actorRuntimeWith(ports: {
      workflowSubmitPort?: WorkflowSubmitPort;
      workflowEscalatePort?: WorkflowEscalatePort;
    }): Promise<AgentRuntime> {
      return createScriptWorkflowAgentRuntime({
        childSessionId: createSessionId("dwf-actor-tools"),
        deps: makeDeps(),
        request: { opts: {} } as never,
        traceContext: createRootTraceContext({ sessionId: parentSessionId }),
        ...ports,
      });
    }

    it("注入 escalatePort 即为该会话注册 escalate", async () => {
      const registry = (
        await actorRuntimeWith({
          workflowSubmitPort: submitPort,
          workflowEscalatePort: escalatePort,
        })
      ).getToolRegistry();
      expect(registry.has(ESCALATE_TOOL_NAME)).toBe(true);
      expect(registry.has(SUBMIT_RESULT_TOOL_NAME)).toBe(true);
    });

    it("两个端口各自独立成门：只给 submitPort 时 escalate 不注册", async () => {
      const registry = (
        await actorRuntimeWith({ workflowSubmitPort: submitPort })
      ).getToolRegistry();
      expect(registry.has(SUBMIT_RESULT_TOOL_NAME)).toBe(true);
      expect(registry.has(ESCALATE_TOOL_NAME)).toBe(false);
    });

    it("两个端口都缺席时两个工具都不注册（非 actor 会话的形状）", async () => {
      const registry = (await actorRuntimeWith({})).getToolRegistry();
      expect(registry.has(SUBMIT_RESULT_TOOL_NAME)).toBe(false);
      expect(registry.has(ESCALATE_TOOL_NAME)).toBe(false);
    });
  });

  // persona overlays onto the base via configOverrides.workflowActor, and systemPrompt must be absent - even when the parent
  // session carries a custom system prompt (docs/dynamic-workflow/authoring.md "The system prompt").
  describe("script workflow child runtime — persona 走 workflowActor 而非 systemPrompt", () => {
    function configOf(runtime: AgentRuntime): Record<string, unknown> {
      return (runtime as unknown as { config: Record<string, unknown> }).config;
    }

    it("workflowActor 落到 child config，systemPrompt 不被父会话的 custom prompt 污染", async () => {
      const deps = makeDeps();
      const runtime = await createScriptWorkflowAgentRuntime({
        childSessionId: createSessionId("dwf-actor-persona"),
        configOverrides: { workflowActor: { name: "reviewer", persona: "You review." } },
        deps: {
          ...deps,
          runtimeConfig: { ...deps.runtimeConfig, systemPrompt: "parent custom prompt" },
        },
        request: { opts: {} } as never,
        traceContext: createRootTraceContext({ sessionId: parentSessionId }),
      });
      const config = configOf(runtime);
      expect(config.workflowActor).toEqual({ name: "reviewer", persona: "You review." });
      expect(config.systemPrompt).toBeUndefined();
    });

    it("没有 workflowActor 时 systemPrompt 照旧回落到父会话配置", async () => {
      const deps = makeDeps();
      const runtime = await createScriptWorkflowAgentRuntime({
        childSessionId: createSessionId("dwf-actor-legacy"),
        deps: {
          ...deps,
          runtimeConfig: { ...deps.runtimeConfig, systemPrompt: "parent custom prompt" },
        },
        request: { opts: {} } as never,
        traceContext: createRootTraceContext({ sessionId: parentSessionId }),
      });
      expect(configOf(runtime).systemPrompt).toBe("parent custom prompt");
    });
  });

  /**
   * The shape of the dynamic-workflow gray gate on a workflow child (docs/dynamic-workflow/launch.md "Gray release"):
   * there is **no** second verdict here; the child config inherits the parent session conclusion wholesale via `...deps.runtimeConfig`.
   * It is pinned because the construction point spreads instead of enumerating field by field - if someone later switches to enumeration (subagent.ts does enumerate,
   * and missed this field exactly that way), this case goes red.
   *
   * All three values must be broken on: with the parent session open (a run can only start in an open session) the child must get the full toolset;
   * a parent session outside the gray release (TUI / headless) likewise; a child of a closed parent session is also closed, unreachable in production
   * (closed means no CreateWorkflow, no run can start), and breaking on it only proves the inheritance has no directional error.
   */
  describe("script workflow child runtime — 灰度门整体继承父会话", () => {
    function childRuntimeForParent(parentFlag: boolean | undefined): Promise<AgentRuntime> {
      const deps = makeDeps();
      return createScriptWorkflowAgentRuntime({
        childSessionId: createSessionId(`dwf-actor-gray-${String(parentFlag)}`),
        deps: {
          ...deps,
          runtimeConfig: {
            ...deps.runtimeConfig,
            ...(parentFlag === undefined ? {} : { dynamicWorkflowEnabled: parentFlag }),
          },
        },
        request: { opts: {} } as never,
        traceContext: createRootTraceContext({ sessionId: parentSessionId }),
      });
    }

    it.each([
      { parentFlag: true, available: true },
      { parentFlag: undefined, available: true },
      { parentFlag: false, available: false },
    ])("父会话 dynamicWorkflowEnabled=%j", async ({ parentFlag, available }) => {
      const runtime = await childRuntimeForParent(parentFlag);
      expect(
        (runtime as unknown as { config: { dynamicWorkflowEnabled?: boolean } }).config
          .dynamicWorkflowEnabled,
      ).toBe(parentFlag);
      const registry = runtime.getToolRegistry();
      // The probes deliberately use two **read-only** tools: CreateWorkflow / AmendWorkflow / SaveWorkflow /
      // ResumeWorkflowRun / ResolveWorkflowQuestion carry a separate structural ban in workflow_child
      // (WORKFLOW_CHILD_DISALLOWED_TOOLS of tool-allowlist.ts), constantly false under all three values,
      // so probing with them would only write an ever-true fake assertion. ListWorkflowRuns / GetWorkflowRun likewise
      // (since 2026-10-21 the child runtime does not hold the run port and does not register, see RUN_INTROSPECTION_TOOLS), so the probe
      // became ListSavedWorkflows, which goes through no run port.
      expect(registry.has(LIST_SAVED_WORKFLOWS_TOOL_NAME)).toBe(available);
      expect(registry.has(EVAL_WORKFLOW_SNIPPET_TOOL_NAME)).toBe(available);
      // The reverse assertion: the gate touches only the workflow few; the ordinary tool face is present under all three values.
      expect(registry.has("Read")).toBe(true);
      // The structural ban and the gray gate do not interfere: CreateWorkflow is constantly absent in workflow_child.
      expect(registry.has(CREATE_WORKFLOW_TOOL_NAME)).toBe(false);
    });
  });
});

/**
 * The model face of an actor / script workflow child must be **same-source** with the parent session (one model factory).
 *
 * The incident review (2026-09-02 log bundle): a custom provider was first stored as openai-compatible, and both the main turn and actors
 * 404ed; after the user switched to anthropic and pushed the registry, the main turn recovered, but an actor started two minutes later still used the old kind -
 * because the child built its own registry from the config frozen at app creation. After the provider refactor the Registry view is process-level,
 * and Models are built by the factory from the view at creation time (docs/working-memory/provider-refactor/design/registry/runtime.md),
 * so only one thing remains to pin: the child must build Models through the parent-session factory in deps, with the parent session
 * **current** selection as the baseline.
 */
describe("script workflow child runtime — 与父会话共享 model factory", () => {
  const parentSessionId = createSessionId("dwf-parent-model");
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "zcode-actor-model-"));
  });

  afterEach(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  async function baseDeps(parentRuntime: AgentRuntime): Promise<ScriptWorkflowAgentRuntimeDeps> {
    return {
      agentTelemetry: createModelTelemetry().agentExecution,
      appOptions: { env: {} },
      appVersion: "0.0.0-test",
      configResult: {
        config: {
          features: { skill: false },
          modelStream: { idleTimeoutMs: 0 },
          network: {},
          skillOverrides: {},
          skills: { enabled: false, roots: [] },
        },
      },
      fileSystemPort: createNodeFileSystemAdapter(),
      imageProcessorPort: {},
      logger: undefined,
      permissionService: new PermissionService(defaultPermissionConfig),
      runtime: parentRuntime,
      runtimeConfig: { workingDirectory: tempRoot },
      sessionId: parentSessionId,
      sessionStore: await createSqliteSessionStore({ dbPath: ":memory:" }),
      storageRoot: tempRoot,
      workingDirectory: tempRoot,
    } as unknown as ScriptWorkflowAgentRuntimeDeps;
  }

  it("child 用 deps 里父会话的 factory 造 Model，并以父会话当前的选择为基线", async () => {
    const parentModelFactory = vi.fn(
      (target: { selection: ModelSelection }): Model => ({
        providerId: target.selection.providerId as Model["providerId"],
        modelId: target.selection.modelId as Model["modelId"],
        properties: {
          contextWindow: 200_000,
          inputFormat: {
            supportsText: true,
            supportsImage: false,
            supportsVideo: false,
            supportsAudio: false,
            supportsPdf: false,
          },
          outputFormat: { supportsText: true },
          supportsMidConversationSystem: false,
          supportsNativeWebSearch: false,
          supportsJsonSchemaOutput: true,
          supportsToolCall: true,
        } as unknown as Model["properties"],
        optionSpecs: { maxOutputTokens: { max: 4096 } },
        options: { maxOutputTokens: 4096 },
        bind() {
          return this;
        },
        async generateText() {
          return {
            finishReason: "stop",
            providerMetadata: undefined,
            text: "actor done",
            usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
          } as unknown as ModelResult;
        },
        streamText(): never {
          throw new Error("streamText is not part of this fixture");
        },
      }),
    );
    const parentRuntime = createTestAgentRuntime(
      parentSessionId,
      {
        modelSelection: { providerId: "glm", modelId: "GLM-5.3-Highspeed" },
        workingDirectory: tempRoot,
      },
      {
        eventStore: createInMemorySessionEventStore(),
        fileSystemPort: createNodeFileSystemAdapter(),
        modelFactory:
          parentModelFactory as unknown as ScriptWorkflowAgentRuntimeDeps["modelFactory"],
      },
    );
    const deps = await baseDeps(parentRuntime);
    deps.modelFactory =
      parentModelFactory as unknown as ScriptWorkflowAgentRuntimeDeps["modelFactory"];

    const actorRuntime = await createScriptWorkflowAgentRuntime({
      childSessionId: createSessionId("dwf-actor-model-wiring"),
      deps,
      request: { opts: {} } as never,
      traceContext: createRootTraceContext({ sessionId: parentSessionId }),
    });
    expect(actorRuntime.getSessionModelSelection()).toEqual({
      providerId: "glm",
      modelId: "GLM-5.3-Highspeed",
    });
    await actorRuntime.ensureSessionPersistedForExternalActivity("workflow actor a#1@1");
    await actorRuntime.executeTurn("go");

    expect(
      parentModelFactory.mock.calls.some(
        ([target]) =>
          target.selection.providerId === "glm" && target.selection.modelId === "GLM-5.3-Highspeed",
      ),
    ).toBe(true);
  });

  it("request.opts.model 必须带 provider 段：裸模型名不再借父会话的 provider 补全", async () => {
    const parentRuntime = createTestAgentRuntime(
      parentSessionId,
      {
        modelSelection: { providerId: "glm", modelId: "GLM-5.3-Highspeed" },
        workingDirectory: tempRoot,
      },
      {
        eventStore: createInMemorySessionEventStore(),
        fileSystemPort: createNodeFileSystemAdapter(),
      },
    );
    const deps = await baseDeps(parentRuntime);
    deps.modelFactory = createTestModelFactoryFromAdapter({
      async generateText() {
        throw new Error("not called");
      },
    });
    await expect(
      createScriptWorkflowAgentRuntime({
        childSessionId: createSessionId("dwf-actor-model-bare"),
        deps,
        request: { opts: { model: "GLM-5.3-Highspeed" } } as never,
        traceContext: createRootTraceContext({ sessionId: parentSessionId }),
      }),
    ).rejects.toThrow(/provider-qualified/);
  });
});

/**
 * Contract 2 of docs/zcode-protocol-model-backed-control-requests.md "Session routing of reverse requests and the termination guarantee".
 *
 * Bug root cause (2026-09-09): the actor outward interaction port used to be taken directly from `appOptions` / `deps.permissionBroker`,
 * so it asked the desktop with its own `sess_dwf-…`; the desktop `requireSession` threw, the response never went out,
 * and 8 subagents hung dead for 80 minutes before their first model request (only one model.request.started in the logs).
 * Now the port can only be minted by the parent runtime, and the routing identity is always the parent session.
 */
describe("script workflow child runtime — 对外交互端口由父 runtime 铸造", () => {
  const parentSessionId = createSessionId("dwf-parent-routing");
  const actorSessionId = createSessionId("dwf-actor-routing-1");

  let tempRoot: string;
  let parentRuntime: AgentRuntime;
  let refreshes: Array<{ providerId: string; routedSessionId?: string }>;
  let permissionRequests: Array<{ sessionId: string; origin?: unknown }>;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "zcode-actor-routing-"));
    refreshes = [];
    permissionRequests = [];
    parentRuntime = createTestAgentRuntime(parentSessionId, { workingDirectory: tempRoot }, {
      eventStore: createInMemorySessionEventStore(),
      fileSystemPort: createNodeFileSystemAdapter(),
      // The main runtime port: each call reports its own sessionId; the child gets an instance derived by the parent runtime,
      // the derivation layer rewriting the sessionId to the parent session (core child-client-ports.ts).
      providerRuntimeHeadersPort: {
        shouldRefreshBeforeModelRequest: () => true,
        async refreshBeforeModelRequest(input) {
          refreshes.push({ providerId: input.providerId, routedSessionId: input.sessionId });
          return { headersApplied: true };
        },
      },
      modelFactory: routingModelFactory,
      permissionBroker: {
        async requestPermission(request) {
          permissionRequests.push({ sessionId: request.sessionId, origin: request.origin });
          return { decision: "allow" };
        },
      },
    } as never);
  });

  afterEach(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  // The real adapter refreshes runtime headers before each attempt goes out; here we do the same, so assertions land on the real chain
  // (runtime deps -> call context -> port).
  const routingModelFactory = createTestModelFactory({
    async generateText(_request, observation) {
      await observation.invocationContext?.refreshRuntimeHeadersBeforeAttempt?.({ attempt: 1 });
      return {
        finishReason: "stop",
        providerMetadata: undefined,
        text: "actor done",
        usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
      } as unknown as ModelResult;
    },
  });

  async function makeActorRuntime(): Promise<AgentRuntime> {
    const deps = {
      agentTelemetry: createModelTelemetry().agentExecution,
      appOptions: { env: process.env },
      appVersion: "0.0.0-test",
      configResult: {
        config: {
          features: { skill: false },
          modelStream: { idleTimeoutMs: 0 },
          network: {},
          skillOverrides: {},
          skills: { enabled: false, roots: [] },
        },
      },
      fileSystemPort: createNodeFileSystemAdapter(),
      imageProcessorPort: {},
      logger: undefined,
      modelFactory: routingModelFactory,
      permissionService: new PermissionService(defaultPermissionConfig),
      runtime: parentRuntime,
      runtimeConfig: { workingDirectory: tempRoot },
      sessionId: parentSessionId,
      sessionStore: await createSqliteSessionStore({ dbPath: ":memory:" }),
      storageRoot: tempRoot,
      workingDirectory: tempRoot,
    } as unknown as ScriptWorkflowAgentRuntimeDeps;
    return createScriptWorkflowAgentRuntime({
      childSessionId: actorSessionId,
      deps,
      request: { opts: { agentType: "reviewer", label: "复核员" }, prompt: "go" } as never,
      traceContext: createRootTraceContext({ sessionId: parentSessionId }),
    });
  }

  it("actor 的 provider runtime headers 刷新以父会话为路由身份", async () => {
    const actorRuntime = await makeActorRuntime();
    await actorRuntime.executeTurn("go");

    expect(refreshes.length).toBeGreaterThan(0);
    // The sessionId in port arguments must be the parent session: the desktop subscribes only to the parent task session; asking with a child session gets no answer.
    expect(refreshes.every((entry) => entry.routedSessionId === parentSessionId)).toBe(true);
  });

  it("父 runtime 铸造的 permission broker 带父会话身份与子代理 origin", async () => {
    // This is exactly the copy createScriptWorkflowAgentRuntime installs into actor deps (see the comment in the implementation:
    // `...deps.runtime.createChildClientPorts(...)`）。
    const ports = parentRuntime.createChildClientPorts({
      agentId: actorSessionId,
      agentType: "reviewer",
      childSessionId: actorSessionId,
      description: "复核员",
    });

    await ports.permissionBroker!.requestPermission({
      requestId: "req-actor",
      sessionId: actorSessionId,
      traceId: createTraceId(),
      toolCallId: createToolCallId(),
      toolName: "Bash",
      input: {},
      mode: "yolo",
      ruleId: "rule",
      reason: "test",
      riskLevel: "low",
      requestedAt: new Date(0),
    } as never);

    expect(permissionRequests).toHaveLength(1);
    // the desktop UI subscribes only to the parent task sessionId; arriving with a child session, nobody can answer).
    expect(permissionRequests[0]!.sessionId).toBe(parentSessionId);
    expect(permissionRequests[0]!.origin).toMatchObject({
      kind: "subagent",
      childSessionId: actorSessionId,
      parentSessionId,
    });
  });
});

/**
 * A workflow subagent runs on the launching session permission mode (docs/dynamic-workflow/launch.md "Permissions inside a
 * run"): when it should ask, it requests the user through the broker derived from the parent runtime, the origin marks this subagent, and it mirrors to the parent session;
 * a guarded dangerous command is user-once, and on refusal the command does not run and the refusal result goes back to the subagent. YOLO asks nothing for ordinary tools.
 * A subagent has no AskUserQuestion: when it needs human judgment it escalates to the main agent.
 */
describe("script workflow child runtime — 子代理经父 broker 请求权限与提问", () => {
  const parentSessionId = createSessionId("dwf-parent-guarded");
  const actorSessionId = createSessionId("dwf-actor-guarded-1");

  let tempRoot: string;
  let parentRuntime: AgentRuntime;
  let requests: PermissionBrokerRequest[];
  let modelRequests: string[];
  let execute: ReturnType<typeof vi.fn>;
  /** The tool call the actor first model request issues; one dangerous Bash by default. */
  let firstToolCall: { id: string; name: string; input: Record<string, unknown> };

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "zcode-actor-guarded-"));
    requests = [];
    modelRequests = [];
    firstToolCall = {
      id: "actor-guarded-rm",
      name: "Bash",
      input: { command: "rm -rf fixture-only" },
    };
    execute = vi.fn(async () => ({
      status: "completed" as const,
      stdout: { text: "executed", bytes: 8, truncated: false },
      stderr: { text: "", bytes: 0, truncated: false },
      exitCode: 0,
      durationMs: 1,
      timedOut: false,
      cancelled: false,
      startedAt: new Date(),
      completedAt: new Date(),
    }));
    parentRuntime = createTestAgentRuntime(
      parentSessionId,
      { workingDirectory: tempRoot, mode: "guarded" },
      {
        eventStore: createInMemorySessionEventStore(),
        fileSystemPort: createNodeFileSystemAdapter(),
        modelFactory: guardedModelFactory,
        permissionBroker: {
          async requestPermission(request: PermissionBrokerRequest) {
            requests.push(request);
            return { decision: "deny", reason: "guarded actor fixture denial" };
          },
        },
      } as never,
    );
  });

  afterEach(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  // The first request issues firstToolCall; the turn ends after the tool result arrives.
  const guardedModelFactory = createTestModelFactoryFromAdapter({
    async generateText(request) {
      modelRequests.push(JSON.stringify(request));
      const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
      if (modelRequests.length === 1) {
        return {
          finishReason: "tool-calls",
          text: "",
          usage,
          toolCalls: [firstToolCall],
        } as unknown as ModelResult;
      }
      return { finishReason: "stop", text: "actor done", usage } as unknown as ModelResult;
    },
  });

  async function makeActorRuntime(
    subagentPermissionMode: WorkflowSubagentPermissionMode | undefined,
  ): Promise<AgentRuntime> {
    const deps = {
      agentTelemetry: createModelTelemetry().agentExecution,
      appOptions: { env: process.env, executionPort: { run: execute } },
      appVersion: "0.0.0-test",
      configResult: {
        config: {
          features: { skill: false },
          modelStream: { idleTimeoutMs: 0 },
          network: {},
          skillOverrides: {},
          skills: { enabled: false, roots: [] },
        },
      },
      fileSystemPort: createNodeFileSystemAdapter(),
      imageProcessorPort: {},
      logger: undefined,
      modelFactory: guardedModelFactory,
      permissionService: new PermissionService(defaultPermissionConfig),
      runtime: parentRuntime,
      runtimeConfig: { workingDirectory: tempRoot, mcp: { enabled: false } },
      sessionId: parentSessionId,
      sessionStore: await createSqliteSessionStore({ dbPath: ":memory:" }),
      storageRoot: tempRoot,
      workingDirectory: tempRoot,
    } as unknown as ScriptWorkflowAgentRuntimeDeps;
    // The same spread set as the create-app actor factory: tool face + permission face + interaction attribution description.
    return createScriptWorkflowAgentRuntime({
      childSessionId: actorSessionId,
      configOverrides: {
        ...workflowActorToolPolicy(),
        ...workflowActorPermissionPolicy(subagentPermissionMode),
      },
      deps,
      interactionDescription: workflowActorInteractionDescription({
        actor: { siteId: "agent#1", ordinal: 0 },
        persona: { name: "reviewer" },
      }),
      request: { opts: {} } as never,
      traceContext: createRootTraceContext({ sessionId: parentSessionId }),
    });
  }

  it("guarded：一次 user-once 请求，父会话路由、子代理 origin；拒绝后不执行且结果回到子代理", async () => {
    const actorRuntime = await makeActorRuntime("guarded");
    expect(actorRuntime.getMode()).toBe("guarded");
    await actorRuntime.executeTurn("go");

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      approvalMode: "user-once",
      sessionId: parentSessionId,
      toolName: "Bash",
      origin: {
        kind: "subagent",
        agentId: actorSessionId,
        childSessionId: actorSessionId,
        description: "reviewer (agent#1@0)",
        parentSessionId,
      },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(modelRequests.some((request) => request.includes("guarded actor fixture denial"))).toBe(
      true,
    );
    // The subagent guarded mode does not change the parent session mode.
    expect(parentRuntime.getMode()).toBe("guarded");
  });

  it("交互事件镜像到父会话：父流里看到 PermissionRequested（带 origin）与随后的终态", async () => {
    // Regression (2026-09-23 real machine): the request reached the broker, but the desktop generates the
    // confirmation window only from the **parent session** live projection; the actor PermissionRequested landed only on the child session, so no window appeared and the subagent waited forever.
    const parentEvents: SessionEvent[] = [];
    parentRuntime.subscribeEvents({
      onSessionEvent: (event) => {
        if (event.sessionId === parentSessionId) parentEvents.push(event);
      },
    });
    const actorRuntime = await makeActorRuntime("guarded");
    await actorRuntime.executeTurn("go");

    const requested = parentEvents.filter(
      (event) => event.type === SessionEventType.PermissionRequested,
    );
    expect(requested).toHaveLength(1);
    const payload = requested[0]!.payload as Record<string, unknown>;
    expect(payload).toMatchObject({
      requestId: requests[0]!.requestId,
      toolName: "Bash",
      approvalMode: "user-once",
      childSessionId: actorSessionId,
      origin: {
        kind: "subagent",
        childSessionId: actorSessionId,
        description: "reviewer (agent#1@0)",
        parentSessionId,
      },
    });
    // Terminal states must mirror too, otherwise the pending interaction in the parent projection never disappears.
    const settled = parentEvents.filter(
      (event) =>
        event.type === SessionEventType.PermissionResolved ||
        event.type === SessionEventType.PermissionDenied,
    );
    expect(settled.length).toBeGreaterThan(0);
    expect(
      settled.every(
        (event) => (event.payload as { toolCallId?: unknown }).toolCallId === payload.toolCallId,
      ),
    ).toBe(true);
    // Only interactions mirror: actor tool events do not enter the parent session timeline.
    expect(
      parentEvents.some(
        (event) =>
          event.type === SessionEventType.ToolCallStarted ||
          event.type === SessionEventType.ToolCallResult,
      ),
    ).toBe(false);
  });

  it("停止 run（actor turn 被 abort）撤销挂起的请求：broker 收到 abort，命令不执行", async () => {
    const aborted = Promise.withResolvers<void>();
    const registered = Promise.withResolvers<void>();
    // Swap in a broker that never answers and only responds to abort: representing the one confirmation window the user has not seen yet.
    parentRuntime = createTestAgentRuntime(
      parentSessionId,
      { workingDirectory: tempRoot, mode: "guarded" },
      {
        eventStore: createInMemorySessionEventStore(),
        fileSystemPort: createNodeFileSystemAdapter(),
        modelFactory: guardedModelFactory,
        permissionBroker: {
          requestPermission(request: PermissionBrokerRequest, options?: { signal?: AbortSignal }) {
            requests.push(request);
            registered.resolve();
            return new Promise((_resolve, reject) => {
              options?.signal?.addEventListener(
                "abort",
                () => {
                  aborted.resolve();
                  reject(new Error("aborted"));
                },
                { once: true },
              );
            });
          },
        },
      } as never,
    );
    const actorRuntime = await makeActorRuntime("guarded");
    const controller = new AbortController();
    const turn = actorRuntime.executeTurn("go", undefined, { abortSignal: controller.signal });
    await registered.promise;
    controller.abort();
    await aborted.promise;
    await turn.catch(() => undefined);

    expect(requests).toHaveLength(1);
    expect(execute).not.toHaveBeenCalled();
  });

  it("键缺席的 run（decision 42）：退到最严的 build——子代理的普通 Bash 也要问，未批准不执行", async () => {
    const actorRuntime = await makeActorRuntime(undefined);
    expect(actorRuntime.getMode()).toBe("build");
    await actorRuntime.executeTurn("go");

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ sessionId: parentSessionId, toolName: "Bash" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("build run：子代理的普通 Bash 也经父会话请求（非 user-once），并镜像到父会话", async () => {
    const parentEvents: SessionEvent[] = [];
    parentRuntime.subscribeEvents({
      onSessionEvent: (event) => {
        if (event.sessionId === parentSessionId) parentEvents.push(event);
      },
    });
    const actorRuntime = await makeActorRuntime("build");
    expect(actorRuntime.getMode()).toBe("build");
    await actorRuntime.executeTurn("go");

    expect(requests).toHaveLength(1);
    expect(requests[0]!.approvalMode).not.toBe("user-once");
    expect(requests[0]).toMatchObject({
      sessionId: parentSessionId,
      toolName: "Bash",
      origin: { kind: "subagent", description: "reviewer (agent#1@0)" },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(parentEvents.some((event) => event.type === SessionEventType.PermissionRequested)).toBe(
      true,
    );
  });

  it("AskUserQuestion：子代理的工具面里没有它，调用不会向用户提问，父流里也没有 PermissionRequested", async () => {
    firstToolCall = {
      id: "actor-question",
      name: "AskUserQuestion",
      input: {
        questions: [
          {
            question: "Which file should I review first?",
            header: "Order",
            multiSelect: false,
            options: [
              { label: "a.ts", description: "The entry point" },
              { label: "b.ts", description: "The helper" },
            ],
          },
        ],
      },
    };
    const parentEvents: SessionEvent[] = [];
    parentRuntime.subscribeEvents({
      onSessionEvent: (event) => {
        if (event.sessionId === parentSessionId) parentEvents.push(event);
      },
    });
    // In build mode every ordinary tool asks; even so, AskUserQuestion cannot reach the user.
    const actorRuntime = await makeActorRuntime("build");
    await actorRuntime.executeTurn("go");

    expect(requests).toHaveLength(0);
    expect(
      parentEvents.filter((event) => event.type === SessionEventType.PermissionRequested),
    ).toHaveLength(0);
    // The tool call is handed back to the subagent as an unavailable tool, and the turn ends as usual (the second model request carries this error result).
    expect(modelRequests).toHaveLength(2);
    expect(modelRequests[1]).toContain("actor-question");
  });
});

describe("workflow actor permission — run 记下的模式读回", () => {
  it("认识的模式原样读回；缺席、未知值与 plan 读成缺席（= 最严的 build，decision 42）", () => {
    for (const mode of ["build", "edit", "yolo", "guarded", "auto"] as const) {
      expect(parseWorkflowSubagentPermissionMode(mode)).toBe(mode);
      expect(workflowActorPermissionPolicy(mode)).toEqual({ mode });
    }
    for (const raw of [undefined, "plan", "full-auto-2027", 42]) {
      expect(parseWorkflowSubagentPermissionMode(raw)).toBeUndefined();
    }
    // decision 42: no record does not mean no risk - absent always falls back to the strictest build, never a silent YOLO.
    expect(workflowActorPermissionPolicy(undefined)).toEqual({ mode: "build" });
  });
});

/**
 * The Browser Use of dynamic-workflow subagents (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md
 * 「Subagent sessions」）。
 *
 * Bug root cause (2026-09-30): the actor `mcp__node_repl__js` reached the protocol broker with its own `sess_dwf-…`,
 * `requireSession` honors only client sessions, and every `agent.browsers.*` failed with `Session is not active`; the actor
 * runtime had no browser port either, so turn end / shutdown never notified the desktop. Now child ports derive from parent ports: tab ownership is the
 * actor own sessionId, workspace / clientMode come from the parent session, and shutdown closeTabs plus de-registers.
 */
describe("script workflow child runtime — 子代理的 Browser Use", () => {
  const parentSessionId = createSessionId("dwf-parent-browser");
  const actorSessionId = createSessionId("dwf-dwfrun-b-actor_1_1");

  let tempRoot: string;
  let parentRuntime: AgentRuntime;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "zcode-actor-browser-"));
    parentRuntime = createTestAgentRuntime(
      parentSessionId,
      { workingDirectory: tempRoot },
      {
        eventStore: createInMemorySessionEventStore(),
        fileSystemPort: createNodeFileSystemAdapter(),
        modelFactory: browserModelFactory,
      },
    );
  });

  afterEach(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  const browserModelFactory = createTestModelFactoryFromAdapter({
    async generateText() {
      return {
        finishReason: "stop",
        providerMetadata: undefined,
        text: "actor done",
        usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 },
      } as unknown as ModelResult;
    },
  });

  /** The protocol server context: registers only the parent session (the only session the client knows). */
  function makeProtocolContext(requestClient: ReturnType<typeof vi.fn>) {
    return {
      requestClient,
      sessions: new Map([
        [
          parentSessionId,
          {
            deliveryKind: "desktop-continuous",
            workspace: { workspaceKey: "/repo", workspacePath: "/repo" },
          },
        ],
      ]),
    } as unknown as ZCodeProtocolAgentServerContext;
  }

  async function makeActorRuntime(
    browserControlPort: Parameters<
      typeof createScriptWorkflowAgentRuntime
    >[0]["browserControlPort"],
  ): Promise<AgentRuntime> {
    const deps = {
      agentTelemetry: createModelTelemetry().agentExecution,
      appOptions: { env: process.env },
      appVersion: "0.0.0-test",
      configResult: {
        config: {
          features: { skill: false },
          modelStream: { idleTimeoutMs: 0 },
          network: {},
          skillOverrides: {},
          skills: { enabled: false, roots: [] },
        },
      },
      fileSystemPort: createNodeFileSystemAdapter(),
      imageProcessorPort: {},
      logger: undefined,
      modelFactory: browserModelFactory,
      permissionService: new PermissionService(defaultPermissionConfig),
      pluginSkillRoots: [],
      runtime: parentRuntime,
      runtimeConfig: {
        workingDirectory: tempRoot,
        runtimeFeatures: { browserUse: true },
      },
      sessionId: parentSessionId,
      sessionStore: await createSqliteSessionStore({ dbPath: ":memory:" }),
      storageRoot: tempRoot,
      workingDirectory: tempRoot,
    } as unknown as ScriptWorkflowAgentRuntimeDeps;
    return createScriptWorkflowAgentRuntime({
      childSessionId: actorSessionId,
      deps,
      request: { opts: {} } as never,
      traceContext: createRootTraceContext({ sessionId: parentSessionId }),
      ...(browserControlPort === undefined ? {} : { browserControlPort }),
    });
  }

  function sentCommands(requestClient: ReturnType<typeof vi.fn>) {
    return requestClient.mock.calls.map((call) => {
      const params = call[1] as {
        command?: Record<string, unknown>;
        sessionId: string;
        workspaceKey: string;
      };
      return {
        command: params.command,
        sessionId: params.sessionId,
        workspaceKey: params.workspaceKey,
      };
    });
  }

  it("actor 经 node_repl 的浏览器请求用自己的 sessionId，workspace 取父会话；turn end 与关闭都到达桌面", async () => {
    const requestClient = vi.fn(async () => ({ ok: true, elapsedMs: 0 }));
    const context = makeProtocolContext(requestClient);
    // In production there are two instances: the app runtime port (the parent port passed to the factory) and the one the process-level node_repl broker uses.
    const appPort = createProtocolBrowserControlBroker(context);
    const nodeReplPort = createProtocolBrowserControlBroker(context);
    const actorRuntime = await makeActorRuntime(appPort);

    // The actor `mcp__node_repl__js` ends up calling the process-level instance with the actor session_id.
    await expect(
      nodeReplPort.execute({
        browserId: "iab-1",
        browserGeneration: 7,
        sessionId: actorSessionId,
        command: { method: "newTab" },
      }),
    ).resolves.toMatchObject({ ok: true });
    await actorRuntime.executeTurn("go");
    await actorRuntime.closeBrowserSession();

    expect(sentCommands(requestClient)).toEqual([
      { command: { method: "newTab" }, sessionId: actorSessionId, workspaceKey: "/repo" },
      {
        command: expect.objectContaining({ method: "turnEnded" }),
        sessionId: actorSessionId,
        workspaceKey: "/repo",
      },
      {
        command: { method: "closeSession", closeTabs: true },
        sessionId: actorSessionId,
        workspaceKey: "/repo",
      },
    ]);
    // Closing de-registers: afterwards the same id is refused like an unregistered session.
    await expect(nodeReplPort.list({ sessionId: actorSessionId })).rejects.toThrow(
      `Session is not active: ${actorSessionId}`,
    );
  });

  it("不传父端口（legacy Workflow child）：actor 没有 Browser 登记，关闭不发任何浏览器请求", async () => {
    const requestClient = vi.fn(async () => ({ ok: true, elapsedMs: 0 }));
    const nodeReplPort = createProtocolBrowserControlBroker(makeProtocolContext(requestClient));
    const actorRuntime = await makeActorRuntime(undefined);

    await expect(nodeReplPort.list({ sessionId: actorSessionId })).rejects.toThrow(
      `Session is not active: ${actorSessionId}`,
    );
    await actorRuntime.executeTurn("go");
    await actorRuntime.closeBrowserSession();
    expect(requestClient).not.toHaveBeenCalled();
  });

  it("端口没有 forChildSession（CLI headless CDP）：actor 直接用父端口，关闭时关自己的 session", async () => {
    const closed: string[] = [];
    const port = {
      list: vi.fn(async () => []),
      execute: vi.fn(async () => ({ ok: true, elapsedMs: 0 })),
      closeSession: vi.fn(async (input: { sessionId: string }) => {
        closed.push(input.sessionId);
      }),
    };
    const actorRuntime = await makeActorRuntime(port);
    await actorRuntime.closeBrowserSession();
    expect(closed).toEqual([actorSessionId]);
  });
});

describe("script workflow child runtime — 子代理的技能清单", () => {
  const PACKAGES_ROOT = fileURLToPath(new URL("../../", import.meta.url));
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "zcode-actor-skills-"));
  });

  afterEach(async () => {
    await rm(tempRoot, { force: true, recursive: true });
  });

  function skillDeps(input: { pluginSkillRoots: SkillRoot[] }) {
    return {
      appOptions: { env: process.env },
      configResult: {
        config: {
          features: { skill: true },
          skillOverrides: {},
          skills: { enabled: true, roots: [join(tempRoot, "configured")] },
        },
      },
      pluginSkillRoots: input.pluginSkillRoots,
    } as unknown as ScriptWorkflowAgentRuntimeDeps;
  }

  // Bug root cause (2026-09-30): when the child built its own skill adapter, it carried only the user-config roots, and the plugin skill roots
  // (browser-use control-browser and friends), added to the main session copy later, drifted away on the child side.
  it("插件技能根与用户配置根都在：actor 看得见 browser-use 的 control-browser", async () => {
    await mkdir(join(tempRoot, "configured", "house-style"), { recursive: true });
    await writeFile(
      join(tempRoot, "configured", "house-style", "SKILL.md"),
      "---\nname: house-style\ndescription: House style.\n---\n\nBody.\n",
    );
    const port = createWorkflowChildSkillPort(
      skillDeps({
        pluginSkillRoots: [
          {
            path: join(PACKAGES_ROOT, "browser-use-plugin", "skills"),
            priority: 1_000,
            scope: "system",
            source: "plugin",
            pluginId: "browser-use@zcode-plugins-official",
          },
        ],
      }),
    );

    const outcome = await port!.discoverSkills({ workingDirectory: tempRoot });
    const names = outcome.skills.map((skill) => skill.name);
    expect(names).toEqual(expect.arrayContaining(["control-browser", "house-style"]));
    // The bundled dynamic-workflows skill is not given to subagents: it cannot start workflows.
    expect(names).not.toContain("dynamic-workflows");
  });

  it("技能总开关关闭时没有 skill 端口", () => {
    const deps = skillDeps({ pluginSkillRoots: [] });
    (deps.configResult.config.features as { skill: boolean }).skill = false;
    expect(createWorkflowChildSkillPort(deps)).toBeUndefined();
  });
});
