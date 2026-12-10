import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { importLiveBigModelCredentials } from "#e2e/helpers/live-bigmodel-profile";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { clearAppData, getE2EAppDataPaths, seedSettings } from "#e2e/helpers/desktop-app";
import { selectUpstreamProviderModelById } from "#e2e/helpers/upstream-provider";
import { getUpstreamRequestRecordCount } from "#e2e/helpers/conversation-session-network";
import {
  connectSSHWorkspace,
  readHostProcesses,
  readSSHRuntimeConfig,
  runSSHCommand,
  type SSHConnectionConfig,
} from "#e2e/helpers/ssh-remote-p0";
import {
  getV4Messages,
  prepareV4ConversationE2E,
  sendV4PromptAndWaitAccepted,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_R3_LIVE_TEAM";
const artifactDir = resolve(process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-live-team");
const TEAM_PROVIDER_ID = "account:bigmodel-team-coding-plan";
// The old lowercase API name cannot match the canonical Model ID used by the current menu and run records.
const TEAM_MODEL_ID = "GLM-5.3-Flash";

async function readRemoteModelNetwork(config: SSHConnectionConfig, startedAt: string) {
  const result = await runSSHCommand(
    config,
    // Collect only the network stage, model identity and state; credentials, request headers and prompts do not enter the E2E facts.
    `cat "$HOME/.spark/cli/log/"*.jsonl 2>/dev/null | awk -v since="${startedAt}" -F'"timestamp":"' 'substr($2,1,24) >= since' | grep -E '"event":"model\\.network\\.' | while IFS= read -r line; do printf '%s\\n' "$line" | grep -oE '"(timestamp|event|modelId|providerId|providerKind|baseURL|status|statusCode|responseStatus|durationMs|finishReason|errorCode|retryCount)":"?[^,"}]*' | paste -sd '\t' -; done`,
  );
  return result.stdout.trim().split("\n").filter(Boolean);
}

describe(`${CASE_MARKER}: 账号 Coding Plan 代表（BigModel Team / glm-5.3-flash）经 Provisioning 到达 SSH 目标并真实请求`, () => {
  const facts: Record<string, unknown> = {};
  let remoteConfig: SSHConnectionConfig | undefined;
  let requestStartedAt: string | undefined;

  after(async () => {
    // On a timeout the remote stage must also be saved before the runner deletes the target container, and not only successful requests collected.
    if (remoteConfig && requestStartedAt) {
      try {
        facts.remoteModelNetwork = await readRemoteModelNetwork(remoteConfig, requestStartedAt);
      } catch (error) {
        facts.remoteModelNetworkCollectionError = String(error);
      }
    }
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "live-team.json"), JSON.stringify(facts, null, 2));
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("R3A-LIVE-02 本地账号窄设置与 OAuth provisioning 后，远端换证完成 Team 真实请求", async function () {
    this.timeout(30 * 60_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    remoteConfig = config;
    const workspaceA = config.workspacePaths[0];
    // Same order as local-download-proxy: first write the isolated profile's credentials and narrow settings, then cold start, then enter the default workspace.
    const imported = await importLiveBigModelCredentials(CASE_MARKER);
    facts.imported = imported;
    // Plan A (converged after the second round of confirmation in the §46 addendum): a logged-in cold start, whether settings are valid or not, lands in
    // the conversation backing workspace (the first-launch branch or a conversation session recovery), whose empty draft
    // does not render the workspace menu (SessionPane mounts contextHeader only for isDraft), and the remote connection entry
    // is unreachable. This case's goal is provisioning + a real remote request, not the conversation workspace UI -
    // explicitly seed a project session and pre-create the directory, so that after reloadSession it recovers on the same path as all other cases in the batch
    // SparkProject (the product no longer creates this directory automatically, see the startupWorkspace comment).
    const defaultWorkspace = resolve(getE2EAppDataPaths().homeDir, "SparkProject");
    await mkdir(defaultWorkspace, { recursive: true });
    await seedSettings({
      providerFamilyDomain: "bigmodel",
      providerFamilyConnectionSelections: { bigmodel: imported.teamSelection },
      lastWorkspaceSession: [
        { kind: "local", workspacePath: defaultWorkspace, workspacePurpose: "project" },
      ],
      lastActiveTabIndex: 0,
    } as never);
    await reloadElectronSessionPreservingBrowserProfile(browser);
    await prepareV4ConversationE2E({ skipProvider: true });
    const initialHosts = await readHostProcesses();
    // First verify the same real account can see the target model locally, to tell an unavailable account precondition from an SSH sync/remote resolution problem.
    try {
      await selectUpstreamProviderModelById(TEAM_MODEL_ID, {
        includePlainModelFallback: false,
        providerId: TEAM_PROVIDER_ID,
        providerName: "BigModel",
      });
      facts.localAccountModelReady = TEAM_MODEL_ID;
    } catch (error) {
      facts.localAccountModelUnavailable = true;
      throw new Error(`${CASE_MARKER}: BLOCKED_ACCOUNT 本机真实账号的 Team 模型未就绪`, {
        cause: error,
      });
    }

    const startedAt = new Date().toISOString();
    requestStartedAt = startedAt;
    await connectSSHWorkspace({ caseMarker: CASE_MARKER, config, workspacePath: workspaceA });
    const remoteSettings = await runSSHCommand(config, 'cat "$HOME/.spark/v2/setting.json"');
    expect(remoteSettings.stdout).toContain('"providerFamilyDomain": "bigmodel"');
    // The remote only guarantees the bundled runtime and does not require a global node; the old tr would delete together the colon inside the key name.
    const remoteCredentialKeys = await runSSHCommand(
      config,
      `grep -o '"[^"]*":' "$HOME/.spark/v2/credentials.json" | sed -E 's/^"//; s/":$//'`,
    );
    facts.remoteCredentialKeys = remoteCredentialKeys.stdout.trim().split("\n").filter(Boolean);
    // The current contract delivers only the OAuth login state, and the Team request exchanges credentials on the remote; the old API Key on-disk assertion is out of date.
    expect(remoteCredentialKeys.stdout).not.toContain("account-provider:coding-plan:");
    expect(remoteCredentialKeys.stdout).toContain("oauth:active_provider");
    expect(remoteCredentialKeys.stdout).toContain("oauth:bigmodel:access_token");

    await selectUpstreamProviderModelById(TEAM_MODEL_ID, {
      includePlainModelFallback: false,
      providerId: TEAM_PROVIDER_ID,
      providerName: "BigModel",
    });
    // Project creation has opened the draft of the owning Source; a global new would turn it into a local uncategorized task.
    const replayBefore = await getUpstreamRequestRecordCount();
    await sendV4PromptAndWaitAccepted(
      `${CASE_MARKER}_FIRST 请只回复 TEAM1，不要其它内容`,
      `${CASE_MARKER}_FIRST`,
      `${CASE_MARKER}: 首发未被接受`,
    );
    const running = await waitForV4ConversationState(
      (s) => Boolean(s.taskId && s.taskId !== "draft"),
      `${CASE_MARKER}: 首发没有产生 task`,
      60_000,
    );
    await waitForV4ConversationState(
      (s) => s.taskId === running.taskId && s.state === "idle" && s.queueCount === 0,
      `${CASE_MARKER}: 真实首发没有收口`,
      180_000,
    );
    // The user prompt itself contains TEAM1; only the assistant body proves the model actually returned.
    await browser.waitUntil(
      async () =>
        (await getV4Messages("assistant")).some((message) => /TEAM\s*1/u.test(message.text ?? "")),
      { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: assistant 未返回 TEAM1` },
    );
    const text = (await getV4Messages("assistant")).map((message) => message.text ?? "").join("\n");
    facts.replyContainsMarker = /TEAM\s*1/u.test(text);
    expect(text).toMatch(/TEAM\s*1/u);
    expect(await getUpstreamRequestRecordCount()).toBe(replayBefore);
    expect(await readHostProcesses()).toEqual(initialHosts);

    const remoteRequests = await readRemoteModelNetwork(config, startedAt);
    facts.remoteModelNetwork = remoteRequests;
    const completed = remoteRequests.find((row) => {
      const fields = row.split("\t");
      return [
        '"event":"model.network.completed',
        `"providerId":"${TEAM_PROVIDER_ID}`,
        `"modelId":"${TEAM_MODEL_ID}`,
      ].every((field) => fields.includes(field));
    });
    expect(completed).toBeDefined();
    expect(completed).toContain('"baseURL":"https://open.bigmodel.cn/api/anthropic');
  });
});
