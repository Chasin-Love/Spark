/* eslint-disable max-lines -- the SSH lifecycle case shares setup/teardown, identity and fault helper logic, kept together to maintain one security boundary. */
import {
  clickRemoteHostConnect,
  projectSectionSelector,
  waitForProjectRowGone,
  waitForTaskRowInProject,
} from "./project-sidebar.js";
import { removeRemoteProjectEntryForRow } from "./remote-project-handoff-probe.js";
import { TID_TASK_SETTINGS_BUTTON } from "@spark/shared/test-ids";
import {
  waitForWorkspaceApp,
  switchToWorkspaceRendererWindow,
  waitForTestIdByDom,
} from "./desktop-app.js";
import {
  seedCustomOpenAIChatCompletionsProvider,
  refreshSeededOpenAIProvidersThroughSettings,
  seedCustomAnthropicMessagesProvider,
} from "./custom-openai-provider.js";
import {
  selectUpstreamProviderModelById,
  selectUpstreamThoughtLevelValue,
} from "./upstream-provider.js";
import {
  getUpstreamRequestEvidence,
  getUpstreamRequestRecordCount,
  waitForUpstreamRequest,
} from "./conversation-session-network.js";
import {
  prepareV4ConversationE2E,
  getV4Messages,
  selectV4TaskById,
  sendV4PromptAndWaitAccepted,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
} from "./v4-conversation.js";
import { hasAssistantReplyForUserTurn } from "./conversation-turn-evidence.js";
import {
  clickLastEnabledSSHDialogButton,
  createSSHReplayTunnel,
  fillSSHPasswordSettings,
  openSSHRemoteDialog,
  readHostProcesses,
  readRemoteTabSnapshot,
  readSSHRuntimeConfig,
  runSSHCommand,
  selectSSHRemoteDirectory,
  ensureSSHProjectDirectoryStep,
  waitForRemoteTab,
  type ReplayTunnel,
  type SSHConnectionConfig,
  type SSHRuntimeConfig,
  SSH_WORKSPACE_READY_TIMEOUT_MS,
} from "./ssh-remote-p0.js";

export const SSH_LIFECYCLE_MODEL_ID = "e2e-ssh-remote-lifecycle-model";
/** The lifecycle custom model exposes the thinking-level selector, and the replay fixture is recorded with no thinking. */
export const SSH_LIFECYCLE_THOUGHT_LEVEL = "disabled";
export const SSH_LIFECYCLE_TURN_TIMEOUT_MS = 2 * 60_000;
let followTurnSequence = 0;

export interface SSHLifecycleTask {
  firstPrompt: string;
  firstReply: string;
  followPrompt: string;
  followReply: string;
  identity: string;
  label: "A" | "B";
  remoteSessionId: string;
  taskId: string;
  workspacePath: string;
}

export interface SSHLifecycleProvider {
  id: string;
  name: string;
  tunnel: ReplayTunnel;
}

export interface SSHLifecycleProviderOptions {
  apiType?: "openai-chat-completions" | "anthropic-messages";
  tunnelUsername?: string;
  // When the remote port matches the local replay port, the same provider baseURL also connects directly from the local machine; for cases where both local and remote send messages.
  mirrorLocalPort?: boolean;
}

export async function createSSHLifecycleProvider(
  config: SSHConnectionConfig,
  caseMarker: string,
  options: SSHLifecycleProviderOptions = {},
): Promise<SSHLifecycleProvider> {
  const tunnel = await createSSHReplayTunnel(config, caseMarker, {
    ...(options.tunnelUsername ? { username: options.tunnelUsername } : {}),
    ...(options.mirrorLocalPort ? { mirrorLocalPort: true } : {}),
  });

  try {
    const provider =
      options.apiType === "anthropic-messages"
        ? await seedCustomAnthropicMessagesProvider({
            baseURL: `${tunnel.baseURL}/anthropic`,
            modelId: SSH_LIFECYCLE_MODEL_ID,
            providerId: `e2e-ssh-remote-lifecycle-${Date.now()}`,
            providerName: `SSH remote lifecycle ${Date.now()}`,
          })
        : await seedCustomOpenAIChatCompletionsProvider({
            baseURL: tunnel.baseURL,
            modelId: SSH_LIFECYCLE_MODEL_ID,
            providerId: `e2e-ssh-remote-lifecycle-${Date.now()}`,
            providerName: `SSH remote lifecycle ${Date.now()}`,
          });
    // This only prepares the local model; the case goes on to verify remote Provisioning through a real connection.
    // Refresh the Registry explicitly, avoiding reliance on file polling delays or re-testing the settings page's add form.
    const beforeRefresh = await readRemoteTabSnapshot();
    await refreshSeededOpenAIProvidersThroughSettings([provider.name], {
      workspacePath: beforeRefresh.activeWorkspacePath,
    });
    return { ...provider, tunnel };
  } catch (error) {
    await tunnel.close();
    throw error;
  }
}

