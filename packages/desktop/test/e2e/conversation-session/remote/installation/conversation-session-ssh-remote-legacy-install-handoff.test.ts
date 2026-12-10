import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { RemoteWorkspaceSessionEntry } from "@spark/shared";
import { PlatformChannels } from "@spark/shared";
import {
  clearAppData,
  getE2EAppDataPaths,
  pinE2ELocale,
  readSettings,
  seedSettings,
} from "#e2e/helpers/desktop-app";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { clickRemoteHostConnect, waitForProjectRow } from "#e2e/helpers/project-sidebar";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
} from "#e2e/helpers/remote-docker-target";
import {
  clickLastEnabledSSHDialogButton,
  fillSSHPasswordSettings,
  openSSHRemoteDialog,
  readSSHRuntimeConfig,
  selectSSHRemoteDirectory,
  waitForRemoteTab,
  waitForSSHDirectoryStep,
  type SSHConnectionConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { waitForRendererAfterColdRestart } from "#e2e/helpers/ssh-remote-lifecycle";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// Real SSH verification of the 3.16.2 tickets (local Docker runner):
// - Defect A (ZCT-2113085028132474880 / ZCT-2113021923315200000): a password SSH project migrated from 3.15, with no remote
//   Source Server installed. The target the project entry hands to the wizard has no credentials, and after confirming install it reports "SSH authentication failed".
// - ZCT-2112984371086536704: cancel the first time an install is needed, and the second click on the same project shows only a stale "Connection failed",
//   with no reconnect and no install confirmation; the wizard error panel's "Install and connect" actually goes through the retry without confirmation.
// - The first-version fix for the previous item ignored all failure records when the line was not recognized: after an ordinary failure every click silently redialed, and the wizard could not open
//   (violating project navigation spec §2.2 "clicking again enters the wizard... does not automatically dial again"). LIH-03 covers this regression.
// - CR-01: a new reconnect failure without an error code was still treated as an old record. LIH-04 removes the code on a real authentication failure response, covering this gap.
// Migration shape: after the App exits, delete the project library, write the 3.15 remote workspace entry and the saved password, and clear the Source Directory
// migration version, so the current version completes the migration on cold start (same way as the legacy-remote-credential-decrypt case).
const MARKER = "E2E_SSH_LEGACY_INSTALL_HANDOFF";
const PROJECT_DIR = "legacy-install-project";
// The ordinary failure of LIH-03: the remote PAM first records every authentication attempt, then rejects authentication (not a wait point).
const AUTH_ATTEMPTS_FILE = "/tmp/forge-e2e-auth-attempts";
const AUTH_ATTEMPT_SCRIPT = "/usr/local/bin/forge-e2e-auth-attempt";
const PAM_COUNT_LINE = `auth optional pam_exec.so quiet ${AUTH_ATTEMPT_SCRIPT}`;
const PAM_DENY_LINE = "auth requisite pam_deny.so";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/ssh-remote-legacy-install-handoff",
);

interface WizardState {
  open: boolean;
  installPanel: boolean;
  errorText: string | null;
  buttons: string[];
}

type LegacyConnectHandler = (...args: unknown[]) => Promise<unknown>;
declare global {
  var __legacyTabConnectProbe:
    | { calls: number; removedCodes: string[]; restore(): void }
    | undefined;
}

