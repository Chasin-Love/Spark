// Composer edit-mode E2E primitives (docs/ui/composer-edit-mode.md).
// Editing the last message and editing a queued message both reuse the bottom composer: state reads the data-* of TID_V4_COMPOSER_EDIT_BAR,
// and the in-place placeholder reads TID_V4_EDIT_IN_COMPOSER_HINT / TID_V4_QUEUE_ITEM_EDIT_LOCK.
// This file depends only on desktop-app and test-ids, so v4-conversation.ts can reuse it without a dependency cycle.
import {
  TID_CONFIRM_DIALOG_CONFIRM,
  TID_V4_COMPOSER,
  TID_V4_COMPOSER_EDIT_APPLY_QUEUE_DIALOG,
  TID_V4_COMPOSER_EDIT_BAR,
  TID_V4_COMPOSER_EDIT_CANCEL,
  TID_V4_COMPOSER_EDIT_SWITCH_DIALOG,
  TID_V4_EDIT,
  TID_V4_EDIT_IN_COMPOSER_HINT,
  TID_V4_QUEUE_ITEM_EDIT,
  TID_V4_QUEUE_ITEM_EDIT_LOCK,
  TID_V4_QUEUE_ITEM_RELEASE_EDIT,
  testId,
} from "@spark/shared/test-ids";
import { clickTestIdByDom } from "./desktop-app.js";

export type V4ComposerEditTargetKind = "userQuery" | "queueItem";

export interface V4ComposerEditState {
  kind: V4ComposerEditTargetKind | null;
  targetId: string | null;
  state: "editing" | "invalid" | null;
  invalidReason: string | null;
  text: string;
  hasCancel: boolean;
}

/** Read the composer edit-mode status bar; returns null when not in edit mode. */
export function getV4ComposerEditState(): Promise<V4ComposerEditState | null> {
  return browser.execute(
    (barTestId, cancelTestId) => {
      const bar = document.querySelector<HTMLElement>(`[data-testid="${barTestId}"]`);
      if (!bar) return null;
      const kind = bar.getAttribute("data-edit-target-kind");
      const state = bar.getAttribute("data-edit-state");
      return {
        kind: kind === "userQuery" || kind === "queueItem" ? kind : null,
        targetId: bar.getAttribute("data-edit-target-id"),
        state: state === "editing" || state === "invalid" ? state : null,
        invalidReason: bar.getAttribute("data-edit-invalid-reason"),
        text: (bar.innerText || "").replace(/\u00a0/g, " ").trim(),
        hasCancel: Boolean(bar.querySelector(`[data-testid="${cancelTestId}"]`)),
      };
    },
    TID_V4_COMPOSER_EDIT_BAR,
    TID_V4_COMPOSER_EDIT_CANCEL,
  );
}

export async function waitForV4ComposerEditState(
  predicate: (state: V4ComposerEditState | null) => boolean,
  timeoutMsg: string,
  timeout = 15000,
): Promise<V4ComposerEditState | null> {
  let latest: V4ComposerEditState | null = null;
  try {
    await browser.waitUntil(
      async () => {
        latest = await getV4ComposerEditState();
        return predicate(latest);
      },
      { timeout, timeoutMsg },
    );
  } catch (error) {
    throw new Error(`${timeoutMsg}: ${JSON.stringify(latest)}`, { cause: error });
  }
  return latest;
}

/** Wait for the composer to leave edit mode (status bar disappears). */
export async function waitForV4ComposerEditClosed(timeoutMsg: string, timeout = 15000) {
  await waitForV4ComposerEditState((state) => state === null, timeoutMsg, timeout);
}

/** Click the status bar's 「取消」 ("Cancel"). Edit mode does not support Esc cancel, so this only uses the button. */
export async function clickV4ComposerEditCancel() {
  await clickTestIdByDom(TID_V4_COMPOSER_EDIT_CANCEL, {
    timeout: 15000,
    timeoutMsg: "composer 编辑态没有可点击的取消按钮",
  });
}

/** When the target is switched mid-edit with changes present, confirm the discard and switch. */
export async function confirmV4ComposerEditSwitch() {
  await clickTestIdByDom(TID_CONFIRM_DIALOG_CONFIRM, {
    timeout: 15000,
    timeoutMsg: "composer 编辑态切换确认弹窗没有出现确认按钮",
  });
}

