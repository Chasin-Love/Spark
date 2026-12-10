import { chmod, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Key } from "webdriverio";
import {
  TID_BROWSER_DESIGN_INSPECTOR,
  TID_BROWSER_DESIGN_PANEL_BUTTON,
  TID_BROWSER_DESIGN_SLIDE_COUNTER,
  TID_BROWSER_DESIGN_SLIDE_NEXT,
  TID_BROWSER_DESIGN_SOURCE_STATUS,
  TID_BROWSER_DESIGN_TOOLBAR,
  TID_BROWSER_ELEMENT_PICKER_BUTTON,
  TID_BROWSER_REFRESH_BUTTON,
  TID_SIDE_PANE_FULL_VIEW_HOST,
  TID_WEB_ELEMENT_CONTEXT_CHIP,
} from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom } from "#e2e/helpers/desktop-app";
import {
  clickCloseButton,
  openFirstBrowserTab,
  readBrowserTabIds,
  waitForTabCount,
} from "#e2e/helpers/browser-side-pane";
import {
  enableDesignPlugin,
  clickGuestElement,
  ELEMENT_TOKEN_SELECTOR,
  closeFixtureServer,
  countElementTokens,
  deleteLastElementToken,
  guestEval,
  hasReadyAttachment,
  holdGuestCapture,
  navigateBrowser,
  pressGuestUndo,
  readHeldCaptureCalls,
  releaseHeldCapture,
  selectGuestElement,
  startFixtureServer,
  typeAfterLastElementToken,
  readDataCount,
  waitForElementTokens,
  waitForReadyAttachment,
  waitForTestIdText,
} from "#e2e/helpers/browser-design-mode";
import { waitForUpstreamRequest } from "#e2e/helpers/conversation-session-network";
import { clickV4Send, prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// Built-in browser design tools (docs/browser-use/2026-11-03-browser-design-mode-spec.md):
// Ordinary pages show no design tool row; design-draft pages show it automatically. Picking = selecting an element as a web element reference into the input box (Shift for multi-select, a plain click replaces),
// changing a value in the property panel writes straight back to the local HTML source file without refreshing the page, Cmd/Ctrl + Z undoes, and adding Shift redoes.
// Clicks in the page use main-side sendInputEvent to send real mouse events, the same path as a user clicking in the guest.

const MOD = process.platform === "darwin" ? Key.Command : Key.Control;
/** Local HTML loaded through the zcode-html:// preview protocol */
const LOCAL_GUEST_PREFIX = "zcode-html://";

const PLAIN_HTML = `<!doctype html><html><head><title>E2E plain page</title></head>
<body><p id="plain">E2E_PLAIN</p></body></html>`;

const FIXTURE_HTML = `<!doctype html>
<html data-zcode-design><head><title>E2E design mode</title>
<style>
  :root { --brand: #ff6b35; --title-size: 40px; --veil: rgba(34, 85, 238, 0.5); }
  body { margin: 0; font-family: sans-serif; }
  section.slide { height: 100vh; padding: 40px; box-sizing: border-box; }
  h1 { font-size: var(--title-size); }
  .cta { padding: 12px 20px; background: var(--brand); border-radius: 12px; color: #fff; border: 0; }
  #imp { font-size: 30px !important; }
</style></head>
<body>
  <section class="slide" id="s1"><h1 id="title">E2E_DESIGN_TITLE</h1><button class="cta" id="cta">E2E_DESIGN_CTA</button><p id="note" style="color: /* brand */ #111; /* note; a: b */ padding: 8px">E2E_NOTE</p><p id="todo" style="color: #222; /* todo">E2E_TODO</p><p id="imp" style="font-size: 18px !important">E2E_IMP</p><button id="bgimp" style="background: red !important">E2E_BGIMP</button></section>
  <section class="slide" id="s2"><h2>Second</h2></section>
  <section class="slide" id="s3"><h2>Third</h2></section>
</body></html>`;

let fixtureServer: Server | null = null;
let fixtureOrigin = "";
let fixtureUrl = "";
let localDir = "";
let localFile = "";

/** The selection count in the property panel; with no selection the panel collapses and cannot be read, counted as 0 */
async function readInspectorSelectedCount(): Promise<string> {
  return (await browser.execute(
    (id) =>
      document.querySelector(`[data-testid="${id}"]`)?.getAttribute("data-selected-count") ?? "0",
    TID_BROWSER_DESIGN_INSPECTOR,
  )) as string;
}

/** Running several cases in the same app: close the browser tab on the current UI, so the next starts from one tab, leaving no hidden old address bar or old page. */
async function closeBrowserTabs(): Promise<void> {
  for (const tabId of await readBrowserTabIds()) await clickCloseButton(tabId);
  await waitForTabCount(0);
}

async function openFreshBrowserTab(): Promise<void> {
  await closeBrowserTabs();
  await clearElementTokens();
  await openFirstBrowserTab();
}

/** The draft input box persists across cases: select all and delete the element reference left by the previous one like a user (programmatic rewriting does not withdraw the element context, and the old reference would be added back on a new selection) */
async function clearElementTokens(): Promise<void> {
  for (let attempt = 0; attempt < 5 && (await countElementTokens()) > 0; attempt += 1) {
    await browser.execute((selector) => {
      document.querySelector(selector)?.closest<HTMLElement>("[contenteditable=true]")?.focus();
    }, ELEMENT_TOKEN_SELECTOR);
    await browser.keys([MOD, "a"]);
    await browser.keys("Backspace");
    await browser.pause(300);
  }
  await waitForElementTokens(0, "清空输入框后不应还留着元素引用");
}

describe("BU-E2E-021：内置浏览器设计工具", () => {
  before(async () => {
    ({ server: fixtureServer, origin: fixtureOrigin } = await startFixtureServer(
      (request, response) => {
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.end(request.url?.startsWith("/plain") ? PLAIN_HTML : FIXTURE_HTML);
      },
    ));
    fixtureUrl = `${fixtureOrigin}/design`;
    localDir = await mkdtemp(join(tmpdir(), "zcode-e2e-design-"));
    localFile = join(localDir, "design.html");
  });

  // After the first send the UI is in the new task, and its browser stays resident (hidden): close it here, so the $() of later cases does not pick up its elements
  afterEach(async () => {
    // First delete the reference in the still-open input box, then close the tab: once closed that reference cannot be seen or deleted
    await clearElementTokens().catch(() => undefined);
    await closeBrowserTabs().catch(() => undefined);
  });

  after(async () => {
    await closeFixtureServer(fixtureServer);
    fixtureServer = null;
    if (localDir) await rm(localDir, { recursive: true, force: true });
    await clearAppData();
  });

  it("设计工具随页面出现；点选元素进输入框成引用（Shift 多选、普通点击替换），翻页，首发带引用与截图", async function () {
    this.timeout(240_000);
    await prepareV4ConversationE2E();
    await enableDesignPlugin();
    await openFreshBrowserTab();

    // Ordinary page: no design-draft signal, and no design tool row.
    await navigate(`${fixtureOrigin}/plain`, "E2E plain page");
    await browser.pause(1_500);
    if (await $(`[data-testid="${TID_BROWSER_DESIGN_TOOLBAR}"]`).isExisting()) {
      throw new Error("普通页面不应出现设计工具行");
    }

    // Local HTML has no data-zcode-design, only :root variables: opened via the zcode-html:// preview it also counts as a local page, and the design tools appear automatically (!3450 CR-01)
    const variablesFile = join(localDir, "variables.html");
    await writeFile(
      variablesFile,
      `<!doctype html><html><head><title>E2E local variables</title><style>:root { --brand: #ff6b35; }</style></head><body><p>E2E_VARIABLES</p></body></html>`,
      "utf-8",
    );
    await navigateBrowser(
      pathToFileURL(variablesFile).href,
      "E2E local variables",
      LOCAL_GUEST_PREFIX,
    );
    await $(`[data-testid="${TID_BROWSER_DESIGN_TOOLBAR}"]`).waitForDisplayed({
      timeout: 15_000,
      timeoutMsg: "本机带 :root 变量的页面应自动出现设计工具行",
    });

    // Design-draft page: the design tool row and page flipping appear automatically.
    await navigate(fixtureUrl, "E2E design mode");
    await $(`[data-testid="${TID_BROWSER_DESIGN_TOOLBAR}"]`).waitForDisplayed({
      timeout: 15_000,
      timeoutMsg: "设计稿页面没有自动出现设计工具行",
    });
    await waitForTestIdText(TID_BROWSER_DESIGN_SLIDE_COUNTER, "1 / 3");

    // Click #cta: the property panel opens, and the input box shows 1 element reference + element-1.png
    await selectGuestElement(fixtureOrigin, "#cta");
    await waitForElementTokens(1, "点选后输入框没有出现元素引用");
    // Selecting an element does not squeeze the conversation into a floating window: it stays at half screen, and the panel opens on the right of the canvas (11-11 user feedback)
    await $(`[data-testid="${TID_BROWSER_DESIGN_INSPECTOR}"]`).waitForDisplayed({
      timeout: 10_000,
      timeoutMsg: "设计稿选中元素后应打开调整面板",
    });
    await browser.pause(1_000);
    await waitForFullView(false, "选中元素后不应进完整视图");
    await waitForReadyAttachment("element-1.png");
    // An http page is not a local file: the panel states that it cannot write back directly
    await browser.waitUntil(
      async () =>
        (await $(`[data-testid="${TID_BROWSER_DESIGN_SOURCE_STATUS}"]`).getAttribute(
          "data-writable",
        )) === "false",
      { timeout: 10_000, timeoutMsg: "http 页面不应能写回源文件" },
    );

    // Shift + click #title: both elements are present
    await selectGuestElement(fixtureOrigin, "#title", { shift: true, selectedCount: "2" });
    await waitForElementTokens(2, "Shift 点选后输入框不是 2 个元素");
    await waitForReadyAttachment("element-2.png");

    // Plain click on #cta: replaces the selection, and the reference and screenshot of #title are withdrawn
    await selectGuestElement(fixtureOrigin, "#cta");
    await waitForElementTokens(1, "普通点击后应只剩 1 个元素引用");
    await browser.waitUntil(
      async () =>
        !(await hasReadyAttachment("element-2.png")) && (await hasReadyAttachment("element-1.png")),
      { timeout: 10_000, timeoutMsg: "替换选中后截图没有对应：应只剩 element-1.png" },
    );

    // Page flip: next page → count 2 / 3, and the page scrolls to the second slide.
    await clickTestIdByDom(TID_BROWSER_DESIGN_SLIDE_NEXT);
    await waitForTestIdText(TID_BROWSER_DESIGN_SLIDE_COUNTER, "2 / 3");
    await browser.waitUntil(
      async () =>
        Number(
          await guestEval(
            fixtureOrigin,
            "Math.round(document.getElementById('s2').getBoundingClientRect().top)",
          ),
        ) === 0,
      { timeout: 10_000, timeoutMsg: "翻页后页面没有滚到第二个 slide" },
    );

    // First draft send: the upstream request carries the element reference block and screenshot attachment placeholders (when the E2E model does not support images the CLI keeps only a placeholder)
    await typeAfterLastElementToken(" E2E_DESIGN_SEND make it bigger");
    await clickV4Send();
    await waitForUpstreamRequest(
      {
        includes: [
          "E2E_DESIGN_SEND",
          "# Web page elements:",
          "E2E_DESIGN_CTA",
          "](zcode-element://",
          "[Attached image/png: element-1.png]",
        ],
      },
      "草稿首发的上游请求里没有元素引用或 element-1.png 截图附件",
      45_000,
    );
  });

  it("截图在途时换了选中：不加已取消选中的元素，只引用最后选中的", async function () {
    this.timeout(120_000);
    await prepareV4ConversationE2E();
    await enableDesignPlugin();
    await openFreshBrowserTab();
    await navigate(fixtureUrl, "E2E design mode");
    await $(`[data-testid="${TID_BROWSER_DESIGN_TOOLBAR}"]`).waitForDisplayed({ timeout: 15_000 });
    await holdGuestCapture(fixtureOrigin);
    try {
      await selectGuestElement(fixtureOrigin, "#cta");
      await browser.waitUntil(async () => (await readHeldCaptureCalls()) >= 1, {
        timeout: 10_000,
        timeoutMsg: "点选后没有开始截图",
      });
      await selectGuestElement(fixtureOrigin, "#title");
    } finally {
      await releaseHeldCapture();
    }
    await waitForElementTokens(1, "截图回来后应只引用 #title");
    await browser.pause(1_500);
    const tokens = await countElementTokens();
    if (tokens !== 1) throw new Error(`截图在途时取消选中的元素不应进输入框，实际 ${tokens} 个`);
  });

  it("属性面板改数值直接写回本机 HTML，页面不刷新；Cmd/Ctrl + Z 撤销、Shift 重做；页面变量写 :root；脚本生成的元素只读", async function () {
    this.timeout(240_000);
    await writeFile(localFile, FIXTURE_HTML, "utf-8");
    await prepareV4ConversationE2E();
    await enableDesignPlugin();
    await openFreshBrowserTab();
    await navigateBrowser(pathToFileURL(localFile).href, "E2E design mode", LOCAL_GUEST_PREFIX);
    await guestEval(LOCAL_GUEST_PREFIX, "window.__e2eMark = 1");

    await selectGuestElement(LOCAL_GUEST_PREFIX, "#title");
    await waitForWritable("true", "本机 HTML 里的标题应能写回");
    await fillField("[data-design-field=fontSize]", "46");
    await waitForSource(
      (source) =>
        source ===
        FIXTURE_HTML.replace('<h1 id="title">', '<h1 id="title" style="font-size: 46px">'),
      "改字号后源文件应只多了标题的 style",
    );
    await waitForGuest("getComputedStyle(document.getElementById('title')).fontSize", "46px");

    // Focus is still on the field (no uncommitted input): Cmd/Ctrl + Z undoes the write-back
    await browser.keys([MOD, "z"]);
    await waitForSource((source) => source === FIXTURE_HTML, "撤销后源文件应回到原样");
    await waitForGuest("getComputedStyle(document.getElementById('title')).fontSize", "40px");
    await waitForFieldValue("[data-design-field=fontSize]", "40");
    await browser.keys([MOD, Key.Shift, "z"]);
    await waitForSource(
      (source) => source.includes('<h1 id="title" style="font-size: 46px">'),
      "重做后源文件应再次是 46px",
    );

    // A real Cmd/Ctrl + Z on the page (the guest preload receives isTrusted keys, !3450 CR-01): when focus is on a blank part of the page, undo / redo the write-back
    const WRITTEN = FIXTURE_HTML.replace(
      '<h1 id="title">',
      '<h1 id="title" style="font-size: 46px">',
    );
    await pressGuestUndo(LOCAL_GUEST_PREFIX);
    await waitForSource((source) => source === FIXTURE_HTML, "页面上按撤销应还原源文件");
    await pressGuestUndo(LOCAL_GUEST_PREFIX, { redo: true });
    await waitForSource((source) => source === WRITTEN, "页面上按重做应再次写回");
    // A key forged by a page script (isTrusted false) does not trigger a write-back
    await guestEval(
      LOCAL_GUEST_PREFIX,
      `(() => { for (const target of [window, document, document.body]) target.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, ctrlKey: true, bubbles: true })); return true; })()`,
    );
    await browser.pause(1_500);
    if ((await readFile(localFile, "utf-8")) !== WRITTEN) {
      throw new Error("页面伪造的撤销按键不应改动源文件");
    }
    // Focus is in the page's own input box (including one inside an open Shadow DOM): Cmd/Ctrl + Z belongs to the page's input undo, and does not undo the write-back
    await guestEval(
      LOCAL_GUEST_PREFIX,
      `(() => { const input = document.createElement("input"); input.id = "e2e-page-input"; document.body.prepend(input); const host = document.createElement("div"); host.id = "e2e-shadow-host"; document.body.prepend(host); host.attachShadow({ mode: "open", delegatesFocus: true }).append(document.createElement("input")); return true; })()`,
    );
    await pressGuestUndo(LOCAL_GUEST_PREFIX, { focusSelector: "#e2e-page-input" });
    await pressGuestUndo(LOCAL_GUEST_PREFIX, { focusSelector: "#e2e-shadow-host" });
    await browser.pause(1_500);
    if ((await readFile(localFile, "utf-8")) !== WRITTEN) {
      throw new Error("焦点在页面输入框里时按撤销不应改动源文件");
    }
    // The two inserted nodes must be deleted: write-back matches source by sibling counts at each level below <html>, and with extra nodes all elements on the page would be judged unwritable
    await guestEval(
      LOCAL_GUEST_PREFIX,
      `(() => { document.getElementById("e2e-page-input")?.remove(); document.getElementById("e2e-shadow-host")?.remove(); return true; })()`,
    );

    // Change the corner radius after multi-select: both elements are written back
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#cta", { shift: true, selectedCount: "2" });
    await waitForWritable("true", "两个元素都应能写回");
    await fillField("[data-design-field=borderRadius]", "4");
    await waitForSource(
      (source) =>
        source.includes('<h1 id="title" style="font-size: 46px; border-radius: 4px">') &&
        source.includes('<button class="cta" id="cta" style="border-radius: 4px">'),
      "多选改圆角应写到两个元素上",
    );

    // Fill opacity: written as rgba()
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#cta");
    await fillField("[data-design-alpha=background]", "50");
    await waitForSource(
      (source) => source.includes("background-color: rgba(255, 107, 53, 0.5)"),
      "改填充不透明度应写成 rgba()",
    );

    // Page variable: the value of that declaration in :root is changed
    await fillField('[data-design-variable="--title-size"]', "52");
    await waitForSource(
      (source) => source.includes("--title-size: 52px;"),
      "改页面变量应改 :root 里的声明",
    );

    // Type a new value in a field and press Esc: the input is abandoned, the source file is unchanged, and the field shows the original value (!3450 CR-03)
    const beforeEscape = await readFile(localFile, "utf-8");
    // In the full view the floating input box may cover the lower edge of the panel; focus by DOM, and do not click by coordinates
    await browser.execute(() => {
      const field = document.querySelector<HTMLInputElement>(
        '[data-design-variable="--title-size"]',
      );
      field?.focus();
      field?.select();
    });
    await browser.keys("61".split(""));
    await browser.keys("Escape");
    await waitForFieldValue('[data-design-variable="--title-size"]', "52");
    await browser.pause(1_000);
    if ((await readFile(localFile, "utf-8")) !== beforeEscape) {
      throw new Error("按 Esc 放弃的输入不应写进源文件");
    }

    // Change a variable's color with the custom color picker: the preview first changes the field value, and closing the popover must still write back (!3450 CR-02)
    const brandSwatch = await $('[data-design-variable="--brand"]').parentElement().$("button");
    await brandSwatch.click();
    await browser.execute(() => {
      const picker = document.querySelector<HTMLInputElement>('input[type="color"]');
      if (!picker) throw new Error("自定义取色器没有出现");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        picker,
        "#2255ee",
      );
      picker.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await browser.keys("Escape");
    await waitForSource(
      (source) => source.includes("--brand: #2255EE;"),
      "自定义取色后关弹层应把颜色写进 :root",
    );

    // Transparent original color: change to another color in the picker and then pick back the original (the picker gives uppercase hex), close the popover: no write-back, and the preview is restored to transparent (!3450 SG-01)
    await fillField('[data-design-alpha="--brand"]', "0");
    await waitForSource(
      (source) => source.includes("--brand: rgba(34, 85, 238, 0);"),
      "把不透明度改成 0 应写成透明的 rgba()",
    );
    const beforeRepick = await readFile(localFile, "utf-8");
    await brandSwatch.click();
    await browser.execute(() => {
      const picker = document.querySelector<HTMLInputElement>('input[type="color"]');
      if (!picker) throw new Error("自定义取色器没有出现");
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      for (const color of ["#ff0000", "#2255ee"]) {
        setValue?.call(picker, color);
        picker.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await browser.keys("Escape");
    await waitForGuest(
      "getComputedStyle(document.documentElement).getPropertyValue('--brand').trim()",
      "rgba(34, 85, 238, 0)",
    );
    await browser.pause(1_000);
    if ((await readFile(localFile, "utf-8")) !== beforeRepick) {
      throw new Error("选回原色关弹层不应写回源文件");
    }

    // The picker first takes a color on the palette (including the eyedropper taking the same color), then clicking this swatch: it must still write back (!3450 SG-01)
    await brandSwatch.click();
    const paletteHex = (await browser.execute(() => {
      const swatch = [...document.querySelectorAll<HTMLButtonElement>("button[aria-label]")].find(
        (button) =>
          /#[0-9A-F]{6}$/iu.test(button.getAttribute("aria-label") ?? "") &&
          !/2255ee/iu.test(button.getAttribute("aria-label") ?? ""),
      );
      const picker = document.querySelector<HTMLInputElement>('input[type="color"]');
      if (!swatch || !picker) throw new Error("色板或自定义取色器没有出现");
      const hex = (swatch.getAttribute("aria-label") ?? "").slice(-7);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        picker,
        hex.toLowerCase(),
      );
      picker.dispatchEvent(new Event("input", { bubbles: true }));
      swatch.setAttribute("data-e2e-palette", "1");
      return hex;
    })) as string;
    await $('[data-e2e-palette="1"]').click();
    await waitForSource(
      (source) => source.toLowerCase().includes(`--brand: ${paletteHex.toLowerCase()};`),
      "取色器取到色板同色后点色块应写回",
    );

    // After the picker previews a different color, click the swatch of the current original color: no write-back, and the page preview is restored to the original value (!3450 CR-01)
    const brandBefore = (await guestEval(
      LOCAL_GUEST_PREFIX,
      "getComputedStyle(document.documentElement).getPropertyValue('--brand').trim()",
    )) as string;
    const beforeSwatchBack = await readFile(localFile, "utf-8");
    // After the previous step's swatch click the popover may still be open: close it first, then open from the closed state
    await browser.keys("Escape");
    await brandSwatch.click();
    await browser.execute((original) => {
      const picker = document.querySelector<HTMLInputElement>('input[type="color"]');
      const swatch = [...document.querySelectorAll<HTMLButtonElement>("button[aria-label]")].find(
        (button) =>
          (button.getAttribute("aria-label") ?? "").toLowerCase().endsWith(original.toLowerCase()),
      );
      if (!picker || !swatch) throw new Error("色板或自定义取色器没有出现");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        picker,
        "#ff0000",
      );
      picker.dispatchEvent(new Event("input", { bubbles: true }));
      swatch.setAttribute("data-e2e-palette-back", "1");
    }, paletteHex);
    await $('[data-e2e-palette-back="1"]').click();
    await waitForGuest(
      "getComputedStyle(document.documentElement).getPropertyValue('--brand').trim()",
      brandBefore,
    );
    await browser.pause(1_000);
    if ((await readFile(localFile, "utf-8")) !== beforeSwatchBack) {
      throw new Error("预览后点回原色色块不应写回源文件");
    }
    await browser.keys("Escape");

    // In the same popover first click a swatch to write back, then use the picker to return to the color from before the click, and close the popover: the picker's color is written back, and the page matches the source (!3450 CR-01)
    await brandSwatch.click();
    const otherHex = (await browser.execute((original) => {
      const other = [...document.querySelectorAll<HTMLButtonElement>("button[aria-label]")].find(
        (button) => {
          const label = (button.getAttribute("aria-label") ?? "").toLowerCase();
          return /#[0-9a-f]{6}$/u.test(label) && !label.endsWith(original.toLowerCase());
        },
      );
      if (!other) throw new Error("色板里没有别的颜色");
      other.click();
      return (other.getAttribute("aria-label") ?? "").slice(-7);
    }, paletteHex)) as string;
    await browser.waitUntil(
      async () =>
        (await $('[data-design-variable="--brand"]').getValue()).toLowerCase() ===
        otherHex.slice(1).toLowerCase(),
      { timeout: 10_000, timeoutMsg: "点色块写回后字段应显示色块的颜色" },
    );
    await browser.execute((original) => {
      const picker = document.querySelector<HTMLInputElement>('input[type="color"]');
      if (!picker) throw new Error("自定义取色器没有出现");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        picker,
        original.toLowerCase(),
      );
      picker.dispatchEvent(new Event("input", { bubbles: true }));
    }, paletteHex);
    await browser.keys("Escape");
    await waitForSource(
      (source) => source.toLowerCase().includes(`--brand: ${paletteHex.toLowerCase()};`),
      "色块写回后再用取色器回到原色，关弹层应写回取色器的颜色",
    );
    await waitForGuest(
      "getComputedStyle(document.documentElement).getPropertyValue('--brand').trim().toLowerCase()",
      paletteHex.toLowerCase(),
    );

    // Semi-transparent page variable: the panel shows the original opacity, and changing only the color writes back still semi-transparent (!3450 CR-02)
    // The previous popover has a closing animation; wait for it to unmount before opening the next, to avoid picking up its picker
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => document.querySelectorAll('input[type="color"]').length)) ===
        0,
      { timeout: 5_000, timeoutMsg: "上一个颜色弹层没有关掉" },
    );
    await waitForFieldValue('[data-design-alpha="--veil"]', "50");
    // This cell is at the lower edge of the panel and would be covered by the floating input box in the full view: scroll to the middle and then open by DOM
    await browser.execute(() => {
      const trigger = document
        .querySelector('[data-design-variable="--veil"]')
        ?.parentElement?.querySelector<HTMLButtonElement>("button");
      trigger?.scrollIntoView({ block: "center" });
      trigger?.click();
    });
    await browser.execute(() => {
      const picker = document.querySelector<HTMLInputElement>(
        '[data-state="open"] input[type="color"]',
      );
      if (!picker) throw new Error("自定义取色器没有出现");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        picker,
        "#ff0000",
      );
      picker.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await browser.keys("Escape");
    await waitForSource(
      (source) => source.includes("--veil: rgba(255, 0, 0, 0.5);"),
      "半透明变量只改颜色，写回应保留 0.5 的不透明度",
    );

    // The inline style has CSS comments (between declarations, with semicolons and colons, and one inside a value too): when changing another property, the comments and the remaining declarations are kept as they were (!3450 CR-03)
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#note");
    await waitForWritable("true", "带注释 style 的元素应能写回");
    await fillField("[data-design-field=fontSize]", "20");
    await waitForSource(
      (source) =>
        source.includes(
          '<p id="note" style="color: /* brand */ #111; /* note; a: b */ padding: 8px; font-size: 20px">',
        ),
      "带注释的内联 style 写回后注释与其余声明应原样保留",
    );
    await waitForGuest("getComputedStyle(document.getElementById('note')).paddingTop", "8px");
    await waitForGuest(
      "getComputedStyle(document.getElementById('note')).color",
      "rgb(17, 17, 17)",
    );

    // Trailing comment not closed: add */ and then append; the appended declaration must not be swallowed into the comment (it must also take effect in the source, !3450 SG-01)
    // An inline declaration that originally had !important: changing the value keeps !important, and on the page it still overrides !important in the stylesheet (!3450 CR-01)
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#imp");
    await waitForWritable("true", "带 !important 的元素应能写回");
    await fillField("[data-design-field=fontSize]", "22");
    await waitForSource(
      (source) => source.includes('<p id="imp" style="font-size: 22px !important">'),
      "改带 !important 的声明，写回应保留 !important",
    );
    await waitForGuest("getComputedStyle(document.getElementById('imp')).fontSize", "22px");

    // When a shorthand has !important (background: red !important) and the fill is changed: the new value also carries !important and is written afterward, so source rendering matches the preview (!3450 SG-01)
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#bgimp");
    await waitForWritable("true", "简写带 !important 的元素应能写回");
    await fillField("[data-design-field=background]", "0000FF");
    await waitForSource(
      (source) =>
        source.includes(
          '<button id="bgimp" style="background: red !important; background-color: #0000FF !important">',
        ),
      "改填充时简写带 !important，新值应带 !important 写在后面",
    );
    await waitForGuest(
      "getComputedStyle(document.getElementById('bgimp')).backgroundColor",
      "rgb(0, 0, 255)",
    );

    const beforeTodo = await readFile(localFile, "utf-8");
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#todo");
    await waitForWritable("true", "带未闭合注释 style 的元素应能写回");
    await fillField("[data-design-field=fontSize]", "21");
    await waitForSource(
      (source) => source.includes('<p id="todo" style="color: #222; /* todo */ font-size: 21px">'),
      "未闭合注释应补上结尾，追加的字号写在注释外面",
    );
    await waitForGuest("getComputedStyle(document.getElementById('todo')).fontSize", "21px");
    await waitForGuest(
      "getComputedStyle(document.getElementById('todo')).color",
      "rgb(34, 34, 34)",
    );

    // A change written by itself does not trigger auto refresh
    await browser.pause(1_500);
    if ((await guestEval(LOCAL_GUEST_PREFIX, "window.__e2eMark")) !== 1) {
      throw new Error("写回源文件后页面不应自动刷新");
    }
    // Externally changing the file back to an earlier self-written version: it is no longer a write this tab is waiting to confirm, so it refreshes as usual, and the page follows the source (!3450 CR-01)
    await writeFile(localFile, beforeTodo, "utf-8");
    await browser.waitUntil(
      async () => (await guestEval(LOCAL_GUEST_PREFIX, "window.__e2eMark")) !== 1,
      { timeout: 15_000, timeoutMsg: "外部改回更早的自写版本后页面应自动刷新" },
    );
    await waitForGuest("getComputedStyle(document.getElementById('todo')).fontSize", "16px");

    // An external write of same-size content with the mtime changed back to the original value: looking only at mtime + size would treat it as unchanged; the main HTML carries a content hash, and refreshes as usual (!3450 CR-02)
    // First set mtime to a whole second (this touch itself refreshes once), wait for the page to reload, then make the same-size change and set mtime back to the same whole second
    const fixedSeconds = Math.floor(Date.now() / 1000) - 60;
    await utimes(localFile, fixedSeconds, fixedSeconds);
    await browser.pause(2_000);
    await waitForGuest("document.getElementById('todo').textContent", "E2E_TODO");
    await guestEval(LOCAL_GUEST_PREFIX, "window.__e2eMark = 2");
    const beforeSameSize = await readFile(localFile, "utf-8");
    await writeFile(localFile, beforeSameSize.replace("E2E_TODO", "E2E_TODX"), "utf-8");
    await utimes(localFile, fixedSeconds, fixedSeconds);
    if ((await stat(localFile)).mtimeMs !== fixedSeconds * 1000) {
      throw new Error("没能把 mtime 改回原值，这一步验不了同尺寸改动");
    }
    await browser.waitUntil(
      async () => (await guestEval(LOCAL_GUEST_PREFIX, "window.__e2eMark")) !== 2,
      { timeout: 15_000, timeoutMsg: "同尺寸、mtime 不变的外部改动后页面应自动刷新" },
    );
    await waitForGuest("document.getElementById('todo').textContent", "E2E_TODX");

    // An element inserted by script: it does not match the source, and the panel is read-only; after the insertion its following siblings do not match either (cannot be written to other elements by index)
    await guestEval(
      LOCAL_GUEST_PREFIX,
      "(() => { const d = document.createElement('div'); d.id = 'generated'; d.textContent = 'E2E_GENERATED'; document.getElementById('s1').prepend(d); return true; })()",
    );
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#generated");
    await waitForWritable("false", "脚本生成的元素不应能写回");
    if (!(await $("[data-design-field=fontSize]").getAttribute("disabled"))) {
      throw new Error("写不回的元素，数值框应只读");
    }
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#title");
    await waitForWritable("false", "兄弟节点被脚本改过后不应按序号写回");
  });

  it("写回的边界：非 UTF-8 文件只读且字节不变；带内联子元素的文字不能双击改；写回失败时页面撤回到源码的样子", async function () {
    this.timeout(180_000);
    await prepareV4ConversationE2E();
    await enableDesignPlugin();
    await openFreshBrowserTab();

    // GBK file (!3450 CR-01): strict UTF-8 decoding fails, the panel is read-only, and not a single byte of the file is touched
    const gbkFile = join(localDir, "gbk.html");
    const gbkBytes = Buffer.concat([
      Buffer.from(
        '<!doctype html><html data-zcode-design><head><meta charset="gbk"><title>E2E gbk</title></head><body><h1 id="gbk">',
      ),
      Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), // 「中文」的 GBK 编码
      Buffer.from("</h1></body></html>"),
    ]);
    await writeFile(gbkFile, gbkBytes);
    await navigateBrowser(pathToFileURL(gbkFile).href, "E2E gbk", LOCAL_GUEST_PREFIX);
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#gbk");
    await waitForWritable("false", "非 UTF-8 文件不应能写回");
    if (!(await $("[data-design-field=fontSize]").getAttribute("disabled"))) {
      throw new Error("非 UTF-8 文件的数值框应只读");
    }
    if (!(await readFile(gbkFile)).equals(gbkBytes)) throw new Error("非 UTF-8 文件不应被改动");

    // A paragraph with <strong> (!3450 SG-01): styles can be written back, but the panel shows no text box; a paragraph containing only text has its text changed in the panel and written back
    const richFile = join(localDir, "rich.html");
    await writeFile(
      richFile,
      '<!doctype html><html data-zcode-design><head><title>E2E rich</title></head><body><p id="rich">E2E <strong>RICH</strong></p><p id="plaintext">E2E_PLAIN_TEXT</p></body></html>',
      "utf-8",
    );
    await navigateBrowser(pathToFileURL(richFile).href, "E2E rich", LOCAL_GUEST_PREFIX);
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#rich");
    await waitForWritable("true", "带内联子元素的段落样式仍能写回");
    await browser.pause(500);
    if (await $("[data-design-field=text]").isExisting()) {
      throw new Error("源码里不是只含文字的元素，面板不应出文字框");
    }
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#plaintext");
    await waitForWritable("true", "只含文字的段落应能写回");
    await fillField("[data-design-field=text]", "E2E_PANEL_TEXT");
    await browser.waitUntil(
      async () =>
        (await readFile(richFile, "utf-8")).includes('<p id="plaintext">E2E_PANEL_TEXT</p>'),
      { timeout: 10_000, timeoutMsg: "面板改字应写回源码" },
    );

    // A page forging design runtime messages (!3450 CR-01): the page side has no event that can cause a write-back, and the file is unchanged
    const beforeForge = await readFile(richFile, "utf-8");
    await guestEval(
      LOCAL_GUEST_PREFIX,
      `(() => { for (const events of [[{ type: "edit-commit", property: "text", value: "E2E_FORGED" }], [{ type: "history", redo: false }]]) window.postMessage({ __zcodeDesign: 1, events }, "*"); return true; })()`,
    );
    await browser.pause(2_000);
    if ((await readFile(richFile, "utf-8")) !== beforeForge) {
      throw new Error("页面伪造的消息不应改动源文件");
    }

    // Write-back failure (file read-only, write errors, !3450 SG-02): the preview on the page is withdrawn to the source's appearance, and the file is unchanged
    await writeFile(localFile, FIXTURE_HTML, "utf-8");
    await navigateBrowser(pathToFileURL(localFile).href, "E2E design mode", LOCAL_GUEST_PREFIX);
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#title");
    await waitForWritable("true", "标题应能写回");
    await chmod(localFile, 0o444);
    try {
      await fillField("[data-design-field=fontSize]", "30");
      await waitForGuest("document.getElementById('title').getAttribute('style') ?? ''", "");
      await waitForGuest("getComputedStyle(document.getElementById('title')).fontSize", "40px");
      if ((await readFile(localFile, "utf-8")) !== FIXTURE_HTML) {
        throw new Error("写入失败时源文件不应变化");
      }
    } finally {
      await chmod(localFile, 0o644);
    }
  });

  it("自写之后一起改了 CSS 照常刷新；带 text-transform 的元素改字按源码大小写写回", async function () {
    this.timeout(180_000);
    await prepareV4ConversationE2E();
    await enableDesignPlugin();
    await openFreshBrowserTab();

    // !3450 CR-01: first write back the main HTML once with the panel, then at the same instant change the CSS referenced by the page and another file in the same directory (merged into one change event)
    const styledFile = join(localDir, "styled.html");
    const cssFile = join(localDir, "styled.css");
    await writeFile(cssFile, "#box { color: rgb(0, 0, 255); }", "utf-8");
    await writeFile(
      styledFile,
      '<!doctype html><html data-zcode-design><head><title>E2E styled</title><link rel="stylesheet" href="styled.css"></head><body><h1 id="box">E2E_BOX</h1><button id="cta" style="text-transform: uppercase">Submit order</button></body></html>',
      "utf-8",
    );
    await navigateBrowser(pathToFileURL(styledFile).href, "E2E styled", LOCAL_GUEST_PREFIX);
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#box");
    await waitForWritable("true", "标题应能写回");
    await fillField("[data-design-field=fontSize]", "30");
    await waitForGuest("getComputedStyle(document.getElementById('box')).fontSize", "30px");
    await browser.pause(1_000);
    await guestEval(LOCAL_GUEST_PREFIX, "window.__e2eStyledMark = 1");
    await Promise.all([
      writeFile(cssFile, "#box { color: rgb(255, 0, 0); }", "utf-8"),
      writeFile(join(localDir, "styled-other.txt"), "E2E_OTHER", "utf-8"),
    ]);
    await waitForGuest("getComputedStyle(document.getElementById('box')).color", "rgb(255, 0, 0)");
    if ((await guestEval(LOCAL_GUEST_PREFIX, "window.__e2eStyledMark")) === 1) {
      throw new Error("自写之后外部改了 CSS，页面应自动刷新");
    }

    // !3450 SG-01: the button has text-transform: uppercase, change the text in the panel, and the source is written back in the original case
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#cta");
    await waitForWritable("true", "按钮应能写回");
    await fillField("[data-design-field=text]", "Submit orders");
    await browser.waitUntil(
      async () => (await readFile(styledFile, "utf-8")).includes(">Submit orders</button>"),
      { timeout: 10_000, timeoutMsg: "面板改字应按输入的大小写写回（不是 SUBMIT ORDERS）" },
    );
  });

  it("输入框不收元素引用时，每轮点选只提示一次：写回重读选中不再弹，退出点选后再选会再提示", async function () {
    this.timeout(180_000);
    await prepareV4ConversationE2E();
    await enableDesignPlugin();
    await openFreshBrowserTab();
    const noticeFile = join(localDir, "notice.html");
    await writeFile(
      noticeFile,
      '<!doctype html><html data-zcode-design><head><title>E2E notice</title></head><body><h1 id="a" style="font-size: 30px">E2E_A</h1><h2 id="b">E2E_B</h2></body></html>',
      "utf-8",
    );
    await navigateBrowser(pathToFileURL(noticeFile).href, "E2E notice", LOCAL_GUEST_PREFIX);
    // !3548 round 5 CR-01: "Add reference" is always treated as the input box not accepting it; also count how many times the prompt popped up
    await browser.execute(() => {
      const w = window as unknown as {
        __e2eNotices: number;
        __e2eDispatch: typeof window.dispatchEvent;
      };
      w.__e2eNotices = 0;
      w.__e2eDispatch = window.dispatchEvent.bind(window);
      // The "Add reference" event is not dispatched, returning as nobody accepted it (dispatchEvent returns true when not preventDefault-ed)
      window.dispatchEvent = (event: Event) =>
        event.type === "spark:web-element-context-add-to-chat" ? true : w.__e2eDispatch(event);
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            const text = node.textContent ?? "";
            if (/当前没有可接收的输入框|No composer can receive/.test(text)) w.__e2eNotices += 1;
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    const readNotices = async () =>
      (await browser.execute(
        () => (window as unknown as { __e2eNotices: number }).__e2eNotices,
      )) as number;

    await selectGuestElement(LOCAL_GUEST_PREFIX, "#a");
    await browser.waitUntil(async () => (await readNotices()) >= 1, {
      timeout: 10_000,
      timeoutMsg: "输入框不收引用时应提示一次",
    });
    await waitForWritable("true", "标题应能写回");
    await fillField("[data-design-field=fontSize]", "31");
    await waitForGuest("getComputedStyle(document.getElementById('a')).fontSize", "31px");
    await fillField("[data-design-field=fontSize]", "32");
    await waitForGuest("getComputedStyle(document.getElementById('a')).fontSize", "32px");
    await browser.pause(1_500);
    if ((await readNotices()) !== 1) {
      throw new Error(`同一轮点选里写回后不应再提示，实际弹了 ${await readNotices()} 次`);
    }

    // Exit picking and enter again to pick: a new round, prompt once more
    await clickTestIdByDom(TID_BROWSER_ELEMENT_PICKER_BUTTON);
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#b");
    await browser.waitUntil(async () => (await readNotices()) === 2, {
      timeout: 10_000,
      timeoutMsg: "退出点选后重新选中应再提示一次",
    });

    // Reject only part (#b): #a goes into the input box, and when #b is rejected the prompt shows once; after that write-back re-reading the selection still does not pop it again (the guard of the one-time prompt).
    // Note: picking from the UI adds only one element per reconciliation, so "some accepted and some rejected" in the same reconciliation is unreachable, and the accepted && !rejected branch cannot be tested here.
    await browser.execute(() => {
      const w = window as unknown as { __e2eDispatch: typeof window.dispatchEvent };
      window.dispatchEvent = (event: Event) =>
        event.type === "spark:web-element-context-add-to-chat" &&
        JSON.stringify((event as CustomEvent).detail ?? {}).includes("E2E_B")
          ? true
          : w.__e2eDispatch(event);
    });
    await clickTestIdByDom(TID_BROWSER_ELEMENT_PICKER_BUTTON);
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#a");
    await selectGuestElement(LOCAL_GUEST_PREFIX, "#b", { shift: true, selectedCount: "2" });
    await browser.waitUntil(async () => (await readNotices()) === 3, {
      timeout: 10_000,
      timeoutMsg: "部分不收时应提示一次",
    });
    await fillField("[data-design-field=fontSize]", "33");
    await waitForGuest("getComputedStyle(document.getElementById('b')).fontSize", "33px");
    await fillField("[data-design-field=fontSize]", "34");
    await waitForGuest("getComputedStyle(document.getElementById('b')).fontSize", "34px");
    await browser.pause(1_500);
    if ((await readNotices()) !== 3) {
      throw new Error(`部分收下时写回后不应再提示，实际累计 ${await readNotices()} 次`);
    }
    await browser.execute(() => {
      const w = window as unknown as { __e2eDispatch: typeof window.dispatchEvent };
      window.dispatchEvent = w.__e2eDispatch;
    });
  });

  it("再点一次「选择元素」退出点选：页面点击不再被拦截、引用留在输入框；普通网页也是同一套点选，调整面板只读", async function () {
    this.timeout(180_000);
    await prepareV4ConversationE2E();
    await enableDesignPlugin();
    await openFreshBrowserTab();
    await navigate(fixtureUrl, "E2E design mode");
    await $(`[data-testid="${TID_BROWSER_DESIGN_TOOLBAR}"]`).waitForDisplayed({ timeout: 15_000 });
    // Delete the element token in the input box body: the selection on the page is cancelled in sync
    await selectGuestElement(fixtureOrigin, "#title");
    await waitForElementTokens(1, "点选后没有元素引用");
    await deleteLastElementToken();
    await browser.waitUntil(async () => (await readInspectorSelectedCount()) === "0", {
      timeout: 5_000,
      timeoutMsg: "在输入框删掉引用后页面上应取消选中",
    });
    await selectGuestElement(fixtureOrigin, "#cta");
    await waitForElementTokens(1, "点选后没有元素引用");
    await clickTestIdByDom(TID_BROWSER_ELEMENT_PICKER_BUTTON);
    await browser.waitUntil(
      async () => (await guestEval(fixtureOrigin, "document.documentElement.style.cursor")) === "",
      { timeout: 5_000, timeoutMsg: "再点「选择元素」后页面仍停在选择状态" },
    );
    await browser.waitUntil(async () => (await readInspectorSelectedCount()) === "0", {
      timeout: 5_000,
      timeoutMsg: "退出点选后应取消选中",
    });
    await waitForElementTokens(1, "退出点选后输入框里的引用应留着");
    await guestEval(
      fixtureOrigin,
      "window.__e2eClicks = 0; document.getElementById('cta').addEventListener('click', (e) => { if (!e.defaultPrevented) window.__e2eClicks += 1; }); true",
    );
    await clickGuestElement(fixtureOrigin, "#cta");
    await browser.waitUntil(
      async () => (await guestEval(fixtureOrigin, "window.__e2eClicks")) === 1,
      {
        timeout: 5_000,
        timeoutMsg: "退出点选后页面按钮的点击被拦截了",
      },
    );

    // Ordinary web page: no design tool row; "Select element" and the design draft are the same picking (unified on 11-06):
    // The element goes into the input box body as a token, the original element label does not appear, and the adjust panel is read-only and says to leave it to the Agent
    await navigate(`${fixtureOrigin}/plain`, "E2E plain page");
    await browser.pause(1_000);
    const tokensBefore = await countElementTokens();
    await selectGuestElement(fixtureOrigin, "#plain", { plainPage: true });
    await waitForElementTokens(tokensBefore + 1, "普通网页点选后元素应进输入框成 token");
    if ((await readDataCount(TID_WEB_ELEMENT_CONTEXT_CHIP)) !== null) {
      throw new Error("普通网页点选后不应再出原来的元素标签");
    }
    if (await $(`[data-testid="${TID_BROWSER_DESIGN_TOOLBAR}"]`).isExisting()) {
      throw new Error("普通网页不应出现设计工具行");
    }
    // Picking on an ordinary web page is only to add it to the chat: it does not enter the full view and does not pop up the adjust panel to block the page (11-11 user feedback)
    await browser.pause(1_000);
    await waitForFullView(false, "普通网页点选后不应进完整视图");
    if (await $(`[data-testid="${TID_BROWSER_DESIGN_INSPECTOR}"]`).isExisting()) {
      throw new Error("普通网页点选后不应打开调整面板");
    }

    // Navigating while picking is on: exit picking, the panel collapses, and the new page no longer intercepts clicks (!3548 CR-01)
    await navigate(fixtureUrl, "E2E design mode");
    await $(`[data-testid="${TID_BROWSER_DESIGN_INSPECTOR}"]`).waitForExist({
      reverse: true,
      timeout: 10_000,
      timeoutMsg: "换页后调整面板应收起",
    });
    await browser.waitUntil(
      async () =>
        (await $(`[data-testid="${TID_BROWSER_ELEMENT_PICKER_BUTTON}"]`).getAttribute(
          "aria-pressed",
        )) === "false",
      { timeout: 5_000, timeoutMsg: "换页后应退出点选" },
    );

    // After selecting in design draft A, switch to design draft B of the same structure and refresh: A's selection must not be pushed back onto B by selector (!3548 round 2 CR-01)
    await selectGuestElement(fixtureOrigin, "#cta");
    await navigate(`${fixtureOrigin}/design-b`, "E2E design mode");
    await $(`[data-testid="${TID_BROWSER_DESIGN_INSPECTOR}"]`).waitForExist({
      reverse: true,
      timeout: 10_000,
      timeoutMsg: "换到设计稿 B 后调整面板应收起",
    });
    await clickTestIdByDom(TID_BROWSER_REFRESH_BUTTON);
    await browser.pause(2_000);
    // Re-enter picking, manually open the adjust panel to look at the selection the host remembers: it can only be 0
    await clickTestIdByDom(TID_BROWSER_ELEMENT_PICKER_BUTTON);
    await clickTestIdByDom(TID_BROWSER_DESIGN_PANEL_BUTTON);
    await $(`[data-testid="${TID_BROWSER_DESIGN_INSPECTOR}"]`).waitForExist({
      timeout: 10_000,
      timeoutMsg: "点工具行的「调整面板」后面板没有打开",
    });
    if ((await readInspectorSelectedCount()) !== "0") {
      throw new Error("刷新设计稿 B 后宿主还留着设计稿 A 的选中");
    }

    // A single-page app changing route (pushState) does not re-inject: it likewise must exit picking and collapse the panel (!3548 round 3)
    await selectGuestElement(fixtureOrigin, "#cta");
    await guestEval(fixtureOrigin, "history.pushState({}, '', '/design-c'); true");
    await $(`[data-testid="${TID_BROWSER_DESIGN_INSPECTOR}"]`).waitForExist({
      reverse: true,
      timeout: 10_000,
      timeoutMsg: "单页换路由后调整面板应收起",
    });
    await browser.waitUntil(
      async () =>
        (await $(`[data-testid="${TID_BROWSER_ELEMENT_PICKER_BUTTON}"]`).getAttribute(
          "aria-pressed",
        )) === "false",
      { timeout: 5_000, timeoutMsg: "单页换路由后应退出点选" },
    );

    // Forward / back (popstate) also exits: go back to /design-b
    await selectGuestElement(fixtureOrigin, "#cta");
    await guestEval(fixtureOrigin, "history.back(); true");
    await $(`[data-testid="${TID_BROWSER_DESIGN_INSPECTOR}"]`).waitForExist({
      reverse: true,
      timeout: 10_000,
      timeoutMsg: "后退后调整面板应收起",
    });
    await browser.waitUntil(
      async () =>
        (await $(`[data-testid="${TID_BROWSER_ELEMENT_PICKER_BUTTON}"]`).getAttribute(
          "aria-pressed",
        )) === "false",
      { timeout: 5_000, timeoutMsg: "后退后应退出点选" },
    );
  });
});

const navigate = (url: string, title: string) => navigateBrowser(url, title, fixtureOrigin);

async function waitForWritable(expected: "true" | "false", timeoutMsg: string): Promise<void> {
  await browser.waitUntil(
    async () =>
      (await $(`[data-testid="${TID_BROWSER_DESIGN_SOURCE_STATUS}"]`).getAttribute(
        "data-writable",
      )) === expected,
    { timeout: 10_000, timeoutMsg },
  );
}

/** Type a value in a panel field and submit with Enter (focus stays on the field) */
async function fillField(selector: string, value: string): Promise<void> {
  const field = await $(selector);
  await field.waitForEnabled({ timeout: 10_000, timeoutMsg: `${selector} 不可编辑` });
  // A color popover just closed with Esc gives focus back to its trigger button when it collapses: wait for the popover to really unmount before focusing, so focus is not taken away halfway through typing
  await browser.waitUntil(
    async () =>
      (await browser.execute(
        () => document.querySelector("[data-radix-popper-content-wrapper]") === null,
      )) as boolean,
    { timeout: 5_000, timeoutMsg: "取色弹层没有收起" },
  );
  // In the full view the floating input box may cover the lower edge of the panel; focus and select all by DOM, and do not click by coordinates
  // Focus may have just been taken by the page (webview) or a collapsing popover: pause after focusing, and type only when focus is still on this field
  await browser.waitUntil(
    async () => {
      await browser.execute((target) => {
        const input = document.querySelector<HTMLInputElement>(target);
        input?.scrollIntoView({ block: "center" });
        input?.focus();
        input?.select();
      }, selector);
      await browser.pause(150);
      return (await browser.execute(
        (target) => document.activeElement === document.querySelector(target),
        selector,
      )) as boolean;
    },
    { timeout: 5_000, timeoutMsg: `${selector} 拿不到焦点` },
  );
  await browser.keys(value.split(""));
  await browser.keys("Enter");
}

async function waitForFullView(expected: boolean, timeoutMsg: string): Promise<void> {
  await browser.waitUntil(
    async () => {
      const mode = await $(`[data-testid="${TID_SIDE_PANE_FULL_VIEW_HOST}"]`).getAttribute(
        "data-side-pane-full-view-host",
      );
      return (mode !== null && mode !== "normal") === expected;
    },
    { timeout: 10_000, timeoutMsg },
  );
}

async function waitForFieldValue(selector: string, value: string): Promise<void> {
  await browser.waitUntil(async () => (await $(selector).getValue()) === value, {
    timeout: 10_000,
    timeoutMsg: `${selector} 应显示 ${value}`,
  });
}

async function waitForSource(
  predicate: (source: string) => boolean,
  timeoutMsg: string,
): Promise<void> {
  let last = "";
  try {
    await browser.waitUntil(
      async () => {
        last = await readFile(localFile, "utf-8");
        return predicate(last);
      },
      { timeout: 10_000 },
    );
  } catch {
    throw new Error(`${timeoutMsg}；当前源文件：\n${last}`);
  }
}

async function waitForGuest(expression: string, expected: string): Promise<void> {
  await browser.waitUntil(
    async () => (await guestEval(LOCAL_GUEST_PREFIX, expression)) === expected,
    { timeout: 10_000, timeoutMsg: `页面上 ${expression} 应为 ${expected}` },
  );
}
