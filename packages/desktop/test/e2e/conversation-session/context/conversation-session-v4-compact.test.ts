// M4 gate: compact (v4 composer slash command `/compact`).
// Evidence layer L3: the first turn's fixed reply forms history → composer input `/compact` → handleSendText recognizes the slash →
// dispatchCommand("compact", baseRevision) → v4-bridge compactSession → CompactStarted/Completed
// event → reducer onCompactLifecycle → timelineMarker compact/manual/success.
// Proves the slash command entry + the full compact chain (the command surface is already bridged, only the UI trigger is added).
import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import { clearAppData, setInputValueByTestIdDom } from "#e2e/helpers/desktop-app";
import {
  clickV4Send,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4CompactMarker,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

describe("v4 M4 门禁：compact（/compact slash）", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("首轮完成 → /compact → 时间线出现 manual compact success marker", async () => {
    await prepareV4ConversationE2E();

    // First turn: form a stretch of history that can be compressed
    await sendV4Prompt("E2E_V4_COMPACT_SEED 请回复种子");
    await waitForV4TimelineContaining("V4_COMPACT_SEED_OK", 45000);
    await waitForV4Pane(
      (s) => !s.canStop && s.sessionId !== "draft" && s.sessionId !== null,
      "首轮没有回到空闲态",
      45000,
    );

    // Enter the /compact slash command in the composer and send (not via sendText, but via the compact command)
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "/compact", {
      timeout: 15000,
      timeoutMsg: "composer 输入框没有出现",
    });
    await clickV4Send();

    // The v4 projection produces a structured marker; the copy changes with locale and takes no part in locating.
    await waitForV4CompactMarker({ origin: "manual", status: "success" }, 90000);
  });
});
