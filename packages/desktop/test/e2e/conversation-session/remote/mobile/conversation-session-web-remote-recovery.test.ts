import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright-core";
import type { ProjectTree, VirtualProject } from "@spark/services";
import {
  buildRemoteHostWorkspaceIdentity,
  parseWebRemoteControlAppPayload,
  ServiceChannels,
  type WebRemoteControlAppPayload,
} from "@spark/shared";
import { TID_V4_COMPOSER_INPUT, TID_V4_COMPOSER_SEND, TID_V4_STOP } from "@spark/shared/test-ids";
import { clearAppData, DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import { resolveE2ERuntimePath } from "#e2e/helpers/e2e-runtime-paths";
import { redactMobileDiagnosticText } from "#e2e/helpers/mobile-pairing";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { prepareSSHConnectionPage } from "#e2e/helpers/ssh-remote-p0";
import {
  callHandoffHost,
  installHandoffRpcProbe,
  restoreHandoffProbes,
} from "#e2e/helpers/remote-project-handoff-probe";
import {
  ensureUpstreamProviderForE2E,
  selectUpstreamModel,
  selectUpstreamThoughtLevel,
} from "#e2e/helpers/upstream-provider";
import {
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";
import { WEB_REMOTE_CONTROL_FIXTURE_CREDENTIALS } from "#e2e/helpers/web-remote-control-session-events-fixture";
import { obtainUnreadPairingUrl } from "#e2e/helpers/web-remote-unread";
import { createWebRemoteVisibilityBrowser } from "#e2e/helpers/web-remote-visibility-browser";

const CASE = "E2E_MRO04";
const CASE_NAME = "conversation-session-web-remote-recovery";

interface RecoveryEvidence {
  scenario: "lost-invalidation" | "native-background";
  faultStartedAt?: number;
  blockedBridgeSessionId?: string;
  droppedRawFrames: number;
  droppedInvalidations: number;
  hiddenAt?: number;
  invalidatedAt?: number;
  visibleAt?: number;
  restoredAt?: number;
  invalidations: number;
  duplicateInvalidations: number;
  recoveryOpens: Array<{ workspaceKey?: string; taskId?: string; bridgeSessionId: string }>;
  originalTaskId?: string;
  failure?: string;
}

async function readDesktopWorkspacePaths(): Promise<string[]> {
  return browser.execute(() => {
    const state = (
      window as Window & {
        __zcodeTabStoreE2E?: {
          getState(): { tabs: Array<{ workspacePath?: string }> };
        };
      }
    ).__zcodeTabStoreE2E?.getState();
    if (!state) throw new Error("MRO04 desktop tab store missing");
    return state.tabs.flatMap((tab) => (tab.workspacePath ? [tab.workspacePath] : []));
  });
}

async function readWebWorkspace(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const state = (
      window as Window & {
        __zcodeTabStoreE2E?: { getState(): { activeWorkspacePath: string | null } };
      }
    ).__zcodeTabStoreE2E?.getState();
    return state?.activeWorkspacePath ?? null;
  });
}

type NativeWebRemote = Awaited<ReturnType<typeof createWebRemoteVisibilityBrowser>>;

/** The desktop configures a controlled provider and saves a project directory opened only by the phone. */
async function prepareMobileOnlyProject(label: string) {
  await prepareSSHConnectionPage(CASE);
  // A global new task allocates an independent cwd; go through project-level new first, then let the provider helper check the fixture directory.
  await startDraftFromProject(DEFAULT_WORKSPACE);
  await ensureUpstreamProviderForE2E({ skipToolbarSelection: true });
  await selectUpstreamModel();
  await selectUpstreamThoughtLevel();
  await installHandoffRpcProbe();
  const workspacePath = resolveE2ERuntimePath(CASE_NAME, `mobile-only-${label}`);
  await mkdir(workspacePath, { recursive: true });
  const project = await callHandoffHost<VirtualProject>(ServiceChannels.Project, "saveProject", [
    { name: `${CASE}_${label}`, roots: [workspacePath], primaryRoot: workspacePath },
  ]);
  expect(await readDesktopWorkspacePaths()).not.toContain(workspacePath);
  return { workspacePath, project, pairingUrl: await obtainUnreadPairingUrl() };
}