export async function connectSSHWorkspaceAndSendFirstTurn(options: {
  caseMarker: string;
  config: SSHConnectionConfig;
  provider: SSHLifecycleProvider;
  label: "A" | "B";
  workspacePath: string;
}): Promise<SSHLifecycleTask> {
  // The global connection entry does not depend on an empty draft; avoid creating an extra local directory and triggering a workspace switch just to prepare SSH.
  await openSSHRemoteDialog(options.caseMarker);
  await fillSSHPasswordSettings(options.config);
  await clickLastEnabledSSHDialogButton(options.caseMarker);
  await ensureSSHProjectDirectoryStep(options.config, options.caseMarker);
  await selectSSHRemoteDirectory(options.workspacePath, options.caseMarker);
  await waitForWorkspaceApp(options.workspacePath, SSH_WORKSPACE_READY_TIMEOUT_MS);

  const tab = await waitForRemoteTab({
    caseMarker: options.caseMarker,
    expectedPath: options.workspacePath,
  });
  expect(tab.remoteKind).toBe("ssh");
  expect(tab.remoteHost).toBe(options.config.host);
  expect(tab.secretPersistedInTab).toBe(false);
  if (!tab.remoteSessionId) {
    throw new Error(`${options.caseMarker}: workspace ${options.label} 缺少 remoteSessionId`);
  }
  if (!tab.workspaceIdentity) {
    throw new Error(`${options.caseMarker}: workspace ${options.label} 缺少稳定 workspaceIdentity`);
  }

  await selectUpstreamProviderModelById(SSH_LIFECYCLE_MODEL_ID, {
    includePlainModelFallback: false,
    providerId: options.provider.id,
    providerName: options.provider.name,
  });
  // Bug cause: the product requires the user to explicitly pick a thinking level after switching to a new model, and the send key stays disabled until then;
  // when the helper was restored on 09-09 this step was lost, and the first send timed out waiting for the send key at sendV4Prompt.
  await selectUpstreamThoughtLevelValue(SSH_LIFECYCLE_THOUGHT_LEVEL);
  // Root cause: project creation already opened the remote draft, and clicking the global "New task" switches to the local uncategorized directory and resets the model,
  // even letting a replay pass mask the wrong execution ownership. Reuse the project draft, and verify the authoritative workspace identity before sending.
  const draft = await readRemoteTabSnapshot(tab.workspaceIdentity, options.workspacePath);
  expect(draft.activeWorkspaceIdentity).toBe(tab.workspaceIdentity);
  expect(draft.activeWorkspacePath).toBe(options.workspacePath);

  // The fixture contract uses stable case/label markers; run identity is already isolated by the E2E profile.
  const marker = options.caseMarker.startsWith("E2E_")
    ? `${options.caseMarker}_${options.label}`
    : `E2E_${options.caseMarker}_${options.label}`;
  const replyMarker = options.caseMarker.startsWith("E2E_")
    ? options.caseMarker.slice("E2E_".length)
    : options.caseMarker;
  const task = {
    firstPrompt: `${marker}_FIRST_PROMPT`,
    firstReply: `${replyMarker}_REPLY`,
    followPrompt: `${marker}_FOLLOW_PROMPT`,
    followReply: `${replyMarker}_REPLY`,
  };
  const requestStart = await getUpstreamRequestRecordCount();
  await sendV4PromptAndWaitAccepted(
    `${task.firstPrompt}: 只回复 ${task.firstReply}`,
    task.firstPrompt,
    `${options.caseMarker}: workspace ${options.label} 首发没有被接受`,
  );
  // The first turn only prepares history. A fast replay may already finish before the DOM accepts the barrier; the business running window
  // is verified separately by each case's controlled-stream, and the probe cannot be required to hit a transient that has already passed.
  const running = await waitForV4ConversationState(
    (snapshot) => Boolean(snapshot.taskId && snapshot.taskId !== "draft"),
    `${options.caseMarker}: workspace ${options.label} 首发没有建立会话`,
    SSH_LIFECYCLE_TURN_TIMEOUT_MS,
  );
  if (!running.taskId) {
    throw new Error(`${options.caseMarker}: workspace ${options.label} 首发没有 taskId`);
  }

  await waitForUpstreamRequest(
    { lastUserMessageIncludes: [task.firstPrompt] },
    `${options.caseMarker}: workspace ${options.label} 首发没有到达 provider`,
    SSH_LIFECYCLE_TURN_TIMEOUT_MS,
    { afterIndex: requestStart - 1 },
  );
  await waitForV4AssistantMessageContaining(task.firstReply, SSH_LIFECYCLE_TURN_TIMEOUT_MS);
  await waitForV4ConversationState(
    (snapshot) =>
      snapshot.taskId === running.taskId && snapshot.state === "idle" && snapshot.queueCount === 0,
    `${options.caseMarker}: workspace ${options.label} 首发没有回到 idle`,
    SSH_LIFECYCLE_TURN_TIMEOUT_MS,
  );

  return {
    ...task,
    identity: tab.workspaceIdentity,
    label: options.label,
    remoteSessionId: tab.remoteSessionId,
    taskId: running.taskId,
    workspacePath: options.workspacePath,
  };
}

