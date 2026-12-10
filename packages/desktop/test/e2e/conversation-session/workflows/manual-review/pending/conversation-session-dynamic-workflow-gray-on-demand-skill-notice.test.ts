import {
  getLatestUpstreamToolResultByToolCallId,
  getUpstreamRequestToolNames,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import { readDynamicWorkflowGrayMockStatus } from "#e2e/helpers/dynamic-workflow-gray";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import {
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

// The "工作流工具未激活" (workflow tools not activated) notice under the onDemand gray tier (docs/dynamic-workflow/launch.md, "On demand: activation"
// 's "What the model is told"). When the user asks for a workflow in plain text, the model can see the `dynamic-workflows` skill and will load it,
// while the ten workflow tools are not registered yet; the Skill tool result carries a notice at this moment, telling the model to ask the user to send `/workflow`.
//
// case-local replay decides only the model answers (calling Skill, wrap-up text); the gray issue, skill loading, presence of the notice and `/workflow` activation
// all go through the product chain, and the assertions read the real tool results and tool surface sent to the model. The filename contains the on-demand fragment to get the `onDemand` tier.

/** The ten tools governed by the gray gate (the same list as DWO-01..04). */
const WORKFLOW_TOOL_NAMES = [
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
const SKILL_CONTENT_OPEN_TAG = "<skill_content";
const WORKFLOW_COMMAND_TEXT = "/workflow";
const DEFERRED_SKILL_CALL_ID = "toolu_dwo_s1_skill";
const ACTIVATED_SKILL_CALL_ID = "toolu_dwo_s2_skill";
const DEFERRED_ASK_MARKER = "E2E_DWO_S1_ASK";
const ACTIVATED_ASK_MARKER = "E2E_DWO_S2_ASK";

/** Wait for this Skill call's result to be sent to the model with the following request, returning the part of the result before `<skill_content>`. */
async function readSkillResultPreamble(toolCallId: string): Promise<string> {
  await browser.waitUntil(
    async () => (await getLatestUpstreamToolResultByToolCallId(toolCallId)) !== null,
    { timeout: 60_000, timeoutMsg: `模型请求里没有 ${toolCallId} 的工具结果` },
  );
  const result = await getLatestUpstreamToolResultByToolCallId(toolCallId);
  if (!result) throw new Error(`没有读到 ${toolCallId} 的工具结果`);
  expect(result.isError).toBe(false);
  const wrapperIndex = result.content.indexOf(SKILL_CONTENT_OPEN_TAG);
  // The skill body did load: the notice is prepended to the body, not replacing it.
  expect(wrapperIndex).toBeGreaterThanOrEqual(0);
  return result.content.slice(0, wrapperIndex);
}

async function readWorkflowToolNames(askMarker: string): Promise<string[]> {
  const query = { lastUserMessageIncludes: [askMarker] };
  await waitForUpstreamRequest(query, `${askMarker}: 没有捕获到模型请求`);
  const names = await getUpstreamRequestToolNames(query);
  // Positive control: the request does carry the tool surface.
  expect(names).toContain("Skill");
  return names.filter((name) => WORKFLOW_TOOL_NAMES.includes(name));
}

describe("动态工作流灰度 · onDemand · 技能加载时的未激活提示", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWO-05 文字要求工作流：Skill 结果带 /workflow 提示且不激活；/workflow 之后再加载不带提示", async function () {
    this.timeout(240_000);

    const status = await readDynamicWorkflowGrayMockStatus();
    expect(status.scenario).toBe("onDemand");
    await browser.waitUntil(
      async () => (await readDynamicWorkflowGrayMockStatus()).configRequests > 0,
      { timeout: 60_000, timeoutMsg: "Host 没有向 case-local 配置网关请求 /client/configs" },
    );

    // Not activated: the user names workflows only in text, the model loads the skill.
    await sendV4Prompt(`${DEFERRED_ASK_MARKER} 请使用工作流处理这件事。`);
    await waitForV4AssistantMessageContaining("E2E_DWO_S1_OK", 60_000);
    await waitForV4Pane((pane) => !pane.canStop, "未激活那一轮没有结束", 60_000);
    expect(await readSkillResultPreamble(DEFERRED_SKILL_CALL_ID)).toContain(WORKFLOW_COMMAND_TEXT);
    // Neither a text request nor loading the skill is an activation trigger.
    expect(await readWorkflowToolNames(DEFERRED_ASK_MARKER)).toEqual([]);
    const { sessionId } = await getV4PaneSnapshot();
    if (!sessionId || sessionId === "draft") throw new Error("未激活那一轮没有真实 sessionId");

    // Send /workflow in the same session as the notice suggests: the tool surface activates, and loading the same skill again no longer carries the notice.
    await sendV4Prompt(`/workflow ${ACTIVATED_ASK_MARKER} 处理这件事`);
    await waitForV4AssistantMessageContaining("E2E_DWO_S2_OK", 60_000);
    await waitForV4Pane((pane) => !pane.canStop, "/workflow 那一轮没有结束", 60_000);
    expect((await getV4PaneSnapshot()).sessionId).toBe(sessionId);
    const activatedNames = await readWorkflowToolNames(ACTIVATED_ASK_MARKER);
    expect(WORKFLOW_TOOL_NAMES.filter((name) => !activatedNames.includes(name))).toEqual([]);
    expect(await readSkillResultPreamble(ACTIVATED_SKILL_CALL_ID)).toBe("");
  });
});
