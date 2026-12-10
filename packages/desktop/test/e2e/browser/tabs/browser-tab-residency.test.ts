import { TID_BROWSER_WEBVIEW } from "@spark/shared/test-ids";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { prepareConversationE2E } from "#e2e/helpers/conversation-session";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";

const INITIAL_TAB_COUNT = 32;
const OVER_LIMIT_TAB_NUMBER = 33;

interface BrowserTabDomSnapshot {
  liveGuestIds: number[];
  suspendedTabIds: string[];
  tabIds: string[];
}

interface BrowserBridgeStepResult {
  ok: boolean;
  reason: string;
}

interface BrowserTestBridge {
  browserViewAttachGuest?: (payload: {
    key: string;
    webContentsId: number;
    active?: boolean;
    workspaceKey?: string;
    sessionId?: string;
  }) => Promise<{ ok: boolean; reason?: string }>;
  browserViewDetachGuest?: (payload: { key: string; webContentsId: number }) => Promise<boolean>;
}

describe("Browser tab logical limit E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("BTL04/BTL12: 第 33 个 tab 关闭最老 tab，完整重启后不恢复任何 tab", async function () {
    this.timeout(300000);
    await prepareConversationE2E({ skipProvider: true });

    let browserTabCount = await readBrowserTabCount();
    if (browserTabCount === 0) {
      await openFirstBrowserTab();
      browserTabCount = 1;
    }
    if (browserTabCount !== 1) {
      throw new Error(`Browser residency 用例启动时应只有一个 tab，实际为 ${browserTabCount}`);
    }

    for (let sequence = 2; sequence <= INITIAL_TAB_COUNT; sequence += 1) {
      await openAdditionalBrowserTab(sequence);
    }

    const initialTabIds = await readBrowserTabIds();
    const targetTabId = initialTabIds[0];
    const reusableGuestId = await createReusableBrowserGuest();
    const workspaceKey = await readActiveWorkspaceKey();
    if (!targetTabId || !reusableGuestId || !workspaceKey) {
      throw new Error("缺少 Browser residency 注册上下文");
    }

    // Bug cause: the old E2E required creating 32 real webviews at once, and the test Electron, near the 15th, would destroy the whole group of WebContents under
    // guest resource pressure. Here one real guest is reused to register a logical tab through the preload IPC and
    // detach immediately; the chain still goes through the main coordinator, and covers BTL20's non-live logical tab.
    for (const tabId of initialTabIds) {
      await registerDetachedBrowserTab(tabId, reusableGuestId, workspaceKey);
    }

    const initial = await waitForBrowserSnapshot(
      (snapshot) =>
        snapshot.tabIds.length === INITIAL_TAB_COUNT && snapshot.liveGuestIds.length === 0,
      "前 32 个 Browser logical tab 没有收敛",
    );
    expect(initial.tabIds[0]).toBe(targetTabId);

    // Bug regression: the old implementation only destroyed the guest and marked the tab as suspended, and the tab bar still kept it.
    // The first non-live tab registers first, so it stably becomes the oldest safe candidate.

    await openAdditionalBrowserTab(OVER_LIMIT_TAB_NUMBER);
    const overLimitTabId = (await readBrowserTabIds()).at(-1);
    if (!overLimitTabId) throw new Error("缺少第 33 个 Browser tab 的身份");
    await registerDetachedBrowserTab(overLimitTabId, reusableGuestId, workspaceKey);

    const afterEviction = await waitForBrowserSnapshot(
      (snapshot) =>
        snapshot.tabIds.length === INITIAL_TAB_COUNT &&
        !snapshot.tabIds.includes(targetTabId) &&
        snapshot.liveGuestIds.length === 0,
      "打开第 33 个 Browser tab 后，最老逻辑 tab 仍显示在标签栏",
    );
    expect(afterEviction.tabIds).toHaveLength(INITIAL_TAB_COUNT);
    expect(afterEviction.tabIds).not.toContain(targetTabId);
    expect(afterEviction.liveGuestIds).toEqual([]);
    expect(await readGuestExists(reusableGuestId)).toBe(true);
    const mainGuestCount = await browser.electron.execute(
      (electron) =>
        electron.webContents
          .getAllWebContents()
          .filter((contents) => !contents.isDestroyed() && contents.getType() === "webview").length,
    );
    expect(mainGuestCount).toBe(1);

    // Product semantics: Browser Tabs belong only to the current Electron process. The old implementation persisted the other 32 shell/pageState
    // to disk and lazily restored them in the new process, which both deviated from the published production behavior and triggered a white-screen race of duplicate attach during restore.
    const userDataDir = await readBrowserUserDataDir();
    const restartedUserDataDir = await reloadElectronSessionPreservingBrowserProfile(browser);
    expect(restartedUserDataDir).toBe(userDataDir);
    await prepareConversationE2E({ skipProvider: true });
    const restarted = await waitForBrowserSnapshot(
      (snapshot) =>
        snapshot.tabIds.length === 0 &&
        snapshot.liveGuestIds.length === 0 &&
        snapshot.suspendedTabIds.length === 0,
      "BTL12: 完整重启后 Browser tab 仍被恢复",
    );
    expect(restarted).toEqual({ liveGuestIds: [], suspendedTabIds: [], tabIds: [] });
    const restartedMainGuestCount = await browser.electron.execute(
      (electron) =>
        electron.webContents
          .getAllWebContents()
          .filter((contents) => !contents.isDestroyed() && contents.getType() === "webview").length,
    );
    expect(restartedMainGuestCount).toBe(0);
  });
});