export async function sendSSHFollowTurn(
  task: SSHLifecycleTask,
  caseMarker: string,
  foreignPrompt?: string,
): Promise<void> {
  await selectV4TaskById(task.taskId, 30_000);
  await waitForRemoteTab({
    caseMarker,
    expectedIdentity: task.identity,
    expectedPath: task.workspacePath,
    expectedRemoteSessionId: task.remoteSessionId,
  });
  const requestStart = await getUpstreamRequestRecordCount();
  // Keep the stable fixture prefix; give each resend within the same worker its own marker, so history replies cannot satisfy the wait.
  const followMarker = `${task.followPrompt}:turn-${++followTurnSequence}:`;
  const requestQuery = {
    excludes: ["CRITICAL: Respond with TEXT ONLY", ...(foreignPrompt ? [foreignPrompt] : [])],
    includes: [task.firstPrompt],
    lastUserMessageIncludes: [followMarker],
  };
  await sendV4PromptAndWaitAccepted(
    `${followMarker} 只回复 ${task.followReply}`,
    followMarker,
    `${caseMarker}: workspace ${task.label} 续发没有被接受`,
  );
  await waitForUpstreamRequest(
    requestQuery,
    `${caseMarker}: workspace ${task.label} 续发历史或目标 workspace 错误`,
    SSH_LIFECYCLE_TURN_TIMEOUT_MS,
    { afterIndex: requestStart - 1 },
  );
  await browser.waitUntil(
    async () => hasAssistantReplyForUserTurn(await getV4Messages(), followMarker, task.followReply),
    {
      timeout: SSH_LIFECYCLE_TURN_TIMEOUT_MS,
      timeoutMsg: `${caseMarker}: workspace ${task.label} 本次续发没有新 assistant 回复`,
    },
  );
  await waitForV4ConversationState(
    (snapshot) =>
      snapshot.taskId === task.taskId && snapshot.state === "idle" && snapshot.queueCount === 0,
    `${caseMarker}: workspace ${task.label} 续发没有回到 idle`,
    SSH_LIFECYCLE_TURN_TIMEOUT_MS,
  );
  await browser.waitUntil(
    async () => {
      const requests = await getUpstreamRequestEvidence(requestQuery, {
        afterIndex: requestStart - 1,
      });
      return (
        requests.length === 1 &&
        requests[0]!.status === "complete" &&
        requests[0]!.statusCode === 200
      );
    },
    {
      timeout: 15_000,
      timeoutMsg: `${caseMarker}: workspace ${task.label} 续发不是一次完整成功的模型请求`,
    },
  );
}