/** Keeps the real SSH failure, and only at the Main return boundary simulates an old Host response without reasonCode. */
async function installLegacyConnectProbe(stripCode: boolean): Promise<void> {
  await browser.electron.execute(
    (electron, channel, stripCode) => {
      const handlers = (
        electron.ipcMain as unknown as { _invokeHandlers: Map<string, LegacyConnectHandler> }
      )._invokeHandlers;
      const original = handlers.get(channel);
      if (!original) throw new Error("ConnectRemote handler unavailable");
      const probe = {
        calls: 0,
        removedCodes: [] as string[],
        restore() {
          handlers.set(channel, original);
          delete globalThis.__legacyTabConnectProbe;
        },
      };
      handlers.set(channel, async (...args) => {
        probe.calls++;
        const result = await original(...args);
        if (!stripCode || !result || typeof result !== "object" || !("reasonCode" in result))
          return result;
        if (typeof result.reasonCode === "string") probe.removedCodes.push(result.reasonCode);
        const uncoded: { reasonCode?: unknown } = { ...result };
        delete uncoded.reasonCode;
        return uncoded;
      });
      globalThis.__legacyTabConnectProbe = probe;
    },
    PlatformChannels.ConnectRemote,
    stripCode,
  );
}

const readLegacyConnectProbe = () =>
  browser.electron.execute(() => ({
    calls: globalThis.__legacyTabConnectProbe?.calls ?? 0,
    removedCodes: globalThis.__legacyTabConnectProbe?.removedCodes ?? [],
  }));

async function readWizardState(): Promise<WizardState> {
  return browser.execute(() => {
    const dialog = document.querySelector<HTMLElement>('[data-testid="ssh-dialog"]');
    const visibleButtons = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])
      .filter((button) => button.getClientRects().length > 0)
      .map((button) => button.textContent?.trim() ?? "");
    const error = dialog?.querySelector<HTMLElement>('[data-testid="ssh-error"]');
    return {
      open: Boolean(dialog && dialog.getClientRects().length > 0),
      installPanel: Boolean(dialog?.querySelector('[data-testid="remote-install-version"]')),
      errorText: error && error.getClientRects().length > 0 ? error.innerText.trim() : null,
      buttons: visibleButtons,
    };
  });
}

async function waitForWizard(
  predicate: (state: WizardState) => boolean,
  description: string,
  timeout = 90_000,
): Promise<WizardState> {
  let last: WizardState = { open: false, installPanel: false, errorText: null, buttons: [] };
  await browser.waitUntil(
    async () => {
      last = await readWizardState();
      return predicate(last);
    },
    {
      timeout,
      interval: 300,
      timeoutMsg: `${MARKER}: ${description} 未出现；最后状态 ${JSON.stringify(last)}`,
    },
  );
  return last;
}

/** Clicks by label only inside the specified panel, avoiding mis-clicking a same-named button in the footer or another panel. */
async function clickWizardButton(scope: "install" | "error", text: string): Promise<void> {
  const clicked = await browser.execute(
    (panel, label) => {
      const dialog = document.querySelector('[data-testid="ssh-dialog"]');
      const container =
        panel === "install"
          ? dialog?.querySelector('[data-testid="remote-install-version"]')?.closest("dl")
              ?.parentElement
          : dialog?.querySelector('[data-testid="ssh-error"]');
      const button = Array.from(
        container?.querySelectorAll<HTMLButtonElement>("button") ?? [],
      ).find(
        (candidate) =>
          candidate.getClientRects().length > 0 &&
          !candidate.disabled &&
          candidate.textContent?.trim() === label,
      );
      button?.click();
      return Boolean(button);
    },
    scope,
    text,
  );
  if (!clicked) throw new Error(`${MARKER}: ${scope} 面板没有可点击的「${text}」`);
}

/** Open project tabs are recorded in lastActiveWorkspace (the WSL ticket log is exactly this field), the rest in lastWorkspaceSession. */
async function readSessionEntry(workspacePath: string) {
  const settings = await readSettings();
  const isTarget = (entry: unknown): entry is RemoteWorkspaceSessionEntry =>
    Boolean(entry) &&
    (entry as RemoteWorkspaceSessionEntry).kind === "remote" &&
    (entry as RemoteWorkspaceSessionEntry).workspacePath === workspacePath;
  return isTarget(settings.lastActiveWorkspace)
    ? settings.lastActiveWorkspace
    : settings.lastWorkspaceSession?.find(isTarget);
}

