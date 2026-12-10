// T06 + T07 + D12 gate: attachment-only first send; sent image preview; branch cut after the latest query deletes an attachment.
// Evidence layer L3:
// 1) Two PNGs go through real paste + eager begin/chunk/commit, and the body stays an empty string;
// 2) The first send allows only AttachmentRef[], and the user row keeps two ordered refs;
// 3) The composer edit state deletes the first and submits, and both the UI active branch and the provider-visible request contain only the second ref.
import { TID_V4_ROW_ATTACHMENTS } from "@spark/shared/test-ids";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { removeV4ComposerAttachmentAt } from "#e2e/helpers/v4-composer-edit";
import {
  beginFirstV4UserQueryEdit,
  clickV4Send,
  pasteV4ComposerImageAttachment,
  prepareV4ConversationE2E,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("v4 T06 + D12：仅附件发送与 edit 删除附件", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("仅附件首发 → edit 删除一个 → active branch 与 provider 仅保留剩余 ref", async () => {
    await prepareV4ConversationE2E();

    // 1) Both attachments go through a real chunk transaction; the composer body is always empty.
    const removedFilename = await pasteV4ComposerImageAttachment("e2e-remove-me.png");
    const keptFilename = await pasteV4ComposerImageAttachment("e2e-keep-me.png");

    // 2) After the eager upload is ready the send button is enabled because attachments are available; clicking no longer starts an upload.
    await clickV4Send();

    await waitForV4TimelineContaining("V4_ATTACHMENT_ONLY_SEND_OK", 45000);
    await waitForV4Pane(
      (s) => !s.canStop && s.sessionId !== "draft" && s.sessionId !== null,
      "仅附件首发后没有回到空闲态且绑定 session",
      45000,
    );

    await waitForV4ImageAttachments([removedFilename, keptFilename], 30000);

    // T07: a sent image is no longer just a static chip with a fake hand cursor; after clicking it must go through
    // v4/attachment/read to fetch the artifact, and actually render a Blob image preview.
    const clickedPreview = await browser.execute(
      (attachmentsPrefix, filename) => {
        const cards = Array.from(
          document.querySelectorAll<HTMLElement>(
            `[data-testid^="${attachmentsPrefix}-"] [data-v4-user-input-media-attachment="true"]`,
          ),
        );
        const target = cards.find(
          (candidate) => candidate.querySelector<HTMLImageElement>("img")?.alt === filename,
        );
        target?.click();
        return Boolean(target);
      },
      TID_V4_ROW_ATTACHMENTS,
      keptFilename,
    );
    expect(clickedPreview).toBe(true);
    await browser.waitUntil(
      async () =>
        browser.execute((filename) => {
          const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
          const image = dialog?.querySelector<HTMLImageElement>(`img[alt="${filename}"]`);
          return Boolean(image?.src.startsWith("blob:"));
        }, keptFilename),
      { timeout: 15000, timeoutMsg: "已发送图片点击后没有打开 Blob 图片预览" },
    );
    await browser.keys(["Escape"]);

    // 3) The composer edit state loads the original ordered refs; after deleting index 0 (the first attachment) submit with the original send button.
    await beginFirstV4UserQueryEdit("");
    await removeV4ComposerAttachmentAt(0);
    await clickV4Send();

    // The fixture uses a provider placeholder to also prove: the new request contains kept and does not contain removed.
    await waitForV4TimelineContaining("V4_ATTACHMENT_EDIT_ONE_OK", 45000);
    await waitForV4ImageAttachments([keptFilename], 30000);
  });
});

async function waitForV4ImageAttachments(expectedFilenames: string[], timeout: number) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (attachmentsPrefix, expected) => {
          const cards = Array.from(
            document.querySelectorAll<HTMLElement>(
              `[data-testid^="${attachmentsPrefix}-"] [data-v4-user-input-media-attachment="true"]`,
            ),
          );
          return (
            cards.length === expected.length &&
            cards.every((card, index) => {
              const image = card.querySelector<HTMLImageElement>("img");
              return (
                card.getAttribute("role") === "button" &&
                image?.alt === expected[index] &&
                image?.src.startsWith("blob:") === true
              );
            })
          );
        },
        TID_V4_ROW_ATTACHMENTS,
        expectedFilenames,
      ),
    { timeout, timeoutMsg: `user 行图片附件没有按原顺序收敛: ${expectedFilenames.join(", ")}` },
  );
}