/**
 * Remove the remote project entry from the local sidebar. Corresponds to the old "Remove SSH workspace":
 * under a virtual project the remote organization state stays on the remote, and locally only the entry and cache are removed, without triggering a remote delete.
 * The online project menu no longer offers this action, so this calls the local entry service directly.
 */
export async function removeRemoteProjectEntry(
  workspacePath: string,
  caseMarker: string,
): Promise<void> {
  await removeRemoteProjectEntryForRow(projectSectionSelector(workspacePath));
  await waitForProjectRowGone(workspacePath, {
    timeout: 30_000,
    timeoutMsg: `${caseMarker}: 远端项目 ${workspacePath} 移除后仍在侧栏`,
  });
}

export type RemoteWorkspaceFaultOutcome = "retained-disconnected" | "self-healed";

export async function waitForRemoteWorkspaceFaultSettled(
  identity: string,
  caseMarker: string,
  staleSessionId: string | null,
  probeContext?: () => Promise<unknown>,
): Promise<RemoteWorkspaceFaultOutcome> {
  // After the remote server dies there are two legitimate paths: stay in the disconnected retention state waiting for the user to click reconnect,
  // or the product starts a new server itself and switches to a new remoteSessionId. What was observed on the server is the latter
  // (on-site sessionsBeforeFault.A=9effdcc2..., at timeout it read 9dcde31a..., and the remote status.json
  // already had a new pid + state:"ready"). Accepting only the former would misjudge self-healing as "never entered the disconnected state".
  // What this check really guards: after the fault, the pre-fault session must never continue to be used.
  let outcome: RemoteWorkspaceFaultOutcome | null = null;
  let lastProbe: unknown = "not-probed";
  await browser
    .waitUntil(
      async () => {
        try {
          const snapshot = await readRemoteTabSnapshot(identity);
          lastProbe = {
            workspaceIdentity: snapshot.workspaceIdentity,
            remoteSessionId: snapshot.remoteSessionId,
          };
          if (snapshot.workspaceIdentity !== identity) return false;
          if (snapshot.remoteSessionId === null) {
            outcome = "retained-disconnected";
            return true;
          }
          if (staleSessionId !== null && snapshot.remoteSessionId !== staleSessionId) {
            outcome = "self-healed";
            return true;
          }
          return false;
        } catch (error) {
          lastProbe = { error: error instanceof Error ? error.message : String(error) };
          return false;
        }
      },
      { timeout: SSH_WORKSPACE_READY_TIMEOUT_MS },
    )
    .catch(async (error: unknown) => {
      const context = probeContext
        ? await probeContext().catch((probeError: unknown) => ({
            probeError: probeError instanceof Error ? probeError.message : String(probeError),
          }))
        : null;
      throw new Error(
        `${caseMarker}: 远端 server 故障后既没有进入 disconnected 保留态、也没有换成新 session（stale=${staleSessionId ?? "unknown"}）；现场: ${JSON.stringify(lastProbe)}；补充: ${JSON.stringify(context)}`,
        { cause: error },
      );
    });
  if (outcome === null) {
    throw new Error(`${caseMarker}: 故障处理结果未判定`);
  }
  return outcome;
}

