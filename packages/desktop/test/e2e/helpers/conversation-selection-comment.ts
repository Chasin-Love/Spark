import { TID_V4_SESSION_PANE, testId } from "@spark/shared/test-ids";

const MAIN_PANE = testId(TID_V4_SESSION_PANE, "workspace-main");

/** Read the start and end coordinates of the target text in the main timeline; text nodes matched as whole segments, such as table cells, take priority. */
function locateTimelineText(paneTestId: string, targetText: string, scroll: boolean) {
  const pane = document.querySelector<HTMLElement>(`[data-testid="${paneTestId}"]`);
  if (!pane) throw new Error("缺少主 pane");
  const walker = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
  let found: { node: Node; offset: number } | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.textContent ?? "";
    const offset = value.indexOf(targetText);
    if (offset < 0 || !node.parentElement?.closest("[data-row-id]")) continue;
    found ??= { node, offset };
    if (value.trim() === targetText) {
      found = { node, offset };
      break;
    }
  }
  if (!found) throw new Error(`主时间线缺少选区文本: ${targetText}`);
  if (scroll) found.node.parentElement?.scrollIntoView({ block: "center", behavior: "instant" });
  const range = document.createRange();
  range.setStart(found.node, found.offset);
  range.setEnd(found.node, found.offset + 1);
  const first = range.getBoundingClientRect();
  range.setStart(found.node, found.offset + targetText.length - 1);
  range.setEnd(found.node, found.offset + targetText.length);
  const last = range.getBoundingClientRect();
  return {
    x1: Math.ceil(first.left),
    y1: Math.round(first.top + first.height / 2),
    x2: Math.floor(last.right),
    y2: Math.round(last.top + last.height / 2),
  };
}

/**
 * Drag-select main timeline text with a real pointer, and wait for the selection overlay to appear.
 * With scroll=false the target is not scrolled: scrolling during answer output makes the timeline leave "follow to bottom", changing the scenario under test.
 */
export async function dragSelectMainTimelineText(
  text: string,
  options: { scroll?: boolean } = {},
): Promise<void> {
  if (options.scroll !== false) await browser.execute(locateTimelineText, MAIN_PANE, text, true);
  // The timeline follows scrolling during answer output, so text may have moved between locating the coordinates and pressing the mouse; if nothing got selected, re-locate and drag again.
  let actual = "";
  let position = { x1: 0, y1: 0, x2: 0, y2: 0 };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    // The previous action may leave a selection; dragging on an old selection becomes HTML drag-and-drop, not a fresh text selection.
    await browser.execute(() => window.getSelection()?.removeAllRanges());
    position = await browser.execute(locateTimelineText, MAIN_PANE, text, false);
    await browser.performActions([
      {
        type: "pointer",
        id: "selection-comment-drag",
        parameters: { pointerType: "mouse" },
        actions: [
          { type: "pointerMove", x: position.x1, y: position.y1, duration: 0 },
          { type: "pointerDown", button: 0 },
          { type: "pointerMove", x: position.x2, y: position.y2, duration: 200 },
          { type: "pointerUp", button: 0 },
        ],
      },
    ]);
    await browser.releaseActions();
    actual = await browser.execute(() => window.getSelection()?.toString() ?? "");
    if (actual === text) break;
  }
  if (actual !== text) {
    throw new Error(
      `真实拖选未选中目标文本: ${text}; 实际选区=${JSON.stringify(actual)} 坐标=${JSON.stringify(position)}`,
    );
  }
  await $("[data-conversation-selection-tooltip]").waitForDisplayed({ timeout: 5000 });
}

/** A real pointer drags from the first character of startText to the last character of endText (across paragraphs and code blocks), and waits for the selection overlay to appear. */
export async function dragSelectMainTimelineRange(
  startText: string,
  endText: string,
): Promise<void> {
  await browser.execute(() => window.getSelection()?.removeAllRanges());
  await browser.execute(locateTimelineText, MAIN_PANE, startText, true);
  const start = await browser.execute(locateTimelineText, MAIN_PANE, startText, false);
  const end = await browser.execute(locateTimelineText, MAIN_PANE, endText, false);
  await browser.performActions([
    {
      type: "pointer",
      id: "selection-comment-drag",
      parameters: { pointerType: "mouse" },
      actions: [
        { type: "pointerMove", x: start.x1, y: start.y1, duration: 0 },
        { type: "pointerDown", button: 0 },
        { type: "pointerMove", x: end.x2, y: end.y2, duration: 300 },
        { type: "pointerUp", button: 0 },
      ],
    },
  ]);
  await browser.releaseActions();
  await browser.waitUntil(
    () =>
      browser.execute(
        (first, last) => {
          const selected = window.getSelection()?.toString() ?? "";
          return selected.startsWith(first) && selected.endsWith(last);
        },
        startText,
        endText,
      ),
    { timeout: 5000, timeoutMsg: `真实拖选未选中范围: ${startText} → ${endText}` },
  );
  await $("[data-conversation-selection-tooltip]").waitForDisplayed({ timeout: 5000 });
}

