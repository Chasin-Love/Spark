// M3 vertical slice exit gate (docs/v4-refactor/08-phasing.md M3):
// Single pane full chain "subscribe → render → send → refresh while the agent is outputting → stop".
// Evidence layer: L3 (13-golden-test-mapping - group A composer smoke + group B stop button state + refresh-restore cross-process chain).
// Full coverage of state semantics is in the L1 reducer golden tests; here only the real UI interaction and cross-process recovery are asserted.
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  clickV4Stop,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("v4 竖切 M3 门禁：订阅→渲染→发送→刷新恢复→stop", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("单 pane 全链路（含 agent 输出中刷新恢复）", async () => {
    await prepareV4ConversationE2E();

    // ── Send (draft first send createSession + sendText) ──
    await sendV4Prompt("E2E_V4_SLICE_TURN1 请慢慢回答");

    const bound = await waitForV4Pane(
      (snapshot) => snapshot.sessionId !== "draft" && snapshot.sessionId !== null,
      "首发后 pane 没有绑定到新 session",
      45000,
    );
    const sessionId = bound.sessionId;

    // ── Render: user row + assistant streaming row ──
    await waitForV4TimelineContaining("E2E_V4_SLICE_TURN1");
    await waitForV4TimelineContaining("V4_TURN1_STREAMING", 45000);
    await waitForV4Pane((snapshot) => snapshot.canStop, "streaming 中没有出现 stop 按钮");

    // ── Refresh while the agent is outputting (core of the M3 gate: renderer reloads, CLI/host keep running) ──
    await browser.refresh();

    await waitForV4Pane(
      (snapshot) => snapshot.sessionId === sessionId,
      "刷新后 pane 没有恢复到原 session",
      60000,
    );
    // Recovery decision snapshot + resume stream: both the history rows and the full stream text must appear
    await waitForV4TimelineContaining("E2E_V4_SLICE_TURN1", 30000);
    await waitForV4TimelineContaining("V4_TURN1_DONE", 60000);
    await waitForV4Pane((snapshot) => !snapshot.canStop, "turn1 完流后 stop 按钮没有回收");

    // ── stop: click stop within the turn2 long-tail slow stream window ──
    await sendV4Prompt("E2E_V4_SLICE_TURN2 保持输出");
    await waitForV4TimelineContaining("V4_TURN2_STREAMING", 45000);
    await waitForV4Pane((snapshot) => snapshot.canStop, "turn2 streaming 中没有出现 stop 按钮");
    await clickV4Stop();
    await waitForV4Pane((snapshot) => !snapshot.canStop, "stop 后 canStop 没有回收", 30000);

    // The partial text already streamed is kept (an interruption does not clear the timeline)
    const finalSnapshot = await getV4PaneSnapshot();
    expect(finalSnapshot.timelineText).toContain("V4_TURN2_STREAMING");
    expect(finalSnapshot.sessionId).toBe(sessionId);
  });
});
