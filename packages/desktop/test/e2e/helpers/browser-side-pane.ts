/**
 * Common E2E operations for the right panel's Browser tab.
 *
 * Why extracted: the cross-workspace close-notification case needs open tab / read tab / wait-for-convergence actions exactly identical
 * to `browser-tab-close-idempotent.test.ts`; once two copied implementations drift, a false signal of
 * "one spec green, the other red" appears.
 */

export async function openFirstBrowserTab(): Promise<void> {
  if (await clickOpenTabBrowserItem()) {
    await waitForTabCount(1);
    return;
  }

  await ensureSidePaneEntryVisible();
  if (await clickOpenTabBrowserItem()) {
    await waitForTabCount(1);
    return;
  }
  await requestAdditionalBrowserTab();
  await waitForTabCount(1);
}

export async function clickCloseButton(tabId: string): Promise<void> {
  const clicked = await browser.execute((targetTabId) => {
    const trigger = document.querySelector<HTMLElement>(`[data-side-pane-tab-id="${targetTabId}"]`);
    // Inside the tab only the close button is a native button; the outer container is a div, so the activation area is not clicked by mistake.
    const closeButton = trigger?.querySelector<HTMLButtonElement>("button");
    if (!closeButton) return false;
    closeButton.click();
    return true;
  }, tabId);
  if (!clicked) throw new Error(`没有找到 Browser tab ${tabId} 的关闭按钮`);
}

export async function ensureSidePaneEntryVisible(): Promise<void> {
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
      // Shares the real workspace shortcut with the product shortcut (Option+Cmd+B on macOS, Ctrl+Alt+B on Windows/Linux), compatible with both initially collapsed and already expanded states.
      await browser.execute(() => {
        const mac = navigator.platform.startsWith("Mac");
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "b",
            code: "KeyB",
            altKey: true,
            metaKey: mac,
            ctrlKey: !mac,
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

export function clickOpenTabBrowserItem(): Promise<boolean> {
  return browser.execute(() => {
    const button = document.querySelector<HTMLButtonElement>(
      '[data-side-pane-open-tab-item="browser"]',
    );
    if (!button) return false;
    button.click();
    return true;
  });
}

export async function requestAdditionalBrowserTab(): Promise<void> {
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
    { timeout: 10000, timeoutMsg: "创建 Browser tab 时没有找到 add trigger" },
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
    { timeout: 10000, timeoutMsg: "创建 Browser tab 时菜单项没有出现" },
  );
}

export function readBrowserTabIds(): Promise<string[]> {
  return browser.execute(() =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-side-pane-tab-id^="browser:"]')).map(
      (element) => element.dataset.sidePaneTabId ?? "",
    ),
  );
}

export function countBrowserTabs(): Promise<number> {
  return browser.execute(
    () => document.querySelectorAll<HTMLElement>('[data-side-pane-tab-id^="browser:"]').length,
  );
}

export async function waitForTabCount(expectedCount: number, timeout = 10000): Promise<void> {
  try {
    await browser.waitUntil(async () => (await countBrowserTabs()) === expectedCount, {
      timeout,
      timeoutMsg: `Browser 逻辑 tab 数量没有达到 ${expectedCount}`,
    });
  } catch (error) {
    // timeoutMsg is a template string evaluated when waitUntil is called and cannot read observations during polling (the old writing was stuck at the initial value).
    // Re-read the real count once after the timeout, so the failure message has diagnostic value.
    throw new Error(
      `Browser 逻辑 tab 数量没有达到 ${expectedCount}，最后观察到 ${await countBrowserTabs()}`,
      { cause: error },
    );
  }
}
