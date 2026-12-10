import {
  AMEND_WORKFLOW_TOOL_NAME,
  CREATE_WORKFLOW_TOOL_NAME,
  EVAL_WORKFLOW_SNIPPET_TOOL_NAME,
  GET_WORKFLOW_RUN_TOOL_NAME,
  LIST_MODELS_TOOL_NAME,
  LIST_SAVED_WORKFLOWS_TOOL_NAME,
  LIST_WORKFLOW_RUNS_TOOL_NAME,
  FILL_WORKFLOW_HOLE_TOOL_NAME,
  RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
  RESPOND_TO_COORDINATOR_TOOL_NAME,
  RESUME_WORKFLOW_RUN_TOOL_NAME,
  SAVE_WORKFLOW_TOOL_NAME,
} from "@spark/contracts";
import { createSessionId } from "@spark/contracts";
import { describe, expect, it } from "vitest";
import { AgentRuntime } from "../src/runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { EXPLORE_AGENT_ALLOWED_TOOLS } from "../src/subagent/explore-tools.js";
import {
  resolveBuiltInToolAllowlist,
  resolveRuntimeDisallowedTools,
} from "../src/runtime/helpers/tool-allowlist.js";
import { registerBuiltInTools } from "../src/tool/handlers/index.js";
import { createToolRegistry } from "../src/tool/registry.js";
import type { AgentRuntimeConfig } from "../src/runtime/types.js";

function config(patch: Partial<AgentRuntimeConfig>): AgentRuntimeConfig {
  return patch as AgentRuntimeConfig;
}

describe("resolveBuiltInToolAllowlist", () => {
  it("keeps RespondToCoordinator after the Explore child intersection", () => {
    expect(
      resolveBuiltInToolAllowlist(
        config({
          taskType: "subagent_child",
          toolset: "explore",
          toolAllowlist: [...EXPLORE_AGENT_ALLOWED_TOOLS, RESPOND_TO_COORDINATOR_TOOL_NAME],
        }),
      ),
    ).toContain(RESPOND_TO_COORDINATOR_TOOL_NAME);
  });

  it("does not add RespondToCoordinator to a main Explore runtime", () => {
    expect(
      resolveBuiltInToolAllowlist(
        config({
          toolset: "explore",
          toolAllowlist: [...EXPLORE_AGENT_ALLOWED_TOOLS, RESPOND_TO_COORDINATOR_TOOL_NAME],
        }),
      ),
    ).not.toContain(RESPOND_TO_COORDINATOR_TOOL_NAME);
  });

  it("adds RespondToCoordinator to a custom child allowlist", () => {
    expect(
      resolveBuiltInToolAllowlist(
        config({
          taskType: "subagent_child",
          toolset: "main",
          toolAllowlist: ["Read"],
        }),
      ),
    ).toEqual(["Read", RESPOND_TO_COORDINATOR_TOOL_NAME]);
  });

  it("keeps an unrestricted general child allowlist unrestricted", () => {
    expect(
      resolveBuiltInToolAllowlist(config({ taskType: "subagent_child", toolset: "main" })),
    ).toBeUndefined();
  });

  it("keeps an unrestricted workflow child allowlist unrestricted", () => {
    expect(
      resolveBuiltInToolAllowlist(config({ taskType: "workflow_child", toolset: "main" })),
    ).toBeUndefined();
  });

  it("keeps a custom main allowlist unchanged", () => {
    expect(
      resolveBuiltInToolAllowlist(config({ toolset: "main", toolAllowlist: ["Read"] })),
    ).toEqual(["Read"]);
  });
});

