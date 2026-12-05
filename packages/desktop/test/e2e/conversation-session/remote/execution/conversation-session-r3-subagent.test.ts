import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  TID_CHAT_ASSISTANT_HISTORY_TRIGGER,
  TID_TASK_ITEM,
  testId,
  TID_V4_SESSION_PANE,
  TID_V4_RETRY_SUBSCRIBE,
  TID_V4_SUBAGENT_OPEN_SIDE_PANE,
  TID_V4_STOP,
  TID_V4_COMPOSER_INPUT,
  TID_V4_COMPOSER_SEND,
} from "@spark/shared/test-ids";
import { clearAppData, switchToWorkspaceRendererWindow } from "#e2e/helpers/desktop-app";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import {
  getUpstreamRequestRecordCount,
  getUpstreamRequestEvidence,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import {
  connectSSHWorkspaceAndSendFirstTurn,
  listRemoteAgentProcesses,
  readRemoteCoreIdentity,
  terminateRemoteProcess,
  SSH_LIFECYCLE_MODEL_ID,
  type SSHLifecycleProvider,
} from "#e2e/helpers/ssh-remote-lifecycle";
import {
  seedCustomAnthropicMessagesProvider,
  refreshSeededOpenAIProvidersThroughSettings,
} from "#e2e/helpers/custom-openai-provider";
import {
  createSSHReplayTunnel,
  readHostProcesses,
  readRemoteTabSnapshot,
  waitForRemoteTab,
  readSSHRuntimeConfig,
  runSSHCommand,
} from "#e2e/helpers/ssh-remote-p0";
import {
  approveV4Permission,
  clickFirstV4Fork,
  waitForV4Fork,
  clickV4StopInPane,
  getV4ConfigProjection,
  getV4ConversationState,
  prepareV4ConversationE2E,
  scrollV4TimelineToTop,
  sendV4Prompt,
  selectV4TaskById,
  sendV4PromptAndWaitAccepted,
  switchV4Mode,
  waitForV4ConversationState,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_R3_SUBAGENT";
// Remote case precondition: set SPARK_DYNAMIC_WORKFLOW_MODE=alwaysOn when the Server starts; WDIO also turns it on for this file.
// A resident Server does not inherit the client environment; this case verifies session ownership, and gradual rollout has its own dedicated case.
const artifactDir = resolve(process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-subagent");
const REMOTE_RELEASE_DIR = "/home/dev/r3-workspace-a/.zcode-e2e/r3-subagent";
const REMOTE_RELEASE_FILE = `${REMOTE_RELEASE_DIR}/release-child`;

async function selectFullAccessMode(): Promise<void> {
  // The child session's Bash tool needs the no-confirm mode; same entry as the subagent E2E: switch the composer mode to yolo.
  await switchV4Mode("yolo");
  await browser.waitUntil(async () => (await getV4ConfigProjection()).mode === "yolo", {
    timeout: 30_000,
    timeoutMsg: `${CASE_MARKER}: composer 没有收敛到 Full access mode`,
  });
}

async function readPanes(): Promise<
  Array<{
    paneTestId: string | null;
    sessionId: string | null;
    canStop: boolean;
    runningSubagentIds: string[];
    projectionSeq: string;
    rowCount: number;
    subscriptionFailed: boolean;
  }>
> {
  return browser.execute(
    (paneTestId, stopTestId, retrySubscribeTestId) =>
      Array.from(document.querySelectorAll<HTMLElement>(`[data-testid^="${paneTestId}"]`)).map(
        (pane) => ({
          paneTestId: pane.getAttribute("data-testid"),
          sessionId: pane.getAttribute("data-session-id"),
          canStop: Boolean(pane.querySelector(`[data-testid="${stopTestId}"]`)),
          runningSubagentIds: (pane.dataset.runningSubagentIds ?? "").split(",").filter(Boolean),
          projectionSeq: pane.dataset.projectionSeq ?? "",
          rowCount: pane.querySelectorAll("[data-row-id]").length,
          subscriptionFailed: Boolean(
            pane.querySelector(`[data-testid="${retrySubscribeTestId}"]`),
          ),
        }),
      ),
    TID_V4_SESSION_PANE,
    TID_V4_STOP,
    TID_V4_RETRY_SUBSCRIBE,
  );
}

describe(`${CASE_MARKER}: 远端 Agent、工作流 actor 与辅助对话的项目归属`, () => {
  let provider: SSHLifecycleProvider | null = null;
  const facts: Record<string, unknown> = {};

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "subagent.json"), JSON.stringify(facts, null, 2));
    await provider?.tunnel.close().catch(() => undefined);
    provider = null;
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("R3A-TASK-06 子会话与父 task 同 Source、独立 session；从 Agent 行打开子会话；父 task 停止后父/子状态收口；工作流 actor 可读、辅助对话可续发", async function () {
    this.timeout(30 * 60_000);
    expect(await browser.electron.execute(() => process.env.SPARK_DYNAMIC_WORKFLOW_MODE)).toBe(
      "alwaysOn",
    );
    const prepared = { config: readSSHRuntimeConfig(CASE_MARKER) };
    await prepareV4ConversationE2E({ skipProvider: true });
    expect(await readHostProcesses()).toHaveLength(1);
    const tunnel = await createSSHReplayTunnel(prepared.config, CASE_MARKER, {
      username: "tunnel",
    });
    provider = { id: "", name: "", tunnel };
    Object.assign(
      provider,
      await seedCustomAnthropicMessagesProvider({
        baseURL: `${tunnel.baseURL}/anthropic`,
        modelId: SSH_LIFECYCLE_MODEL_ID,
        providerId: `e2e-ssh-remote-lifecycle-${Date.now()}`,
        providerName: "SSH workflow lifecycle",
      }),
    );
    // Configure the main/child models in the same refresh, before the first-connect sync, so the remote Agent has the full provider config when it starts.
    await seedCustomAnthropicMessagesProvider({
      baseURL: `${provider.tunnel.baseURL}/anthropic`,
      modelId: "GLM-5.3",
      providerId: "e2e-workflow-actors",
      providerName: "Workflow actors",
    });
    await refreshSeededOpenAIProvidersThroughSettings([provider.name, "Workflow actors"]);
    const [workspaceA] = prepared.config.workspacePaths;
    await runSSHCommand(
      prepared.config,
      `rm -rf "${REMOTE_RELEASE_DIR}"; mkdir -p "${REMOTE_RELEASE_DIR}"`,
    );
    const taskA = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config: prepared.config,
      label: "A",
      provider,
      workspacePath: workspaceA,
    });
    await selectFullAccessMode();

    // The parent turn first does a real Bash cd into a subdirectory, then triggers the Agent tool -> a remote child session (the child session runs a Bash that waits for a remote release file).
    const start = await getUpstreamRequestRecordCount();
    await sendV4Prompt(`${CASE_MARKER}_PARENT 启动子任务`);
    await waitForUpstreamRequest(
      { lastUserMessageIncludes: [`${CASE_MARKER}_PARENT`] },
      `${CASE_MARKER}: 父回合没有到达回放`,
      90_000,
      { afterIndex: start - 1 },
    );
    await waitForUpstreamRequest(
      { lastUserMessageIncludes: ["R3_PARENT_CD_DONE"] },
      `${CASE_MARKER}: 父会话没有完成 cd`,
      90_000,
      { afterIndex: start - 1 },
    );
    await waitForUpstreamRequest(
      { lastUserMessageIncludes: ["R3_SUBAGENT_CHILD_TASK"] },
      `${CASE_MARKER}: 子会话没有发起模型请求`,
      120_000,
      { afterIndex: start - 1 },
    );
    await waitForUpstreamRequest(
      { lastUserMessageIncludes: ["Async agent launched successfully"] },
      `${CASE_MARKER}: 父回合没有收到子 Agent 启动确认`,
      120_000,
      { afterIndex: start - 1 },
    );
    await waitForV4TimelineContaining("R3_SUBAGENT_PARENT_LAUNCHED", 90_000);
    await waitForV4ConversationState(
      (s) => s.taskId === taskA.taskId && s.state === "idle",
      `${CASE_MARKER}: 父回合没有收口`,
      90_000,
    );

    // Open the child session: the Agent tool row is folded in the "Worked for N seconds" group, so first expand that group, then click the "Open sidebar" entry of the Agent row -> the second pane.
    let childSessionId = "";
    await browser
      .waitUntil(
        async () => {
          const result = await browser.execute(
            (prefix, historyTrigger) => {
              for (const trigger of Array.from(
                document.querySelectorAll<HTMLElement>(`[data-testid^="${historyTrigger}"]`),
              )) {
                if (
                  trigger.getAttribute("aria-expanded") !== "true" &&
                  trigger.getAttribute("data-history-open") !== "true"
                )
                  trigger.click();
              }
              const button = Array.from(
                document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"]`),
              ).find((b) => b.getClientRects().length);
              if (!button) return null;
              const id = (button.getAttribute("data-testid") ?? "").slice(prefix.length + 1);
              button.click();
              return id;
            },
            TID_V4_SUBAGENT_OPEN_SIDE_PANE,
            TID_CHAT_ASSISTANT_HISTORY_TRIGGER,
          );
          if (result) childSessionId = result;
          return Boolean(result);
        },
        {
          timeout: 60_000,
          interval: 500,
          timeoutMsg: `${CASE_MARKER}: Agent 行没有出现打开子会话入口`,
        },
      )
      .catch(async (error) => {
        // Diagnostics: whether the remote session's Agent row lacks the childSessionId mapping (the entry depends on subagentRow.childSessionId).
        facts.agentRowDiagnostics = await browser.execute(() => {
          const pane = document.querySelector<HTMLElement>('[data-testid^="v4-session-pane"]');
          const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-row-id]"));
          return {
            rowCount: rows.length,
            rows: rows.map((row) => ({
              text: row.innerText.replace(/\s+/gu, " ").slice(0, 160),
              testIds: Array.from(row.querySelectorAll<HTMLElement>("[data-testid]"))
                .map((n) => n.dataset.testid ?? "")
                .slice(0, 12),
            })),
            paneTestIds: Array.from(
              new Set(
                Array.from(pane?.querySelectorAll<HTMLElement>("[data-testid]") ?? []).map((n) =>
                  (n.dataset.testid ?? "")
                    .replace(/-\d+$/u, "-N")
                    .replace(/sess_[a-z0-9-]+/u, "sess_X"),
                ),
              ),
            ).slice(0, 80),
            paneText: (pane?.innerText ?? "").replace(/\s+/gu, " ").slice(0, 1200),
            subagentTestIds: Array.from(
              document.querySelectorAll<HTMLElement>(
                "[data-testid*='subagent'], [data-testid*='agent']",
              ),
            ).map((n) => n.dataset.testid ?? ""),
          };
        });
        const remoteLog = await runSSHCommand(
          prepared.config,
          'F=$(ls -t ~/.spark/cli/log/*.jsonl | head -n1); grep -c "\"Agent\"" "$F" || true; grep -o "\"event\":\"[a-z_.]*subagent[a-z_.]*\"" "$F" | sort | uniq -c | tail -n 8',
        );
        facts.remoteSubagentLog = remoteLog.stdout.trim().split("\n");
        throw error;
      });
    let panes = await readPanes();
    await browser.waitUntil(
      async () => {
        panes = await readPanes();
        // The old assertion looked only at whether the panel was mounted and passed even when the subscription errored; it must confirm the child's first frame and body have loaded.
        return panes.some(
          (pane) =>
            pane.sessionId === childSessionId &&
            pane.projectionSeq !== "" &&
            pane.rowCount > 0 &&
            !pane.subscriptionFailed,
        );
      },
      {
        timeout: 30_000,
        timeoutMsg: `${CASE_MARKER}: 子会话 pane 没有打开: ${JSON.stringify(panes)}`,
      },
    );
    facts.childOpened = { childSessionId, parent: taskA.taskId, panes };
    expect(childSessionId).not.toBe(taskA.taskId);
    expect(childSessionId.startsWith("sess_")).toBe(true);
    // The child session belongs to the same Source (under the same remote tab), and the remote workspace still has only one Agent.
    const tab = await readRemoteTabSnapshot(taskA.identity);
    expect(tab.remoteSessionId).toBe(taskA.remoteSessionId);
    // The Agent's cwd is decided by how the Server is started; process ownership is by the Core's direct child processes.
    const allRemoteAgents = await listRemoteAgentProcesses(prepared.config);
    facts.remoteAllAgents = allRemoteAgents.map((agent) => ({
      pid: agent.pid,
      ppid: agent.ppid,
      startTicks: agent.startTicks,
      cwd: agent.cwd,
    }));
    const remoteAgents = allRemoteAgents.filter(
      (agent) => agent.cwd === workspaceA || agent.cwd.startsWith(`${workspaceA} `),
    );
    facts.remoteWorkspaceAgents = remoteAgents.map((agent) => ({ pid: agent.pid, cwd: agent.cwd }));
    expect(allRemoteAgents.length).toBeGreaterThanOrEqual(1);
    expect(allRemoteAgents.length).toBeLessThanOrEqual(2);
    // The child pane may be a read-only view, and "no stop button" must not be taken as completed.
    await browser.waitUntil(
      async () => {
        panes = await readPanes();
        return (
          panes
            .find((pane) => pane.sessionId === taskA.taskId)
            ?.runningSubagentIds.includes(childSessionId) ?? false
        );
      },
      { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 父投影没有跟踪运行中的子会话` },
    );
    facts.childRunningWhenOpened = true;

    // The child session is still running (waiting for the remote release): the remote Bash process exists.
    const waitingBash = await runSSHCommand(prepared.config, `pgrep -f "release-child" | wc -l`);
    facts.remoteChildBashWaiting = Number.parseInt(waitingBash.stdout.trim() || "0", 10);

    // It must first be proved that the parent turn is admitted and executing, and the previous round's idle must not be used to skip Stop directly.
    const parent2Marker = `${CASE_MARKER}_PARENT2`;
    const parent2Start = await getUpstreamRequestRecordCount();
    await sendV4PromptAndWaitAccepted(
      `${parent2Marker} 再等等`,
      parent2Marker,
      `${CASE_MARKER}: 父续发未被接受`,
    );
    await waitForUpstreamRequest(
      { lastUserMessageIncludes: [parent2Marker] },
      `${CASE_MARKER}: 父续发没有执行`,
      60_000,
      { afterIndex: parent2Start - 1 },
    );
    await waitForV4TimelineContaining("R3_SUBAGENT_PARENT2_STREAMING", 60_000);
    await waitForV4Pane(
      (pane) => pane.sessionId === taskA.taskId && pane.canStop,
      `${CASE_MARKER}: 父续发没有可停止的运行态`,
      30_000,
    );
    facts.parentBeforeStop = (await getV4ConversationState()).state;
    expect(facts.parentBeforeStop).toBe("streaming");
    await clickV4StopInPane("workspace-main");
    await waitForV4ConversationState(
      (state) => state.taskId === taskA.taskId && state.state === "idle",
      `${CASE_MARKER}: 父 task Stop 后没有收口`,
      60_000,
    );
    // Release the controlled background subtask, and independently wait for the parent projection to confirm it ended; a fixed 10 seconds does not replace state evidence.
    await runSSHCommand(prepared.config, `touch "${REMOTE_RELEASE_FILE}"`);
    await browser.waitUntil(
      async () => {
        panes = await readPanes();
        const parent = panes.find((pane) => pane.sessionId === taskA.taskId);
        return Boolean(
          parent && !parent.canStop && !parent.runningSubagentIds.includes(childSessionId),
        );
      },
      { timeout: 90_000, timeoutMsg: `${CASE_MARKER}: 子任务释放后父/子状态没有收口` },
    );
    await waitForV4ConversationState(
      (state) => state.taskId === taskA.taskId && state.state === "idle",
      `${CASE_MARKER}: 后台结果收口后父会话仍在运行`,
      60_000,
    );
    const afterRelease = await runSSHCommand(prepared.config, `pgrep -f "release-child" | wc -l`);
    facts.afterParentStop = {
      panes,
      parentState: (await getV4ConversationState()).state,
      remoteChildBashWaiting: Number.parseInt(afterRelease.stdout.trim() || "0", 10),
    };
    expect(panes.every((pane) => !pane.canStop)).toBe(true);
    const childPane = $(`[data-session-id="${childSessionId}"]`);
    await browser.waitUntil(
      async () => (await childPane.getText()).includes("R3_SUBAGENT_CHILD_DONE"),
      {
        timeout: 60_000,
        timeoutMsg: `${CASE_MARKER}: 子会话完成后详情没有收到最终正文`,
      },
    );
    expect(await childPane.$(`[data-testid="${TID_V4_RETRY_SUBSCRIBE}"]`).isExisting()).toBe(false);

    // A workflow actor in the same remote project has no tasks row, and the body must be opened along the real CLI parent chain.
    await sendV4Prompt("/workflow E2E_R3_WORKFLOW_START");
    await approveV4Permission();
    await waitForV4TimelineContaining("R3_WORKFLOW_STARTED", 120_000);
    await browser.waitUntil(
      async () =>
        browser.execute(() => {
          const pill = document.querySelector<HTMLElement>(
            '[data-testid="workflow-agent-pill"][data-agent-open="true"][data-agent-status="done"]',
          );
          if (!pill) return false;
          pill.click();
          return true;
        }),
      { timeout: 120_000, timeoutMsg: "工作流 actor 没有完成或没有详情入口" },
    );
    let actorSessionId = "";
    await browser.waitUntil(
      async () => {
        const actor = (await readPanes()).find((pane) => pane.sessionId?.startsWith("sess_dwf-"));
        actorSessionId = actor?.sessionId ?? "";
        return Boolean(actor?.projectionSeq && actor.rowCount > 0 && !actor.subscriptionFailed);
      },
      { timeout: 30_000, timeoutMsg: "远端工作流 actor 详情没有加载" },
    );
    const actorPane = $(`[data-session-id="${actorSessionId}"]`);
    expect(await actorPane.getText()).toContain("R3_WORKFLOW_CHILD_DONE");
    expect(await actorPane.$(`[data-testid="${TID_V4_COMPOSER_INPUT}"]`).isExisting()).toBe(false);
    const actorRequests = await getUpstreamRequestEvidence({
      lastUserMessageIncludes: ["E2E_R3_WORKFLOW_CHILD"],
    });
    expect(
      actorRequests.some(
        (request) => (request.requestJson as { model?: string })?.model === "GLM-5.3",
      ),
    ).toBe(true);
    facts.workflowActor = { actorSessionId, model: "GLM-5.3", panes: await readPanes() };

    // The auxiliary conversation also inherits the project but keeps user input; it must not be set read-only along with the workflow.
    await sendV4Prompt("/side E2E_R3_SIDE_CHAT");
    let sideSessionId = "";
    await browser.waitUntil(
      async () => {
        const pane = (await readPanes()).find(
          (entry) =>
            entry.sessionId !== taskA.taskId &&
            entry.sessionId !== childSessionId &&
            entry.sessionId !== actorSessionId &&
            Boolean(entry.projectionSeq) &&
            !entry.subscriptionFailed,
        );
        if (!pane?.paneTestId || !pane.sessionId) return false;
        sideSessionId = pane.sessionId;
        return (await $(`[data-session-id="${sideSessionId}"]`).getText()).includes(
          "R3_SIDE_CHAT_DONE",
        );
      },
      { timeout: 60_000, timeoutMsg: "远端辅助对话未打开或无法发送" },
    );
    // The auxiliary conversation mounts SessionPane directly, with no split-screen pane shell; type the follow-up in the real input box.
    const sidePane = $(`[data-session-id="${sideSessionId}"]`);
    const sideInput = sidePane.$(`[data-testid="${TID_V4_COMPOSER_INPUT}"]`);
    await browser.waitUntil(
      async () => (await sideInput.getAttribute("contenteditable")) === "true",
      { timeout: 15_000, timeoutMsg: "辅助对话输入框不可编辑" },
    );
    await sideInput.click();
    await browser.keys("E2E_R3_SIDE_FOLLOWUP");
    await browser.waitUntil(async () => (await sideInput.getText()) === "E2E_R3_SIDE_FOLLOWUP", {
      timeout: 15_000,
      timeoutMsg: "辅助对话续发内容没有进入输入框",
    });
    const sideSend = sidePane.$(`[data-testid="${TID_V4_COMPOSER_SEND}"]`);
    await sideSend.waitForClickable();
    await sideSend.click();
    await browser.waitUntil(
      async () =>
        (await $(`[data-session-id="${sideSessionId}"]`).getText()).includes(
          "R3_SIDE_FOLLOWUP_DONE",
        ),
      { timeout: 60_000, timeoutMsg: "辅助对话续发未完成" },
    );
    facts.selectionSideChat = { sideSessionId, panes: await readPanes() };
    // The original regression opened only a hot child, and missed the reverse settings request after a process restart. First terminate the real remote Agent,
    // then restart the desktop to clear the renderer cache; merely mounting the pane or keeping the old body does not count as a successful cold recovery.
    const beforeRestart = await listRemoteAgentProcesses(prepared.config);
    expect(beforeRestart.length).toBeGreaterThan(0);
    const core = await readRemoteCoreIdentity(prepared.config, CASE_MARKER);
    expect(beforeRestart.every((process) => process.ppid === core.pid)).toBe(true);
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        // The desktop exits first, to prevent an old subscription from restarting the Agent right after fault injection and polluting the cold-recovery precondition.
        for (const process of beforeRestart) {
          await terminateRemoteProcess(prepared.config, process, CASE_MARKER);
        }
        expect(await listRemoteAgentProcesses(prepared.config)).toEqual([]);
      },
    });
    await switchToWorkspaceRendererWindow("", 60_000);
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskA.identity,
      expectedPath: workspaceA,
    });
    await selectV4TaskById(taskA.taskId, 60_000);
    await waitForV4TimelineContaining("R3_SUBAGENT_PARENT_LAUNCHED", 90_000);
    // After a restart it stays at the bottom by default, and the virtual list has not mounted the earlier Agent rows; first scroll to the history window and then look for the details entry.
    await scrollV4TimelineToTop();
    await browser.waitUntil(
      async () =>
        browser.execute(
          (prefix, historyTrigger, childId) => {
            for (const trigger of document.querySelectorAll<HTMLElement>(
              `[data-testid^="${historyTrigger}"]`,
            )) {
              if (
                trigger.getAttribute("aria-expanded") !== "true" &&
                trigger.getAttribute("data-history-open") !== "true"
              )
                trigger.click();
            }
            const button = document.querySelector<HTMLElement>(
              `[data-testid="${prefix}-${childId}"]`,
            );
            if (!button?.getClientRects().length) return false;
            button.click();
            return true;
          },
          TID_V4_SUBAGENT_OPEN_SIDE_PANE,
          TID_CHAT_ASSISTANT_HISTORY_TRIGGER,
          childSessionId,
        ),
      {
        timeout: 30_000,
        timeoutMsg: "冷启后原子会话没有详情入口",
      },
    );
    await browser.waitUntil(
      async () => {
        const pane = (await readPanes()).find((entry) => entry.sessionId === childSessionId);
        return (
          Boolean(pane?.projectionSeq && pane.rowCount > 0 && !pane.subscriptionFailed) &&
          (await $(`[data-session-id="${childSessionId}"]`).getText()).includes(
            "R3_SUBAGENT_CHILD_DONE",
          )
        );
      },
      { timeout: 60_000, timeoutMsg: "远端 Agent 重启后原子会话没有恢复历史正文" },
    );
    const afterRestart = await listRemoteAgentProcesses(prepared.config);
    expect(afterRestart.length).toBeGreaterThan(0);
    expect(
      afterRestart.every((current) =>
        beforeRestart.every(
          (previous) => current.pid !== previous.pid || current.startTicks !== previous.startTicks,
        ),
      ),
    ).toBe(true);
    expect(
      await $(`[data-session-id="${childSessionId}"]`)
        .$(`[data-testid="${TID_V4_COMPOSER_INPUT}"]`)
        .isExisting(),
    ).toBe(false);
    facts.coldResume = { beforeRestart, afterRestart, childSessionId, panes: await readPanes() };
    await browser.saveScreenshot(resolve(artifactDir, "cold-resume-child.png"));
    // The fork ACK returns only after Host ownership is available; first open at once, then exit both processes to verify persistence.
    await selectV4TaskById(taskA.taskId, 60_000);
    await waitForV4Fork(30_000);
    expect(await clickFirstV4Fork()).toBe(true);
    let forkId = "";
    await browser.waitUntil(
      async () => {
        const state = await getV4ConversationState();
        if (!state.taskId || state.taskId === "draft" || state.taskId === taskA.taskId)
          return false;
        forkId = state.taskId;
        return state.state === "idle";
      },
      { timeout: 60_000, timeoutMsg: "fork ACK 后新会话未能打开" },
    );
    await waitForV4TimelineContaining(taskA.firstPrompt, 60_000);
    const forkProcesses = await listRemoteAgentProcesses(prepared.config);
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        for (const process of forkProcesses)
          await terminateRemoteProcess(prepared.config, process, CASE_MARKER);
        expect(await listRemoteAgentProcesses(prepared.config)).toEqual([]);
      },
    });
    await switchToWorkspaceRendererWindow("", 60_000);
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskA.identity,
      expectedPath: workspaceA,
    });
    await selectV4TaskById(forkId, 60_000);
    await waitForV4TimelineContaining(taskA.firstPrompt, 60_000);
    const reopenedForkProcesses = await listRemoteAgentProcesses(prepared.config);
    expect(reopenedForkProcesses.length).toBeGreaterThan(0);
    expect(
      reopenedForkProcesses.every((current) =>
        forkProcesses.every(
          (old) => current.pid !== old.pid || current.startTicks !== old.startTicks,
        ),
      ),
    ).toBe(true);
    facts.forkColdResume = {
      forkId,
      forkProcesses,
      reopenedForkProcesses,
      panes: await readPanes(),
    };

    await browser.saveScreenshot(resolve(artifactDir, "cold-resume-fork.png"));
    expect(await $(`[data-testid="${testId(TID_TASK_ITEM, taskA.taskId)}"]`).isExisting()).toBe(
      true,
    );
    for (const hiddenId of [childSessionId, actorSessionId, sideSessionId]) {
      expect(await $(`[data-testid="${testId(TID_TASK_ITEM, hiddenId)}"]`).isExisting()).toBe(
        false,
      );
    }
  });
});
