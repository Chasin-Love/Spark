import { describe, expect, it, vi } from "vitest";
import { createToolRegistry, registerBuiltInTools } from "../../src/tool/index.js";
import { isDynamicWorkflowToolName } from "../../src/tool/handlers/index.js";
import {
  sessionControlTools,
  sessionControlToolsByKind,
} from "../../src/tool/session-control/index.js";
import { sessionControlForRuntime } from "../../src/tool/session-control/contract.js";
import { buildToolExposure, buildToolSearchAnnouncement } from "../../src/tool/search/exposure.js";
import { createTestRuntimeModel } from "../test-runtime-model.js";
import type { ToolExecutionContext } from "../../src/tool/types.js";
import type { AppSessionControl, CliSessionControl } from "@spark/session-control/contracts";

const rootSession = { kind: "cli" as const, workspacePath: "/workspace", sessionId: "caller" };
const target = { ...rootSession, sessionId: "sess_target" };
function context(control: Partial<CliSessionControl>): ToolExecutionContext {
  return {
    toolCallId: "tool-1",
    traceId: "trace-1" as never,
    sessionId: "caller" as never,
    runtimeScope: "main",
    abortSignal: new AbortController().signal,
    workingDirectory: "/workspace",
    workspaceRoot: "/workspace",
    sessionControl: {
      kind: "cli",
      control: control as CliSessionControl,
      context: () => ({ callerId: "trusted-caller", rootSession, allowedScopes: [rootSession] }),
    },
  };
}
const entry = (name: string, kind: "cli" | "app" = "cli") =>
  sessionControlToolsByKind[kind].find((tool) => tool.metadata.name === name)!;
const SHARED = [
  "ListSessions",
  "ReadSession",
  "CreateSession",
  "ForkSession",
  "SendToSession",
  "WaitSessions",
  "InterruptSession",
  "RenameSession",
];
const APP_ONLY = ["ListProjects", "OpenSession", "SetSessionArchived", "SetSessionPinned"];
/** Among the tools governed by the dynamic-workflow gray gate, the ten other than ListModels.*/
const DYNAMIC_WORKFLOW_ONLY = [
  "CreateWorkflow",
  "AmendWorkflow",
  "SaveWorkflow",
  "ListSavedWorkflows",
  "EvalWorkflowSnippet",
  "ListWorkflowRuns",
  "GetWorkflowRun",
  "ResumeWorkflowRun",
  "ResolveWorkflowQuestion",
  "FillWorkflowHole",
];

