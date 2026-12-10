import { clearAppData } from "#e2e/helpers/desktop-app";
import { prepareConversationE2E } from "#e2e/helpers/conversation-session";
import {
  clickCloseButton,
  openFirstBrowserTab,
  readBrowserTabIds,
  waitForTabCount,
} from "#e2e/helpers/browser-side-pane";

interface CloseTabProbeResult {
  ok: boolean;
  message: string;
}

describe("Browser tab close idempotency E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("BTC01: main 已经关闭逻辑 tab 后，renderer 再次请求关闭仍然成功", async function () {
    this.timeout(300000);
    await prepareConversationE2E({ skipProvider: true });

    await openFirstBrowserTab();
    const tabIds = await readBrowserTabIds();
    const tabId = tabIds[0];
    if (!tabId) throw new Error("没有成功打开 Browser tab，无法验证关闭幂等性");

    // The first close goes through the real UI path: the renderer first requests authorization from main, and only after getting it removes the tab.
    await clickCloseButton(tabId);
    await waitForTabCount(0);

    // Bug regression: the Agent's close command removes the logical tab from the main side, and the main→renderer close notification
    // may be dropped because the user has switched workspace, leaving a shell on the UI side. When the user clicks × the renderer requests
    // authorization from main again, and the old implementation threw "unavailable for renderer scope" directly, and the renderer got no authorization
    // and never removed the tab - the tab became a ghost that cannot be closed. When main no longer has this tab it must let it through idempotently.
    // Why the notification gets lost, and how things converge across workspaces after the fix, is guarded by browser-tab-close-cross-workspace.
    const probe = await requestCloseTabViaIpc(tabId);
    expect(probe).toEqual({ ok: true, message: "" });
  });
});

async function requestCloseTabViaIpc(tabId: string): Promise<CloseTabProbeResult> {
  return browser.execute(async (targetTabId) => {
    const bridge = (
      window as unknown as {
        forge?: { browserViewCloseTab?: (payload: Record<string, unknown>) => Promise<void> };
      }
    ).forge;
    if (!bridge?.browserViewCloseTab) {
      return { ok: false, message: "preload 没有暴露 browserViewCloseTab" };
    }
    try {
      // The scope field can be anything: main no longer has this logical tab, and an idempotent pass-through should no longer verify the owner scope.
      // An out-of-authority close of a still-alive tab is guarded by the main unit tests (BTL11).
      await bridge.browserViewCloseTab({
        tabId: targetTabId,
        workspaceKey: "e2e-unknown-workspace",
        sessionId: "e2e-unknown-session",
      });
      return { ok: true, message: "" };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }, tabId);
}
