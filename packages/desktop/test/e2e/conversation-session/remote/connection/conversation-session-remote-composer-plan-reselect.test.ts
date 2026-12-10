import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  INDIVIDUAL_PROVIDER_ID,
  PERSONAL_PLAN_CONNECTION_KEY,
  REMOTE_DATA_DIR,
  SYNC_TIMEOUT_MS,
  TEAM_PLAN_KEY,
  closeSettingsPage as closeSettingsPageFor,
  collectRemoteDiagnostics,
  readAccountSettingsSyncs as readAccountSettingsSyncsFor,
  readLocalAccountSettings,
  readRemoteSelectionKind,
  seedSignedInIndividualPlan as seedSignedInIndividualPlanFor,
  selectConnectionModeInSettings as selectConnectionModeInSettingsFor,
  switchComposerProvider as switchComposerProviderFor,
  waitForAccountSettingsSyncs as waitForAccountSettingsSyncsFor,
} from "#e2e/helpers/remote-composer-plan-connection";
import {
  chmodRemoteContainerPath,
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

// ZCT-2118278184274395136: in an SSH workspace, "personal plan -> normal API -> the same personal plan" takes 1.5-8 seconds every time on switching back.
// A normal API writes no plan settings, and the connection is already in effect on switching back; the old implementation still saved once, pushing a round of account-settings to the remote
// Provisioning, and made the target refresh wait for it to finish writing.
//
// Event order:
//   Preset OAuth and a personal plan locally -> the SSH reverse tunnel lets the container reach the same account mock -> connect the SSH project (first delivery)
//   (1) Switch back to an already effective connection: API -> personal -> API -> personal, no settings written, no account-settings pushed, the switch succeeds
//   (2) Fallback when the remote is unsynced: change to team on the settings page (remote syncs) -> remote read-only -> change back to personal on the settings page (remote sync fails,
//      the remote is still team) -> restore writable -> Composer API -> personal: goes through the original flow of saving and re-pushing, and the remote becomes personal again
const CASE_MARKER = "E2E_REMOTE_PLAN_RESELECT";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/remote-composer-plan-reselect",
);

// For the shared steps see remote-composer-plan-connection (shared by RPR-01 / RPR-02); here the marker of this case is bound.
const readAccountSettingsSyncs = () => readAccountSettingsSyncsFor(CASE_MARKER);
const waitForAccountSettingsSyncs = (count: number, timeoutMsg: string) =>
  waitForAccountSettingsSyncsFor(CASE_MARKER, count, timeoutMsg);
const seedSignedInIndividualPlan = () => seedSignedInIndividualPlanFor(CASE_MARKER);
const switchComposerProvider = (providerId: string, label: string) =>
  switchComposerProviderFor(CASE_MARKER, providerId, label);
const selectConnectionModeInSettings = (optionKey: string) =>
  selectConnectionModeInSettingsFor(CASE_MARKER, optionKey);
const closeSettingsPage = () => closeSettingsPageFor(CASE_MARKER);

