import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { selectTaskOrganizeMode } from "#e2e/helpers/workspace-agent-warmup";
import {
  openSSHSourceDirectory,
  waitForSSHDirectoryStep,
  selectSSHRemoteDirectory,
} from "#e2e/helpers/ssh-remote-p0";
import {
  disconnectRemoteSource,
  reconnectRemoteProject,
} from "#e2e/helpers/remote-project-actions";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  parseProvisioningSyncEvents,
  type ProvisioningSyncEvent,
} from "#e2e/helpers/provisioning-sync-evidence";
import { createHeldResponseProxy } from "#e2e/helpers/ssh-held-response-proxy";
import {
  parseRemoteWorkspaceIdentity,
  providerProvisioningResultSchema,
  type AppSettings,
} from "@spark/shared";
import {
  TID_CONFIRM_DIALOG_CONFIRM,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  getE2EAppDataPaths,
  clickTestIdByDom,
  clickTestIdByWebDriver,
  readSettings,
} from "#e2e/helpers/desktop-app";
import {
  getUpstreamRequestEvidence,
  getUpstreamRequestRecordCount,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import { createCustomOpenAIChatCompletionsProvider } from "#e2e/helpers/custom-openai-provider";
import {
  selectUpstreamProviderModelById,
  selectUpstreamThoughtLevelValue,
} from "#e2e/helpers/upstream-provider";
import {
  connectSSHWorkspaceAndSendFirstTurn,
  prepareSSHLifecycle,
  readRemoteCoreIdentity,
  readTaskRowInProject,
  sendSSHFollowTurn,
  SSH_LIFECYCLE_MODEL_ID,
  SSH_LIFECYCLE_THOUGHT_LEVEL,
  type SSHLifecycleProvider,
  type SSHLifecycleTask,
} from "#e2e/helpers/ssh-remote-lifecycle";
import {
  getV4ModelConfig,
  selectV4TaskById,
  sendV4PromptAndWaitAccepted,
  waitForV4AssistantMessageContaining,
  waitForV4ComposerSelectionReady,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";
import {
  readHostProcesses,
  readRemoteTabSnapshot,
  runSSHCommand,
  waitForRemoteTab,
  type SSHConnectionConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { sel } from "#e2e/helpers/selectors";

const CASE_MARKER = "E2E_R3_PROVISIONING_GUI";
// The reply body of fixture r3-provisioning-gui-reconnect-main carries no E2E_ prefix, consistent with the lifecycle helper's replyMarker convention.
const CASE_REPLY = "R3_PROVISIONING_GUI_REPLY";
// An unknown custom model inherits only the Built-in fallback's disabled level; the product requires an explicit choice after switching models, and the send key is disabled when unchosen.
const B05_THOUGHT_LEVEL = "disabled";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-provisioning-gui",
);
const REMOTE_SYNC_TIMEOUT_MS = 90_000;

async function readRemotePersonalConfig(config: SSHConnectionConfig): Promise<string> {
  const result = await runSSHCommand(config, 'cat "$HOME/.spark/v2/provider_config.json"');
  return result.code === 0 ? result.stdout : "";
}

async function waitForRemotePersonalConfig(
  config: SSHConnectionConfig,
  predicate: (text: string) => boolean,
  description: string,
  timeout = REMOTE_SYNC_TIMEOUT_MS,
): Promise<string> {
  let latest = "";
  await browser.waitUntil(
    async () => {
      latest = await readRemotePersonalConfig(config);
      return predicate(latest);
    },
    {
      timeout,
      interval: 1000,
      timeoutMsg: `${CASE_MARKER}: 远端 Personal 配置未满足: ${description}`,
    },
  );
  return latest;
}

async function openModelProviderSettings(): Promise<void> {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 15_000, timeoutMsg: "没有设置入口" });
  await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15_000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "modelProvider"), {
    timeout: 15_000,
    timeoutMsg: "设置页没有模型供应商分区",
  });
}

