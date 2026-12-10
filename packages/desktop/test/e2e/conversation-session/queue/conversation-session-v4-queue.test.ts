import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openMobilePairingPage, seedMobileFixtureLogin } from "#e2e/helpers/mobile-pairing";
import { obtainUnreadPairingUrl, showMobileTaskHome } from "#e2e/helpers/web-remote-unread";
import {
  expectQueueFreezeEditWithoutFlash,
  finishQueueEditVisualProbe,
  startQueueEditVisualProbe,
} from "#e2e/helpers/queue-edit-visual";
// M4 gate: single queue item management + B09 frozen editing (docs/ui/composer-edit-mode.md).
// Evidence layer L3: sendText enqueues during a running turn -> QueuePanel -> on edit lockQueueItemEdit freezes in place ->
// the composer stashes the original draft and loads text + AttachmentRef[] -> send goes through editQueueItem to replace in place (ID unchanged)
// or cancel unlocks; both paths restore the original draft. Delete and reorder still return to the CLI authoritative projection.
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  clickV4ComposerEditCancel,
  getV4QueueItemEditLock,
  waitForV4ComposerEditClosed,
  waitForV4ComposerEditState,
  waitForV4QueueItemEditLock,
} from "#e2e/helpers/v4-composer-edit";
import {
  clickV4Stop,
  clickV4QueueItemDelete,
  dragV4QueueItemOnto,
  clickV4QueueItemEdit,
  getV4ComposerAttachments,
  getV4ComposerText,
  getV4PaneSnapshot,
  getV4QueueItems,
  isV4ComposerFocused,
  prepareV4ConversationE2E,
  pasteV4ComposerImageAttachment,
  sendV4Prompt,
  setV4ComposerText,
  waitForV4ComposerText,
  waitForV4Pane,
  waitForV4QueueCount,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("v4 M4/B09 门禁：queue 单项管理与冻结编辑", () => {
  afterEach(async () => {
    const snapshot = await getV4PaneSnapshot();
    if (!snapshot.canStop) return;
    // Fix reason: the controlled stream survives across cases for 45 seconds; without an active stop the previous
    // active runtime would run in parallel with the next draft, and drain a leftover queue at the end, polluting the model/fixture.
    await clickV4Stop();
    await waitForV4Pane((next) => !next.canStop, "queue operation case 收尾 stop 没有完成", 30000);
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("running 中入队一条 → QueuePanel 显示 → 删除 → 队列清空", async () => {
    await prepareV4ConversationE2E();

    // First turn: a controllable slow stream, kept running
    await sendV4Prompt("E2E_V4_QUEUE_SLOW 慢慢回答");
    await waitForV4TimelineContaining("V4_QUEUE_STREAMING", 45000);
    await waitForV4Pane(
      (s) => s.canStop && s.sessionId !== "draft" && s.sessionId !== null,
      "首轮没有进入 running（canStop）",
      45000,
    );

    // Send a second one while running -> enqueued
    await sendV4Prompt("E2E_V4_QUEUE_ITEM 排队的问题");
    await waitForV4QueueCount(1, 30000);
    const before = await getV4QueueItems();
    expect(before).toHaveLength(1);
    expect(before[0]!.text).toContain("E2E_V4_QUEUE_ITEM");

    // Delete this queue item -> the queue is cleared
    const clicked = await clickV4QueueItemDelete(before[0]!.queueItemId);
    expect(clicked).toBe(true);
    await waitForV4QueueCount(0, 30000);
    expect(await getV4QueueItems()).toHaveLength(0);
  });

  it("B09/B09b/B09e：带图片入队 → 有草稿时编辑 → 原位冻结 → 修改后发送原地替换并恢复草稿", async () => {
    await prepareV4ConversationE2E();

    await sendV4Prompt("E2E_V4_QUEUE_SLOW 慢慢回答");
    await waitForV4TimelineContaining("V4_QUEUE_STREAMING", 45000);
    await waitForV4Pane(
      (s) => s.canStop && s.sessionId !== "draft" && s.sessionId !== null,
      "首轮没有进入 running（canStop）",
      45000,
    );

    await pasteV4ComposerImageAttachment("e2e-queue-edit.png");
    await sendV4Prompt("E2E_V4_QUEUE_ITEM 排队原文");
    await waitForV4QueueCount(1, 30000);
    const before = await getV4QueueItems();
    expect(before[0]!.text).toContain("排队原文");
    const queueItemId = before[0]!.queueItemId;

    // B09: a composer that already has a draft can also edit; the draft is stashed by the edit state, and no conflict is prompted any more.
    await setV4ComposerText("保留现有草稿");

    // Click twice in the same event loop, to verify the operation lock during the lock request takes effect before the React re-render,
    // and the edit state is entered only once.
    // B09g: start per-frame sampling before a single click, and verify that between locking -> the local placeholder it does not return to a normal row or remount the queue.
    await browser.execute(startQueueEditVisualProbe, queueItemId);
    const clicked = await clickV4QueueItemEdit(queueItemId, 2);
    expect(clicked).toBe(true);
    await waitForV4ComposerEditState(
      (state) =>
        state?.kind === "queueItem" &&
        state.targetId === queueItemId &&
        state.state === "editing" &&
        state.hasCancel,
      "queue 项没有进入 composer 编辑态",
      30000,
    );
    // The queue item stays in place, shows "Editing below", and hides this row's actions.
    const locked = await waitForV4QueueItemEditLock(
      queueItemId,
      (state) => state.locked && state.owner === "self",
      "queue 项没有原位冻结",
    );
    expect(locked.lockText.length).toBeGreaterThan(0);
    expect(locked.editAction).toBe(false);
    expect(locked.deleteAction).toBe(false);
    expect(locked.sendNowAction).toBe(false);
    expect(await getV4QueueItems()).toHaveLength(1);

    await browser.waitUntil(
      async () => {
        const text = await getV4ComposerText();
        const attachments = await getV4ComposerAttachments();
        return (
          text === "E2E_V4_QUEUE_ITEM 排队原文" &&
          attachments.length === 1 &&
          // Bug reason: a media ref loaded from the queue does not rebuild a local object URL, and the thumbnail may show only the
          // image fallback icon; verifying the filename with innerText would misjudge an attachment as loaded and ready.
          attachments[0]?.uploadStatus === "ready"
        );
      },
      { timeout: 30000, timeoutMsg: "编辑态没有完整载入队列项文本与附件" },
    );
    const visual = await browser.execute(finishQueueEditVisualProbe);
    await saveVisualEvidence("attachment", visual);
    expectQueueFreezeEditWithoutFlash(visual, {
      initialComposerText: "保留现有草稿",
      loadedText: "E2E_V4_QUEUE_ITEM 排队原文",
    });
    expect(await isV4ComposerFocused()).toBe(true);

    await sendV4Prompt("E2E_V4_QUEUE_ITEM 编辑后重新提交");
    await waitForV4ComposerEditClosed("editQueueItem 成功后没有退出编辑态", 30000);
    await browser.waitUntil(
      async () => {
        const items = await getV4QueueItems();
        return items.length === 1 && items[0]!.text.includes("编辑后重新提交");
      },
      { timeout: 30000, timeoutMsg: "editQueueItem 没有原地替换队列项内容" },
    );
    const after = await getV4QueueItems();
    // B09e: replace in place, with queueItemId and position unchanged.
    expect(after[0]?.queueItemId).toBe(queueItemId);
    expect((await getV4QueueItemEditLock(queueItemId)).locked).toBe(false);
    // After leaving the edit state, restore the original draft from before entering.
    await waitForV4ComposerText("保留现有草稿", "editQueueItem 成功后没有恢复原草稿", 15000);
    expect(await getV4ComposerAttachments()).toHaveLength(0);
  });

  for (const [label, text, theme, held] of [
    ["short", "E2E_V4_QUEUE_ITEM 排队原文", "zai-light", false],
    ["multiline", "E2E_V4_QUEUE_ITEM 第一行\n第二行\n第三行\n第四行\n第五行", "zai-dark", true],
  ] as const) {
    it(`B09g：单条队列冻结编辑不闪动：${label} / ${theme} / ${held ? "held" : "running"}`, async () => {
      await prepareV4ConversationE2E();
      await browser.execute(setQueueTestTheme, theme);
      await sendV4Prompt("E2E_V4_QUEUE_SLOW 慢慢回答");
      await waitForV4TimelineContaining("V4_QUEUE_STREAMING", 45000);
      await sendV4Prompt(text);
      await waitForV4QueueCount(1, 30000);
      if (held) {
        await clickV4Stop();
        await waitForV4Pane((snapshot) => !snapshot.canStop, "held queue stop", 30000);
      }
      const [item] = await getV4QueueItems();
      await browser.execute(startQueueEditVisualProbe, item!.queueItemId);
      expect(await clickV4QueueItemEdit(item!.queueItemId)).toBe(true);
      await waitForV4QueueItemEditLock(
        item!.queueItemId,
        (state) => state.locked && state.owner === "self",
        "单条队列项没有原位冻结",
      );
      await waitForV4ComposerText(text, "单条队列编辑态没有载入原文");
      const visual = await browser.execute(finishQueueEditVisualProbe);
      await saveVisualEvidence(label, visual);
      expectQueueFreezeEditWithoutFlash(visual, { initialComposerText: "", loadedText: text });
      expect(await isV4ComposerFocused()).toBe(true);
      expect(await getV4QueueItems()).toHaveLength(1);
      // After cancelling, unlock and restore an empty draft, so afterEach can stop the slow stream.
      await clickV4ComposerEditCancel();
      await waitForV4ComposerEditClosed("单条队列取消编辑后没有退出编辑态");
    });
  }

  it("B09g：手机单条队列冻结编辑不闪动，深浅主题及桌面草稿隔离", async function () {
    this.timeout(180000);
    await prepareV4ConversationE2E();
    await sendV4Prompt("E2E_V4_QUEUE_SLOW 慢慢回答");
    await waitForV4TimelineContaining("V4_QUEUE_STREAMING", 45000);
    const taskId = (await getV4PaneSnapshot()).sessionId;
    await clickV4Stop();
    await waitForV4Pane((snapshot) => !snapshot.canStop, "手机配对前停止首轮", 30000);
    const endpoint = process.env.SPARK_WEB_REMOTE_CONTROL_URL;
    if (!endpoint || !taskId) throw new Error("缺少手机 fixture / task");
    const pairingUrl = await obtainUnreadPairingUrl(new URL(endpoint).origin);
    const executablePath = process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE;
    const chrome = await chromium.launch({
      ...(executablePath ? { executablePath } : { channel: "chrome" }),
      headless: true,
    });
    try {
      const context = await chrome.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        locale: "zh-CN",
      });
      // WDIO injects this build helper automatically and Playwright has none; it lets the nested callbacks in the shared sampling function run serialized.
      await context.addInitScript({
        content:
          'globalThis.__name = (target, value) => Object.defineProperty(target, "name", { value, configurable: true });',
      });
      await seedMobileFixtureLogin(context);
      const page = await context.newPage();
      await openMobilePairingPage(page, pairingUrl, {
        artifactDir,
        caseMarker: "B09g",
        phase: "pairing",
        readySelector: '[data-testid="sidebar"], [data-mobile-page="chat"]',
      });
      await showMobileTaskHome(page);
      const toggles = page.getByTestId("virtual-project-toggle");
      for (let i = 0; i < (await toggles.count()); i++) {
        const toggle = toggles.nth(i);
        if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      }
      await page.getByTestId(`task-item-${taskId}`).first().click();
      // Pairing time must not consume the controlled stream's run window.
      await sendV4Prompt("E2E_V4_QUEUE_SLOW 慢慢回答");
      await waitForV4Pane((snapshot) => snapshot.canStop, "手机编辑前启动慢流", 30000);
      for (const theme of ["zai-light", "zai-dark"] as const) {
        await page.evaluate(setQueueTestTheme, theme);
        const text = `E2E_V4_QUEUE_ITEM ${theme}\n第二行\n第三行`;
        await sendV4Prompt(text);
        await waitForV4QueueCount(1, 30000);
        const [item] = await getV4QueueItems();
        const edit = page.getByTestId(`v4-queue-item-edit-${item!.queueItemId}`);
        await edit.waitFor();
        // A frozen edit started on the phone enters only the phone composer; the desktop original draft must not be overwritten.
        await setV4ComposerText("desktop draft stays local");
        await page.evaluate(startQueueEditVisualProbe, item!.queueItemId);
        await edit.click();
        await page.waitForFunction((expected) => {
          const element = document.querySelector<HTMLElement>(
            '[data-testid="v4-composer-input"]',
          ) as (HTMLElement & { __zcodeLexicalInputE2E?: { getText(): string } }) | null;
          return element?.__zcodeLexicalInputE2E?.getText() === expected;
        }, text);
        await page
          .locator(`[data-queue-item-id="${item!.queueItemId}"][data-edit-locked="true"]`)
          .waitFor();
        const visual = await page.evaluate(finishQueueEditVisualProbe);
        await saveVisualEvidence(`mobile-${theme}`, visual);
        expectQueueFreezeEditWithoutFlash(visual, { initialComposerText: "", loadedText: text });
        // The desktop sees the lock held by another device, and its own draft is unchanged.
        await waitForV4QueueItemEditLock(
          item!.queueItemId,
          (state) => state.locked && state.owner === "other",
          "桌面没有显示手机持有的编辑锁",
        );
        expect(await getV4ComposerText()).toBe("desktop draft stays local");
        // The phone cancels the edit and releases the lock, then deletes this round's queue item, and the next topic starts again from a single-item queue.
        await page.getByTestId("v4-composer-edit-cancel").click();
        await waitForV4QueueItemEditLock(
          item!.queueItemId,
          (state) => state.exists && !state.locked,
          "手机取消后锁没有释放",
        );
        expect(await clickV4QueueItemDelete(item!.queueItemId)).toBe(true);
        await waitForV4QueueCount(0, 30000);
        await setV4ComposerText("");
      }
    } finally {
      await chrome.close();
    }
  });

  it("B09n：编辑中点取消 → 解锁并恢复原草稿，队列内容与位置不变", async () => {
    await prepareV4ConversationE2E();

    await sendV4Prompt("E2E_V4_QUEUE_SLOW 慢慢回答");
    await waitForV4TimelineContaining("V4_QUEUE_STREAMING", 45000);
    await waitForV4Pane(
      (s) => s.canStop && s.sessionId !== "draft" && s.sessionId !== null,
      "首轮没有进入 running（canStop）",
      45000,
    );

    await sendV4Prompt("E2E_V4_QUEUE_ITEM 第一条问题");
    await waitForV4QueueCount(1, 30000);
    await sendV4Prompt("E2E_V4_QUEUE_ITEM 取消编辑的问题");
    await waitForV4QueueCount(2, 30000);
    const before = await getV4QueueItems();
    const target = before[1]!;
    await setV4ComposerText("保留现有草稿");

    expect(await clickV4QueueItemEdit(target.queueItemId)).toBe(true);
    await waitForV4ComposerEditState(
      (state) => state?.kind === "queueItem" && state.targetId === target.queueItemId,
      "queue 项没有进入 composer 编辑态",
      30000,
    );
    await waitForV4ComposerText(
      "E2E_V4_QUEUE_ITEM 取消编辑的问题",
      "编辑态没有载入队列项原文",
      15000,
    );
    await setV4ComposerText("E2E_V4_QUEUE_ITEM 改了但取消");

    await clickV4ComposerEditCancel();
    await waitForV4ComposerEditClosed("取消后没有退出编辑态");
    await waitForV4ComposerText("保留现有草稿", "取消后没有恢复原草稿", 15000);
    await waitForV4QueueItemEditLock(
      target.queueItemId,
      (state) => !state.locked && state.editAction && state.deleteAction,
      "取消后队列项没有解锁",
    );
    const after = await getV4QueueItems();
    expect(after.map((item) => item.queueItemId)).toEqual(before.map((item) => item.queueItemId));
    expect(after[1]!.text).toContain("取消编辑的问题");
    expect(after[1]!.text).not.toContain("改了但取消");
  });

  it("running 中入队两条 → 拖拽第二条到第一条 → 顺序互换（reorderQueueItem）", async () => {
    await prepareV4ConversationE2E();

    await sendV4Prompt("E2E_V4_QUEUE_SLOW 慢慢回答");
    await waitForV4TimelineContaining("V4_QUEUE_STREAMING", 45000);
    await waitForV4Pane(
      (s) => s.canStop && s.sessionId !== "draft" && s.sessionId !== null,
      "首轮没有进入 running（canStop）",
      45000,
    );

    // Enqueue two in turn while running
    await sendV4Prompt("E2E_V4_QUEUE_ITEM 第一条问题");
    await waitForV4QueueCount(1, 30000);
    await sendV4Prompt("E2E_V4_QUEUE_ITEM 第二条问题");
    await waitForV4QueueCount(2, 30000);

    const before = await getV4QueueItems();
    expect(before).toHaveLength(2);
    expect(before[0]!.text).toContain("第一条问题");
    expect(before[1]!.text).toContain("第二条问题");
    const secondId = before[1]!.queueItemId;

    // A drag sends only reorderQueueItem; the order update must come from the CLI projection flowing back.
    await dragV4QueueItemOnto(secondId, before[0]!.queueItemId);
    await browser.waitUntil(
      async () => {
        const items = await getV4QueueItems();
        return items.length === 2 && items[0]!.queueItemId === secondId;
      },
      { timeout: 30000, timeoutMsg: "第二条没有拖拽到队首" },
    );
    const after = await getV4QueueItems();
    expect(after).toHaveLength(2);
    expect(after[0]!.queueItemId).toBe(secondId);
    expect(after[0]!.text).toContain("第二条问题");
    expect(after[1]!.text).toContain("第一条问题");
  });
});

const artifactDir = resolve(process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/queue-edit");

async function saveVisualEvidence(label: string, samples: unknown) {
  await mkdir(artifactDir, { recursive: true });
  await writeFile(
    resolve(artifactDir, `queue-edit-${label}.json`),
    JSON.stringify(samples, null, 2),
  );
}

function setQueueTestTheme(theme: string) {
  const actions = (window as Window & { __testActions?: { setTheme(theme: string): void } })
    .__testActions;
  if (!actions) throw new Error("缺少主题测试入口");
  actions.setTheme(theme);
}
