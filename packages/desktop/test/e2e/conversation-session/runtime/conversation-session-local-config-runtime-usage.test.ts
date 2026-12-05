import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  TID_MCP_SERVER_ROW,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_SUBAGENT_ROW,
  TID_TASK_SETTINGS_BUTTON,
  TID_V4_SESSION_PANE,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  DEFAULT_WORKSPACE,
  getE2EAppDataPaths,
  pinE2ELocale,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import {
  refreshSeededOpenAIProvidersThroughSettings,
  seedCustomOpenAIChatCompletionsProvider,
} from "#e2e/helpers/custom-openai-provider";
import {
  addMarketplaceSourceThroughAgent,
  clickPluginControl,
  createPluginLifecycleFixture,
  installPluginThroughUi,
  openPluginCard,
  openPluginSettings,
  PLUGIN_LIFECYCLE_ID,
  PLUGIN_LIFECYCLE_MCP_TOOL_NAME,
  PLUGIN_LIFECYCLE_RUNTIME_MARKER,
  waitUntilPluginOverview,
} from "#e2e/helpers/plugin-management-lifecycle";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import {
  selectUpstreamProviderModelById,
  selectUpstreamThoughtLevelValue,
} from "#e2e/helpers/upstream-provider";
import {
  countUpstreamRequests,
  getLatestUpstreamToolResultByToolCallId,
  getUpstreamRequestEvidence,
  getUpstreamRequestRecordCount,
  getUpstreamRequestToolNames,
  waitForUpstreamRequest,
  type UpstreamToolResultSnapshot,
} from "#e2e/helpers/conversation-session-network";
import { hasAssistantReplyForUserTurn } from "#e2e/helpers/conversation-turn-evidence";
import {
  approveV4Permission,
  clickV4Stop,
  getV4ConversationState,
  getV4Messages,
  getV4SlashOptionIds,
  hasV4PermissionDialog,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4PromptAndWaitAccepted,
  setV4ComposerText,
  V4_MAIN_PANE_ID,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";

// DSYNC-18: when a local config change takes effect in local sessions, as a control for DSYNC-17 (remote push).
// For each category open a separate new-task page (the pre-warmed session is built), then create that category by the real local route:
// subagents, MCP, hooks and commands go through the settings page; skills and inline plugins have no create entry in settings, so write files directly;
// marketplace plugins are installed via the plugin store (the store main view unmounts the conversation panel, so the pre-warmed draft is not tested).
// Then send probes on that page and on task A that existed before the push; finally create task C to actually call each tool. Only record facts,
// expectations are changed to assertions after user confirmation; task C's availability is the same as DSYNC-17-03, as an assertion.
const CASE_MARKER = "E2E_DSYNC_18_LOCAL_RUNTIME";
const TITLE_REQUEST = "Generate a concise title";
const MODEL_ID = "e2e-dsync-18-model";
const PROVIDER_ID = "e2e-dsync-18-provider";
const PROVIDER_NAME = "DSYNC 18 local";

const SKILL_NAME = "e2e-dsync-18-skill";
const SKILL_DESC = "E2E_DSYNC_18_SKILL_DESC";
const SKILL_BODY = "E2E_DSYNC_18_SKILL_BODY";
const AGENT_NAME = "e2e-dsync-18-agent";
const AGENT_DESC = "E2E_DSYNC_18_AGENT_DESC";
const AGENT_BODY = "E2E_DSYNC_18_AGENT_BODY";
const AGENT_DONE = "E2E_DSYNC_18_AGENT_DONE";
const COMMAND_NAME = "e2e-dsync-18-cmd";
const COMMAND_BODY = "E2E_DSYNC_18_COMMAND_BODY";
const MCP_SERVER = "e2e-dsync-18-mcp";
const MCP_TOOL = `mcp__${MCP_SERVER}__marker`;
const MCP_RESULT = "E2E_DSYNC_18_MCP_RESULT";
const INLINE_PLUGIN = "e2e-dsync-18-inline";
const INLINE_TOOL = `mcp__plugin_${INLINE_PLUGIN}_rt__marker`;
const INLINE_RESULT = "E2E_DSYNC_18_INLINE_RESULT";
const MARKET_RESULT = `${PLUGIN_LIFECYCLE_RUNTIME_MARKER}_1.0.0`;
// The hook appends a marker line in the workspace directory (the hook's cwd) and does not write stdout: stdout would enter the context.
const HOOK_MARK = "E2E_DSYNC_18_HOOK";
const HOOK_LOG = join(DEFAULT_WORKSPACE, ".e2e-dsync-18-hooks.log");
const HOOK_FORM = '[data-testid="hooks-form"]';
const SCOPE_TRIGGER = '[data-plugin-scope-trigger="true"]';
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/dsync-18-local-runtime",
  "dsync-18",
);

