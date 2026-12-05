import { join } from "node:path";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import {
  countUpstreamRequests,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import {
  clickSelectionAction,
  dragSelectMainTimelineText,
  openMainTimelineAnnotation,
  readMainComposerSelectionChip,
  readMainTimelineAnnotationMarks,
  typeSelectionComment,
} from "#e2e/helpers/conversation-selection-comment";
import {
  clickV4Send,
  editFirstV4UserQuery,
  prepareV4ConversationE2E,
  sendV4Prompt,
  setV4ComposerText,
  waitForV4AssistantMessageContaining,
  waitForV4ConversationState,
  waitForV4UserMessageContaining,
} from "#e2e/helpers/v4-conversation";

const artifacts = () => process.env.SPARK_E2E_ARTIFACT_DIR!;
const ANSWER_ONE = "E2E_SCM_ANSWER_ONE";
const ANSWER_TWO = "E2E_SCM_ANSWER_TWO";
const COMMENT_KEEP = "E2E_SCM_COMMENT_KEEP";
const COMMENT_DROP = "E2E_SCM_COMMENT_DROP";
const COMMENT_ADDED = "E2E_SCM_COMMENT_ADDED";
/** The body before the table in the first-round answer, used to verify "original text only" annotations (press Enter without writing a comment). */
const QUOTE_ONLY = "下面是结果";
const COMMENT_GUIDANCE = "user annotation on that exact quoted text";

async function waitForIdle(message: string): Promise<void> {
  await waitForV4ConversationState(
    (state) => state.state === "idle" && state.activeInputId === null,
    message,
    60000,
  );
}

/**
 * Wait until the composer annotation chips number count, and the form of the body numbering markers is consistent with variants
 * (comment = solid with a comment, quote = hollow with original text only, in numbering order).
 */
async function waitForAnnotations(count: number, variants: readonly string[]): Promise<void> {
  await browser.waitUntil(
    async () => {
      const chip = await readMainComposerSelectionChip();
      const marks = await readMainTimelineAnnotationMarks();
      return (
        chip.count === count &&
        (chip.label ?? "").includes(`${count} 条注释`) &&
        JSON.stringify(marks.map((mark) => mark.variant)) === JSON.stringify(variants) &&
        marks.every((mark, index) => mark.number === index + 1)
      );
    },
    {
      timeout: 15000,
      timeoutMsg: `注释状态不符，期望 ${count} 条 ${JSON.stringify(variants)}: ${JSON.stringify({
        chip: await readMainComposerSelectionChip(),
        marks: await readMainTimelineAnnotationMarks(),
      })}`,
    },
  );
}

describe("选区注释 manual review", () => {
  after(async () => {
    await clearAppData();
  });

  it("SCM01-06、SCM10: 选区注释新增/仅原文/编辑/删除撤销、rewind 删除来源注释、注释随消息发给模型、悬停已发送标记", async function () {
    this.timeout(240000);
    await prepareV4ConversationE2E();
    await pinE2ELocale("zh-CN");

    await sendV4Prompt("E2E_SCM_SEED_ONE: answer with a markdown table");
    await waitForV4AssistantMessageContaining(ANSWER_ONE, 60000);
    await waitForIdle("第一轮回答没有完成");
    await sendV4Prompt("E2E_SCM_SEED_TWO: answer with a code block");
    await waitForV4AssistantMessageContaining(ANSWER_TWO, 60000);
    await waitForIdle("第二轮回答没有完成");

    // SCM01: answer text in a table cell → annotation popover → type a comment on the keyboard and press Enter to save.
    await dragSelectMainTimelineText(ANSWER_ONE);
    await browser.saveScreenshot(join(artifacts(), "scm01-selection-menu.png"));
    await clickSelectionAction("comment");
    await typeSelectionComment(COMMENT_KEEP);
    await browser.saveScreenshot(join(artifacts(), "scm01-comment-editor.png"));
    await browser.keys("Enter");
    await $("[data-conversation-selection-comment-editor]").waitForDisplayed({ reverse: true });
    await waitForAnnotations(1, ["comment"]);

    // The second annotation is attached to the second-round answer, and then the source is deleted by rewind.
    await dragSelectMainTimelineText(ANSWER_TWO);
    await clickSelectionAction("comment");
    await typeSelectionComment(COMMENT_DROP);
    await $("[data-conversation-selection-comment-save]").click();
    await waitForAnnotations(2, ["comment", "comment"]);

    // SCM04: press Enter without writing a comment = add only the original text (replacing the former "Add to current task"), and the body shows a hollow number.
    await dragSelectMainTimelineText(QUOTE_ONLY);
    expect(await $('[data-conversation-selection-action="add-to-task"]').isExisting()).toBe(false);
    await clickSelectionAction("comment");
    await $("[data-conversation-selection-comment-input]").waitForDisplayed({ timeout: 5000 });
    await browser.saveScreenshot(join(artifacts(), "scm04-pending-mark.png"));
    await browser.keys("Enter");
    await $("[data-conversation-selection-comment-editor]").waitForDisplayed({ reverse: true });
    await waitForAnnotations(3, ["comment", "comment", "quote"]);
    await $("[data-conversation-selection-reference-count]").moveTo();
    await $("[data-conversation-annotation-add-comment]").waitForDisplayed({ timeout: 5000 });
    await browser.saveScreenshot(join(artifacts(), "scm04-composer-chip-hover.png"));

    // SCM05: click body ③ → the edit popover adds a comment, and hollow becomes solid.
    await openMainTimelineAnnotation(3);
    await typeSelectionComment(COMMENT_ADDED);
    await browser.saveScreenshot(join(artifacts(), "scm05-edit-annotation.png"));
    await browser.keys("Enter");
    await waitForAnnotations(3, ["comment", "comment", "comment"]);

    // SCM06: delete a whole annotation in the edit popover, and undo within 6 seconds restores it in place, with the numbering unchanged.
    await openMainTimelineAnnotation(3);
    await $("[data-conversation-selection-comment-delete]").click();
    await waitForAnnotations(2, ["comment", "comment"]);
    await browser.saveScreenshot(join(artifacts(), "scm06-deleted-toast.png"));
    // The toast has a fade-in animation; find "Undo" by text in the toast host and click it, and on failure bring the host content to ease locating.
    await browser.waitUntil(
      async () =>
        browser.execute(() => {
          const button = Array.from(
            document.querySelectorAll<HTMLButtonElement>("#zcode-toast-host button"),
          ).find((candidate) => candidate.textContent?.trim() === "撤销");
          if (!button) return false;
          button.click();
          return true;
        }),
      {
        timeout: 5000,
        timeoutMsg: `删除注释后没有出现“撤销”: ${await browser.execute(
          () => document.querySelector("#zcode-toast-host")?.textContent ?? "<no toast host>",
        )}`,
      },
    );
    await waitForAnnotations(3, ["comment", "comment", "comment"]);

    // Under the light theme review the popover, annotation input and chip again; Esc cancel does not change existing annotations.
    await browser.execute(() => {
      (
        window as typeof window & { __testActions: { setTheme(value: string): void } }
      ).__testActions.setTheme("zai-light");
    });
    await browser.waitUntil(() =>
      browser.execute(() => document.documentElement.classList.contains("theme-zai-light")),
    );
    await dragSelectMainTimelineText(ANSWER_ONE);
    await browser.saveScreenshot(join(artifacts(), "scm01-light-selection-menu.png"));
    await clickSelectionAction("comment");
    await typeSelectionComment("E2E_SCM_CANCELLED");
    await browser.saveScreenshot(join(artifacts(), "scm01-light-comment-editor.png"));
    await browser.keys("Escape");
    await $("[data-conversation-selection-comment-editor]").waitForDisplayed({ reverse: true });
    await waitForAnnotations(3, ["comment", "comment", "comment"]);
    await $("[data-conversation-selection-reference-count]").moveTo();
    await $("[data-conversation-selection-comment]").waitForDisplayed({ timeout: 5000 });
    await browser.saveScreenshot(join(artifacts(), "scm01-light-composer-chip-hover.png"));

    // SCM02: editing the latest question deletes the row where the second-round answer is; that row's annotations are removed along with it, and the first round's two are kept and renumbered.
    await editFirstV4UserQuery("E2E_SCM_SEED_TWO_REWOUND: answer again");
    await waitForV4UserMessageContaining("E2E_SCM_SEED_TWO_REWOUND");
    await waitForV4AssistantMessageContaining("E2E_SCM_REWOUND_DONE", 60000);
    await waitForIdle("rewind 后回答没有完成");
    await waitForAnnotations(2, ["comment", "comment"]);
    await browser.saveScreenshot(join(artifacts(), "scm02-after-rewind.png"));

    // SCM03: annotations are sent to the model with the next message as structured references, with the comment note attached; after sending the body marker turns gray.
    await setV4ComposerText("E2E_SCM_SEND: 请结合注释回答");
    await clickV4Send();
    await waitForUpstreamRequest(
      {
        lastUserMessageIncludes: [
          "E2E_SCM_SEND",
          ANSWER_ONE,
          COMMENT_KEEP,
          QUOTE_ONLY,
          COMMENT_ADDED,
          COMMENT_GUIDANCE,
        ],
      },
      "带注释的模型请求没有发出",
      60000,
    );
    expect(
      await countUpstreamRequests({ lastUserMessageIncludes: ["E2E_SCM_SEND", COMMENT_DROP] }),
    ).toBe(0);
    await waitForV4AssistantMessageContaining("E2E_SCM_SEND_DONE", 60000);
    await waitForIdle("带注释的消息没有完成");
    expect((await readMainComposerSelectionChip()).count).toBeNull();
    await browser.waitUntil(
      async () =>
        JSON.stringify((await readMainTimelineAnnotationMarks()).map((mark) => mark.variant)) ===
        JSON.stringify(["sent-comment", "sent-comment"]),
      { timeout: 10000, timeoutMsg: "发送后的注释标记没有变成灰色已发送态" },
    );
    await browser.saveScreenshot(join(artifacts(), "scm03-sent.png"));

    // SCM10: hovering a sent gray number shows the original text and comment sent at that time.
    await $('[data-annotation-sent-mark="1"]').moveTo();
    const sentDetail = await $("[data-annotation-sent-detail]");
    await sentDetail.waitForDisplayed({ timeout: 5000 });
    const sentDetailText = await sentDetail.getText();
    expect(sentDetailText).toContain(ANSWER_ONE);
    expect(sentDetailText).toContain(COMMENT_KEEP);
    await browser.saveScreenshot(join(artifacts(), "scm10-sent-hover.png"));
    // Only the part of the badge exposed above the text row receives the mouse; the bottom edge extending into the text row does not block the body, and text selection can still start from there.
    const hit = await browser.execute(() => {
      const badge = document
        .querySelector('[data-annotation-sent-mark="1"]')!
        .parentElement!.getBoundingClientRect();
      const inOverlay = (x: number, y: number) =>
        document.elementFromPoint(x, y)?.closest("[data-conversation-annotation-marks]") != null;
      const x = badge.left + badge.width / 2;
      return { upper: inOverlay(x, badge.top + 4), lowerEdge: inOverlay(x, badge.bottom - 1) };
    });
    expect(hit).toEqual({ upper: true, lowerEdge: false });
  });
});
