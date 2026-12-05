import type { Server } from "node:http";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  TID_BROWSER_ADDRESS_INPUT,
  TID_BROWSER_DESIGN_SLIDE_COUNTER,
  TID_BROWSER_DESIGN_TOOLBAR,
  TID_BROWSER_ELEMENT_PICKER_BUTTON,
  TID_BROWSER_EXPORT_PDF_ITEM,
  TID_BROWSER_EXPORT_PNG_ITEM,
  TID_BROWSER_MORE_BUTTON,
  TID_BROWSER_OPEN_EXTERNAL_ITEM,
  TID_BROWSER_RESPONSIVE_BUTTON,
  TID_BROWSER_RESPONSIVE_PRESET_OPTION,
  TID_BROWSER_RESPONSIVE_PRESET_SELECT,
  TID_BROWSER_RESPONSIVE_TOOLBAR,
  TID_BROWSER_RESPONSIVE_VIEWPORT,
  TID_BROWSER_SITE_SETTINGS_ITEM,
  TID_SIDE_PANE_FULL_VIEW_TOGGLE,
  TID_SIDE_PANE_TOGGLE,
} from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom, clickTestIdByWebDriver } from "#e2e/helpers/desktop-app";
import { openFirstBrowserTab } from "#e2e/helpers/browser-side-pane";
import {
  enableDesignPlugin,
  closeFixtureServer,
  guestEval,
  navigateBrowser,
  startFixtureServer,
  waitForTestIdText,
} from "#e2e/helpers/browser-design-mode";
import { prepareV4ConversationE2E, setV4ElectronWindowSize } from "#e2e/helpers/v4-conversation";

// BU-E2E-023: page tools of the built-in browser for design drafts (without going through a model).
// - Device presets (docs/browser-use/2026-10-16-browser-device-presets-and-export-spec.md): after choosing "Phone / Tablet"
//   the free-size viewport and the guest's innerWidth/innerHeight become the preset size.
// - Export PNG / PDF: the save dialog is returned a path by the main-side dialog mock, and it asserts the file lands on disk with the correct magic number (without touching the native save dialog).
// - file:// auto refresh (docs/browser-use/2026-11-03-browser-element-screenshot-and-live-reload-spec.md):
//   change the CSS loaded by the page → the page refreshes and the new style takes effect; change a file in the same directory that the page did not load → no refresh.
// - guest preload design bridge (embeddedBrowserDesignBridge.ts): construct messages by postMessage in the page's main world,
//   a valid message changes the page-flip count; messages over 256 KB of UTF-8 bytes (with the character count not over) or coming from a child iframe are dropped.

type ElectronMock = Awaited<ReturnType<typeof browser.electron.mock>>;

const PAGE_TITLE = "E2E design page tools";
const SLIDE_COUNT = 3;

const SITE_TITLE = "E2E site settings";

let tempDir = "";
let site: { server: Server; origin: string };
let pagePrefix = "";

function pageHtml(): string {
  const slides = Array.from(
    { length: SLIDE_COUNT },
    (_, index) => `<section class="slide" id="s${index + 1}"><h2>Slide ${index + 1}</h2></section>`,
  ).join("");
  return `<!doctype html><html data-zcode-design><head><title>${PAGE_TITLE}</title>
<link rel="stylesheet" href="style.css"></head><body><h1 id="title">E2E_PAGE_TOOLS</h1>${slides}</body></html>`;
}

function styleCss(color: string): string {
  return `body { margin: 0; font-family: sans-serif; }
section.slide { height: 100vh; box-sizing: border-box; padding: 40px; }
#title { color: ${color}; }`;
}