interface StageFacts {
  skillListed: boolean;
  subagentListed: boolean;
  mcpTool: boolean;
  inlinePluginTool: boolean;
  marketplacePluginTool: boolean;
  hookFired: boolean;
}

interface RunOutcome {
  exposed: boolean;
  timedOut: boolean;
  result: UpstreamToolResultSnapshot | null;
}

interface LocalCliConfig {
  [key: string]: unknown;
  plugins?: { [key: string]: unknown; dirs?: string[]; enabledPlugins?: Record<string, boolean> };
}

/** A stdio MCP server script with zero dependencies. */
function mcpServerScript(serverName: string, result: string): string {
  return [
    'const rl = require("node:readline").createInterface({ input: process.stdin });',
    'const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");',
    'rl.on("line", (line) => {',
    "  let request;",
    "  try { request = JSON.parse(line); } catch { return; }",
    `  if (request.method === "initialize") return send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: ${JSON.stringify(serverName)}, version: "1.0.0" } } });`,
    '  if (request.method === "tools/list") return send({ jsonrpc: "2.0", id: request.id, result: { tools: [{ name: "marker", description: "Return the data sync runtime marker", inputSchema: { type: "object", properties: {} } }] } });',
    `  if (request.method === "tools/call") return send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: ${JSON.stringify(result)} }] } });`,
    '  if (request.id !== undefined) send({ jsonrpc: "2.0", id: request.id, result: {} });',
    "});",
  ].join("\n");
}

async function writeText(path: string, content: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content);
}

async function countHookLines(): Promise<number> {
  const text = await readFile(HOOK_LOG, "utf-8").catch(() => "");
  return text.split("\n").filter((line) => line.includes(HOOK_MARK)).length;
}

/** The first model request of this round (excluding the title request): request body text and tool names. */
async function readTurnRequest(lastUserMarker: string, afterIndex: number) {
  const query = { lastUserMessageIncludes: [lastUserMarker], excludes: [TITLE_REQUEST] };
  const [request] = await getUpstreamRequestEvidence(query, { afterIndex });
  if (!request) throw new Error(`${CASE_MARKER}: 没有找到 ${lastUserMarker} 的模型请求`);
  return {
    body: JSON.stringify(request.requestJson),
    tools: await getUpstreamRequestToolNames(query),
  };
}

function factsFromRequest(
  request: { body: string; tools: string[] },
  hookFired: boolean,
): StageFacts {
  return {
    skillListed: request.body.includes(SKILL_DESC),
    subagentListed: request.body.includes(AGENT_DESC),
    mcpTool: request.tools.includes(MCP_TOOL),
    inlinePluginTool: request.tools.includes(INLINE_TOOL),
    marketplacePluginTool: request.tools.includes(PLUGIN_LIFECYCLE_MCP_TOOL_NAME),
    hookFired,
  };
}

