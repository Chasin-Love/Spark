// v4 input control bar consolidation: autoDrain / followupMode are no longer exposed as local composer buttons.
// followupMode is synced to the CLI by the app settings page sparkInteractionBehavior; autoDrain is kept as
// after stop, autoDrain=false is still an internal projected fact, and the user resumes consumption from the pause hint bar's "Continue".
import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  getV4InputControlState,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("v4 输入控制条：隐藏 queue 行为局部按钮", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("建立 session 后不渲染 autoDrain/followupMode 局部按钮", async () => {
    await prepareV4ConversationE2E();

    await sendV4Prompt("E2E_V4_INPUT_CONTROL_SEED 建立会话");
    await waitForV4TimelineContaining("V4_INPUT_CONTROL_SEED_OK", 45000);
    await waitForV4Pane(
      (s) => !s.canStop && s.sessionId !== "draft" && s.sessionId !== null,
      "首轮没有回到空闲态",
      45000,
    );

    const state = await getV4InputControlState();
    expect(state.autoDrain).toBeNull();
    expect(state.followupMode).toBeNull();
  });
});