/** After an edit submit, the "apply to all queued messages too?" popup appears; returns its visible text. */
export async function waitForV4ComposerEditApplyQueueDialog(timeout = 15000): Promise<string> {
  let text = "";
  await browser.waitUntil(
    async () => {
      text = await browser.execute((dialogTestId) => {
        const dialog = document.querySelector<HTMLElement>(`[data-testid="${dialogTestId}"]`);
        return dialog ? (dialog.innerText || "").trim() : "";
      }, TID_V4_COMPOSER_EDIT_APPLY_QUEUE_DIALOG);
      return text.length > 0;
    },
    { timeout, timeoutMsg: "编辑提交后没有出现「应用于所有排队消息」弹窗" },
  );
  return text;
}

/** Choose 「应用到排队消息」 ("Apply to queued messages"), the popup's confirm button. */
export async function confirmV4ComposerEditApplyQueue() {
  await clickTestIdByDom(TID_CONFIRM_DIALOG_CONFIRM, {
    timeout: 15000,
    timeoutMsg: "「应用于所有排队消息」弹窗没有出现确认按钮",
  });
}

export function hasV4ComposerEditSwitchDialog(): Promise<boolean> {
  return browser.execute(
    (dialogTestId) => Boolean(document.querySelector(`[data-testid="${dialogTestId}"]`)),
    TID_V4_COMPOSER_EDIT_SWITCH_DIALOG,
  );
}

/** The edited user row's placeholder and edit-entry state. */
export function getV4UserRowEditHint(
  rowId: string,
): Promise<{ hint: boolean; hintText: string; editAction: boolean }> {
  return browser.execute(
    (hintTestId, editTestId) => {
      const hint = document.querySelector<HTMLElement>(`[data-testid="${hintTestId}"]`);
      return {
        hint: Boolean(hint),
        hintText: (hint?.innerText || "").trim(),
        editAction: Boolean(document.querySelector(`[data-testid="${editTestId}"]`)),
      };
    },
    testId(TID_V4_EDIT_IN_COMPOSER_HINT, rowId),
    testId(TID_V4_EDIT, rowId),
  );
}

export async function clickV4UserRowEditHint(rowId: string) {
  await clickTestIdByDom(testId(TID_V4_EDIT_IN_COMPOSER_HINT, rowId), {
    timeout: 15000,
    timeoutMsg: `user 行没有「正在下方编辑」占位: rowId=${rowId}`,
  });
}

export interface V4QueueItemEditLockState {
  exists: boolean;
  locked: boolean;
  owner: "self" | "other" | null;
  lockText: string;
  releasable: boolean;
  editAction: boolean;
  deleteAction: boolean;
  sendNowAction: boolean;
}

/** Read a queue item's edit-lock projection and action entries. */
export function getV4QueueItemEditLock(queueItemId: string): Promise<V4QueueItemEditLockState> {
  return browser.execute(
    (id, lockTestId, releaseTestId) => {
      const item = document.querySelector<HTMLElement>(`li[data-queue-item-id="${id}"]`);
      const lock = document.querySelector<HTMLElement>(`[data-testid="${lockTestId}"]`);
      const owner = lock?.getAttribute("data-edit-lock-owner");
      const enabled = (testIdValue: string) => {
        const button = document.querySelector<HTMLButtonElement>(`[data-testid="${testIdValue}"]`);
        return Boolean(
          button && !button.disabled && button.getAttribute("aria-disabled") !== "true",
        );
      };
      return {
        exists: Boolean(item),
        locked: item?.getAttribute("data-edit-locked") === "true",
        owner: owner === "self" || owner === "other" ? owner : null,
        lockText: (lock?.innerText || "").trim(),
        releasable: enabled(releaseTestId),
        editAction: enabled(`v4-queue-item-edit-${id}`),
        deleteAction: enabled(`v4-queue-item-delete-${id}`),
        sendNowAction: enabled(`v4-queue-item-send-now-${id}`),
      };
    },
    queueItemId,
    testId(TID_V4_QUEUE_ITEM_EDIT_LOCK, queueItemId),
    testId(TID_V4_QUEUE_ITEM_RELEASE_EDIT, queueItemId),
  );
}

export async function waitForV4QueueItemEditLock(
  queueItemId: string,
  predicate: (state: V4QueueItemEditLockState) => boolean,
  timeoutMsg: string,
  timeout = 30000,
): Promise<V4QueueItemEditLockState> {
  let latest: V4QueueItemEditLockState | null = null;
  try {
    await browser.waitUntil(
      async () => {
        latest = await getV4QueueItemEditLock(queueItemId);
        return predicate(latest);
      },
      { timeout, timeoutMsg },
    );
  } catch (error) {
    throw new Error(`${timeoutMsg}: ${JSON.stringify(latest)}`, { cause: error });
  }
  if (!latest) throw new Error(`${timeoutMsg}: queue 项编辑锁状态为空`);
  return latest;
}