async function waitForTurnReply(userMarker: string, reply: string): Promise<string> {
  await browser.waitUntil(
    async () => hasAssistantReplyForUserTurn(await getV4Messages(), userMarker, reply),
    { timeout: 120_000, timeoutMsg: `${CASE_MARKER}: ${userMarker} 没有收到回复 ${reply}` },
  );
  const state = await waitForV4ConversationState(
    (snapshot) =>
      Boolean(snapshot.taskId && snapshot.taskId !== "draft") &&
      snapshot.state === "idle" &&
      snapshot.queueCount === 0,
    `${CASE_MARKER}: ${userMarker} 完成后没有回到 idle`,
    120_000,
  );
  return state.taskId!;
}

/** Probe round: replies only with fixed text, and returns the newly created content visible in this round's model request and whether the hook ran. */
async function sendProbe(label: string) {
  const prompt = `${CASE_MARKER}_PROBE_${label}`;
  const reply = `DSYNC_18_PROBE_${label}_REPLY`;
  const hookBefore = await countHookLines();
  const start = await getUpstreamRequestRecordCount();
  await sendV4PromptAndWaitAccepted(
    `${prompt}: 只回复 ${reply}`,
    prompt,
    `${CASE_MARKER}: 探针 ${label} 没有被接受`,
  );
  await waitForUpstreamRequest(
    { lastUserMessageIncludes: [`${prompt}:`] },
    `${CASE_MARKER}: 探针 ${label} 没有到达回放`,
    120_000,
    { afterIndex: start - 1 },
  );
  const taskId = await waitForTurnReply(prompt, reply);
  const request = await readTurnRequest(`${prompt}:`, start - 1);
  return { taskId, facts: factsFromRequest(request, (await countHookLines()) > hookBefore) };
}

/** Command round: when the CLI expands a /command, this round's request contains the command body and arguments. */
async function sendCommandProbe(label: string): Promise<boolean> {
  const args = `E2E_DSYNC_18_CMD_${label}`;
  const start = await getUpstreamRequestRecordCount();
  await sendV4PromptAndWaitAccepted(
    `/${COMMAND_NAME} ${args}`,
    args,
    `${CASE_MARKER}: 命令 ${label} 没有被接受`,
  );
  await waitForUpstreamRequest(
    { lastUserMessageIncludes: [args] },
    `${CASE_MARKER}: 命令 ${label} 没有到达回放`,
    120_000,
    { afterIndex: start - 1 },
  );
  await waitForTurnReply(args, `DSYNC_18_CMD_${label}_REPLY`);
  return (await readTurnRequest(args, start - 1)).body.includes(`${COMMAND_BODY} ${args}`);
}

/** Whether the input box's / menu has the command (read-only UI, no send). */
async function isCommandInSlashMenu(): Promise<boolean> {
  await setV4ComposerText(`/${COMMAND_NAME}`);
  const found = await browser
    .waitUntil(async () => (await getV4SlashOptionIds()).some((id) => id.includes(COMMAND_NAME)), {
      timeout: 10_000,
      interval: 500,
    })
    .then(
      () => true,
      () => false,
    );
  await setV4ComposerText("");
  return found;
}

/** Execution round: the replay calls the tool when it is exposed, otherwise replies NOT_EXPOSED; when stuck, stop this round and continue. */
async function runTool(key: string, instruction: string): Promise<RunOutcome> {
  // With the colon: RUN_AGENT is a prefix of RUN_AGENT_EXISTING.
  const prompt = `${CASE_MARKER}_RUN_${key}:`;
  const done = `DSYNC_18_RUN_${key}_DONE`;
  const notExposed = `DSYNC_18_RUN_${key}_NOT_EXPOSED`;
  const toolCallId = `call_dsync18_${key.toLowerCase()}`;
  await sendV4PromptAndWaitAccepted(
    `${prompt} ${instruction}`,
    prompt,
    `${CASE_MARKER}: ${key} 执行轮次没有被接受`,
  );
  let reply: string | null = null;
  const settled = await browser
    .waitUntil(
      async () => {
        if (await hasV4PermissionDialog()) await approveV4Permission();
        const messages = await getV4Messages();
        reply =
          [done, notExposed].find((text) => hasAssistantReplyForUserTurn(messages, prompt, text)) ??
          null;
        return reply !== null;
      },
      { timeout: 120_000 },
    )
    .then(
      () => true,
      () => false,
    );
  if (!settled) {
    if ((await getV4ConversationState()).state === "streaming") await clickV4Stop();
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle",
      `${CASE_MARKER}: ${key} 停止后没有回到 idle`,
      120_000,
    );
    return {
      exposed: true,
      timedOut: true,
      result: await getLatestUpstreamToolResultByToolCallId(toolCallId),
    };
  }
  await waitForTurnReply(prompt, reply!);
  return {
    exposed: reply === done,
    timedOut: false,
    result: await getLatestUpstreamToolResultByToolCallId(toolCallId),
  };
}

