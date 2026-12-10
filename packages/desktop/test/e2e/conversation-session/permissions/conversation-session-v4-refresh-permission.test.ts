// Refresh recovery × permission pending (environment fault catalog: refresh while the permission dialog is pending; case catalog campaign priority face).
// Evidence layer L3: Bash exact permission dialog pending → renderer refresh (CLI/host keep running, broker deferred still waiting) →
// cold subscription restores snapshot.pendingInteractions → dialog reappears → approve → resolveInteraction can still
// route back to the CLI broker → tool runs → terminal text. Proves the cross-refresh recovery chain of pendingInteractions.
import { mkdir, rm } from "node:fs/promises";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { resolveE2ERuntimePath } from "#e2e/helpers/e2e-runtime-paths";
import {
  approveV4PermissionAlways,
  getV4PaneSnapshot,
  hasV4PermissionDialog,
  hasV4PermissionFeedbackInput,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4PermissionDialog,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const V4_REFRESH_PERM_DIR = resolveE2ERuntimePath("conversation-session-v4-refresh-permission");

describe("v4 刷新恢复：权限弹窗挂起时 renderer 刷新", () => {
  before(async () => {
    await rm(V4_REFRESH_PERM_DIR, { recursive: true, force: true });
    await mkdir(V4_REFRESH_PERM_DIR, { recursive: true });
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
    await rm(V4_REFRESH_PERM_DIR, { recursive: true, force: true });
  });

  it("权限弹窗挂起 → 刷新 → 弹窗恢复 → 批准 → 工具执行收口", async () => {
    await prepareV4ConversationE2E();

    await sendV4Prompt("E2E_V4_REFRESH_PERM 使用 Bash 写入 fixture 文件");

    // The permission dialog appears (pendingInteractions pending)
    await waitForV4PermissionDialog();
    expect(await hasV4PermissionFeedbackInput()).toBe(true);
    const bound = await waitForV4Pane(
      (s) => s.sessionId !== "draft" && s.sessionId !== null,
      "权限挂起前没有绑定 session",
      15000,
    );
    const sessionId = bound.sessionId;

    // renderer refresh: the CLI/host processes keep running, and the broker deferred is still waiting for a reply
    await browser.refresh();
    await waitForV4Pane(
      (s) => s.sessionId === sessionId,
      "刷新后 pane 没有恢复到原 session",
      60000,
    );

    // Cold subscription restores snapshot.pendingInteractions → the dialog must reappear
    await waitForV4PermissionDialog(30000);
    expect(await hasV4PermissionFeedbackInput()).toBe(true);

    // By product semantics an exact rule does not show the raw command; locate through the stable semantics of the allowAlways option,
    // and then prove through a repeated identical command showing no dialog that the original permission update was still restored and persisted after refresh.
    const dismissed = await approveV4PermissionAlways();
    expect(dismissed).toBe(true);

    await waitForV4TimelineContaining("V4_REFRESH_PERM_DONE", 60000);

    let repeatedExactPrompted = false;
    await sendV4Prompt("E2E_V4_REFRESH_PERM_REPEAT 重复完全相同的 Bash 命令");
    await browser.waitUntil(
      async () => {
        repeatedExactPrompted ||= await hasV4PermissionDialog();
        return (await getV4PaneSnapshot()).timelineText.includes("V4_REFRESH_PERM_REPEAT_DONE");
      },
      { timeout: 60000, timeoutMsg: "刷新后持久化的 exact rule 没有自动执行" },
    );
    expect(repeatedExactPrompted).toBe(false);
  });
});