/** When another window or device holds the lock, manually 「解除」 ("release"). */
export async function clickV4QueueItemReleaseEdit(queueItemId: string) {
  await clickTestIdByDom(testId(TID_V4_QUEUE_ITEM_RELEASE_EDIT, queueItemId), {
    timeout: 15000,
    timeoutMsg: `queue 项没有可点击的解除按钮: ${queueItemId}`,
  });
}

/**
 * Click the latest user query's edit entry, wait for the composer to enter the userQuery edit mode, and return the rowId.
 * Fix reason (same root cause as in the inline-edit era): compact success projects the success marker first, then cleans up active
 * work; between the two frames the old edit action may be briefly visible and then withdrawn when canEdit settles. This retries
 * the click only while the entry still exists, and the success criterion is the status bar entering editing, not "the button was clicked".
 */
export async function openLatestV4UserQueryEditInComposer(timeout = 15000): Promise<string> {
  let lastClickedRowId: string | null = null;
  let lastClickedAt = 0;
  let rowId: string | null = null;
  await browser.waitUntil(
    async () => {
      const state = await getV4ComposerEditState();
      if (state?.kind === "userQuery" && state.state === "editing" && state.targetId) {
        rowId = state.targetId;
        return true;
      }
      const actionRowId = await browser.execute((editPrefix) => {
        const pattern = new RegExp(`^${editPrefix}-(\\d+)$`);
        const action = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]"))
          .filter((candidate) => pattern.test(candidate.dataset.testid ?? ""))
          .at(-1);
        return pattern.exec(action?.dataset.testid ?? "")?.[1] ?? null;
      }, TID_V4_EDIT);
      if (!actionRowId) return false;
      const now = Date.now();
      if (lastClickedRowId !== actionRowId || now - lastClickedAt >= 500) {
        lastClickedRowId = actionRowId;
        lastClickedAt = now;
        await clickTestIdByDom(testId(TID_V4_EDIT, actionRowId), {
          timeout: 2000,
          timeoutMsg: `v4 编辑按钮在 projection 收口时消失: rowId=${actionRowId}`,
        }).catch(() => undefined);
      }
      return false;
    },
    { timeout, interval: 100, timeoutMsg: "latest user query 没有进入 composer 编辑态" },
  );
  if (!rowId) throw new Error("latest user query 编辑态缺少 rowId");
  return rowId;
}

/** Click a user row's edit entry (by rowId) and wait for the composer to enter that row's edit mode. */
export async function openV4UserQueryEditInComposer(rowId: string, timeout = 15000) {
  await clickTestIdByDom(testId(TID_V4_EDIT, rowId), {
    timeout,
    timeoutMsg: `user 行没有可点击的编辑按钮: rowId=${rowId}`,
  });
  await waitForV4ComposerEditState(
    (state) => state?.kind === "userQuery" && state.targetId === rowId && state.state === "editing",
    `user 行没有进入 composer 编辑态: rowId=${rowId}`,
    timeout,
  );
}

/** Click a queue item's edit entry and wait for the composer to enter the queueItem edit mode after lock accepted. */
export async function openV4QueueItemEditInComposer(queueItemId: string, timeout = 30000) {
  await clickTestIdByDom(testId(TID_V4_QUEUE_ITEM_EDIT, queueItemId), {
    timeout: 15000,
    timeoutMsg: `queue 项没有可点击的编辑按钮: ${queueItemId}`,
  });
  await waitForV4ComposerEditState(
    (state) =>
      state?.kind === "queueItem" && state.targetId === queueItemId && state.state === "editing",
    `queue 项没有进入 composer 编辑态: ${queueItemId}`,
    timeout,
  );
}

/** Delete the index-th attachment in the composer (edit mode and normal drafts share the same attachment list). */
export async function removeV4ComposerAttachmentAt(index: number) {
  const removed = await browser.execute(
    (composerTestId, targetIndex) => {
      const composer = document.querySelector<HTMLElement>(`[data-testid="${composerTestId}"]`);
      const buttons = Array.from(
        composer?.querySelectorAll<HTMLButtonElement>("[data-composer-attachment-remove]") ?? [],
      );
      const button = buttons[targetIndex];
      button?.click();
      return Boolean(button);
    },
    TID_V4_COMPOSER,
    index,
  );
  if (!removed) throw new Error(`composer 没有第 ${index} 个附件删除按钮`);
}