export async function waitForRemoteWorkspaceDisconnected(
  identity: string,
  caseMarker: string,
  // Supplementary facts fetched once more after the timeout (whether the remote still has a server process right now, and what the pre-fault sessionId was).
  // Only comparing sessionId can distinguish "the product did not detect the disconnect" from "the product already self-healed and reconnected (with a new session)".
  probeContext?: () => Promise<unknown>,
): Promise<void> {
  // On-site fact: this check swallowed readRemoteTabSnapshot's exception whole, so after the timeout there was no way to distinguish
  // "the tab is still there but remoteSessionId was not cleared" (the product did not detect the disconnect) from "the tab simply disappeared"
  // (the retention state itself is not implemented). Record the last probe result before throwing.
  let lastProbe: unknown = "not-probed";
  await browser
    .waitUntil(
      async () => {
        try {
          const snapshot = await readRemoteTabSnapshot(identity);
          lastProbe = {
            workspaceIdentity: snapshot.workspaceIdentity,
            remoteSessionId: snapshot.remoteSessionId,
          };
          return snapshot.workspaceIdentity === identity && snapshot.remoteSessionId === null;
        } catch (error) {
          lastProbe = { error: error instanceof Error ? error.message : String(error) };
          return false;
        }
      },
      { timeout: SSH_WORKSPACE_READY_TIMEOUT_MS },
    )
    .catch(async (error: unknown) => {
      const context = probeContext
        ? await probeContext().catch((probeError: unknown) => ({
            probeError: probeError instanceof Error ? probeError.message : String(probeError),
          }))
        : null;
      throw new Error(
        `${caseMarker}: remote workspace 没有进入 disconnected 保留态（expected identity=${identity}）；现场: ${JSON.stringify(lastProbe)}；补充: ${JSON.stringify(context)}`,
        { cause: error },
      );
    });
}

/** Click the connect button of the host group the remote project belongs to; corresponds to the old "Reconnect SSH workspace". */
export async function reconnectRemoteProjectHost(
  workspacePath: string,
  caseMarker: string,
): Promise<void> {
  await clickRemoteHostConnect(workspacePath, {
    timeout: 30_000,
    timeoutMsg: `${caseMarker}: 远端项目 ${workspacePath} 没有显示可用的重连按钮`,
  });
}

export async function listRemoteSparkServerPids(config: SSHConnectionConfig): Promise<number[]> {
  const result = await runSSHCommand(config, "ps -eo pid=,args=");
  if (result.code !== 0) {
    throw new Error(`读取远端 forge-server PID 失败: ${result.stderr}`);
  }
  // Defect cause: this originally matched `forge-server.cjs`, while the 3.12 release layout had long since replaced the daemon with
  // <release>/runtime/server-cli.js serve --supervisor (the worker process is server-core.js). The old name
  // does not exist at all on the remote, so the match was always an empty array, and SSH-P0-LIFE-02 only reported before=/current= all empty,
  // making it impossible to tell the probe had failed rather than the product not starting a server (full on-server run, 2026-09-15).
  // Only the daemon role counts: core is started by the daemon, and counting it too would break the
  // "exactly one new process per connection" contract.
  return result.stdout
    .split("\n")
    .flatMap((line) => {
      const match = line.match(/^\s*(\d+)\s+.*server-cli\.js\s+serve\b/u);
      return match ? [Number.parseInt(match[1]!, 10)] : [];
    })
    .filter((pid) => Number.isSafeInteger(pid) && pid > 0);
}

// The worker process started by the daemon (server-core.js). Fault injection must stop it too, otherwise the daemon dies
// while core keeps serving established sessions and the UI never enters the disconnected state.
async function listRemoteServerCorePids(
  config: SSHConnectionConfig,
  parentPid?: number,
): Promise<number[]> {
  const result = await runSSHCommand(config, "ps -eo pid=,ppid=,args=");
  if (result.code !== 0) {
    throw new Error(`读取远端 forge server core PID 失败: ${result.stderr}`);
  }
  return result.stdout
    .split("\n")
    .flatMap((line) => {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+.*server-core\.js\b/u);
      if (!match) return [];
      const pid = Number.parseInt(match[1]!, 10);
      const ppid = Number.parseInt(match[2]!, 10);
      if (parentPid !== undefined && ppid !== parentPid) return [];
      return [pid];
    })
    .filter((pid) => Number.isSafeInteger(pid) && pid > 0);
}