// workflow_child forces yolo and interactive events are not mirrored to the parent session, so CreateWorkflow's alwaysAsk would issue a confirmation request in the
// child that nobody can see (see docs/dynamic-workflow/launch.md "Recorded exceptions").
// SaveWorkflow is listed for the same root cause: it also declares alwaysAsk. ResumeWorkflowRun is listed for the same root cause
// (2026-08-29): resuming a run amounts to re-executing the whole script, and its alwaysAsk likewise has no window to pop in the child.
// ResolveWorkflowQuestion is the fourth, guarding another invariant (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md):
// in an escalation Q&A the right to answer belongs only to the party that created the workflow, and the child must not make the call for it.
describe("resolveRuntimeDisallowedTools", () => {
  it("excludes the always-ask workflow tools from workflow-child runtimes", () => {
    const disallowed = resolveRuntimeDisallowedTools(config({ taskType: "workflow_child" }));
    expect(disallowed).toEqual([
      CREATE_WORKFLOW_TOOL_NAME,
      AMEND_WORKFLOW_TOOL_NAME,
      SAVE_WORKFLOW_TOOL_NAME,
      RESUME_WORKFLOW_RUN_TOOL_NAME,
      RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
      FILL_WORKFLOW_HOLE_TOOL_NAME,
      LIST_WORKFLOW_RUNS_TOOL_NAME,
      GET_WORKFLOW_RUN_TOOL_NAME,
    ]);
  });

  it("merges with an existing turn disallowlist instead of replacing it", () => {
    expect(
      resolveRuntimeDisallowedTools(
        config({ taskType: "workflow_child", toolDisallowlist: ["CronCreate"] }),
      ),
    ).toEqual([
      "CronCreate",
      CREATE_WORKFLOW_TOOL_NAME,
      AMEND_WORKFLOW_TOOL_NAME,
      SAVE_WORKFLOW_TOOL_NAME,
      RESUME_WORKFLOW_RUN_TOOL_NAME,
      RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
      FILL_WORKFLOW_HOLE_TOOL_NAME,
      LIST_WORKFLOW_RUNS_TOOL_NAME,
      GET_WORKFLOW_RUN_TOOL_NAME,
    ]);
  });

  it("does not duplicate an already disallowed CreateWorkflow", () => {
    expect(
      resolveRuntimeDisallowedTools(
        config({ taskType: "workflow_child", toolDisallowlist: [CREATE_WORKFLOW_TOOL_NAME] }),
      ),
    ).toEqual([
      CREATE_WORKFLOW_TOOL_NAME,
      AMEND_WORKFLOW_TOOL_NAME,
      SAVE_WORKFLOW_TOOL_NAME,
      RESUME_WORKFLOW_RUN_TOOL_NAME,
      RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
      FILL_WORKFLOW_HOLE_TOOL_NAME,
      LIST_WORKFLOW_RUNS_TOOL_NAME,
      GET_WORKFLOW_RUN_TOOL_NAME,
    ]);
  });

  // Reason for the fix: the run introspection pair reads through the dwf run port, and a child runtime by invariant does not hold the port, so there it can only report
  // workflow_introspection_unavailable (online 10-20: all 155 calls by workflow children failed).
  it.each(["subagent_child", "nested_workflow_child"] as const)(
    "removes the run introspection tools from a %s runtime, which holds no run port",
    (taskType) => {
      expect(
        resolveRuntimeDisallowedTools(config({ taskType, toolDisallowlist: ["CronCreate"] })),
      ).toEqual(["CronCreate", LIST_WORKFLOW_RUNS_TOOL_NAME, GET_WORKFLOW_RUN_TOOL_NAME]);
    },
  );

  it("keeps the run introspection tools registered in a main runtime", () => {
    const main = createToolRegistry();
    registerBuiltInTools(main, { disallowedTools: resolveRuntimeDisallowedTools(config({})) });
    expect(main.has(LIST_WORKFLOW_RUNS_TOOL_NAME)).toBe(true);
    expect(main.has(GET_WORKFLOW_RUN_TOOL_NAME)).toBe(true);

    const child = createToolRegistry();
    registerBuiltInTools(child, {
      disallowedTools: resolveRuntimeDisallowedTools(config({ taskType: "subagent_child" })),
    });
    expect(child.has(LIST_WORKFLOW_RUNS_TOOL_NAME)).toBe(false);
    expect(child.has(GET_WORKFLOW_RUN_TOOL_NAME)).toBe(false);
    // ListSavedWorkflows reads the definition list, does not go through the run port, and the child runtime keeps it as usual.
    expect(child.has(LIST_SAVED_WORKFLOWS_TOOL_NAME)).toBe(true);
  });

  it("leaves other task types on their configured disallowlist", () => {
    expect(resolveRuntimeDisallowedTools(config({}))).toBeUndefined();
    expect(resolveRuntimeDisallowedTools(config({ toolDisallowlist: ["CronCreate"] }))).toEqual([
      "CronCreate",
    ]);
  });

  // The structural half: the ban takes effect by **taskType**, so it does not depend on whether the persona tier happens to narrow it away.
  // bootstrap's DEFAULT_DISALLOWED_TOOLS is a deliberately duplicated second line (following CreateWorkflow's double-listing precedent),
  // covering only the "default" tier; this one covers all workflow children, and a persona tier added in the future will not open the door.
  it("keeps ResolveWorkflowQuestion out of every workflow child, whatever the persona profile", () => {
    // With no turn-level list (equivalent to the persona subtracting nothing under a narrowing tier), the structural ban still takes effect.
    const registry = createToolRegistry();
    registerBuiltInTools(registry, {
      disallowedTools: resolveRuntimeDisallowedTools(config({ taskType: "workflow_child" })),
    });
    expect(registry.has(RESOLVE_WORKFLOW_QUESTION_TOOL_NAME)).toBe(false);
  });

  // The identity boundary of the answer tool (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md): the main session has it, the actor session does not -
  // the whole point of escalation is to hand the judgment to the party that created the workflow, and letting another actor answer in passing would quietly
  // degrade it into actors persuading each other. The ban on actor sessions is issued by bootstrap's workflowActorToolPolicy
  // (DEFAULT_DISALLOWED_TOOLS), and what is asserted here is its effect on the registry.
  it("registers ResolveWorkflowQuestion in a main runtime but not in an actor session", () => {
    const mainRegistry = createToolRegistry();
    registerBuiltInTools(mainRegistry, {
      disallowedTools: resolveRuntimeDisallowedTools(config({})),
    });
    expect(mainRegistry.has(RESOLVE_WORKFLOW_QUESTION_TOOL_NAME)).toBe(true);

    // Actor session: the persona's "default" tier subtracts it (the list comes from bootstrap, simulated here with the same name).
    const actorRegistry = createToolRegistry();
    registerBuiltInTools(actorRegistry, {
      disallowedTools: resolveRuntimeDisallowedTools(
        config({
          taskType: "workflow_child",
          toolDisallowlist: [RESOLVE_WORKFLOW_QUESTION_TOOL_NAME],
        }),
      ),
    });
    expect(actorRegistry.has(RESOLVE_WORKFLOW_QUESTION_TOOL_NAME)).toBe(false);
  });

  it("keeps the tool out of the registry for a workflow child but not for a main runtime", () => {
    const childRegistry = createToolRegistry();
    registerBuiltInTools(childRegistry, {
      disallowedTools: resolveRuntimeDisallowedTools(config({ taskType: "workflow_child" })),
    });
    expect(childRegistry.has(CREATE_WORKFLOW_TOOL_NAME)).toBe(false);
    expect(childRegistry.has(RESUME_WORKFLOW_RUN_TOOL_NAME)).toBe(false);

    const mainRegistry = createToolRegistry();
    registerBuiltInTools(mainRegistry, {
      disallowedTools: resolveRuntimeDisallowedTools(config({})),
    });
    expect(mainRegistry.has(CREATE_WORKFLOW_TOOL_NAME)).toBe(true);
    expect(mainRegistry.has(RESUME_WORKFLOW_RUN_TOOL_NAME)).toBe(true);
  });
});

