import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  INDIVIDUAL_PROVIDER_ID,
  SYNC_TIMEOUT_MS,
  TEAM_PLAN_KEY,
  clickComposerProviderRow,
  closeComposerMenus,
  closeSettingsPage,
  collectRemoteDiagnostics,
  isComposerProviderLoading,
  readAccountSettingsSyncs,
  readComposerProviderId,
  readLocalAccountSettings,
  readRemoteSelectionKind,
  seedSignedInIndividualPlan,
  selectConnectionModeInSettings,
  startDelayedHttpProxy,
  switchComposerProvider,
  waitForAccountSettingsSyncs,
  type DelayedHttpProxy,
} from "#e2e/helpers/remote-composer-plan-connection";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
} from "#e2e/helpers/remote-docker-target";
import {
  connectSSHWorkspace,
  createSSHReplayTunnel,
  prepareSSHConnectionPage,
  readSSHRuntimeConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// ZCT-2121942668678008832: in an SSH workspace, switching the plan connection in the Composer reports "Switch connection failed" and rolls back.
// Root cause: after saving, only Main is notified asynchronously to deliver, and the connection owner refreshes the target Host at once; the remote has not yet received this delivery
// (the lane is running the previous round, and this one is queued as a trailing round) and reads the old connection, so the connectionKey comparison fails.
//
// Stable reproduction: the remote reaches the account mock through the reverse tunnel, with a delay proxy inserted behind the tunnel that slows only remote requests.
// The remote apply writes setting.json first and then does the networked account refresh, so a stable window appears:
//
//   settings page changes to team -> lane round 1: the remote writes team -> slow account refresh (delay proxy)...
//   Composer clicks personal -> saves personal -> the lane can only queue round 2 (trailing)
//     Before the fix: refresh the remote at once -> reads team != personal -> reports an error and rolls back
//     After the fix: wait for both lane rounds to end -> the remote is already personal -> the check passes
const CASE_MARKER = "E2E_REMOTE_PLAN_SWITCH_WAIT_PROVISIONING";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/remote-composer-plan-switch-wait",
);
// The extra delay of each remote account request. One account refresh contains multiple requests, enough to cover the time to go from the settings page back to the Composer click.
const REMOTE_ACCOUNT_DELAY_MS = 3_000;