describe("BU-E2E-023：内置浏览器设备预设、导出、file:// 自动刷新与设计桥校验", () => {
  let saveDialog: ElectronMock;

  before(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "zcode-e2e-design-page-"));
    await writeFile(join(tempDir, "index.html"), pageHtml(), "utf8");
    await writeFile(join(tempDir, "style.css"), styleCss("rgb(255, 0, 0)"), "utf8");
    await writeFile(join(tempDir, "unrelated.txt"), "v1", "utf8");
    // Local HTML is loaded through the zcode-html:// preview protocol, and the guest's address is not file://
    pagePrefix = "zcode-html://";
    site = await startFixtureServer((_request, response) => {
      response.setHeader("content-type", "text/html; charset=utf-8");
      response.end(`<!doctype html><title>${SITE_TITLE}</title><p>site</p>`);
    });
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await closeFixtureServer(site?.server ?? null);
    await rm(tempDir, { recursive: true, force: true });
    await clearAppData();
  });

  it("预设改视口、导出落盘、只为已加载资源自动刷新、设计桥拒收超限与非本页消息", async function () {
    this.timeout(240_000);
    await prepareV4ConversationE2E();
    await enableDesignPlugin();
    // Run the whole case at 150% scaling on a Windows preview machine's 1280×800 screen (about 853 DIP wide): the right panel is about 260px wide.
    // The minimum macOS window height is 640, so the height is taken as 640.
    await setV4ElectronWindowSize(853, 640);
    await openFirstBrowserTab();
    const pageUrl = pathToFileURL(join(tempDir, "index.html")).href;
    await navigateBrowser(pageUrl, PAGE_TITLE, pagePrefix);
    await $(`[data-testid="${TID_BROWSER_DESIGN_TOOLBAR}"]`).waitForDisplayed({
      timeout: 15_000,
      timeoutMsg: "file:// 设计稿页面没有出现设计工具行",
    });

    // In a narrow panel the address bar must not cover the right-hand buttons: the button center point hits the button itself (after the address bar lost focus px-14 once overflowed and covered three buttons).
    await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
    await expectToolbarButtonsOnTop();

    // Device presets: phone 390×844, then switch to tablet 834×1112.
    await clickTestIdByWebDriver(TID_BROWSER_RESPONSIVE_BUTTON);
    await selectPreset("phone", 390, 844);
    await selectPreset("tablet", 834, 1112);

    // Export PNG / PDF: the dialog mock gives a path, and main writes to disk.
    saveDialog = await browser.electron.mock("dialog", "showSaveDialog");
    const pngPath = join(tempDir, "export.png");
    const pdfPath = join(tempDir, "export.pdf");
    await saveDialog.mockResolvedValueOnce({ canceled: false, filePath: pngPath });
    await openMoreMenu();
    await clickTestIdByWebDriver(TID_BROWSER_EXPORT_PNG_ITEM);
    await waitForFileHead(pngPath, [0x89, 0x50, 0x4e, 0x47], "导出 PNG 没有写出 PNG 文件");
    await saveDialog.mockResolvedValueOnce({ canceled: false, filePath: pdfPath });
    await openMoreMenu();
    await clickTestIdByWebDriver(TID_BROWSER_EXPORT_PDF_ITEM);
    await waitForFileHead(pdfPath, [0x25, 0x50, 0x44, 0x46], "导出 PDF 没有写出 PDF 文件");
    // The default name of the save dialog uses the page title
    const calls = (saveDialog.mock.calls as unknown[][]).map((args) =>
      JSON.stringify(args[args.length - 1]),
    );
    if (!calls.some((call) => call.includes(`${PAGE_TITLE}.png`))) {
      throw new Error(`导出 PNG 的建议文件名不是页面标题：${calls.join(" | ")}`);
    }

    // The disk write completes before the success toast appears; in a narrow window it blocks the presets, so wait for the last prompt to appear and leave before testing continuous operations.
    await browser.waitUntil(
      () => browser.execute((path) => document.body.innerText.includes(path), pdfPath),
      { timeout: 10_000, timeoutMsg: "PDF 导出后未出现成功提示" },
    );
    await browser.waitUntil(
      () =>
        browser.execute(
          (paths) => paths.every((path) => !document.body.innerText.includes(path)),
          [pngPath, pdfPath],
        ),
      { timeout: 10_000, timeoutMsg: "导出成功提示未退场" },
    );
    // Right after choosing a menu item, click "More" / the preset dropdown again, and it must open (without waiting for the previous closing animation to end).
    // Before the fix: during the closing animation the old menu's "close on outside click" was still listening, and a new menu opened by clicking the trigger was closed by it on the spot.
    await saveDialog.mockResolvedValueOnce({ canceled: true, filePath: "" });
    await openMoreMenu();
    await clickTestIdByWebDriver(TID_BROWSER_EXPORT_PNG_ITEM);
    await openMoreMenu();
    await closeMoreMenu();
    await clickTestIdByWebDriver(TID_BROWSER_RESPONSIVE_PRESET_SELECT);
    await clickTestIdByWebDriver(`${TID_BROWSER_RESPONSIVE_PRESET_OPTION}-phone`);
    await clickTestIdByWebDriver(TID_BROWSER_RESPONSIVE_PRESET_SELECT);
    await $(`[data-testid="${TID_BROWSER_RESPONSIVE_PRESET_OPTION}-tablet"]`).waitForDisplayed({
      timeout: 5_000,
      timeoutMsg: "选完预设马上再点预设下拉，下拉没有打开",
    });
    await clickTestIdByWebDriver(`${TID_BROWSER_RESPONSIVE_PRESET_OPTION}-tablet`);

    // file:// auto refresh: a file in the same directory that the page did not load changed, no refresh.
    await setReloadMarker();
    await writeFile(join(tempDir, "unrelated.txt"), "v2", "utf8");
    await browser.pause(3_000);
    if ((await guestEval(pagePrefix, "window.__e2eReloadMarker === 1")) !== true) {
      throw new Error("改了页面没加载的文件，页面却刷新了");
    }
    // Change the CSS loaded by the page: refresh, and the new style takes effect.
    await writeFile(join(tempDir, "style.css"), styleCss("rgb(0, 128, 0)"), "utf8");
    await browser.waitUntil(
      async () =>
        (await guestEval(
          pagePrefix,
          "window.__e2eReloadMarker === undefined && getComputedStyle(document.getElementById('title')).color",
        )) === "rgb(0, 128, 0)",
      { timeout: 20_000, timeoutMsg: "改了页面加载的 CSS，页面没有自动刷新" },
    );

    // Design bridge: a valid message changes the page-flip count (positive control).
    await waitForTestIdText(TID_BROWSER_DESIGN_SLIDE_COUNTER, `1 / ${SLIDE_COUNT}`);
    await postSlideChanged(2);
    await waitForTestIdText(TID_BROWSER_DESIGN_SLIDE_COUNTER, `3 / ${SLIDE_COUNT}`);
    // 90 thousand characters (under 256K) but about 270 thousand UTF-8 bytes: over the limit by bytes, dropped.
    await postSlideChanged(0, "中".repeat(90_000));
    // A child iframe sending to the parent page: the source is not this page's window, dropped.
    await guestEval(
      pagePrefix,
      `(() => { const frame = document.createElement("iframe");
        frame.srcdoc = ${JSON.stringify(
          `<script>parent.postMessage({ __zcodeDesign: 1, events: [{ type: "slide-changed", index: 1, count: ${SLIDE_COUNT} }] }, "*");</script>`,
        )};
        document.body.appendChild(frame); return true; })()`,
    );
    await browser.pause(2_000);
    await waitForTestIdText(TID_BROWSER_DESIGN_SLIDE_COUNTER, `3 / ${SLIDE_COUNT}`);
    // The channel is still usable: send another valid message.
    await postSlideChanged(0);
    await waitForTestIdText(TID_BROWSER_DESIGN_SLIDE_COUNTER, `1 / ${SLIDE_COUNT}`);

    // Site settings entry (narrow panel): the entry in the address bar is hidden and provided by the "More" menu instead, and opening it leads to the same site permission settings page.
    // The address bar is too narrow to type in, so the page itself navigates to an http page (file:// has no site permissions).
    await guestEval(pagePrefix, `location.href = ${JSON.stringify(`${site.origin}/`)}; true`);
    await browser.waitUntil(
      async () => (await guestEval(site.origin, "document.title")) === SITE_TITLE,
      {
        timeout: 15_000,
        timeoutMsg: "内置浏览器没有跳到 http 测试页",
      },
    );
    await expectSiteSettingsInMoreMenu(true);
    await closeMoreMenu();
    // Wide panel (right panel viewed full screen): the address bar has the entry, and the "More" menu does not duplicate it.
    await clickTestIdByDom(TID_SIDE_PANE_FULL_VIEW_TOGGLE);
    await $(`[data-testid="browser-permission-trigger"]`).waitForDisplayed({
      timeout: 10_000,
      timeoutMsg: "全屏查看后地址栏里没有出现站点设置入口",
    });
    await expectSiteSettingsInMoreMenu(false);
    await closeMoreMenu();
    await clickTestIdByDom(TID_SIDE_PANE_FULL_VIEW_TOGGLE);
    await expectSiteSettingsInMoreMenu(true);
    await clickTestIdByWebDriver(TID_BROWSER_SITE_SETTINGS_ITEM);
    await browser.waitUntil(
      async () =>
        (await browser.execute(
          () =>
            document.querySelector('[data-testid="browser-site-permissions"] h1')?.textContent ??
            null,
        )) === site.origin,
      { timeout: 10_000, timeoutMsg: "点「更多」里的站点权限后没有打开该站点的权限设置页" },
    );
    // Go back to the Browser tab to continue the narrow-window checks that follow.
    await browser.execute(() => {
      document.querySelector<HTMLElement>('[data-side-pane-tab-id^="browser:"]')?.click();
    });
    await $(`[data-testid="${TID_BROWSER_RESPONSIVE_TOOLBAR}"]`).waitForDisplayed({
      timeout: 10_000,
      timeoutMsg: "从站点权限页回到 Browser tab 后尺寸工具行没有显示",
    });

    // On a design draft page the size controls merge into the same row as the design toolbar; in a narrow window (such as a 1366 wide screen at 150% scaling) when it does not fit they wrap,
    // and the leftmost preset dropdown must lie entirely inside the toolbar, must not be clipped, and must not need horizontal scrolling to reach.
    // The design toolbar appears only on design draft pages: go back to the design draft page first, then check.
    await navigateBrowser(pageUrl, PAGE_TITLE, pagePrefix);
    await setV4ElectronWindowSize(760, 720);
    // After a resize the conversation that is too narrow collapses the sidebar asynchronously; wait for that state and then expand manually, to avoid measuring a hidden zero-size control.
    const sidePaneToggle = $(`[data-testid="${TID_SIDE_PANE_TOGGLE}"]`);
    await browser.waitUntil(
      async () =>
        ["Expand side pane", "展开侧边面板"].includes(
          (await sidePaneToggle.getAttribute("aria-label")) ?? "",
        ),
      { timeout: 10_000, timeoutMsg: "缩窄窗口后侧栏未完成自动收起" },
    );
    await sidePaneToggle.click();
    await $(`[data-testid="${TID_BROWSER_DESIGN_TOOLBAR}"]`).waitForDisplayed();
    let presetReach = "unknown";
    try {
      await browser.waitUntil(
        async () => {
          presetReach = (await browser.execute(
            (toolbarId, controlsId, presetId) => {
              const toolbar = document.querySelector<HTMLElement>(`[data-testid="${toolbarId}"]`);
              const preset = document.querySelector<HTMLElement>(`[data-testid="${presetId}"]`);
              if (!toolbar || !preset) return "missing";
              if (!toolbar.contains(document.querySelector(`[data-testid="${controlsId}"]`)))
                return "not-merged";
              if (toolbar.scrollWidth > toolbar.clientWidth)
                return `overflowing ${toolbar.scrollWidth}/${toolbar.clientWidth}`;
              const bar = toolbar.getBoundingClientRect();
              const rect = preset.getBoundingClientRect();
              if (rect.width === 0 || rect.height === 0) return "hidden";
              return rect.left >= bar.left && rect.right <= bar.right ? "reachable" : "clipped";
            },
            TID_BROWSER_DESIGN_TOOLBAR,
            TID_BROWSER_RESPONSIVE_TOOLBAR,
            TID_BROWSER_RESPONSIVE_PRESET_SELECT,
          )) as string;
          return presetReach === "reachable";
        },
        { timeout: 10_000 },
      );
    } catch {
      throw new Error(`窄窗口下设计工具栏里的预设下拉不可见或被裁掉：${presetReach}`);
    }
    await selectPreset("phone", 390, 844);
  });
});