// A workflow child session reads the reply of a turn only once, and a completion notification after a background subagent has no reader, so it ignores the switch and always runs
// with it off (07-subagent.md "Spark current implementation"). Go through the public constructor and not by calling the helper directly: to prove that the first assembly used this rule.
describe("AgentRuntime：workflow 子会话的 Agent 固定按开关关闭运行", () => {
  it.each([
    { taskType: "workflow_child", optionalBackground: true },
    { taskType: "interactive", optionalBackground: false },
  ] as const)("taskType $taskType", ({ taskType, optionalBackground }) => {
    const runtime = new AgentRuntime(
      createSessionId(`agent-always-background-${taskType}`),
      { taskType, subagents: { alwaysBackground: true } },
      { eventStore: createTestSessionEventStore(), toolRegistry: createToolRegistry() },
    );
    const agentInput = runtime.getToolRegistry().get("Agent")?.inputSchema as
      | { properties?: Record<string, unknown> }
      | undefined;
    expect(agentInput?.properties).toBeDefined();
    expect(Object.hasOwn(agentInput!.properties!, "run_in_background")).toBe(optionalBackground);
  });
});

// docs/dynamic-workflow/launch.md「Gray release」DWG-03 / DWG-04。
// Spec 0.14 / 0.15: ListModels is **not** in this list - this list is also the cold-restore activation criterion, and having called ListModels once only to pick a model
// does not show that the session used workflows. Its registration has another condition: it is registered only when there is a consumer (see the cases below).
const GATED_DYNAMIC_WORKFLOW_TOOL_NAMES = [
  CREATE_WORKFLOW_TOOL_NAME,
  AMEND_WORKFLOW_TOOL_NAME,
  SAVE_WORKFLOW_TOOL_NAME,
  LIST_SAVED_WORKFLOWS_TOOL_NAME,
  EVAL_WORKFLOW_SNIPPET_TOOL_NAME,
  LIST_WORKFLOW_RUNS_TOOL_NAME,
  GET_WORKFLOW_RUN_TOOL_NAME,
  RESUME_WORKFLOW_RUN_TOOL_NAME,
  RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
  // Blank filling enters and leaves with the gray release gate: when closed no run reaches a blank, and keeping it would only point to a tool that does not exist.
  FILL_WORKFLOW_HOLE_TOOL_NAME,
];