export async function stopOwnedSSHServer(
  config: SSHConnectionConfig,
  beforePids: readonly number[],
  caseMarker: string,
): Promise<number> {
  const currentPids = await listRemoteSparkServerPids(config);
  const owned = currentPids.filter((pid) => !beforePids.includes(pid));
  if (owned.length !== 1) {
    throw new Error(
      `${caseMarker}: 只允许终止本 case 新建的一个 forge-server，before=${beforePids.join(",")}, current=${currentPids.join(",")}`,
    );
  }
  const pid = owned[0]!;
  // Defect cause: the daemon is server-cli.js serve --supervisor, and the process actually serving sessions is the
  // server-core.js it starts. With only the daemon TERM'd, core keeps serving established sessions and the UI never enters the disconnected retention state
  // (observed on-site: remoteSessionId stayed a valid id). The order must be: stop the daemon first - its job is to pull a
  // crashed core back - then stop core, and finally wait for both to exit.
  const corePids = await listRemoteServerCorePids(config, pid);
  const result = await runSSHCommand(config, `kill -TERM -- ${pid}`);
  if (result.code !== 0) {
    throw new Error(`${caseMarker}: 终止远端 forge-server ${pid} 失败: ${result.stderr}`);
  }
  if (corePids.length > 0) {
    await runSSHCommand(config, `kill -TERM -- ${corePids.join(" ")}`).catch(() => undefined);
  }
  await browser.waitUntil(
    async () => {
      const [daemons, cores] = await Promise.all([
        listRemoteSparkServerPids(config),
        listRemoteServerCorePids(config),
      ]);
      return !daemons.includes(pid) && corePids.every((corePid) => !cores.includes(corePid));
    },
    {
      timeout: SSH_WORKSPACE_READY_TIMEOUT_MS,
      timeoutMsg: `${caseMarker}: 远端 forge-server ${pid}（core=${corePids.join(",") || "none"}）没有退出`,
    },
  );
  return pid;
}

export async function waitForRendererAfterColdRestart(caseMarker: string): Promise<void> {
  // A cold restart must reuse the handle/target intersection check; a bare CDP targetId may still be bound to a transition page.
  // This only waits for the main UI to become operable, without forcing a switch to the local project, so the remote-recovery acceptance state is preserved.
  await switchToWorkspaceRendererWindow("", 60_000);
  await waitForTestIdByDom(TID_TASK_SETTINGS_BUTTON, {
    timeout: 60_000,
    timeoutMsg: `${caseMarker}: cold restart 后主界面尚未就绪`,
  });
}

/** The task row must recover into the project section of its workspace with no error marker. */
export async function readTaskRowInProject(
  task: SSHLifecycleTask,
  caseMarker: string,
): Promise<void> {
  await waitForTaskRowInProject(task.taskId, task.workspacePath, {
    timeout: 30_000,
    timeoutMsg: `${caseMarker}: task ${task.label} 没有恢复到正确项目`,
  });
}

export async function prepareSSHLifecycle(
  caseMarker: string,
  options: SSHLifecycleProviderOptions = {},
): Promise<{
  config: SSHRuntimeConfig;
  initialHosts: Array<{ name: string; pid: number }>;
  provider: SSHLifecycleProvider;
}> {
  const config = readSSHRuntimeConfig(caseMarker);
  await prepareV4ConversationE2E({ skipProvider: true });
  const initialHosts = await readHostProcesses();
  expect(initialHosts).toHaveLength(1);
  const provider = await createSSHLifecycleProvider(config, caseMarker, options);
  return { config, initialHosts, provider };
}

export interface RemoteProcessIdentity {
  pid: number;
  ppid?: number;
  startTicks: number;
  cwd?: string;
}

export async function readRemoteCoreIdentity(
  config: SSHConnectionConfig,
  caseMarker: string,
): Promise<{
  pid: number;
  supervisorPid: number;
  startTicks: number;
  state: string;
  generation: number;
}> {
  const statusResult = await runSSHCommand(config, 'cat "$HOME/.spark/server/run/status.json"');
  if (statusResult.code !== 0) {
    throw new Error(`${caseMarker}: 读取远端 Core status 失败: ${statusResult.stderr}`);
  }
  const status = JSON.parse(statusResult.stdout) as {
    pid?: number;
    state?: string;
    generation?: number;
  };
  const corePid = status.pid;
  if (typeof corePid !== "number" || !Number.isSafeInteger(corePid) || corePid <= 0) {
    throw new Error(`${caseMarker}: Core status 缺少有效 pid`);
  }
  const proc = await runSSHCommand(
    config,
    `pid=${corePid}; test -r /proc/$pid/stat && awk '{print $4" "$22}' /proc/$pid/stat`,
  );
  const [supervisorText, startTicksText] = proc.stdout.trim().split(/\s+/u);
  const supervisorPid = Number.parseInt(supervisorText ?? "", 10);
  const startTicks = Number.parseInt(startTicksText ?? "", 10);
  if (!Number.isSafeInteger(supervisorPid) || !Number.isSafeInteger(startTicks)) {
    throw new Error(`${caseMarker}: Core /proc identity 不完整: ${proc.stdout.trim()}`);
  }
  return {
    pid: corePid,
    supervisorPid,
    startTicks,
    state: status.state ?? "unknown",
    generation: status.generation ?? 0,
  };
}

