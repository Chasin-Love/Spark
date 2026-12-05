import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TID_PROMPT_SUGGESTION_OPTION,
  TID_PROMPT_SUGGESTION_PANEL,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  TID_V4_COMPOSER_INPUT,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  setInputValueByTestIdDom,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import {
  execInRemoteContainer,
  readRemoteContainerFile,
  readRemoteDockerContainer,
  writeRemoteContainerFile,
} from "#e2e/helpers/remote-docker-target";
import {
  connectSSHWorkspace,
  prepareSSHConnectionPage,
  readSSHRuntimeConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// DSYNC-09: Settings -> Data sync -> device -> push subagents (docs/remote/data-sync.md "Subagents").
// Subagents are pushed through the new sync channel user-config-sync by original file bytes; remote assertions use docker exec to read ~/.spark/agents in the container.
const CASE_MARKER = "E2E_DSYNC_09_SUBAGENT_PUSH";
const AGENT_NAME = "E2E-DSync-Agent";
const AGENT_KEY = AGENT_NAME.toLowerCase();
const AGENT_FILE = "e2e-dsync-agent.md";
const REMOTE_AGENTS = "/home/dev/.spark/agents";
const DEPENDENCY_SKILL = "e2e-dsync-skill";
const DEPENDENCY_MCP = "e2e-dsync-mcp";
const DEPENDENCY_HINT = `远端缺少 MCP：${DEPENDENCY_MCP}；远端缺少技能：${DEPENDENCY_SKILL}`;
// DSYNC-09-02: after the push, the slash (/) suggestions of an already open remote project must show the new subagent (R6). Both names match the same query.
// Subagent candidates are only in the / panel (SlashCommandPlugin -> useSubagents), and the @ panel does not list subagents.
const SLASH_AGENT_NAME = "E2E-DSync-Slash";
const SLASH_AGENT_KEY = SLASH_AGENT_NAME.toLowerCase();
const SLASH_AGENT_FILE = "e2e-dsync-slash.md";
const SLASH_QUERY = "/E2E-DSync";

// DSYNC-09-03: a built-in agent's model override (ticket 20) is pushed as an item of the subagent category. Sync does not validate the remote Provider,
// the case asserts only the row state and the remote state file, and the Provider need not exist on the remote.
const EXPLORE_KEY = "built-in:built-in:explore";
const GENERAL_KEY = "built-in:built-in:general-purpose";
const REMOTE_STATE_FILE = "/home/dev/.spark/v2/agents-state.json";
const OVERRIDE_PROVIDER = "e2e-dsync-provider";
const EXPLORE_LOCAL = {
  providerId: OVERRIDE_PROVIDER,
  modelId: "e2e-dsync-explore-model",
  options: { reasoningLevel: "high" },
};
const GENERAL_LOCAL = { providerId: OVERRIDE_PROVIDER, modelId: "e2e-dsync-general-local" };
const GENERAL_REMOTE = {
  providerId: OVERRIDE_PROVIDER,
  modelId: "e2e-dsync-general-remote",
  options: { reasoningLevel: "low" },
};
const GENERAL_REMOTE_CHANGED = {
  providerId: OVERRIDE_PROVIDER,
  modelId: "e2e-dsync-general-changed",
};
// Other fields already on the remote: the push changes only the selected item in builtInModelSelectionOverrides, and these must be kept as is.
const REMOTE_OTHER_FIELDS = {
  disabledAgentIds: ["user:user:e2e-dsync-remote-only"],
  pluginAgentModelSelectionOverrides: {
    "plugin:e2e-dsync@example:reviewer": {
      providerId: OVERRIDE_PROVIDER,
      modelId: "e2e-dsync-plugin-model",
    },
  },
  "x-e2e-marker": CASE_MARKER,
};

// With model, tools, skills, MCP, memory and an unknown field: a form save would drop the unknown field, and syncing by the original file must keep it as is.
// Dependency hint (ticket 12): e2e-dsync-skill / e2e-dsync-mcp are only in the local user list and not in the container, so a hint should show;
// e2e-dsync-builtin is in neither side's user list (equivalent to built-in or plugin-provided), so no hint. The hint does not affect ticking and pushing.
const AGENT_CONTENT = [
  "---",
  `name: ${AGENT_NAME}`,
  "description: Reviews data sync changes",
  "model: account:example-provider/example-model",
  "thoughtLevel: high",
  "tools: [Read, Grep, Glob]",
  `skills: [${DEPENDENCY_SKILL}, e2e-dsync-builtin]`,
  `mcpServers: [${DEPENDENCY_MCP}, e2e-dsync-builtin]`,
  "memory: user",
  `x-e2e-marker: ${CASE_MARKER} # keep comment`,
  "---",
  "Review the change carefully.",
  "",
].join("\n");

/** Local user-level skills and MCP: the dependencies referenced by the subagent exist locally, and a hint shows only when the remote lacks them. */
async function writeLocalDependencies(home: string): Promise<void> {
  const skillDir = join(home, ".spark", "skills", DEPENDENCY_SKILL);
  await mkdir(skillDir, { recursive: true });
  await writeFile(
    join(skillDir, "SKILL.md"),
    `---\nname: ${DEPENDENCY_SKILL}\ndescription: dependency for data sync e2e\n---\nBody\n`,
  );
  const cliDir = join(home, ".spark", "cli");
  await mkdir(cliDir, { recursive: true });
  await writeFile(
    join(cliDir, "config.json"),
    `${JSON.stringify(
      { mcp: { servers: { [DEPENDENCY_MCP]: { command: "node", args: ["-e", "0"] } } } },
      null,
      2,
    )}\n`,
  );
}

async function readRowState(key: string) {
  return await browser.execute((rowTestId) => {
    const row = document.querySelector<HTMLButtonElement>(`[data-testid="${rowTestId}"]`);
    return row
      ? {
          status: row.dataset.syncStatus ?? null,
          checked: row.getAttribute("aria-checked"),
          text: row.textContent ?? "",
        }
      : null;
  }, `remote-sync-row-${key}`);
}

async function readRowTargetModel(key: string) {
  return await browser.execute(
    (testId) => document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? null,
    `remote-sync-row-target-model-${key}`,
  );
}

async function readRowError(key: string) {
  return await browser.execute(
    (testId) => document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? null,
    `remote-sync-row-error-${key}`,
  );
}

async function writeLocalAgentState(home: string, state: unknown): Promise<void> {
  const stateDir = join(home, ".spark", "v2");
  await mkdir(stateDir, { recursive: true });
  await writeFile(join(stateDir, "agents-state.json"), `${JSON.stringify(state, null, 2)}\n`);
}

async function readRemoteAgentState(container: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readRemoteContainerFile(container, REMOTE_STATE_FILE)) as Record<
    string,
    unknown
  >;
}