describe("registerBuiltInTools：动态工作流灰度门", () => {
  const GATED_TOOL_NAMES = GATED_DYNAMIC_WORKFLOW_TOOL_NAMES;

  it("includeDynamicWorkflow:false 时十个工具一个都不注册", () => {
    const registry = createToolRegistry();
    registerBuiltInTools(registry, { includeDynamicWorkflow: false });
    for (const name of GATED_TOOL_NAMES) {
      expect({ name, registered: registry.has(name) }).toEqual({ name, registered: false });
    }
    // Spec 0.15: when the gray release is closed and there is no session control, neither consumer of ListModels is present, and it is not registered either.
    expect(registry.has(LIST_MODELS_TOOL_NAME)).toBe(false);
  });

  // Spec 0.15: when session control is present there is a consumer, CreateSession, and it is registered as usual even with the gray release closed.
  it.each(["cli", "app"] as const)(
    "会话控制（%s）在场时，灰度关闭也注册 ListModels",
    (sessionControlKind) => {
      const registry = createToolRegistry();
      registerBuiltInTools(registry, { includeDynamicWorkflow: false, sessionControlKind });
      expect(registry.has(LIST_MODELS_TOOL_NAME)).toBe(true);
      for (const name of GATED_TOOL_NAMES) expect(registry.has(name)).toBe(false);
    },
  );

  // Closing the gray release targets only dynamic workflows: the difference set between open and closed must be **exactly** these ten.
  // Conversely, it also guards the old `Workflow` (the /expert script channel) - its gate is always only includeWorkflow,
  // and it does not gain or lose a gate because of the gray release.
  // Without session control, ListModels enters and leaves with the gray release (its only consumer at that point is CreateWorkflow), and the difference set is eleven.
  it("关门与开门的差集是十个工作流工具加 ListModels，不多剃一件工具", () => {
    const enabled = createToolRegistry();
    registerBuiltInTools(enabled, { includeDynamicWorkflow: true, includeWorkflow: true });
    const disabled = createToolRegistry();
    registerBuiltInTools(disabled, { includeDynamicWorkflow: false, includeWorkflow: true });

    const registeredWhenDisabled = new Set(disabled.list());
    expect(
      enabled
        .list()
        .filter((name) => !registeredWhenDisabled.has(name))
        .toSorted(),
    ).toEqual([...GATED_TOOL_NAMES, LIST_MODELS_TOOL_NAME].toSorted());
  });

  // Absent means fully open (an in-process embedder); the standalone CLI's TUI / headless explicitly passes true/false by --workflow-mode (DWG-04).
  it.each([{ includeDynamicWorkflow: undefined }, { includeDynamicWorkflow: true }])(
    "缺席或 true 时十个工具全部注册：%j",
    (options) => {
      const registry = createToolRegistry();
      registerBuiltInTools(registry, options);
      for (const name of GATED_TOOL_NAMES) {
        expect({ name, registered: registry.has(name) }).toEqual({ name, registered: true });
      }
    },
  );
});

