import { clearAppData } from "#e2e/helpers/desktop-app";
import {
  countHighspeedStatusTags,
  prepareHighspeedDrawWorkspace,
  sendHighspeedTurnAndWaitCompleted,
  startHighspeedComposerProbe,
  takeHighspeedComposerProbe,
} from "#e2e/helpers/highspeed-card";

// Host Mock scenario: miss (not drawn, next_draw_at = 2 minutes later), see helpers/highspeed-mock-env.ts.
// Shares the setup flow with HS-E2E-01, which is the positive control of the eligibility chain, so this case's negative assertion does not pass vacuously from missing eligibility.
describe("Highspeed card draw miss E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("HS-E2E-03: 未抽中与冷却期内的下一轮都普通发送，输入框不进入 Highspeed", async function () {
    this.timeout(240000);

    await prepareHighspeedDrawWorkspace();

    // The probe covers both rounds in full: even a single flash of Highspeed midway would be recorded.
    await startHighspeedComposerProbe();
    await sendHighspeedTurnAndWaitCompleted(
      "E2E_HIGHSPEED_DRAW_MISS_TURN_1: reply with the fixed first-turn token.",
      "hs-draw-miss-turn-1-done",
    );
    // During cooldown (now < next_draw_at) there is no more draw, and it sends ordinarily (spec §3 rule 4).
    await sendHighspeedTurnAndWaitCompleted(
      "E2E_HIGHSPEED_DRAW_MISS_TURN_2: reply with the fixed second-turn token.",
      "hs-draw-miss-turn-2-done",
    );

    expect(await takeHighspeedComposerProbe()).toBe(false);
    expect(await countHighspeedStatusTags()).toBe(0);
  });
});