describe(`${MARKER}: 迁移的密码 SSH 项目首次安装`, () => {
  const facts: Record<string, unknown> = {};
  const { credentialsFile, homeDir } = getE2EAppDataPaths();
  const tasksIndexFile = join(homeDir, ".spark/v2/tasks-index.sqlite");
  let config: SSHConnectionConfig;
  let container: string;
  let workspacePath: string;
  let legacyIdentity: string;
  let legacyPasswordKey: string;
  let ciphertext: string | undefined;

  /** Removes the authentication rejection injected by LIH-03; a no-op when not injected. */
  async function restoreRemoteAuth(): Promise<void> {
    if (!container) return;
    await execInRemoteContainer(
      container,
      [
        "sh",
        "-c",
        `sed -i '\\|${PAM_COUNT_LINE}|d; \\|${PAM_DENY_LINE}|d' /etc/pam.d/sshd; rm -f ${AUTH_ATTEMPTS_FILE}`,
      ],
      { user: "0" },
    );
  }

  /** Number of authentication attempts recorded by the remote PAM; at least one per dial. */
  async function remoteAuthAttempts(): Promise<number> {
    const { stdout } = await execInRemoteContainer(
      container,
      ["sh", "-c", `cat ${AUTH_ATTEMPTS_FILE} 2>/dev/null | wc -l`],
      { user: "0" },
    );
    return Number(stdout.trim());
  }

  after(async () => {
    await browser.electron.execute(() => globalThis.__legacyTabConnectProbe?.restore());
    await restoreRemoteAuth().catch(() => undefined);
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "ssh-remote-legacy-install-handoff.json"),
      JSON.stringify(facts, null, 2),
    );
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  async function remoteInstallState(): Promise<string> {
    return (
      await execInRemoteContainer(container, [
        "sh",
        "-c",
        `test -e /home/${config.username}/.spark/server/bin/forge && echo installed || echo absent`,
      ])
    ).stdout.trim();
  }

  /** Lets the current version save a password once with the local key, to get a decryptable ciphertext; the password is saved only after a successful connection, so connect fully once first. */
  async function captureStoredPassword(): Promise<string> {
    await openSSHRemoteDialog(MARKER);
    await fillSSHPasswordSettings(config);
    await clickLastEnabledSSHDialogButton(MARKER);
    await waitForSSHDirectoryStep(MARKER, undefined, { allowBoundaryAcknowledgement: true });
    // Register the project on the remote, simulating project data that a 3.15 remote already has; afterwards delete only the Source Server install directory.
    await selectSSHRemoteDirectory(workspacePath, MARKER);
    await waitForRemoteTab({ caseMarker: MARKER, expectedPath: workspacePath });
    const profile = (await readSettings()).connectionProfiles?.find(
      (item) =>
        item.target.kind === "ssh" &&
        item.target.host === config.host &&
        item.target.port === config.port,
    );
    const key = profile?.target.kind === "ssh" ? profile.target.passwordCredentialKey : undefined;
    const credentials = JSON.parse(await readFile(credentialsFile, "utf-8")) as Record<
      string,
      string
    >;
    const value = key ? credentials[key] : undefined;
    if (!value) throw new Error(`${MARKER}: 没有取得已保存的密码密文`);
    return value;
  }

  /**
   * Simulates a 3.15 settings first entering 3.16: the remote goes back to not installed, delete the project library, write the old remote entry and old password, clear the migration version.
   * withRestoredTab also writes lastActiveWorkspace, restoring the old project tab after cold start (the shape of the WSL ticket).
   */
  async function seedLegacyUpgrade(label: string, withRestoredTab: boolean): Promise<string> {
    const legacyEntry = {
      kind: "remote" as const,
      workspacePath,
      workspaceIdentity: legacyIdentity,
      target: {
        kind: "ssh" as const,
        host: config.host,
        port: config.port,
        username: config.username,
        passwordCredentialKey: legacyPasswordKey,
      },
      lastOpenedAt: Date.now(),
      lastConnectionStatus: "connected" as const,
    };
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        // Stop the Source Server left by the previous run and delete only its install directory, keeping the remote project data.
        await execInRemoteContainer(
          container,
          [
            "sh",
            "-c",
            `pkill -9 -u ${config.username} -f '.spark/server' || true; rm -rf /home/${config.username}/.spark/server`,
          ],
          { user: "0" },
        );
        for (const suffix of ["", "-wal", "-shm"]) {
          await rm(`${tasksIndexFile}${suffix}`, { force: true });
        }
        const current = await readSettings();
        await seedSettings({
          sourceServerDirectoryMigrationVersion: undefined,
          sourceServers: [],
          connectionProfiles: [],
          sourceServerWorkspaceHistory: [],
          remoteStartupAutoReconnectEnabled: false,
          lastWorkspaceSession: [
            ...(current.lastWorkspaceSession ?? []).filter((entry) => entry.kind !== "remote"),
            legacyEntry,
          ],
          lastActiveWorkspace: withRestoredTab ? legacyEntry : null,
        });
        const credentials = JSON.parse(await readFile(credentialsFile, "utf-8")) as Record<
          string,
          string
        >;
        credentials[legacyPasswordKey] = ciphertext!;
        await writeFile(credentialsFile, JSON.stringify(credentials), "utf-8");
      },
    });
    await waitForRendererAfterColdRestart(MARKER);
    expect(await remoteInstallState()).toBe("absent");
    await waitForProjectRow(workspacePath, {
      timeout: 60_000,
      timeoutMsg: `${MARKER}: 迁移后侧栏没有旧远程项目`,
    });
    const migrated = (await readSettings()).connectionProfiles?.filter(
      (profile) => profile.target.kind === "ssh" && profile.target.port === config.port,
    );
    facts[`${label}.migratedProfiles`] = migrated?.map((profile) => ({
      profileId: profile.profileId,
      sourceServerId: profile.sourceServerId ?? null,
      hasPassword: profile.target.kind === "ssh" && Boolean(profile.target.passwordCredentialKey),
    }));
    // Precondition: the migrated line carries a saved password but has no sourceServerId yet, so the entry cannot find it by sourceServerId.
    expect(migrated).toHaveLength(1);
    expect(migrated![0]!.sourceServerId).toBeUndefined();
    return migrated![0]!.profileId;
  }

  /**
   * Cancel and close the wizard the first time an install is needed, then after the second connection finish the install with the error panel's "Install and connect".
   * expectFailedRecord: the restored tab reconnects in place, and by the existing contract the wait point is written as a failure record with only localized text,
   * which is exactly the input that got the second click judged as "Connection failed" in the ticket; the sidebar entry does not write this record.
   */
  async function cancelThenInstall(
    label: string,
    migratedProfileId: string,
    expectFailedRecord: boolean,
  ): Promise<void> {
    await clickRemoteHostConnect(workspacePath);
    facts[`${label}.firstAttempt`] = await waitForWizard(
      (state) => state.installPanel,
      "第一次连接的安装确认",
    );
    await clickWizardButton("install", "取消");
    // After canceling the install the wizard stops at "Canceled", and the user then closes the wizard.
    await waitForWizard((state) => !state.installPanel, "取消后的安装确认消失", 30_000);
    await browser.keys("Escape");
    await waitForWizard((state) => !state.open, "关闭向导", 30_000);
    const entryAfterCancel = await readSessionEntry(workspacePath);
    facts[`${label}.entryAfterCancel`] = entryAfterCancel;
    expect(entryAfterCancel?.lastConnectionStatus).toBe(
      expectFailedRecord ? "failed" : "connected",
    );

    // Connect to the same project a second time: it should still ask the Host again and show the install confirmation, and must not show only a stale "Connection failed".
    await clickRemoteHostConnect(workspacePath);
    const second = await waitForWizard(
      (state) => state.installPanel || Boolean(state.errorText),
      "第二次连接的向导",
    );
    facts[`${label}.secondAttempt`] = second;
    expect(second.installPanel).toBe(true);

    // Click the error panel's "Install and connect": run the install confirmation, with the migrated saved password.
    expect(second.buttons).toContain("安装并连接");
    await clickWizardButton("error", "安装并连接");
    let finalState: WizardState | undefined;
    await browser.waitUntil(
      async () => {
        finalState = await readWizardState();
        if (
          /SSH 认证失败|需要先确认安装/u.test(finalState.errorText ?? "") &&
          !finalState.installPanel
        )
          return true;
        const profile = (await readSettings()).connectionProfiles?.find(
          (item) => item.profileId === migratedProfileId,
        );
        return Boolean(profile?.sourceServerId);
      },
      {
        timeout: 8 * 60_000,
        interval: 1_000,
        timeoutMsg: `${MARKER}: ${label} 安装后设备没有上线；最后状态 ${JSON.stringify(finalState)}`,
      },
    );
    facts[`${label}.finalState`] = finalState;
    // Before the fix: confirming install used only none authentication and reported "SSH authentication failed"; or the button went through the retry without confirmation, again "Install confirmation required first".
    expect(finalState?.errorText ?? "").not.toMatch(/SSH 认证失败|需要先确认安装/u);
    expect(await remoteInstallState()).toBe("installed");
    // Connect using the migrated line (with the saved password) and recognize the Source, without creating a separate line with no credentials.
    expect(
      (await readSettings()).connectionProfiles?.filter(
        (item) => item.target.kind === "ssh" && item.target.port === config.port,
      ),
    ).toHaveLength(1);
    // Whether the original project can open depends on whether the remote has history sessions for that old workspace; a new container has none, so only record the result, no assertion.
    await browser.pause(3_000);
    facts[`${label}.projectOpenOutcome`] = await readWizardState();
    await browser.keys("Escape");
  }

  it("LIH-01 侧栏项目（无 tab）：取消安装后再次连接仍显示安装确认；“安装并连接”带迁移的已存密码完成安装并上线", async function () {
    this.timeout(15 * 60_000);
    config = readSSHRuntimeConfig(MARKER);
    container = readRemoteDockerContainer(MARKER);
    workspacePath = `/home/${config.username}/${PROJECT_DIR}`;
    legacyIdentity = `remote:ssh:${config.host}:${config.port}:${config.username}:${workspacePath}`;
    legacyPasswordKey = `remote-workspace:${legacyIdentity}:password`;
    await execInRemoteContainer(container, ["mkdir", "-p", workspacePath], {
      user: config.username,
    });
    await prepareV4ConversationE2E({ skipProvider: true });
    // The replay observed an English authentication error; this case is accepted against the Chinese button and error contract, so fix the language first and keep it across the cold start.
    await pinE2ELocale("zh-CN");
    ciphertext = await captureStoredPassword();

    const profileId = await seedLegacyUpgrade("LIH-01", false);
    await cancelThenInstall("LIH-01", profileId, false);
  });

  it("LIH-02 恢复的旧项目 tab：取消安装留下的失败记录不挡住第二次连接，仍显示安装确认并带已存密码完成安装", async function () {
    this.timeout(15 * 60_000);
    if (!ciphertext) this.skip();
    const profileId = await seedLegacyUpgrade("LIH-02", true);
    await cancelThenInstall("LIH-02", profileId, true);
  });

  for (const { label, stripCode, expectedCode } of [
    { label: "LIH-03", stripCode: false, expectedCode: "remote-authentication-failed" },
    { label: "LIH-04", stripCode: true, expectedCode: "remote-connection-unknown" },
  ]) {
    it(`${label} 恢复的旧项目 tab 普通重连失败（${stripCode ? "无码" : "带码"}）：第二次点击打开向导查看失败，不再拨号`, async function () {
      this.timeout(10 * 60_000);
      if (!ciphertext) this.skip();
      await seedLegacyUpgrade(label, true);
      await execInRemoteContainer(
        container,
        ["sh", "-c", `cat > ${AUTH_ATTEMPT_SCRIPT} && chmod 755 ${AUTH_ATTEMPT_SCRIPT}`],
        { user: "0", input: `#!/bin/sh\necho attempt >> ${AUTH_ATTEMPTS_FILE}\n` },
      );
      // Insert twice at the very front: first record the attempt, then reject; both password and keyboard-interactive authentication go through this stack.
      await execInRemoteContainer(
        container,
        [
          "sh",
          "-c",
          `rm -f ${AUTH_ATTEMPTS_FILE}; sed -i '1i ${PAM_DENY_LINE}' /etc/pam.d/sshd; sed -i '1i ${PAM_COUNT_LINE}' /etc/pam.d/sshd`,
        ],
        { user: "0" },
      );
      try {
        await installLegacyConnectProbe(stripCode);
        // First click: the reconnect meets an ordinary failure, no wizard pops up; the failure record carries the error code.
        await clickRemoteHostConnect(workspacePath);
        let entry: RemoteWorkspaceSessionEntry | undefined;
        await browser.waitUntil(
          async () => {
            entry = await readSessionEntry(workspacePath);
            return entry?.lastConnectionStatus === "failed";
          },
          {
            timeout: 90_000,
            interval: 500,
            timeoutMsg: `${MARKER}: 第一次重连没有写入失败记录；最后记录 ${JSON.stringify(entry)}`,
          },
        );
        const attemptsAfterFirst = await remoteAuthAttempts();
        const firstProbe = await readLegacyConnectProbe();
        facts[`${label}.firstAttempt`] = {
          entry,
          probe: firstProbe,
          attempts: attemptsAfterFirst,
          wizard: await readWizardState(),
        };
        expect(entry?.lastConnectionErrorCode).toBe(expectedCode);
        expect(firstProbe.calls).toBe(1);
        expect(firstProbe.removedCodes).toEqual(stripCode ? ["remote-authentication-failed"] : []);
        expect(attemptsAfterFirst).toBeGreaterThan(0);
        expect((await readWizardState()).open).toBe(false);

        // Second click: enter the wizard connection step to view the failure, without automatically dialing again (before the fix every click silently redialed).
        await clickRemoteHostConnect(workspacePath);
        const second = await waitForWizard(
          (state) => state.open && Boolean(state.errorText),
          "第二次点击的失败向导",
          30_000,
        );
        const logPanel = await $('[data-testid="remote-connection-log"]');
        await expect(logPanel).toBeDisplayed();
        const logs = await logPanel.getText();
        expect(logs).toMatch(/\[(INFO|WARN|ERROR|SUCCESS)\]/u);
        // Leave the time one dial needs, to confirm this click did not start another connection in the background.
        await browser.pause(5_000);
        const attemptsAfterSecond = await remoteAuthAttempts();
        const secondProbe = await readLegacyConnectProbe();
        facts[`${label}.secondAttempt`] = {
          wizard: second,
          logs,
          attempts: attemptsAfterSecond,
          probe: secondProbe,
        };
        expect(second.installPanel).toBe(false);
        expect(second.errorText ?? "").toMatch(/SSH 认证失败/u);
        expect(attemptsAfterSecond).toBe(attemptsAfterFirst);
        expect(secondProbe.calls).toBe(firstProbe.calls);
        await browser.keys("Escape");
      } finally {
        await browser.electron.execute(() => globalThis.__legacyTabConnectProbe?.restore());
        await restoreRemoteAuth();
      }
    });
  }
});
