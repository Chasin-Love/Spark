import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSqliteSessionStore } from "@spark/adapters/storage";
import {
  CREATE_WORKFLOW_TOOL_NAME,
  DYNAMIC_WORKFLOW_SKILL_NAME,
  SESSION_ENTRY_DYNAMIC_WORKFLOW_ACTIVATION,
  type ModelRequest,
  type SkillPort,
} from "@spark/contracts";
import { createRegistryBackedTestApp as createSparkApp } from "./helpers/registry-backed-test-app.js";

// The assembly half of DWG-09 (docs/dynamic-workflow/launch.md "On demand: activation"): the `/workflow` expansion point
// (the builtin prompt resolver of create-app.ts) is the activation point, ahead of executeTurn, so the first model
// request of the round the command is typed already carries the ten tools; a prose request is not a trigger.

function toolNames(request: ModelRequest | undefined): string[] {
  return (request?.tools ?? []).map((tool) => tool.name);
}

const USAGE = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
const SKILL_CONTENT_OPEN_TAG = "<skill_content";
const WORKFLOW_COMMAND_TEXT = "/workflow";

/** Make the next model answer call `Skill(dynamic-workflows)`; returns the id of this call. */
function scriptWorkflowSkillCall(script: unknown[], id: string): string {
  script.push({
    finishReason: "tool-calls",
    text: "",
    usage: USAGE,
    toolCalls: [{ id, name: "Skill", input: { skill: DYNAMIC_WORKFLOW_SKILL_NAME } }],
  });
  return id;
}

/** The body of that Skill tool result as the model sees it in later requests. */
function skillResultText(request: ModelRequest | undefined, toolCallId: string): string {
  const message = (request?.messages ?? []).find(
    (candidate) => candidate.role === "tool" && candidate.toolCallId === toolCallId,
  );
  expect(message, `tool result ${toolCallId}`).toBeDefined();
  const content = message?.content;
  return typeof content === "string" ? content : JSON.stringify(content);
}

/** The part before `<skill_content>`: the not-activated hint can only appear here. */
function skillResultPreamble(text: string): string {
  const index = text.indexOf(SKILL_CONTENT_OPEN_TAG);
  expect(index, "skill content wrapper").toBeGreaterThanOrEqual(0);
  return text.slice(0, index);
}

const WORKFLOW_SKILL_METADATA = {
  name: DYNAMIC_WORKFLOW_SKILL_NAME,
  description: "Use when writing a dynamic-workflow script",
  path: "/skills/dynamic-workflows/SKILL.md",
  directory: "/skills/dynamic-workflows",
  rootPath: "/skills",
  scope: "project",
  source: "forge",
  safeToAutoLoad: true,
  frontmatterKeys: ["name", "description"],
  policy: { allowImplicitInvocation: true },
};

/** A skill port knowing only `dynamic-workflows`: an `/expert` sub-session default skill source excludes the builtin catalog, so the test gives it explicitly. */
const WORKFLOW_SKILL_PORT: SkillPort = {
  async discoverSkills() {
    return { skills: [WORKFLOW_SKILL_METADATA], diagnostics: [] } as never;
  },
  async loadSkill() {
    return {
      metadata: WORKFLOW_SKILL_METADATA,
      content: "workflow authoring body",
      baseDirectory: "/skills/dynamic-workflows",
      bytesRead: 23,
      sizeBytes: 23,
      truncated: false,
    } as never;
  },
};

async function withApp(
  runtimeConfig: Record<string, unknown>,
  run: (input: {
    app: Awaited<ReturnType<typeof createSparkApp>>;
    requests: ModelRequest[];
    /** Preset model answers, first in first out; when used up, fall back to a fixed "ok". */
    script: unknown[];
    sessionStore: Awaited<ReturnType<typeof createSqliteSessionStore>>;
  }) => Promise<void>,
  options: { skillPort?: SkillPort } = {},
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "forge-dwf-on-demand-"));
  const sessionStore = await createSqliteSessionStore({ dbPath: ":memory:" });
  const requests: ModelRequest[] = [];
  const script: unknown[] = [];
  try {
    const app = await createSparkApp({
      env: {},
      modelExecutor: {
        async generateText(request) {
          requests.push(request);
          const scripted = script.shift();
          if (scripted !== undefined) return scripted as never;
          return { finishReason: "stop", text: "ok", usage: USAGE } as never;
        },
      },
      runtimeConfig: { workingDirectory: root, ...runtimeConfig },
      sessionStore,
      skipUserConfig: true,
      ...(options.skillPort ? { skillPort: options.skillPort } : {}),
    });
    try {
      await run({ app, requests, script, sessionStore });
    } finally {
      await app.close();
    }
  } finally {
    sessionStore.close();
    await rm(root, { force: true, recursive: true });
  }
}

