// PV4-11: after a stable compact covers the latest user query, edit still does a branch cut in the original session.
// The compact summary and old reply leave the active branch, the model receives only the edited intent, no child is created,
// and no rewind reminder is injected; both the UI and the cold transcript take the branch cut as the first-layer authority.
import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import { clearAppData, setInputValueByTestIdDom } from "#e2e/helpers/desktop-app";
import {
  clickV4Send,
  editFirstV4UserQuery,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4CompactMarker,
  waitForV4Edit,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("PV4-11 compact-covered editUserQuery", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("compact 后 edit → 原 session branch cut，无旧分支和 reminder", async () => {
    await prepareV4ConversationE2E();

    await sendV4Prompt("E2E_V4_EDIT_ORIGINAL 原始问题");
    await waitForV4TimelineContaining("V4_EDIT_ORIGINAL_REPLY", 60000);
    const original = await waitForV4Pane(
      (s) => s.sessionId !== "draft" && s.sessionId !== null,
      "首发后没有绑定 session",
    );
    const originalSessionId = original.sessionId;

    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "/compact", {
      timeout: 15000,
      timeoutMsg: "composer 输入框没有出现",
    });
    await clickV4Send();
    await waitForV4CompactMarker({ origin: "manual", status: "success" }, 90000);

    // UI history is not truncated by the compact scope; the latest real-user row is still editable.
    await waitForV4Edit();

    await editFirstV4UserQuery("E2E_V4_EDIT_NEWTEXT 编辑后的问题");

    // After editing: that turn is replaced by newText and rerun → the new reply appears, and the original reply disappears.
    await waitForV4TimelineContaining("V4_EDIT_NEW_REPLY", 60000);
    const finalSnapshot = await getV4PaneSnapshot();
    expect(finalSnapshot.sessionId).toBe(originalSessionId);
    expect(finalSnapshot.timelineText).toContain("V4_EDIT_NEW_REPLY");
    expect(finalSnapshot.timelineText).not.toContain("V4_EDIT_ORIGINAL_REPLY");
    expect(finalSnapshot.timelineText).not.toContain("E2E_V4_EDIT_ORIGINAL");
    expect(finalSnapshot.timelineText).not.toContain("Conversation rewind applied");
  });
});
