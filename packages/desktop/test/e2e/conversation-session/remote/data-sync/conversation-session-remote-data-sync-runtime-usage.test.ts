import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  TID_V4_SESSION_PANE,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import {
  addMarketplaceSourceThroughAgent,
  createPluginLifecycleFixture,
  installMarketplacePluginThroughAgent,
  PLUGIN_LIFECYCLE_MARKETPLACE_ID,
  PLUGIN_LIFECYCLE_MCP_TOOL_NAME,
  PLUGIN_LIFECYCLE_NAME,
  PLUGIN_LIFECYCLE_RUNTIME_MARKER,
} from "#e2e/helpers/plugin-management-lifecycle";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
} from "#e2e/helpers/remote-docker-target";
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
  connectSSHWorkspaceAndSendFirstTurn,
  prepareSSHLifecycle,
  SSH_LIFECYCLE_MODEL_ID,
  SSH_LIFECYCLE_THOUGHT_LEVEL,
  SSH_LIFECYCLE_TURN_TIMEOUT_MS,
  type SSHLifecycleProvider,
  type SSHLifecycleTask,
} from "#e2e/helpers/ssh-remote-lifecycle";
import {
  prepareSSHConnectionPage,
  readRemoteTabSnapshot,
  waitForRemoteTab,
  type SSHRuntimeConfig,
} from "#e2e/helpers/ssh-remote-p0";
import {
  approveV4Permission,
  clickV4Stop,
  getV4Messages,
  hasV4PermissionDialog,
  selectV4TaskById,
  sendV4PromptAndWaitAccepted,
  V4_MAIN_PANE_ID,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";

// DSYNC-17: when pushed content becomes usable in a remote session (docs/remote/data-sync.md "Seam 3: desktop E2E").
// Model requests return to the local replay through the SSH reverse tunnel (precedent WPL-011); use the model requests recorded by replay to judge what the remote Agent sees,
// then actually call MCP tools, Skill and Agent to check tool results; a hook appends a marker line in the remote $HOME.
// 17-01 / 17-02 assert the subagent is available in the next round: the remote Host, like the local one, provides subagent config every round (docs/subagent-runtime-refresh.md "Remote workspace").
// 17-01 also asserts that pushing a hook rebuilds the new-task page opened before the push, consistent with saving a hook on the local settings page (docs/remote/data-sync.md "Hooks").
// The expectation for other categories on an existing task and the new-task page opened before the push is undefined, so only facts are recorded; 17-03 asserts all are usable on a new task.
const CASE_MARKER = "E2E_DSYNC_17_RUNTIME_USAGE";
const TITLE_REQUEST = "Generate a concise title";
const REMOTE_HOME = "/home/dev";

const SKILL_NAME = "e2e-dsync-17-skill";
const SKILL_DESC = "E2E_DSYNC_17_SKILL_DESC";
const SKILL_BODY = "E2E_DSYNC_17_SKILL_BODY";
const AGENT_NAME = "e2e-dsync-17-agent";
const AGENT_DESC = "E2E_DSYNC_17_AGENT_DESC";
const AGENT_BODY = "E2E_DSYNC_17_AGENT_BODY";
const AGENT_DONE = "E2E_DSYNC_17_AGENT_DONE";
const COMMAND_NAME = "e2e-dsync-17-cmd";
const COMMAND_BODY = "E2E_DSYNC_17_COMMAND_BODY";
const MCP_SERVER = "e2e-dsync-17-mcp";
const MCP_TOOL = `mcp__${MCP_SERVER}__marker`;
const MCP_RESULT = "E2E_DSYNC_17_MCP_RESULT";
const INLINE_PLUGIN = "e2e-dsync-17-inline";
const INLINE_TOOL = `mcp__plugin_${INLINE_PLUGIN}_rt__marker`;
const INLINE_RESULT = "E2E_DSYNC_17_INLINE_RESULT";
const MARKET_RESULT = `${PLUGIN_LIFECYCLE_RUNTIME_MARKER}_1.0.0`;
// The hook writes only a file and no stdout: stdout would enter the context and change later requests.
const HOOK_MARK = "E2E_DSYNC_17_HOOK";
const HOOK_LOG = "e2e-dsync-17-hooks.log";
const HOOK_COMMAND = `echo ${HOOK_MARK} >> "$HOME/${HOOK_LOG}"`;
// The remote Core's subagent watcher reads after the file is stable for 1000ms and then merges for another 300ms before publishing the snapshot (docs/subagent-runtime-refresh.md).
// The Core's standard output is dropped by the supervisor, so the test cannot get the publish event, and can only wait out the full spec publish window from push completion before sending the next round.
const SUBAGENT_PUBLISH_WINDOW_MS = 3_000;
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/dsync-17-runtime-usage",
  "dsync-17",
);