async function readRowHint(key: string) {
  return await browser.execute(
    (hintTestId) => document.querySelector(`[data-testid="${hintTestId}"]`)?.textContent ?? null,
    `remote-sync-row-hint-${key}`,
  );
}

async function waitForRowHint(key: string, hint: string, timeoutMsg: string) {
  await browser.waitUntil(async () => (await readRowHint(key)) === hint, {
    timeout: 60_000,
    timeoutMsg: `${CASE_MARKER}: ${timeoutMsg}`,
  });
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

/** Close the sync popup and the settings page, and return to the current (remote) tab. */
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

/** The text of the subagent candidates in the input suggestion panel; returns null when the panel is not open. */
async function readSubagentSuggestions(): Promise<string[] | null> {
  return await browser.execute(
    (panelTestId, optionPrefix) => {
      if (!document.querySelector(`[data-testid="${panelTestId}"]`)) return null;
      return Array.from(document.querySelectorAll<HTMLElement>(`[data-testid^="${optionPrefix}-"]`))
        .filter((option) => (option.dataset.optionId ?? "").startsWith("subagent:"))
        .map((option) => option.textContent ?? "");
    },
    TID_PROMPT_SUGGESTION_PANEL,
    TID_PROMPT_SUGGESTION_OPTION,
  );
}

/** Type a / query in the current remote project's input box, and wait for the subagent candidates to contain name. */
async function waitForSubagentSuggestion(name: string, timeoutMsg: string): Promise<string[]> {
  await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, SLASH_QUERY, {
    timeout: 30_000,
    timeoutMsg: `${CASE_MARKER}: 远程项目没有可输入的输入框`,
  });
  let suggestions: string[] | null = null;
  await browser
    .waitUntil(
      async () => {
        suggestions = await readSubagentSuggestions();
        return Boolean(suggestions?.some((text) => text.includes(name)));
      },
      { timeout: 30_000, interval: 500 },
    )
    .catch((error: unknown) => {
      throw new Error(`${CASE_MARKER}: ${timeoutMsg}；当前候选=${JSON.stringify(suggestions)}`, {
        cause: error,
      });
    });
  return suggestions ?? [];
}

