import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TID_PREVIEW_PANE, TID_SIDE_PANE_TOGGLE } from "@spark/shared/test-ids";
import { clearAppData, DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

// Spec: docs/ui/preview-pane.md "File links with line numbers"; cases MFL01 (single line), MFL02 (range and multiple segments).
const MARKER = "E2E_MESSAGE_FILE_LINK_LINE_JUMP";
const CASE_RELATIVE_ROOT = "file-link-line-jump-e2e";
const CASE_ROOT = join(DEFAULT_WORKSPACE, CASE_RELATIVE_ROOT);
const SAMPLE_FILE = join(CASE_ROOT, "sample.ts");
const SAMPLE_LINE_COUNT = 150;
const PREVIEW_PANE = `[data-testid="${TID_PREVIEW_PANE}"]`;
const SIDE_PANE_TOGGLE = `[data-testid="${TID_SIDE_PANE_TOGGLE}"]`;

/** The body link text corresponds one to one with the Markdown in the fixture. */
const LINKS = {
  colonLine: "FLJ colon 42",
  hashLine: "FLJ hash 80",
  lineColumn: "FLJ line column 100",
  noLine: "FLJ no line",
  outOfRange: "FLJ out of range",
} as const;

/** The MFL02 range and multi-segment link text, corresponding one to one with the Markdown in the fixture. */
const RANGE_LINKS = {
  colonRange: "FLR colon 30-35",
  hashRange: "FLR hash L30-L35",
  hashRangeShortEnd: "FLR hash L30-35",
  hashTallRange: "FLR hash L60-L140",
  colonPastEnd: "FLR colon 140-999",
  colonMultiLine: "FLR colon 30,40",
  colonMultiRange: "FLR colon 30-35,40-42",
  colonReversed: "FLR reversed 35-30",
  colonAllOutOfRange: "FLR out of range 9999-10000",
} as const;

/** Scroll assertion for range links: center it when the whole fits; when it does not fit, put the start line at the top; near the end of the file only require the whole segment to be visible. */
type RangeScrollExpectation = "center" | "top" | "visible";

interface PreviewRangeState {
  ready: boolean;
  scrollTop: number;
  clientHeight: number;
  lineHeight: number;
  /** The expected offset (in pixels) of the range's first-line top and last-line bottom relative to the top of the scroll container's visible area; null when the row does not exist. */
  spanTop: number | null;
  spanBottom: number | null;
  /** The line numbers whose code row background color differs from ordinary rows, i.e. the visually highlighted rows. */
  highlightedLines: number[];
  /** The deduplicated set of "code background color|line number background color|line number text color" of highlighted rows; when multi-segment and single-line highlights look the same there is only 1 kind. */
  highlightStyles: string[];
  codeViewerTabCount: number;
  errorText: string;
}

interface PreviewLineState {
  ready: boolean;
  scrollTop: number;
  clientHeight: number;
  /** The offset (in pixels) of the target row's center relative to the center of the scroll container's visible area; null when the target row does not exist. */
  centerOffset: number | null;
  lineHeight: number;
  selectedLines: number[];
  codeViewerTabCount: number;
  errorText: string;
}

describe("消息正文带行号的文件链接定位", () => {
  after(async () => {
    await rm(CASE_ROOT, { recursive: true, force: true });
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("MFL01: 三种行号写法居中高亮、同文件再次点击重新定位、重新挂载不回跳、无行号与超出行数停在开头", async () => {
    await prepareSampleFile();
    await prepareV4ConversationE2E();
    await sendV4Prompt(`${MARKER}: reply with file links to ${CASE_RELATIVE_ROOT}/sample.ts.`);
    await waitForV4AssistantMessageContaining(`${MARKER}_DONE`, 90_000);
    await waitForV4Pane(
      (pane) => !pane.canStop && pane.timelineText.includes(`${MARKER}_DONE`),
      "带行号文件链接夹具回复没有完成",
      90_000,
    );

    // `a.ts:42`: first open of the preview, line 42 is centered and highlighted.
    await clickBodyFileLink(LINKS.colonLine);
    await waitForFocusedLine(42);

    // One click locates only once: after the user manually scrolls to the end of the file, collapsing and then expanding the side panel makes the CodeViewer remount,
    // and the preview must not be pulled back to line 42; the highlight of line 42 is kept.
    await scrollPreviewToBottom();
    await toggleSidePane();
    await waitForPreviewHidden();
    await toggleSidePane();
    await waitForNotRefocused(42);

    // Click the same `:42` link again: the new click relocates to line 42.
    await clickBodyFileLink(LINKS.colonLine);
    await waitForFocusedLine(42);

    // The preview is already open; click `#L80` of the same file: reuse the same tab, and jump to the new line.
    await clickBodyFileLink(LINKS.hashLine);
    await waitForFocusedLine(80);

    // `a.ts:100:5`: the column number is only parsed and not used to locate, with the same effect as `:100`.
    await clickBodyFileLink(LINKS.lineColumn);
    await waitForFocusedLine(100);

    // No line number: shown from the beginning, with no line highlighted.
    await clickBodyFileLink(LINKS.noLine);
    await waitForStaysAtTop("无行号链接");

    // Line number beyond the file's line count: first jump to a valid line, to confirm that beyond the line count it returns to the beginning rather than staying at the old position.
    await clickBodyFileLink(LINKS.colonLine);
    await waitForFocusedLine(42);
    await clickBodyFileLink(LINKS.outOfRange);
    await waitForStaysAtTop("超出行数链接");
  }).timeout(240_000);

  it("MFL02: 行号区间与多段整段高亮，放得下居中、放不下起始行置顶，超出部分截断或丢弃", async () => {
    await prepareSampleFile();
    await prepareV4ConversationE2E();
    await sendV4Prompt(`${MARKER}: reply with file links to ${CASE_RELATIVE_ROOT}/sample.ts.`);
    await waitForV4AssistantMessageContaining(`${MARKER}_DONE`, 90_000);
    await waitForV4Pane(
      (pane) => !pane.canStop && pane.timelineText.includes(`${MARKER}_DONE`),
      "带行号区间文件链接夹具回复没有完成",
      90_000,
    );

    // `a.ts:30-35`: first open of the preview, lines 30-35 are highlighted as a whole and centered.
    await clickBodyFileLink(RANGE_LINKS.colonRange);
    await waitForFocusedRange(range(30, 35), 30, 35, "center");

    // `#L60-L140` is 81 lines, exceeding the visible area: start line 60 is put at the top.
    await clickBodyFileLink(RANGE_LINKS.hashTallRange);
    await waitForFocusedRange(range(60, 140), 60, 140, "top");

    // `#L30-L35` has the same effect as `:30-35`; with a different position in between, proving it is a relocation and not staying at the old position.
    await clickBodyFileLink(RANGE_LINKS.hashRange);
    await waitForFocusedRange(range(30, 35), 30, 35, "center");

    // `:140-999` the end line is beyond the end of the file, and is clamped to the last line 150.
    await clickBodyFileLink(RANGE_LINKS.colonPastEnd);
    await waitForFocusedRange(range(140, SAMPLE_LINE_COUNT), 140, SAMPLE_LINE_COUNT, "visible");

    // `#L30-35` (end line without L) is the same as `#L30-L35`.
    await clickBodyFileLink(RANGE_LINKS.hashRangeShortEnd);
    await waitForFocusedRange(range(30, 35), 30, 35, "center");

    // `:30,40` multiple segments: both lines are highlighted, and from the start of the first segment to the end of the last one it is centered as a whole.
    await clickBodyFileLink(RANGE_LINKS.colonMultiLine);
    await waitForFocusedRange([30, 40], 30, 40, "center");

    // `:30-35,40-42` multi-segment ranges: all segments are highlighted, and lines 36-39 between the segments are not highlighted.
    await clickBodyFileLink(RANGE_LINKS.colonMultiRange);
    await waitForFocusedRange([...range(30, 35), ...range(40, 42)], 30, 42, "center");

    // `:35-30` the end line is smaller than the start line: treated as a single line with start line 35.
    await clickBodyFileLink(RANGE_LINKS.colonReversed);
    await waitForFocusedRange([35], 35, 35, "center");

    // `:9999-10000` all segments are beyond the line count: stay at the beginning, no highlight, no error.
    await clickBodyFileLink(RANGE_LINKS.colonAllOutOfRange);
    await waitForRangeStaysAtTop("全部段超出行数的区间链接");
  }).timeout(240_000);
});

function range(start: number, end: number): number[] {
  return Array.from({ length: end - start + 1 }, (_, index) => start + index);
}

async function prepareSampleFile() {
  await rm(CASE_ROOT, { recursive: true, force: true });
  await mkdir(CASE_ROOT, { recursive: true });
  const lines = Array.from(
    { length: SAMPLE_LINE_COUNT },
    (_, index) =>
      `export const flj_line_${String(index + 1).padStart(3, "0")} = "FLJ_LINE_${index + 1}";`,
  );
  await writeFile(SAMPLE_FILE, `${lines.join("\n")}\n`, "utf8");
}

async function clickBodyFileLink(label: string) {
  // The previous case's session may still be hidden-mounted in the DOM with a same-named link; click only the currently visible one.
  let link: WebdriverIO.Element | undefined;
  await browser.waitUntil(
    async () => {
      for (const candidate of await browser.$$(`button=${label}`)) {
        if (await candidate.isDisplayed()) {
          link = candidate;
          return true;
        }
      }
      return false;
    },
    { timeout: 30_000, timeoutMsg: `没有可见的文件链接 ${label}` },
  );
  if (!link) throw new Error(`没有可见的文件链接 ${label}`);
  await link.waitForStable();
  await link.waitForClickable();
  await link.click();
}

async function readPreviewLineState(targetLine: number | null): Promise<PreviewLineState> {
  return browser.execute(
    (paneSelector, line) => {
      const empty = {
        ready: false,
        scrollTop: -1,
        clientHeight: 0,
        centerOffset: null,
        lineHeight: 0,
        selectedLines: [] as number[],
        codeViewerTabCount: 0,
        errorText: "",
      };
      const codeViewerTabCount = document.querySelectorAll(
        '[data-side-pane-tab-id^="code-viewer:"]',
      ).length;
      const pane = document.querySelector<HTMLElement>(paneSelector);
      if (!pane) return { ...empty, codeViewerTabCount };
      const errorText =
        pane.querySelector<HTMLElement>(".text-destructive, .text-warning")?.textContent ?? "";
      const container = pane.querySelector<HTMLElement>("div[data-language]");
      if (!container) return { ...empty, codeViewerTabCount, errorText };

      // The CodeViewer's code rows render inside the Shadow DOM of @pierre/diffs, traversed with the same approach as findCodeViewerLineElement.
      const roots: ParentNode[] = [container];
      for (let index = 0; index < roots.length; index += 1) {
        for (const element of roots[index]!.querySelectorAll<HTMLElement>("*")) {
          if (element.shadowRoot) roots.push(element.shadowRoot);
        }
      }
      const find = (selector: string) => {
        for (const root of roots) {
          const found = root.querySelector<HTMLElement>(selector);
          if (found) return found;
        }
        return null;
      };
      const selectedLines = new Set<number>();
      for (const root of roots) {
        for (const element of root.querySelectorAll<HTMLElement>(
          "[data-line][data-selected-line]",
        )) {
          selectedLines.add(Number(element.getAttribute("data-line")));
        }
      }
      const firstLine = find('[data-line="1"]');
      const target = line === null ? null : find(`[data-line="${line}"]`);
      const containerRect = container.getBoundingClientRect();
      const targetRect = target?.getBoundingClientRect();
      return {
        ready: Boolean(firstLine),
        scrollTop: container.scrollTop,
        clientHeight: container.clientHeight,
        centerOffset: targetRect
          ? targetRect.top +
            targetRect.height / 2 -
            (containerRect.top + container.clientHeight / 2)
          : null,
        lineHeight: targetRect?.height ?? firstLine?.getBoundingClientRect().height ?? 0,
        selectedLines: [...selectedLines].sort((left, right) => left - right),
        codeViewerTabCount,
        errorText: errorText.trim(),
      };
    },
    PREVIEW_PANE,
    targetLine,
  );
}

async function waitForFocusedLine(line: number) {
  let state: PreviewLineState | null = null;
  await browser
    .waitUntil(
      async () => {
        state = await readPreviewLineState(line);
        return (
          state.ready &&
          state.scrollTop > 0 &&
          state.centerOffset !== null &&
          // The deviation between the target row center and the visible area center is no more than two row heights, i.e. "in the middle part of the visible area".
          Math.abs(state.centerOffset) <= Math.max(state.lineHeight * 2, 24) &&
          state.selectedLines.length === 1 &&
          state.selectedLines[0] === line
        );
      },
      { timeout: 20_000, interval: 200 },
    )
    .catch(() => {
      throw new Error(`第 ${line} 行没有居中高亮: ${JSON.stringify(state)}`);
    });
  // The same file always reuses one preview tab.
  expect(state!.codeViewerTabCount).toBe(1);
  expect(state!.errorText).toBe("");
}

async function scrollPreviewToBottom() {
  await browser.execute((paneSelector) => {
    const container = document
      .querySelector<HTMLElement>(paneSelector)
      ?.querySelector<HTMLElement>("div[data-language]");
    if (!container) throw new Error("预览滚动容器不存在");
    container.scrollTop = container.scrollHeight;
  }, PREVIEW_PANE);
  let state: PreviewLineState | null = null;
  await browser
    .waitUntil(
      async () => {
        state = await readPreviewLineState(SAMPLE_LINE_COUNT);
        // The last row falls in the lower half of the visible area, i.e. it has scrolled to the end.
        return (
          state.ready &&
          state.centerOffset !== null &&
          state.centerOffset > 0 &&
          state.centerOffset <= state.clientHeight / 2
        );
      },
      { timeout: 10_000, interval: 200 },
    )
    .catch(() => {
      throw new Error(`预览没有滚到文件末尾: ${JSON.stringify(state)}`);
    });
}

async function toggleSidePane() {
  let toggle: WebdriverIO.Element | undefined;
  await browser.waitUntil(
    async () => {
      for (const candidate of await browser.$$(SIDE_PANE_TOGGLE)) {
        if (await candidate.isDisplayed()) {
          toggle = candidate;
          return true;
        }
      }
      return false;
    },
    { timeout: 10_000, timeoutMsg: "没有可见的侧边面板开关" },
  );
  if (!toggle) throw new Error("没有可见的侧边面板开关");
  await toggle.click();
}

async function waitForPreviewHidden() {
  // After collapsing, the preview's code content is unmounted or invisible; when expanded again the CodeViewer remounts.
  await browser.waitUntil(
    async () =>
      browser.execute((paneSelector) => {
        const container = document
          .querySelector<HTMLElement>(paneSelector)
          ?.querySelector<HTMLElement>("div[data-language]");
        return !container || container.getClientRects().length === 0;
      }, PREVIEW_PANE),
    { timeout: 10_000, interval: 200, timeoutMsg: "折叠侧边面板后预览仍可见" },
  );
}

async function waitForNotRefocused(line: number) {
  let state: PreviewLineState | null = null;
  let stableSamples = 0;
  // Sample several times in a row: the target row is not in the middle of the visible area every time and the highlight is still there, only then is it not pulled back by an old locate request.
  await browser
    .waitUntil(
      async () => {
        state = await readPreviewLineState(line);
        const refocused =
          state.centerOffset !== null &&
          Math.abs(state.centerOffset) <= Math.max(state.lineHeight * 2, 24);
        const ok =
          state.ready &&
          !refocused &&
          state.selectedLines.length === 1 &&
          state.selectedLines[0] === line;
        stableSamples = ok ? stableSamples + 1 : 0;
        return stableSamples >= 10;
      },
      { timeout: 20_000, interval: 150 },
    )
    .catch(() => {
      throw new Error(`重新挂载后预览被拉回第 ${line} 行或高亮丢失: ${JSON.stringify(state)}`);
    });
  expect(state!.codeViewerTabCount).toBe(1);
  expect(state!.errorText).toBe("");
}

async function waitForStaysAtTop(label: string) {
  let state: PreviewLineState | null = null;
  let stableSamples = 0;
  // Passing requires several consecutive samples all staying at the beginning, to prevent an old locate request from scrolling the container away again after the content renders.
  await browser
    .waitUntil(
      async () => {
        state = await readPreviewLineState(null);
        const atTop = state.ready && state.scrollTop === 0 && state.selectedLines.length === 0;
        stableSamples = atTop ? stableSamples + 1 : 0;
        return stableSamples >= 8;
      },
      { timeout: 20_000, interval: 150 },
    )
    .catch(() => {
      throw new Error(`${label} 没有停在开头: ${JSON.stringify(state)}`);
    });
  expect(state!.codeViewerTabCount).toBe(1);
  expect(state!.errorText).toBe("");
}

async function readPreviewRangeState(
  spanStartLine: number | null,
  spanEndLine: number | null,
): Promise<PreviewRangeState> {
  return browser.execute(
    (paneSelector, startLine, endLine) => {
      const empty = {
        ready: false,
        scrollTop: -1,
        clientHeight: 0,
        lineHeight: 0,
        spanTop: null,
        spanBottom: null,
        highlightedLines: [] as number[],
        highlightStyles: [] as string[],
        codeViewerTabCount: 0,
        errorText: "",
      };
      // The previous case's session is still hidden-mounted in the DOM; look only at the currently visible preview panel and tab.
      const isVisible = (element: Element) => element.getClientRects().length > 0;
      const codeViewerTabCount = [
        ...document.querySelectorAll('[data-side-pane-tab-id^="code-viewer:"]'),
      ].filter(isVisible).length;
      const pane = [...document.querySelectorAll<HTMLElement>(paneSelector)].find(isVisible);
      if (!pane) return { ...empty, codeViewerTabCount };
      const errorText =
        pane.querySelector<HTMLElement>(".text-destructive, .text-warning")?.textContent ?? "";
      const container = pane.querySelector<HTMLElement>("div[data-language]");
      if (!container) return { ...empty, codeViewerTabCount, errorText };

      const roots: ParentNode[] = [container];
      for (let index = 0; index < roots.length; index += 1) {
        for (const element of roots[index]!.querySelectorAll<HTMLElement>("*")) {
          if (element.shadowRoot) roots.push(element.shadowRoot);
        }
      }
      const codeLines = new Map<number, HTMLElement>();
      const gutterLines = new Map<number, HTMLElement>();
      for (const root of roots) {
        for (const element of root.querySelectorAll<HTMLElement>("[data-line]")) {
          if (element.hasAttribute("data-column-number")) continue;
          codeLines.set(Number(element.getAttribute("data-line")), element);
        }
        for (const element of root.querySelectorAll<HTMLElement>("[data-column-number]")) {
          gutterLines.set(Number(element.getAttribute("data-column-number")), element);
        }
      }
      // Highlight is judged by real visuals: take the background color of row 1 (which no case highlights) as the baseline of an ordinary row, and a different one is a highlighted row.
      // This covers both the native selected row of @pierre/diffs and the extra segments, and can check whether the two look the same.
      const firstLineElement = codeLines.get(1);
      const normalBackground = firstLineElement
        ? getComputedStyle(firstLineElement).backgroundColor
        : "";
      const backgrounds = new Map<number, string>();
      for (const [line, element] of codeLines) {
        backgrounds.set(line, getComputedStyle(element).backgroundColor);
      }
      const highlightedLines: number[] = [];
      const highlightStyles = new Set<string>();
      for (const [line, background] of backgrounds) {
        if (background === normalBackground) continue;
        highlightedLines.push(line);
        const gutter = gutterLines.get(line);
        const gutterStyle = gutter ? getComputedStyle(gutter) : null;
        highlightStyles.add(
          `${background}|${gutterStyle?.backgroundColor ?? ""}|${gutterStyle?.color ?? ""}`,
        );
      }
      const containerTop = container.getBoundingClientRect().top;
      const startRect =
        startLine === null ? null : codeLines.get(startLine)?.getBoundingClientRect();
      const endRect = endLine === null ? null : codeLines.get(endLine)?.getBoundingClientRect();
      return {
        ready: codeLines.has(1),
        scrollTop: container.scrollTop,
        clientHeight: container.clientHeight,
        lineHeight: startRect?.height ?? codeLines.get(1)?.getBoundingClientRect().height ?? 0,
        spanTop: startRect ? startRect.top - containerTop : null,
        spanBottom: endRect ? endRect.bottom - containerTop : null,
        highlightedLines: highlightedLines.sort((left, right) => left - right),
        highlightStyles: [...highlightStyles],
        codeViewerTabCount,
        errorText: errorText.trim(),
      };
    },
    PREVIEW_PANE,
    spanStartLine,
    spanEndLine,
  );
}

function isRangeScrollSatisfied(state: PreviewRangeState, expectation: RangeScrollExpectation) {
  if (state.spanTop === null || state.spanBottom === null) return false;
  const tolerance = Math.max(state.lineHeight * 2, 24);
  if (expectation === "top") return Math.abs(state.spanTop) <= tolerance;
  if (expectation === "visible") {
    return state.spanTop >= 0 && state.spanBottom <= state.clientHeight + 1;
  }
  const spanCenter = (state.spanTop + state.spanBottom) / 2;
  return Math.abs(spanCenter - state.clientHeight / 2) <= tolerance;
}

async function waitForFocusedRange(
  expectedLines: number[],
  spanStartLine: number,
  spanEndLine: number,
  expectation: RangeScrollExpectation,
) {
  let state: PreviewRangeState | null = null;
  await browser
    .waitUntil(
      async () => {
        state = await readPreviewRangeState(spanStartLine, spanEndLine);
        return (
          state.ready &&
          state.scrollTop > 0 &&
          isRangeScrollSatisfied(state, expectation) &&
          // Every row inside the range is highlighted and none outside; the highlight visuals of all segments are consistent.
          state.highlightedLines.join(",") === expectedLines.join(",") &&
          state.highlightStyles.length === 1
        );
      },
      { timeout: 20_000, interval: 200 },
    )
    .catch(() => {
      throw new Error(
        `第 ${spanStartLine}～${spanEndLine} 行没有按 ${expectation} 定位并高亮 ${expectedLines.join(",")}: ${JSON.stringify(state)}`,
      );
    });
  expect(state!.codeViewerTabCount).toBe(1);
  expect(state!.errorText).toBe("");
}

async function waitForRangeStaysAtTop(label: string) {
  let state: PreviewRangeState | null = null;
  let stableSamples = 0;
  await browser
    .waitUntil(
      async () => {
        state = await readPreviewRangeState(null, null);
        const atTop = state.ready && state.scrollTop === 0 && state.highlightedLines.length === 0;
        stableSamples = atTop ? stableSamples + 1 : 0;
        return stableSamples >= 8;
      },
      { timeout: 20_000, interval: 150 },
    )
    .catch(() => {
      throw new Error(`${label} 没有停在开头: ${JSON.stringify(state)}`);
    });
  expect(state!.codeViewerTabCount).toBe(1);
  expect(state!.errorText).toBe("");
}