describe("session control production tools", () => {
  it.each(["cli", "app"] as const)("advertises the %s surface under shared names", (kind) => {
    const registry = createToolRegistry();
    registerBuiltInTools(registry, { sessionControlKind: kind });
    const model = createTestRuntimeModel({
      generateText: async () => ({ text: "", finishReason: "stop" }),
    });
    const input = {
      registry,
      model,
      tools: registry.toContracts(),
      entries: [],
      mode: "local" as const,
    };
    const exposure = buildToolExposure(input);
    const names = new Set([...SHARED, ...APP_ONLY]);
    const controls = exposure.context.catalog.filter((tool) => names.has(tool.name));
    expect(controls.map((tool) => tool.name).sort()).toEqual(
      [...SHARED, ...(kind === "cli" ? [] : APP_ONLY)].sort(),
    );
    expect(controls.every((tool) => tool.deferred && tool.searchHint)).toBe(true);
    expect(exposure.tools.some((tool) => names.has(tool.name))).toBe(false);
    const announcement = buildToolSearchAnnouncement(input);
    expect(announcement?.metadata?.toolSearchAnnouncement?.addedNames).toEqual(
      expect.arrayContaining(controls.map((tool) => tool.name)),
    );
  });
  it("registers the variant chosen by the trusted launch binding, with no fallback", () => {
    for (const mode of [undefined, "cli", "app"] as const) {
      const registry = createToolRegistry();
      registerBuiltInTools(registry, { sessionControlKind: mode });
      expect(sessionControlTools.filter((tool) => registry.has(tool.metadata.name))).toHaveLength(
        mode === "cli" ? 8 : mode === "app" ? 12 : 0,
      );
      expect(registry.has("OpenSession")).toBe(mode === "app");
      if (mode) expect(registry.get("CreateSession")).toBe(entry("CreateSession", mode));
    }
    // The App is a superset of the standalone CLI: shared tools have the same names, and the App version only adds its own parameters.
    expect(sessionControlToolsByKind.cli.map((tool) => tool.metadata.name)).toEqual(SHARED);
    expect(sessionControlToolsByKind.app.map((tool) => tool.metadata.name)).toEqual([
      ...SHARED,
      ...APP_ONLY,
    ]);
    // Spec 0.14: the CLI's cwd has been deleted (the only legal value is the bound workspace, which the tool already knows);
    // the App's project is kept, because ListProjects is its ready-made discovery chain.
    expect(entry("CreateSession", "cli").inputSchema.required).toEqual(["prompt"]);
    expect(entry("CreateSession", "app").inputSchema.required).toContain("project");
  });
  /**
   * Spec 0.15: ListModels is registered only when it has a consumer, and does not count toward the cold-resume criterion.
   *
   * Its two consumers are CreateWorkflow (gray release on) and CreateSession (session control present). 0.14 registered it unconditionally,
   * so a session with "gray off + no session control" (such as a subagent) also had it, while the description tells the model to fill in two tools that do not exist.
   */
  it("registers ListModels only where one of its consumers exists", () => {
    for (const [options, registered] of [
      [{ sessionControlKind: "cli" as const, includeDynamicWorkflow: false }, true],
      [{ sessionControlKind: "app" as const, includeDynamicWorkflow: false }, true],
      [{ includeDynamicWorkflow: true }, true],
      [{}, true],
      [{ includeDynamicWorkflow: false }, false],
    ] as const) {
      const registry = createToolRegistry();
      registerBuiltInTools(registry, options);
      expect({ options, registered: registry.has("ListModels") }).toEqual({ options, registered });
    }
    // When session control is present it is registered as usual even with gray off, while the other ten workflow tools are still taken down with the gray release.
    const sessionOnly = createToolRegistry();
    registerBuiltInTools(sessionOnly, { sessionControlKind: "cli", includeDynamicWorkflow: false });
    expect(DYNAMIC_WORKFLOW_ONLY.filter((name) => sessionOnly.has(name))).toEqual([]);
    // Cold-resume criterion: a model that called ListModels once merely to pick a model does not show the session used workflows.
    expect(isDynamicWorkflowToolName("ListModels")).toBe(false);
  });
  /**
   * Spec 0.14: model-visible text must not point at parameters already removed from the tool surface.
   *
   * This one is a real defect found in review: after \`requestId\` left the tool surface, the common instruction still said "Reuse requestId",
   * which strictObject rejects. A model that did it literally got stuck, and omitting the identity gets a new toolCallId,
   * so a session is created twice or a message sent twice. The description and the schema must be validated from the same source, and cannot rely on a human reading.
   */
  it("never names a parameter the tool surface does not accept", () => {
    // These parameters were **deleted outright** (spec 0.14) with no replacement form, so any appearance in model-visible text
    // is wrong. \`requestId\` is not on this list: it is still a receipt field, and the retry instruction has to point at it and say "take it from the result",
    // a semantic layer a regex cannot judge, so the assertion below covers it separately.
    const deleted = ["cwd", "uiTarget", "host"];
    for (const kind of ["cli", "app"] as const)
      for (const tool of sessionControlToolsByKind[kind]) {
        const text = [
          tool.metadata.description,
          tool.metadata.searchHint,
          ...(tool.metadata.modelInstructions ?? []),
        ].join(" ");
        expect({
          tool: `${kind}:${tool.metadata.name}`,
          named: deleted.filter((name) => new RegExp(`\\b${name}\\b`).test(text)),
        }).toEqual({ tool: `${kind}:${tool.metadata.name}`, named: [] });
      }
  });

  /**
   * Spec 0.14: after \`requestId\` left the tool surface, the common instruction still said "Reuse requestId", which strictObject rejects,
   * so a model that did it literally got stuck; calling again with the identity omitted gets a new toolCallId, and so a session is created twice or a message sent twice.
   * So the only legal context for mentioning requestId is "take the value from the receipt and pass it back as retryOf", and it must state that there is no
   * requestId input field; and this instruction may appear only on the write tools that really accept retryOf.
   */
  it("only mentions requestId as a value to replay through retryOf", () => {
    for (const kind of ["cli", "app"] as const)
      for (const tool of sessionControlToolsByKind[kind]) {
        const properties = tool.inputSchema.properties ?? {};
        expect(properties, `${kind}:${tool.metadata.name}`).not.toHaveProperty("requestId");
        const text = [
          tool.metadata.description,
          tool.metadata.searchHint,
          ...(tool.metadata.modelInstructions ?? []),
        ].join(" ");
        const retryable = "retryOf" in properties;
        expect({ tool: tool.metadata.name, mentions: /\brequestId\b/.test(text) }).toEqual({
          tool: tool.metadata.name,
          mentions: retryable,
        });
        if (!retryable) continue;
        expect(tool.inputSchema.required ?? [], tool.metadata.name).not.toContain("retryOf");
        expect(
          text,
          `${kind}:${tool.metadata.name} 没说清 requestId 要作为 retryOf 回放`,
        ).toContain("`retryOf`");
        expect(text, `${kind}:${tool.metadata.name} 没说明没有 requestId 输入字段`).toContain(
          "no requestId input",
        );
      }
  });

  /**
   * Spec 0.15: when the receipt cannot be delivered back, the retry identity has to reach the model along with the timeout/cancel error.
   * The identity in the note must be exactly the one the handler actually injected, otherwise the model, even doing as told, cannot match the original request.
   */
  it("describes the injected request identity on every write tool, and only there", () => {
    for (const kind of ["cli", "app"] as const)
      for (const tool of sessionControlToolsByKind[kind]) {
        const retryable = "retryOf" in (tool.inputSchema.properties ?? {});
        expect({
          tool: `${kind}:${tool.metadata.name}`,
          declares: tool.describeUnsettledCall !== undefined,
        }).toEqual({ tool: `${kind}:${tool.metadata.name}`, declares: retryable });
        if (!retryable) continue;
        // First call: the identity is this toolCallId; retry: the identity is the retryOf the model replays.
        expect(tool.describeUnsettledCall!({}, "toolu_first")).toContain("requestId=toolu_first");
        expect(tool.describeUnsettledCall!({ retryOf: "toolu_first" }, "toolu_second")).toContain(
          "requestId=toolu_first",
        );
        expect(tool.describeUnsettledCall!({}, "toolu_first")).toContain("`retryOf`");
      }
  });

  // Spec 0.12: names must be PascalCase with no underscore. snake_case would hit the App side's
  // resolveLegacyKindFamily prefix heuristics \`^read(?:_|\$)\` / \`^list(?:_|\$)\` / \`(?:^|_)create(?:_|\$)\`,
  // rendering ReadSession as a read-file card, ListSessions as a search card, and CreateSession as a write-file card.
  it("names every tool in PascalCase so no underscore prefix heuristic can claim it", () => {
    for (const tool of sessionControlTools)
      expect(tool.metadata.name).toMatch(/^[A-Z][A-Za-z0-9]*$/);
  });
  // Spec 0.11: the tool layer exposes only sessionId. The model once treated session as required too and filled the nested reference with "dummy",
  // so every call of the whole turn failed; the full reference returns to the port and the return value, and the model no longer sees it.
  it("exposes only sessionId on every target tool", () => {
    for (const kind of ["cli", "app"] as const)
      for (const tool of sessionControlToolsByKind[kind]) {
        const properties = Object.keys(tool.inputSchema.properties ?? {});
        if (!properties.includes("sessionId")) continue;
        expect(properties, `${kind}:${tool.metadata.name}`).not.toContain("session");
        expect(tool.inputSchema.required ?? [], tool.metadata.name).toContain("sessionId");
      }
    const wait = entry("WaitSessions", "app").inputSchema.properties?.operations as {
      items: { properties: Record<string, unknown>; required: string[] };
    };
    expect(Object.keys(wait.items.properties)).toEqual(["sessionId", "commandId"]);
    expect([...wait.items.required].sort()).toEqual(["commandId", "sessionId"]);
  });

  // Conversation input source (docs/design/v2/conversation-input-source.md §3): the source is written only by the trusted Host.
  // Session control tools that the model can call never expose source, and an extra one is rejected by the strict input, so the facade is never called.
  it("never lets the model set a conversation input source", async () => {
    const forged = { kind: "extension", pluginId: "forged@forge-plugins-example" };
    for (const kind of ["cli", "app"] as const)
      for (const tool of sessionControlToolsByKind[kind]) {
        expect(
          tool.inputSchema.properties ?? {},
          `${kind}:${tool.metadata.name}`,
        ).not.toHaveProperty("source");
        expect(tool.inputSchema.additionalProperties, `${kind}:${tool.metadata.name}`).toBe(false);
      }
    const sendToSession = vi.fn();
    const createSession = vi.fn();
    const ctx = context({ sendToSession, createSession });
    await expect(
      entry("SendToSession").handler(
        { sessionId: target.sessionId, prompt: "hello", source: forged },
        ctx,
      ),
    ).rejects.toThrow();
    await expect(
      entry("CreateSession").handler({ prompt: "hello", source: forged }, ctx),
    ).rejects.toThrow();
    expect(sendToSession).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });

  it("hides control bindings from every child kind and from a different root", () => {
    const binding = context({}).sessionControl;
    for (const taskType of [
      "subagent_child",
      "workflow_child",
      "nested_workflow_child",
      "selection_side_chat",
    ] as const) {
      expect(sessionControlForRuntime(binding, taskType, "caller")).toBeUndefined();
    }
    expect(sessionControlForRuntime(binding, "interactive", "other")).toBeUndefined();
    expect(sessionControlForRuntime(binding, "interactive", "caller")).toBe(binding);
  });

  it("declares deferred discoverable bounded tools and conservative mutation permissions", () => {
    for (const tool of sessionControlTools) {
      expect(tool.metadata.shouldDefer).toBe(true);
      expect(tool.metadata.searchHint).toBeTruthy();
      expect(tool.resultBudget.maxModelBytes).toBeLessThanOrEqual(32_768);
      expect(tool.runtimeInputSchema).toBeDefined();
      expect(tool.runtimeOutputSchema).toBeDefined();
      expect(tool.metadata.sideEffectScope).toBe(tool.metadata.readOnly ? "none" : "system");
      expect(tool.permission.needsApproval).toBe(!tool.metadata.readOnly);
      expect(tool.permission.denyPriority).toBe("beforeAsk");
      expect(tool.cancellation.supported).toBe(true);
    }
  });

  it("binds identity and cancellation to execution context, preserving request identity", async () => {
    const readSession = vi.fn(async () => ({ view: "messages", session: target, messages: [] }));
    const ctx = context({ readSession });
    await entry("ReadSession").handler({ sessionId: "sess_target", view: "messages" }, ctx);
    expect(readSession).toHaveBeenCalledWith(
      expect.objectContaining({ callerId: "trusted-caller", rootSession, signal: ctx.abortSignal }),
      { sessionId: "sess_target", view: "messages" },
    );
  });

  it("rejects model supplied identities and any full reference before calling the port", async () => {
    const readSession = vi.fn();
    const tool = entry("ReadSession");
    await expect(
      tool.handler(
        { sessionId: "sess_target", view: "summary", callerId: "forged" },
        context({ readSession }),
      ),
    ).rejects.toThrow();
    // The full reference is no longer on the tool surface: references, whether of this surface or across surfaces, are rejected by strictObject.
    for (const session of [target, { ...target, kind: "app" }])
      await expect(
        tool.handler({ session, view: "summary" }, context({ readSession })),
      ).rejects.toThrow();
    expect(readSession).not.toHaveBeenCalled();
  });

  it("rejects a child and a mismatched root even if a binding was accidentally supplied", async () => {
    const readSession = vi.fn();
    const input = { sessionId: "sess_target", view: "summary" };
    await expect(
      entry("ReadSession").handler(input, {
        ...context({ readSession }),
        runtimeScope: "subagent",
      }),
    ).rejects.toThrow();
    await expect(
      entry("ReadSession").handler(input, {
        ...context({ readSession }),
        sessionId: "other" as never,
      }),
    ).rejects.toThrow();
    await expect(
      entry("ReadSession", "app").handler(
        { sessionId: "sess_target", view: "summary" },
        context({ readSession }),
      ),
    ).rejects.toThrow();
    expect(readSession).not.toHaveBeenCalled();
  });

  it("keeps App discovery schemas and descriptions separate from CLI lists", async () => {
    const searchScope = {
      scopes: [{ kind: "app" as const, scope: "host" as const, sourceServerId: "source" }],
      unavailableSources: [{ sourceServerId: "remote", reason: "disconnected" }],
    };
    const listSessions = vi.fn(async () => ({ sessions: [], searchScope }));
    const listProjects = vi.fn(async () => ({ projects: [], searchScope }));
    const trusted = {
      callerId: "trusted-caller",
      rootSession: { ...rootSession, kind: "app" as const },
      allowedScopes: [],
      discoveryScopes: searchScope.scopes,
    };
    const ctx: ToolExecutionContext = {
      ...context({}),
      sessionControl: {
        kind: "app",
        context: () => trusted,
        control: { listSessions, listProjects } as unknown as AppSessionControl,
      },
    };
    await expect(entry("ListSessions", "app").handler({ query: "小说" }, ctx)).resolves.toEqual({
      sessions: [],
      searchScope,
    });
    expect(listSessions).toHaveBeenCalledWith(expect.objectContaining(trusted), {
      query: "小说",
      archived: "exclude",
    });
    await expect(entry("ListProjects", "app").handler({}, ctx)).resolves.toEqual({
      projects: [],
      searchScope,
    });
    for (const name of ["ListSessions", "ListProjects"]) {
      expect(entry(name, "app").outputSchema.required).toContain("searchScope");
      expect(entry(name, "app").metadata.description).toContain("searchScope");
      expect(entry(name, "app").metadata.description).toContain("unavailableSources");
      expect(entry(name, "app").metadata.description).toContain("empty");
      expect(entry(name, "app").metadata.description).toContain(
        "Empty scopes means no range was successfully searched",
      );
    }
    expect(entry("ListSessions", "app").metadata.description).toContain("across projects");
    expect(entry("ListSessions", "app").metadata.description).toContain("title substring");
    expect(entry("ListSessions", "app").metadata.description).toContain("not full-text");
    expect(entry("ListSessions", "app").metadata.description).toContain(
      "Search unarchived sessions first",
    );
    expect(entry("ListSessions", "app").metadata.description).toContain('archived:"only"');
    await entry("ListSessions", "app").handler({ query: "小说", archived: "only" }, ctx);
    expect(listSessions).toHaveBeenLastCalledWith(expect.objectContaining(trusted), {
      query: "小说",
      archived: "only",
    });
    listSessions.mockResolvedValue({ sessions: [] } as never);
    listProjects.mockResolvedValue({ projects: [] } as never);
    await expect(entry("ListSessions", "app").handler({}, ctx)).rejects.toThrow();
    await expect(entry("ListProjects", "app").handler({}, ctx)).rejects.toThrow();
    expect(entry("ListSessions").outputSchema.required).not.toContain("searchScope");
    await expect(
      entry("ListSessions").handler({}, context({ listSessions: async () => ({ sessions: [] }) })),
    ).resolves.toEqual({ sessions: [] });
  });
  it("describes stable forks, input-bound waits and permission isolation", () => {
    expect(entry("ForkSession").metadata.description).toContain("stable");
    expect(entry("WaitSessions").metadata.description).toContain("does not stop");
    expect(entry("SendToSession", "app").metadata.modelInstructions?.join(" ")).toContain(
      "permissions",
    );
    const registry = createToolRegistry();
    registerBuiltInTools(registry, { sessionControlKind: "app" });
    expect(
      registry.toContracts().find((tool) => tool.name === "CreateSession")?.description,
    ).toContain("permissions");
  });
});