// The hop of the gray release gate from runtimeConfig to the registry (runtime-tools.ts): unlike off-peak,
// the criterion is not the port being present, but an explicit false written by the Host or the standalone CLI entry.
describe("AgentRuntime：dynamicWorkflowEnabled 到工具注册表", () => {
  it.each([
    { config: { dynamicWorkflowEnabled: false }, registered: false },
    { config: { dynamicWorkflowEnabled: true }, registered: true },
    // An in-process embedder does not write this field, and must keep all tools.
    { config: {}, registered: true },
  ])("config %j", ({ config: runtimeConfig, registered }) => {
    const registry = createToolRegistry();
    new AgentRuntime(createSessionId("gray-release"), runtimeConfig, {
      eventStore: createTestSessionEventStore(),
      toolRegistry: registry,
    });
    expect(registry.has(CREATE_WORKFLOW_TOOL_NAME)).toBe(registered);
    expect(registry.has(RESOLVE_WORKFLOW_QUESTION_TOOL_NAME)).toBe(registered);
  });
});

// Regression (2026-09-16): the registration surface has two entries, and the second (branch refresh) originally missed the gray release gate, so the ten tools
// were added back as is when the Bash shell initialized. The real trigger path is initializeSessionShellEnvironmentIfNeeded,
// so the public method is used here and not a direct call to the internal refreshBranchAwareBuiltInTools.
describe("AgentRuntime：分支刷新后灰度门仍然成立", () => {
  const CMD_SHELL_SELECTION = {
    dialect: "cmd",
    display: { name: "CMD" },
    id: "cmd",
    label: "CMD",
    path: "cmd.exe",
    source: "user-config",
  } as const;

  it.each([
    { config: { dynamicWorkflowEnabled: false }, registered: false },
    { config: { dynamicWorkflowEnabled: true }, registered: true },
    { config: {}, registered: true },
  ])("config %j", ({ config: runtimeConfig, registered }) => {
    const runtime = new AgentRuntime(createSessionId("gray-release-refresh"), runtimeConfig, {
      eventStore: createTestSessionEventStore(),
      toolRegistry: createToolRegistry(),
    });
    // The shape after the first assembly.
    expect(runtime.getToolRegistry().has(CREATE_WORKFLOW_TOOL_NAME)).toBe(registered);

    // The shell initialization before the first real user execution, which internally goes through refreshBranchAwareBuiltInTools.
    expect(runtime.initializeSessionShellEnvironmentIfNeeded(CMD_SHELL_SELECTION)).toBe(true);

    const registry = runtime.getToolRegistry();
    for (const name of GATED_DYNAMIC_WORKFLOW_TOOL_NAMES) {
      expect({ name, registered: registry.has(name) }).toEqual({ name, registered });
    }
    // Spec 0.15: the runtime here has no session control, and the only consumer of ListModels is CreateWorkflow,
    // so both the first assembly and the branch refresh follow the gray release - a refresh must not produce a tool surface different from the first assembly.
    expect(registry.has(LIST_MODELS_TOOL_NAME)).toBe(registered);
    // Reverse assertion: the refresh's own duty (Glob/Grep under the embedded search branch) is not affected,
    // and the ordinary tool surface is still there under all three values.
    expect(registry.has("Read")).toBe(true);
  });
});