interface LocalCliConfig {
  [key: string]: unknown;
  mcp?: { [key: string]: unknown; servers?: Record<string, unknown> };
  plugins?: { [key: string]: unknown; dirs?: string[]; enabledPlugins?: Record<string, boolean> };
}

interface StageFacts {
  skillListed: boolean;
  subagentListed: boolean;
  mcpTool: boolean;
  inlinePluginTool: boolean;
  marketplacePluginTool: boolean;
  hookFired: boolean;
}

/** Inline stdio MCP server: the remote container has no system node, relying on the Agent putting its bundled node into the MCP child process's PATH. */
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

/** Prepare six categories of local content: skills, subagents, commands, MCP, hooks, inline plugins; config.json is read-modified-written, keeping existing fields. */
async function writeLocalContent(homeDir: string): Promise<void> {
  const zcode = join(homeDir, ".spark");
  await writeText(
    join(zcode, "skills", SKILL_NAME, "SKILL.md"),
    `---\nname: ${SKILL_NAME}\ndescription: ${SKILL_DESC} data sync runtime skill\n---\n\n${SKILL_BODY}\n`,
  );
  await writeText(
    join(zcode, "agents", `${AGENT_NAME}.md`),
    `---\nname: ${AGENT_NAME}\ndescription: ${AGENT_DESC} data sync runtime subagent\ntools: [Read]\n---\n${AGENT_BODY} Reply exactly as the task asks.\n`,
  );
  await writeText(
    join(zcode, "commands", `${COMMAND_NAME}.md`),
    `---\ndescription: data sync runtime command\n---\n${COMMAND_BODY} $ARGUMENTS\n`,
  );
  const inlineDir = join(zcode, "plugins", INLINE_PLUGIN);
  await writeText(
    join(inlineDir, ".zcode-plugin", "plugin.json"),
    `${JSON.stringify(
      {
        name: INLINE_PLUGIN,
        version: "1.0.0",
        description: "data sync runtime inline plugin",
        mcpServers: {
          rt: { type: "stdio", command: "node", args: ["${SPARK_PLUGIN_ROOT}/server.cjs"] },
        },
      },
      null,
      2,
    )}\n`,
  );
  await writeText(
    join(inlineDir, "server.cjs"),
    `${mcpServerScript(INLINE_PLUGIN, INLINE_RESULT)}\n`,
  );

  const configPath = join(zcode, "cli", "config.json");
  const config = await readFile(configPath, "utf-8")
    .then((text) => JSON.parse(text) as LocalCliConfig)
    .catch((): LocalCliConfig => ({}));
  const plugins = config.plugins ?? {};
  await writeText(
    configPath,
    `${JSON.stringify(
      {
        ...config,
        mcp: {
          ...config.mcp,
          servers: {
            ...config.mcp?.servers,
            [MCP_SERVER]: {
              command: "node",
              args: ["-e", mcpServerScript(MCP_SERVER, MCP_RESULT)],
            },
          },
        },
        hooks: {
          enabled: true,
          events: { UserPromptSubmit: [{ hooks: [{ type: "command", command: HOOK_COMMAND }] }] },
        },
        plugins: {
          ...plugins,
          dirs: [...(plugins.dirs ?? []), inlineDir],
          enabledPlugins: { ...plugins.enabledPlugins, [`${INLINE_PLUGIN}@inline`]: true },
        },
      },
      null,
      2,
    )}\n`,
  );
}

