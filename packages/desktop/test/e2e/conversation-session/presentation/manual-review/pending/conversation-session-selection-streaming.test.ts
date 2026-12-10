import { join } from "node:path";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import {
  clickSelectionAction,
  dragSelectMainTimelineRange,
  dragSelectMainTimelineText,
  readMainComposerSelectionChip,
  readMainTimelineAnnotationMarks,
  typeSelectionComment,
} from "#e2e/helpers/conversation-selection-comment";
import {
  countUpstreamRequests,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import { ensureReadonlyToolFixtureFile } from "#e2e/helpers/conversation-session-readonly-tool";
import {
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
} from "#e2e/helpers/v4-conversation";

const artifacts = () => process.env.SPARK_E2E_ARTIFACT_DIR!;
const HISTORY_PARA = "E2E_SCS_HISTORY_PARA";
const LIVE_PARA = "E2E_SCS_LIVE_PARA";
const COMMENT = "E2E_SCS_COMMENT";
const CROSS_START = "E2E_SCS_CROSS_START";
const CROSS_END = "E2E_SCS_CROSS_END";
const MIX_START = "E2E_SCS_MIX_START";
const MIX_END = "E2E_SCS_MIX_END";
const MATH_START = "E2E_SCS_MATH_START";
const MATH_END = "E2E_SCS_MATH_END";
const line = (index: number) => `E2E_SCS_LINE_${String(index).padStart(2, "0")}`;

interface SelectionProbeEvent {
  at: number;
  type: string;
  detail?: string;
}

/** Record runtime events during output that affect the selection: timeline scrolling, selection changes, the selection's node being replaced, popover additions and removals. */
async function installSelectionProbe(): Promise<void> {
  await browser.execute(() => {
    const target = window as typeof window & { __scsProbe?: SelectionProbeEvent[] };
    if (target.__scsProbe) return;
    const events: SelectionProbeEvent[] = [];
    target.__scsProbe = events;
    const push = (type: string, detail?: string) => {
      if (events.length < 400) events.push({ at: Math.round(performance.now()), type, detail });
    };
    document.addEventListener(
      "scroll",
      (event) => {
        const element = event.target instanceof HTMLElement ? event.target : null;
        push(
          "scroll",
          `${element?.dataset.testid ?? element?.className.slice(0, 40)}@${element?.scrollTop}`,
        );
      },
      { capture: true, passive: true },
    );
    document.addEventListener("selectionchange", () => {
      const selection = window.getSelection();
      push(
        "selectionchange",
        selection?.isCollapsed ? "collapsed" : `len=${selection?.toString().length}`,
      );
    });
    window.addEventListener("resize", () => push("resize"));
    new MutationObserver((records) => {
      const anchor = window.getSelection()?.anchorNode ?? null;
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (
            node instanceof HTMLElement &&
            node.hasAttribute("data-conversation-selection-tooltip")
          )
            push("tooltip-removed");
          else if (anchor && node.contains(anchor)) push("anchor-removed", node.nodeName);
          else if (node instanceof HTMLElement && node.querySelector("[data-row-id]"))
            push("row-container-removed", node.className.slice(0, 60));
        }
        for (const node of record.addedNodes) {
          if (
            node instanceof HTMLElement &&
            node.hasAttribute("data-conversation-selection-tooltip")
          )
            push("tooltip-added");
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
}

async function readSelectionProbe(): Promise<SelectionProbeEvent[]> {
  return browser.execute(
    () => (window as typeof window & { __scsProbe?: SelectionProbeEvent[] }).__scsProbe ?? [],
  );
}

/**
 * The current selection text; the distance from the popover's bottom edge to the selection's top edge (close to 8px when the popover is above the selection) and the horizontal deviation of the two centers,
 * null when there is no popover; and whether the selection is still within the timeline's visible range.
 */
async function readSelectionState(): Promise<{
  text: string;
  tooltipGap: number | null;
  tooltipOffset: number | null;
  visible: boolean;
}> {
  return browser.execute(() => {
    const selection = window.getSelection();
    const tooltip = document.querySelector("[data-conversation-selection-tooltip]");
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    const rect = range?.getBoundingClientRect() ?? null;
    const box = tooltip?.getBoundingClientRect() ?? null;
    const timeline = document.querySelector('[data-testid="v4-timeline"]')?.getBoundingClientRect();
    return {
      text: selection?.toString() ?? "",
      tooltipGap: box && rect ? Math.round(rect.top - box.bottom) : null,
      tooltipOffset:
        box && rect
          ? Math.round(Math.abs(box.left + box.width / 2 - (rect.left + rect.width / 2)))
          : null,
      visible: Boolean(
        rect && timeline && rect.bottom > timeline.top && rect.top < timeline.bottom,
      ),
    };
  });
}

/** The popover faces the selection: about 8px above the selection, horizontally centered. */
function tooltipFollowsSelection(state: {
  tooltipGap: number | null;
  tooltipOffset: number | null;
}) {
  return (
    state.tooltipGap !== null &&
    Math.abs(state.tooltipGap) <= 24 &&
    state.tooltipOffset !== null &&
    state.tooltipOffset <= 6
  );
}

/** Scroll the real wheel on the timeline (positive is down). */
async function wheelTimeline(deltaY: number): Promise<void> {
  await browser.performActions([
    {
      type: "wheel",
      id: "scs-wheel",
      actions: [{ type: "scroll", x: 700, y: 400, deltaX: 0, deltaY, duration: 50 }],
    },
  ]);
  await browser.releaseActions();
}

/** Toggle the right panel with the product shortcut (macOS ⌥⌘B, other platforms Ctrl+Alt+B), and wait for the timeline width to change. */
async function toggleSidePane(): Promise<void> {
  const width = () =>
    browser.execute(
      () =>
        document.querySelector('[data-testid="v4-timeline"]')?.getBoundingClientRect().width ?? 0,
    );
  const before = await width();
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
  await browser.waitUntil(async () => Math.abs((await width()) - before) > 40, {
    timeout: 10000,
    timeoutMsg: "右侧面板开关后时间线宽度没有变化",
  });
  // The panel expansion has a transition animation; wait for the width to stabilize.
  let last = -1;
  await browser.waitUntil(
    async () => {
      const current = await width();
      const stable = current === last;
      last = current;
      return stable;
    },
    { timeout: 5000, interval: 150 },
  );
}

interface Box {
  left: number;
  top: number;
  bottom: number;
  width: number;
}

/** The geometry of body annotation markers: the position of each segment's underline, number badge, code block and body column. */
/** Scroll the first code block in the timeline horizontally to the given position, and return the actual scrollLeft. */
async function scrollCodeBlock(left: number): Promise<number> {
  return browser.execute((target) => {
    const shadow = document.querySelector(
      '[data-v4-timeline-message-layer="true"] diffs-container',
    )?.shadowRoot;
    for (const element of shadow?.querySelectorAll<HTMLElement>("*") ?? []) {
      if (element.scrollWidth <= element.clientWidth + 10) continue;
      element.scrollLeft = target;
      if (target === 0 || element.scrollLeft > 0) return element.scrollLeft;
    }
    return -1;
  }, left);
}

async function readAnnotationGeometry(): Promise<{
  lines: Box[];
  number: Box;
  codeBlockTop: number;
  codeBlockBottom: number;
  codeBlockWidth: number;
  columnWidth: number;
}> {
  return browser.execute(() => {
    const box = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        width: Math.round(rect.width),
      };
    };
    const overlay = document.querySelector("[data-conversation-annotation-marks]");
    const code = document.querySelector("[data-row-id] diffs-container");
    const number = overlay?.querySelector("[data-annotation-number-variant]");
    if (!overlay || !code || !number) throw new Error("缺少注释标记或代码块");
    // The code body is in the Shadow DOM; go up to find the rounded code block shell.
    const block = code.closest(".rounded-xl") ?? code;
    return {
      lines: Array.from(overlay.querySelectorAll("[data-annotation-mark] > div")).map(box),
      number: box(number),
      codeBlockTop: box(block).top,
      codeBlockBottom: box(block).bottom,
      codeBlockWidth: box(block).width,
      columnWidth: box(code.closest("[data-row-id]")!).width,
    };
  });
}

describe("选区注释 · 回答输出过程中 manual review", () => {
  after(async () => {
    await clearAppData();
  });

  it("SCM07-09、SCM11-13: 跨代码块、Markdown 混排与公式的标记位置；浮层随滚动、侧栏、切会话的表现；回答输出过程中框选，浮层保持到完成注释", async function () {
    this.timeout(240000);
    await prepareV4ConversationE2E();
    await pinE2ELocale("zh-CN");
    await ensureReadonlyToolFixtureFile();

    await sendV4Prompt("E2E_SCS_SEED: answer briefly");
    await waitForV4AssistantMessageContaining(HISTORY_PARA, 60000);
    await waitForV4ConversationState(
      (state) => state.state === "idle" && state.activeInputId === null,
      "第一轮回答没有完成",
      60000,
    );

    // SCM08: the selection starts from one body paragraph, crosses a whole body paragraph and a code block, and ends in the middle of the next body paragraph.
    await dragSelectMainTimelineRange(CROSS_START, CROSS_END);
    await clickSelectionAction("comment");
    await $("[data-conversation-selection-comment-input]").waitForDisplayed({ timeout: 5000 });
    await browser.saveScreenshot(join(artifacts(), "scm08-cross-block-pending.png"));
    const pending = await readAnnotationGeometry();
    // The body underline has already marked the original text, and the input card no longer repeats the original text.
    expect(await $("[data-conversation-selection-comment-editor]").getText()).not.toContain(
      CROSS_END,
    );
    await browser.keys("Enter");
    await $("[data-conversation-selection-comment-editor]").waitForDisplayed({ reverse: true });
    await browser.waitUntil(
      async () =>
        JSON.stringify((await readMainTimelineAnnotationMarks()).map((mark) => mark.variant)) ===
        JSON.stringify(["quote"]),
      { timeout: 10000, timeoutMsg: "跨块注释保存后正文没有出现空心编号" },
    );
    await browser.saveScreenshot(join(artifacts(), "scm08-cross-block-saved.png"));
    const saved = await readAnnotationGeometry();
    for (const [label, geometry] of [
      ["输入时", pending],
      ["保存后", saved],
    ] as const) {
      const last = geometry.lines.at(-1);
      const inCode = (line: Box) =>
        line.top >= geometry.codeBlockTop && line.bottom <= geometry.codeBlockBottom;
      const problems = [
        // One line for each of the three body paragraphs, and one line for each of the three lines with text in the crossed code block (empty lines are not drawn), clipped within the code block
        // width; the code block language label has no line, and a fully selected paragraph does not get an extra line spanning the whole row.
        geometry.lines.length === 6 ? null : "下划线不是 6 段",
        geometry.lines.every((line) => line.width < geometry.columnWidth * 0.6 || inCode(line))
          ? null
          : "有下划线撑满整行",
        geometry.lines.filter(inCode).length === 3 ? null : "代码块里应当正好三条线",
        geometry.lines.filter(inCode).every((line) => line.width <= geometry.codeBlockWidth)
          ? null
          : "代码块里的线超出了代码块",
        // The badge sticks to the upper right of the last row: it extends into the text row by no more than 5px, and is 18px in size.
        last && geometry.number.bottom - last.top <= 5 && geometry.number.width === 18
          ? null
          : "角标压住了文字行或大小不对",
      ].filter(Boolean);
      if (problems.length > 0) {
        throw new Error(
          `${label}标记位置不对（${problems.join("；")}）: ${JSON.stringify(geometry)}`,
        );
      }
    }
    await browser.execute(() => window.getSelection()?.removeAllRanges());

    // After the code block scrolls horizontally the underlines are recomputed: the scroll container is in the Shadow DOM, and the scroll event cannot propagate outside.
    // The first line is very long and is still within the visible range after scrolling; the last two lines are very short, and after scrolling out of the left no line should remain, and it comes back after scrolling back.
    const scrolled = await scrollCodeBlock(400);
    expect(scrolled).toBeGreaterThan(100);
    await browser.waitUntil(
      async () => {
        const geometry = await readAnnotationGeometry();
        return (
          geometry.lines.filter(
            (line) => line.top >= geometry.codeBlockTop && line.bottom <= geometry.codeBlockBottom,
          ).length === 1
        );
      },
      { timeout: 3000, timeoutMsg: "代码块横向滚动后，滚出可视范围的代码行还留着下划线" },
    );
    await browser.saveScreenshot(join(artifacts(), "scm08-code-scrolled.png"));
    await scrollCodeBlock(0);
    await browser.waitUntil(
      async () => {
        const geometry = await readAnnotationGeometry();
        return (
          geometry.lines.filter(
            (line) => line.top >= geometry.codeBlockTop && line.bottom <= geometry.codeBlockBottom,
          ).length === 3
        );
      },
      { timeout: 3000, timeoutMsg: "代码块滚回后代码行的下划线没有恢复" },
    );

    // SCM09: the selection covers bold, inline code, an ordered list and a list item with automatic wrapping.
    await dragSelectMainTimelineRange(MIX_START, MIX_END);
    await clickSelectionAction("comment");
    await $("[data-conversation-selection-comment-input]").waitForDisplayed({ timeout: 5000 });
    await browser.keys("Enter");
    await $("[data-conversation-selection-comment-editor]").waitForDisplayed({ reverse: true });
    await browser.waitUntil(async () => (await readMainTimelineAnnotationMarks()).length === 2, {
      timeout: 10000,
      timeoutMsg: "Markdown 混排注释保存后正文没有出现第 2 个编号",
    });
    await browser.saveScreenshot(join(artifacts(), "scm09-markdown-mix-saved.png"));
    const mix = await browser.execute(
      (startText, endText) => {
        const overlay = document.querySelector("[data-conversation-annotation-marks]")!;
        const marks = Array.from(overlay.querySelectorAll("[data-annotation-mark]")).at(-1)!;
        const lines = Array.from(marks.querySelectorAll(":scope > div")).map((line) => {
          const rect = line.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        });
        // Expected: count visual rows by the selected text's own rectangles, each row from the first character to the last character.
        const row = Array.from(document.querySelectorAll<HTMLElement>("[data-row-id]")).find(
          (candidate) => candidate.textContent?.includes(startText),
        )!;
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        const rows: { left: number; right: number; top: number; bottom: number }[] = [];
        let inside = false;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const value = node.textContent ?? "";
          const from = value.indexOf(startText);
          const to = value.indexOf(endText);
          if (!inside && from < 0) continue;
          inside = true;
          const range = document.createRange();
          range.setStart(node, from >= 0 ? from : 0);
          range.setEnd(node, to >= 0 ? to + endText.length : value.length);
          for (const rect of range.getClientRects()) {
            if (rect.width < 0.5) continue;
            const middle = (rect.top + rect.bottom) / 2;
            const hit = rows.find((item) => middle > item.top && middle < item.bottom);
            if (hit) {
              hit.left = Math.min(hit.left, rect.left);
              hit.right = Math.max(hit.right, rect.right);
            } else {
              rows.push({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
            }
          }
          if (to >= 0) break;
        }
        return { lines, rows };
      },
      MIX_START,
      MIX_END,
    );
    const round = (value: number) => Math.round(value);
    const mixProblems = [
      // No broken lines, no double lines: exactly one line per visual row.
      mix.lines.length === mix.rows.length
        ? null
        : `下划线 ${mix.lines.length} 段，文字 ${mix.rows.length} 行`,
      // No missing lines: every line is drawn to the last character of the row; the left end starts from the first selected character,
      // and the first row of a list item (rows 2, 3, 5) also extends left to include the number, aligned with the left end of the wrapped row 4.
      ...mix.rows.map((row, index) => {
        const line = mix.lines.find(
          (item) =>
            (row.top + row.bottom) / 2 > item.top && (row.top + row.bottom) / 2 < item.bottom,
        );
        if (!line) return `第 ${index + 1} 行没有下划线`;
        const expectedLeft = [1, 2, 4].includes(index) ? mix.rows[3]!.left : row.left;
        return Math.abs(line.left - expectedLeft) <= 1.5 && Math.abs(line.right - row.right) <= 1.5
          ? null
          : `第 ${index + 1} 行下划线 ${round(line.left)}–${round(line.right)}，应为 ${round(expectedLeft)}–${round(row.right)}`;
      }),
    ].filter(Boolean);
    if (mixProblems.length > 0) {
      throw new Error(
        `Markdown 混排的下划线不对（${mixProblems.join("；")}）: ${JSON.stringify(mix)}`,
      );
    }

    // SCM11: the selection contains inline formulas and standalone formulas. Each formula counts as one segment as a whole, and must not break into a pile of small lines.
    await dragSelectMainTimelineRange(MATH_START, MATH_END);
    await clickSelectionAction("comment");
    await $("[data-conversation-selection-comment-input]").waitForDisplayed({ timeout: 5000 });
    await browser.keys("Enter");
    await $("[data-conversation-selection-comment-editor]").waitForDisplayed({ reverse: true });
    await browser.waitUntil(async () => (await readMainTimelineAnnotationMarks()).length === 3, {
      timeout: 10000,
      timeoutMsg: "公式注释保存后正文没有出现第 3 个编号",
    });
    await browser.saveScreenshot(join(artifacts(), "scm11-math-saved.png"));
    const mathLines = await browser.execute(() => {
      const overlay = document.querySelector("[data-conversation-annotation-marks]")!;
      const marks = Array.from(overlay.querySelectorAll("[data-annotation-mark]")).at(-1)!;
      return Array.from(marks.querySelectorAll(":scope > div")).map((line) => {
        const rect = line.getBoundingClientRect();
        return {
          top: Math.round(rect.top),
          bottom: Math.round(rect.bottom),
          width: Math.round(rect.width),
        };
      });
    });
    // A row with an inline formula, a standalone formula, and a row after the formula: exactly three lines, not overlapping each other.
    const mathOverlap = mathLines.some((line, index) =>
      mathLines.some(
        (other, otherIndex) =>
          otherIndex > index && other.top < line.bottom && line.top < other.bottom,
      ),
    );
    // The line of the standalone formula (the 2nd) is only as wide as the formula, and does not span the whole row.
    if (
      mathLines.length !== 3 ||
      mathOverlap ||
      mathLines.some((line) => line.width < 20) ||
      mathLines[1]!.width > 400
    ) {
      throw new Error(`公式处的下划线不对: ${JSON.stringify(mathLines)}`);
    }
    await browser.execute(() => window.getSelection()?.removeAllRanges());

    // SCM12: the position and disappearance of the popover after a box selection.
    await dragSelectMainTimelineText(HISTORY_PARA);
    expect(tooltipFollowsSelection(await readSelectionState())).toBe(true);
    // ① Scroll until the selection leaves the visible range: the popover hides while the selection remains; scroll back and the popover reappears and aligns with the selection.
    await browser.waitUntil(
      async () => {
        if (!(await readSelectionState()).visible) return true;
        await wheelTimeline(240);
        return false;
      },
      { timeout: 15000, timeoutMsg: "滚轮没能把选区滚出可视范围" },
    );
    await browser.waitUntil(async () => (await readSelectionState()).tooltipGap === null, {
      timeout: 5000,
      timeoutMsg: "选区滚出可视范围后浮层没有隐藏",
    });
    expect((await readSelectionState()).text).toBe(HISTORY_PARA);
    await browser.waitUntil(
      async () => {
        const state = await readSelectionState();
        if (state.visible && tooltipFollowsSelection(state)) return true;
        if (!state.visible) await wheelTimeline(-240);
        return false;
      },
      { timeout: 15000, timeoutMsg: "选区滚回可视范围后浮层没有重新对准选区" },
    );
    await browser.saveScreenshot(join(artifacts(), "scm12-scrolled-back.png"));
    // SCM13: press Esc to close the popover. The selection remains, but later scrolling must not bring the popover back.
    // (Pressing Esc while the answer is being output stops generation, so after the answer completes verify the same rule with the wheel.)
    await browser.keys("Escape");
    await $("[data-conversation-selection-tooltip]").waitForExist({ reverse: true, timeout: 3000 });
    for (const delta of [120, -120, 80, -80]) {
      await wheelTimeline(delta);
      await browser.pause(200);
      const state = await readSelectionState();
      if (state.tooltipGap !== null) {
        throw new Error(`按 Esc 关掉的浮层在滚动后又出现了: ${JSON.stringify(state)}`);
      }
      expect(state.text).toBe(HISTORY_PARA);
    }
    // After box-selecting again the popover appears as usual.
    await dragSelectMainTimelineText(HISTORY_PARA);
    expect(tooltipFollowsSelection(await readSelectionState())).toBe(true);
    // ② Open the right panel, the timeline narrows and the text reflows: while the selection remains the popover must follow to the new position, and must not stay in place.
    await toggleSidePane();
    await browser.waitUntil(
      async () => {
        const state = await readSelectionState();
        return state.text === "" ? state.tooltipGap === null : tooltipFollowsSelection(state);
      },
      {
        timeout: 5000,
        timeoutMsg: `打开右侧面板后浮层没有跟随选区: ${JSON.stringify(await readSelectionState())}`,
      },
    );
    await browser.saveScreenshot(join(artifacts(), "scm12-side-pane-open.png"));
    await toggleSidePane();
    // ③ Switch to another session and switch back: the popover is not carried to the new session, and no old popover is left after switching back.
    const sessionId = (await getV4PaneSnapshot()).sessionId!;
    await dragSelectMainTimelineText(HISTORY_PARA);
    await startNewV4Draft();
    expect(await $("[data-conversation-selection-tooltip]").isExisting()).toBe(false);
    await selectV4TaskById(sessionId);
    await waitForV4AssistantMessageContaining(HISTORY_PARA, 30000);
    const afterSwitch = await readSelectionState();
    expect(
      afterSwitch.text === ""
        ? afterSwitch.tooltipGap === null
        : tooltipFollowsSelection(afterSwitch),
    ).toBe(true);
    await browser.execute(() => window.getSelection()?.removeAllRanges());
    // The three annotations are still in the composer.
    expect((await readMainComposerSelectionChip()).count).toBe(3);

    // SCM07: cross-block annotations are sent along with this question; the answer is output in multiple steps, during which the box selection and annotation are completed.
    await sendV4Prompt("E2E_SCS_STREAM: run the scripted steps");
    // The body of the crossed code block is sent to the model with the reference (previously the code in the Shadow DOM was not in the selection text).
    await waitForUpstreamRequest(
      // The code follows right after the body paragraph above it, and was not inserted elsewhere.
      {
        lastUserMessageIncludes: [
          "E2E_SCS_STREAM",
          CROSS_END,
          // The reference is embedded in the message text as JSON, and a newline is the two escaped characters.
          "中间这一段会被整段选中。\\n\\n```\\nDesktop (Mac)",
          // The code body is kept verbatim: consecutive blank lines in the template string must not be compressed.
          "0123456789\\nconst value = `A\\n\\n\\nB`;\\n```",
        ],
      },
      "跨块注释的原文没有带上代码块正文",
      30000,
    );
    // Formulas enter the reference as TeX source (inline $…$, standalone $$…$$), rather than the per-character MathML fragments the browser gives.
    // The reference is JSON embedded in the message text, and a backslash in TeX is the two escaped characters.
    await waitForUpstreamRequest(
      {
        lastUserMessageIncludes: [
          "E2E_SCS_STREAM",
          "这一行有行内公式 $E = mc^2$ 和 $\\\\sum_{i=1}^{n} i = \\\\frac{n(n+1)}{2}$，下面是独立公式：",
          "$$\\\\int_0^1 x^2 \\\\, dx = \\\\frac{1}{3}$$",
          MATH_END,
        ],
      },
      "公式没有以 TeX 源码进入引用原文",
      30000,
    );
    expect(await countUpstreamRequests({ lastUserMessageIncludes: ["E2E_SCS_STREAM", "𝐸"] })).toBe(
      0,
    );
    // Wait for the second body paragraph to appear before box-selecting the first: the first's word-by-word fade-in has ended, the text nodes are stable, and a real drag selection is reliable.
    await waitForV4AssistantMessageContaining("E2E_SCS_SECOND_PARA", 60000);
    await installSelectionProbe();

    // Output is still going on: afterwards there are still tool calls, thinking blocks, tool row groups and about 15 seconds of streaming body (including follow scrolling).
    // Box-select the first body paragraph already output in this round, without scrolling the timeline.
    await dragSelectMainTimelineText(LIVE_PARA, { scroll: false });
    await browser.saveScreenshot(join(artifacts(), "scm07-streaming-selection-menu.png"));
    await waitForV4AssistantMessageContaining(line(6), 30000);
    const afterStreaming = await readSelectionState();
    await browser.saveScreenshot(join(artifacts(), "scm07-streaming-selection-after.png"));
    if (afterStreaming.text !== LIVE_PARA || !tooltipFollowsSelection(afterStreaming)) {
      throw new Error(
        `输出过程中选区丢失，或浮层消失/没有跟随选区: ${JSON.stringify(afterStreaming)}\nprobe=${JSON.stringify(
          await readSelectionProbe(),
        )}`,
      );
    }

    // Complete the annotation while output continues: typing is not interrupted, and after saving a solid number appears in the body.
    await clickSelectionAction("comment");
    await typeSelectionComment(COMMENT);
    // During typing the answer keeps being output and the timeline keeps scrolling: the input card must follow the dashed marker in the body, and must not stay in place.
    const lineBeforeFollow = await browser.execute(
      () =>
        document
          .querySelector('[data-annotation-mark="__pending__"] > div')
          ?.getBoundingClientRect().top ?? null,
    );
    await browser.waitUntil(
      async () => {
        const follow = await browser.execute(() => {
          const line = document
            .querySelector('[data-annotation-mark="__pending__"] > div')
            ?.getBoundingClientRect();
          const editor = document
            .querySelector("[data-conversation-selection-comment-editor]")
            ?.getBoundingClientRect();
          if (!line || !editor) return null;
          return {
            lineTop: line.top,
            // When the card is above the marker look at the distance from the card's bottom edge to the marker's top edge; when below, look at the card's top edge to the marker's bottom edge.
            gap: Math.min(Math.abs(line.top - editor.bottom), Math.abs(editor.top - line.bottom)),
          };
        });
        // Wait until the marker has moved at least 40px before checking, to confirm it still aligns after scrolling.
        return (
          follow !== null &&
          lineBeforeFollow !== null &&
          Math.abs(follow.lineTop - lineBeforeFollow) >= 40 &&
          follow.gap <= 24
        );
      },
      { timeout: 15000, timeoutMsg: "输出过程中输入卡片没有跟随正文里的标记" },
    );
    expect(await $("[data-conversation-selection-comment-input]").getValue()).toBe(COMMENT);
    await browser.saveScreenshot(join(artifacts(), "scm07-editor-follows.png"));
    await browser.keys("Enter");
    await $("[data-conversation-selection-comment-editor]").waitForDisplayed({ reverse: true });
    try {
      await browser.waitUntil(
        async () =>
          // The annotations of SCM08 and SCM09 were already sent with this round's question (turned into gray sent markers), and this is the new number 1.
          (await readMainComposerSelectionChip()).count === 1 &&
          (await readMainTimelineAnnotationMarks()).some(
            (mark) => mark.number === 1 && mark.variant === "comment",
          ),
        { timeout: 10000 },
      );
    } catch {
      await browser.saveScreenshot(join(artifacts(), "scm07-save-failed.png"));
      throw new Error(
        `输出过程中保存的注释没有出现在 composer 与正文: ${JSON.stringify({
          chip: await readMainComposerSelectionChip(),
          marks: await readMainTimelineAnnotationMarks(),
        })}`,
      );
    }
    await waitForV4AssistantMessageContaining("E2E_SCS_STREAM_DONE", 60000);
    expect((await readMainComposerSelectionChip()).count).toBe(1);

    // SCM13: after clicking "Ask in side chat" the right panel opens and the timeline narrows. The popover was already closed by this click,
    // and must not reappear on the original selection because the container size changed.
    await dragSelectMainTimelineText("E2E_SCS_STREAM_DONE");
    const widthBeforeAsk = await browser.execute(
      () =>
        document.querySelector('[data-testid="v4-timeline"]')?.getBoundingClientRect().width ?? 0,
    );
    await clickSelectionAction("ask-in-side-chat");
    await browser.waitUntil(
      async () =>
        Math.abs(
          (await browser.execute(
            () =>
              document.querySelector('[data-testid="v4-timeline"]')?.getBoundingClientRect()
                .width ?? 0,
          )) - widthBeforeAsk,
        ) > 40,
      { timeout: 15000, timeoutMsg: "点“在辅助对话中提问”后右侧面板没有打开" },
    );
    const askedAt = Date.now();
    while (Date.now() - askedAt < 1500) {
      if (await $("[data-conversation-selection-tooltip]").isExisting()) {
        throw new Error("点“在辅助对话中提问”后，主时间线上又出现了选区浮层");
      }
      await browser.pause(120);
    }
    await browser.saveScreenshot(join(artifacts(), "scm13-ask-in-side-chat.png"));
  });
});
