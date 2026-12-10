import { TID_CHAT_WORKFLOW_RUN_DIGEST } from "@spark/shared";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  waitForV4Pane,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
} from "#e2e/helpers/v4-conversation";
import { getLatestUpstreamToolResultByToolCallId } from "#e2e/helpers/conversation-session-network";
import { isOutsideClosedHistory, openClosedHistoryFolds } from "#e2e/helpers/v4-history-folds";

// Gaps (docs/dynamic-workflow/presentation.md, "Holes on the timeline", docs/dynamic-workflow/launch.md
// 「The `FillWorkflowHole` tool」、docs/dynamic-workflow/transcript-and-notifications.md「The hole row's live state」）
// in three desktop chains: the gap station and waiting state on the run card, the notification row's three states, and new stations growing on the card and side panel after a fill.
//
// case-local replay decides only model calls; real Skill, workflow compile, approval, gap notification and filling still go through the product chain.
// Send the real fill instruction only after the first gap's waiting-state checks complete, avoiding an auto-reply erasing the UI state to be verified.
const RUN_DIGEST = `[data-testid^="${TID_CHAT_WORKFLOW_RUN_DIGEST}"]`;
// A gap id is keyed by name (apps/spark-cli/packages/dynamic-workflow/docs/analysis.md, "Sites"): "决定分组" (decide grouping) -> this id.
const DECIDE_HOLE_ID = "hole#21b40fca";

