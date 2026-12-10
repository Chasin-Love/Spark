// The multi-device boundary of frozen editing for queued messages, B09j/B09l/B09m (docs/ui/composer-edit-mode.md).
// Evidence layer L3: a real Desktop paired with a real phone Web, with the same CLI queue projection.
// 1) Edit on the phone: the phone composer enters edit state, and the same item on desktop shows "Being edited in another window or device" and "Release";
// 2) When the queue head is frozen and idle, new desktop input goes straight to the queue tail, with no pause-queue confirmation (B09m);
// 3) After the desktop releases, the online phone enters the invalid state (editLockLost), and the resume continues from the frozen item (B09j online);
// 4) Pause queue "Clear queue and send" deletes the frozen item, and the phone enters the invalid state (queueItemRemoved) (B09l);
// 5) After the phone disconnects the lock is kept, and the desktop releases it manually, without relying on a timeout (B09j offline).
// 6) Refresh the phone page before disconnecting: reuse the same editorId and automatically release the leftover lock; duplicate the phone tab: the duplicate goes through a Web Lock
//    get a new editorId, without releasing the original page's lock (B09k).
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import {
  TID_TASK_ITEM,
  TID_V4_COMPOSER_EDIT_BAR,
  TID_V4_COMPOSER_EDIT_CANCEL,
  TID_V4_QUEUE_ITEM_EDIT,
  TID_V4_QUEUE_ITEM_EDIT_LOCK,
  testId,
} from "@spark/shared/test-ids";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import { openMobilePairingPage, seedMobileFixtureLogin } from "#e2e/helpers/mobile-pairing";
import { obtainUnreadPairingUrl } from "#e2e/helpers/web-remote-unread";
import { expectNoUpstreamRequestForTextWithin } from "#e2e/helpers/conversation-session-network";
import {
  clickV4QueueItemReleaseEdit,
  waitForV4QueueItemEditLock,
} from "#e2e/helpers/v4-composer-edit";
import {
  clickV4PausedQueueResume,
  clickV4Stop,
  getV4PaneSnapshot,
  getV4QueueItems,
  hasV4PausedQueueSendDialog,
  prepareV4ConversationE2E,
  sendV4PausedQueueClear,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4Pane,
  waitForV4PausedQueueBanner,
  waitForV4QueueCount,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "B09-MOBILE";

interface MobileEditBar {
  kind: string | null;
  targetId: string | null;
  state: string | null;
  invalidReason: string | null;
}

describe("B09 排队消息冻结编辑：桌面与手机", () => {
  let webBrowser: Browser | undefined;
  let mobileContext: BrowserContext | undefined;
  let mobile: Page | undefined;

  after(async () => {
    if (mobile && process.env.SPARK_E2E_ARTIFACT_DIR)
      await mobile
        .screenshot({ path: join(process.env.SPARK_E2E_ARTIFACT_DIR, "B09-mobile.png") })
        .catch(() => undefined);
    await webBrowser?.close();
    const pane = await getV4PaneSnapshot().catch(() => null);
    if (pane?.canStop) await clickV4Stop().catch(() => undefined);
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("手机编辑冻结 → 桌面入队尾 → 桌面解除 → 清空删除冻结项 → 手机断开后手动解除", async function () {
    this.timeout(360_000);
    await prepareV4ConversationE2E();
    await startNewV4Draft();

    await sendV4Prompt("E2E_QEFM_SLOW_1 慢慢回答");
    await waitForV4TimelineContaining("QEFM_1_STREAMING", 45_000);
    const running = await waitForV4Pane(
      (s) => s.canStop && s.sessionId !== null && s.sessionId !== "draft",
      "首轮没有进入 running",
      45_000,
    );
    const taskId = running.sessionId!;
    await sendV4Prompt("E2E_QEFM_C 手机编辑的一条");
    await waitForV4QueueCount(1, 30_000);
    await sendV4Prompt("E2E_QEFM_D 之后的一条");
    await waitForV4QueueCount(2, 30_000);
    const [itemC, itemD] = await getV4QueueItems();
    if (!itemC || !itemD) throw new Error("队列项不完整");

    mobile = await openMobileTask(taskId);

    // Phone edit: the phone enters edit state, and the desktop shows the lock held by another device and "Release".
    await mobileClick(mobile, testId(TID_V4_QUEUE_ITEM_EDIT, itemC.queueItemId));
    await waitForMobileEditBar(
      mobile,
      (bar) =>
        bar?.kind === "queueItem" && bar.targetId === itemC.queueItemId && bar.state === "editing",
      "手机端没有进入排队消息编辑态",
    );
    const remoteLock = await waitForV4QueueItemEditLock(
      itemC.queueItemId,
      (state) => state.locked && state.owner === "other",
      "桌面没有显示其他设备持有的编辑锁",
    );
    expect(remoteLock).toMatchObject({ releasable: true, editAction: false, deleteAction: false });

    // B09m: after the current turn ends the queue head is frozen and idle; new desktop input goes straight to the queue tail, with no pause-queue confirmation.
    await releaseControlledReplay("qefm-slow-1");
    await waitForV4Pane((s) => !s.canStop, "首轮结束后没有停在冻结队首前", 45_000);
    await expectNoUpstreamRequestForTextWithin("E2E_QEFM_C", 1_500);
    await sendV4Prompt("E2E_QEFM_E 冻结时的新输入");
    await waitForV4QueueCount(3, 30_000);
    expect(await hasV4PausedQueueSendDialog()).toBe(false);
    expect((await getV4QueueItems()).map((item) => item.queueItemId).slice(0, 2)).toEqual([
      itemC.queueItemId,
      itemD.queueItemId,
    ]);

    // B09j online: after the desktop releases, the phone enters the invalid state, and the resume continues from C, then D, E.
    await clickV4QueueItemReleaseEdit(itemC.queueItemId);
    // After release the queue head C is promoted by the automatic resume at once and leaves the queue. The phone derives the invalid reason only from the current projection:
    // editLockLost if the unlock projection arrives first, and queueItemRemoved directly if the unlock and the promotion arrive merged.
    // Both are correct end states (the edit is invalid, and the send goes as a new message); the intermediate state is not asserted.
    await waitForMobileEditBar(
      mobile,
      (bar) =>
        bar?.state === "invalid" &&
        (bar.invalidReason === "editLockLost" || bar.invalidReason === "queueItemRemoved"),
      "桌面解除后手机端没有进入失效态",
    );
    await waitForV4TimelineContaining("QEFM_C_REPLY", 45_000);
    await waitForV4TimelineContaining("QEFM_D_REPLY", 45_000);
    await waitForV4TimelineContaining("QEFM_E_REPLY", 45_000);
    await waitForV4QueueCount(0, 30_000);
    await mobileClick(mobile, TID_V4_COMPOSER_EDIT_CANCEL);
    await waitForMobileEditBar(mobile, (bar) => bar === null, "手机端取消后没有退出编辑态");

    // B09l: Stop forms a paused queue; the phone edits F, the desktop "Clear queue and send" deletes F, and the phone enters the invalid state.
    await sendV4Prompt("E2E_QEFM_SLOW_2 慢慢回答");
    await waitForV4TimelineContaining("QEFM_2_STREAMING", 45_000);
    await waitForV4Pane((s) => s.canStop, "第二轮没有进入 running", 45_000);
    await sendV4Prompt("E2E_QEFM_F 将被清空的一条");
    await waitForV4QueueCount(1, 30_000);
    const [itemF] = await getV4QueueItems();
    if (!itemF) throw new Error("F 队列项不存在");
    await clickV4Stop();
    await waitForV4Pane((s) => !s.canStop, "Stop 后没有收口", 30_000);
    await mobileClick(mobile, testId(TID_V4_QUEUE_ITEM_EDIT, itemF.queueItemId));
    await waitForMobileEditBar(
      mobile,
      (bar) => bar?.targetId === itemF.queueItemId && bar.state === "editing",
      "手机端没有进入 F 的编辑态",
    );
    await waitForV4QueueItemEditLock(
      itemF.queueItemId,
      (state) => state.locked && state.owner === "other",
      "桌面没有显示 F 的远端编辑锁",
    );
    await sendV4PausedQueueClear("E2E_QEFM_H 清空后发送");
    await waitForV4TimelineContaining("QEFM_H_REPLY", 45_000);
    await waitForV4QueueCount(0, 30_000);
    await waitForMobileEditBar(
      mobile,
      (bar) => bar?.state === "invalid" && bar.invalidReason === "queueItemRemoved",
      "冻结项被清空后手机端没有进入失效态",
    );
    await mobileClick(mobile, TID_V4_COMPOSER_EDIT_CANCEL);
    await waitForMobileEditBar(mobile, (bar) => bar === null, "手机端取消后没有退出编辑态");

    // B09j offline: the phone edits J and then disconnects, and the lock is kept; after the desktop releases it manually the resume continues.
    await sendV4Prompt("E2E_QEFM_SLOW_3 慢慢回答");
    await waitForV4TimelineContaining("QEFM_3_STREAMING", 45_000);
    await waitForV4Pane((s) => s.canStop, "第三轮没有进入 running", 45_000);
    await sendV4Prompt("E2E_QEFM_J 断开时冻结的一条");
    await waitForV4QueueCount(1, 30_000);
    const [itemJ] = await getV4QueueItems();
    if (!itemJ) throw new Error("J 队列项不存在");
    await mobileClick(mobile, testId(TID_V4_QUEUE_ITEM_EDIT, itemJ.queueItemId));
    await waitForV4QueueItemEditLock(
      itemJ.queueItemId,
      (state) => state.locked && state.owner === "other",
      "桌面没有显示 J 的远端编辑锁",
    );
    // B09k (refresh): after the phone page refreshes it reuses the same editorId (the Web Lock is released with the old document unloading, and the new document can acquire it again),
    // finds its own leftover lock and releases it automatically; then it re-enters editing, for the duplicate-tab and disconnect steps below.
    const editorIdKey = "spark-v4-editor-id:v1";
    const editorIdBeforeReload = await mobile!.evaluate(
      (key) => sessionStorage.getItem(key),
      editorIdKey,
    );
    await mobile!.reload();
    // A refresh may restore directly to the original task, or go back to the task home page; when it is the home page, click into the same task.
    const reloadedSession = mobile!.locator(`[data-session-id="${taskId}"]`);
    const reloadedTaskItem = mobile!.getByTestId(testId(TID_TASK_ITEM, taskId)).first();
    await reloadedSession.or(reloadedTaskItem).first().waitFor({ timeout: 45_000 });
    if (!(await reloadedSession.isVisible())) {
      await reloadedTaskItem.tap();
      await reloadedSession.waitFor();
    }
    await waitForV4QueueItemEditLock(
      itemJ.queueItemId,
      (state) => state.exists && !state.locked,
      "手机刷新后没有自动释放自己的遗留锁",
    );
    expect(await mobile!.evaluate((key) => sessionStorage.getItem(key), editorIdKey)).toBe(
      editorIdBeforeReload,
    );
    await mobileClick(mobile!, testId(TID_V4_QUEUE_ITEM_EDIT, itemJ.queueItemId));
    await waitForV4QueueItemEditLock(
      itemJ.queueItemId,
      (state) => state.locked && state.owner === "other",
      "手机刷新后重新编辑 J 没有加锁",
    );
    // B09k (duplicate tab): a browser duplicating a tab copies the editorId along with sessionStorage. The duplicate must not release the original page's
    // editing lock as its own leftover lock; after a Web Lock duplicate check it takes a new id, and shows that lock as an other-side lock that can be released.
    // Remote control keeps only one online controller per device, so the duplicate takes over the connection; the original page then disconnects in this step, and nothing more is asserted on it.
    const sharedEditorId = await mobile!.evaluate(
      (key) => sessionStorage.getItem(key),
      editorIdKey,
    );
    expect(sharedEditorId).toBeTruthy();
    const duplicate = await mobileContext!.newPage();
    await duplicate.addInitScript(
      ([key, value]) => {
        if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, value);
      },
      [editorIdKey, sharedEditorId!] as const,
    );
    // The phone URL has no task route (a task is opened by an in-page click), so the duplicate, like the original page, clicks into the same task from the task home page.
    await duplicate.goto(mobile!.url());
    await duplicate.getByTestId(testId(TID_TASK_ITEM, taskId)).first().tap();
    const duplicateLock = duplicate.getByTestId(
      testId(TID_V4_QUEUE_ITEM_EDIT_LOCK, itemJ.queueItemId),
    );
    await duplicateLock.waitFor({ timeout: 45_000 });
    expect(await duplicateLock.getAttribute("data-edit-lock-owner")).toBe("other");
    await duplicate.waitForFunction(
      ([key, shared]) => {
        const current = sessionStorage.getItem(key);
        return current !== null && current !== shared;
      },
      [editorIdKey, sharedEditorId!] as const,
    );
    await mobileContext?.close();
    mobileContext = undefined;
    mobile = undefined;

    // B09l's Stop makes autoDrain=false, and "Clear queue and send" does not change it; the queue pauses after the third turn ends.
    await releaseControlledReplay("qefm-slow-3");
    await waitForV4Pane((s) => !s.canStop, "第三轮没有收口", 45_000);
    await waitForV4PausedQueueBanner(30_000);
    await expectNoUpstreamRequestForTextWithin("E2E_QEFM_J", 1_500);
    // No timeout release is used: after the phone disconnects the lock remains, and the user must release it manually.
    const stillLocked = await waitForV4QueueItemEditLock(
      itemJ.queueItemId,
      (state) => state.locked && state.owner === "other" && state.releasable,
      "手机断开后锁没有保留",
    );
    expect(stillLocked.lockText.length).toBeGreaterThan(0);
    await clickV4QueueItemReleaseEdit(itemJ.queueItemId);
    await waitForV4QueueItemEditLock(
      itemJ.queueItemId,
      (state) => state.exists && !state.locked && state.editAction,
      "桌面手动解除后锁没有消失",
    );
    await clickV4PausedQueueResume();
    await waitForV4TimelineContaining("QEFM_J_REPLY", 45_000);
    await waitForV4QueueCount(0, 30_000);
  });

  async function openMobileTask(taskId: string): Promise<Page> {
    const pairingUrl = await obtainUnreadPairingUrl(
      new URL(process.env.SPARK_WEB_REMOTE_CONTROL_URL!).origin,
    );
    webBrowser = await chromium.launch({
      ...(process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE
        ? { executablePath: process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE }
        : { channel: "chrome" }),
      headless: true,
      args: process.env.SPARK_E2E_BROWSER_NO_PROXY === "1" ? ["--no-proxy-server"] : [],
    });
    mobileContext = await webBrowser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: "zh-CN",
    });
    await seedMobileFixtureLogin(mobileContext);
    const page = await mobileContext.newPage();
    await openMobilePairingPage(page, pairingUrl, {
      artifactDir: process.env.SPARK_E2E_ARTIFACT_DIR!,
      caseMarker: CASE_MARKER,
      phase: "pair",
      readySelector: `[data-testid="${testId(TID_TASK_ITEM, taskId)}"]`,
    });
    await page.getByTestId(testId(TID_TASK_ITEM, taskId)).first().tap();
    await page.locator(`[data-session-id="${taskId}"]`).waitFor();
    return page;
  }
});