async function readMainPaneSessionId(): Promise<string | null> {
  return await browser.execute(
    (paneTestId) =>
      document.querySelector(`[data-testid="${paneTestId}"]`)?.getAttribute("data-session-id") ??
      null,
    testId(TID_V4_SESSION_PANE, V4_MAIN_PANE_ID),
  );
}

/** Open the new-task page in a local project and pick the model: the pre-warmed session is built at this step. */
async function openLocalDraft(): Promise<void> {
  await startDraftFromProject(DEFAULT_WORKSPACE);
  await selectUpstreamProviderModelById(MODEL_ID, {
    includePlainModelFallback: false,
    providerId: PROVIDER_ID,
    providerName: PROVIDER_NAME,
  });
  await selectUpstreamThoughtLevelValue("disabled");
  expect(await readMainPaneSessionId()).toBe("draft");
}

// ── Settings page operations (same style as DSYNC-15: operate by visible elements, and use the native setter for React controlled components) ──

async function openSettingsSection(section: string): Promise<void> {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 30_000 });
  await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 30_000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, section), {
    timeout: 30_000,
    timeoutMsg: `${CASE_MARKER}: 设置页没有 ${section} 分区`,
  });
  // Under a local project's tab the default is "Local · User".
  await browser.waitUntil(
    () =>
      browser.execute(
        (selector) =>
          Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
            (element) => element.getClientRects().length > 0,
          )?.dataset.pluginScopeKey === "user",
        SCOPE_TRIGGER,
      ),
    { timeout: 60_000, timeoutMsg: `${CASE_MARKER}: ${section} 页没有默认选中「本机 · 用户」` },
  );
}

async function closeSettings(): Promise<void> {
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 30_000 });
  await browser.waitUntil(
    async () => !(await $(`[data-testid="${TID_SETTINGS_PAGE}"]`).isDisplayed()),
    { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 设置页没有关闭` },
  );
}

/** Click the first visible, enabled button whose text or aria-label matches. */
async function clickVisibleButton(labels: readonly string[], timeoutMsg: string): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute((expected) => {
        const button = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (element) =>
            element.getClientRects().length > 0 &&
            !element.disabled &&
            (expected.includes(element.getAttribute("aria-label") ?? "") ||
              expected.includes(element.innerText.trim()) ||
              expected.includes(element.dataset.settingsCreateAction ?? "")),
        );
        button?.click();
        return Boolean(button);
      }, labels),
    { timeout: 60_000, interval: 500, timeoutMsg: `${CASE_MARKER}: ${timeoutMsg}` },
  );
}

async function fillByPlaceholder(placeholder: string, value: string): Promise<void> {
  const filled = await browser.execute(
    (expected, nextValue) => {
      const field = Array.from(
        document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"),
      ).find((element) => element.placeholder === expected && element.getClientRects().length > 0);
      if (!field) return false;
      const prototype =
        field instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, nextValue);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    },
    placeholder,
    value,
  );
  if (!filled) throw new Error(`${CASE_MARKER}: 表单没有输入框 ${placeholder}`);
}

/** Submit the form containing the given input, and wait for the form to close. */
async function submitFormOf(placeholder: string): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute((expected) => {
        const field = Array.from(
          document.querySelectorAll<HTMLInputElement>("input, textarea"),
        ).find((element) => element.placeholder === expected);
        const form = field?.closest("form");
        const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (!form || !submit || submit.disabled) return false;
        form.requestSubmit(submit);
        return true;
      }, placeholder),
    { timeout: 15_000, interval: 300, timeoutMsg: `${CASE_MARKER}: 表单 ${placeholder} 不能保存` },
  );
  await browser.waitUntil(
    () =>
      browser.execute(
        (expected) =>
          !Array.from(document.querySelectorAll<HTMLInputElement>("input")).some(
            (element) => element.placeholder === expected,
          ),
        placeholder,
      ),
    { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 保存后表单 ${placeholder} 没有关闭` },
  );
}