/** From subagent push completion wait out the remote watcher's publish window; time already elapsed is not waited again. */
async function waitForSubagentPublishWindow(pushedAt: number): Promise<void> {
  const remaining = SUBAGENT_PUBLISH_WINDOW_MS - (Date.now() - pushedAt);
  if (remaining > 0) await browser.pause(remaining);
}

/** Number of remote hook marker lines: 0 when the file does not exist. */
async function countRemoteHookLines(container: string): Promise<number> {
  const { stdout } = await execInRemoteContainer(container, [
    "sh",
    "-c",
    'grep -c "$1" "$2" 2>/dev/null || true',
    "sh",
    HOOK_MARK,
    `${REMOTE_HOME}/${HOOK_LOG}`,
  ]);
  return Number.parseInt(stdout.trim() || "0", 10);
}

/** The first model request of this round (excluding the title request): the request body text and tool names. */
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
    {
      timeout: SSH_LIFECYCLE_TURN_TIMEOUT_MS,
      timeoutMsg: `${CASE_MARKER}: ${userMarker} 没有收到回复 ${reply}`,
    },
  );
  const state = await waitForV4ConversationState(
    (snapshot) =>
      Boolean(snapshot.taskId && snapshot.taskId !== "draft") &&
      snapshot.state === "idle" &&
      snapshot.queueCount === 0,
    `${CASE_MARKER}: ${userMarker} 完成后没有回到 idle`,
    SSH_LIFECYCLE_TURN_TIMEOUT_MS,
  );
  return state.taskId!;
}

/** Probe round: replies only with fixed text, and returns the pushed content visible in this round's model request and whether the hook ran. */
async function sendProbe(container: string, label: string) {
  const prompt = `${CASE_MARKER}_PROBE_${label}`;
  const reply = `DSYNC_17_PROBE_${label}_REPLY`;
  const hookBefore = await countRemoteHookLines(container);
  const start = await getUpstreamRequestRecordCount();
  await sendV4PromptAndWaitAccepted(
    `${prompt}: 只回复 ${reply}`,
    prompt,
    `${CASE_MARKER}: 探针 ${label} 没有被接受`,
  );
  await waitForUpstreamRequest(
    { lastUserMessageIncludes: [prompt] },
    `${CASE_MARKER}: 探针 ${label} 没有到达回放`,
    SSH_LIFECYCLE_TURN_TIMEOUT_MS,
    { afterIndex: start - 1 },
  );
  const taskId = await waitForTurnReply(prompt, reply);
  const request = await readTurnRequest(prompt, start - 1);
  const hookFired = (await countRemoteHookLines(container)) > hookBefore;
  return { taskId, facts: factsFromRequest(request, hookFired) };
}

/** Command round: when the remote CLI expands a /command, this round's request contains the command body and arguments. */
async function sendCommandProbe(label: string): Promise<boolean> {
  const args = `E2E_DSYNC_17_CMD_${label}`;
  const start = await getUpstreamRequestRecordCount();
  await sendV4PromptAndWaitAccepted(
    `/${COMMAND_NAME} ${args}`,
    args,
    `${CASE_MARKER}: 命令 ${label} 没有被接受`,
  );
  await waitForUpstreamRequest(
    { lastUserMessageIncludes: [args] },
    `${CASE_MARKER}: 命令 ${label} 没有到达回放`,
    SSH_LIFECYCLE_TURN_TIMEOUT_MS,
    { afterIndex: start - 1 },
  );
  await waitForTurnReply(args, `DSYNC_17_CMD_${label}_REPLY`);
  return (await readTurnRequest(args, start - 1)).body.includes(`${COMMAND_BODY} ${args}`);
}

interface RunOutcome {
  exposed: boolean;
  timedOut: boolean;
  result: UpstreamToolResultSnapshot | null;
  remoteProcesses?: string;
}