// Regression (Z-011): the structural ban (derived by taskType) was originally wired only into the first assembly, and the branch refresh entry passed only the
// user-configured toolDisallowlist, so after shell initialization or on-demand activation, the child runtime got the stripped workflow tools back in the middle of the session
// (online 3.17.x: a workflow child's tool count rose by 5 mid-way, subagents by 2, and the run introspection tools inevitably reported
// workflow_introspection_unavailable). Both real refresh paths go through public methods, for the same reason as the gray release gate cases above.
describe("AgentRuntime：分支刷新后结构性禁用仍然成立", () => {
  const CMD_SHELL_SELECTION = {
    dialect: "cmd",
    display: { name: "CMD" },
    id: "cmd",
    label: "CMD",
    path: "cmd.exe",
    source: "user-config",
  } as const;

  const RUN_INTROSPECTION_TOOL_NAMES = [LIST_WORKFLOW_RUNS_TOOL_NAME, GET_WORKFLOW_RUN_TOOL_NAME];
  const WORKFLOW_CHILD_BANNED_TOOL_NAMES = [
    CREATE_WORKFLOW_TOOL_NAME,
    AMEND_WORKFLOW_TOOL_NAME,
    SAVE_WORKFLOW_TOOL_NAME,
    RESUME_WORKFLOW_RUN_TOOL_NAME,
    RESOLVE_WORKFLOW_QUESTION_TOOL_NAME,
    FILL_WORKFLOW_HOLE_TOOL_NAME,
    ...RUN_INTROSPECTION_TOOL_NAMES,
  ];

  const TASK_TYPES = [
    { taskType: "workflow_child", banned: WORKFLOW_CHILD_BANNED_TOOL_NAMES },
    { taskType: "subagent_child", banned: RUN_INTROSPECTION_TOOL_NAMES },
    { taskType: "nested_workflow_child", banned: RUN_INTROSPECTION_TOOL_NAMES },
    // Conversely: after the main session refreshes not one of the ten tools is missing, and the structural ban must not hit it by mistake.
    { taskType: undefined, banned: [] },
  ] as const;

  function registeredWorkflowTools(runtime: AgentRuntime): string[] {
    const registry = runtime.getToolRegistry();
    return GATED_DYNAMIC_WORKFLOW_TOOL_NAMES.filter((name) => registry.has(name));
  }

  function modelVisibleWorkflowTools(runtime: AgentRuntime): string[] {
    const visible = new Set(runtime.getTools().map((tool) => tool.name));
    return GATED_DYNAMIC_WORKFLOW_TOOL_NAMES.filter((name) => visible.has(name));
  }

  function expectedWorkflowTools(banned: readonly string[]): string[] {
    return GATED_DYNAMIC_WORKFLOW_TOOL_NAMES.filter((name) => !banned.includes(name));
  }

  it.each(TASK_TYPES)("shell 初始化后 $taskType 的工具面不变", ({ taskType, banned }) => {
    const runtime = new AgentRuntime(
      createSessionId(`structural-disallow-shell-${taskType ?? "main"}`),
      { taskType },
      { eventStore: createTestSessionEventStore(), toolRegistry: createToolRegistry() },
    );
    // The shape after the first assembly, while also reading getTools once to fill the cache: the refresh must invalidate the cache.
    expect(registeredWorkflowTools(runtime)).toEqual(expectedWorkflowTools(banned));
    expect(modelVisibleWorkflowTools(runtime)).toEqual(expectedWorkflowTools(banned));

    // The shell initialization before the first real user execution, which internally goes through refreshBranchAwareBuiltInTools.
    expect(runtime.initializeSessionShellEnvironmentIfNeeded(CMD_SHELL_SELECTION)).toBe(true);

    expect(registeredWorkflowTools(runtime)).toEqual(expectedWorkflowTools(banned));
    expect(modelVisibleWorkflowTools(runtime)).toEqual(expectedWorkflowTools(banned));
    expect(runtime.getToolRegistry().has("Read")).toBe(true);
  });

  it.each(TASK_TYPES)(
    "按需激活后 $taskType 只拿到未被禁用的工作流工具",
    async ({ taskType, banned }) => {
      const runtime = new AgentRuntime(
        createSessionId(`structural-disallow-activate-${taskType ?? "main"}`),
        { taskType, dynamicWorkflowEnabled: true, dynamicWorkflowToolsOnDemand: true },
        { eventStore: createTestSessionEventStore(), toolRegistry: createToolRegistry() },
      );
      expect(registeredWorkflowTools(runtime)).toEqual([]);

      // Activation likewise re-registers all built-in tools through refreshBranchAwareBuiltInTools.
      await expect(runtime.activateDynamicWorkflowTools({ source: "command" })).resolves.toBe(true);

      expect(registeredWorkflowTools(runtime)).toEqual(expectedWorkflowTools(banned));
      expect(modelVisibleWorkflowTools(runtime)).toEqual(expectedWorkflowTools(banned));
    },
  );
});