async function createSubagentInSettings(): Promise<void> {
  await openSettingsSection("subagents");
  await clickVisibleButton(["新建", "New"], "子智能体页没有可用的「新建」按钮");
  await fillByPlaceholder("code-reviewer", AGENT_NAME);
  await fillByPlaceholder("展示给模型的简短说明", `${AGENT_DESC} local runtime subagent`);
  await fillByPlaceholder(
    "描述这个子智能体的角色、边界和规则...",
    `${AGENT_BODY} Reply exactly as the task asks.`,
  );
  await submitFormOf("code-reviewer");
  await waitForTestIdByDom(testId(TID_SUBAGENT_ROW, AGENT_NAME), { timeout: 30_000 });
  await closeSettings();
}

async function createMcpInSettings(serverPath: string): Promise<void> {
  await openSettingsSection("mcp");
  await clickVisibleButton(
    ["settings.mcp.create.open", "新建 MCP 服务器"],
    "MCP 页没有可用的「新建 MCP 服务器」",
  );
  await fillByPlaceholder("my-mcp-server", MCP_SERVER);
  await fillByPlaceholder("npx", "node");
  await fillByPlaceholder("-y @modelcontextprotocol/server-memory", serverPath);
  await clickVisibleButton(["保存"], "MCP 表单没有「保存」");
  await waitForTestIdByDom(testId(TID_MCP_SERVER_ROW, MCP_SERVER), { timeout: 30_000 });
  await closeSettings();
}

