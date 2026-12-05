import { getUpstreamRequestEvidence } from "#e2e/helpers/conversation-session-network";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  TID_WORKSPACE_FILE_TREE_ROW,
  TID_V4_COMPOSER_INPUT,
  TID_V4_SESSION_PANE,
  testId,
} from "@spark/shared/test-ids";
import { clearAppData, DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import { resolveE2ERuntimePath } from "#e2e/helpers/e2e-runtime-paths";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";
import { openProjectFileTree } from "#e2e/helpers/project-sidebar";

const filePath = resolveE2ERuntimePath("markdown-preview-selection", "selection.md");
const marker = "E2E_MARKDOWN_PREVIEW_SELECTED_PARAGRAPH";

// Reason for the fix: the file tree row test id contains an absolute path; a Windows backslash is an escape character in a CSS attribute value,
// and when unescaped `\U`, `\.` and the like are swallowed, so the selector cannot match a row that really exists.
function fileTreeRowSelector(path: string) {
  const value = testId(TID_WORKSPACE_FILE_TREE_ROW, path)
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"');
  return `[data-testid="${value}"]`;
}
describe("Markdown preview selection", () => {
  after(async () => {
    await rm(dirname(filePath), { recursive: true, force: true });
    await clearAppData();
  });
  it("MPS01/02/06/08/09: 预览选区加入草稿，去重、移除且不自动发送", async function () {
    this.timeout(120000);
    await prepareV4ConversationE2E();
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, `# Preview\n\n${marker}\n`, "utf8");
    // The project row's actions mount on real hover; the helper internally hovers the project row first and then clicks the file tree button.
    await openProjectFileTree(DEFAULT_WORKSPACE, {
      timeoutMsg: "Workspace file tree action did not mount after hover",
    });
    // The file tree compresses a chain of single subdirectories into one row, and the entry uses the deepest directory after compression.
    for (const path of [dirname(filePath), filePath]) {
      const row = await $(fileTreeRowSelector(path));
      await row.waitForDisplayed({ timeout: 15000 });
      await row.click();
    }
    const preview = await $("[data-markdown-preview]");
    await preview.waitForDisplayed({ timeout: 15000 });
    const paneId = testId(TID_V4_SESSION_PANE, "workspace-main");
    await browser.execute(
      (paneTestId, inputTestId) => {
        const input = document.querySelector(
          `[data-testid="${paneTestId}"] [data-testid="${inputTestId}"]`,
        ) as HTMLElement & { __zcodeLexicalInputE2E?: { setText: (text: string) => void } };
        if (!input?.__zcodeLexicalInputE2E) throw new Error("Composer bridge missing");
        input.__zcodeLexicalInputE2E.setText("E2E_MARKDOWN_DRAFT_KEEP");
      },
      paneId,
      TID_V4_COMPOSER_INPUT,
    );
    for (let i = 0; i < 2; i++) {
      await browser.execute((text) => {
        const root = document.querySelector("[data-markdown-preview]")!;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
          if (!node.textContent?.includes(text)) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const selection = window.getSelection()!;
          selection.removeAllRanges();
          selection.addRange(range);
          node.parentElement!.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          return;
        }
        throw new Error("Preview text missing");
      }, marker);
      const action = await $('[data-conversation-selection-action="add-to-task"]');
      await action.waitForDisplayed({ timeout: 5000 });
      const layout = await browser.execute(() => {
        const menu = document.querySelector<HTMLElement>("[data-conversation-selection-tooltip]")!;
        const [add, side] = Array.from(menu.querySelectorAll("button")).map((button) =>
          button.getBoundingClientRect(),
        );
        if (!add || !side) throw new Error("Selection actions missing");
        const rect = menu.getBoundingClientRect();
        return {
          horizontal: Math.abs(add.top - side.top) < 1 && side.left >= add.right,
          adaptive: menu.style.width === "max-content",
          inside: rect.left >= 11 && rect.right <= innerWidth - 11,
        };
      });
      expect(layout).toEqual({ horizontal: true, adaptive: true, inside: true });
      if (i === 0 && process.env.SPARK_E2E_ARTIFACT_DIR) {
        await browser.saveScreenshot(
          join(process.env.SPARK_E2E_ARTIFACT_DIR, "markdown-selection-tooltip.png"),
        );
      }
      await action.click();
    }
    const chip = await $(
      `[data-testid="${paneId}"] [data-conversation-selection-reference-count="1"]`,
    );
    await chip.waitForDisplayed();
    expect(await chip.getText()).toContain("selection.md");
    if (process.env.SPARK_E2E_ARTIFACT_DIR) {
      await browser.saveScreenshot(
        join(process.env.SPARK_E2E_ARTIFACT_DIR, "markdown-selection-composer.png"),
      );
    }
    const state = await browser.execute(
      (paneTestId, inputTestId) => {
        const pane = document.querySelector(`[data-testid="${paneTestId}"]`)!;
        const input = pane.querySelector(`[data-testid="${inputTestId}"]`) as HTMLElement & {
          __zcodeLexicalInputE2E?: { getText: () => string };
        };
        return {
          session: pane.getAttribute("data-session-id"),
          text: input.__zcodeLexicalInputE2E?.getText(),
        };
      },
      paneId,
      TID_V4_COMPOSER_INPUT,
    );
    expect(state).toEqual({ session: "draft", text: "E2E_MARKDOWN_DRAFT_KEEP" });
    // f6e0c28998: the copy of the selection chip's remove button is unified as chat.selections.removeAll "Remove all annotations".
    const remove = await $(
      `[data-testid="${paneId}"] button[aria-label="移除全部注释"], [data-testid="${paneId}"] button[aria-label="Remove all annotations"]`,
    );
    await remove.click();
    await chip.waitForExist({ reverse: true });
    // After removal add again through the preview, to verify that the actual send and the history messages keep the source.
    await browser.execute(() => {
      const paragraph = document.querySelector("[data-markdown-preview] p")!;
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      paragraph.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    const addAgain = await $('[data-conversation-selection-action="add-to-task"]');
    await addAgain.waitForDisplayed();
    await addAgain.click();
    await sendV4Prompt("E2E_MARKDOWN_SIDE_PARENT Reply with a short acknowledgment.");
    await waitForV4TimelineContaining("E2E_MARKDOWN_SIDE_READY", 30000);
    const evidence = await getUpstreamRequestEvidence({
      lastUserMessageIncludes: ["E2E_MARKDOWN_SIDE_PARENT", "<conversation_quote>"],
      excludes: ["Generate a concise title", "CRITICAL: Respond with TEXT ONLY"],
    });
    // The selection has changed to a structured reference; check the reference body at the model boundary, to avoid false reports caused by the old userselect wrapper.
    expect(evidence.length).toBeGreaterThan(0);
    for (const record of evidence) {
      const { messages } = record.requestJson as {
        messages: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>;
      };
      const selections = messages
        .filter((message) => message.role === "user")
        .flatMap((message) =>
          typeof message.content === "string"
            ? [message.content]
            : message.content
                .filter((block) => block.type === "text")
                .map((block) => block.text ?? ""),
        )
        .filter((text) => text.includes("E2E_MARKDOWN_SIDE_PARENT"))
        .flatMap((text) =>
          Array.from(
            text.matchAll(/<conversation_quote>\n([^]*?)\n<\/conversation_quote>/g),
            (match) => JSON.parse(match[1]!) as unknown,
          ),
        );
      expect(selections).toEqual([[{ path: filePath, text: marker }]]);
    }
    const historyChip = await $(
      `[data-testid="${paneId}"] [data-conversation-selection-reference-count="1"]`,
    );
    await historyChip.waitForDisplayed();
    expect(await historyChip.getText()).toContain("selection.md");
    // Promoting a draft to a task switches the task-owned sidebar; reopen the file tab and locate by the actual expanded state.
    await openProjectFileTree(DEFAULT_WORKSPACE);
    const fileRow = $(fileTreeRowSelector(filePath));
    if (!(await fileRow.isDisplayed())) {
      const directory = $(fileTreeRowSelector(dirname(filePath)));
      await directory.waitForDisplayed();
      await directory.click();
    }
    await fileRow.waitForDisplayed();
    await fileRow.click();
    await preview.waitForDisplayed({ timeout: 15000 });
    await browser.execute(
      (paneTestId, inputTestId) => {
        const input = document.querySelector(
          `[data-testid="${paneTestId}"] [data-testid="${inputTestId}"]`,
        ) as HTMLElement & { __zcodeLexicalInputE2E: { setText: (text: string) => void } };
        input.__zcodeLexicalInputE2E.setText("E2E_MARKDOWN_MAIN_KEEP");
      },
      paneId,
      TID_V4_COMPOSER_INPUT,
    );
    // Lexical updates the native Selection when committing the draft; wait for the editor commit to finish before creating the preview selection.
    await browser.executeAsync((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
    await browser.execute(() => {
      const paragraph = document.querySelector("[data-markdown-preview] p")!;
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      paragraph.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    const sideAction = await $('[data-conversation-selection-action="ask-in-side-chat"]');
    await sideAction.waitForEnabled({ timeout: 15000 });
    await sideAction.click();
    const sideChip = await $(
      '[data-testid^="v4-session-pane-selection-side-chat:"] [data-conversation-selection-reference-count="1"]',
    );
    await sideChip.waitForDisplayed({ timeout: 30000 });
    expect(await sideChip.getText()).toContain("selection.md");
    const sideState = await browser.execute((inputTestId) => {
      const pane = document.querySelector('[data-testid^="v4-session-pane-selection-side-chat:"]')!;
      const input = pane.querySelector(`[data-testid="${inputTestId}"]`) as HTMLElement & {
        __zcodeLexicalInputE2E?: { getText: () => string };
      };
      const main = document.querySelector('[data-testid="v4-session-pane-workspace-main"]')!;
      const mainInput = main.querySelector(`[data-testid="${inputTestId}"]`) as typeof input;
      return {
        sideText: input.__zcodeLexicalInputE2E?.getText(),
        mainText: mainInput.__zcodeLexicalInputE2E?.getText(),
        distinct: pane.getAttribute("data-session-id") !== main.getAttribute("data-session-id"),
      };
    }, TID_V4_COMPOSER_INPUT);
    expect(sideState).toEqual({ sideText: "", mainText: "E2E_MARKDOWN_MAIN_KEEP", distinct: true });
    if (process.env.SPARK_E2E_ARTIFACT_DIR)
      await browser.saveScreenshot(
        join(process.env.SPARK_E2E_ARTIFACT_DIR, "markdown-side-conversation.png"),
      );
  });
});