// The gray release gate governs not only the registration surface but also the **description** (docs/dynamic-workflow/launch.md "Gray release"):
// the provider description of Agent / Task has a line "when the user names a workflow, CreateWorkflow is mandatory",
// and when closed that tool is not in the registry, and keeping this sentence would only point the model to a tool that does not exist.
// The two registration entries share options.includeDynamicWorkflow, so the description after a branch refresh must also be consistent.
describe("Agent / Task 描述随灰度门增删工作流那一行", () => {
  function descriptionsOf(options: { includeDynamicWorkflow?: boolean }): {
    agent: string;
    task: string;
  } {
    const registry = createToolRegistry();
    registerBuiltInTools(registry, { includeAgent: true, ...options });
    const agent = registry.get("Agent")?.metadata.description ?? "";
    const task = registry.get("Task")?.metadata.description ?? "";
    return { agent, task };
  }

  it("关闭时 Agent 与 Task 的描述都不再提 CreateWorkflow", () => {
    const { agent, task } = descriptionsOf({ includeDynamicWorkflow: false });
    expect(agent).not.toContain("CreateWorkflow");
    expect(task).not.toContain("CreateWorkflow");
    // Reverse assertion: only that line is removed, and the description body is still there.
    expect(agent).toContain("Launch a new agent");
    expect(task).toContain("Claude Code-compatible alias");
  });

  it.each([{ includeDynamicWorkflow: true }, {}])("开启或缺席时那一行保留：%j", (options) => {
    const { agent, task } = descriptionsOf(options);
    expect(agent).toContain("CreateWorkflow");
    expect(task).toContain("CreateWorkflow");
  });
});

it("normalizes LocalToolSearch scope rules to the existing search capability", () => {
  const allowedTools = resolveBuiltInToolAllowlist(
    config({
      toolset: "explore",
      toolAllowlist: ["LocalToolSearch", "Read"],
    }),
  );
  expect(allowedTools).toEqual(["ToolSearch", "Read"]);
  const registry = createToolRegistry();
  registerBuiltInTools(registry, { allowedTools });
  expect(registry.get("LocalToolSearch")).toBe(registry.get("ToolSearch"));
  const denied = createToolRegistry();
  registerBuiltInTools(denied, { disallowedTools: ["LocalToolSearch"] });
  expect(denied.has("ToolSearch")).toBe(false);
  expect(denied.has("LocalToolSearch")).toBe(false);
});
