import { openStatusCapsule } from "#e2e/helpers/status-capsule";
import { waitForControlledReplay } from "#e2e/helpers/controlled-replay";
// M4 gate: sendGoalCommand (v4 composer slash `/goal <objective>`).
// Evidence layer L3: establish a session → composer `/goal E2E_V4_GOAL_OBJECTIVE ...` → handleSlashCommand →
// dispatchCommand("sendGoalCommand") → v4-bridge goalSession(set) → TargetChanged event →
// reducer updates goal state → the unified status-panel shell projects objective + active.
// Proves the goal slash entry + goal state projection + the full chain of summary timer/pause/resume UI.
import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import { clearAppData, setInputValueByTestIdDom } from "#e2e/helpers/desktop-app";
import { selectUpstreamThoughtLevelValue } from "#e2e/helpers/upstream-provider";
import {
  assertUpstreamThoughtLevelCapture,
  waitForUpstreamNetworkRequestStarted,
} from "#e2e/helpers/upstream-capture";
import {
  clickV4Send,
  getV4GoalProjection,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4TimelineContaining,
  waitForLatestV4CommandAck,
} from "#e2e/helpers/v4-conversation";

describe("v4 M4 门禁：sendGoalCommand（/goal slash）", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("建立 session → /goal → status panel 投影 → 独立 pause/resume", async () => {
    await prepareV4ConversationE2E();

    await sendV4Prompt("E2E_V4_GOAL_SEED 建立会话");
    await waitForV4TimelineContaining("V4_GOAL_SEED_OK", 45000);
    await waitForV4Pane(
      (s) => s.sessionId !== "draft" && s.sessionId !== null,
      "会话没有建立",
      45000,
    );

    // The composer sets the goal (objective contains the fixture's matching sentinel)
    // Merge recovery: /goal and an ordinary send should consume the same submitted level, rather than rereading or using the old session's level.
    await selectUpstreamThoughtLevelValue("low");
    await setInputValueByTestIdDom(
      TID_V4_COMPOSER_INPUT,
      "/goal E2E_V4_GOAL_OBJECTIVE 完成竖切目标",
      { timeout: 15000, timeoutMsg: "composer 输入框没有出现" },
    );
    await clickV4Send();

    // The goal banner appears, the objective contains the sentinel, and the state is active (continuation slow stream keeps the window)
    await browser.waitUntil(
      async () => {
        const banner = await getV4GoalProjection();
        return banner !== null && (banner.objective ?? "").includes("E2E_V4_GOAL_OBJECTIVE");
      },
      {
        timeout: 45000,
        timeoutMsg: "goal 状态面板投影没有出现或 objective 不含 sentinel",
      },
    );
    const banner = await getV4GoalProjection();
    expect(banner?.objective).toContain("E2E_V4_GOAL_OBJECTIVE");
    expect(["active", "verifying"]).toContain(banner?.status);
    const goalRequest = await waitForUpstreamNetworkRequestStarted("E2E_V4_GOAL_OBJECTIVE");
    assertUpstreamThoughtLevelCapture(goalRequest, "low");

    // The first output adds a message row and increments the revision; clicking as soon as the request starts would occasionally receive
    // proto.staleRevision. First wait for the real output projection, then let the gate keep the running state, without relying on a fixed slow-stream window.
    await waitForControlledReplay("v4-goal-continuation-slow");
    await waitForV4TimelineContaining("V4_GOAL_STREAMING", 15000);

    await openStatusCapsule("goal", 15000);

    await browser.waitUntil(
      async () =>
        browser.execute(() => {
          const button = document.querySelector<HTMLButtonElement>('[data-goal-action="pause"]');
          return Boolean(button && !button.disabled);
        }),
      { timeout: 15000, timeoutMsg: "active goal 没有可用的 pauseGoal 按钮" },
    );
    const activeElapsed = await browser.execute(() => {
      const metric = document.querySelector<HTMLElement>("[data-goal-elapsed-seconds]");
      return Number(metric?.getAttribute("data-goal-elapsed-seconds") ?? -1);
    });
    expect(activeElapsed).toBeGreaterThanOrEqual(0);
    const paused = await browser.execute(() => {
      const button = document.querySelector<HTMLButtonElement>('[data-goal-action="pause"]');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    });
    expect(paused).toBe(true);
    // A successful click does not mean the command was admitted; keep the ACK, to distinguish a version conflict from a projection not updated.
    expect(await waitForLatestV4CommandAck("pauseGoal")).toMatchObject({ status: "accepted" });
    await browser.waitUntil(async () => (await getV4GoalProjection())?.status === "paused", {
      timeout: 15000,
      timeoutMsg: "pauseGoal 后目标没有进入 paused",
    });

    await browser.waitUntil(
      async () =>
        browser.execute(() => {
          const button = document.querySelector<HTMLButtonElement>('[data-goal-action="resume"]');
          return Boolean(button && !button.disabled);
        }),
      {
        timeout: 15000,
        timeoutMsg: "paused goal 没有可用的三角 resumeGoal 按钮",
      },
    );
    const resumed = await browser.execute(() => {
      const button = document.querySelector<HTMLButtonElement>('[data-goal-action="resume"]');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    });
    expect(resumed).toBe(true);
    expect(await waitForLatestV4CommandAck("resumeGoal")).toMatchObject({ status: "accepted" });
    await browser.waitUntil(
      async () => {
        const status = (await getV4GoalProjection())?.status;
        return status === "active" || status === "verifying" || status === "verified";
      },
      { timeout: 45000, timeoutMsg: "resumeGoal 后目标没有恢复或完成" },
    );
  });
});
