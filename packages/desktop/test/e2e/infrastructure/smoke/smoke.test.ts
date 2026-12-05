import { TID_V4_COMPOSER_INPUT, TID_V4_SESSION_PANE, testId } from "@spark/shared/test-ids";
import { clearAppData, waitForDefaultWorkspaceReady } from "#e2e/helpers/desktop-app";
import { V4_MAIN_PANE_ID } from "#e2e/helpers/v4-conversation";
import { sel } from "#e2e/helpers/selectors";

describe("桌面端 E2E smoke", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("默认启动后应进入可交互的工作区主界面", async () => {
    await waitForDefaultWorkspaceReady();

    // Fix reason: after the v4 hard cut, legacy chat-view/chat-input have left the product DOM;
    // smoke should verify the single pane and the v4 composer, not the deleted compatibility shell.
    await expect($(sel(testId(TID_V4_SESSION_PANE, V4_MAIN_PANE_ID)))).toBeDisplayed();
    await expect($(sel(TID_V4_COMPOSER_INPUT))).toBeDisplayed();
  });
});
