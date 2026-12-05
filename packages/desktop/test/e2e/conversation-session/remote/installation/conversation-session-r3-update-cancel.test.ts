import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  parseRemoteWorkspaceIdentity,
  type SourceServerManagementSnapshot,
  type SourceServerOperationLog,
} from "@spark/shared";
import {
  TID_CONFIRM_DIALOG_CONFIRM,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import {
  clearAppData,
  clickTestIdByDom,
  readSettings,
  seedSettings,
} from "#e2e/helpers/desktop-app";
import { resolveE2ERuntimePath } from "#e2e/helpers/e2e-runtime-paths";
import {
  startRemoteAssetHttpProxy,
  type RemoteAssetHttpProxy,
} from "#e2e/helpers/remote-asset-http-proxy";
import {
  disconnectRemoteSource,
  requestRemoteProjectConnection,
} from "#e2e/helpers/remote-project-actions";
import {
  callSourceManagement,
  installSourceManagementRpc,
  readSourceManagementCall,
  restoreSourceManagementRpc,
  startSourceManagementCall,
  waitForSourceManagementRpcReady,
} from "#e2e/helpers/source-server-update-inflight";
import {
  clickLastEnabledSSHDialogButton,
  fillSSHPasswordSettings,
  openSSHRemoteDialog,
  readSSHRuntimeConfig,
  runSSHCommand,
  selectSSHRemoteDirectory,
  waitForRemoteTab,
  waitForSSHDirectoryStep,
  type SSHConnectionConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// Consistent with TEST_CDN_SPEC_MARKERS in harness/remote/remote-wdio-env.mjs: the local cache directory is isolated by that marker.
const CASE_MARKER = "E2E_R3_UPDATE_CANCEL";
const FAKE_CDN_HOST = "remote-assets.e2e.invalid";
// Go from the remote/installation scenario directory back to packages/desktop.
const DESKTOP_ROOT = resolve(import.meta.dirname, "../../../../..");
const MOCK_CDN_ROOT = join(DESKTOP_ROOT, "mock-cdn");
const PROXY_NO_PROXY = [
  "localhost",
  "127.0.0.1",
  "::1",
  ".aminer.cn",
  ".bigmodel.cn",
  ".z.ai",
  ".codegeex.cn",
  ".z.ai",
  ".zcode-ai.com",
  "js.stripe.com",
].join(",");
// A roughly 90MB archive at 1 MiB/s takes more than a minute, enough to observe the local phase and click cancel.
const SLOW_ARCHIVE_BYTES_PER_SECOND = 1024 * 1024;
// 03/04 also have to wait for the remote disconnect to be detected and then send a second update; at 256 KiB/s that is about six minutes, ensuring these steps all fall inside the local phase.
const HELD_ARCHIVE_BYTES_PER_SECOND = 256 * 1024;
// RDUX-13-LOG-01: the remote outputs one text progress line per second. About 90MB at 640 KiB/s is about 140 seconds,
// enough to accumulate more samples than the Host's 100-line window before the download ends.
const REMOTE_ARCHIVE_BYTES_PER_SECOND = 640 * 1024;
const REMOTE_PROGRESS_OVER_WINDOW_MS = 115_000;
const REMOTE_STAGE_PHASES = new Set([
  "preflight",
  "upload",
  "extract",
  "verify-archive",
  "verify",
  "restart",
  "install",
]);
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-update-cancel",
);

/** Byte size and sha256 of the current release's runtime/package.json; the byte size is 0 after corruption. */
async function readRemotePackageJson(config: SSHConnectionConfig): Promise<string> {
  const result = await runSSHCommand(
    config,
    [
      'R="$HOME/.spark/server"',
      'id=$(sed -n \'s/^[[:space:]]*"releaseId"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' "$R/current.json" | head -n 1)',
      'echo "$(wc -c < "$R/releases/$id/runtime/package.json" | tr -d " ") $(sha256sum "$R/releases/$id/runtime/package.json" | cut -d " " -f 1)"',
    ].join("; "),
  );
  return result.stdout.trim();
}

/** Same as R3A-BLD-12: after stopping the service, truncate the current release's package.json to empty, so `serve --daemon` necessarily fails. */
async function damageCurrentRelease(config: SSHConnectionConfig): Promise<void> {
  await runSSHCommand(
    config,
    [
      'R="$HOME/.spark/server"',
      '"$R/bin/zcode" stop --wait --server-root "$R" --json >/dev/null 2>&1 || true',
      'id=$(sed -n \'s/^[[:space:]]*"releaseId"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' "$R/current.json" | head -n 1)',
      ': > "$R/releases/$id/runtime/package.json"',
    ].join("; "),
    { timeoutMs: 60_000 },
  );
}