/** Click "More" and wait for the menu item to appear (no retry: the menu must be re-openable at once even during the previous closing animation) */
async function openMoreMenu(): Promise<void> {
  await clickTestIdByWebDriver(TID_BROWSER_MORE_BUTTON);
  await $(`[data-testid="${TID_BROWSER_OPEN_EXTERNAL_ITEM}"]`).waitForDisplayed({
    timeout: 10_000,
    timeoutMsg: "点「更多」后菜单没有打开",
  });
}

/** Open the "More" menu, assert the site permission item is / is not there; the menu stays open */
async function expectSiteSettingsInMoreMenu(present: boolean): Promise<void> {
  await openMoreMenu();
  // Menu items appear with the address bar width (ResizeObserver); give the layout a little time to settle
  await browser.pause(500);
  const exists = await $(`[data-testid="${TID_BROWSER_SITE_SETTINGS_ITEM}"]`).isExisting();
  if (exists !== present) {
    throw new Error(
      present ? "窄面板「更多」菜单里没有站点权限项" : "宽面板「更多」菜单里不应重复站点权限项",
    );
  }
}

async function closeMoreMenu(): Promise<void> {
  await browser.keys("Escape");
  await $(`[data-testid="${TID_BROWSER_OPEN_EXTERNAL_ITEM}"]`).waitForExist({
    reverse: true,
    timeout: 10_000,
  });
}

