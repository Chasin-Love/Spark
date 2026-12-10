import { describe, expect, it } from "vitest";
import { DYNAMIC_WORKFLOW_SKILL_NAME } from "@spark/contracts";
import { FACADE_DTS } from "@spark/dynamic-workflow";
import { AMEND_WORKFLOW_TOOL_DESCRIPTION } from "../src/tool/handlers/amend-workflow-description.js";
import { CREATE_WORKFLOW_TOOL_DESCRIPTION } from "../src/tool/handlers/create-workflow-description.js";
import { EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION } from "../src/tool/handlers/eval-workflow-snippet-description.js";
import { SAVE_WORKFLOW_TOOL_DESCRIPTION } from "../src/tool/handlers/save-workflow-description.js";
import { agentToolEntry } from "../src/tool/handlers/agent.js";
import { amendWorkflowToolEntry } from "../src/tool/handlers/amend-workflow.js";
import { createToolRegistry } from "../src/tool/registry.js";

// 2026-09-21 (docs/dynamic-workflow/authoring.md "The authoring surface"): the descriptions of the four authoring tools
// are shortened to a few hundred tokens, and the facade and the writing rules move into the dynamic-workflows skill, with the skill gate on resolveInput
// guaranteeing it was read. The description keeps only three resident things: what it is, when (not) to use it, and read the skill first. The assertions here go by keywords
// and not verbatim: the wording may be polished, but the routing signal must not be lost and the size must not grow back.
const DESCRIPTIONS = {
  AmendWorkflow: AMEND_WORKFLOW_TOOL_DESCRIPTION,
  CreateWorkflow: CREATE_WORKFLOW_TOOL_DESCRIPTION,
  EvalWorkflowSnippet: EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION,
  SaveWorkflow: SAVE_WORKFLOW_TOOL_DESCRIPTION,
} as const;

/** The size cap of the resident descriptions (characters). Previously CreateWorkflow alone was 34 thousand characters; now all four together must fit within this.*/
const MAX_DESCRIPTION_CHARS = 2_200;

describe("authoring tool descriptions stay short and point at the skill", () => {
  for (const [name, description] of Object.entries(DESCRIPTIONS)) {
    it(`${name}: no facade, no rule book, a skill pointer, under budget`, () => {
      expect(description.length).toBeLessThan(MAX_DESCRIPTION_CHARS);
      // The facade's ambient declarations and the writing-rules list are no longer resent with every request.
      expect(description).not.toContain("declare ");
      expect(description).not.toContain("Authoring rules");
      expect(description).not.toContain("noUncheckedIndexedAccess");
      // Every one names the skill and the Skill tool, and says the gate will reject.
      expect(description).toContain(`\`${DYNAMIC_WORKFLOW_SKILL_NAME}\` skill`);
      expect(description).toContain("Skill tool");
      expect(description).toContain("refused until");
    });
  }
});