/** Queue row actions are always shown on a touch screen; a DOM click goes through React onClick, like the desktop clickTestIdByDom. */
async function mobileClick(page: Page, testIdValue: string) {
  await page.waitForFunction(
    (value) => {
      const button = document.querySelector<HTMLButtonElement>(`[data-testid="${value}"]`);
      if (!button || button.disabled) return false;
      button.click();
      return true;
    },
    testIdValue,
    { timeout: 30_000 },
  );
}

function readMobileEditBar(page: Page): Promise<MobileEditBar | null> {
  return page.evaluate((barTestId) => {
    const bar = document.querySelector<HTMLElement>(`[data-testid="${barTestId}"]`);
    if (!bar) return null;
    return {
      kind: bar.getAttribute("data-edit-target-kind"),
      targetId: bar.getAttribute("data-edit-target-id"),
      state: bar.getAttribute("data-edit-state"),
      invalidReason: bar.getAttribute("data-edit-invalid-reason"),
    };
  }, TID_V4_COMPOSER_EDIT_BAR);
}

async function waitForMobileEditBar(
  page: Page,
  predicate: (bar: MobileEditBar | null) => boolean,
  timeoutMsg: string,
) {
  let latest: MobileEditBar | null = null;
  try {
    await browser.waitUntil(
      async () => {
        latest = await readMobileEditBar(page);
        return predicate(latest);
      },
      { timeout: 30_000, timeoutMsg },
    );
  } catch (error) {
    throw new Error(`${timeoutMsg}: ${JSON.stringify(latest)}`, { cause: error });
  }
}
