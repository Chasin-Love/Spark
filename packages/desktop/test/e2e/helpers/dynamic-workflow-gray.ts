import {
  TID_AUTOMATIONS_PAGE_TAB,
  TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_ITEM,
  TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_TRIGGER,
  type DynamicWorkflowMode,
} from "@spark/shared";
import {
  TID_AUTOMATIONS_OPEN,
  TID_CHAT_ATTACHMENT_BUTTON,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  TID_V4_COMPOSER_INPUT,
  testId,
} from "@spark/shared/test-ids";
import {
  clickTestIdByDom,
  clickTestIdByWebDriver,
  setInputValueByTestIdDom,
} from "./desktop-app.js";
import { sel } from "./selectors.js";
import { getV4SlashOptionIds, hasV4SlashPanel } from "./v4-conversation.js";
import {
  getUpstreamRequestToolContract,
  getUpstreamRequestToolNames,
  waitForUpstreamRequest,
} from "./conversation-session-network.js";
import {
  DYNAMIC_WORKFLOW_CONFIG_MOCK_STATUS_PATH,
  type DynamicWorkflowConfigMockStatus,
} from "./dynamic-workflow-config-mock-server.js";

// Shared locating and observation primitives for dynamic workflow gray release DWG-08. The two tier specs (disabled / alwaysOn)
// do the same set of actions with opposite assertions, so the locating logic is written once, avoiding two copies drifting apart.
// Contract: docs/dynamic-workflow/launch.md, "Gray release: the `dynamicWorkflow` feature key".

/** The container selector of the input box `+` panel (ChatPromptActionMenu), same source as the PLUS cases. */
export const PLUS_MENU_PANEL_SELECTOR = '[data-trigger="+"]';

/** The candidate id of the target command in the `/` panel; must be present even with the gray release off, the positive control that the catalog arrived. */
export const SLASH_GOAL_OPTION_ID = "slash:goal";
/** The candidate id of the workflow command in the `/` panel; the whole entry is removed when the gray release is off. */
export const SLASH_WORKFLOW_OPTION_ID = "slash:workflow";
/** The option ids of the target / workflow "add" items in the `+` panel. */
export const PLUS_GOAL_OPTION_ID = "add-goal";
export const PLUS_WORKFLOW_OPTION_ID = "add-workflow";

/** The automation page content container; present in both tiers, used to tell "the page did not render" from "the tab is absent". */
export const AUTOMATIONS_CONTENT_SELECTOR = "[data-automations-content]";

export function automationsPageTabTestId(tab: "automation" | "workflow"): string {
  return testId(TID_AUTOMATIONS_PAGE_TAB, tab);
}

/** Read the case-local config gateway's observation endpoint, proving the Host really fetched the gray-release snapshot from this mock. */
export async function readDynamicWorkflowGrayMockStatus(): Promise<DynamicWorkflowConfigMockStatus> {
  const origin = process.env.SPARK_TEST_BASE_URL;
  if (!origin) throw new Error("缺少动态工作流灰度的 case-local 配置网关");
  const response = await fetch(new URL(DYNAMIC_WORKFLOW_CONFIG_MOCK_STATUS_PATH, origin));
  return (await response.json()) as DynamicWorkflowConfigMockStatus;
}

export async function setComposerDraft(text: string): Promise<void> {
  await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, text, {
    stabilizeLexicalCaretAtEnd: true,
  });
}

/**
 * Open the `/` panel and wait for the CLI catalog to arrive: what is awaited is `goal`, which is not part of the gray release and must appear in both tiers.
 * Using it as the barrier, the later presence / absence assertions on `workflow` do not degrade into "the catalog has not arrived yet".
 */
export async function openSlashPanelWithCatalogReady(timeout = 30000): Promise<string[]> {
  await setComposerDraft("/");
  await browser.waitUntil(
    async () =>
      (await hasV4SlashPanel()) && (await getV4SlashOptionIds()).includes(SLASH_GOAL_OPTION_ID),
    {
      timeout,
      timeoutMsg: `slash 面板没有出现 catalog 屏障候选项: ${SLASH_GOAL_OPTION_ID}`,
    },
  );
  return await getV4SlashOptionIds();
}

export async function closeSlashPanel(): Promise<void> {
  await browser.keys("Escape");
  await setComposerDraft("");
}

/** Open the `+` panel under an empty draft. The menu snapshots the catalog at the moment it opens, so the catalog must be ready before calling. */
export async function openPlusMenu(): Promise<void> {
  await clickTestIdByDom(TID_CHAT_ATTACHMENT_BUTTON, {
    timeoutMsg: "输入框没有出现 + 入口",
  });
  await $(PLUS_MENU_PANEL_SELECTOR).waitForDisplayed();
}

export async function closePlusMenu(): Promise<void> {
  await browser.keys("Escape");
  await $(PLUS_MENU_PANEL_SELECTOR).waitForDisplayed({ reverse: true });
}

/** The option ids of all "add" items in the `+` panel, in DOM order. */
export async function readPlusMenuAddOptionIds(): Promise<string[]> {
  return await browser.execute(
    (selector) =>
      Array.from(document.querySelectorAll(`${selector} [data-option-id^="add-"]`)).map(
        (element) => element.getAttribute("data-option-id") ?? "",
      ),
    PLUS_MENU_PANEL_SELECTOR,
  );
}