describe(`${CASE_MARKER}: 远端 Composer 切换套餐连接等待下发结果`, () => {
  const facts: Record<string, unknown> = {};
  let closeTunnel: (() => Promise<void>) | undefined;
  let proxy: DelayedHttpProxy | undefined;
  let diagnosticsContainer: string | undefined;

  after(async () => {
    if (diagnosticsContainer)
      facts.remoteDiagnostics = await collectRemoteDiagnostics(diagnosticsContainer);
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "plan-switch-wait.json"), JSON.stringify(facts, null, 2));
    await closeTunnel?.();
    await proxy?.close();
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("RPR-02 lane 正忙时在 Composer 切换连接，等下发完成后核对，不误报失败", async function () {
    this.timeout(25 * 60_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    const container = readRemoteDockerContainer(CASE_MARKER);
    diagnosticsContainer = container;
    const workspacePath = config.workspacePaths[0];
    const apiProviderId = process.env.E2E_PROVIDER_ID?.trim();
    if (!apiProviderId) throw new Error(`${CASE_MARKER}: 缺少 E2E API Provider`);
    const mockBaseUrl = process.env.SPARK_E2E_CODING_PLAN_MOCK_URL?.trim();
    if (!mockBaseUrl) throw new Error(`${CASE_MARKER}: 缺少账号套餐 mock 地址`);

    await seedSignedInIndividualPlan(CASE_MARKER);
    await prepareSSHConnectionPage(CASE_MARKER);
    await prepareV4ConversationE2E();
    // The remote accesses the account API by the delivered address (the host mock port): the container still listens on the mock port, but forwards to the delay proxy.
    proxy = await startDelayedHttpProxy(mockBaseUrl);
    const tunnel = await createSSHReplayTunnel(config, CASE_MARKER, {
      username: "tunnel",
      mirrorLocalPort: true,
      targetBaseURL: mockBaseUrl,
      forwardBaseURL: proxy.baseURL,
    });
    closeTunnel = tunnel.close;
    await execInRemoteContainer(
      container,
      ["sh", "-c", `echo 'BIGMODEL_API_BASE_URL=${tunnel.baseURL}' >> /etc/environment`],
      { user: "0" },
    );
    await connectSSHWorkspace({ caseMarker: CASE_MARKER, config, workspacePath });
    expect(await readRemoteSelectionKind(container)).toBe("individual-coding-plan");

    // The Composer first switches to the normal API, so that when personal is clicked later the display really changes Provider.
    await switchComposerProvider(CASE_MARKER, apiProviderId, "普通 API");
    const baseline = (await readAccountSettingsSyncs(CASE_MARKER)).length;

    // After turning on the remote delay, change to team on the settings page: lane round 1 writes team into the remote, then stalls in the slow account refresh.
    const forwardedBeforeDelay = proxy.forwardedCount();
    proxy.setDelay(REMOTE_ACCOUNT_DELAY_MS);
    await selectConnectionModeInSettings(CASE_MARKER, TEAM_PLAN_KEY);
    await browser.waitUntil(
      async () => (await readRemoteSelectionKind(container)) === "team-coding-plan",
      { timeout: SYNC_TIMEOUT_MS, timeoutMsg: `${CASE_MARKER}: 远端没有写入团队连接` },
    );
    const teamWrittenAt = Date.now();
    // Round 1 has not ended: confirm there is no new account-settings result at this moment, ensuring the Composer click happens while the lane is busy.
    const syncsWhenTeamWritten = (await readAccountSettingsSyncs(CASE_MARKER)).length;
    await closeSettingsPage(CASE_MARKER);

    const clickedAt = await clickComposerProviderRow(
      CASE_MARKER,
      INDIVIDUAL_PROVIDER_ID,
      "个人套餐（lane 正忙）",
    );
    const syncsWhenClicked = (await readAccountSettingsSyncs(CASE_MARKER)).length;
    // One of two end states: an error notice appears (before the fix), or the display switches to personal and loading ends (after the fix).
    await browser.waitUntil(
      async () =>
        (await $('[role="alert"]').isExisting()) ||
        ((await readComposerProviderId()) === INDIVIDUAL_PROVIDER_ID &&
          !(await isComposerProviderLoading())),
      { timeout: SYNC_TIMEOUT_MS, timeoutMsg: `${CASE_MARKER}: 切到个人后没有终态` },
    );
    const settledAt = Date.now();
    const alert = (await $('[role="alert"]').isExisting())
      ? await $('[role="alert"]').getText()
      : null;
    await closeComposerMenus();

    const syncs = await waitForAccountSettingsSyncs(
      CASE_MARKER,
      baseline + 2,
      "改团队与切个人没有产生两轮下发结果",
    );
    facts.switch = {
      alert,
      clickAfterTeamWrittenMs: clickedAt - teamWrittenAt,
      switchDurationMs: settledAt - clickedAt,
      syncsWhenTeamWritten: syncsWhenTeamWritten - baseline,
      syncsWhenClicked: syncsWhenClicked - baseline,
      syncs: syncs.slice(baseline),
      remoteRequestsDelayed: proxy.forwardedCount() - forwardedBeforeDelay,
    };
    proxy.setDelay(0);

    // Premise: round 1 has not completed at click time (otherwise the race window is not reproduced), and the remote request really went through the delay proxy.
    expect(syncsWhenClicked - baseline).toBe(0);
    expect(proxy.forwardedCount()).toBeGreaterThan(forwardedBeforeDelay);
    // After the fix: no false failure, the display, the local setting and the remote setting are all personal, and the last round of delivery succeeds.
    expect(alert).toBeNull();
    expect(await readComposerProviderId()).toBe(INDIVIDUAL_PROVIDER_ID);
    expect((await readLocalAccountSettings()).selection?.kind).toBe("individual-coding-plan");
    expect(syncs.at(-1)?.status).toMatch(/^(applied|already-applied)$/u);
    await browser.waitUntil(
      async () => (await readRemoteSelectionKind(container)) === "individual-coding-plan",
      { timeout: SYNC_TIMEOUT_MS, timeoutMsg: `${CASE_MARKER}: 远端没有变回个人` },
    );
  });
});