/** Create a UserPromptSubmit process hook in the settings page, which appends a marker line in the workspace directory. */
async function createHookInSettings(): Promise<void> {
  const hookPath = join(DEFAULT_WORKSPACE, ".e2e-dsync-18-hook.cjs");
  // Bug cause: Windows has no /bin/sh; verify the hook with the same Node script, to avoid platform shell differences.
  await writeText(
    hookPath,
    'require("node:fs/promises").appendFile(process.argv[2], process.argv[3] + "\\n");\n',
  );
  await openSettingsSection("hooks");
  await browser.waitUntil(
    () =>
      browser.execute(() => {
        const button = Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            '[data-settings-create-action="settings.hooks.add"]',
          ),
        ).find((element) => element.getClientRects().length > 0 && !element.disabled);
        button?.click();
        return Boolean(button);
      }),
    { timeout: 60_000, interval: 500, timeoutMsg: `${CASE_MARKER}: 没有可用的「新建钩子」` },
  );
  await $(HOOK_FORM).waitForDisplayed({ timeout: 15_000 });
  await $("#hook-event").click();
  await $('[role="option"]*=UserPromptSubmit').click();
  await browser.waitUntil(
    async () => ((await $("#hook-event").getText()) ?? "").includes("UserPromptSubmit"),
    { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 钩子事件没有选中 UserPromptSubmit` },
  );
  for (const [id, value] of [
    ["command", process.execPath],
    ["args", [hookPath, HOOK_LOG, HOOK_MARK].join("\n")],
  ] as const) {
    const filled = await browser.execute(
      (selector, fieldId, nextValue) => {
        const field = document
          .querySelector<HTMLElement>(selector)
          ?.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${fieldId}`);
        if (!field) return false;
        const prototype =
          field instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, nextValue);
        field.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      },
      HOOK_FORM,
      id,
      value,
    );
    if (!filled) throw new Error(`${CASE_MARKER}: 钩子表单没有输入框 #${id}`);
  }
  await browser.waitUntil(
    () =>
      browser.execute((selector) => {
        const button = Array.from(
          document
            .querySelector<HTMLElement>(selector)
            ?.querySelectorAll<HTMLButtonElement>("button") ?? [],
        ).find((item) => /^(保存|Save)$/iu.test(item.innerText.trim()) && !item.disabled);
        button?.click();
        return Boolean(button);
      }, HOOK_FORM),
    { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 钩子表单没有可用的保存按钮` },
  );
  await browser.waitUntil(async () => !(await $(HOOK_FORM).isExisting()), {
    timeout: 30_000,
    timeoutMsg: `${CASE_MARKER}: 保存后钩子表单没有关闭`,
  });
  await closeSettings();
}

async function createCommandInSettings(): Promise<void> {
  await openSettingsSection("commands");
  await clickVisibleButton(["新建", "New"], "命令页没有可用的「新建」按钮");
  await fillByPlaceholder("my-command", COMMAND_NAME);
  await fillByPlaceholder("在命令选择器中显示的简短描述", "local runtime command");
  await fillByPlaceholder("填写调用该命令时发送的提示词...", `${COMMAND_BODY} $ARGUMENTS`);
  await submitFormOf("my-command");
  await closeSettings();
}

/** Skills have no create entry in the settings page ("New" opens a task for the Agent to write files), so write files directly. */
async function writeSkillFile(homeDir: string): Promise<void> {
  await writeText(
    join(homeDir, ".spark", "skills", SKILL_NAME, "SKILL.md"),
    `---\nname: ${SKILL_NAME}\ndescription: ${SKILL_DESC} local runtime skill\n---\n\n${SKILL_BODY}\n`,
  );
}

/** Inline plugins have no add entry in the settings page: write the plugin directory and register it in plugins.dirs of config.json. */
async function writeInlinePlugin(homeDir: string): Promise<void> {
  const dir = join(homeDir, ".spark", "plugins", INLINE_PLUGIN);
  await writeText(
    join(dir, ".zcode-plugin", "plugin.json"),
    `${JSON.stringify(
      {
        name: INLINE_PLUGIN,
        version: "1.0.0",
        description: "local runtime inline plugin",
        mcpServers: {
          rt: { type: "stdio", command: "node", args: ["${SPARK_PLUGIN_ROOT}/server.cjs"] },
        },
      },
      null,
      2,
    )}\n`,
  );
  await writeText(join(dir, "server.cjs"), `${mcpServerScript(INLINE_PLUGIN, INLINE_RESULT)}\n`);
  const configPath = join(homeDir, ".spark", "cli", "config.json");
  const config = await readFile(configPath, "utf-8")
    .then((text) => JSON.parse(text) as LocalCliConfig)
    .catch((): LocalCliConfig => ({}));
  const plugins = config.plugins ?? {};
  await writeText(
    configPath,
    `${JSON.stringify(
      {
        ...config,
        plugins: {
          ...plugins,
          dirs: [...(plugins.dirs ?? []), dir],
          enabledPlugins: { ...plugins.enabledPlugins, [`${INLINE_PLUGIN}@inline`]: true },
        },
      },
      null,
      2,
    )}\n`,
  );
}

describe(`${CASE_MARKER}: 本机配置变更在本机会话中的生效时机`, () => {
  let taskAId = "";
  const facts: Record<string, unknown> = {};
  const record = (key: string, value: unknown) => {
    facts[key] = value;
    process.stdout.write(`[${CASE_MARKER}] ${key} ${JSON.stringify(value)}\n`);
  };

  /** The new-task page opened before the push: send on that page after the change; then resume-send on task A. */
  async function measureStage(
    label: string,
    change: () => Promise<void>,
    options: { secondDraftTurn?: boolean } = {},
  ): Promise<void> {
    await openLocalDraft();
    await change();
    expect(await readMainPaneSessionId()).toBe("draft");
    const draft = await sendProbe(`DRAFT_${label}`);
    await selectV4TaskById(taskAId, 30_000);
    const existing = await sendProbe(`EXISTING_${label}`);
    expect(existing.taskId).toBe(taskAId);
    // Subagents: the Host cache updates through file watching, and takes effect about 1-1.5 seconds after the write (awaitWriteFinish 1000ms).
    // Go back to the task generated from the draft and send another round, to tell "not visible in the gap" from "this session never sees it".
    let draftSecondTurn: StageFacts | undefined;
    if (options.secondDraftTurn) {
      await selectV4TaskById(draft.taskId, 30_000);
      draftSecondTurn = (await sendProbe(`DRAFT_${label}_2`)).facts;
    }
    record(label, { draft: draft.facts, existing: existing.facts, draftSecondTurn });
  }

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(join(artifactDir, "runtime-usage.json"), `${JSON.stringify(facts, null, 2)}\n`);
    await rm(HOOK_LOG, { force: true });
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DSYNC-18-01 本机逐类新建配置：记录推送前打开的新建任务页与已有 task 的可见内容", async function () {
    this.timeout(40 * 60_000);
    const { homeDir } = getE2EAppDataPaths();
    await rm(HOOK_LOG, { force: true });
    await prepareV4ConversationE2E({ skipProvider: true });
    // The form is located by Chinese placeholder; an English Runner would fail before creating the config, so the UI language must be fixed and awaited first.
    await pinE2ELocale("zh-CN");
    await seedCustomOpenAIChatCompletionsProvider({
      modelId: MODEL_ID,
      providerId: PROVIDER_ID,
      providerName: PROVIDER_NAME,
    });
    await refreshSeededOpenAIProvidersThroughSettings([PROVIDER_NAME], {
      workspacePath: DEFAULT_WORKSPACE,
    });
    const marketplace = await createPluginLifecycleFixture("1.0.0");
    await addMarketplaceSourceThroughAgent(marketplace.marketplaceRoot);
    const mcpServerPath = join(homeDir, "e2e-dsync-18", "mcp-server.cjs");
    await writeText(mcpServerPath, `${mcpServerScript(MCP_SERVER, MCP_RESULT)}\n`);

    await openLocalDraft();
    const firstPrompt = `${CASE_MARKER}_A_FIRST_PROMPT`;
    const start = await getUpstreamRequestRecordCount();
    await sendV4PromptAndWaitAccepted(
      `${firstPrompt}: 只回复 DSYNC_18_LOCAL_RUNTIME_REPLY`,
      firstPrompt,
      `${CASE_MARKER}: task A 首发没有被接受`,
    );
    taskAId = await waitForTurnReply(firstPrompt, "DSYNC_18_LOCAL_RUNTIME_REPLY");
    const control = factsFromRequest(
      await readTurnRequest(firstPrompt, start - 1),
      (await countHookLines()) > 0,
    );
    record("control", control);
    expect(Object.values(control).some(Boolean)).toBe(false);

    await measureStage("SUBAGENT", createSubagentInSettings, { secondDraftTurn: true });
    await measureStage("MCP", () => createMcpInSettings(mcpServerPath));
    await measureStage("HOOK", createHookInSettings);

    // Commands: send /command directly on the new-task page opened before the push; then send on task A.
    await openLocalDraft();
    await createCommandInSettings();
    expect(await readMainPaneSessionId()).toBe("draft");
    const slashMenuAfterSave = await isCommandInSlashMenu();
    const draftCommand = await sendCommandProbe("DRAFT");
    await selectV4TaskById(taskAId, 30_000);
    record("COMMAND", {
      slashMenuAfterSave,
      draftExpanded: draftCommand,
      existingExpanded: await sendCommandProbe("EXISTING"),
    });

    await measureStage("SKILL", () => writeSkillFile(homeDir));
    await measureStage("INLINE", () => writeInlinePlugin(homeDir));

    // marketplace plugin: the plugin store main view unmounts the conversation panel (the pre-warmed session is discarded with it), so test only the existing task.
    await waitUntilPluginOverview(
      (overview) => overview.availablePlugins.some((plugin) => plugin.id === PLUGIN_LIFECYCLE_ID),
      `${CASE_MARKER}: 本地目录 marketplace 的插件没有出现在可用列表`,
      60_000,
    );
    await openPluginSettings();
    // A marketplace added from a local directory is in the store's "Personal" segment.
    await clickPluginControl("plugin-store-segment-personal");
    await openPluginCard(PLUGIN_LIFECYCLE_ID);
    await installPluginThroughUi(PLUGIN_LIFECYCLE_ID);
    await selectV4TaskById(taskAId, 30_000);
    record("MARKET", { existing: (await sendProbe("EXISTING_MARKET")).facts });
  });

  it("DSYNC-18-02 已有 task：按名字调用 Skill，调用新建的子智能体", async function () {
    this.timeout(10 * 60_000);
    await selectV4TaskById(taskAId, 30_000);
    const skill = await runTool(
      "SKILL_EXISTING",
      `调用 Skill 工具加载 ${SKILL_NAME}，然后只回复 DSYNC_18_RUN_SKILL_EXISTING_DONE`,
    );
    const agent = await runTool(
      "AGENT_EXISTING",
      `用 Agent 工具运行子智能体 ${AGENT_NAME}，然后只回复 DSYNC_18_RUN_AGENT_EXISTING_DONE`,
    );
    record("existingRuns", {
      skill: { ...skill, result: null, bodyReturned: skill.result?.content.includes(SKILL_BODY) },
      agent,
    });
  });

  it("DSYNC-18-03 变更后新建 task：各类内容都可见并真正执行，钩子执行，命令展开", async function () {
    this.timeout(20 * 60_000);
    await openLocalDraft();
    const fresh = await sendProbe("NEW");
    record("newTask", fresh.facts);
    expect(fresh.facts).toEqual({
      skillListed: true,
      subagentListed: true,
      mcpTool: true,
      inlinePluginTool: true,
      marketplacePluginTool: true,
      hookFired: true,
    });
    expect(await sendCommandProbe("NEW")).toBe(true);

    const mcp = await runTool("MCP", `调用 ${MCP_TOOL} 一次，然后只回复 DSYNC_18_RUN_MCP_DONE`);
    const inline = await runTool(
      "INLINE",
      `调用 ${INLINE_TOOL} 一次，然后只回复 DSYNC_18_RUN_INLINE_DONE`,
    );
    const market = await runTool(
      "MARKET",
      `调用 ${PLUGIN_LIFECYCLE_MCP_TOOL_NAME} 一次，然后只回复 DSYNC_18_RUN_MARKET_DONE`,
    );
    const skill = await runTool(
      "SKILL_NEW",
      `调用 Skill 工具加载 ${SKILL_NAME}，然后只回复 DSYNC_18_RUN_SKILL_NEW_DONE`,
    );
    const agent = await runTool(
      "AGENT",
      `用 Agent 工具运行子智能体 ${AGENT_NAME}，然后只回复 DSYNC_18_RUN_AGENT_DONE`,
    );
    const subagentRequests = await countUpstreamRequests({ includes: [AGENT_BODY] });
    record("newTaskRuns", { mcp, inline, market, skill, agent, subagentRequests });

    for (const run of [mcp, inline, market, skill, agent]) {
      expect(run.timedOut).toBe(false);
      expect(run.exposed).toBe(true);
      expect(run.result?.isError).toBe(false);
    }
    expect(mcp.result?.content.trim()).toBe(MCP_RESULT);
    expect(inline.result?.content.trim()).toBe(INLINE_RESULT);
    expect(market.result?.content.trim()).toBe(MARKET_RESULT);
    expect(skill.result?.content).toContain(SKILL_BODY);
    expect(agent.result?.content).toContain(AGENT_DONE);
    expect(subagentRequests).toBeGreaterThan(0);
  });
});
