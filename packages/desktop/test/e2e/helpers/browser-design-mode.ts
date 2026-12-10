import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  TID_BROWSER_ADDRESS_INPUT,
  TID_BROWSER_DESIGN_INSPECTOR,
  TID_BROWSER_ELEMENT_PICKER_BUTTON,
} from "@spark/shared/test-ids";
import { clickTestIdByDom, DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import {
  clickPluginControl,
  getPluginList,
  openPluginSettings,
  setPluginEnabledThroughUi,
  waitForPluginCard,
} from "#e2e/helpers/plugin-management-lifecycle";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";

/** Design defaults to off; design interaction cases must enable it explicitly like a user. */
export async function enableDesignPlugin(): Promise<void> {
  const pluginId = "design@zcode-plugins-official";
  if ((await getPluginList()).plugins.some((plugin) => plugin.id === pluginId && plugin.enabled))
    return;
  await openPluginSettings();
  await waitForPluginCard(pluginId, 60_000);
  await clickPluginControl("plugin-store-card", { pluginId });
  await setPluginEnabledThroughUi(pluginId, true);
  await startDraftFromProject(DEFAULT_WORKSPACE);
  await prepareV4ConversationE2E({ skipProvider: true });
}

/**
 * Page operations shared by the built-in browser design tool E2E cases (BU-E2E-021..023):
 * address bar navigation, evaluating in the guest, sending real mouse clicks to guest elements (optionally with Shift), picking elements, reading element references and screenshot attachments in the input box.
 * Guests are located by URL prefix (main-side webContents), clicks go through sendInputEvent, the same path as a user clicking in the guest.
 */

export async function startFixtureServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ server: Server; origin: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo | null;
  if (!address) throw new Error("设计模式 fixture server 没有绑定端口");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

export async function closeFixtureServer(server: Server | null): Promise<void> {
  if (!server?.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

/** Type the URL in the address bar and press Enter, waiting until the guest title becomes title (the guest is located by urlPrefix) */
export async function navigateBrowser(
  url: string,
  title: string,
  urlPrefix: string = url,
): Promise<void> {
  const addressInput = await $(`[data-testid="${TID_BROWSER_ADDRESS_INPUT}"]`);
  await addressInput.setValue(url);
  await addressInput.click();
  await browser.keys("Enter");
  await browser.waitUntil(async () => (await guestEval(urlPrefix, "document.title")) === title, {
    timeout: 30_000,
    timeoutMsg: `内置浏览器没有打开 ${url}`,
  });
}

/** Evaluate in the guest whose URL starts with urlPrefix (main-side webContents.executeJavaScript); returns null when not found */
export function guestEval(urlPrefix: string, expression: string): Promise<unknown> {
  return browser.electron.execute(
    async (electron, code, prefix) => {
      const guest = electron.webContents
        .getAllWebContents()
        .find(
          (contents) =>
            !contents.isDestroyed() &&
            contents.getType() === "webview" &&
            contents.getURL().startsWith(prefix),
        );
      return guest ? guest.executeJavaScript(code) : null;
    },
    expression,
    urlPrefix,
  ) as Promise<unknown>;
}

/**
 * Send a real Cmd/Ctrl + Z to the guest (with Shift for redo): main-side sendInputEvent, the same path as a user pressing keys in the page,
 * so the page receives isTrusted keys. When focusSelector is given, that element in the page is focused first; otherwise focus returns to body first.
 */
export async function pressGuestUndo(
  urlPrefix: string,
  options: { redo?: boolean; focusSelector?: string } = {},
): Promise<void> {
  const pressed = await browser.electron.execute(
    async (electron, prefix, redo, focusSelector) => {
      const guest = electron.webContents
        .getAllWebContents()
        .find(
          (contents) =>
            !contents.isDestroyed() &&
            contents.getType() === "webview" &&
            contents.getURL().startsWith(prefix),
        );
      if (!guest) return false;
      guest.focus();
      const focused = (await guest.executeJavaScript(
        focusSelector
          ? `(() => { const el = document.querySelector(${JSON.stringify(focusSelector)}); el?.focus(); return document.activeElement === el; })()`
          : `(() => { document.activeElement?.blur?.(); return true; })()`,
      )) as boolean;
      if (!focused) return false;
      const modifiers: Array<"meta" | "control" | "shift"> = [
        process.platform === "darwin" ? "meta" : "control",
        ...(redo ? (["shift"] as const) : []),
      ];
      guest.sendInputEvent({ type: "keyDown", keyCode: "Z", modifiers });
      guest.sendInputEvent({ type: "keyUp", keyCode: "Z", modifiers });
      return true;
    },
    urlPrefix,
    options.redo === true,
    options.focusSelector ?? "",
  );
  if (!pressed) throw new Error(`没能在 ${urlPrefix} 页面里按下撤销键`);
}

/** Send a real mouse move + click to an element's center in the guest; holds Shift while clicking when shift is true */
export async function clickGuestElement(
  urlPrefix: string,
  selector: string,
  shift = false,
): Promise<void> {
  const clicked = await browser.electron.execute(
    async (electron, targetSelector, prefix, withShift) => {
      const guest = electron.webContents
        .getAllWebContents()
        .find(
          (contents) =>
            !contents.isDestroyed() &&
            contents.getType() === "webview" &&
            contents.getURL().startsWith(prefix),
        );
      if (!guest) return false;
      const point = (await guest.executeJavaScript(
        `(() => { const r = document.querySelector(${JSON.stringify(targetSelector)})?.getBoundingClientRect(); return r ? { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } : null; })()`,
      )) as { x: number; y: number } | null;
      if (!point) return false;
      const modifiers: Array<"shift"> = withShift ? ["shift"] : [];
      guest.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y, modifiers });
      guest.sendInputEvent({
        type: "mouseDown",
        x: point.x,
        y: point.y,
        button: "left",
        clickCount: 1,
        modifiers,
      });
      guest.sendInputEvent({
        type: "mouseUp",
        x: point.x,
        y: point.y,
        button: "left",
        clickCount: 1,
        modifiers,
      });
      return true;
    },
    selector,
    urlPrefix,
    shift,
  );
  if (!clicked) throw new Error(`测试页里没有找到 ${selector}`);
}

/**
 * In main, replace this guest's capturePage with "suspend until released": used to deterministically create a window where a capture is in flight.
 * After returning, first wait with readHeldCaptureCalls until the capture really starts, then do the in-flight operations, and finally releaseHeldCapture releases and restores the original method.
 */
export async function holdGuestCapture(urlPrefix: string): Promise<void> {
  const held = await browser.electron.execute((electron, prefix) => {
    const guest = electron.webContents
      .getAllWebContents()
      .find(
        (contents) =>
          !contents.isDestroyed() &&
          contents.getType() === "webview" &&
          contents.getURL().startsWith(prefix),
      );
    if (!guest) return false;
    const original = guest.capturePage.bind(guest);
    const state = { calls: 0, release: [] as Array<() => void>, guestId: guest.id };
    (globalThis as { __e2eHeldCapture?: typeof state }).__e2eHeldCapture = state;
    (guest as { capturePage: () => Promise<Electron.NativeImage> }).capturePage = () => {
      state.calls += 1;
      return new Promise((resolve, reject) => {
        state.release.push(() => {
          original().then(resolve, reject);
        });
      });
    };
    return true;
  }, urlPrefix);
  if (!held) throw new Error(`没有找到 ${urlPrefix} 的 guest，无法挂起截图`);
}

export function readHeldCaptureCalls(): Promise<number> {
  return browser.electron.execute(
    () => (globalThis as { __e2eHeldCapture?: { calls: number } }).__e2eHeldCapture?.calls ?? -1,
  ) as Promise<number>;
}

/** Release all suspended captures, removing the stand-in and restoring capturePage on the prototype */
export async function releaseHeldCapture(): Promise<void> {
  await browser.electron.execute((electron) => {
    const state = (
      globalThis as {
        __e2eHeldCapture?: { release: Array<() => void>; guestId: number };
      }
    ).__e2eHeldCapture;
    if (!state) return;
    for (const release of state.release.splice(0)) release();
    const guest = electron.webContents.fromId(state.guestId);
    if (guest) delete (guest as { capturePage?: unknown }).capturePage;
  });
}

/**
 * The address bar's "select element" = show the design tools and start picking: if not picking, click the button once and wait for the page to enter the selection state,
 * then send a real click to the guest element (added to the selection with shift), waiting for the property panel to show selectedCount selected elements.
 * Picking on an ordinary web page does not open the property panel automatically (11-11); with plainPage only click without waiting for the panel, and the caller waits for the reference in the input box itself.
 */
export async function selectGuestElement(
  urlPrefix: string,
  selector: string,
  {
    shift = false,
    selectedCount = "1",
    plainPage = false,
  }: { shift?: boolean; selectedCount?: string; plainPage?: boolean } = {},
): Promise<void> {
  const picker = $(`[data-testid="${TID_BROWSER_ELEMENT_PICKER_BUTTON}"]`);
  if ((await picker.getAttribute("aria-pressed")) !== "true") {
    await clickTestIdByDom(TID_BROWSER_ELEMENT_PICKER_BUTTON);
  }
  await browser.waitUntil(
    async () =>
      (await guestEval(urlPrefix, "document.documentElement.style.cursor")) === "crosshair",
    { timeout: 15_000, timeoutMsg: "点「选择元素」后页面没有进入选择状态" },
  );
  await clickGuestElement(urlPrefix, selector, shift);
  if (plainPage) return;
  await browser.waitUntil(
    async () =>
      (await browser.execute(
        (id) =>
          document.querySelector(`[data-testid="${id}"]`)?.getAttribute("data-selected-count") ??
          null,
        TID_BROWSER_DESIGN_INSPECTOR,
      )) === selectedCount,
    { timeout: 10_000, timeoutMsg: `点选 ${selector} 后属性面板不是 ${selectedCount} 个选中元素` },
  );
}

/** The data-count reading in the input box; null when the element does not exist (the chip container does not render with 0 context items) */
export function readDataCount(testId: string): Promise<string | null> {
  return browser.execute(
    (id) => document.querySelector(`[data-testid="${id}"]`)?.getAttribute("data-count") ?? null,
    testId,
  ) as Promise<string | null>;
}

export async function waitForDataCount(
  testId: string,
  count: string | null,
  timeoutMsg: string,
): Promise<void> {
  await browser.waitUntil(async () => (await readDataCount(testId)) === count, {
    timeout: 20_000,
    timeoutMsg,
  });
}

/**
 * The element screenshot attachment named fileName in the input box (regardless of upload state). An element token's screenshot does not enter the attachment row;
 * the input box root's data-composer-element-screenshots records "file name:upload state"; a failed upload returns to the attachment row for display.
 */
function readElementScreenshots(fileName: string): Promise<{ count: number; ready: number }> {
  return browser.execute((name) => {
    const entries = [...document.querySelectorAll("[data-composer-element-screenshots]")]
      .flatMap((node) => (node.getAttribute("data-composer-element-screenshots") ?? "").split(" "))
      .filter((entry) => entry.slice(0, entry.lastIndexOf(":")) === name);
    const visible = document.querySelectorAll(
      `[data-composer-file-attachments-row] img[alt="${name}"]`,
    ).length;
    return {
      count: entries.length + visible,
      ready: entries.filter((entry) => entry.endsWith(":ready")).length,
    };
  }, fileName) as Promise<{ count: number; ready: number }>;
}

export async function countAttachments(fileName: string): Promise<number> {
  return (await readElementScreenshots(fileName)).count;
}

export async function hasReadyAttachment(fileName: string): Promise<boolean> {
  return (await readElementScreenshots(fileName)).ready > 0;
}

export async function waitForReadyAttachment(fileName: string): Promise<void> {
  await browser.waitUntil(() => hasReadyAttachment(fileName), {
    timeout: 20_000,
    timeoutMsg: `输入框没有出现 ${fileName} 截图附件`,
  });
}

export async function waitForTestIdText(testId: string, text: string): Promise<void> {
  await browser.waitUntil(
    async () =>
      (await browser.execute(
        (id) => document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? "",
        testId,
      )) === text,
    { timeout: 15_000, timeoutMsg: `${testId} 没有显示 ${text}` },
  );
}

/** An element picked on a design page is an element token in the input box body (mention category elements) */
export const ELEMENT_TOKEN_SELECTOR = '[data-mention-category="elements"]';

export function countElementTokens(): Promise<number> {
  return browser.execute(
    (selector) => document.querySelectorAll(selector).length,
    ELEMENT_TOKEN_SELECTOR,
  ) as Promise<number>;
}

export async function waitForElementTokens(count: number, timeoutMsg: string): Promise<void> {
  let last = -1;
  try {
    await browser.waitUntil(async () => (last = await countElementTokens()) === count, {
      timeout: 20_000,
    });
  } catch {
    const labels = await browser.execute(
      (selector) =>
        [...document.querySelectorAll(selector)].map((token) => token.textContent ?? ""),
      ELEMENT_TOKEN_SELECTOR,
    );
    throw new Error(`${timeoutMsg}（应为 ${count} 个，实际 ${last} 个：${labels.join(" / ")}）`);
  }
}

/** Put the cursor after the last element token and press Backspace to delete it (the same path as a user deleting a token in the input box) */
export async function deleteLastElementToken(): Promise<void> {
  const placed = await browser.execute((selector) => {
    const token = [...document.querySelectorAll(selector)].at(-1);
    const editor = token?.closest<HTMLElement>("[contenteditable=true]");
    if (!token || !editor) return false;
    editor.focus();
    const range = document.createRange();
    range.setStartAfter(token);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return true;
  }, ELEMENT_TOKEN_SELECTOR);
  if (!placed) throw new Error("输入框里没有元素 token");
  await browser.keys("Backspace");
}

/** Put the cursor after the last element token and type: rewriting the input box wholesale clears the tokens along with it. */
export async function typeAfterLastElementToken(text: string): Promise<void> {
  const placed = await browser.execute((selector) => {
    const token = [...document.querySelectorAll(selector)].at(-1);
    const editor = token?.closest<HTMLElement>("[contenteditable=true]");
    if (!token || !editor) return false;
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return true;
  }, ELEMENT_TOKEN_SELECTOR);
  if (!placed) throw new Error("输入框里没有元素 token");
  await browser.keys(text.split(""));
}
