import { access } from "node:fs/promises";
import { join } from "node:path";
import { clearAppData, DEFAULT_WORKSPACE, pinE2ELocale } from "#e2e/helpers/desktop-app";
import { readDynamicWorkflowGrayMockStatus } from "#e2e/helpers/dynamic-workflow-gray";
import {
  denyV4PermissionWithFeedback,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4PermissionDialogInComposerDock,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

// The save confirmation window's long content (docs/dynamic-workflow/launch.md, "`SaveWorkflow`" step 4): the window's cap is the same as the Q&A window's,
// the area above the options is the ONLY vertical scroll region, options and confirm pinned below; the description folds to 4 lines, arguments fold to 8 lines, the script collapsed
// by default, and expanding only lengthens the same scroll region. The save window opens only from the model calling SaveWorkflow, so it goes through a synthetic replay: one
// oversized-payload tool_use.
//
// The filename carries `gray-always-on`: the config mock gateway issues alwaysOn by filename, and only then are the workflow tools in the toolset
// (same passage as ...-gray-always-on-user-choice).
// Load the dynamic-workflows Skill for real first, then call SaveWorkflow; otherwise the tool refuses before approval.
// Real heights, wheel routing and the sticky header are verified by the Electron replay.
const MARKER = "E2E_DWF_SAVE_WINDOW_BOUNDS";
const FINAL_MARKER = "E2E_DWF_SAVE_WINDOW_BOUNDS_DONE";
const SAVED_FILE = join(DEFAULT_WORKSPACE, ".spark", "workflows", "release-check-overlong.dwf.ts");
const PANEL = '[data-permission-dialog-bounded="true"]';
const SCROLL_AREA = '[data-permission-dialog-scroll="true"]';
// Same value as the component: min(72dvh, 42rem), root font size 16px.
const PANEL_CAP_REM_PX = 672;
const ARGS_PREVIEW_ROWS = 8;
const ARGS_TOTAL = 40;
/** Content area height for the short-screen case: below 36rem (576px), the save confirmation window should fall back to one scroll region for the whole window. */
const SHORT_VIEWPORT_PX = 480;

interface SaveWindowState {
  viewportHeight: number;
  panelTop: number;
  panelBottom: number;
  areaTop: number;
  areaScrollTop: number;
  areaClientHeight: number;
  areaScrollHeight: number;
  /** Every element in the window whose content overflows and is vertically scrollable: by design only the scroll region itself. */
  verticalScrollers: string[];
  /** scrollTop of every scrollable element outside the window: the wheel gesture must not leak onto the conversation timeline. */
  outsideScrollTops: number[];
  argRows: number;
  clampToggles: number;
  argsHeaderTop: number | null;
  /** The topmost element at the confirm button's center point is the button itself: not clipped, not covered, inside the viewport. */
  confirmHit: boolean;
}

async function readSaveWindowState(): Promise<SaveWindowState | null> {
  return browser.execute(
    (panelSelector: string, areaSelector: string) => {
      const panel = document.querySelector<HTMLElement>(panelSelector);
      const area = document.querySelector<HTMLElement>(areaSelector);
      const confirm = Array.from(document.querySelectorAll("button")).find((button) =>
        ["Confirm", "确认"].includes(button.getAttribute("aria-label") ?? ""),
      );
      if (!panel || !area || !confirm) return null;
      const scrollsVertically = (element: Element) => {
        const overflowY = getComputedStyle(element).overflowY;
        return (
          (overflowY === "auto" || overflowY === "scroll") &&
          element.scrollHeight > element.clientHeight + 1
        );
      };
      const verticalScrollers = [panel, ...Array.from(panel.querySelectorAll("*"))]
        .filter(scrollsVertically)
        .map((element) =>
          element === area
            ? "scroll-area"
            : element === panel
              ? "panel"
              : `${element.tagName}.${String(element.className)}`,
        );
      const outsideScrollTops = Array.from(document.querySelectorAll<HTMLElement>("*"))
        .filter((element) => !panel.contains(element) && scrollsVertically(element))
        .map((element) => element.scrollTop);
      const confirmRect = confirm.getBoundingClientRect();
      const hit = document.elementFromPoint(
        confirmRect.left + confirmRect.width / 2,
        confirmRect.top + confirmRect.height / 2,
      );
      const header = panel.querySelector('[data-workflow-save-args="true"] th');
      const panelRect = panel.getBoundingClientRect();
      return {
        viewportHeight: window.innerHeight,
        panelTop: panelRect.top,
        panelBottom: panelRect.bottom,
        areaTop: area.getBoundingClientRect().top,
        areaScrollTop: area.scrollTop,
        areaClientHeight: area.clientHeight,
        areaScrollHeight: area.scrollHeight,
        verticalScrollers,
        outsideScrollTops,
        argRows: panel.querySelectorAll("[data-workflow-save-arg]").length,
        clampToggles: panel.querySelectorAll('[data-workflow-save-clamp-toggle="true"]').length,
        argsHeaderTop: header ? header.getBoundingClientRect().top : null,
        confirmHit: hit === confirm || confirm.contains(hit),
      };
    },
    PANEL,
    SCROLL_AREA,
  );
}

async function wheelOverScrollArea(deltaY: number) {
  await browser
    .action("wheel")
    .scroll({ origin: await $(SCROLL_AREA), deltaY, duration: 0 })
    .perform();
}

describe("动态工作流 · 保存确认窗的长内容", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWS-01 超长说明 + 40 个实参 + 长脚本：一个滚动区、选项钉底、长内容折叠且键盘可达，滚轮只动滚动区，矮屏整窗滚动", async function () {
    this.timeout(240000);

    expect((await readDynamicWorkflowGrayMockStatus()).scenario).toBe("alwaysOn");

    await sendV4Prompt(`${MARKER} 把刚才的工作流保存下来`);
    await waitForV4PermissionDialogInComposerDock();

    // 1) Window: at most min(72% viewport, 42rem), the whole window inside the viewport, the confirm button clickable; only the scroll region scrolls vertically.
    let state: SaveWindowState | null = null;
    await browser.waitUntil(
      async () => {
        state = await readSaveWindowState();
        return state !== null && state.confirmHit;
      },
      { timeout: 30000, timeoutMsg: "保存确认窗没有渲染出限高布局，或确认按钮被挤出视口" },
    );
    const initial = state as unknown as SaveWindowState;
    expect(initial.panelTop).toBeGreaterThanOrEqual(0);
    expect(initial.panelBottom).toBeLessThanOrEqual(initial.viewportHeight);
    expect(initial.panelBottom - initial.panelTop).toBeLessThanOrEqual(
      Math.min(initial.viewportHeight * 0.72, PANEL_CAP_REM_PX) + 1,
    );
    expect(initial.verticalScrollers).toEqual(["scroll-area"]);

    // 2) Folds: the description and whenToUse each have an "展开" (expand), the arguments show only their first 8 rows.
    expect(initial.clampToggles).toBe(2);
    expect(initial.argRows).toBe(ARGS_PREVIEW_ROWS);

    // 3) Keyboard: focus starts on the first option; Shift+Tab leaves the option loop and lands on the scroll region's last control (the script toggle),
    //    once more reaches "显示全部" (show all), and Enter expands all arguments.
    const readFocus = () =>
      browser.execute((areaSelector: string) => {
        const active = document.activeElement;
        return {
          inArea: Boolean(active?.closest(areaSelector)),
          isOption: active?.getAttribute("role") === "option",
          text: active?.textContent?.trim() ?? "",
        };
      }, SCROLL_AREA);
    await browser.waitUntil(async () => (await readFocus()).isOption, {
      timeout: 5000,
      timeoutMsg: "保存确认窗打开后焦点不在选项上",
    });
    await browser.keys(["Shift", "Tab"]);
    const onScript = await readFocus();
    expect(onScript.inArea).toBe(true);
    expect(onScript.text).toContain("显示完整脚本");
    await browser.keys(["Shift", "Tab"]);
    const onShowAll = await readFocus();
    expect(onShowAll.inArea).toBe(true);
    expect(onShowAll.text).toContain(`显示全部 ${ARGS_TOTAL} 个参数`);
    await browser.keys(["Enter"]);

    // 4) Expand the script again: still only one vertical scroll region, the window no taller, confirm still clickable.
    const scriptToggle = await $("button*=显示完整脚本");
    await scriptToggle.click();
    // In the failure log the script expand animation grew scrollHeight from 2589 on to 2604, invalidating the old endpoint.
    // Measure sizes only after the corresponding content's real expand animation finishes; no fixed pause and no loosening of the scroll-isolation assertion.
    await browser.waitUntil(
      () =>
        browser.execute((areaSelector: string) => {
          const content = document.querySelector(
            `${areaSelector} [data-slot="collapsible-content"][data-state="open"]`,
          );
          return (
            Boolean(content) &&
            content!
              .getAnimations({ subtree: true })
              .every((animation) => animation.playState === "finished")
          );
        }, SCROLL_AREA),
      { timeout: 15000, timeoutMsg: "脚本展开动画未完成，不能测量滚动终点" },
    );
    await browser.waitUntil(
      async () => {
        state = await readSaveWindowState();
        return state !== null && state.argRows === ARGS_TOTAL;
      },
      { timeout: 15000, timeoutMsg: "键盘回车「显示全部」后实参没有全部展开" },
    );
    const expanded = state as unknown as SaveWindowState;
    expect(expanded.verticalScrollers).toEqual(["scroll-area"]);
    expect(expanded.panelBottom - expanded.panelTop).toBeLessThanOrEqual(
      Math.min(expanded.viewportHeight * 0.72, PANEL_CAP_REM_PX) + 1,
    );
    expect(expanded.confirmHit).toBe(true);

    // 5) Wheel: starting from the top, scroll once with the pointer over the scroll region; the scroll region moves by the scroll amount, the scroll container outside the window does not move at all.
    await browser.execute((areaSelector: string) => {
      const area = document.querySelector(areaSelector);
      if (area) area.scrollTop = 0;
    }, SCROLL_AREA);
    const before = await readSaveWindowState();
    await wheelOverScrollArea(600);
    await browser.waitUntil(async () => ((await readSaveWindowState())?.areaScrollTop ?? 0) > 0, {
      timeout: 5000,
      timeoutMsg: "滚轮没有滚动保存确认窗的滚动区",
    });
    const afterWheel = await readSaveWindowState();
    expect(afterWheel?.outsideScrollTops).toEqual(before?.outsideScrollTops);

    // 6) Sticky header: scroll the arguments table to its middle; the header sticks to the scroll region's top edge.
    await browser.execute((areaSelector: string) => {
      const area = document.querySelector(areaSelector);
      const row = area?.querySelector('[data-workflow-save-arg="arg20"]');
      if (area && row) {
        area.scrollTop += row.getBoundingClientRect().top - area.getBoundingClientRect().top;
      }
    }, SCROLL_AREA);
    const midTable = await readSaveWindowState();
    expect(midTable?.argsHeaderTop).not.toBeNull();
    expect(Math.abs((midTable?.argsHeaderTop ?? 0) - (midTable?.areaTop ?? 0))).toBeLessThanOrEqual(
      1,
    );

    // 7) Scroll to the bottom and scroll again: the gesture stops inside the scroll region, never chaining to the conversation timeline.
    await browser.execute((areaSelector: string) => {
      const area = document.querySelector(areaSelector);
      if (area) area.scrollTop = area.scrollHeight;
    }, SCROLL_AREA);
    const atEnd = await readSaveWindowState();
    await wheelOverScrollArea(600);
    const pastEnd = await readSaveWindowState();
    expect(pastEnd?.areaScrollTop).toBe(atEnd?.areaScrollTop);
    expect(pastEnd?.outsideScrollTops).toEqual(atEnd?.outsideScrollTops);

    // 8) Short screen: with the content area below 36rem, the pinned-bottom options, feedback and confirm may exceed the cap, so the whole window falls back to the single scroll region,
    //    the options scrolling with the content; at the bottom the confirm button is clickable. Restore the original size afterwards.
    const originalSize = await browser.electron.execute((electron, shortHeight: number) => {
      const win = electron.BrowserWindow.getAllWindows().find((w) => w.isVisible())!;
      // getContentSize is always [width, height]; Electron's types only say number[].
      const [width, height] = win.getContentSize() as [number, number];
      win.setMinimumSize(320, 400);
      win.setContentSize(width, shortHeight);
      return { width, height };
    }, SHORT_VIEWPORT_PX);
    await browser.waitUntil(
      async () => (await browser.execute(() => window.innerHeight)) === SHORT_VIEWPORT_PX,
      { timeout: 10000, timeoutMsg: "窗口没有缩到矮屏高度" },
    );
    const short = await readSaveWindowState();
    expect(short?.verticalScrollers).toEqual(["panel"]);
    expect((short?.panelBottom ?? 0) - (short?.panelTop ?? 0)).toBeLessThanOrEqual(
      SHORT_VIEWPORT_PX * 0.72 + 1,
    );
    await browser.execute((panelSelector: string) => {
      const panel = document.querySelector(panelSelector);
      if (panel) panel.scrollTop = panel.scrollHeight;
    }, PANEL);
    expect((await readSaveWindowState())?.confirmHit).toBe(true);
    await browser.electron.execute((electron, size: { width: number; height: number }) => {
      const win = electron.BrowserWindow.getAllWindows().find((w) => w.isVisible())!;
      win.setContentSize(size.width, size.height);
    }, originalSize);
    await browser.waitUntil(
      async () => (await browser.execute(() => window.innerHeight)) === originalSize.height,
      { timeout: 10000, timeoutMsg: "窗口没有恢复原尺寸" },
    );

    // 9) Refuse: nothing written to disk, the turn wraps up.
    await denyV4PermissionWithFeedback("先不保存");
    await waitForV4TimelineContaining(FINAL_MARKER, 60000);
    await expect(access(SAVED_FILE)).rejects.toThrow();
  });
});