/** The overlay may remount during selectionchange/rAF; the check and the click are composed into one atomic script and retried as a whole. */
export async function clickSelectionAction(
  action: "comment" | "add-to-task" | "ask-in-side-chat",
): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute((nextAction) => {
        const button = document.querySelector<HTMLButtonElement>(
          `[data-conversation-selection-action="${nextAction}"]`,
        );
        if (!button || button.disabled) return false;
        button.click();
        return true;
      }, action),
    { timeout: 30000, timeoutMsg: `划词动作不可用: ${action}` },
  );
}

/** Type the comment into the comment overlay with the real keyboard. */
export async function typeSelectionComment(comment: string): Promise<void> {
  const input = await $("[data-conversation-selection-comment-input]");
  await input.waitForDisplayed({ timeout: 5000 });
  await browser.waitUntil(
    () =>
      browser.execute(
        () =>
          document.activeElement?.hasAttribute("data-conversation-selection-comment-input") ===
          true,
      ),
    { timeout: 5000, timeoutMsg: "批注输入框没有自动获得焦点" },
  );
  await browser.keys(comment.split(""));
  await browser.waitUntil(async () => (await input.getValue()) === comment, {
    timeout: 5000,
    timeoutMsg: "批注输入在键入过程中被清空或浮层被关闭",
  });
}

/** The main composer's reference chip state: reference count and aria-label (including the comment count). */
export async function readMainComposerSelectionChip(): Promise<{
  count: number | null;
  label: string | null;
}> {
  return browser.execute((paneTestId) => {
    const pane = document.querySelector<HTMLElement>(`[data-testid="${paneTestId}"]`);
    const chips = Array.from(
      pane?.querySelectorAll<HTMLElement>("[data-conversation-selection-reference-count]") ?? [],
    ).filter((chip) => !chip.closest("[data-row-id]"));
    const chip = chips.at(-1);
    if (!chip) return { count: null, label: null };
    return {
      count: Number(chip.dataset.conversationSelectionReferenceCount),
      label: chip.getAttribute("aria-label"),
    };
  }, MAIN_PANE);
}

/** Comment number markers in the main timeline body (including the grey already-sent ones), sorted by number. */
export async function readMainTimelineAnnotationMarks(): Promise<
  { number: number; variant: string }[]
> {
  return browser.execute((paneTestId) => {
    const pane = document.querySelector<HTMLElement>(`[data-testid="${paneTestId}"]`);
    return Array.from(
      pane?.querySelectorAll<HTMLElement>(
        "[data-conversation-annotation-marks] [data-annotation-number-variant]",
      ) ?? [],
    )
      .map((mark) => ({
        number: Number(mark.textContent),
        variant: mark.dataset.annotationNumberVariant ?? "",
      }))
      .sort((a, b) => a.number - b.number || a.variant.localeCompare(b.variant));
  }, MAIN_PANE);
}

/** Click comment bubble number n in the body, waiting for the edit overlay to appear. */
export async function openMainTimelineAnnotation(number: number): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute(
        (paneTestId, target) => {
          const pane = document.querySelector<HTMLElement>(`[data-testid="${paneTestId}"]`);
          const button = pane?.querySelector<HTMLButtonElement>(
            `[data-annotation-mark-number="${target}"]`,
          );
          if (!button) return false;
          button.click();
          return true;
        },
        MAIN_PANE,
        number,
      ),
    { timeout: 10000, timeoutMsg: `正文里没有第 ${number} 号注释标记` },
  );
  await $('[data-conversation-selection-comment-mode="edit"]').waitForDisplayed({ timeout: 5000 });
}