/** Stop only the remote service without changing the release: online connections close with it, and the next connection restarts it via `serve --daemon`. */
async function stopRemoteService(config: SSHConnectionConfig): Promise<void> {
  await runSSHCommand(
    config,
    [
      'R="$HOME/.spark/server"',
      '"$R/bin/zcode" stop --wait --server-root "$R" --json >/dev/null 2>&1 || true',
    ].join("; "),
    { timeoutMs: 60_000 },
  );
}

/** Polls until done holds or times out, and returns the last value read; does not throw, so the pre-fix behavior can be written into the artifact before asserting. */
async function pollFor<T>(
  read: () => T | Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await browser.pause(200);
  }
}

async function clickFailedBannerReconnect(): Promise<void> {
  const banner = $('[data-testid="remote-conversation-banner"][data-connection-state="failed"]');
  await banner.waitForDisplayed({
    timeout: 120_000,
    timeoutMsg: `${CASE_MARKER}: 会话横幅未进入连接失败`,
  });
  await browser.waitUntil(
    () =>
      browser.execute(() => {
        const button = Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            '[data-testid="remote-conversation-banner"] button',
          ),
        ).find(
          (item) => ["重新连接", "Reconnect"].includes(item.innerText.trim()) && !item.disabled,
        );
        button?.click();
        return Boolean(button);
      }),
    { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 横幅没有可用的重新连接` },
  );
}

async function startWizardReinstall(): Promise<void> {
  const reinstall = $('[data-testid="ssh-dialog"] [data-source-server-reinstall]');
  await reinstall.waitForDisplayed({
    timeout: 120_000,
    timeoutMsg: `${CASE_MARKER}: 向导失败页缺少重新安装`,
  });
  await reinstall.click();
  await $('[role="dialog"][data-confirm-intent="source-server-reinstall"]').waitForDisplayed({
    timeout: 15_000,
    timeoutMsg: `${CASE_MARKER}: 没有重新安装确认`,
  });
  await clickTestIdByDom(TID_CONFIRM_DIALOG_CONFIRM, { timeout: 15_000 });
}

async function readWizardButtons() {
  return browser.execute(() =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-testid="ssh-dialog"] button'),
    ).map((button) => ({ text: button.innerText.trim(), disabled: button.disabled })),
  );
}

/**
 * Reads the latest local download percentage from the connection log; expands the log list first if it is collapsed. In the reinstall scenario the last failure is in the startup phase and the phase track
 * stays on that failure, so download progress appears only in the log (the phase track projection is existing behavior, out of scope for this case).
 */
async function readDownloadProgress(): Promise<number | null> {
  return browser.execute(() => {
    const dialog = document.querySelector('[data-testid="ssh-dialog"]');
    if (!dialog) return null;
    const container = dialog.querySelector('[data-testid="remote-connection-log"]');
    if (!container) {
      Array.from(dialog.querySelectorAll<HTMLButtonElement>("button"))
        .find((button) => /^(连接日志|Connection log)/u.test(button.innerText.trim()))
        ?.click();
      return null;
    }
    const matches = Array.from(
      (container.textContent ?? "").matchAll(
        /\[source-server:download\] download progress: (\d+(?:\.\d+)?)%/gu,
      ),
    );
    const last = matches.at(-1);
    if (matches.length > 1) throw new Error("同一次下载在向导日志中占用了多行");
    return last ? Number(last[1]) : null;
  });
}

async function readProfileState(profileId: string) {
  const snapshot = await callSourceManagement<SourceServerManagementSnapshot>("getSnapshot");
  return snapshot.states.find((state) => state.profileId === profileId);
}

async function readOperationLogs(profileId: string): Promise<SourceServerOperationLog[]> {
  return callSourceManagement<SourceServerOperationLog[]>("getRecentOperationLogs", [profileId]);
}

async function setTheme(theme: "light" | "dark"): Promise<void> {
  await browser.execute((color) => {
    (
      window as Window & { __testActions?: { setTheme(theme: string): void } }
    ).__testActions?.setTheme(color);
  }, theme);
  await browser.executeAsync((done) =>
    requestAnimationFrame(() => requestAnimationFrame(() => done())),
  );
}

/** Screenshots in dark and light themes, for manual review of the local download progress and the available "Cancel connection"; restores the light theme afterwards. */
async function captureThemeScreenshots(name: string): Promise<void> {
  await mkdir(artifactDir, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await setTheme(theme);
    await browser.saveScreenshot(resolve(artifactDir, `${name}-${theme}.png`));
  }
  await setTheme("light");
}

const isCancelButton = (text: string) => /^(取消连接|Cancel connection)$/u.test(text);

/** Opens the remote devices in the settings page, expands the first device, and waits for the update log to appear. */
async function openDeviceUpdateLog(): Promise<void> {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "remoteDevices"));
  const toggle = $("[data-source-server-card] [data-source-server-toggle]");
  await toggle.waitForDisplayed();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await $("[data-source-server-card] [data-source-server-log]").waitForDisplayed();
}

/** Lines in the device update log that contain download progress. */
async function readDeviceDownloadRows(): Promise<string[]> {
  return browser.execute(() =>
    Array.from(
      document.querySelectorAll("[data-source-server-card] [data-source-server-log] > div"),
    )
      .map((row) => row.textContent ?? "")
      .filter((text) => text.includes("download progress:")),
  );
}

/** Plain-text progress output by the remote download script: carries the resource identifier, no structured progress. */
const isRemoteTextProgress = (entry: SourceServerOperationLog) =>
  entry.phase === "download" &&
  entry.progress === undefined &&
  entry.message.startsWith("download progress: [");

describe(`${CASE_MARKER}: 更新的本机阶段显示下载进度并可取消`, () => {
  let proxy: RemoteAssetHttpProxy | null = null;
  const cacheDir = resolveE2ERuntimePath(CASE_MARKER, "cache");
  const facts: Record<string, unknown> = { timeline: [] as string[] };
  const mark = async (label: string) => {
    (facts.timeline as string[]).push(`${new Date().toISOString()} ${label}`);
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "update-cancel.json"), JSON.stringify(facts, null, 2));
  };
  // The online device after the 01/02 reinstall completes, reused by 03/04 (same Electron session and Host RPC port).
  let context:
    | {
        config: SSHConnectionConfig;
        profileId: string;
        identity: string;
        workspacePath: string;
        versionCacheDir: string;
      }
    | undefined;
  const requireContext = () => {
    if (!context) throw new Error(`${CASE_MARKER}: 01/02 未完成，缺少已重装的在线设备`);
    return context;
  };

  /** Waits for the update to enter the local download: the snapshot is updating + updateCancelable, and the test CDN has one in-progress archive transfer. */
  const waitForLocalDownload = async (profileId: string, transfersBefore: number) => {
    let state: Awaited<ReturnType<typeof readProfileState>>;
    await browser.waitUntil(
      async () => {
        state = await readProfileState(profileId);
        const transfer = proxy!.transfers.at(-1);
        return (
          state?.state === "updating" &&
          state.updateCancelable === true &&
          proxy!.transfers.length > transfersBefore &&
          transfer !== undefined &&
          transfer.sentBytes > 0 &&
          !transfer.completed &&
          !transfer.aborted
        );
      },
      { timeout: 120_000, interval: 500, timeoutMsg: `${CASE_MARKER}: 更新没有进入本机下载` },
    );
    return state!;
  };

  after(async () => {
    try {
      facts.transfers = proxy?.transfers ?? [];
      await mkdir(artifactDir, { recursive: true });
      await browser.saveScreenshot(resolve(artifactDir, "update-cancel-final.png")).catch(() => {});
      await writeFile(resolve(artifactDir, "update-cancel.json"), JSON.stringify(facts, null, 2));
      await restoreSourceManagementRpc().catch(() => undefined);
      await clearAppData();
    } finally {
      await proxy?.close();
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it("R3-UPDATE-CANCEL-01/02 本机下载显示进度、可取消且不写远端；远端阶段不可取消，重试后重装完成", async function () {
    this.timeout(25 * 60_000);
    // A worker modifying process.env cannot affect an Electron that is already created; the three items must be injected by the runner before WDIO starts.
    expect(process.env.SPARK_DEV_REMOTE_ASSET_USE_CDN).toBe("1");
    expect(process.env.SPARK_REMOTE_ASSET_CDN_BASE_URL).toBe(`http://${FAKE_CDN_HOST}`);
    expect(process.env.SPARK_REMOTE_ASSET_CACHE_DIR).toBe(cacheDir);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    const [workspacePath] = config.workspacePaths;
    const { version } = JSON.parse(
      await readFile(resolve(DESKTOP_ROOT, "../../package.json"), "utf8"),
    ) as { version: string };
    const versionCacheDir = join(cacheDir, "source-server", version);

    proxy = await startRemoteAssetHttpProxy({
      expectedHost: FAKE_CDN_HOST,
      mockCdnRoot: MOCK_CDN_ROOT,
    });
    await rm(cacheDir, { recursive: true, force: true });
    // Bug cause: while the old App is still starting, the Host writes the in-memory settings back to the file; a proxy seeded while it is alive gets overwritten,
    // after reload the proxy is direct and the first install cannot reach the test CDN (2 of 4 local runs). The seed is written after the old process exits.
    const { proxyUrl } = proxy;
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        await seedSettings({ httpProxy: proxyUrl, httpProxyNoProxy: PROXY_NO_PROXY });
      },
    });
    await prepareV4ConversationE2E({ skipProvider: true });
    await installSourceManagementRpc();

    // First connect: the clean target installs via the test CDN (no rate limit).
    await openSSHRemoteDialog(CASE_MARKER);
    await fillSSHPasswordSettings(config);
    await clickLastEnabledSSHDialogButton(CASE_MARKER);
    expect(await waitForSSHDirectoryStep(CASE_MARKER)).toBe("directory");
    const profileId = (await readSettings()).connectionProfiles?.find(
      (profile) =>
        profile.target.kind === "ssh" &&
        profile.target.host === config.host &&
        profile.target.port === config.port,
    )?.profileId;
    if (!profileId) throw new Error(`${CASE_MARKER}: 首连后缺少线路`);
    await waitForSourceManagementRpcReady(CASE_MARKER);
    // The first install reuses the same resolver: the device log is then the install connection, and should have local download progress.
    // Must be read before opening the project: opening the project connects once more (reusing the online connection) and replaces the device log.
    const installLogs = await readOperationLogs(profileId);
    facts.installDownloadLogs = installLogs.filter((entry) => entry.phase === "download");
    expect(
      installLogs.some(
        (entry) => entry.phase === "download" && entry.message.startsWith("download progress:"),
      ),
    ).toBe(true);
    await selectSSHRemoteDirectory(workspacePath, CASE_MARKER);
    const tab = await waitForRemoteTab({ caseMarker: CASE_MARKER, expectedPath: workspacePath });
    const identity = tab.workspaceIdentity!;
    const sourceServerId = parseRemoteWorkspaceIdentity(identity)?.sourceServerId;
    if (!sourceServerId) throw new Error(`${CASE_MARKER}: 首连后缺少设备身份`);
    const installedPackage = await readRemotePackageJson(config);
    expect(installedPackage).not.toMatch(/^0 /u);
    facts.installed = { tab, profileId, installedPackage };
    await mark("installed");

    // R3-UPDATE-CANCEL-01: corrupt the release → clear the local cache and rate limit → reinstall from the wizard failure page.
    await disconnectRemoteSource(sourceServerId, CASE_MARKER, { workspaceIdentities: [identity] });
    await damageCurrentRelease(config);
    expect(await readRemotePackageJson(config)).toMatch(/^0 /u);
    await rm(cacheDir, { recursive: true, force: true });
    proxy.setArchiveBytesPerSecond(SLOW_ARCHIVE_BYTES_PER_SECOND);
    await requestRemoteProjectConnection(identity, CASE_MARKER);
    await clickFailedBannerReconnect();
    await startWizardReinstall();
    await mark("reinstall-started");

    await browser.waitUntil(async () => ((await readDownloadProgress()) ?? 0) > 0, {
      timeout: 120_000,
      interval: 500,
      timeoutMsg: `${CASE_MARKER}: 本机下载期间向导日志没有下载进度`,
    });
    const initialProgress = (await readDownloadProgress())!;
    await browser.waitUntil(async () => ((await readDownloadProgress()) ?? 0) > initialProgress, {
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 下载进度没有在原有一行中更新`,
    });
    const localState = await readProfileState(profileId);
    const localButtons = await readWizardButtons();
    const localLogs = await readOperationLogs(profileId);
    facts.localStage = { state: localState, buttons: localButtons, logs: localLogs };
    await captureThemeScreenshots("local-download");
    expect(localState).toMatchObject({ state: "updating", updateCancelable: true });
    expect(
      localLogs.some(
        (entry) => entry.phase === "download" && entry.message.startsWith("download progress:"),
      ),
    ).toBe(true);
    const cancelButtons = localButtons.filter((button) => isCancelButton(button.text));
    expect(cancelButtons.length).toBeGreaterThan(0);
    expect(cancelButtons.every((button) => !button.disabled)).toBe(true);
    expect(
      localButtons.find((button) => /^(返回配置|Back to configuration)$/u.test(button.text))
        ?.disabled,
    ).toBe(true);
    await mark("local-stage-observed");

    const canceledAt = Date.now();
    const clicked = await browser.execute(() => {
      const button = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[data-testid="ssh-dialog"] button'),
      )
        .reverse()
        .find((item) => /^(取消连接|Cancel connection)$/u.test(item.innerText.trim()));
      if (!button || button.disabled) return false;
      button.click();
      return true;
    });
    expect(clicked).toBe(true);
    // Cancel must abort the local request immediately, rather than wait for the download to finish or the network to time out.
    await browser.waitUntil(() => Promise.resolve(proxy!.transfers.at(-1)?.aborted === true), {
      timeout: 15_000,
      interval: 200,
      timeoutMsg: `${CASE_MARKER}: 取消后测试 CDN 的 archive 请求没有被中止`,
    });
    await browser.waitUntil(async () => (await readProfileState(profileId))?.state !== "updating", {
      timeout: 15_000,
      interval: 500,
      timeoutMsg: `${CASE_MARKER}: 取消后设备仍在更新中`,
    });
    facts.cancelLatencyMs = Date.now() - canceledAt;
    const canceledState = await readProfileState(profileId);
    const canceledLogs = await readOperationLogs(profileId);
    const transfer = proxy.transfers.at(-1)!;
    facts.canceled = { state: canceledState, logs: canceledLogs, transfer };
    expect(transfer.sentBytes).toBeLessThan(transfer.totalBytes);
    expect(canceledState?.updateCancelable).toBeUndefined();
    expect(canceledState?.errorCode).toBeUndefined();
    expect(canceledLogs.at(-1)).toMatchObject({ operation: "update", level: "info" });
    expect(canceledLogs.at(-1)?.message).toMatch(/cancel/iu);
    const leftovers = await readdir(versionCacheDir).catch(() => [] as string[]);
    facts.cacheAfterCancel = leftovers;
    expect(leftovers.filter((name) => name.endsWith(".tmp"))).toEqual([]);
    // The local phase wrote nothing to the remote: the release is still corrupt.
    expect(await readRemotePackageJson(config)).toMatch(/^0 /u);
    await browser.waitUntil(
      async () =>
        (await readWizardButtons()).some(
          (button) => /^(重试|Retry)$/u.test(button.text) && !button.disabled,
        ),
      { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 取消后向导没有进入可重试的已取消状态` },
    );
    await mark("canceled");

    // R3-UPDATE-CANCEL-02: remove the rate limit, retry, and reinstall again; the remote phase cannot be canceled.
    proxy.setArchiveBytesPerSecond(null);
    await browser.execute(() => {
      Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="ssh-dialog"] button'))
        .find((item) => /^(重试|Retry)$/u.test(item.innerText.trim()) && !item.disabled)
        ?.click();
    });
    await startWizardReinstall();
    let remoteStage: Record<string, unknown> | undefined;
    await browser.waitUntil(
      async () => {
        const [logs, state] = await Promise.all([
          readOperationLogs(profileId),
          readProfileState(profileId),
        ]);
        const phase = logs.at(-1)?.phase;
        if (state?.state !== "updating" || !phase || !REMOTE_STAGE_PHASES.has(phase)) return false;
        remoteStage = { phase, state, buttons: await readWizardButtons() };
        return true;
      },
      {
        timeout: 180_000,
        interval: 200,
        timeoutMsg: `${CASE_MARKER}: 没有观察到更新进入远端阶段`,
      },
    );
    facts.remoteStage = remoteStage;
    expect((remoteStage!.state as { updateCancelable?: boolean }).updateCancelable).toBeUndefined();
    const remoteButtons = remoteStage!.buttons as Array<{ text: string; disabled: boolean }>;
    expect(remoteButtons.filter((button) => isCancelButton(button.text)).length).toBeGreaterThan(0);
    expect(
      remoteButtons.filter((button) => isCancelButton(button.text)).every((b) => b.disabled),
    ).toBe(true);
    await mark("remote-stage-observed");

    const reconnected = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: identity,
      expectedPath: workspacePath,
      timeoutMs: 5 * 60_000,
    });
    expect(reconnected.remoteSessionId).toBeTruthy();
    expect(await readRemotePackageJson(config)).toBe(installedPackage);
    facts.reconnected = reconnected;
    await mark("reinstalled");
    context = { config, profileId, identity, workspacePath, versionCacheDir };
  });

  // CR-02: during the local download of an online device's update, the old online connection closes (the expected disconnect of the update, only connection invalidation). Before the fix the invalidation projection
  // dropped updateCancelable when rewriting updating, though the Host could still cancel; after the fix that field is derived only from the update flight.
  it("R3-UPDATE-CANCEL-03 在线设备本机下载期间旧连接关闭，快照仍可取消；取消立即中止并恢复在线", async function () {
    this.timeout(10 * 60_000);
    const { config, profileId, identity, workspacePath, versionCacheDir } = requireContext();
    expect((await readProfileState(profileId))?.state).toBe("online");
    await rm(cacheDir, { recursive: true, force: true });
    proxy!.setArchiveBytesPerSecond(HELD_ARCHIVE_BYTES_PER_SECOND);
    const transfersBefore = proxy!.transfers.length;
    // Simulates the device card "Update": starts an update on the online device via Host RPC, not through the wizard.
    const updateKey = await startSourceManagementCall("updateSource", [{ profileId }]);
    const downloading = await waitForLocalDownload(profileId, transfersBefore);
    const transfer = proxy!.transfers.at(-1)!;
    await mark("03-local-download");

    // Stop the remote service so the online connection closes; the Host treats it as the expected disconnect of the update, invalidates the connection, and rewrites updating.
    await stopRemoteService(config);
    const afterClose = await pollFor(
      () => readProfileState(profileId),
      (state) => (state?.updatedAt ?? 0) > (downloading?.updatedAt ?? 0),
      60_000,
    );
    facts.closeDuringDownload03 = { downloading, afterClose, transfer: { ...transfer } };
    await mark("03-closed-during-download");

    // Cancel first and wait for settlement, then assert: before the fix the snapshot dropped the field but the Host could still cancel; 04 needs a device restored online.
    const canceledAt = Date.now();
    const cancel = await callSourceManagement<{ canceled: boolean }>("cancelSourceUpdate", [
      profileId,
    ]);
    const aborted = await pollFor(() => transfer.aborted, Boolean, 15_000);
    const abortLatencyMs = Date.now() - canceledAt;
    const update = await pollFor(() => readSourceManagementCall(updateKey), Boolean, 30_000);
    const recovered = await pollFor(
      () => readProfileState(profileId),
      (state) => state?.state === "online",
      120_000,
    );
    const leftovers = await readdir(versionCacheDir).catch(() => [] as string[]);
    facts.canceled03 = {
      cancel,
      abortLatencyMs,
      transfer: { ...transfer },
      update,
      recovered,
      leftovers,
    };
    await mark("03-canceled");

    expect(afterClose?.updatedAt).toBeGreaterThan(downloading?.updatedAt ?? 0);
    expect(afterClose).toMatchObject({ state: "updating", updateCancelable: true });
    expect(cancel.canceled).toBe(true);
    expect(aborted).toBe(true);
    expect(transfer.sentBytes).toBeLessThan(transfer.totalBytes);
    expect(update).toMatchObject({ ok: false, code: "remote-connection-canceled" });
    expect(leftovers.filter((name) => name.endsWith(".tmp"))).toEqual([]);
    // Cancel is not disconnect: the restore intent remains, the Host restarts the remote service to restore online, and the original project reconnects.
    expect(recovered).toMatchObject({ state: "online" });
    expect(recovered?.updateCancelable).toBeUndefined();
    expect(recovered?.errorCode).toBeUndefined();
    const reconnected = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: identity,
      expectedPath: workspacePath,
      timeoutMs: 3 * 60_000,
    });
    expect(reconnected.remoteSessionId).toBeTruthy();
    await mark("03-recovered");
  });

  // CR-01: two consecutive updates on the same line. Before the fix the Host allowed them to coexist, and the later one recorded the updating written by the earlier one as the pre-update state,
  // so after cancel it could stay at "Updating" forever; after the fix the second is rejected before the write operation log, and an update is possible again only after the earlier one settles.
  it("R3-UPDATE-CANCEL-04 同一线路已有更新时第二次更新被拒绝；取消后恢复在线，之后可再次更新", async function () {
    this.timeout(10 * 60_000);
    const { profileId, versionCacheDir } = requireContext();
    expect((await readProfileState(profileId))?.state).toBe("online");
    await rm(cacheDir, { recursive: true, force: true });
    proxy!.setArchiveBytesPerSecond(HELD_ARCHIVE_BYTES_PER_SECOND);
    const transfersBefore = proxy!.transfers.length;
    const firstKey = await startSourceManagementCall("updateSource", [{ profileId }]);
    await waitForLocalDownload(profileId, transfersBefore);
    // Simulates two entries each sending one before the updating snapshot arrives: bypass the UI button disabling and send one more directly via Host RPC.
    const secondKey = await startSourceManagementCall("updateSource", [{ profileId }]);
    const second = await pollFor(() => readSourceManagementCall(secondKey), Boolean, 15_000);
    facts.second04 = second ?? "pending after 15s";
    await mark("04-second-update-sent");

    const cancel = await callSourceManagement<{ canceled: boolean }>("cancelSourceUpdate", [
      profileId,
    ]);
    const first = await pollFor(() => readSourceManagementCall(firstKey), Boolean, 30_000);
    const secondSettled =
      second ?? (await pollFor(() => readSourceManagementCall(secondKey), Boolean, 30_000));
    // After both requests have settled, the device must not stay at "Updating".
    const settled = await pollFor(
      () => readProfileState(profileId),
      (state) => state?.state !== "updating",
      20_000,
    );
    // The proxy side marks aborted only when the socket closes; wait for it to settle before taking the snapshot.
    await pollFor(
      () => proxy!.transfers.slice(transfersBefore).every((item) => item.aborted),
      Boolean,
      15_000,
    );
    const transfers = proxy!.transfers.slice(transfersBefore).map((item) => ({ ...item }));
    const logs = await readOperationLogs(profileId);
    facts.settled04 = {
      cancel,
      first,
      second: secondSettled,
      settled,
      transfers,
      lastLog: logs.at(-1),
    };
    await mark("04-settled");

    expect(second).toMatchObject({ ok: false, code: "source-server-operation-in-progress" });
    expect(cancel.canceled).toBe(true);
    expect(first).toMatchObject({ ok: false, code: "remote-connection-canceled" });
    expect(settled).toMatchObject({ state: "online" });
    expect(settled?.updateCancelable).toBeUndefined();
    expect(settled?.errorCode).toBeUndefined();
    // The rejected update has no download and does not replace the device operation log.
    expect(transfers.length).toBe(1);
    expect(transfers.every((item) => item.aborted)).toBe(true);
    expect(logs.at(-1)).toMatchObject({ operation: "update", level: "info" });

    // After the earlier one settles the same line can be updated again: the mutual exclusion lasts only until the earlier one ends.
    const retryBefore = proxy!.transfers.length;
    const thirdKey = await startSourceManagementCall("updateSource", [{ profileId }]);
    await waitForLocalDownload(profileId, retryBefore);
    const thirdCancel = await callSourceManagement<{ canceled: boolean }>("cancelSourceUpdate", [
      profileId,
    ]);
    const third = await pollFor(() => readSourceManagementCall(thirdKey), Boolean, 30_000);
    const final = await pollFor(
      () => readProfileState(profileId),
      (state) => state?.state === "online",
      30_000,
    );
    const leftovers = await readdir(versionCacheDir).catch(() => [] as string[]);
    facts.third04 = { thirdCancel, third, final, leftovers };
    await mark("04-third-update-canceled");
    expect(thirdCancel.canceled).toBe(true);
    expect(third).toMatchObject({ ok: false, code: "remote-connection-canceled" });
    expect(final).toMatchObject({ state: "online" });
    expect(leftovers.filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  // RDUX-13-LOG-01: the remote download is done by wget inside the container, and the progress is plain text lines output each second by the remote script (no progress field).
  // Before the fix the Host merged only progress that carried progress, so such lines were appended one by one into the 100-line window: the device page got flooded, and after a download longer than about 100 seconds
  // the start log of the same update was also pushed out. After the fix the Host keeps only the latest line per transfer key on write.
  it("RDUX-13-LOG-01 远端下载的纯文本进度在 Host 日志与设备页只占一行，开始日志保留", async function () {
    this.timeout(12 * 60_000);
    const { config, profileId } = requireContext();
    expect((await readProfileState(profileId))?.state).toBe("online");
    const profile = (await readSettings()).connectionProfiles?.find(
      (item) => item.profileId === profileId,
    );
    if (profile?.target.kind !== "ssh") throw new Error(`${CASE_MARKER}: 缺少 SSH 线路`);
    const {
      passwordCredentialKey: _passwordKey,
      privateKeyPassphraseCredentialKey: _passphraseKey,
      ...target
    } = profile.target;
    const saveTarget = (next: typeof target) =>
      callSourceManagement("updateProfile", [
        {
          profileId,
          // Consistent with the default name in the edit line dialog; does not change the line name.
          profileDisplayName: profile.displayName ?? profile.transport,
          sshAuthMethod: "password",
          target: { ...next, password: config.password },
        },
      ]);
    // The container reaches the test CDN proxy on the host loopback via host.docker.internal; the remote wget reads ~/.wgetrc to use the proxy.
    const containerProxyUrl = `http://host.docker.internal:${new URL(proxy!.proxyUrl).port}/`;
    await runSSHCommand(
      config,
      `printf 'use_proxy = on\\nhttp_proxy = %s\\n' '${containerProxyUrl}' > "$HOME/.wgetrc"`,
    );
    proxy!.setArchiveBytesPerSecond(REMOTE_ARCHIVE_BYTES_PER_SECOND);
    await saveTarget({ ...target, assetInstallMode: "remote-download" });
    try {
      const transfersBefore = proxy!.transfers.length;
      const updateKey = await startSourceManagementCall("updateSource", [{ profileId }]);
      const first = await pollFor(
        () => readOperationLogs(profileId),
        (logs) => logs.some(isRemoteTextProgress),
        180_000,
      );
      const firstSampleAt = Date.now();
      const firstSample = first.find(isRemoteTextProgress)?.message;
      facts.remoteFirst = first;
      await mark("log-01-remote-progress");
      expect(firstSample).toBeTruthy();

      // After the second sample arrives the Host still has only one line; before the fix there were already two lines at this point.
      const second = await pollFor(
        () => readOperationLogs(profileId),
        (logs) => {
          const rows = logs.filter(isRemoteTextProgress);
          return rows.length > 1 || rows[0]?.message !== firstSample;
        },
        30_000,
      );
      facts.remoteSecond = second;
      // The text progress comes from the remote download via the test CDN, not the local download; the proxy registers the transfer only after reading the whole archive, so waiting is needed.
      const remoteTransfer = await pollFor(
        () => proxy!.transfers.length > transfersBefore,
        Boolean,
        30_000,
      );
      expect(remoteTransfer).toBe(true);
      expect(second.filter(isRemoteTextProgress)).toHaveLength(1);
      expect(second.find(isRemoteTextProgress)?.message).not.toBe(firstSample);

      // The device page shows the Host query result directly: after the progress refresh there is still only one line.
      await openDeviceUpdateLog();
      await browser.waitUntil(async () => (await readDeviceDownloadRows()).length > 0, {
        timeout: 15_000,
        timeoutMsg: `${CASE_MARKER}: 设备更新日志未显示远端下载进度`,
      });
      const initialRows = (await readDeviceDownloadRows()).join("\n");
      await browser.waitUntil(
        async () => (await readDeviceDownloadRows()).join("\n") !== initialRows,
        { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 设备更新日志的远端下载进度未刷新` },
      );
      const deviceRows = await readDeviceDownloadRows();
      facts.remoteDeviceRows = deviceRows;
      expect(deviceRows).toHaveLength(1);
      await captureThemeScreenshots("device-remote-download-single-line");

      // When the sample count exceeds the Host's 100-line window and the download has not finished, the start log of the same update is still there.
      await browser.pause(Math.max(0, firstSampleAt + REMOTE_PROGRESS_OVER_WINDOW_MS - Date.now()));
      const late = await readOperationLogs(profileId);
      facts.remoteLate = late;
      await mark("log-01-remote-progress-over-window");
      const lateRows = late.filter(isRemoteTextProgress);
      expect(lateRows).toHaveLength(1);
      expect(Number(/ (\d+(?:\.\d+)?)%/u.exec(lateRows[0]!.message)?.[1])).toBeLessThan(100);
      expect(late[0]).toMatchObject({ operation: "update", message: "Checking the remote device" });

      // The remote phase cannot be canceled: wait for the update to finish, and afterwards there is still only one progress line.
      const update = await pollFor(() => readSourceManagementCall(updateKey), Boolean, 5 * 60_000);
      const online = await pollFor(
        () => readProfileState(profileId),
        (state) => state?.state === "online",
        120_000,
      );
      const finalLogs = await readOperationLogs(profileId);
      facts.remoteFinal = { update, online, logs: finalLogs };
      await mark("log-01-remote-update-completed");
      expect(update).toMatchObject({ ok: true });
      expect(online).toMatchObject({ state: "online" });
      expect(finalLogs.filter(isRemoteTextProgress)).toHaveLength(1);
      expect(finalLogs[0]).toMatchObject({ message: "Checking the remote device" });
      expect(finalLogs.at(-1)).toMatchObject({ phase: "ready" });
    } finally {
      proxy!.setArchiveBytesPerSecond(null);
      await runSSHCommand(config, 'rm -f "$HOME/.wgetrc"').catch(() => undefined);
      await saveTarget(target).catch(() => undefined);
    }
  });
});