/** Web enters the phone's independent project and creates a draft; desktop tabs should not open that directory because of this. */
async function openMobileOnlyDraft(
  native: NativeWebRemote,
  target: { workspacePath: string; project: VirtualProject; pairingUrl: string },
) {
  const { page } = native;
  const projectSelector = `[data-project-id=${JSON.stringify(target.project.id)}]`;
  await native.navigate(target.pairingUrl, WEB_REMOTE_CONTROL_FIXTURE_CREDENTIALS, projectSelector);
  const row = page.locator(projectSelector).first();
  await row.hover();
  await row.getByTestId("virtual-project-create-task").click();
  await page.locator('[data-session-id="draft"]').waitFor({ timeout: 30_000 });
  await browser.waitUntil(async () => (await readWebWorkspace(page)) === target.workspacePath, {
    timeout: 30_000,
    timeoutMsg: "MRO04 Web project admission did not select its own directory",
  });
  expect(await readDesktopWorkspacePaths()).not.toContain(target.workspacePath);
}

async function waitForWebTaskDone(page: Page, taskId: string, done: string, timeout: number) {
  await page.waitForFunction(
    ({ taskId, done, stopTestId }) => {
      const pane = document.querySelector(`[data-session-id="${taskId}"]`);
      return Boolean(
        pane?.textContent?.includes(done) &&
        !Array.from(pane.querySelectorAll(`[data-testid="${stopTestId}"]`)).some(
          (stop) => stop.getClientRects().length > 0,
        ),
      );
    },
    { taskId, done, stopTestId: TID_V4_STOP },
    { timeout },
  );
}

