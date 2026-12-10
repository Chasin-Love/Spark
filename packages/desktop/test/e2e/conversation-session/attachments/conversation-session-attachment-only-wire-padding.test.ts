// T06W: the UI/session facts of an attachment-only query keep an empty body, and a fixed (no content) is padded only at the provider wire boundary.
// Evidence layer L3: real paste → begin/chunk/commit → draft firstInput → Anthropic Messages request matcher.
import { TID_V4_COMPOSER_INPUT, TID_V4_ROW_ATTACHMENTS } from "@spark/shared/test-ids";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { waitForUpstreamNetworkCapture } from "#e2e/helpers/upstream-capture";
import {
  clickV4Send,
  prepareV4ConversationE2E,
  waitForV4Pane,
  waitForV4RowAttachments,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const CASE_TIMEOUT_MS = 120_000;
const FILENAME = "e2e-attachment-wire-padding.txt";
const ATTACHMENT_CONTENT = "E2E_ATTACHMENT_WIRE_CONTEXT";
const REPLY_MARKER = "ATTACHMENT_WIRE_PADDING_OK";

describe("T06W：attachment-only provider wire padding", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("空正文附件首发只在 provider wire user content 补固定 fallback", async function () {
    this.timeout(CASE_TIMEOUT_MS);

    await prepareV4ConversationE2E();
    expect(await pasteTextAttachment()).toBe(true);
    await clickV4Send();

    const capture = await waitForUpstreamNetworkCapture(ATTACHMENT_CONTENT);
    // The current adapter contract uses a non-empty fallback, to avoid the Provider trimming the old space placeholder.
    expect(
      readUserWireTextParts(capture.requestJson).filter((part) => part === "(no content)"),
    ).toHaveLength(1);
    await waitForV4TimelineContaining(REPLY_MARKER, 60_000);
    await waitForV4Pane(
      (snapshot) =>
        !snapshot.canStop && Boolean(snapshot.sessionId && snapshot.sessionId !== "draft"),
      "T06W attachment-only 首发后没有回到 completed session",
      60_000,
    );

    // Bug root cause: after the attachment context was split out of the user query, the provider would receive empty user content and reject it.
    // The padding must happen only at the adapter wire boundary; the user row still shows only the real attachments, with no new visible body.
    const attachmentsText = await waitForV4RowAttachments(30_000);
    expect(attachmentsText).toContain(FILENAME);
    const userRowText = await browser.execute(
      (prefix) =>
        document.querySelector(`[data-testid^="${prefix}-"]`)?.closest<HTMLElement>("[data-row-id]")
          ?.innerText ?? null,
      TID_V4_ROW_ATTACHMENTS,
    );
    expect(userRowText).not.toBeNull();
    expect(userRowText).not.toContain("(no content)");
  });
});

async function pasteTextAttachment(): Promise<boolean> {
  return browser.execute(
    (inputTestId, filename, content) => {
      const input = document.querySelector<HTMLElement>(`[data-testid="${inputTestId}"]`);
      const editable =
        input?.querySelector<HTMLElement>('[contenteditable="true"]') ??
        (input?.getAttribute("contenteditable") === "true" ? input : null);
      if (!editable) return false;

      const clipboard = new DataTransfer();
      clipboard.items.add(new File([content], filename, { type: "text/plain" }));
      // Bug root cause: a text attachment is split into a prompt-attachment reminder, so the real user query is therefore empty;
      // here only a File must be provided, without clipboard plain text, to stably hit the adapter padding branch.
      editable.focus();
      editable.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: clipboard,
          bubbles: true,
          cancelable: true,
        }),
      );
      return true;
    },
    TID_V4_COMPOSER_INPUT,
    FILENAME,
    ATTACHMENT_CONTENT,
  );
}

function readUserWireTextParts(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const messages = (value as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return [];

  const parts: string[] = [];
  for (const message of messages) {
    if (
      !message ||
      typeof message !== "object" ||
      (message as { role?: unknown }).role !== "user"
    ) {
      continue;
    }
    const content = (message as { content?: unknown }).content;
    if (typeof content === "string") {
      parts.push(content);
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (
        part &&
        typeof part === "object" &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string"
      ) {
        parts.push((part as { text: string }).text);
      }
    }
  }
  return parts;
}