describe(`${CASE_MARKER}: 远端 Composer 切回已生效套餐连接`, () => {
  const facts: Record<string, unknown> = {};
  let closeTunnel: (() => Promise<void>) | undefined;
  let diagnosticsContainer: string | undefined;

  after(async () => {
    if (diagnosticsContainer)
      facts.remoteDiagnostics = await collectRemoteDiagnostics(diagnosticsContainer);
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "plan-reselect.json"), JSON.stringify(facts, null, 2));
    await closeTunnel?.();
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("RPR-01 切回已生效连接不重推远端；远端未同步时回退原流程并重新推送", async function () {
    this.timeout(25 * 60_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    const container = readRemoteDockerContainer(CASE_MARKER);
    diagnosticsContainer = container;
    const workspacePath = config.workspacePaths[0];
    const apiProviderId = process.env.E2E_PROVIDER_ID?.trim();
    if (!apiProviderId) throw new Error(`${CASE_MARKER}: 缺少 E2E API Provider`);

    await seedSignedInIndividualPlan();
    await prepareSSHConnectionPage(CASE_MARKER);
    await prepareV4ConversationE2E();
    // The remote queries plan entitlements by the delivered SPARK_BASE_URL (host 127.0.0.1:<port>); listen on the same port inside the container and forward to the host.
    const tunnel = await createSSHReplayTunnel(config, CASE_MARKER, {
      username: "tunnel",
      mirrorLocalPort: true,
      targetBaseURL: process.env.SPARK_E2E_CODING_PLAN_MOCK_URL,
    });
    closeTunnel = tunnel.close;
    // The remote's personal/team plan entitlement query reads BIGMODEL_API_BASE_URL, which is not among the runtime variables Desktop forwards to the remote;
    // /etc/environment read via PAM makes this machine's SSH session point to the same mock, equivalent to the remote machine's own environment config.
    await execInRemoteContainer(
      container,
      ["sh", "-c", `echo 'BIGMODEL_API_BASE_URL=${tunnel.baseURL}' >> /etc/environment`],
      { user: "0" },
    );
    await connectSSHWorkspace({ caseMarker: CASE_MARKER, config, workspacePath });
    facts.remoteSelectionAfterConnect = await readRemoteSelectionKind(container);
    expect(facts.remoteSelectionAfterConnect).toBe("individual-coding-plan");

    // (1) Ticket scenario: the setting stays a personal plan all along, and switching back through a normal API must no longer write settings or push to the remote.
    const syncsBefore = (await readAccountSettingsSyncs()).length;
    const settingsBefore = await readLocalAccountSettings();
    const durations: Record<string, number> = {};
    durations.apiToIndividualFirst = await switchComposerProvider(
      INDIVIDUAL_PROVIDER_ID,
      "个人套餐",
    );
    durations.individualToApi = await switchComposerProvider(apiProviderId, "普通 API");
    durations.apiToIndividual = await switchComposerProvider(INDIVIDUAL_PROVIDER_ID, "个人套餐");
    // After a write, Provisioning records the result within 1-2 seconds; leave time, to make sure there is no late account-settings round.
    await browser.pause(5_000);
    const settingsAfter = await readLocalAccountSettings();
    const syncsAfter = (await readAccountSettingsSyncs()).length;
    facts.effective = { durations, settingsBefore, settingsAfter, syncsBefore, syncsAfter };
    expect(settingsAfter).toEqual(settingsBefore);
    expect(syncsAfter).toBe(syncsBefore);

    // (2) Build "local is already personal, remote is still team": change to team on the settings page and wait for the remote sync, then change back to personal while the remote is read-only.
    await switchComposerProvider(apiProviderId, "普通 API");
    const baseline = (await readAccountSettingsSyncs()).length;
    await selectConnectionModeInSettings(TEAM_PLAN_KEY);
    const toTeam = await waitForAccountSettingsSyncs(baseline + 1, "改团队后没有远端同步结果");
    expect(toTeam.at(-1)?.status).toMatch(/^(applied|already-applied)$/u);
    await browser.waitUntil(
      async () => (await readRemoteSelectionKind(container)) === "team-coding-plan",
      { timeout: SYNC_TIMEOUT_MS, timeoutMsg: `${CASE_MARKER}: 远端没有收到团队连接` },
    );
    // Run as dev for it to take effect on the remote server; it must be restored before the case ends.
    await chmodRemoteContainerPath(container, "a-w", REMOTE_DATA_DIR);
    let restored = false;
    try {
      await selectConnectionModeInSettings(PERSONAL_PLAN_CONNECTION_KEY);
      const failed = await waitForAccountSettingsSyncs(
        baseline + 2,
        "远端只读时改个人没有同步结果",
      );
      facts.readonlySync = failed.at(-1);
      expect(failed.at(-1)?.status).not.toMatch(/^(applied|already-applied)$/u);
    } finally {
      await chmodRemoteContainerPath(container, "u+w", REMOTE_DATA_DIR);
      restored = true;
    }
    expect(restored).toBe(true);
    expect((await readLocalAccountSettings()).selection?.kind).toBe("individual-coding-plan");
    facts.remoteSelectionBeforeFallback = await readRemoteSelectionKind(container);
    expect(facts.remoteSelectionBeforeFallback).toBe("team-coding-plan");

    await closeSettingsPage();
    const fallbackBefore = await readLocalAccountSettings();
    const fallbackSyncsBefore = (await readAccountSettingsSyncs()).length;
    durations.fallbackApiToIndividual = await switchComposerProvider(
      INDIVIDUAL_PROVIDER_ID,
      "个人套餐（远端未同步）",
    );
    const fallbackAfter = await readLocalAccountSettings();
    const fallbackSyncs = await readAccountSettingsSyncs();
    facts.fallback = {
      before: fallbackBefore,
      after: fallbackAfter,
      syncs: fallbackSyncs.slice(fallbackSyncsBefore),
      remoteSelection: await readRemoteSelectionKind(container),
    };
    // The remote and local identities are inconsistent: it must go through the original flow of saving (version increments) and re-pushing, and the remote returns to the personal plan.
    expect(fallbackAfter.selection?.kind).toBe("individual-coding-plan");
    expect(fallbackAfter.providerFamilyDomainUpdatedAt).not.toBe(
      fallbackBefore.providerFamilyDomainUpdatedAt,
    );
    expect(fallbackSyncs.length).toBeGreaterThan(fallbackSyncsBefore);
    expect(fallbackSyncs.at(-1)?.status).toMatch(/^(applied|already-applied)$/u);
    expect(await readRemoteSelectionKind(container)).toBe("individual-coding-plan");
  });
});