/** Enter the automation page from the sidebar, and wait for the page content container to render. */
export async function openAutomationsPage(): Promise<void> {
  // Reason: the sidebar DOM stays mounted behind the settings page; a direct DOM click would hit an entry invisible to the user with the settings mask still up.
  // Return from settings to the workspace first, then enter the automation page along the real pointer path.
  const settings = $(sel(TID_SETTINGS_PAGE));
  if (await settings.isDisplayed()) {
    await clickTestIdByWebDriver(TID_SETTINGS_BACK_BUTTON);
    await settings.waitForDisplayed({ reverse: true });
  }
  await clickTestIdByWebDriver(TID_AUTOMATIONS_OPEN, {
    timeoutMsg: "侧栏没有出现自动化入口",
  });
  await $(AUTOMATIONS_CONTENT_SELECTOR).waitForDisplayed({
    timeout: 30000,
    timeoutMsg: "自动化页内容没有渲染",
  });
}

export function hasTestIdInDom(target: string): Promise<boolean> {
  return browser.execute(
    (current) =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).some(
        (element) => element.dataset.testid === current,
      ),
    target,
  );
}

/**
 * Keep asserting that a test id does not appear during an observation window.
 * Gray-release-off is an "absent" assertion: a one-shot snapshot cannot tell "turned off" from "not rendered yet",
 * so it must be observed for a while after the barrier, confirming it will not arrive late.
 */
export async function expectTestIdAbsentThroughout(
  target: string,
  { windowMs = 3000, intervalMs = 200 }: { windowMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const deadline = Date.now() + windowMs;
  while (Date.now() < deadline) {
    if (await hasTestIdInDom(target)) {
      throw new Error(`灰度关闭时不应出现的 test id 迟到出现: ${target}`);
    }
    await browser.pause(intervalMs);
  }
}

/** Open Settings > Agent Capabilities > Behavior & Tools (the section holding the dynamic workflow mode row, launch.md "The user's choice"). */
export async function openAgentBehaviorSettings(): Promise<void> {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, {
    timeout: 15000,
    timeoutMsg: "没有找到设置入口按钮",
  });
  await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "agentBehavior"), {
    timeout: 15000,
    timeoutMsg: "设置页没有出现行为与工具分区入口",
  });
}

/** Open the mode dropdown and read whether each option carries a "default" label (by the option's test id suffix). */
export async function openDynamicWorkflowModeSelect(): Promise<void> {
  await clickTestIdByWebDriver(TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_TRIGGER, {
    timeout: 15000,
    timeoutMsg: "动态工作流模式下拉触发器没有出现",
  });
  await $(sel(testId(TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_ITEM, "alwaysOn"))).waitForDisplayed({
    timeout: 15000,
    timeoutMsg: "动态工作流模式下拉没有展开",
  });
}

export async function selectDynamicWorkflowMode(mode: DynamicWorkflowMode): Promise<void> {
  await openDynamicWorkflowModeSelect();
  await clickTestIdByDom(testId(TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_ITEM, mode), {
    timeout: 15000,
    timeoutMsg: `动态工作流模式选项没有出现: ${mode}`,
  });
}

export function readDynamicWorkflowModeTriggerText(): Promise<string> {
  return $(sel(TID_SETTINGS_DYNAMIC_WORKFLOW_MODE_TRIGGER)).getText();
}

// onDemand tool-surface observation: shared by DWO (server issues onDemand) and DWG-24 (request failure serves onDemand),
// reading the real model requests sent, see launch.md "On demand: activation".

/**
 * The ten tools gated by the gray release. Fix reason: `ListModels` left the gray-release gate as of fc7ade7f4e (2026-11-04),
 * and with session control present even an inactivated session carries it (launch.md "The ten tools"); still counting it as a workflow tool,
 * the turn before activation would be misjudged as failed.
 */
export const DYNAMIC_WORKFLOW_TOOL_NAMES = [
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
/** The sub-agent tools named by two docs; the CreateWorkflow line in the descriptions returns with activation. */
const DELEGATION_TOOL_NAMES = ["Agent", "Task"];
const CREATE_WORKFLOW_TOKEN = "CreateWorkflow";

/** The tool surface actually carried by the first main-model request whose last user message contains `askMarker`. */
async function readWorkflowToolSurface(askMarker: string) {
  const query = { lastUserMessageIncludes: [askMarker] };
  await waitForUpstreamRequest(query, `${askMarker}: 没有捕获到模型请求`);
  const names = await getUpstreamRequestToolNames(query);
  const descriptions = new Map<string, string>();
  for (const name of DELEGATION_TOOL_NAMES) {
    const contract = await getUpstreamRequestToolContract(query, name);
    if (contract) descriptions.set(name, JSON.stringify(contract));
  }
  return { names, descriptions };
}

/** Not activated: the request carries a tool surface (there is Agent), but no workflow tools, and the Agent/Task descriptions have no CreateWorkflow line. */
export async function expectDeferredWorkflowToolSurface(askMarker: string): Promise<void> {
  const { names, descriptions } = await readWorkflowToolSurface(askMarker);
  expect(names).toContain("Agent");
  expect(names.filter((name) => DYNAMIC_WORKFLOW_TOOL_NAMES.includes(name))).toEqual([]);
  for (const [name, description] of descriptions) {
    expect(`${askMarker}/${name}:${description.includes(CREATE_WORKFLOW_TOKEN)}`).toBe(
      `${askMarker}/${name}:false`,
    );
  }
}

/** Activated: all ten workflow tools are present, and the Agent/Task descriptions carry the CreateWorkflow line. */
export async function expectActivatedWorkflowToolSurface(askMarker: string): Promise<void> {
  const { names, descriptions } = await readWorkflowToolSurface(askMarker);
  expect(DYNAMIC_WORKFLOW_TOOL_NAMES.filter((name) => !names.includes(name))).toEqual([]);
  expect(descriptions.has("Agent")).toBe(true);
  for (const [name, description] of descriptions) {
    expect(`${askMarker}/${name}:${description.includes(CREATE_WORKFLOW_TOKEN)}`).toBe(
      `${askMarker}/${name}:true`,
    );
  }
}
