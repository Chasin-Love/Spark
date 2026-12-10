import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseRemoteWorkspaceIdentity, type SourceServerManagementSnapshot } from "@spark/shared";
import { clearAppData, readSettings, waitForDefaultWorkspaceReady } from "#e2e/helpers/desktop-app";
import {
  disconnectRemoteSource,
  openRemoteDevicesSettings,
  requestRemoteProjectConnection,
} from "#e2e/helpers/remote-project-actions";
import {
  execInRemoteContainer,
  readRemoteDockerContainer,
} from "#e2e/helpers/remote-docker-target";
import { prepareSourceServerUpdateArchive } from "#e2e/helpers/source-server-update-fixture";
import {
  callSourceManagement,
  connectDuringNextSourceUpdate,
  holdConfirmIdentityChange,
  installSourceManagementRpc,
  readHeldConfirmIdentityChangeCount,
  readSourceManagementCall,
  readUpdateInflightEvidence,
  releaseConfirmIdentityChange,
  restoreSourceManagementRpc,
  restoreUpdateInflightProbe,
  startSourceManagementCall,
  waitForSourceManagementRpcReady,
} from "#e2e/helpers/source-server-update-inflight";
import {
  connectSSHWorkspace,
  readSSHRuntimeConfig,
  waitForRemoteTab,
} from "#e2e/helpers/ssh-remote-p0";

const CASE_MARKER = "E2E_R3_UPDATE_INFLIGHT";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-update-inflight",
);

async function readRemoteCurrentSha(container: string): Promise<string> {
  const { stdout } = await execInRemoteContainer(container, [
    "sh",
    "-c",
    'cat "$HOME/.spark/server/current.json"',
  ]);
  return /"archiveSha256":\s*"([0-9a-f]{64})"/u.exec(stdout)?.[1] ?? "";
}

async function readRemoteCurrentShaOrNull(container: string): Promise<string | null> {
  // The moment the remote install switches current.json an intermediate state may be read; treat it as "not finished yet" in polling.
  return readRemoteCurrentSha(container).catch(() => null);
}

async function readWizardButtons() {
  return browser.execute(() =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-testid="ssh-dialog"] button'),
    ).map((button) => ({ text: button.innerText.trim(), disabled: button.disabled })),
  );
}

/** Expands the target device row in the settings page and returns the text of its background connection card; returns null when there is no card. */
async function readDeviceBackgroundCard(sourceServerId: string): Promise<string | null> {
  return browser.execute((id) => {
    const row = document.querySelector(`[data-source-server-card="${id}"]`);
    row?.querySelector<HTMLElement>('[data-source-server-toggle][aria-expanded="false"]')?.click();
    return (
      row?.querySelector<HTMLElement>('[data-testid="remote-connection-minimized"]')?.innerText ??
      null
    );
  }, sourceServerId);
}

/** Text of the background connection card anywhere on the page; should be empty after the revoke intent is closed. */
async function readAllBackgroundCards(): Promise<string[]> {
  return browser.execute(() =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="remote-connection-minimized"]'),
    ).map((card) => card.innerText),
  );
}

/** Full wizard text (including the sr-only subtitle), used to judge whether the wait point is described as a connection failure. */
async function readDialogText(): Promise<string> {
  return browser.execute(
    () => document.querySelector('[data-testid="ssh-dialog"]')?.textContent ?? "",
  );
}

/** The connection screen collapses the title area to sr-only, and the subtitle is still the dialog's aria description; read it via aria-describedby. */
async function readDialogDescription(): Promise<string | null> {
  return browser.execute(() => {
    const dialog = document.querySelector('[data-testid="ssh-dialog"]')?.closest('[role="dialog"]');
    const id = dialog?.getAttribute("aria-describedby");
    return id ? (document.getElementById(id)?.textContent ?? null) : null;
  });
}

async function clickEnabledDialogButton(pattern: RegExp): Promise<boolean> {
  return browser.execute(
    (source, flags) => {
      const matcher = new RegExp(source, flags);
      const button = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[data-testid="ssh-dialog"] button'),
      ).find((item) => matcher.test(item.innerText.trim()) && !item.disabled);
      button?.click();
      return Boolean(button);
    },
    pattern.source,
    pattern.flags,
  );
}

async function readStates(): Promise<SourceServerManagementSnapshot["states"]> {
  return (await callSourceManagement<SourceServerManagementSnapshot>("getSnapshot")).states;
}