describe("onDemand：`/workflow` 经输入门面激活工具面（DWG-09）", () => {
  it("激活前没有工作流工具，prose 请求不激活；`/workflow` 那一轮的首个请求就带上，并落 entry", async () => {
    await withApp(
      { dynamicWorkflowEnabled: true, dynamicWorkflowToolsOnDemand: true },
      async ({ app, requests, sessionStore }) => {
        await app.submitPrompt("hello");
        expect(toolNames(requests.at(-1))).not.toContain(CREATE_WORKFLOW_TOOL_NAME);
        // The reverse assertion: the ordinary tool face is complete, missing only those ten workflow tools.
        expect(toolNames(requests.at(-1))).toContain("Read");

        await app.submitPrompt("use a workflow to ship it");
        expect(toolNames(requests.at(-1))).not.toContain(CREATE_WORKFLOW_TOOL_NAME);

        await app.submitPrompt("/workflow ship it");
        const workflowRequest = requests.at(-1);
        expect(toolNames(workflowRequest)).toContain(CREATE_WORKFLOW_TOOL_NAME);
        // The expanded command body reached the model (not the raw "/workflow ship it" as a plain prompt).
        expect(JSON.stringify(workflowRequest)).toContain("Required skills");
        expect(JSON.stringify(workflowRequest)).toContain("ship it");

        const entries = await sessionStore.sessionEntries?.({
          sessionID: app.sessionId,
          type: SESSION_ENTRY_DYNAMIC_WORKFLOW_ACTIVATION,
        });
        expect(entries).toHaveLength(1);
        expect(entries?.[0]?.data).toEqual({ activated: true, source: "command" });

        // Later rounds keep it.
        await app.submitPrompt("thanks");
        expect(toolNames(requests.at(-1))).toContain(CREATE_WORKFLOW_TOOL_NAME);
      },
    );
  });

  it("首轮就是 `/workflow`：激活先于会话落盘，entry 由首次持久化补写", async () => {
    await withApp(
      { dynamicWorkflowEnabled: true, dynamicWorkflowToolsOnDemand: true },
      async ({ app, requests, sessionStore }) => {
        await app.submitPrompt("/workflow ship it");
        expect(toolNames(requests.at(-1))).toContain(CREATE_WORKFLOW_TOOL_NAME);
        const entries = await sessionStore.sessionEntries?.({
          sessionID: app.sessionId,
          type: SESSION_ENTRY_DYNAMIC_WORKFLOW_ACTIVATION,
        });
        expect(entries).toHaveLength(1);
      },
    );
  });

  it("alwaysOn（只有布尔）从首个请求起就带工具，且不写激活 entry", async () => {
    await withApp({ dynamicWorkflowEnabled: true }, async ({ app, requests, sessionStore }) => {
      await app.submitPrompt("hello");
      expect(toolNames(requests.at(-1))).toContain(CREATE_WORKFLOW_TOOL_NAME);
      const entries = await sessionStore.sessionEntries?.({
        sessionID: app.sessionId,
        type: SESSION_ENTRY_DYNAMIC_WORKFLOW_ACTIVATION,
      });
      expect(entries ?? []).toHaveLength(0);
    });
  });

  // 2026-11: with onDemand not activated, the model could still see the `dynamic-workflows` skill, and after reading the body was asked to call CreateWorkflow,
  // while those ten tools were not registered. The Skill tool result now carries a hint at this moment, asking the model to have the user send `/workflow`.
  it("未激活时 Skill(dynamic-workflows) 的结果带 `/workflow` 提示，且不激活；激活后再加载不带", async () => {
    await withApp(
      { dynamicWorkflowEnabled: true, dynamicWorkflowToolsOnDemand: true },
      async ({ app, requests, script }) => {
        const deferredCallId = scriptWorkflowSkillCall(script, "skill-deferred");
        await app.submitPrompt("use a workflow to ship it");
        const deferred = skillResultText(requests.at(-1), deferredCallId);
        expect(skillResultPreamble(deferred)).toContain(WORKFLOW_COMMAND_TEXT);
        // A prose request + loading the skill are not triggers: the tool face stays as it was.
        expect(toolNames(requests.at(-1))).not.toContain(CREATE_WORKFLOW_TOOL_NAME);

        const activatedCallId = scriptWorkflowSkillCall(script, "skill-activated");
        await app.submitPrompt("/workflow ship it");
        expect(toolNames(requests.at(-1))).toContain(CREATE_WORKFLOW_TOOL_NAME);
        const activated = skillResultText(requests.at(-1), activatedCallId);
        expect(skillResultPreamble(activated)).toBe("");
      },
    );
  });

  // Review CR-01 round 2: an `/expert` sub-session (workflow_child) expands the parent config wholesale, born unactivated under onDemand, and has no
  // `/workflow` entry. When it loads this skill it must get the sub-session version of the hint, and CreateWorkflow stays unavailable.
  it("onDemand 下 /expert 子会话加载该技能：提示让它报告父代理，不承诺本会话激活", async () => {
    await withApp(
      { dynamicWorkflowEnabled: true, dynamicWorkflowToolsOnDemand: true },
      async ({ app, requests, script }) => {
        const callId = scriptWorkflowSkillCall(script, "skill-expert-child");
        // Whether the flow can finish is not what is verified here: only that the sub-session sent a request carrying this tool result.
        await app.runExpertWorkflow({ task: "use a workflow" }).catch(() => undefined);
        const withResult = requests.find((request) =>
          (request.messages ?? []).some(
            (message) => message.role === "tool" && message.toolCallId === callId,
          ),
        );
        const preamble = skillResultPreamble(skillResultText(withResult, callId));
        expect(preamble).toMatch(/parent agent/i);
        expect(preamble).toMatch(/will not become available/i);
        expect(preamble).not.toMatch(/tell the user/i);
        expect(preamble).not.toMatch(/the tools appear after that/i);
        // The hint does not loosen permissions to redeem itself: the sub-session tool face still has no CreateWorkflow.
        expect(toolNames(withResult)).toContain("Skill");
        expect(toolNames(withResult)).not.toContain(CREATE_WORKFLOW_TOOL_NAME);
      },
      { skillPort: WORKFLOW_SKILL_PORT },
    );
  });

  it("alwaysOn：Skill(dynamic-workflows) 的结果不带提示", async () => {
    await withApp({ dynamicWorkflowEnabled: true }, async ({ app, requests, script }) => {
      const callId = scriptWorkflowSkillCall(script, "skill-always-on");
      await app.submitPrompt("use a workflow to ship it");
      expect(skillResultPreamble(skillResultText(requests.at(-1), callId))).toBe("");
    });
  });
});