async function deleteProviderThroughSettings(providerName: string): Promise<void> {
  await openModelProviderSettings();
  // Select that provider's navigation item, then open the confirm box through "Delete" in the card header's "More" menu and confirm.
  await browser.waitUntil(
    () =>
      browser.execute((name) => {
        const nav = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
          (element) =>
            (element.dataset.testid ?? "").startsWith("model-provider-nav-item") &&
            element.innerText.includes(name),
        );
        if (!nav) return false;
        nav.click();
        return true;
      }, providerName),
    { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 设置页没有 provider ${providerName}` },
  );
  // Bug root cause: Todo115 (8d16f98136) moved the card header's standalone trash button into the "More" dropdown menu,
  // and the delete item is a role=menuitem rendered only after the menu expands. The old form fell back to locating the visible trash <button>,
  // and after the redesign it matched only the model row's "Delete" button, a path that deletes a Personal Model directly without a confirmation, so
  // this case never got the confirm box, and also deleted the model of the just-created provider. Here, the same entry as settings-ui-polish
  // is used; the Radix menu trigger depends on pointerdown, and must use a real WebDriver click.
  await clickTestIdByWebDriver("model-provider-actions-button", {
    timeout: 15_000,
    timeoutMsg: `${CASE_MARKER}: provider ${providerName} 没有“更多”操作菜单`,
  });
  const deleteItem = $('[role="menuitem"]:has(svg.lucide-trash-2)');
  await deleteItem.waitForDisplayed({
    timeout: 15_000,
    timeoutMsg: `${CASE_MARKER}: “更多”菜单里没有删除项`,
  });
  await deleteItem.click();
  await clickTestIdByDom(TID_CONFIRM_DIALOG_CONFIRM, {
    timeout: 20_000,
    timeoutMsg: `${CASE_MARKER}: 删除 provider 没有出现确认`,
  });
  await browser.waitUntil(
    // The notice after deletion may still carry the Provider name; check only the provider navigation, and remote deletion has its own file reconciliation.
    () =>
      browser.execute(
        (name) =>
          !Array.from(
            document.querySelectorAll<HTMLElement>('[data-testid^="model-provider-nav-item"]'),
          ).some((element) => element.innerText.includes(name)),
        providerName,
      ),
    { timeout: 20_000, timeoutMsg: `${CASE_MARKER}: provider ${providerName} 删除后仍在设置页` },
  );
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 15_000, timeoutMsg: "设置页无返回" });
}

async function readSyncEvents(directory: string): Promise<ProvisioningSyncEvent[]> {
  const files = (await readdir(directory)).filter((name) => name.endsWith(".log")).sort();
  const contents = await Promise.all(files.map((name) => readFile(join(directory, name), "utf8")));
  return contents.flatMap(parseProvisioningSyncEvents);
}

async function assertManagementAvailableBeforeHold(sourceId: string): Promise<void> {
  const source = (await readSettings()).sourceServers?.find(
    (item) => item.sourceServerId === sourceId,
  );
  if (!source) throw new Error(`${CASE_MARKER}: 故障前没有已保存 Source`);
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 15_000 });
  await $(sel(TID_SETTINGS_PAGE)).waitForDisplayed({ timeout: 15_000 });
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "remoteDevices"), { timeout: 15_000 });
  // RDUX-13: disconnect is in the device row's "More" menu; open the menu by sourceServerId to confirm the entry is available.
  const trigger = $(
    `[data-source-server-card="${sourceId}"] [data-device-row-actions] button[aria-haspopup="menu"]`,
  );
  await browser.waitUntil(
    async () => {
      await trigger.click();
      const available = await browser.execute(() =>
        Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')).some(
          (item) =>
            !item.hasAttribute("data-disabled") &&
            /^(断开|Disconnect)/u.test(item.textContent?.trim() ?? ""),
        ),
      );
      await browser.keys("Escape");
      return available;
    },
    {
      timeout: 30_000,
      interval: 500,
      timeoutMsg: `${CASE_MARKER}: 健康链路下设备管理也没有断开入口`,
    },
  );
  await mkdir(artifactDir, { recursive: true });
  await browser.saveScreenshot(resolve(artifactDir, "management-before-hold.png"));
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 15_000 });
}

async function readAppliedSyncCount(config: SSHConnectionConfig): Promise<number> {
  const result = await runSSHCommand(
    config,
    'cat "$HOME/.spark/v2/runtime/provider/provisioning.json"',
  );
  expect(result.code).toBe(0);
  const journal = JSON.parse(result.stdout) as {
    records?: Array<{ syncId: string; result: unknown }>;
  };
  if (!Array.isArray(journal.records))
    throw new Error(`${CASE_MARKER}: 缺少真实 Provisioning journal`);
  return journal.records.filter((record) => {
    const value = providerProvisioningResultSchema.parse(record.result);
    expect(value.syncId).toBe(record.syncId);
    return value.status === "applied";
  }).length;
}

async function assertConnectedSyncFailureRecovery(options: {
  config: SSHConnectionConfig;
  desktopTarget: SSHConnectionConfig;
  task: SSHLifecycleTask;
  sibling: { identity: string; workspacePath: string; remoteSessionId: string };
  provider: SSHLifecycleProvider;
  facts: Record<string, unknown>;
}): Promise<void> {
  const { config, desktopTarget, task, sibling, provider, facts } = options;
  const directory = await browser.electron.execute(() => process.env.SPARK_E2E_RUNTIME_LOG_DIR);
  if (!directory) throw new Error(`${CASE_MARKER}: 缺少本次 Main 日志目录`);
  const beforeEvents = await readSyncEvents(directory);
  const keys = [...new Set(beforeEvents.map((event) => event.environmentKey))];
  expect(keys).toHaveLength(1);
  expect(beforeEvents.some((event) => event.kind === "completed")).toBe(true);
  const environmentKey = keys[0]!;
  const readNewEvents = async () =>
    (await readSyncEvents(directory))
      .slice(beforeEvents.length)
      .filter((event) => event.environmentKey === environmentKey);
  const beforeConfig = await readRemotePersonalConfig(config);
  expect(beforeConfig).toContain(provider.name);
  const core = await readRemoteCoreIdentity(config, CASE_MARKER);
  const owner = await runSSHCommand(
    config,
    `test "$(id -u)" -ne 0 && test "$(id -u)" = "$(stat -c %u /proc/${core.pid})"`,
  );
  expect(owner.code).toBe(0);
  const mode = await runSSHCommand(config, 'stat -c %a "$HOME/.spark/v2"');
  expect(mode.code).toBe(0);
  const originalMode = mode.stdout.trim();
  expect(originalMode).toMatch(/^[0-7]{3,4}$/u);
  facts.connectedSyncFaultSetup = { originalMode, corePid: core.pid, environmentKey };
  const failedName = `R3 Failed Sync ${Date.now()}`;
  let warningCount = 0;
  try {
    // Create a real write failure only in this case's Source config directory; subdirectories and config reads still work.
    // The mode of the file itself is not enough to block an atomic rename in the same directory, so control the parent directory's write permission.
    const denied = await runSSHCommand(
      config,
      'set -eu; d="$HOME/.spark/v2"; test ! -e "$d/.r3-write-denial-probe"; chmod 0555 "$d"; if touch "$d/.r3-write-denial-probe" 2>/dev/null; then rm "$d/.r3-write-denial-probe"; exit 74; fi; printf WRITE_DENIED',
    );
    expect(denied.code).toBe(0);
    expect(denied.stdout.trim()).toBe("WRITE_DENIED");
    facts.connectedSyncWriteDenied = true;
    await browser.execute((name) => {
      const view = window as Window & {
        __r3ProvisioningFeedback?: { observer: MutationObserver; states: string[] };
      };
      const states: string[] = [];
      const capture = () => {
        for (const element of document.querySelectorAll<HTMLElement>(
          "[data-provider-detail-feedback-state]",
        )) {
          if (!element.textContent?.includes(name)) continue;
          const state = element.dataset.providerDetailFeedbackState;
          if (state && !states.includes(state)) states.push(state);
        }
      };
      const observer = new MutationObserver(capture);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-provider-detail-feedback-state"],
        characterData: true,
      });
      view.__r3ProvisioningFeedback = { observer, states };
      capture();
    }, failedName);
    const failedProvider = await createCustomOpenAIChatCompletionsProvider({
      baseURL: provider.tunnel.baseURL,
      modelId: "r3-failed-sync-model",
      providerName: failedName,
    });
    expect(await readFile(getE2EAppDataPaths().configFile, "utf8")).toContain(failedName);
    facts.connectedSyncLocalSaveCompleted = true;
    await browser.waitUntil(
      async () =>
        (await readNewEvents()).some(
          (event) =>
            event.kind === "warning" &&
            event.trigger === "personal-config" &&
            event.status === "failed",
        ),
      { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 真实写入失败后没有结构化同步 warning` },
    );
    await browser.waitUntil(
      () =>
        browser.execute(
          () =>
            (
              window as Window & { __r3ProvisioningFeedback?: { states: string[] } }
            ).__r3ProvisioningFeedback?.states.includes("success") ?? false,
        ),
      {
        timeout: 15_000,
        timeoutMsg: `${CASE_MARKER}: 远端同步失败时，本机没有给出真实保存成功反馈`,
      },
    );
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
      timeout: 15_000,
      timeoutMsg: "同步失败后本机保存未返回设置页",
    });
    expect(await readRemotePersonalConfig(config)).toBe(beforeConfig);
    expect((await readRemoteTabSnapshot(task.identity)).remoteSessionId).toBe(task.remoteSessionId);
    expect((await readRemoteTabSnapshot(sibling.identity)).remoteSessionId).toBe(
      sibling.remoteSessionId,
    );
    const saved: Partial<AppSettings> = JSON.parse(
      await readFile(join(getE2EAppDataPaths().appDataDir, "setting.json"), "utf8"),
    );
    const savedConnections = saved.lastWorkspaceSession ?? [];
    facts.connectionPersistenceDuringFailure = savedConnections.flatMap((entry) =>
      entry.kind === "remote"
        ? [
            {
              workspacePath: entry.workspacePath,
              diskIdentity: entry.workspaceIdentity,
              lastConnectionStatus: entry.lastConnectionStatus,
            },
          ]
        : [],
    );
    // On disk, for compatibility with the old desktop, it is rewritten to a legacy identity; first prove ownership from canonical history, then find the on-disk entry by line and path.
    for (const expected of [
      { identity: task.identity, workspacePath: task.workspacePath },
      sibling,
    ]) {
      const sourceId = parseRemoteWorkspaceIdentity(expected.identity)?.sourceServerId;
      const history = saved.sourceServerWorkspaceHistory?.find(
        (item) =>
          item.workspaceIdentity === expected.identity &&
          item.workspacePath === expected.workspacePath,
      );
      expect(sourceId).toBeTruthy();
      expect(history?.sourceServerId).toBe(sourceId);
      const entry = savedConnections.find(
        (item) =>
          item.kind === "remote" &&
          item.workspacePath === expected.workspacePath &&
          item.target.kind === "ssh" &&
          item.target.host === desktopTarget.host &&
          item.target.port === desktopTarget.port &&
          item.target.username === desktopTarget.username,
      );
      if (entry?.kind !== "remote") throw new Error(`${CASE_MARKER}: 同步失败后远程条目丢失`);
      expect(entry.lastConnectionStatus).toBe("connected");
    }
    // Creating a provider and model in the GUI produces several legitimate saves; wait for this group of events to close out before checking there is no timed retry.
    let previousCount = -1;
    let lastChangeAt = Date.now();
    await browser.waitUntil(
      async () => {
        const events = await readNewEvents();
        if (events.length !== previousCount) {
          previousCount = events.length;
          lastChangeAt = Date.now();
        }
        return events.length > 0 && Date.now() - lastChangeAt >= 3_000;
      },
      {
        timeout: 30_000,
        interval: 250,
        timeoutMsg: `${CASE_MARKER}: 保存完成后同步失败事件没有收口`,
      },
    );
    const settled = await readNewEvents();
    facts.connectedSyncWarningsObserved = settled;
    expect(settled.every((event) => event.kind === "warning" && event.status === "failed")).toBe(
      true,
    );
    warningCount = settled.length;
    await browser.pause(10_000);
    expect(await readNewEvents()).toEqual(settled);
    const feedbackStates = await browser.execute(
      () =>
        (window as Window & { __r3ProvisioningFeedback?: { states: string[] } })
          .__r3ProvisioningFeedback?.states ?? [],
    );
    expect(feedbackStates).toContain("success");
    expect(feedbackStates).not.toContain("failure");
    facts.connectedSyncFailure = {
      localProviderSaved: failedProvider.id,
      warningCount,
      warnings: settled,
      remoteConfigUnchanged: true,
      originalSessionsRetained: true,
      localFeedbackStates: feedbackStates,
      noRetryObservationMs: 10_000,
    };
  } finally {
    await browser
      .execute(() => {
        const view = window as Window & {
          __r3ProvisioningFeedback?: { observer: MutationObserver };
        };
        view.__r3ProvisioningFeedback?.observer.disconnect();
        delete view.__r3ProvisioningFeedback;
      })
      .catch(() => undefined);
    const restored = await runSSHCommand(config, `chmod ${originalMode} "$HOME/.spark/v2"`);
    expect(restored.code).toBe(0);
  }

  // After disk write ability is restored, first verify the task on the old config can continue, without yet triggering a new Provider save.
  // Other persistence limits during the config directory write fault must not be misjudged as a connection lifecycle regression.
  expect(await readRemotePersonalConfig(config)).toBe(beforeConfig);
  await sendSSHFollowTurn(task, CASE_MARKER);
  expect(await readRemotePersonalConfig(config)).toBe(beforeConfig);
  facts.existingTaskWorksBeforeResave = true;
  const beforeRecoverySave = (await readSyncEvents(directory)).length;
  const repairedName = `R3 Recovered Sync ${Date.now()}`;
  await createCustomOpenAIChatCompletionsProvider({
    baseURL: provider.tunnel.baseURL,
    modelId: "r3-recovered-sync-model",
    providerName: repairedName,
  });
  await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
    timeout: 15_000,
    timeoutMsg: "修复后保存未返回设置页",
  });
  await waitForRemotePersonalConfig(
    config,
    (text) => text.includes(failedName) && text.includes(repairedName),
    "修复写权限后，新保存下发包含此前失败编辑的最新完整快照",
  );
  await browser.waitUntil(
    async () =>
      (await readSyncEvents(directory))
        .slice(beforeRecoverySave)
        .some(
          (event) =>
            event.environmentKey === environmentKey &&
            event.kind === "completed" &&
            event.trigger === "personal-config" &&
            event.status === "applied",
        ),
    { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 修复后再次保存没有真实同步完成记录` },
  );
  expect((await readRemoteTabSnapshot(task.identity)).remoteSessionId).toBe(task.remoteSessionId);
  expect((await readRemoteTabSnapshot(sibling.identity)).remoteSessionId).toBe(
    sibling.remoteSessionId,
  );
  expect((await readNewEvents()).filter((event) => event.kind === "warning")).toHaveLength(
    warningCount,
  );
  await sendSSHFollowTurn(task, CASE_MARKER);
  const afterCore = await readRemoteCoreIdentity(config, CASE_MARKER);
  expect(afterCore.pid).toBe(core.pid);
  expect(afterCore.startTicks).toBe(core.startTicks);
  facts.connectedSyncRecovery = {
    bothEditsApplied: true,
    sameSessions: true,
    sameCore: true,
    nextTurnCompleted: true,
  };
}

describe(`${CASE_MARKER}: 本地 Provider 保存/删除/断线期间修改经 Provisioning 到达 SSH 目标`, () => {
  let provider: SSHLifecycleProvider | null = null;
  let proxy: Awaited<ReturnType<typeof createHeldResponseProxy>> | null = null;
  const facts: Record<string, unknown> = {};

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "provisioning-gui.json"), JSON.stringify(facts, null, 2));
    await provider?.tunnel.close().catch(() => undefined);
    provider = null;
    await proxy?.close().catch(() => undefined);
    proxy = null;
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("R3A-PRV-04/05/12/13 保存删除真实同步、旧 RPC 未返回时断开、失败只告警并可再次保存恢复", async function () {
    this.timeout(30 * 60_000);
    const prepared = await prepareSSHLifecycle(CASE_MARKER);
    provider = prepared.provider;
    // The model replay tunnel and the control probe still go direct; hold only the old sync RPC reply on the Desktop product chain.
    proxy = await createHeldResponseProxy(prepared.config);
    const desktopConfig = { ...prepared.config, host: "127.0.0.1", port: proxy.port };
    const [workspaceA] = prepared.config.workspacePaths;
    const taskA = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config: desktopConfig,
      label: "A",
      provider,
      workspacePath: workspaceA,
    });
    const workspaceB = prepared.config.workspacePaths[1];
    await openSSHSourceDirectory(desktopConfig, CASE_MARKER);
    await waitForSSHDirectoryStep(CASE_MARKER);
    await selectSSHRemoteDirectory(workspaceB, CASE_MARKER);
    const initialB = await waitForRemoteTab({ caseMarker: CASE_MARKER, expectedPath: workspaceB });
    const initial = await waitForRemotePersonalConfig(
      prepared.config,
      (text) => text.includes(provider!.name),
      "首连后含 lifecycle provider",
    );
    facts.initialContainsSeeded = initial.includes(provider.name);

    // PRV-04: while online, really save a new provider via the settings page, and a successful save triggers the sync.
    const onlineName = `R3 Online Save ${Date.now()}`;
    const online = await createCustomOpenAIChatCompletionsProvider({
      baseURL: provider.tunnel.baseURL,
      modelId: "r3-online-model",
      providerName: onlineName,
    });
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
      timeout: 15_000,
      timeoutMsg: "设置页无返回",
    });
    const syncedOnline = await waitForRemotePersonalConfig(
      prepared.config,
      (text) => text.includes(onlineName),
      "在线保存的 provider 到达远端",
    );
    facts.onlineSave = {
      providerId: online.id,
      remoteContainsLabel: syncedOnline.includes(onlineName),
    };
    expect(syncedOnline).toContain(provider.name);

    // B-05 regression: Provider sync happens while an existing Agent is alive; the next new-Provider request must
    // first make that existing Worker refresh its own Registry, and must not silently drop input in the background turn stage.
    // Test defect: switching the model in A's Composer first and then creating a new draft would change A's follow-up selection to the Provider
    // that is deleted afterwards, and after a successful reconnect the follow-up would also be disabled correctly. First create the B-05 draft, keeping A's original selection.
    await startDraftFromProject(workspaceB, { workspaceIdentity: initialB.workspaceIdentity! });
    await selectUpstreamProviderModelById("r3-online-model", {
      includePlainModelFallback: false,
      providerId: online.id,
      providerName: onlineName,
    });
    // Fix reason: switching models clears thought (useDraftConfigControl), and when reasoningLevel is missing
    // submissionReady=false and the send key stays disabled, so sendV4Prompt times out waiting for the send key.
    await selectUpstreamThoughtLevelValue(B05_THOUGHT_LEVEL);
    const b05Marker = `${CASE_MARKER}_STALE_WORKER`;
    const b05Query = {
      lastUserMessageIncludes: [b05Marker],
      excludes: ["CRITICAL: Respond with TEXT ONLY"],
    };
    const b05RequestStart = await getUpstreamRequestRecordCount();
    await sendV4PromptAndWaitAccepted(
      `${b05Marker}: 只回复 ${CASE_REPLY}`,
      b05Marker,
      `${CASE_MARKER}: 存量 Agent 刷新 Registry 后首发没有被接受`,
    );
    await waitForUpstreamRequest(
      b05Query,
      `${CASE_MARKER}: 新 Provider 请求没有到达回放服务`,
      120_000,
      { afterIndex: b05RequestStart - 1 },
    );
    await waitForV4AssistantMessageContaining(CASE_REPLY, 120_000);
    await waitForV4ConversationState(
      (snapshot) => snapshot.state === "idle" && snapshot.queueCount === 0,
      `${CASE_MARKER}: B-05 回归 turn 没有回到 idle`,
      120_000,
    );
    await browser.waitUntil(
      async () => {
        const requests = await getUpstreamRequestEvidence(b05Query, {
          afterIndex: b05RequestStart - 1,
        });
        return (
          requests.length === 1 &&
          requests[0]!.status === "complete" &&
          requests[0]!.statusCode === 200
        );
      },
      { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 新 Provider 首发不是一次完整成功的模型请求` },
    );
    const b05Requests = await getUpstreamRequestEvidence(b05Query, {
      afterIndex: b05RequestStart - 1,
    });
    expect(b05Requests).toHaveLength(1);
    expect(b05Requests[0]!.requestJson).toMatchObject({ model: "r3-online-model" });
    facts.b05ExistingAgentRefresh = {
      accepted: true,
      marker: b05Marker,
      actualRequestModel: "r3-online-model",
    };

    // PRV-12 is independent of the transport hold that follows; first verify the warning after a write failure and the recovery by a real re-save.
    // It has been found that a cold load of device management waits for remote stats; keep the later PRV-13 failure and do not bypass its UI.
    await readTaskRowInProject(taskA, CASE_MARKER);
    await selectV4TaskById(taskA.taskId, 30_000);
    await waitForV4ComposerSelectionReady();
    expect(await getV4ModelConfig()).toMatchObject({
      provider: provider.id,
      model: SSH_LIFECYCLE_MODEL_ID,
    });
    await assertConnectedSyncFailureRecovery({
      config: prepared.config,
      desktopTarget: desktopConfig,
      task: taskA,
      sibling: {
        identity: initialB.workspaceIdentity!,
        workspacePath: workspaceB,
        remoteSessionId: initialB.remoteSessionId!,
      },
      provider,
      facts,
    });
    const sourceId = parseRemoteWorkspaceIdentity(taskA.identity)?.sourceServerId;
    if (!sourceId) throw new Error(`${CASE_MARKER}: 缺少稳定 Source 身份`);
    await assertManagementAvailableBeforeHold(sourceId);
    facts.managementAvailableBeforeHold = true;

    // First reconcile that all previously committed syncs have closed out, so an old success log is not mistaken for this held RPC return.
    const logDirectory = await browser.electron.execute(
      () => process.env.SPARK_E2E_RUNTIME_LOG_DIR,
    );
    if (!logDirectory) throw new Error(`${CASE_MARKER}: 缺少本次 Main 日志目录`);
    await browser.waitUntil(
      async () => {
        const applied = await readAppliedSyncCount(prepared.config);
        return (
          applied > 0 &&
          (await readSyncEvents(logDirectory)).filter((event) => event.status === "applied")
            .length === applied
        );
      },
      { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 既有 Provisioning RPC 未全部收口` },
    );
    const beforeHeldSync = (await readSyncEvents(logDirectory)).length;
    expect(proxy.holdCurrent()).toBeGreaterThan(0);
    const holdStartedAt = Date.now();
    // PRV-05/13: the deletion is really committed on the Source, but first hold the RPC reply, then disconnect explicitly.
    await deleteProviderThroughSettings(onlineName);
    const afterDelete = await waitForRemotePersonalConfig(
      prepared.config,
      (text) => !text.includes(onlineName) && text.includes(provider!.name),
      "删除后远端不再含该 provider 且保留其它 provider",
    );
    facts.deletePropagated = !afterDelete.includes(onlineName);
    await browser.waitUntil(() => proxy!.stats().heldBytes + proxy!.stats().retiredBytes > 0, {
      timeout: 10_000,
      timeoutMsg: `${CASE_MARKER}: 配置已提交但代理没有扣住真实回包`,
    });
    const afterHeldSync = (await readSyncEvents(logDirectory)).length;
    facts.oldSyncHoldObservation = {
      beforeMainResults: beforeHeldSync,
      afterMainResults: afterHeldSync,
      proxy: proxy.stats(),
    };
    expect(afterHeldSync).toBe(beforeHeldSync);
    expect((await readRemoteTabSnapshot(taskA.identity)).remoteSessionId).toBe(
      taskA.remoteSessionId,
    );
    facts.oldSyncHeldAfterRemoteCommit = proxy.stats();

    // PRV-13: a changed remote file does not mean the sync RPC has returned; disconnecting at this point must still clean up the old request,
    // and must not add waiting to bypass the old lane hang. After reconnect both the project and the device conversation must recover and sync the latest content.
    await selectTaskOrganizeMode(["项目", "Project"]);

    try {
      await disconnectRemoteSource(sourceId, CASE_MARKER, {
        workspaceIdentities: [taskA.identity],
      });
    } catch (error) {
      // Save the actual page before cleanup; the loss of the device list must not be inferred from the screen after an after hook clears it.
      facts.manualDisconnectBlocked = {
        holdElapsedMs: Date.now() - holdStartedAt,
        savedSourceStillPresent:
          (await readSettings()).sourceServers?.some((item) => item.sourceServerId === sourceId) ??
          false,
        page: await browser.execute(() => {
          const page = document.querySelector<HTMLElement>('[data-testid="settings-page"]');
          return {
            text: page?.innerText.slice(0, 5000) ?? null,
            buttons: Array.from(page?.querySelectorAll<HTMLButtonElement>("button") ?? []).map(
              (button) => ({ text: button.innerText.trim(), disabled: button.disabled }),
            ),
          };
        }),
      };
      await mkdir(artifactDir, { recursive: true });
      await browser.saveScreenshot(resolve(artifactDir, "management-pending-rpc-failure.png"));
      throw error;
    }

    const releasedOldSync = await proxy.release();
    expect(releasedOldSync.forwardedBytes + releasedOldSync.discardedBytes).toBeGreaterThan(0);
    facts.oldSyncReleasedAfterDisconnect = releasedOldSync;
    const remoteWhileOffline = await readRemotePersonalConfig(prepared.config);
    const offlineName1 = `R3 Offline Edit One ${Date.now()}`;
    await createCustomOpenAIChatCompletionsProvider({
      baseURL: provider.tunnel.baseURL,
      modelId: "r3-offline-one",
      providerName: offlineName1,
    });
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
      timeout: 15_000,
      timeoutMsg: "设置页无返回",
    });
    const offlineName2 = `R3 Offline Edit Two ${Date.now()}`;
    await createCustomOpenAIChatCompletionsProvider({
      baseURL: provider.tunnel.baseURL,
      modelId: "r3-offline-two",
      providerName: offlineName2,
    });
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
      timeout: 15_000,
      timeoutMsg: "设置页无返回",
    });
    await browser.pause(5000);
    const remoteStillOffline = await readRemotePersonalConfig(prepared.config);
    expect(remoteStillOffline).toBe(remoteWhileOffline);
    expect(remoteStillOffline).not.toContain(offlineName1);
    facts.offlineEditsNotSyncedWhileOffline = true;

    await reconnectRemoteProject(taskA.identity, CASE_MARKER);
    let reconnected: Awaited<ReturnType<typeof waitForRemoteTab>>;
    try {
      reconnected = await waitForRemoteTab({
        caseMarker: CASE_MARKER,
        expectedIdentity: taskA.identity,
        expectedPath: workspaceA,
        requireActive: false,
      });
    } catch (error) {
      // When remoteSessionId has not recovered after reconnect, dump the full tab state: tell "conversation tab
      // reattached successfully, project tab missed" from "the whole recovery chain did not run" (key evidence for the section 19 conclusion).
      facts.reconnectDiagnostic = await browser.execute(() => {
        type RemoteTab = {
          id?: string;
          remoteSessionId?: string;
          workspaceIdentity?: string;
          workspacePath?: string;
          workspacePurpose?: string;
        };
        const store = (
          window as Window & {
            __zcodeTabStoreE2E?: {
              getState?: () => {
                activeWorkspaceIdentity?: string | null;
                activeWorkspacePath?: string | null;
                tabs?: RemoteTab[];
              };
            };
          }
        ).__zcodeTabStoreE2E?.getState?.();
        return {
          tabs: (store?.tabs ?? []).map((tab) => ({
            identity: tab.workspaceIdentity ?? null,
            path: tab.workspacePath ?? null,
            purpose: tab.workspacePurpose ?? null,
            sessionId: tab.remoteSessionId ?? null,
          })),
          active: {
            identity: store?.activeWorkspaceIdentity ?? null,
            path: store?.activeWorkspacePath ?? null,
          },
        };
      });
      throw error;
    }
    expect(reconnected.remoteSessionId).not.toBe(taskA.remoteSessionId);
    const restoredB = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: initialB.workspaceIdentity!,
      expectedPath: workspaceB,
      requireActive: false,
    });
    expect(parseRemoteWorkspaceIdentity(restoredB.workspaceIdentity!)?.sourceServerId).toBe(
      sourceId,
    );
    expect(restoredB.remoteSessionId).not.toBe(initialB.remoteSessionId);
    expect(restoredB.remoteSessionId).not.toBe(reconnected.remoteSessionId);
    facts.reconnectedWorkspaceScopes = { projectA: true, projectB: true, distinctSessions: true };
    const afterReconnect = await waitForRemotePersonalConfig(
      prepared.config,
      (text) => text.includes(offlineName1) && text.includes(offlineName2),
      "重连后远端含断线期间两次修改的最新内容",
    );
    facts.afterReconnectHasBothOfflineEdits = true;
    expect(afterReconnect).not.toContain(onlineName);
    expect(await readHostProcesses()).toEqual(prepared.initialHosts);

    const resumed: SSHLifecycleTask = { ...taskA, remoteSessionId: reconnected.remoteSessionId! };
    await readTaskRowInProject(resumed, CASE_MARKER);
    await selectV4TaskById(resumed.taskId, 30_000);
    await waitForV4ComposerSelectionReady();
    const resumedModelConfig = await getV4ModelConfig();
    facts.resumedModelConfig = resumedModelConfig;
    expect(resumedModelConfig).toMatchObject({
      provider: provider.id,
      model: SSH_LIFECYCLE_MODEL_ID,
      thought: SSH_LIFECYCLE_THOUGHT_LEVEL,
    });
    await sendSSHFollowTurn(resumed, CASE_MARKER);
    expect(await readHostProcesses()).toEqual(prepared.initialHosts);
  });
});