export async function listRemoteAgentProcesses(
  config: SSHConnectionConfig,
): Promise<Array<RemoteProcessIdentity & { cwd: string }>> {
  // The CLI renames its argv to forge-cli; the old full-text regex missed the real Agent and also hit the query shell.
  // First filter by Core's direct child processes, then read /proc identity, excluding SSH commands and Agent-spawned plugins.
  const corePids = new Set(await listRemoteServerCorePids(config));
  const processes = await runSSHCommand(config, "ps -eo pid=,ppid=,args=");
  if (processes.code !== 0) throw new Error(`读取远端进程失败: ${processes.stderr}`);
  const pids = processes.stdout.split("\n").flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/u);
    if (!match || !corePids.has(Number(match[2]))) return [];
    const command = match[3]!;
    return /^forge-cli(?:\s|$)/u.test(command) || /\bapp-server\s+--stdio\b/u.test(command)
      ? [Number(match[1])]
      : [];
  });
  if (pids.length === 0) return [];
  const result = await runSSHCommand(
    config,
    `for pid in ${pids.join(" ")}; do ` +
      "ppid=$(ps -o ppid= -p \"$pid\" | tr -d ' '); " +
      "ticks=$(awk '{print $22}' /proc/$pid/stat 2>/dev/null); " +
      'cwd=$(readlink /proc/$pid/cwd 2>/dev/null); printf \'%s\\t%s\\t%s\\t%s\\n\' "$pid" "$ppid" "$ticks" "$cwd"; done',
  );
  if (result.code !== 0) throw new Error(`读取远端 Agent 进程失败: ${result.stderr}`);
  return result.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .flatMap((line) => {
      const [pidText, ppidText, ticksText, ...cwdParts] = line.split("\t");
      const pid = Number.parseInt(pidText ?? "", 10);
      const startTicks = Number.parseInt(ticksText ?? "", 10);
      if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(startTicks)) return [];
      const ppid = Number.parseInt(ppidText ?? "", 10);
      return [
        {
          pid,
          ...(Number.isSafeInteger(ppid) ? { ppid } : {}),
          startTicks,
          cwd: cwdParts.join("\t"),
        },
      ];
    });
}

export async function terminateRemoteProcess(
  config: SSHConnectionConfig,
  process: RemoteProcessIdentity,
  caseMarker: string,
): Promise<void> {
  const current = await runSSHCommand(
    config,
    `test -r /proc/${process.pid}/stat && awk '{print $22}' /proc/${process.pid}/stat || true`,
  );
  if (Number.parseInt(current.stdout.trim(), 10) !== process.startTicks) return;
  const killed = await runSSHCommand(config, `kill -TERM -- ${process.pid}`);
  if (killed.code !== 0)
    throw new Error(`${caseMarker}: 终止远端进程 ${process.pid} 失败: ${killed.stderr}`);
  await browser.waitUntil(
    async () =>
      (
        await runSSHCommand(
          config,
          `test -r /proc/${process.pid}/stat && awk '{print $22}' /proc/${process.pid}/stat || true`,
        )
      ).stdout.trim() !== String(process.startTicks),
    {
      timeout: SSH_WORKSPACE_READY_TIMEOUT_MS,
      interval: 500,
      timeoutMsg: `${caseMarker}: 远端进程 ${process.pid} 没有退出`,
    },
  );
}