async function selectPreset(
  id: string,
  width: number,
  height: number,
  urlPrefix: string = pagePrefix,
): Promise<void> {
  await clickTestIdByWebDriver(TID_BROWSER_RESPONSIVE_PRESET_SELECT);
  await clickTestIdByWebDriver(`${TID_BROWSER_RESPONSIVE_PRESET_OPTION}-${id}`);
  await browser.waitUntil(
    async () =>
      (await browser.execute((viewportTestId) => {
        const viewport = document.querySelector<HTMLElement>(`[data-testid="${viewportTestId}"]`);
        return `${viewport?.dataset.responsiveWidth}x${viewport?.dataset.responsiveHeight}`;
      }, TID_BROWSER_RESPONSIVE_VIEWPORT)) === `${width}x${height}`,
    { timeout: 10_000, timeoutMsg: `选预设 ${id} 后视口没有变成 ${width}×${height}` },
  );
  await browser.waitUntil(
    async () =>
      (await guestEval(urlPrefix, "`${window.innerWidth}x${window.innerHeight}`")) ===
      `${width}x${height}`,
    {
      timeout: 10_000,
      timeoutMsg: `选预设 ${id} 后页面 innerWidth/innerHeight 不是 ${width}×${height}`,
    },
  );
}

async function expectToolbarButtonsOnTop(): Promise<void> {
  const ids = [
    TID_BROWSER_RESPONSIVE_BUTTON,
    TID_BROWSER_ELEMENT_PICKER_BUTTON,
    TID_BROWSER_MORE_BUTTON,
  ];
  let covered: string[] = [];
  try {
    await browser.waitUntil(
      async () => {
        covered = (await browser.execute((testIds: string[]) => {
          return testIds.filter((id) => {
            const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
            if (!element) return true;
            const box = element.getBoundingClientRect();
            const hit = document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            );
            return !element.contains(hit);
          });
        }, ids)) as string[];
        return covered.length === 0;
      },
      { timeout: 10_000 },
    );
  } catch {
    throw new Error(`窄面板里浏览器工具栏按钮被盖住：${covered.join(", ")}`);
  }
}

async function setReloadMarker(): Promise<void> {
  await guestEval(pagePrefix, "window.__e2eReloadMarker = 1");
}

async function postSlideChanged(index: number, padding?: string): Promise<void> {
  const event = {
    type: "slide-changed",
    index,
    count: SLIDE_COUNT,
    ...(padding ? { padding } : {}),
  };
  await guestEval(
    pagePrefix,
    `window.postMessage({ __zcodeDesign: 1, events: [${JSON.stringify(event)}] }, "*"); true`,
  );
  if (padding) {
    await browser.pause(2_000);
  }
}

async function waitForFileHead(path: string, head: number[], timeoutMsg: string): Promise<void> {
  await browser.waitUntil(
    async () => {
      try {
        if ((await stat(path)).size < head.length) return false;
        const bytes = await readFile(path);
        return head.every((value, index) => bytes[index] === value);
      } catch {
        return false;
      }
    },
    { timeout: 20_000, timeoutMsg },
  );
}