/** Remote process snapshot (pid, parent pid, uptime seconds, command line), used to judge whether each stage is the same Agent process. */
async function readRemoteAgentProcesses(container: string): Promise<string[]> {
  return (await readRemoteProcesses(container))
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(/\s+/gu, " ")
        .replace(/\/home\/dev\/\.spark\/server\/releases\/[^ ]*\//gu, ""),
    )
    .filter(
      (line) =>
        line &&
        !/ (ps|sh|sleep|sshd: .*@notty|grep) /u.test(` ${line.split(" ").slice(3).join(" ")} `),
    );
}

/** Remote process snapshot: used when a tool hangs, to judge whether the MCP server process is still there. */
async function readRemoteProcesses(container: string): Promise<string> {
  return (await execInRemoteContainer(container, ["ps", "-ww", "-eo", "pid,ppid,etimes,args"]))
    .stdout;
}

/**
 * Execution round: replay calls the tool when it is exposed, otherwise replies NOT_EXPOSED.
 * The remote default mode may pop a permission request; during it approve only the current request, until the final reply appears in this round.
 * When a tool hangs, record the remote processes, stop this round, continue the later execution rounds, and assert everything at the end.
 */
async function runTool(container: string, key: string, instruction: string): Promise<RunOutcome> {
  const prompt = `${CASE_MARKER}_RUN_${key}`;
  const done = `DSYNC_17_RUN_${key}_DONE`;
  const notExposed = `DSYNC_17_RUN_${key}_NOT_EXPOSED`;
  await sendV4PromptAndWaitAccepted(
    `${prompt}: ${instruction}`,
    prompt,
    `${CASE_MARKER}: ${key} 执行轮次没有被接受`,
  );
  const toolCallId = `call_dsync17_${key.toLowerCase()}`;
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
    const remoteProcesses = await readRemoteProcesses(container);
    await clickV4Stop();
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle",
      `${CASE_MARKER}: ${key} 停止后没有回到 idle`,
      SSH_LIFECYCLE_TURN_TIMEOUT_MS,
    );
    return {
      exposed: true,
      timedOut: true,
      result: await getLatestUpstreamToolResultByToolCallId(toolCallId),
      remoteProcesses,
    };
  }
  await waitForTurnReply(prompt, reply!);
  return {
    exposed: reply === done,
    timedOut: false,
    result: await getLatestUpstreamToolResultByToolCallId(toolCallId),
  };
}

async function readRowByText(text: string) {
  return await browser.execute((needle) => {
    const row = [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="remote-sync-row-"]'),
    ].find(
      (candidate) =>
        candidate.dataset.syncStatus !== undefined && candidate.textContent?.includes(needle),
    );
    return row ? { status: row.dataset.syncStatus ?? null, text: row.textContent ?? "" } : null;
  }, text);
}

/** Enter the category page, wait until the listed rows are all "Push", and after pushing wait until they all become "Synced". */
async function pushCategory(tab: string, rowTexts: string[], timeout = 120_000): Promise<void> {
  await clickTestIdByDom(`remote-sync-tab-${tab}`, {
    timeout: 60_000,
    timeoutMsg: `${CASE_MARKER}: 同步弹窗没有 ${tab} 分类`,
  });
  for (const text of rowTexts) {
    await browser.waitUntil(async () => (await readRowByText(text))?.status === "push", {
      timeout: 60_000,
      timeoutMsg: `${CASE_MARKER}: ${tab} 分类的 ${text} 没有显示为「推送」`,
    });
  }
  await clickTestIdByDom("remote-sync-push", {
    timeout: 30_000,
    timeoutMsg: `${CASE_MARKER}: ${tab} 分类的推送按钮不可用`,
  });
  for (const text of rowTexts) {
    await browser.waitUntil(async () => (await readRowByText(text))?.status === "synced", {
      timeout,
      timeoutMsg: `${CASE_MARKER}: ${tab} 分类的 ${text} 推送后没有变为「已同步」`,
    });
  }
}

