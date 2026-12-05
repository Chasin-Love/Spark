import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  countHighspeedStatusTags,
  prepareHighspeedDrawWorkspace,
  sendHighspeedTurnAndWaitCompleted,
  waitForHighspeedComposer,
  waitForHighspeedStatusTag,
} from "#e2e/helpers/highspeed-card";

// Host Mock scenario: hit-after-timeout (draw hits only after 1.2s, exceeding the 1s send budget), see helpers/highspeed-mock-env.ts.
describe("Highspeed card draw timeout E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("HS-E2E-02: draw 超出 1s 预算时首轮普通发送，迟到的卡在同 Task 下一轮加速", async function () {
    this.timeout(240000);

    await prepareHighspeedDrawWorkspace();

    // The first turn falls back to an ordinary send at the 1s fallback, with no Highspeed marker; draw continues in the background and caches the late card.
    // Do not assert the input box state during the first turn: the pane may bind the session only after the card lands, and presenting that card via a snapshot is a legitimate display (spec §7).
    await sendHighspeedTurnAndWaitCompleted(
      "E2E_HIGHSPEED_DRAW_TIMEOUT_TURN_1: reply with the fixed first-turn token.",
      "hs-draw-timeout-turn-1-done",
    );
    expect(await countHighspeedStatusTags()).toBe(0);

    // The next turn of the same Task consumes the cached card directly: the input box enters Highspeed, and only this turn carries the marker.
    await sendHighspeedTurnAndWaitCompleted(
      "E2E_HIGHSPEED_DRAW_TIMEOUT_TURN_2: reply with the fixed second-turn token.",
      "hs-draw-timeout-turn-2-done",
    );
    await waitForHighspeedComposer("迟到的卡没有在同 Task 下一轮让输入框进入 Highspeed");
    await waitForHighspeedStatusTag("迟到的卡加速的下一轮没有展示 Highspeed 标识");
    expect(await countHighspeedStatusTags()).toBe(1);
  });
});
