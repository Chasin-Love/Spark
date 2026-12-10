// PV4-06 × C07 pending: after the provider fails before the first token, the persisted transcript must
// cold-hydrate an addressable latest user row; the edit submit must hit the same transcript messageId.
import { TID_V4_EDIT, TID_V4_ROW } from "@spark/shared/test-ids";
import { clearAppData, waitForDefaultWorkspaceReady } from "#e2e/helpers/desktop-app";
import { waitForUpstreamNetworkCapture } from "#e2e/helpers/upstream-capture";
import { openV4UserQueryEditInComposer } from "#e2e/helpers/v4-composer-edit";
import {
  clickV4Send,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  setV4ComposerText,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const FAIL_MARKER = "E2E_V4_COLD_FAILED_EDIT_SOURCE";
const RERUN_MARKER = "E2E_V4_COLD_FAILED_EDIT_RERUN";
const RERUN_REPLY = "E2E_V4_COLD_FAILED_EDIT_OK";

describe("PV4-06 cold hydration：首 token 前失败后编辑 latest user", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("provider 首 token 前失败 → CLI 重启 cold resume → edit 发送成功", async function () {
    this.timeout(240000);
    await prepareV4ConversationE2E();

    const runId = Date.now();
    const failingPrompt = `${FAIL_MARKER}_${runId}: fail before the first assistant token.`;
    await sendV4Prompt(failingPrompt);
    await waitForV4TimelineContaining(failingPrompt, 30000);

    const failureRequest = await waitForUpstreamNetworkCapture(FAIL_MARKER);
    expect(failureRequest.statusCode).toBe(400);
    const settled = await waitForV4Pane(
      (snapshot) =>
        snapshot.sessionId !== null &&
        snapshot.sessionId !== "draft" &&
        !snapshot.canStop &&
        snapshot.timelineText.includes(FAIL_MARKER),
      "首 token 前 provider failure 没有保留 user row 并收口",
      60000,
    );
    const sessionId = settled.sessionId;
    if (!sessionId || sessionId === "draft") {
      throw new Error(`failure 后没有真实 sessionId: ${JSON.stringify(settled)}`);
    }

    // browser.reloadSession restarts Electron, host and CLI. The event memory disappears with the CLI,
    // and recovery can only rely on persisted message/part → transcript hydration, and cannot be caught by a live snapshot.
    await reloadAppAndRestoreV4Session(sessionId);
    await waitForV4TimelineContaining(FAIL_MARKER, 30000);

    // The entry comes from row.actions.canEdit of the cold projection; a successful submit also proves the command target
    // can be atomically resolved from that row back to the persisted transcript messageId.
    const rowId = await waitForEditableV4Row(FAIL_MARKER);
    await openV4UserQueryEditInComposer(rowId);
    const rerunPrompt = `${RERUN_MARKER}_${runId}: reply with ${RERUN_REPLY}.`;
    await setV4ComposerText(rerunPrompt);
    await clickV4Send();

    const rerunRequest = await waitForUpstreamNetworkCapture(RERUN_MARKER);
    expect(rerunRequest.statusCode).toBe(200);
    await waitForV4TimelineContaining(RERUN_REPLY, 60000);
    const completed = await waitForV4Pane(
      (snapshot) =>
        !snapshot.canStop &&
        snapshot.timelineText.includes(rerunPrompt) &&
        snapshot.timelineText.includes(RERUN_REPLY) &&
        !snapshot.timelineText.includes(failingPrompt),
      "cold hydrated user edit 已发请求但没有完成重跑",
      60000,
    );
    expect(completed.sessionId).toBe(sessionId);
    // If edit were wrongly routed as ordinary sendText, the old query would be kept; here it must
    // prove that the cold row resolves to the original transcript messageId and executes rewind/rerun.
    expect(completed.timelineText).toContain(rerunPrompt);
    expect(completed.timelineText).not.toContain(failingPrompt);
  });
});

async function waitForEditableV4Row(marker: string) {
  let rowId: string | null = null;
  await browser.waitUntil(
    async () => {
      rowId = await browser.execute(
        (expectedMarker, rowPrefix, editPrefix) => {
          const rows = Array.from(
            document.querySelectorAll<HTMLElement>(`[data-testid^="${rowPrefix}-"]`),
          );
          const row = rows.find((candidate) => candidate.innerText.includes(expectedMarker));
          const edit = row?.querySelector<HTMLElement>(`[data-testid^="${editPrefix}-"]`);
          const editTestId = edit?.dataset.testid ?? "";
          return editTestId.startsWith(`${editPrefix}-`)
            ? editTestId.slice(editPrefix.length + 1)
            : null;
        },
        marker,
        TID_V4_ROW,
        TID_V4_EDIT,
      );
      return Boolean(rowId);
    },
    {
      timeout: 30000,
      timeoutMsg: `cold hydrated latest user row 没有权威 canEdit action: ${marker}`,
    },
  );
  if (!rowId) throw new Error(`无法解析 editable v4 rowId: ${marker}`);
  return rowId;
}

async function reloadAppAndRestoreV4Session(sessionId: string) {
  await browser.reloadSession();
  await waitForRendererAfterReloadSession();
  await waitForDefaultWorkspaceReady(60000);
  await selectV4TaskById(sessionId);
  await waitForV4Pane(
    (snapshot) => snapshot.sessionId === sessionId,
    `CLI cold restart 后没有恢复 session ${sessionId}`,
    60000,
  );
}

async function waitForRendererAfterReloadSession() {
  await browser.waitUntil(
    async () => {
      try {
        const puppeteer = await browser.getPuppeteer();
        const rendererTarget = puppeteer
          .targets()
          .filter((target) => isRendererUrl(target.url()))
          .at(-1);
        const targetId = rendererTarget
          ? ((rendererTarget as unknown as { _targetId?: string })._targetId ?? null)
          : null;
        if (!targetId) return false;
        await browser.switchToWindow(targetId);
        return true;
      } catch {
        // After reloadSession the old CDP websocket briefly disconnects; waiting for the new renderer target is enough.
        return false;
      }
    },
    {
      timeout: 30000,
      interval: 250,
      timeoutMsg: "CLI cold restart 后没有找到 renderer target",
    },
  );
}

function isRendererUrl(url: string) {
  try {
    return new URL(url).pathname.endsWith("/renderer/index.html");
  } catch {
    return false;
  }
}