/** Settings -> Data sync -> the only online device -> open the sync popup. */
async function openDataSyncDialog(): Promise<void> {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 30_000 });
  await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 30_000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "dataSync"), {
    timeout: 30_000,
    timeoutMsg: `${CASE_MARKER}: 设置页没有数据同步分区`,
  });
  await waitForTestIdByDom("remote-sync-device-list", {
    timeout: 60_000,
    timeoutMsg: `${CASE_MARKER}: 数据同步页没有在线设备`,
  });
  await clickTestIdByDom("remote-sync-device-action");
  await waitForTestIdByDom("remote-sync-dialog", { timeout: 30_000 });
}

/** Close the sync popup and the settings page, and return to the UI from before settings was opened. */
async function closeDataSyncDialogAndSettings(): Promise<void> {
  // The close button is only in the overview page's bottom bar.
  await clickTestIdByDom("remote-sync-tab-overview", { timeout: 30_000 });
  await clickTestIdByDom("remote-sync-close", { timeout: 30_000 });
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 30_000 });
  await browser.waitUntil(
    async () => !(await $(`[data-testid="${TID_SETTINGS_PAGE}"]`).isDisplayed()),
    { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 设置页没有关闭` },
  );
}

async function readMainPaneSessionId(): Promise<string | null> {
  return await browser.execute(
    (paneTestId) =>
      document.querySelector(`[data-testid="${paneTestId}"]`)?.getAttribute("data-session-id") ??
      null,
    testId(TID_V4_SESSION_PANE, V4_MAIN_PANE_ID),
  );
}

/** Open the new-task page in the remote project and pick the model: the warm-up session is built at this step. */
async function openRemoteDraft(task: SSHLifecycleTask, provider: SSHLifecycleProvider) {
  await startDraftFromProject(task.workspacePath, { workspaceIdentity: task.identity });
  await selectUpstreamProviderModelById(SSH_LIFECYCLE_MODEL_ID, {
    includePlainModelFallback: false,
    providerId: provider.id,
    providerName: provider.name,
  });
  await selectUpstreamThoughtLevelValue(SSH_LIFECYCLE_THOUGHT_LEVEL);
  const tab = await readRemoteTabSnapshot(task.identity, task.workspacePath);
  expect(tab.activeWorkspaceIdentity).toBe(task.identity);
  expect(await readMainPaneSessionId()).toBe("draft");
}

describe(`${CASE_MARKER}: 推送内容在远端会话中的可用时机`, () => {
  let provider: SSHLifecycleProvider | null = null;
  let config: SSHRuntimeConfig;
  let container = "";
  let taskA: SSHLifecycleTask;
  let processesAfterTaskA: string[] = [];
  const facts: Record<string, unknown> = {};
  const record = (key: string, value: unknown) => {
    facts[key] = value;
    process.stdout.write(`[${CASE_MARKER}] ${key} ${JSON.stringify(value)}\n`);
  };

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    // Diagnostics: the container is deleted at the end, so first copy the tail of the logs under the remote ~/.spark into the artifacts.
    if (container) {
      const logs = await execInRemoteContainer(container, [
        "sh",
        "-c",
        'find "$HOME/.spark" -maxdepth 5 \\( -name "*.jsonl" -o -name "*.log" -o -name "*.ndjson" \\) -size -50M | while read -r f; do echo "=== $f"; tail -n 2000 "$f"; done',
      ]).catch((error: unknown) => ({ stdout: String(error) }));
      await writeFile(join(artifactDir, "remote-logs.txt"), logs.stdout);
    }
    await writeFile(join(artifactDir, "runtime-usage.json"), `${JSON.stringify(facts, null, 2)}\n`);
    await provider?.tunnel.close().catch(() => undefined);
    provider = null;
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DSYNC-17-01 推送前打开的新建任务页：推送子智能体、MCP、命令后在该页发送，子智能体可见；另开一页推送钩子后发送，钩子执行", async function () {
    this.timeout(40 * 60_000);
    await prepareSSHConnectionPage(CASE_MARKER);
    const prepared = await prepareSSHLifecycle(CASE_MARKER);
    provider = prepared.provider;
    config = prepared.config;
    container = readRemoteDockerContainer(CASE_MARKER);

    await writeLocalContent(getE2EAppDataPaths().homeDir);
    const marketplace = await createPluginLifecycleFixture("1.0.0");
    await addMarketplaceSourceThroughAgent(marketplace.marketplaceRoot);
    await installMarketplacePluginThroughAgent(
      PLUGIN_LIFECYCLE_NAME,
      PLUGIN_LIFECYCLE_MARKETPLACE_ID,
    );

    const controlStart = await getUpstreamRequestRecordCount();
    taskA = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config,
      label: "A",
      provider,
      workspacePath: config.workspacePaths[0],
    });
    // Control: before the push the remote has nothing, proving the markers are not misjudged as visible.
    const control = factsFromRequest(
      await readTurnRequest(taskA.firstPrompt, controlStart - 1),
      (await countRemoteHookLines(container)) > 0,
    );
    record("control", control);
    expect(Object.values(control).some(Boolean)).toBe(false);
    record("taskALastTurnAt", new Date().toISOString());

    await openRemoteDraft(taskA, provider);
    processesAfterTaskA = await readRemoteAgentProcesses(container);
    record("agentsAfterTaskA", processesAfterTaskA);
    await openDataSyncDialog();
    await pushCategory("subagents", [AGENT_NAME]);
    const subagentPushedAt = Date.now();
    await pushCategory("mcp", [MCP_SERVER]);
    await pushCategory("commands", [COMMAND_NAME]);
    await closeDataSyncDialogAndSettings();
    // Go back to the new-task page opened before the push (still a draft, no new task created).
    expect(await readMainPaneSessionId()).toBe("draft");

    record("agentsAfterFirstPush", await readRemoteAgentProcesses(container));
    await waitForSubagentPublishWindow(subagentPushedAt);
    record("draftProbeAfterSubagentPushMs", Date.now() - subagentPushedAt);
    const draft = await sendProbe(container, "DRAFT");
    record("draftTaskId", draft.taskId);
    const draftCommand = await sendCommandProbe("DRAFT");
    record("draftPrewarmedBeforePush", { ...draft.facts, commandExpanded: draftCommand });
    expect(draft.facts.subagentListed).toBe(true);

    // A hook push rebuilds the warm-up session (consistent with saving on the local settings page), so a separate new-task page is used:
    // when pushed in the same batch as above, the rebuilt session would also read MCP, and the above fact "an MCP push does not rebuild" could not be tested.
    await openRemoteDraft(taskA, provider);
    await openDataSyncDialog();
    await pushCategory("hooks", [HOOK_MARK]);
    await closeDataSyncDialogAndSettings();
    expect(await readMainPaneSessionId()).toBe("draft");
    const hookDraft = await sendProbe(container, "HOOK_DRAFT");
    record("hookDraftPrewarmedBeforePush", hookDraft.facts);
    expect(hookDraft.facts.hookFired).toBe(true);
  });

  it("DSYNC-17-02 推送前已有的 task：推送后续发，子智能体可见并能运行，记录其他内容；按名字调用 Skill", async function () {
    this.timeout(30 * 60_000);
    await selectV4TaskById(taskA.taskId, 30_000);
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskA.identity,
      expectedPath: taskA.workspacePath,
      expectedRemoteSessionId: taskA.remoteSessionId,
    });
    record("existingFirstProbeAt", new Date().toISOString());
    const existing = await sendProbe(container, "EXISTING_1");
    expect(existing.taskId).toBe(taskA.taskId);
    const existingCommand = await sendCommandProbe("EXISTING");
    record("existingAfterFirstPush", { ...existing.facts, commandExpanded: existingCommand });

    await openDataSyncDialog();
    await pushCategory("skills", [SKILL_NAME]);
    await pushCategory("plugins", [INLINE_PLUGIN, PLUGIN_LIFECYCLE_MARKETPLACE_ID], 300_000);
    await closeDataSyncDialogAndSettings();
    await selectV4TaskById(taskA.taskId, 30_000);

    const existingAfterAll = await sendProbe(container, "EXISTING_2");
    expect(existingAfterAll.taskId).toBe(taskA.taskId);
    record("existingAfterAllPushes", existingAfterAll.facts);
    const skill = await runTool(
      container,
      "SKILL_EXISTING",
      `调用 Skill 工具加载 ${SKILL_NAME}，然后只回复 DSYNC_17_RUN_SKILL_EXISTING_DONE`,
    );
    record("existingSkillByName", {
      called: skill.exposed,
      isError: skill.result?.isError ?? null,
      bodyReturned: skill.result?.content.includes(SKILL_BODY) ?? false,
    });
    // A task that existed before the push does not merely list the subagent, but can actually run it by the pushed definition.
    const existingAgent = await runTool(
      container,
      "EXISTING_AGENT",
      `用 Agent 工具运行子智能体 ${AGENT_NAME}，然后只回复 DSYNC_17_RUN_EXISTING_AGENT_DONE`,
    );
    record("existingAgentRun", existingAgent);
    record("existingLastTurnAt", new Date().toISOString());
    record("agentsAfterTaskARuns", await readRemoteAgentProcesses(container));
    expect(existing.facts.subagentListed).toBe(true);
    expect(existingAgent.timedOut).toBe(false);
    expect(existingAgent.exposed).toBe(true);
    expect(existingAgent.result?.isError).toBe(false);
    expect(existingAgent.result?.content).toContain(AGENT_DONE);
  });

  it("DSYNC-17-03 推送后新建 task：六类内容都可见，MCP、插件 MCP、Skill、子智能体真正执行，钩子执行，命令展开", async function () {
    this.timeout(30 * 60_000);
    record("agentsBeforeTaskC", await readRemoteAgentProcesses(container));
    await openRemoteDraft(taskA, provider!);
    const fresh = await sendProbe(container, "NEW");
    const processesAfterTaskC = await readRemoteAgentProcesses(container);
    record("agentsAfterTaskCProbe", processesAfterTaskC);
    // A new task does not need an Agent restart: task C's user MCP server hangs under the same Agent process that served task A before the push.
    const mcpServerParent = processesAfterTaskC
      .find((line) => line.includes(`"${MCP_SERVER}"`))
      ?.split(" ")[1];
    expect(processesAfterTaskA.some((line) => line.split(" ")[0] === mcpServerParent)).toBe(true);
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

    const mcp = await runTool(
      container,
      "MCP",
      `调用 ${MCP_TOOL} 一次，然后只回复 DSYNC_17_RUN_MCP_DONE`,
    );
    const inline = await runTool(
      container,
      "INLINE",
      `调用 ${INLINE_TOOL} 一次，然后只回复 DSYNC_17_RUN_INLINE_DONE`,
    );
    const market = await runTool(
      container,
      "MARKET",
      `调用 ${PLUGIN_LIFECYCLE_MCP_TOOL_NAME} 一次，然后只回复 DSYNC_17_RUN_MARKET_DONE`,
    );
    const skill = await runTool(
      container,
      "SKILL_NEW",
      `调用 Skill 工具加载 ${SKILL_NAME}，然后只回复 DSYNC_17_RUN_SKILL_NEW_DONE`,
    );
    const agent = await runTool(
      container,
      "AGENT",
      `用 Agent 工具运行子智能体 ${AGENT_NAME}，然后只回复 DSYNC_17_RUN_AGENT_DONE`,
    );
    const subagentRequests = await countUpstreamRequests({ includes: [AGENT_BODY] });
    record("newTaskRuns", {
      mcp,
      inline,
      market,
      skill: {
        ...skill,
        result: null,
        bodyReturned: skill.result?.content.includes(SKILL_BODY) ?? false,
      },
      agent,
      subagentRequests,
    });
    record("agentsAfterTaskCRuns", await readRemoteAgentProcesses(container));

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