async function waitForRowStatus(key: string, status: string, timeoutMsg: string) {
  await browser.waitUntil(async () => (await readRowState(key))?.status === status, {
    timeout: 60_000,
    timeoutMsg: `${CASE_MARKER}: ${timeoutMsg}`,
  });
  return (await readRowState(key))!;
}

describe(`${CASE_MARKER}: 数据同步页推送子智能体`, () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DSYNC-09-01 推送带模型和工具配置的子智能体，远端文件字节与本机一致", async function () {
    this.timeout(20 * 60_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    const container = readRemoteDockerContainer(CASE_MARKER);
    const workspacePath = config.workspacePaths[0];

    const localHome = getE2EAppDataPaths().homeDir;
    const localAgents = join(localHome, ".spark", "agents");
    await mkdir(localAgents, { recursive: true });
    await writeFile(join(localAgents, AGENT_FILE), AGENT_CONTENT);
    await writeLocalDependencies(localHome);

    await prepareSSHConnectionPage(CASE_MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });
    await connectSSHWorkspace({ caseMarker: CASE_MARKER, config, workspacePath });

    await openDataSyncDialog();

    // The overview has a subagents row; on entering the category page the item shows "Push" and is checked by default.
    await waitForTestIdByDom("remote-sync-overview-subagents", {
      timeout: 60_000,
      timeoutMsg: `${CASE_MARKER}: 概览没有子智能体一行`,
    });
    await clickTestIdByDom("remote-sync-tab-subagents");
    const row = await waitForRowStatus(AGENT_KEY, "push", "本机子智能体没有显示为「推送」");
    expect(row.checked).toBe("true");
    expect(row.text).toContain(AGENT_NAME);
    // After the MCP and skills categories finish loading, the row merges and shows dependencies the local side has and the remote lacks; ones neither side has show no hint.
    // The hint does not change the row state or the default tick.
    await waitForRowHint(AGENT_KEY, DEPENDENCY_HINT, "子智能体没有显示缺失依赖提示");
    expect((await readRowState(AGENT_KEY))?.checked).toBe("true");

    await clickTestIdByDom("remote-sync-push", {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 推送子智能体按钮不可用`,
    });
    await waitForRowStatus(AGENT_KEY, "synced", "推送后子智能体没有变为「已同步」");
    // The dependency is still not pushed: the hint stays, and does not block the push.
    expect(await readRowHint(AGENT_KEY)).toBe(DEPENDENCY_HINT);

    const local = await readFile(join(localAgents, AGENT_FILE), "utf-8");
    expect(await readRemoteContainerFile(container, `${REMOTE_AGENTS}/${AGENT_FILE}`)).toBe(local);
    expect(local).toBe(AGENT_CONTENT);
  });

  it("DSYNC-09-02 推送后，已打开的远程项目输入 / 能看到新子智能体", async function () {
    this.timeout(10 * 60_000);
    const localAgents = join(getE2EAppDataPaths().homeDir, ".spark", "agents");
    await writeFile(
      join(localAgents, SLASH_AGENT_FILE),
      `---\nname: ${SLASH_AGENT_NAME}\ndescription: ${CASE_MARKER} slash\n---\nSlash prompt.\n`,
    );

    // First let the remote project's / suggestions load and cache: the subagent pushed in 09-01 is listed, and the new subagent is not yet.
    await closeDataSyncDialogAndSettings();
    const before = await waitForSubagentSuggestion(
      AGENT_NAME,
      "已打开的远程项目 / 建议没有 09-01 推送的子智能体",
    );
    expect(before.some((text) => text.includes(SLASH_AGENT_NAME))).toBe(false);
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "");

    await openDataSyncDialog();
    await clickTestIdByDom("remote-sync-tab-subagents", { timeout: 60_000 });
    const row = await waitForRowStatus(SLASH_AGENT_KEY, "push", "新子智能体没有显示为「推送」");
    expect(row.checked).toBe("true");
    await clickTestIdByDom("remote-sync-push", {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 推送子智能体按钮不可用`,
    });
    await waitForRowStatus(SLASH_AGENT_KEY, "synced", "推送后新子智能体没有变为「已同步」");

    // Without reopening the project: the new subagent appears directly in the same remote project's / suggestions.
    await closeDataSyncDialogAndSettings();
    await waitForSubagentSuggestion(SLASH_AGENT_NAME, "推送后远程项目 / 建议没有新子智能体");
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "");
  });

  it("DSYNC-09-03 推送内置子智能体的模型覆盖，只改选中的覆盖并保留远端其他字段", async function () {
    this.timeout(10 * 60_000);
    const container = readRemoteDockerContainer(CASE_MARKER);
    const localHome = getE2EAppDataPaths().homeDir;
    await writeLocalAgentState(localHome, {
      disabledAgentIds: [],
      builtInModelSelectionOverrides: { Explore: EXPLORE_LOCAL, "general-purpose": GENERAL_LOCAL },
      pluginAgentModelSelectionOverrides: {},
    });
    await writeRemoteContainerFile(
      container,
      REMOTE_STATE_FILE,
      `${JSON.stringify(
        {
          ...REMOTE_OTHER_FIELDS,
          builtInModelSelectionOverrides: { "general-purpose": GENERAL_REMOTE },
        },
        null,
        2,
      )}\n`,
    );

    await openDataSyncDialog();
    await clickTestIdByDom("remote-sync-tab-subagents", { timeout: 60_000 });
    // Override only on the local side: "Push" is checked by default, and the description row shows the local model and reasoning level.
    const explore = await waitForRowStatus(EXPLORE_KEY, "push", "Explore 覆盖没有显示为「推送」");
    expect(explore.checked).toBe("true");
    expect(explore.text).toContain("Explore");
    expect(explore.text).toContain("内置 · 模型 e2e-dsync-explore-model · 推理档位 high");
    // Different on the two sides: "Diff" is unchecked by default, and the description below shows the remote's current model.
    const general = await waitForRowStatus(
      GENERAL_KEY,
      "difference",
      "general-purpose 覆盖没有显示为「差异」",
    );
    expect(general.checked).toBe("false");
    expect(general.text).toContain("内置 · 模型 e2e-dsync-general-local");
    expect(await readRowTargetModel(GENERAL_KEY)).toBe(
      "远端：e2e-dsync-general-remote · 推理档位 low",
    );
    expect(await readRowTargetModel(EXPLORE_KEY)).toBeNull();

    // After the list loads the remote changes general-purpose again: the override returns a conflict and is not written, and Explore is created as usual.
    await clickTestIdByDom(`remote-sync-row-${GENERAL_KEY}`);
    await browser.waitUntil(async () => (await readRowState(GENERAL_KEY))?.checked === "true", {
      timeout: 10_000,
      timeoutMsg: `${CASE_MARKER}: general-purpose 行没有被勾选`,
    });
    await writeRemoteContainerFile(
      container,
      REMOTE_STATE_FILE,
      `${JSON.stringify(
        {
          ...REMOTE_OTHER_FIELDS,
          builtInModelSelectionOverrides: { "general-purpose": GENERAL_REMOTE_CHANGED },
        },
        null,
        2,
      )}\n`,
    );
    await clickTestIdByDom("remote-sync-push", {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 推送子智能体按钮不可用`,
    });
    await waitForRowStatus(EXPLORE_KEY, "synced", "推送后 Explore 覆盖没有变为「已同步」");
    await browser.waitUntil(
      async () => (await readRowError(GENERAL_KEY)) === "远端已变化，请刷新后重试",
      { timeout: 60_000, timeoutMsg: `${CASE_MARKER}: general-purpose 没有提示远端已变化` },
    );
    let remote = await readRemoteAgentState(container);
    expect(remote.builtInModelSelectionOverrides).toEqual({
      Explore: EXPLORE_LOCAL,
      "general-purpose": GENERAL_REMOTE_CHANGED,
    });
    // After the push the list reloads: the diff row shows the remote's new model.
    await browser.waitUntil(
      async () => (await readRowTargetModel(GENERAL_KEY)) === "远端：e2e-dsync-general-changed",
      { timeout: 60_000, timeoutMsg: `${CASE_MARKER}: 差异行没有显示远端新的模型` },
    );

    // After the push, the refresh keeps the failed item's tick, and pushing again overwrites the remote; both rows are "Synced", and other remote fields are kept as is.
    expect((await readRowState(GENERAL_KEY))?.checked).toBe("true");
    await clickTestIdByDom("remote-sync-push", {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 推送子智能体按钮不可用`,
    });
    await waitForRowStatus(GENERAL_KEY, "synced", "覆盖后 general-purpose 没有变为「已同步」");
    expect(await readRowTargetModel(GENERAL_KEY)).toBeNull();
    remote = await readRemoteAgentState(container);
    expect(remote.builtInModelSelectionOverrides).toEqual({
      Explore: EXPLORE_LOCAL,
      "general-purpose": GENERAL_LOCAL,
    });
    expect(remote.disabledAgentIds).toEqual(REMOTE_OTHER_FIELDS.disabledAgentIds);
    expect(remote.pluginAgentModelSelectionOverrides).toEqual(
      REMOTE_OTHER_FIELDS.pluginAgentModelSelectionOverrides,
    );
    expect(remote["x-e2e-marker"]).toBe(CASE_MARKER);

    // The local side clears the Explore override (inherits the default): after reopening the popup Explore is no longer listed, and the remote override is unchanged.
    await writeLocalAgentState(localHome, {
      disabledAgentIds: [],
      builtInModelSelectionOverrides: { "general-purpose": GENERAL_LOCAL },
      pluginAgentModelSelectionOverrides: {},
    });
    await closeDataSyncDialogAndSettings();
    await openDataSyncDialog();
    await clickTestIdByDom("remote-sync-tab-subagents", { timeout: 60_000 });
    await waitForRowStatus(
      GENERAL_KEY,
      "synced",
      "重开弹窗后 general-purpose 没有显示为「已同步」",
    );
    expect(await readRowState(EXPLORE_KEY)).toBeNull();
    remote = await readRemoteAgentState(container);
    expect(remote.builtInModelSelectionOverrides).toEqual({
      Explore: EXPLORE_LOCAL,
      "general-purpose": GENERAL_LOCAL,
    });
  });

  it("DSYNC-09-04 列表加载后远端出现覆盖或状态文件损坏：新建返回冲突、不覆盖远端的值；损坏时覆盖项失败、文件不变", async function () {
    this.timeout(10 * 60_000);
    const container = readRemoteDockerContainer(CASE_MARKER);
    const localHome = getE2EAppDataPaths().homeDir;
    const remoteWith = (overrides: Record<string, unknown>) =>
      `${JSON.stringify({ ...REMOTE_OTHER_FIELDS, builtInModelSelectionOverrides: overrides }, null, 2)}\n`;
    // Continuing 09-03: the local side has both overrides, and the remote has only general-purpose (consistent on both sides).
    await writeLocalAgentState(localHome, {
      disabledAgentIds: [],
      builtInModelSelectionOverrides: { Explore: EXPLORE_LOCAL, "general-purpose": GENERAL_LOCAL },
      pluginAgentModelSelectionOverrides: {},
    });
    await writeRemoteContainerFile(
      container,
      REMOTE_STATE_FILE,
      remoteWith({ "general-purpose": GENERAL_LOCAL }),
    );
    await closeDataSyncDialogAndSettings();
    await openDataSyncDialog();
    await clickTestIdByDom("remote-sync-tab-subagents", { timeout: 60_000 });
    expect(
      (await waitForRowStatus(EXPLORE_KEY, "push", "Explore 没有显示为「推送」")).checked,
    ).toBe("true");
    await waitForRowStatus(GENERAL_KEY, "synced", "general-purpose 没有显示为「已同步」");

    // After the list loads an Explore override appears on the remote: create (createOnly) returns a conflict, and does not overwrite the remote's value.
    const exploreRemote = { providerId: OVERRIDE_PROVIDER, modelId: "e2e-dsync-explore-remote" };
    await writeRemoteContainerFile(
      container,
      REMOTE_STATE_FILE,
      remoteWith({ "general-purpose": GENERAL_LOCAL, Explore: exploreRemote }),
    );
    await clickTestIdByDom("remote-sync-push", {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 推送子智能体按钮不可用`,
    });
    await browser.waitUntil(
      async () => (await readRowError(EXPLORE_KEY)) === "远端已变化，请刷新后重试",
      { timeout: 60_000, timeoutMsg: `${CASE_MARKER}: Explore 新建冲突没有提示远端已变化` },
    );
    // Compare by content: the existing state file migration re-sorts this map in a fixed order (Explore, general-purpose) and rewrites the file.
    const remote = await readRemoteAgentState(container);
    expect(remote.builtInModelSelectionOverrides).toEqual({
      "general-purpose": GENERAL_LOCAL,
      Explore: exploreRemote,
    });
    expect(remote.disabledAgentIds).toEqual(REMOTE_OTHER_FIELDS.disabledAgentIds);
    // Refresh after the push: the remote already has an Explore override, and the row becomes "Diff" and shows the remote's model.
    await waitForRowStatus(EXPLORE_KEY, "difference", "冲突后 Explore 没有变为「差异」");
    await browser.waitUntil(
      async () => (await readRowTargetModel(EXPLORE_KEY)) === "远端：e2e-dsync-explore-remote",
      { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 冲突后差异行没有显示远端的模型` },
    );

    // The remote state file is corrupted: the list treats it as no override (both items are "Push"); these items fail on push, and the file is kept as is.
    const corrupt = "{ not json\n";
    await writeRemoteContainerFile(container, REMOTE_STATE_FILE, corrupt);
    await closeDataSyncDialogAndSettings();
    await openDataSyncDialog();
    await clickTestIdByDom("remote-sync-tab-subagents", { timeout: 60_000 });
    await waitForRowStatus(EXPLORE_KEY, "push", "状态文件损坏时 Explore 没有显示为「推送」");
    await waitForRowStatus(
      GENERAL_KEY,
      "push",
      "状态文件损坏时 general-purpose 没有显示为「推送」",
    );
    await clickTestIdByDom("remote-sync-push", {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 推送子智能体按钮不可用`,
    });
    for (const key of [EXPLORE_KEY, GENERAL_KEY]) {
      await browser.waitUntil(
        async () => {
          const error = await readRowError(key);
          return Boolean(error?.startsWith("同步失败：") && error.includes("is not valid JSON"));
        },
        { timeout: 60_000, timeoutMsg: `${CASE_MARKER}: ${key} 没有提示状态文件损坏` },
      );
    }
    expect(await readRemoteContainerFile(container, REMOTE_STATE_FILE)).toBe(corrupt);
    // Later specs in the same runner share the container: restore to no state file, so the remote subagent does not keep taking the built-in fallback.
    await execInRemoteContainer(container, ["rm", "-f", REMOTE_STATE_FILE]);
  });
});