async function openFirstBrowserTab(): Promise<void> {
  const openedFromLauncher = await clickOpenTabBrowserItem();
  if (openedFromLauncher) {
    await waitForTabCount(1);
    return;
  }

  await ensureSidePaneEntryVisible();
  if (await clickOpenTabBrowserItem()) {
    await waitForTabCount(1);
    return;
  }
  await openAdditionalBrowserTab(1);
}

async function ensureSidePaneEntryVisible(): Promise<void> {
  // Bug cause: workspace ready only proves the conversation shell is usable, and the side-pane launcher may still appear in a
  // later React commit; a fixed retry of 3 × 300ms would fail early on a slow-starting machine.
  await browser.waitUntil(
    async () => {
      const visible = await browser.execute(() =>
        Boolean(
          document.querySelector(
            '[data-side-pane-open-tab-item="browser"], [data-side-pane-add-trigger]',
          ),
        ),
      );
      if (visible) return true;
      // Shares the real workspace shortcut with the product's ⌥⌘B; both the initially collapsed side-pane and the already expanded state are compatible.
      await browser.execute(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "b",
            code: "KeyB",
            altKey: true,
            metaKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      return false;
    },
    {
      interval: 500,
      timeout: 15000,
      timeoutMsg: "切换右侧面板后没有出现 Open Tab 或 add trigger",
    },
  );
}

function clickOpenTabBrowserItem(): Promise<boolean> {
  return browser.execute(() => {
    const button = document.querySelector<HTMLButtonElement>(
      '[data-side-pane-open-tab-item="browser"]',
    );
    if (!button) return false;
    button.click();
    return true;
  });
}

function readBrowserTabCount(): Promise<number> {
  return browser.execute(
    () => document.querySelectorAll<HTMLElement>('[data-side-pane-tab-id^="browser:"]').length,
  );
}

function readBrowserTabIds(): Promise<string[]> {
  return browser.execute(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-side-pane-tab-id^="browser:"]'))
      .map((tab) => tab.dataset.sidePaneTabId ?? "")
      .filter(Boolean),
  );
}

async function openAdditionalBrowserTab(expectedCount: number): Promise<void> {
  await requestAdditionalBrowserTab(expectedCount);
  await waitForTabCount(expectedCount);
  await activateLatestBrowserTab();
}

async function activateLatestBrowserTab(): Promise<void> {
  // The new tab's state write and the Tabs content switch belong to different React commits; click the latest trigger explicitly,
  // to avoid waiting for the new tab's address bar on the old active content.
  await browser.waitUntil(
    () =>
      browser.execute(() => {
        const tabs = Array.from(
          document.querySelectorAll<HTMLElement>('[data-side-pane-tab-id^="browser:"]'),
        );
        const latest = tabs.at(-1);
        if (!latest) return false;
        if (latest.hasAttribute("data-active")) return true;
        latest.click();
        return false;
      }),
    {
      timeout: 10000,
      timeoutMsg: "最新 Browser tab 没有切换为 active",
    },
  );
}

function createReusableBrowserGuest(): Promise<number> {
  return browser.executeAsync((done) => {
    const guest = document.createElement("webview") as HTMLElement & {
      getWebContentsId?: () => number;
      src: string;
    };
    guest.src = "about:blank";
    guest.style.cssText =
      "position:fixed;left:-2px;top:-2px;width:1px;height:1px;opacity:0;pointer-events:none";
    const timeout = window.setTimeout(() => done(0), 10000);
    guest.addEventListener(
      "dom-ready",
      () => {
        window.clearTimeout(timeout);
        done(guest.getWebContentsId?.() ?? 0);
      },
      { once: true },
    );
    document.body.append(guest);
  }) as Promise<number>;
}