// Measured on the desktop: the user said "workflow" outright, yet the model still called Agent. The root cause is a combination of descriptive lies:
// CreateWorkflow described itself as "placeholder / does NOT run anything" (never updated after the engine was wired up),
// while Agent advertised itself for "complex, multi-step tasks", so the model's rational choice was Agent.
describe("CreateWorkflow tool description", () => {
  it("不再自称 placeholder / 不执行", () => {
    const lowered = CREATE_WORKFLOW_TOOL_DESCRIPTION.toLowerCase();
    expect(lowered).not.toContain("placeholder");
    expect(lowered).not.toContain("does not run");
    expect(lowered).not.toContain("not executed");
  });

  it("描述真实执行路径：typecheck → 确认 → 后台 run → 通知", () => {
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("typechecked");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("confirm");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("background");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("notified");
  });

  it("给出 when-to-use，并把「点名即绑定」写进去", () => {
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("When to use");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("工作流");
    // Simple delegation still belongs to Agent: the other half of the shape nudge, to prevent over-triggering.
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("Agent");
  });

  it("点名即绑定是强制的：列出「use a workflow / 使用 workflow」这类措辞，并禁止以「太小」为由改道", () => {
    // An addendum (2026-09-07) to docs/dynamic-workflow/launch.md "Run introspection tools": the original sentence only said
    // "use this tool", and the model would still judge a small task not worth a workflow and go with Agent or do it directly. Three signals are pinned here:
    // a mandatory tone, wording the user would really say out loud, and "size only decides scale and not whether".
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("mandatory");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("use a workflow");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("使用 workflow");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("too small");
  });

  // User ruling 2026-09-16: a workflow can only be started by \`/workflow\` or an explicit request, and the model may not decide on its own to open one.
  it("只按点名路由：没有编排场景那一条，有明确的否定规则和替代动作", () => {
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).not.toContain("Multi-subagent orchestration");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).not.toContain("deterministic control flow");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain(
      "Without such an explicit request, do not start a workflow",
    );
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain(
      "delegate with the Agent tool or do the work yourself",
    );
  });

  // The routing rule stays in the description and not in the skill: it decides "whether to call this tool at all", and has to be read before the skill is loaded.
  // The three sources and the loop of "edit the file, then pass it back via path" also keep one sentence: that is the cost of re-pasting scripts that this feature is meant to eliminate
  // (docs/dynamic-workflow/launch.md "Script files"), and it cannot wait until after the skill is loaded to be known.
  it("留下三条来源、path 回路与 AmendWorkflow 的指路，说明 saved 免技能", () => {
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("exactly one source");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("`saved`");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("resubmit with `path`");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("never paste the script again");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain("call AmendWorkflow instead");
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).toContain(
      "running a saved workflow by name is exempt",
    );
    expect(CREATE_WORKFLOW_TOOL_DESCRIPTION).not.toContain("resume_from");
  });
});

// docs/dynamic-workflow/launch.md "What the model is told": the routing for amend (fix, extend, change midway through a run, change only
// the settings, and resume belongs to Resume) stays in the description; the cache, the three-state fields, script_unchanged and the confirmation rules are in the skill.
describe("AmendWorkflow tool description", () => {
  it("说清何时修订而不是重建、不要先停不要等、只改设定不带脚本、恢复归 ResumeWorkflowRun", () => {
    expect(AMEND_WORKFLOW_TOOL_DESCRIPTION).toContain("supersedes the old one");
    expect(AMEND_WORKFLOW_TOOL_DESCRIPTION).toContain(
      "Never rewrite the workflow from scratch with CreateWorkflow",
    );
    expect(AMEND_WORKFLOW_TOOL_DESCRIPTION).toContain("Do not TaskStop it first");
    expect(AMEND_WORKFLOW_TOOL_DESCRIPTION).toContain("neither `path` nor `script`");
    expect(AMEND_WORKFLOW_TOOL_DESCRIPTION).toContain("ResumeWorkflowRun");
    // The boundary of the gate is written in the description: only an amend that carries a script needs the skill.
    expect(AMEND_WORKFLOW_TOOL_DESCRIPTION).toContain("a settings-only call is not");
    expect(AMEND_WORKFLOW_TOOL_DESCRIPTION).not.toContain("in flight starts again");
  });

  // Link 4 (docs/design/v2/tool/00-tool-change-chain.md): the provider-visible copy must really be
  // projected out through ToolRegistry.toContracts(), otherwise the model cannot see a changed description.
  it("经 ToolRegistry.toContracts() 投影给模型", () => {
    const registry = createToolRegistry();
    registry.register(amendWorkflowToolEntry);
    const contract = registry.toContracts().find((entry) => entry.name === "AmendWorkflow");
    expect(contract?.description).toContain("Do not TaskStop it first");
    expect(contract?.description).toContain(`\`${DYNAMIC_WORKFLOW_SKILL_NAME}\` skill`);
  });
});

// docs/dynamic-workflow/launch.md "\`SaveWorkflow\`": the one rule that must be seen before deciding whether to call:
// never save on your own initiative, which stays in the description.
describe("SaveWorkflow tool description", () => {
  it("常驻「绝不主动保存」，并点名 script_path 是不重吐脚本的那条路", () => {
    expect(SAVE_WORKFLOW_TOOL_DESCRIPTION).toContain("NEVER call this tool unsolicited");
    expect(SAVE_WORKFLOW_TOOL_DESCRIPTION).toContain("suggest saving it in one sentence and wait");
    expect(SAVE_WORKFLOW_TOOL_DESCRIPTION).toContain("`script_path`");
  });
});