describe("动态工作流 · 留白", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWH-01 卡上画出留白站，run 到达时变成等待态并长出「1 处留白待补全」", async function () {
    this.timeout(240000);
    await sendV4Prompt("E2E_DWH_START 使用工作流演示留白：先等待决定分组，再等待评判。");
    await approveV4Permission();
    // Reason: workflows use a dedicated summary and no longer render the generic ToolCallBlock; the real tool result confirms the creation succeeded.
    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwh_create"))?.isError === false,
      { timeout: 60_000, timeoutMsg: "CreateWorkflow 未执行成功" },
    );
    const digest = await $(RUN_DIGEST);
    await digest.waitForDisplayed({ timeout: 120000 });

    // Gap station: dashed lamp + name (type stays off the UI); the rail segment touching it is dashed; after the tail gap there is a 40px remnant segment.
    const holeStation = await digest.$(
      '[data-testid="workflow-timeline-station"][data-station-hole]',
    );
    await holeStation.waitForDisplayed({ timeout: 60000 });
    expect(await holeStation.getText()).toContain("决定分组");
    expect(await holeStation.getText()).not.toContain("Plan");
    await expect(
      digest.$('[data-testid="workflow-timeline-rail"][data-rail-dashed="true"]'),
    ).toBeExisting();
    await expect(digest.$('[data-testid="workflow-timeline-tail-stub"]')).toBeExisting();

    // Arrival: the lamp switches to a warning-colored outline, the metadata writes "等待补全" (waiting for input), a pen chip grows in the header; the lamp does not pulse.
    await browser.waitUntil(
      async () => (await holeStation.getAttribute("data-station-hole")) === "waiting",
      { timeout: 120000, timeoutMsg: "run 没有停在留白上" },
    );
    await expect(holeStation.$('[data-testid="workflow-hole-waiting"]')).toBeDisplayed();
    await expect(holeStation.$(".wf-lamp-hole-waiting")).toBeExisting();
    await expect(holeStation.$(".wf-lamp-running")).not.toBeExisting();
    const chip = await digest.$('[data-testid="workflow-digest-holes"]');
    await chip.waitForDisplayed({ timeout: 30000 });
    expect(await chip.getText()).toContain("1 处留白待补全");
    // An open gap is a step on the main agent's lane, not a subagent: the station containing the `hole()` call grows no extra "未命名子代理" (unnamed subagent).
    for (const pill of await digest.$$('[data-testid="workflow-agent-pill"]')) {
      expect(await pill.getText()).not.toContain("未命名子代理");
    }
  });

  it("DWH-02 通知行：笔图标、「工作流留白 · 等待补全」，展开体有提示、位置、草稿路径与等待时长", async function () {
    this.timeout(120000);
    const row = await $(
      '[data-testid^="chat-workflow-notification-row-"][data-hole-state="waiting"]',
    );
    await row.waitForDisplayed({ timeout: 120000 });
    expect(await row.getText()).toContain("工作流留白 · 等待补全");
    expect(await row.$('[data-testid="workflow-hole-notification-name"]').getText()).toBe(
      "决定分组",
    );
    await row.$('[role="button"]').click();
    const body = await row.$('[data-testid="workflow-hole-notification-body"]');
    await body.waitForDisplayed({ timeout: 10000 });
    await expect(body).toHaveText(expect.stringContaining("补全须返回 Plan"));
    await expect(body.$('[data-testid="workflow-hole-notification-draft"]')).toBeExisting();
    await expect(body.$('[data-testid="workflow-hole-notification-waited"]')).toBeExisting();
  });

  it("DWH-03 补全接进 run：补全行说「留白已补全」，卡长出头与新站，通知行翻成「留白已补全」", async function () {
    this.timeout(240000);
    await waitForV4Pane((pane) => !pane.canStop, "留白通知回复未结束", 30000);
    // The two-second freshness is a visual transient; observe the DOM before the real operation, no added delay or timed screenshot.
    await browser.execute(() => {
      const probe = window as Window & { __dwhFreshSeen?: boolean };
      probe.__dwhFreshSeen = false;
      const observer = new MutationObserver(() => {
        if (
          document.querySelector(
            '[data-testid="workflow-timeline-fill-frame"][data-fill-fresh="true"]',
          )
        ) {
          probe.__dwhFreshSeen = true;
          observer.disconnect();
        }
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-fill-fresh"],
      });
    });
    await sendV4Prompt("E2E_DWH_FILL_NOW 补全决定分组，加入收集和分组两个阶段，继续等评判。");
    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwh_fill"))?.isError === false,
      { timeout: 60_000, timeoutMsg: "FillWorkflowHole 未执行成功" },
    );
    await waitForV4AssistantMessageContaining("补全", 180000);
    const fillRowSelector =
      '[data-testid="workflow-tool-summary"][data-tool-call-id]:has([data-testid="workflow-summary-hole-name"])';
    const fillRow = await $(fillRowSelector);
    // By the time the reply text appears this round may have ended, the fill row folding into "processed" with it, absent from the DOM: expand first, then wait for it.
    // During the fold's collapse-in-place animation the row is still in the DOM (see helpers/v4-history-folds.ts); a row mid-collapse does not count as appeared.
    await browser.waitUntil(
      async () => {
        await openClosedHistoryFolds();
        if (!(await isOutsideClosedHistory(fillRowSelector))) return false;
        // During the fold-expand animation the row already counts as displayed but its text is not readable yet, so it counts only once the text arrives.
        return (await fillRow.isDisplayed()) && (await fillRow.getText()).includes("留白已补全");
      },
      { timeout: 60000, timeoutMsg: "补全行没有写出「留白已补全」" },
    );
    expect(await fillRow.$('[data-testid="workflow-summary-hole-phases"]').getText()).toContain(
      "个阶段",
    );

    const digest = await $(RUN_DIGEST);
    const head = await digest.$('[data-testid="workflow-timeline-fill-head"]');
    await head.waitForDisplayed({ timeout: 60000 });
    expect(await head.getText()).toContain("决定分组");
    // For the two seconds after joining the run, the frame draws itself once (a warning-colored stroke); afterwards it draws only while the pointer is on the head.
    expect(
      await browser.execute(() => (window as Window & { __dwhFreshSeen?: boolean }).__dwhFreshSeen),
    ).toBe(true);
    await browser.waitUntil(
      async () =>
        !(await digest
          .$('[data-testid="workflow-timeline-fill-frame"][data-fill-fresh="true"]')
          .isExisting()),
      { timeout: 10000, timeoutMsg: "框的新鲜态没有在两秒后退去" },
    );
    // A station lights nothing: with the pointer on the station the fill wrote, the frame does not draw.
    await (
      await digest.$(`[data-testid="workflow-timeline-station"][data-fill="${DECIDE_HOLE_ID}"]`)
    ).moveTo();
    await expect(
      digest.$('[data-testid="workflow-timeline-fill-frame"][data-fill-on="true"]'),
    ).not.toBeExisting();
    // The head lights its own frame, and only that one.
    await head.moveTo();
    await expect(
      digest.$(
        `[data-testid="workflow-timeline-fill-frame"][data-fill-frame="${DECIDE_HOLE_ID}"][data-fill-on="true"]`,
      ),
    ).toBeExisting();
    expect(
      await digest.$$('[data-testid="workflow-timeline-fill-frame"][data-fill-on="true"]'),
    ).toHaveLength(1);
    // The first gap filled, the run immediately arrives at the second; with one gap still open, the global chip cannot be required to disappear.
    await expect(digest.$('[data-testid="workflow-digest-holes"]')).toHaveText(
      expect.stringContaining("1 处留白待补全"),
    );
    await expect(
      digest.$('[data-testid="workflow-timeline-station"][data-station-hole="waiting"]'),
    ).toHaveText(expect.stringContaining("评判"));

    const row = await $(
      '[data-testid^="chat-workflow-notification-row-"][data-hole-state="filled"]',
    );
    await row.waitForDisplayed({ timeout: 60000 });
    expect(await row.getText()).toContain("留白已补全");
  });

  it("DWH-04 侧板：留白节头、等待体，补全后的标题行（它是框的头）与不缩进的补全节；侧栏运行行写「评判 · 等待补全」", async function () {
    this.timeout(120000);
    const digest = await $(RUN_DIGEST);
    await (await digest.$('[data-testid="workflow-timeline-fill-head"]')).click();
    const heading = await $('[data-testid="workflow-run-fill-heading"]');
    await heading.waitForDisplayed({ timeout: 60000 });
    expect(await heading.getText()).toContain("决定分组");
    await expect(
      $(`[data-testid="workflow-run-phase"][data-phase-fill="${DECIDE_HOLE_ID}"]`),
    ).toBeExisting();
    // The title row is this fill's head: with the pointer on it, the side panel draws the same frame (vertical).
    await heading.moveTo();
    await expect(
      $(
        `[data-testid="workflow-run-fill-frame"][data-fill-frame="${DECIDE_HOLE_ID}"][data-fill-on="true"]`,
      ),
    ).toBeExisting();
    // The still-open tail gap shows in the side panel as a dashed lamp + name; the type stays off the UI.
    const tail = await $('[data-testid="workflow-run-phase"][data-phase-hole="waiting"]');
    await expect(tail).toBeExisting();
    expect(await tail.getText()).toContain("评判");
    expect(await tail.getText()).not.toContain("Verdict");
    // Sidebar running row: while the run is parked at the second gap it writes "评判 · 等待补全" (judging - waiting for input), and that lamp on the mini rail is dashed warning color.
    const line = await $('[data-workflow-run-line="true"]');
    await browser.waitUntil(async () => (await line.getText()).includes("等待补全"), {
      timeout: 120000,
      timeoutMsg: "侧栏运行行没有写「等待补全」",
    });
    await expect(line.$('[data-rail-hole="waiting"]')).toBeExisting();
    await expect($('[data-testid="workflow-run-hole-waiting"]')).toBeExisting();
    // The waiting body draws the prompt the main agent received (run state holes[].prompt, from hole-reached).
    await expect($('[data-testid="workflow-run-hole-prompt"]')).toBeExisting();
    await expect($('[data-testid="workflow-run-holes"]')).toBeExisting();
  });
});
