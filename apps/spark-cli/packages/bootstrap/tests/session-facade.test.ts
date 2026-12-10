import { deferred } from "./session-facade-fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  DefaultRuntimeConfig,
  createProjectId,
  createSessionId,
  type ModelSelection,
} from "@spark/contracts";
import type { AgentRuntime } from "@spark/core";
import { createSessionFacade } from "../src/app/session-facade.js";

describe("session facade shutdown", () => {
  it("keeps group mode changes in the session rather than the project", async () => {
    const saveProjectPermissionMode = vi.fn();
    const updateSession = vi.fn(async () => undefined);
    const setExecutionState = vi.fn();
    const facade = createSessionFacade({
      configResult: { config: DefaultRuntimeConfig },
      sessionId: "group-session",
      traceContext: { traceId: "group-mode" },
      runtime: { getMode: () => "build", setExecutionState },
      logger: { info: vi.fn(), warn: vi.fn() },
      localSettingStore: { saveProjectPermissionMode },
      sessionStore: {
        getSession: async () => ({ permission: { version: 1, scope: "session", mode: "build" } }),
        updateSession,
      },
    } as never);
    await facade.setMode("yolo");
    expect(saveProjectPermissionMode).not.toHaveBeenCalled();
    expect(updateSession).toHaveBeenCalledWith({
      id: "group-session",
      permission: { version: 1, scope: "session", mode: "yolo" },
    });
    expect(setExecutionState).toHaveBeenCalledWith({ mode: "yolo" }, { traceId: "group-mode" });
  });

  // The shutdown order (rule two of apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Engine ownership"): the dwf shutdown is sandwiched between
  // beginShutdown and resource closing - the former lets terminal notifications brought by settlement be dropped, the latter lets subagents still have
  // execution / MCP / store available and the engine still has the journal to write its own entry.
  it("closes all work owners before releasing shared resources", async () => {
    const drainGate = deferred<void>();
    const calls: string[] = [];
    const closeOwnedWork = vi.fn(async () => {
      calls.push("drain:start");
      await drainGate.promise;
      calls.push("drain");
    });
    const facade = createSessionFacade({
      closeDynamicWorkflowRuns: async () => {
        calls.push("dwf");
      },
      closeScriptWorkflowRuns: async () => {
        calls.push("script");
      },
      configResult: {
        config: DefaultRuntimeConfig,
        configPort: {} as never,
        sources: {} as never,
      },
      getConfiguredMcpServers: () => ({}),
      executionPort: {
        async close() {
          calls.push("execution");
        },
      } as never,
      logger: {} as never,
      loggerFactory: {} as never,
      mcpPort: {
        async close() {
          calls.push("mcp");
        },
      } as never,
      modelAdapter: {} as never,
      modelConfig: undefined,
      ownsExecutionPort: true,
      ownsMcpPort: true,
      ownsSessionStore: true,
      prepareResume: async () => {},
      prepareUserExecutionBoundary: async () => {},
      projectID: createProjectId("session-facade-memory-drain"),
      resolveUiLocale: () => "en-US",
      runtime: {
        beginShutdown: vi.fn(() => {
          calls.push("shutdown");
        }),
        closeBrowserSession: async () => {
          calls.push("browser");
        },
        closeOwnedWork,
        getModelRef: () => ({ providerId: "builtin:zai", modelId: "GLM-5" }),
      } as unknown as AgentRuntime,
      sessionId: createSessionId("session-facade-memory-drain"),
      sessionStore: {
        close() {
          calls.push("store");
        },
      } as never,
      traceContext: {} as never,
      untrustedProjectMcpServers: new Set(),
      workingDirectory: "/workspace",
    });

    const closing = facade.close?.();
    await nextTask();
    expect(calls).toEqual(["shutdown", "drain:start", "dwf", "script"]);

    drainGate.resolve();
    await closing;

    expect(closeOwnedWork).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      "shutdown",
      "drain:start",
      "dwf",
      "script",
      "drain",
      "shutdown",
      "browser",
      "execution",
      "mcp",
      "store",
    ]);
  });

  // A stuck or throwing dwf shutdown must not eat the resource closing: the worst case is one orphan-run row, converged at the next construction,
  // while unclosed resources would leak subprocesses, MCP connections and sqlite handles.
  it("still closes owned resources when closing dynamic workflow runs throws", async () => {
    const calls: string[] = [];
    const warn = vi.fn();
    const facade = createSessionFacade({
      closeDynamicWorkflowRuns: async () => {
        calls.push("dwf");
        throw new Error("engine refused to stop");
      },
      configResult: {
        config: DefaultRuntimeConfig,
        configPort: {} as never,
        sources: {} as never,
      },
      getConfiguredMcpServers: () => ({}),
      executionPort: {
        async close() {
          calls.push("execution");
        },
      } as never,
      logger: { warn } as never,
      loggerFactory: {} as never,
      mcpPort: {
        async close() {
          calls.push("mcp");
        },
      } as never,
      modelAdapter: {} as never,
      modelConfig: undefined,
      ownsExecutionPort: true,
      ownsMcpPort: true,
      ownsSessionStore: true,
      prepareResume: async () => {},
      prepareUserExecutionBoundary: async () => {},
      projectID: createProjectId("session-facade-dwf-close-throws"),
      resolveUiLocale: () => "en-US",
      runtime: {
        beginShutdown: () => {
          calls.push("shutdown");
        },
        closeBrowserSession: async () => {
          calls.push("browser");
        },
        closeOwnedWork: async () => {
          calls.push("drain");
        },
      } as unknown as AgentRuntime,
      sessionId: createSessionId("session-facade-dwf-close-throws"),
      sessionStore: {
        close() {
          calls.push("store");
        },
      } as never,
      traceContext: {} as never,
      untrustedProjectMcpServers: new Set(),
      workingDirectory: "/workspace",
    });

    await expect(facade.close?.()).rejects.toBeInstanceOf(AggregateError);

    expect(calls).toEqual([
      "shutdown",
      "drain",
      "dwf",
      "shutdown",
      "browser",
      "execution",
      "mcp",
      "store",
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("session facade model selection", () => {
  it("reads and updates the session selection without projecting a runtime ModelSelection", async () => {
    let modelSelection: ModelSelection = {
      providerId: "temporary-provider",
      modelId: "temporary-model",
      options: { reasoningLevel: "high" },
    };
    // The Facade completion and query must observe the same View; the old fake had only lookup, missing the formal getView contract.
    const provider = {
      providerId: "temporary-provider",
      config: { label: "Temporary", enabled: true },
      models: [
        {
          modelId: "temporary-model",
          config: {
            optionSpecs: {
              reasoningLevel: { values: ["low", "high"] },
            },
          },
        },
      ],
    };
    const saveSessionEntry = vi.fn(async () => {});
    const markContextCompositionChanged = vi.fn();
    const validateSelection = vi.fn((selection: ModelSelection) =>
      selection.options?.reasoningLevel === "invalid"
        ? {
            ok: false,
            code: "reasoning-level-not-supported",
            ...selection,
            reasoningLevel: "invalid",
          }
        : { ok: true },
    );
    const facade = createSessionFacade({
      configResult: {
        config: DefaultRuntimeConfig,
        configPort: {} as never,
        sources: {} as never,
      },
      getConfiguredMcpServers: () => ({}),
      executionPort: {} as never,
      logger: { info: vi.fn(), warn: vi.fn() } as never,
      loggerFactory: {} as never,
      localSettingStore: {
        getProjectPermissionMode: () => null,
        saveProjectPermissionMode: vi.fn(),
      },
      ownsExecutionPort: false,
      ownsMcpPort: false,
      ownsSessionStore: false,
      prepareResume: async () => {},
      prepareUserExecutionBoundary: async () => {},
      projectID: createProjectId("session-facade-selection"),
      providerRegistry: {
        getProvider: () => provider,
        getModel: () => provider.models[0],
        getView: () => ({ providers: [provider] }),
        validateSelection,
      } as never,
      resolveUiLocale: () => "en-US",
      runtime: {
        getSessionModelSelection: () => modelSelection,
        setSessionModelSelection: (selection: typeof modelSelection) => {
          modelSelection = selection;
        },
        markContextCompositionChanged,
        updateConfig: vi.fn(),
        recordPendingModelChange: vi.fn(),
      } as unknown as AgentRuntime,
      sessionId: createSessionId("session-facade-selection"),
      sessionStore: { saveSessionEntry } as never,
      traceContext: { traceId: "trace-selection" } as never,
      untrustedProjectMcpServers: new Set(),
      workingDirectory: "/workspace",
    });

    expect(facade.getModel()).toBe("temporary-provider/temporary-model");
    expect(facade.getDefaultThoughtLevel()).toBeUndefined();
    expect(facade.getThoughtLevel()).toBe("high");
    expect(facade.listThoughtLevels()).toEqual(["low", "high"]);
    await expect(
      facade.setModel("temporary-provider/temporary-model", { transient: true }),
    ).resolves.not.toHaveProperty("thoughtLevel");
    // A cross-model switch updates only the model identity; Reasoning has no default and must be chosen separately by the user.
    expect(modelSelection).toEqual({
      providerId: "temporary-provider",
      modelId: "temporary-model",
    });
    await expect(facade.setThoughtLevel("low")).resolves.toMatchObject({
      previousThoughtLevel: undefined,
      thoughtLevel: "low",
    });
    expect(modelSelection.options?.reasoningLevel).toBe("low");

    // The Bot /model structured command must apply whole, not converted to a string first and losing the level.
    saveSessionEntry.mockClear();
    const submitted: ModelSelection = {
      providerId: "temporary-provider",
      modelId: "temporary-model",
      options: { reasoningLevel: "high" },
    };
    await facade.setModel(submitted);
    expect(validateSelection).toHaveBeenLastCalledWith(submitted);
    expect(modelSelection).toEqual(submitted);
    expect(saveSessionEntry).toHaveBeenCalledTimes(1);
    expect(saveSessionEntry).toHaveBeenLastCalledWith(expect.objectContaining({ data: submitted }));
    submitted.options!.reasoningLevel = "low";
    expect(modelSelection.options?.reasoningLevel).toBe("high");

    saveSessionEntry.mockClear();
    await expect(
      facade.setModel({ ...submitted, options: { reasoningLevel: "invalid" } }),
    ).rejects.toThrow("not supported");
    expect(modelSelection.options?.reasoningLevel).toBe("high");
    expect(saveSessionEntry).not.toHaveBeenCalled();
    // Every successful model switch invalidates the context composition and notifies; a validation-failed one does not count (context-composition.md section 3.4).
    expect(markContextCompositionChanged).toHaveBeenCalledTimes(2);
  });

  // ZCT-2109847556412547072: the App sets the level before the deferred session first message, and the entry write reports FOREIGN KEY
  // because the session row is not yet created; the first persistence rewrites with the then-current selection, so this timing only logs debug, while an already-persisted session must still warn.
  it.each([
    [false, "debug", "session.model_selection.persist_deferred"],
    [true, "warn", "session.model_selection.persist_failed"],
  ] as const)("sessionPersisted=%s 时选型写入失败记 %s", async (persisted, level, event) => {
    let modelSelection: ModelSelection = {
      providerId: "temporary-provider",
      modelId: "temporary-model",
      options: { reasoningLevel: "high" },
    };
    const provider = {
      providerId: "temporary-provider",
      config: { label: "Temporary", enabled: true },
      models: [
        {
          modelId: "temporary-model",
          config: { optionSpecs: { reasoningLevel: { values: ["low", "high"] } } },
        },
      ],
    };
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const saveSessionEntry = vi.fn(async () => {
      throw new Error("FOREIGN KEY constraint failed");
    });
    const facade = createSessionFacade({
      configResult: { config: DefaultRuntimeConfig, configPort: {} as never, sources: {} as never },
      configuredMcpServers: {},
      executionPort: {} as never,
      logger: logger as never,
      loggerFactory: {} as never,
      localSettingStore: {
        getProjectPermissionMode: () => null,
        saveProjectPermissionMode: vi.fn(),
      },
      ownsExecutionPort: false,
      ownsMcpPort: false,
      ownsSessionStore: false,
      prepareResume: async () => {},
      prepareUserExecutionBoundary: async () => {},
      projectID: createProjectId("session-facade-deferred-selection"),
      providerRegistry: {
        getProvider: () => provider,
        getModel: () => provider.models[0],
        getView: () => ({ providers: [provider] }),
        validateSelection: () => ({ ok: true }),
      } as never,
      resolveUiLocale: () => "en-US",
      runtime: {
        getSessionModelSelection: () => modelSelection,
        setSessionModelSelection: (selection: ModelSelection) => {
          modelSelection = selection;
        },
        isSessionPersisted: () => persisted,
        markContextCompositionChanged: vi.fn(),
        updateConfig: vi.fn(),
        recordPendingModelChange: vi.fn(),
      } as unknown as AgentRuntime,
      sessionId: createSessionId("session-facade-deferred-selection"),
      sessionStore: { saveSessionEntry } as never,
      traceContext: { traceId: "trace-deferred-selection" } as never,
      untrustedProjectMcpServers: new Set(),
      workingDirectory: "/workspace",
    });

    // The selection still takes effect in the current runtime; the failure is not disguised backwards as a switch failure.
    await expect(facade.setThoughtLevel("low")).resolves.toMatchObject({ thoughtLevel: "low" });
    expect(modelSelection.options?.reasoningLevel).toBe("low");
    expect(saveSessionEntry).toHaveBeenCalledTimes(1);
    const other = level === "debug" ? logger.warn : logger.debug;
    expect(logger[level]).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ event, error: "FOREIGN KEY constraint failed" }),
    );
    expect(other).not.toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ event: expect.stringMatching(/^session\.model_selection\./) }),
    );
  });
});

async function nextTask(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

it("lists and connects the current MCP configuration instead of the initial map", async () => {
  let configured: Record<string, { type: string; command: string }> = {
    old: { type: "stdio", command: "old" },
  };
  const connectServer = vi.fn(async () => ({ status: "connected" }));
  const facade = createSessionFacade({
    configResult: { config: DefaultRuntimeConfig },
    runtime: {},
    getConfiguredMcpServers: () => configured,
    mcpPort: { status: async () => ({}), connectServer },
    traceContext: { traceId: "mcp-config" },
    workingDirectory: "/workspace",
  } as never);
  expect(Object.keys(await facade.listMcpServers())).toEqual(["old"]);
  configured = { next: { type: "stdio", command: "next" } };
  expect(Object.keys(await facade.listMcpServers())).toEqual(["next"]);
  await expect(facade.connectMcpServer("old")).rejects.toThrow("not configured");
  await facade.connectMcpServer("next");
  expect(connectServer).toHaveBeenCalledWith("next", configured.next, expect.anything());
});