/** The project menu "Connect" occasionally has one click with no RPC (recorded in R3-UPDATE-INFLIGHT-01); click once more when no wizard appears within 20 seconds. */
async function openProjectConnectionWizard(identity: string): Promise<number> {
  let clicks = 1;
  let lastClickAt = Date.now();
  await requestRemoteProjectConnection(identity, CASE_MARKER);
  await browser.waitUntil(
    async () => {
      if (await $('[data-testid="ssh-dialog"]').isExisting()) return true;
      if (Date.now() - lastClickAt > 20_000) {
        clicks += 1;
        await requestRemoteProjectConnection(identity, CASE_MARKER);
        lastClickAt = Date.now();
      }
      return false;
    },
    { timeout: 120_000, interval: 500, timeoutMsg: `${CASE_MARKER}: 原项目连接没有打开向导` },
  );
  return clicks;
}

interface InflightContext {
  container: string;
  identity: string;
  sourceServerId: string;
  profileId: string;
  workspacePath: string;
  remoteSessionId: string;
}

describe(`${CASE_MARKER}: 更新进行中的连接不覆盖更新，向导保留原意图`, () => {
  const facts: Record<string, unknown> = { timeline: [] as string[] };
  let context: InflightContext | undefined;
  const requireContext = () => {
    if (!context) throw new Error(`${CASE_MARKER}: 前一个用例没有完成，缺少设备与项目上下文`);
    return context;
  };
  const mark = async (label: string) => {
    (facts.timeline as string[]).push(`${new Date().toISOString()} ${label}`);
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "update-inflight.json"), JSON.stringify(facts, null, 2));
  };

  after(async () => {
    facts.finalEvidence = await readUpdateInflightEvidence().catch(() => null);
    await restoreSourceManagementRpc().catch(() => undefined);
    await restoreUpdateInflightProbe().catch(() => undefined);
    await mkdir(artifactDir, { recursive: true });
    await browser.saveScreenshot(resolve(artifactDir, "update-inflight-final.png")).catch(() => {});
    await writeFile(resolve(artifactDir, "update-inflight.json"), JSON.stringify(facts, null, 2));
    await clearAppData();
  });

  it("R3-UPDATE-INFLIGHT-01/02 更新中另一入口连接被拒；返回配置禁用，关闭等同收起，更新后继续原项目", async function () {
    this.timeout(20 * 60_000);
    await waitForDefaultWorkspaceReady(30_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    const container = readRemoteDockerContainer(CASE_MARKER);
    const [workspacePath] = config.workspacePaths;
    const tab = await connectSSHWorkspace({ caseMarker: CASE_MARKER, config, workspacePath });
    const identity = tab.workspaceIdentity;
    const sourceServerId = identity
      ? parseRemoteWorkspaceIdentity(identity)?.sourceServerId
      : undefined;
    const profileId = (await readSettings()).connectionProfiles?.find(
      (profile) => profile.sourceServerId === sourceServerId,
    )?.profileId;
    if (!identity || !sourceServerId || !profileId)
      throw new Error(`${CASE_MARKER}: 首连后缺少 Source 身份或线路`);
    const shaBefore = await readRemoteCurrentSha(container);
    // Same version with a different SHA: the dev-mode content-addressed decision requires an update, and goes through the same wizard auto-update chain as production version incompatibility.
    const repack = await prepareSourceServerUpdateArchive(shaBefore, CASE_MARKER);
    expect(repack.newSha).not.toBe(shaBefore);
    facts.before = { tab, profileId, sha: shaBefore, repack };

    await disconnectRemoteSource(sourceServerId, CASE_MARKER, { workspaceIdentities: [identity] });
    await connectDuringNextSourceUpdate({
      sourceServerId,
      profileId,
      target: {
        kind: "ssh",
        host: config.host,
        port: config.port,
        username: config.username,
        password: config.password,
        assetInstallMode: "local-download-upload",
      },
    });
    await requestRemoteProjectConnection(identity, CASE_MARKER);
    // The second real run observed: after clicking the project menu "Connect", there was no RPC at all (cause not found, unrelated to this case).
    // When the wizard does not open within 20 seconds, click once more as a user would, and record the count, without counting it as a pass condition for this case.
    let projectConnectClicks = 1;
    let lastProjectConnectAt = Date.now();
    await browser.waitUntil(
      async () => {
        if ((await readUpdateInflightEvidence()).updatingSeen) return true;
        if (
          Date.now() - lastProjectConnectAt > 20_000 &&
          !(await $('[data-testid="ssh-dialog"]').isExisting())
        ) {
          projectConnectClicks += 1;
          await requestRemoteProjectConnection(identity, CASE_MARKER);
          lastProjectConnectAt = Date.now();
        }
        return false;
      },
      {
        timeout: 180_000,
        interval: 200,
        timeoutMsg: `${CASE_MARKER}: 原项目连接没有触发向导自动更新`,
      },
    );
    facts.projectConnectClicks = projectConnectClicks;
    await mark("update-started");

    // R3-UPDATE-INFLIGHT-02: with an update in flight, going back returns config unavailable, and close only collapses.
    const buttonsDuringUpdate = await readWizardButtons();
    facts.buttonsDuringUpdate = buttonsDuringUpdate;
    const back = buttonsDuringUpdate.find((button) =>
      /^(返回配置|Back to configuration)$/u.test(button.text),
    );
    expect(back).toBeDefined();
    expect(back?.disabled).toBe(true);
    const closed = await browser.execute(() => {
      const button = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[data-testid="ssh-dialog"] button'),
      ).find((item) => /^(关闭|Close)$/u.test(item.innerText.trim()) && !item.disabled);
      button?.click();
      return Boolean(button);
    });
    expect(closed).toBe(true);
    await $('[data-testid="ssh-dialog"]').waitForExist({
      reverse: true,
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 更新中关闭后对话框仍在`,
    });
    // The background card shows only in the device row of the settings page; its existence means the flow was collapsed rather than closed and revoked.
    await openRemoteDevicesSettings();
    await browser.waitUntil(() => readDeviceBackgroundCard(sourceServerId).then(Boolean), {
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 更新中关闭没有收起为后台连接`,
    });
    facts.backgroundCardDuringUpdate = await readDeviceBackgroundCard(sourceServerId);
    // A card for an update in progress shows as in progress, and must not reuse the "needs upgrade" error that triggered the update to show a connection failure.
    expect(facts.backgroundCardDuringUpdate).toMatch(/正在连接|Connecting/u);
    expect(facts.backgroundCardDuringUpdate).not.toMatch(/失败|failed/iu);
    await mark("closed-as-minimized");

    // R3-UPDATE-INFLIGHT-01: the concurrent connection is rejected, the update log is not replaced, and the update has not finished at this point.
    await browser.waitUntil(
      async () => Boolean((await readUpdateInflightEvidence()).operationLogs),
      {
        timeout: 60_000,
        timeoutMsg: `${CASE_MARKER}: 并发连接没有返回或日志读取没有完成`,
      },
    );
    const duringUpdate = await readUpdateInflightEvidence();
    facts.duringUpdate = {
      connectResult: duringUpdate.connectResult,
      operationLogs: duringUpdate.operationLogs,
    };
    expect(duringUpdate.connectResult).toMatchObject({
      success: false,
      reasonCode: "source-server-update-in-progress",
    });
    expect(duringUpdate.operationLogs?.length).toBeGreaterThan(0);
    expect(duringUpdate.operationLogs?.every((entry) => entry.operation === "update")).toBe(true);
    expect(duringUpdate.operationLogs?.some((entry) => entry.phase === "ready")).toBe(false);
    await mark("concurrent-connect-rejected");

    await browser.waitUntil(
      async () => (await readRemoteCurrentShaOrNull(container)) === repack.newSha,
      {
        timeout: 600_000,
        interval: 2000,
        timeoutMsg: `${CASE_MARKER}: 更新没有切换到新 release`,
      },
    );
    await mark("sha-switched");

    // Collapsing keeps the original intent: the post-update connection completes in the background, and the original project opens when the user continues.
    await browser.waitUntil(
      async () => {
        const text = await readDeviceBackgroundCard(sourceServerId);
        if (!text || !/(连接已完成|Connection complete)/u.test(text)) return false;
        return browser.execute((id) => {
          const card = document.querySelector<HTMLButtonElement>(
            `[data-source-server-card="${id}"] [data-testid="remote-connection-minimized"]`,
          );
          card?.click();
          return Boolean(card);
        }, sourceServerId);
      },
      { timeout: 240_000, interval: 1000, timeoutMsg: `${CASE_MARKER}: 更新后没有后台完成提示` },
    );
    const reconnected = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: identity,
      expectedPath: workspacePath,
      requireActive: false,
      timeoutMs: 180_000,
    });
    expect(reconnected.remoteSessionId).toBeTruthy();
    expect(reconnected.remoteSessionId).not.toBe(tab.remoteSessionId);
    facts.reconnected = reconnected;

    const finalEvidence = await readUpdateInflightEvidence();
    const states = finalEvidence.states.filter((state) => state.profileId === profileId);
    facts.states = states;
    const firstUpdating = states.findIndex((state) => state.state === "updating");
    expect(firstUpdating).toBeGreaterThanOrEqual(0);
    expect(states.slice(firstUpdating).some((state) => state.state === "needs-upgrade")).toBe(
      false,
    );
    await mark("original-intent-continued");
    context = {
      container,
      identity,
      sourceServerId,
      profileId,
      workspacePath,
      remoteSessionId: reconnected.remoteSessionId!,
    };
  });

  it("R3-UPDATE-INFLIGHT-03 其他入口发起的更新进行中，原项目连接显示等待点，收起后卡片不显示失败", async function () {
    this.timeout(20 * 60_000);
    const current = requireContext();
    const { container, identity, sourceServerId, profileId, workspacePath } = current;
    const shaBefore = await readRemoteCurrentSha(container);
    const repack = await prepareSourceServerUpdateArchive(shaBefore, `${CASE_MARKER}_03`);
    expect(repack.newSha).not.toBe(shaBefore);
    await installSourceManagementRpc();
    await disconnectRemoteSource(sourceServerId, CASE_MARKER, { workspaceIdentities: [identity] });
    await waitForSourceManagementRpcReady(CASE_MARKER);

    // Simulates an update started from the settings page "Update", the update prompt, or another window: it is not owned by the wizard, and the wizard can only wait for it to finish.
    const updateKey = await startSourceManagementCall("updateSource", [{ profileId }]);
    await browser.waitUntil(
      async () =>
        (await readStates()).some(
          (state) => state.profileId === profileId && state.state === "updating",
        ),
      { timeout: 60_000, interval: 500, timeoutMsg: `${CASE_MARKER}: 向导以外的更新没有开始` },
    );
    await mark("03-update-started");

    facts.projectConnectClicks03 = await openProjectConnectionWizard(identity);
    await browser.waitUntil(
      async () =>
        /远程设备正在更新远端服务|The remote device is updating its remote service/u.test(
          await readDialogText(),
        ),
      { timeout: 60_000, timeoutMsg: `${CASE_MARKER}: 向导没有显示“远端服务正在更新”等待点` },
    );
    facts.waitingDialog03 = await readDialogText();
    const waitingDescription = await readDialogDescription();
    facts.waitingDescription03 = waitingDescription;
    const waitingButtons = await readWizardButtons();
    facts.waitingButtons03 = waitingButtons;
    expect(
      waitingButtons.some((button) => /^(重试|Retry)$/u.test(button.text) && !button.disabled),
    ).toBe(true);

    expect(await clickEnabledDialogButton(/^(在后台继续|Continue in background)$/u)).toBe(true);
    await $('[data-testid="ssh-dialog"]').waitForExist({
      reverse: true,
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 等待点收起后对话框仍在`,
    });
    await openRemoteDevicesSettings();
    await browser.waitUntil(() => readDeviceBackgroundCard(sourceServerId).then(Boolean), {
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 等待点收起后没有后台卡片`,
    });
    const waitingCard = await readDeviceBackgroundCard(sourceServerId);
    facts.backgroundCard03 = waitingCard;
    await mark("03-minimized-waiting");
    // The wait point is not a connection failure: the subtitle shows "Updating the remote service", consistent with the connection screen, and the collapsed card does not show failure either.
    // Record both phenomena into the artifact before asserting, so the pre-fix evidence is not lost because the first one fails.
    expect(waitingDescription).toMatch(/^(正在更新远端服务|Updating the remote server)$/u);
    expect(waitingCard).not.toMatch(/失败|failed/iu);
    expect(waitingCard).toMatch(/等待确认或补充信息|Waiting for confirmation or information/u);

    await browser.waitUntil(async () => Boolean(await readSourceManagementCall(updateKey)), {
      timeout: 600_000,
      interval: 2000,
      timeoutMsg: `${CASE_MARKER}: 向导以外的更新没有完成`,
    });
    const updateResult = await readSourceManagementCall(updateKey);
    facts.update03 = updateResult?.ok ? "ok" : updateResult;
    expect(updateResult?.ok).toBe(true);
    expect(await readRemoteCurrentSha(container)).toBe(repack.newSha);
    await mark("03-update-finished");

    // After the update completes the user restores the card and retries, and the original project intent is still completed by this wizard.
    const resumed = await browser.execute((id) => {
      const card = document.querySelector<HTMLButtonElement>(
        `[data-source-server-card="${id}"] [data-testid="remote-connection-minimized"]`,
      );
      card?.click();
      return Boolean(card);
    }, sourceServerId);
    expect(resumed).toBe(true);
    await browser.waitUntil(() => clickEnabledDialogButton(/^(重试|Retry)$/u), {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 恢复后的向导没有可用的重试`,
    });
    const reconnected = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: identity,
      expectedPath: workspacePath,
      requireActive: false,
      timeoutMs: 180_000,
    });
    expect(reconnected.remoteSessionId).toBeTruthy();
    expect(reconnected.remoteSessionId).not.toBe(current.remoteSessionId);
    current.remoteSessionId = reconnected.remoteSessionId!;
    await mark("03-original-intent-continued");
  });

  it("R3-UPDATE-INFLIGHT-04 确认设备身份进行中关闭向导仍撤销意图，不收起", async function () {
    this.timeout(10 * 60_000);
    const { container, identity, sourceServerId } = requireContext();
    await disconnectRemoteSource(sourceServerId, CASE_MARKER, { workspaceIdentities: [identity] });
    // The remote switches to a different install identity: stop the daemon and rewrite installationId, and the next handshake gets a new sourceServerId.
    const rewrite = await execInRemoteContainer(container, [
      "sh",
      "-c",
      'set -e; R="$HOME/.spark/server"; ' +
        '"$R/bin/zcode" stop --wait --server-root "$R" --json >/dev/null 2>&1 || true; ' +
        "NEW=$(cat /proc/sys/kernel/random/uuid); " +
        'sed -i -E "s/(\\"installationId\\"[[:space:]]*:[[:space:]]*\\")[0-9a-f-]{36}/\\1$NEW/" "$R/install.json"; ' +
        'grep -q "$NEW" "$R/install.json"; echo "$NEW"',
    ]);
    facts.rewrittenInstallationId04 = rewrite.stdout.trim();
    await installSourceManagementRpc();
    await holdConfirmIdentityChange();

    facts.projectConnectClicks04 = await openProjectConnectionWizard(identity);
    await browser.waitUntil(
      () => clickEnabledDialogButton(/^(作为新设备使用|Use as a new device)$/u),
      { timeout: 120_000, interval: 500, timeoutMsg: `${CASE_MARKER}: 向导没有出现身份确认` },
    );
    await browser.waitUntil(async () => (await readHeldConfirmIdentityChangeCount()) > 0, {
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 身份确认请求没有发出`,
    });
    // The primary button changing to the in-progress "Cancel connection" shows React has re-rendered as confirming; clicking close after that tests the real confirming state.
    await browser.waitUntil(
      async () =>
        !(await readWizardButtons()).some((button) =>
          /^(作为新设备使用|Use as a new device)$/u.test(button.text),
        ),
      { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 向导没有进入确认中状态` },
    );
    facts.buttonsDuringIdentityConfirm04 = await readWizardButtons();
    expect(await clickEnabledDialogButton(/^(关闭|Close)$/u)).toBe(true);
    await $('[data-testid="ssh-dialog"]').waitForExist({
      reverse: true,
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 确认身份中关闭后对话框仍在`,
    });
    await openRemoteDevicesSettings();
    // The first call only expands the device row; the progress block after expansion appears on the next render.
    await readDeviceBackgroundCard(sourceServerId);
    await browser.pause(1000);
    facts.cardsAfterClose04 = await readAllBackgroundCards();
    expect(facts.cardsAfterClose04).toEqual([]);
    await mark("04-closed-during-identity-confirm");

    // Release the late confirmation: the Host rebinds the line to the new device and brings it online as usual, and the wizard must not use that to restore the revoked intent.
    await releaseConfirmIdentityChange();
    await browser.waitUntil(
      async () =>
        (await readStates()).some(
          (state) =>
            state.state === "online" &&
            state.sourceServerId !== undefined &&
            state.sourceServerId !== sourceServerId,
        ),
      { timeout: 120_000, interval: 1000, timeoutMsg: `${CASE_MARKER}: 迟到的身份确认没有完成` },
    );
    await mark("04-identity-confirm-settled");
    await browser.pause(8000);
    facts.cardsAfterConfirm04 = await readAllBackgroundCards();
    expect(facts.cardsAfterConfirm04).toEqual([]);
    expect(await $('[data-testid="ssh-dialog"]').isExisting()).toBe(false);
    await mark("04-intent-stayed-cancelled");
  });
});