describe(`${CASE}: 失效通知补发与长后台恢复原项目任务`, () => {
  after(async () => {
    await restoreHandoffProbes();
    await clearAppData();
  });

  for (const width of [1440, 390]) {
    const loseInvalidation = width === 1440;
    const title = loseInvalidation
      ? "首次失效通知丢失后15秒内补发恢复原task，重复通知只恢复一次"
      : "真实后台46秒后回前台15秒内显示原task完成内容";
    it(`MRO04-${width}: ${title}`, async function () {
      this.timeout(5 * 60_000);
      const artifacts = process.env.SPARK_E2E_ARTIFACT_DIR;
      if (!artifacts || !process.env.SPARK_E2E_HOME_DIR)
        throw new Error("MRO04 requires isolated Electron runner");
      const target = await prepareMobileOnlyProject(String(width));
      const { workspacePath, pairingUrl } = target;
      const native = await createWebRemoteVisibilityBrowser(artifacts, {
        width,
        caseMarker: `MRO04-${width}`,
      });
      const { page } = native;
      const evidence: RecoveryEvidence = {
        scenario: loseInvalidation ? "lost-invalidation" : "native-background",
        droppedRawFrames: 0,
        droppedInvalidations: 0,
        invalidations: 0,
        duplicateInvalidations: 0,
        recoveryOpens: [],
      };
      let staleInvalidation: string | Buffer | undefined;
      let staleReplayed = false;
      let currentBridgeSessionId: string | undefined;
      try {
        // Native background allows Web to self-heal first, and must not force the desktop to degrade first. The resend scenario separately drops the old bridge downlink data and the first
        // real invalidation notification, keeping ACK and heartbeat; neither path changes the clock/visibility, nor creates an invalidation notification early.
        await page.routeWebSocket(/\/api\/v1\/remote\/ws2(?:\?|$)/u, (route) => {
          const server = route.connectToServer();
          route.onMessage((message) => {
            const frame = JSON.parse(String(message)) as { payload?: unknown };
            const payload = parseWebRemoteControlAppPayload(frame.payload);
            if (
              payload?.zcode_type === "workspace-bridge-open" &&
              (evidence.hiddenAt || evidence.faultStartedAt)
            )
              evidence.recoveryOpens.push({
                workspaceKey: payload.workspaceKey,
                taskId: payload.taskId,
                bridgeSessionId: payload.bridgeSessionId,
              });
            server.send(message);
          });
          server.onMessage((message) => {
            const frame = JSON.parse(String(message)) as { payload?: unknown };
            const payload = parseWebRemoteControlAppPayload(frame.payload);
            if (payload?.zcode_type === "workspace-bridge-ready")
              currentBridgeSessionId = payload.bridgeSessionId;
            if (
              loseInvalidation &&
              evidence.faultStartedAt &&
              payload?.zcode_type === "rpc-frame" &&
              payload.bridgeSessionId === evidence.blockedBridgeSessionId
            ) {
              evidence.droppedRawFrames += 1;
              return;
            }
            const observedInvalidation =
              payload?.zcode_type === "bridge-degraded" &&
              Boolean(evidence.hiddenAt || evidence.faultStartedAt);
            if (observedInvalidation) {
              evidence.invalidations += 1;
              evidence.invalidatedAt ??= Date.now();
              staleInvalidation = message;
              if (loseInvalidation && evidence.droppedInvalidations === 0) {
                evidence.droppedInvalidations += 1;
                return;
              }
            }
            route.send(message);
            if (loseInvalidation && observedInvalidation) {
              route.send(message);
              route.send(message);
              evidence.duplicateInvalidations += 2;
            }
            if (
              loseInvalidation &&
              payload?.zcode_type === "workspace-bridge-ready" &&
              evidence.faultStartedAt &&
              staleInvalidation &&
              !staleReplayed
            ) {
              staleReplayed = true;
              route.send(staleInvalidation);
            }
          });
        });
        await openMobileOnlyDraft(native, target);

        await sendV4Prompt(`${CASE}_DESKTOP_${width}: 只回复受控回放内容，不调用工具。`);
        await waitForV4AssistantMessageContaining(`MRO04_DESKTOP_${width}_STREAMING`, 90_000);
        // Desktop operations may cover the native Chrome; explicitly restore visible before sending, so unexpected background does not mix into the send precondition.
        await native.show();
        await page
          .getByTestId(TID_V4_COMPOSER_INPUT)
          .first()
          .fill(`${CASE}_MOBILE_${width}: 只回复受控回放内容，不调用工具。`);
        await page.getByTestId(TID_V4_COMPOSER_SEND).first().click();
        await page.getByText(`MRO04_MOBILE_${width}_STREAMING`, { exact: false }).first().waitFor({
          timeout: 90_000,
        });
        const taskId = await page
          .locator('[data-session-id]:not([data-session-id="draft"])')
          .first()
          .getAttribute("data-session-id");
        if (!taskId) throw new Error("MRO04 Web draft did not create a task");
        evidence.originalTaskId = taskId;
        await page.getByTestId(TID_V4_STOP).first().waitFor();
        if (loseInvalidation) {
          expect(await page.evaluate(() => document.visibilityState)).toBe("visible");
          if (!currentBridgeSessionId) throw new Error("MRO04 active Web bridge missing");
          evidence.blockedBridgeSessionId = currentBridgeSessionId;
          evidence.faultStartedAt = Date.now();
        } else {
          await native.hide();
          evidence.hiddenAt = Date.now();
        }
        await releaseControlledReplay(`mro04-mobile-${width}`);
        await releaseControlledReplay(`mro04-desktop-${width}`);
        // Both desktop continuous and the same-Host authoritative task must have completed, so an unfinished model is not misjudged as Web recovery delay.
        await waitForV4AssistantMessageContaining(`MRO04_DESKTOP_${width}_DONE`, 30_000);
        await waitForV4ConversationState(
          (state) => state.state === "idle",
          "MRO04 desktop busy",
          30_000,
        );
        await browser.waitUntil(
          async () => {
            const tree = await callHandoffHost<ProjectTree>(ServiceChannels.Project, "readTree", [
              {},
            ]);
            return tree.tasks.some((task) => task.taskId === taskId && task.status === "completed");
          },
          { timeout: 30_000, timeoutMsg: "MRO04 mobile task did not finish in the Host" },
        );
        let recoveryStartedAt: number;
        if (loseInvalidation) {
          await browser.waitUntil(() => Boolean(evidence.invalidatedAt), {
            timeout: 60_000,
            interval: 100,
            timeoutMsg: "MRO04 dropped downlink did not reach the real raw deadline",
          });
          expect(evidence.droppedRawFrames).toBeGreaterThan(0);
          expect(evidence.droppedInvalidations).toBe(1);
          expect(await page.evaluate(() => document.visibilityState)).toBe("visible");
          recoveryStartedAt = evidence.invalidatedAt!;
        } else {
          await browser.waitUntil(() => Date.now() - evidence.hiddenAt! >= 46_000, {
            timeout: 60_000,
            interval: 200,
            timeoutMsg: "MRO04 native background interval incomplete",
          });
          expect(await page.evaluate(() => document.visibilityState)).toBe("hidden");
          evidence.visibleAt = Date.now();
          await native.show();
          recoveryStartedAt = evidence.visibleAt;
        }
        await waitForWebTaskDone(
          page,
          taskId,
          `MRO04_MOBILE_${width}_DONE`,
          Math.max(1, 15_000 - (Date.now() - recoveryStartedAt)),
        );
        evidence.restoredAt = Date.now();
        expect(evidence.restoredAt - recoveryStartedAt).toBeLessThan(15_000);
        expect(await readWebWorkspace(page)).toBe(workspacePath);
        expect(await readDesktopWorkspacePaths()).not.toContain(workspacePath);
        if (loseInvalidation) {
          expect(evidence.invalidations).toBeGreaterThanOrEqual(2);
          expect(evidence.duplicateInvalidations).toBeGreaterThan(0);
          expect(staleReplayed).toBe(true);
          expect(evidence.recoveryOpens).toHaveLength(1);
          expect(evidence.recoveryOpens[0]).toMatchObject({ workspaceKey: workspacePath, taskId });
        }
        await native.screenshot(`MRO04-${width}-restored.png`);
      } catch (error) {
        evidence.failure = redactMobileDiagnosticText(String(error), pairingUrl);
        await native.screenshot(`MRO04-${width}-failure.png`).catch(() => undefined);
        throw error;
      } finally {
        await writeFile(join(artifacts, `MRO04-${width}.json`), JSON.stringify(evidence, null, 2));
        await native.close();
        await restoreHandoffProbes();
      }
    });
  }
  it("MRO04-06: 运行中短后台持续收帧，回前台复用原socket与bridge完成原task", async function () {
    this.timeout(4 * 60_000);
    const artifacts = process.env.SPARK_E2E_ARTIFACT_DIR;
    if (!artifacts || !process.env.SPARK_E2E_HOME_DIR)
      throw new Error("MRO04 requires isolated Electron runner");
    const marker = "MRO04-short-390";
    const fixtureId = "mro04-mobile-short-390";
    const target = await prepareMobileOnlyProject("short-390");
    const native = await createWebRemoteVisibilityBrowser(artifacts, {
      width: 390,
      caseMarker: marker,
    });
    const { page } = native;
    const evidence = {
      sockets: 0,
      socketsAtHide: 0,
      hiddenAt: undefined as number | undefined,
      visibleAt: undefined as number | undefined,
      restoredAt: undefined as number | undefined,
      hiddenDownlinkRawFrames: 0,
      hiddenUplinkAcks: 0,
      hiddenUplinkFrames: 0,
      bridgeOpensAfterHide: 0,
      bridgeAtHide: undefined as string | undefined,
      bridgeAtEnd: undefined as string | undefined,
      failure: undefined as string | undefined,
    };
    let hidden = false;
    try {
      // Observe only real wire-level messages, with no frame drops and no clock or visibility changes. The desktop heartbeat resends unacknowledged frames,
      // and the final content alone cannot tell before from after the fix, so also record the background ACK, socket count and bridge-open.
      await page.routeWebSocket(/\/api\/v1\/remote\/ws2(?:\?|$)/u, (route) => {
        evidence.sockets += 1;
        const server = route.connectToServer();
        route.onMessage((message) => {
          const frame = JSON.parse(String(message)) as { payload?: unknown };
          const payload = parseWebRemoteControlAppPayload(frame.payload);
          if (evidence.hiddenAt && payload?.zcode_type === "workspace-bridge-open")
            evidence.bridgeOpensAfterHide += 1;
          if (hidden && payload?.zcode_type === "rpc-frame-ack") evidence.hiddenUplinkAcks += 1;
          if (hidden && payload?.zcode_type === "rpc-frame") evidence.hiddenUplinkFrames += 1;
          server.send(message);
        });
        server.onMessage((message) => {
          const frame = JSON.parse(String(message)) as { payload?: unknown };
          const payload = parseWebRemoteControlAppPayload(frame.payload);
          if (payload?.zcode_type === "workspace-bridge-ready")
            evidence.bridgeAtEnd = payload.bridgeSessionId;
          if (hidden && payload?.zcode_type === "rpc-frame") evidence.hiddenDownlinkRawFrames += 1;
          route.send(message);
        });
      });
      await openMobileOnlyDraft(native, target);
      await page
        .getByTestId(TID_V4_COMPOSER_INPUT)
        .first()
        .fill(`${CASE}_SHORT_390: 只回复受控回放内容，不调用工具。`);
      await page.getByTestId(TID_V4_COMPOSER_SEND).first().click();
      await page.getByText("MRO04_SHORT_390_STREAMING", { exact: false }).first().waitFor({
        timeout: 90_000,
      });
      const taskId = await page
        .locator('[data-session-id]:not([data-session-id="draft"])')
        .first()
        .getAttribute("data-session-id");
      if (!taskId) throw new Error("MRO04-06 Web draft did not create a task");
      await page.getByTestId(TID_V4_STOP).first().waitFor();
      evidence.bridgeAtHide = evidence.bridgeAtEnd;
      evidence.socketsAtHide = evidence.sockets;

      await native.hide();
      evidence.hiddenAt = Date.now();
      hidden = true;
      // The first segment keeps outputting for about 4.5 seconds in the background; staying 8 seconds covers the desktop heartbeat resend, and is still shorter than the 45-second raw deadline.
      await releaseControlledReplay(fixtureId);
      await browser.waitUntil(() => Date.now() - evidence.hiddenAt! >= 8_000, {
        timeout: 20_000,
        interval: 200,
        timeoutMsg: "MRO04-06 native background interval incomplete",
      });
      expect(await page.evaluate(() => document.visibilityState)).toBe("hidden");
      hidden = false;
      evidence.visibleAt = Date.now();
      await native.show();
      // New output after returning to the foreground: if the background dropped frames, the new sequence number arriving first here triggers a gap and a bridge rebuild.
      await releaseControlledReplay(fixtureId);
      await waitForWebTaskDone(page, taskId, "MRO04_SHORT_390_DONE", 15_000);
      evidence.restoredAt = Date.now();

      expect(evidence.visibleAt - evidence.hiddenAt).toBeLessThan(45_000);
      expect(evidence.hiddenDownlinkRawFrames).toBeGreaterThan(0);
      expect(evidence.hiddenUplinkAcks).toBeGreaterThan(0);
      expect(evidence.hiddenUplinkFrames).toBe(0);
      expect(evidence.bridgeOpensAfterHide).toBe(0);
      expect(evidence.sockets).toBe(evidence.socketsAtHide);
      expect(evidence.bridgeAtEnd).toBe(evidence.bridgeAtHide);
      const paneText = await page.locator(`[data-session-id="${taskId}"]`).first().textContent();
      for (const part of ["HIDDEN_1", "HIDDEN_4", "VISIBLE", "DONE"])
        expect(paneText).toContain(`MRO04_SHORT_390_${part}`);
      expect(await readWebWorkspace(page)).toBe(target.workspacePath);
      await native.screenshot(`${marker}-restored.png`);
    } catch (error) {
      evidence.failure = redactMobileDiagnosticText(String(error), target.pairingUrl);
      await native.screenshot(`${marker}-failure.png`).catch(() => undefined);
      throw error;
    } finally {
      await writeFile(join(artifacts, `${marker}.json`), JSON.stringify(evidence, null, 2));
      await native.close();
      await restoreHandoffProbes();
    }
  });
  it("MRO04-07: 后台多个在途ACK各收到INTERNAL，回前台先探测原socket，桌面离开期间不进失败页", async function () {
    this.timeout(4 * 60_000);
    const artifacts = process.env.SPARK_E2E_ARTIFACT_DIR;
    if (!artifacts || !process.env.SPARK_E2E_HOME_DIR)
      throw new Error("MRO04 requires isolated Electron runner");
    const marker = "MRO04-internal-390";
    const fixtureId = "mro04-mobile-internal-390";
    // A span larger than one background batch of increments (about 0.9 seconds), ensuring several ACKs are in flight before the first INTERNAL arrives.
    const internalDelayMs = 2_000;
    // Recovery must fall inside the 15-second recover window after returning to the foreground to restore by the original workspace/task; longer triggers the existing navigation loss
    // (after pairing the bootstrap does not carry the original navigation). Before vs after the fix is told by whether the background closes the original socket, not by the failure page time.
    const awayVisibleMs = 10_000;
    const failureTitles = ["桌面端已离线", "Desktop Offline"];
    const target = await prepareMobileOnlyProject("internal-390");
    const native = await createWebRemoteVisibilityBrowser(artifacts, {
      width: 390,
      caseMarker: marker,
    });
    const { page } = native;
    // normal passes through; hold intercepts phone data and delays the INTERNAL reply; away also drops downlink data and changes the pairing reply to waiting.
    let mode: "normal" | "hold" | "away" = "normal";
    let dataInFlight = 0;
    const evidence = {
      hiddenAt: undefined as number | undefined,
      visibleAt: undefined as number | undefined,
      restoredAt: undefined as number | undefined,
      doneAt: undefined as number | undefined,
      socketAtHide: -1,
      sockets: [] as Array<{ openedAt: number; closedAt?: number; closedBy?: "page" | "relay" }>,
      interceptedData: 0,
      interceptedAcks: 0,
      internals: [] as Array<{ socket: number; at: number; dataInFlight: number }>,
      rewrittenPairStatus: 0,
      droppedDownlinkData: 0,
      probesAfterShow: [] as Array<{ socket: number; at: number }>,
      failureSeenAt: undefined as number | undefined,
      paneDetachedAt: undefined as number | undefined,
      failure: undefined as string | undefined,
    };
    try {
      // When the desktop disconnects, the loopback relay sends DEVICE_OFFLINE and closes the phone socket, which never reaches the INTERNAL path.
      // Here, at the phone wire level, only simulate "desktop not found" per the hub contract: data replies INTERNAL and the socket is not closed; the real connections of the desktop and relay
      // are unchanged, the handshake and queries are forwarded as usual and only the reply's pairing state is changed, ensuring the relay-side session is always authenticated.
      await page.routeWebSocket(/\/api\/v1\/remote\/ws2(?:\?|$)/u, (route) => {
        const socket = evidence.sockets.length;
        const record: (typeof evidence.sockets)[number] = { openedAt: Date.now() };
        evidence.sockets.push(record);
        const server = route.connectToServer();
        route.onClose((code, reason) => {
          record.closedAt ??= Date.now();
          record.closedBy ??= "page";
          void server.close({ code, reason });
        });
        server.onClose((code, reason) => {
          record.closedAt ??= Date.now();
          record.closedBy ??= "relay";
          void route.close({ code, reason });
        });
        route.onMessage((message) => {
          const frame = JSON.parse(String(message)) as { type?: string; payload?: unknown };
          if (frame.type === "pair_status_query" && evidence.visibleAt)
            evidence.probesAfterShow.push({ socket, at: Date.now() });
          if (mode !== "normal" && frame.type === "data") {
            evidence.interceptedData += 1;
            if (parseWebRemoteControlAppPayload(frame.payload)?.zcode_type === "rpc-frame-ack")
              evidence.interceptedAcks += 1;
            dataInFlight += 1;
            setTimeout(() => {
              evidence.internals.push({ socket, at: Date.now(), dataInFlight });
              dataInFlight -= 1;
              if (mode === "hold") mode = "away";
              if (!record.closedAt) route.send(JSON.stringify({ type: "error", code: "INTERNAL" }));
            }, internalDelayMs);
            return;
          }
          server.send(message);
        });
        server.onMessage((message) => {
          if (mode !== "away") {
            route.send(message);
            return;
          }
          const frame = JSON.parse(String(message)) as { type?: string; pair_status?: string };
          if (frame.type === "data") {
            evidence.droppedDownlinkData += 1;
            return;
          }
          if (
            (frame.type === "auth_ack" || frame.type === "pair_status_ack") &&
            frame.pair_status === "matched"
          ) {
            evidence.rewrittenPairStatus += 1;
            route.send(JSON.stringify({ ...frame, pair_status: "waiting" }));
            return;
          }
          route.send(message);
        });
      });
      await openMobileOnlyDraft(native, target);
      await page
        .getByTestId(TID_V4_COMPOSER_INPUT)
        .first()
        .fill(`${CASE}_INTERNAL_390: 只回复受控回放内容，不调用工具。`);
      await page.getByTestId(TID_V4_COMPOSER_SEND).first().click();
      await page.getByText("MRO04_INTERNAL_390_STREAMING", { exact: false }).first().waitFor({
        timeout: 90_000,
      });
      const taskId = await page
        .locator('[data-session-id]:not([data-session-id="draft"])')
        .first()
        .getAttribute("data-session-id");
      if (!taskId) throw new Error("MRO04-07 Web draft did not create a task");
      await page.getByTestId(TID_V4_STOP).first().waitFor();
      evidence.socketAtHide = evidence.sockets.length - 1;
      expect(evidence.sockets[evidence.socketAtHide]?.closedAt).toBeUndefined();

      await native.hide();
      evidence.hiddenAt = Date.now();
      mode = "hold";
      // A batch of increments arrives within about 0.9 seconds, and the phone replies ACK for each; after all INTERNAL replies, still leave a full 8 seconds in the background.
      await releaseControlledReplay(fixtureId);
      await browser.waitUntil(
        () =>
          evidence.interceptedAcks >= 2 &&
          evidence.internals.length >= evidence.interceptedData &&
          Date.now() - evidence.hiddenAt! >= 8_000,
        {
          timeout: 30_000,
          interval: 200,
          timeoutMsg: "MRO04-07 hidden ACK/INTERNAL window incomplete",
        },
      );
      expect(await page.evaluate(() => document.visibilityState)).toBe("hidden");

      evidence.visibleAt = Date.now();
      await native.show();
      // The desktop is still "away": observe only, do not drive the page. The failure page is terminal, and observation stops once it appears.
      const paneSelector = `[data-session-id="${taskId}"]`;
      while (Date.now() - evidence.visibleAt < awayVisibleMs && !evidence.failureSeenAt) {
        const view = await page.evaluate(
          ({ paneSelector, failureTitles }) => ({
            pane: document.querySelector(paneSelector) !== null,
            failure: failureTitles.some((title) => document.body.innerText.includes(title)),
          }),
          { paneSelector, failureTitles },
        );
        if (!view.pane) evidence.paneDetachedAt ??= Date.now();
        if (view.failure) evidence.failureSeenAt = Date.now();
        await browser.pause(500);
      }
      await native.screenshot(`${marker}-away-end.png`);

      // Precondition: the wire level really reproduces "several ACKs already in flight before the first INTERNAL arrives", otherwise before and after the fix cannot be told apart.
      expect(evidence.interceptedAcks).toBeGreaterThanOrEqual(2);
      expect(evidence.internals[0]?.dataInFlight).toBeGreaterThanOrEqual(2);
      expect(
        evidence.internals.filter((entry) => entry.at < evidence.visibleAt!).length,
      ).toBeGreaterThanOrEqual(2);
      // User-visible symptom: no failure page appears while the desktop is away, and the original task panel stays mounted.
      expect(evidence.failureSeenAt).toBeUndefined();
      expect(evidence.paneDetachedAt).toBeUndefined();
      // First deviation: before the fix the second INTERNAL closed the original socket in the background, and on return to the foreground a new connection was created instead.
      const original = evidence.sockets[evidence.socketAtHide]!;
      expect(original.closedAt === undefined || original.closedAt >= evidence.visibleAt).toBe(true);
      expect(evidence.probesAfterShow[0]?.socket).toBe(evidence.socketAtHide);

      mode = "normal";
      evidence.restoredAt = Date.now();
      await releaseControlledReplay(fixtureId);
      await waitForWebTaskDone(page, taskId, "MRO04_INTERNAL_390_DONE", 15_000);
      evidence.doneAt = Date.now();
      const paneText = await page.locator(paneSelector).first().textContent();
      for (const part of ["HIDDEN_1", "HIDDEN_4", "VISIBLE", "DONE"])
        expect(paneText).toContain(`MRO04_INTERNAL_390_${part}`);
      expect(await readWebWorkspace(page)).toBe(target.workspacePath);
      await native.screenshot(`${marker}-restored.png`);
    } catch (error) {
      evidence.failure = redactMobileDiagnosticText(String(error), target.pairingUrl);
      await native.screenshot(`${marker}-failure.png`).catch(() => undefined);
      throw error;
    } finally {
      await writeFile(join(artifacts, `${marker}.json`), JSON.stringify(evidence, null, 2));
      await native.close();
      await restoreHandoffProbes();
    }
  });
  for (const width of [1440, 390]) {
    for (const scenario of ["offline", "deleted-task", "removed-host"] as const) {
      it(`MRO04-cold-${width}-${scenario}: 首次加载和刷新使用可用workspace`, async function () {
        this.timeout(3 * 60_000);
        const artifacts = process.env.SPARK_E2E_ARTIFACT_DIR;
        if (!artifacts || !process.env.SPARK_E2E_HOME_DIR)
          throw new Error("MRO04 cold start requires isolated Electron runner");
        await prepareSSHConnectionPage(CASE);
        await startDraftFromProject(DEFAULT_WORKSPACE);
        const desktopPaths = await readDesktopWorkspacePaths();
        const pairingUrl = await obtainUnreadPairingUrl();
        const marker = `MRO04-cold-${width}-${scenario}`;
        const native = await createWebRemoteVisibilityBrowser(artifacts, {
          width,
          caseMarker: marker,
        });
        const { page } = native;
        const evidence = {
          bootstraps: 0,
          opens: [] as Array<
            Extract<WebRemoteControlAppPayload, { zcode_type: "workspace-bridge-open" }>
          >,
          ready: [] as string[],
          viewUpdates: [] as string[],
          errors: [] as string[],
          failure: undefined as string | undefined,
        };
        const staleKey =
          scenario === "deleted-task"
            ? resolveE2ERuntimePath(CASE_NAME, "closed-project")
            : buildRemoteHostWorkspaceIdentity("remote:server:removed-mro04", "/workspace/closed");
        try {
          // Inject the old navigation only at the real bootstrap boundary, keeping authentication, version and the actually available candidates.
          // The later bridge and RPC are still handled by the real Desktop/Host, and a successful home page must not be simulated.
          await page.routeWebSocket(/\/api\/v1\/remote\/ws2(?:\?|$)/u, (route) => {
            const server = route.connectToServer();
            route.onMessage((message) => {
              const frame = JSON.parse(String(message)) as { payload?: unknown };
              const payload = parseWebRemoteControlAppPayload(frame.payload);
              if (payload?.zcode_type === "workspace-bridge-open") evidence.opens.push(payload);
              if (payload?.zcode_type === "mobile-view-state-update")
                evidence.viewUpdates.push(payload.viewState.activeWorkspaceKey ?? "");
              server.send(message);
            });
            server.onMessage((message) => {
              const frame = JSON.parse(String(message)) as { payload?: unknown };
              const payload = parseWebRemoteControlAppPayload(frame.payload);
              if (payload?.zcode_type === "workspace-bridge-ready")
                evidence.ready.push(payload.bridge.workspaceKey);
              if (payload?.zcode_type === "workspace-bridge-error")
                evidence.errors.push(payload.error);
              if (payload?.zcode_type === "bootstrap-response") {
                evidence.bootstraps += 1;
                route.send(
                  JSON.stringify({
                    ...frame,
                    payload: {
                      ...payload,
                      result: {
                        ...payload.result,
                        workspaces: [
                          ...(scenario === "offline"
                            ? [
                                {
                                  workspacePath: "/workspace/closed",
                                  workspaceIdentity: staleKey,
                                  kind: "remote",
                                  label: "MRO04 offline",
                                  connectionState: "disconnected",
                                },
                              ]
                            : []),
                          ...payload.result.workspaces,
                        ],
                        mobileViewState: {
                          activeWorkspaceKey: staleKey,
                          activeTaskId: "missing-mro04-task",
                          updatedAt: 1,
                        },
                      },
                    },
                  }),
                );
                return;
              }
              route.send(message);
            });
          });
          for (const phase of ["initial", "reload"] as const) {
            const readyBefore = evidence.ready.length;
            const viewsBefore = evidence.viewUpdates.length;
            if (phase === "initial")
              await native.navigate(pairingUrl, WEB_REMOTE_CONTROL_FIXTURE_CREDENTIALS);
            else await page.reload({ waitUntil: "domcontentloaded" });
            await browser.waitUntil(
              () => evidence.ready.length > readyBefore || evidence.errors.length > 0,
              { timeout: 30_000, timeoutMsg: `${marker}: no usable bridge after ${phase}` },
            );
            expect(evidence.errors).toEqual([]);
            expect(evidence.ready.at(-1)).toBe(DEFAULT_WORKSPACE);
            await browser.waitUntil(
              async () =>
                (await readWebWorkspace(page)) === DEFAULT_WORKSPACE &&
                evidence.viewUpdates.slice(viewsBefore).includes(DEFAULT_WORKSPACE),
              { timeout: 30_000, timeoutMsg: `${marker}: fallback navigation not published` },
            );
            await page.getByTestId("sidebar").waitFor();
            expect(await readDesktopWorkspacePaths()).toEqual(desktopPaths);
            await native.screenshot(`${marker}-${phase}.png`);
          }
          expect(evidence.bootstraps).toBeGreaterThanOrEqual(2);
          expect(evidence.opens.length).toBeGreaterThanOrEqual(2);
          for (const request of evidence.opens) {
            expect(request.workspaceKey).toBe(DEFAULT_WORKSPACE);
            expect(request.taskId).toBeUndefined();
            expect(request.taskHostId).toBeUndefined();
          }
        } catch (error) {
          evidence.failure = redactMobileDiagnosticText(String(error), pairingUrl);
          await native.screenshot(`${marker}-failure.png`).catch(() => undefined);
          throw error;
        } finally {
          await writeFile(join(artifacts, `${marker}.json`), JSON.stringify(evidence, null, 2));
          await native.close();
        }
      });
    }
  }
});