describe("facade prose", () => {
  it("不再把 declare 措辞写成作者指引", () => {
    // The facade prose used to say "an interface declared in this script", which together with the ambient
    // \`declare\`s above formed a lure stronger than the old RULES wording. The prose may change, and the keywords may not.
    expect(FACADE_DTS).not.toContain("declared in");
    expect(FACADE_DTS).toContain("an interface you define in");
    expect(FACADE_DTS).toContain('no "declare" modifier');
  });

  it("ambient declare 关键字仍然完整（编译器要的真 d.ts）", () => {
    // Prose rewrites must not touch the keywords: these are the precondition for the facade, as a .d.ts, being fed into the virtual host by createWorkflowProgram,
    // and missing one means a compile-time API gap.
    //
    // The expected count is **derived** from the list below, and is not a magic number. The hard-coded 8 used to become an edit that had to be synced every time a primitive was added,
    // while what it guards against is really "a prose rewrite loses one of the declares":
    // the derived count guards just as well, and one more besides: a new declaration missing from the list is also caught.
    const declarations = [
      "declare interface Node<T>",
      "declare interface AgentPersona",
      "declare interface Agent",
      "declare function agent(",
      "declare const args",
      // docs/dynamic-workflow/authoring.md "The run's identity": the run identity, a facade value just like args.
      "declare const run",
      "declare function log(",
      "declare function report(",
      // docs/dynamic-workflow/authoring.md "Declaring a dashboard": content members + the spec of the four preset dashboards.
      "declare interface ArtifactRef",
      "declare interface ArtifactOptions",
      "declare interface ArtifactFileOptions",
      "declare interface ArtifactField",
      "declare interface ChartSpec",
      "declare interface TableSpec",
      "declare interface MetricsSpec",
      "declare interface BoardSpec",
      "declare const artifact",
      "declare function phase(",
      "declare interface GrepMatch",
      "declare const files",
      "declare interface GitStatus",
      "declare interface GitCommit",
      "declare const git",
      "declare interface WorldRunResult",
      "declare const world",
      // docs/dynamic-workflow/authoring.md "Streams: \`channel\` and \`future\`": the facade/dts-stream.ts section.
      "declare interface Channel<T>",
      "declare function channel<T>(",
      "declare function future<T>(",
      // docs/dynamic-workflow/authoring.md "Choosing a model per subagent": the facade/dts-model.ts section.
      "declare class ModelRef",
      "declare function model(",
      // docs/dynamic-workflow/authoring.md "Holes: \`hole<T>()\`": three overloads (prompt / function body / both).
      "declare function hole<T>(name: string, prompt?: string): Promise<T>;",
      "declare function hole<T>(name: string, body: () => Promise<T>): Promise<T>;",
      "declare function hole<T>(name: string, prompt: string, body: () => Promise<T>): Promise<T>;",
    ];
    const keywords = FACADE_DTS.match(/^declare /gm) ?? [];
    expect(keywords).toHaveLength(declarations.length);
    for (const decl of declarations) {
      expect(FACADE_DTS).toContain(decl);
    }
  });
});

describe("Agent tool description", () => {
  it("在 When to use 里交叉指向 CreateWorkflow", () => {
    const description = agentToolEntry.metadata.description ?? "";
    expect(description).toContain("When to use");
    expect(description).toContain("工作流");
    expect(description).toContain("CreateWorkflow");
    // The reverse pointer is likewise in a mandatory tone: Agent must not accept a request that names a workflow on the grounds that the task is small.
    expect(description).toContain("mandatory");
    expect(description).toContain("use a workflow");
  });
});

// This used to also assert that the task-behavior system prompt section carried the same routing rule. Upstream 4eea9c1d00
// (align provider-visible prompt content) deleted the locally authored task-behavior /
// communication-style / risk-actions sections wholesale, and reversely asserts in context-builder.test.ts
// \`not.toContain("# Task Behavior")\`: that landing spot no longer exists and must not be rebuilt. The routing signal is now carried only
// by the two tool descriptions above (CreateWorkflow's self-description + Agent's reverse pointer), and both are asserted in this file.