async function registerDetachedBrowserTab(
  tabId: string,
  webContentsId: number,
  workspaceKey: string,
): Promise<void> {
  const result = (await browser.executeAsync(
    async (targetTabId, guestId, targetWorkspaceKey, done) => {
      try {
        const bridge = (window as Window & { forge?: BrowserTestBridge }).forge;
        const attached = await bridge?.browserViewAttachGuest?.({
          key: targetTabId,
          webContentsId: guestId,
          active: false,
          workspaceKey: targetWorkspaceKey,
          sessionId: "unscoped",
        });
        if (!attached?.ok) {
          done({ ok: false, reason: attached?.reason ?? "attach-unavailable" });
          return;
        }
        const detached = await bridge?.browserViewDetachGuest?.({
          key: targetTabId,
          webContentsId: guestId,
        });
        done({ ok: detached === true, reason: detached ? "ok" : "detach-rejected" });
      } catch (error) {
        done({ ok: false, reason: error instanceof Error ? error.message : String(error) });
      }
    },
    tabId,
    webContentsId,
    workspaceKey,
  )) as BrowserBridgeStepResult;
  if (!result.ok) {
    throw new Error(`注册 non-live Browser tab 失败: ${tabId}, ${result.reason}`);
  }
}

function readActiveWorkspaceKey(): Promise<string | null> {
  return browser.execute(() => {
    const bridge = (
      window as Window & {
        __forgeTabStoreE2E?: {
          getState?: () => {
            activeWorkspaceIdentity?: string | null;
            activeWorkspacePath?: string | null;
          };
        };
      }
    ).__forgeTabStoreE2E;
    const state = bridge?.getState?.();
    return state?.activeWorkspaceIdentity?.trim() || state?.activeWorkspacePath || null;
  });
}

async function requestAdditionalBrowserTab(sequence: number): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute(() => {
        const trigger = document.querySelector<HTMLElement>("[data-side-pane-add-trigger]");
        if (!trigger) return false;
        trigger.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            button: 0,
            pointerId: 1,
            pointerType: "mouse",
          }),
        );
        trigger.click();
        return true;
      }),
    {
      timeout: 10000,
      timeoutMsg: `创建第 ${sequence} 个 Browser tab 时没有找到 add trigger`,
    },
  );
  await browser.waitUntil(
    async () =>
      browser.execute(() => {
        const item = document.querySelector<HTMLElement>(
          '[data-state="active"] [data-side-pane-open-tab-item="browser"]',
        );
        if (!item) return false;
        item.click();
        return true;
      }),
    {
      timeout: 10000,
      timeoutMsg: `创建第 ${sequence} 个 Browser tab 时菜单项没有出现`,
    },
  );
}

async function waitForTabCount(expectedCount: number, timeout = 10000): Promise<void> {
  let latestCount = 0;
  await browser.waitUntil(
    async () => {
      latestCount = await browser.execute(
        () => document.querySelectorAll<HTMLElement>('[data-side-pane-tab-id^="browser:"]').length,
      );
      return latestCount === expectedCount;
    },
    {
      timeout,
      timeoutMsg: `Browser 逻辑 tab 数量没有达到 ${expectedCount}，最后观察到 ${latestCount}`,
    },
  );
}

async function waitForBrowserSnapshot(
  predicate: (snapshot: BrowserTabDomSnapshot) => boolean,
  timeoutMsg: string,
): Promise<BrowserTabDomSnapshot> {
  let latest: BrowserTabDomSnapshot = {
    liveGuestIds: [],
    suspendedTabIds: [],
    tabIds: [],
  };
  await browser.waitUntil(
    async () => {
      latest = await readBrowserSnapshot();
      return predicate(latest);
    },
    {
      timeout: 30000,
      timeoutMsg: `${timeoutMsg}: ${JSON.stringify(latest)}`,
    },
  );
  return latest;
}

function readBrowserSnapshot(): Promise<BrowserTabDomSnapshot> {
  return browser.execute((webviewTestId) => {
    const tabs = Array.from(
      document.querySelectorAll<HTMLElement>('[data-side-pane-tab-id^="browser:"]'),
    );
    return {
      tabIds: tabs.map((tab) => tab.dataset.sidePaneTabId ?? "").filter(Boolean),
      suspendedTabIds: tabs
        .filter((tab) => tab.dataset.browserTabResidency === "suspended")
        .map((tab) => tab.dataset.sidePaneTabId ?? "")
        .filter(Boolean),
      liveGuestIds: Array.from(
        document.querySelectorAll<HTMLElement>(`[data-testid="${webviewTestId}"]`),
      )
        .map((element) => {
          try {
            return (
              (element as HTMLElement & { getWebContentsId?: () => number }).getWebContentsId?.() ??
              0
            );
          } catch {
            // Bug cause: the limit close destroys the guest first, and React removes the webview afterward; inside the transaction window
            // getWebContentsId throws. The snapshot should treat it as having no live guest any more, and not fail the whole poll.
            return 0;
          }
        })
        .filter((id) => id > 0),
    };
  }, TID_BROWSER_WEBVIEW);
}

async function readBrowserUserDataDir(): Promise<string> {
  return (await browser.electron.execute((electron) => electron.app.getPath("userData"))) as string;
}

function readGuestExists(webContentsId: number): Promise<boolean> {
  return browser.electron.execute((electron, id) => {
    const guest = electron.webContents.fromId(id);
    return Boolean(guest && !guest.isDestroyed());
  }, webContentsId) as unknown as Promise<boolean>;
}
