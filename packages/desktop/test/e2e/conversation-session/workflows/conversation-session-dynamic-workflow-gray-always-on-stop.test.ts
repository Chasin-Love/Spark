import { TID_CHAT_WORKFLOW_RUN_DIGEST } from "@spark/shared";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import {
  approveV4Permission,
  getV4ComposerBackgroundWorkCounts,
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import {
  getLatestUpstreamToolResultByToolCallId,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import {
  beginConversationTelemetryCapture,
  readAllEventReportRequests,
  type ConversationTelemetryCaptureHandle,
  type ConversationTelemetryReport,
} from "#e2e/helpers/conversation-telemetry-parity-capture";

// The user stops a running run from the GUI (docs/dynamic-workflow/presentation.md, "The run card", "The run pane",
// 「The sidebar run line」、docs/dynamic-workflow/transcript-and-notifications.md「The notification row」
// "What the model reads"): card, side panel and sidebar running row all land on "已停止 · 你停止的" (stopped - stopped by you), and the main agent receives
// a stop-reason=user notification; the conversation can continue.
//
// case-local replay decides only the main model's choices; real Skill, workflow compile, approval, run engine, stopping and notification go through the product chain.
// The script has zero agents and stays running on `world.run("node", ["-e", "setTimeout(...)"])` (no setTimeout in the sandbox,
// but the child process has it), the wait far longer than this case. Do not use the `sleep` command: Windows lacks it, and the run would error directly with spawn ENOENT.
const RUN_DIGEST = `[data-testid^="${TID_CHAT_WORKFLOW_RUN_DIGEST}"]`;
const RUN_NAME = "E2E 停止工作流";

let runId = "";
// workflow_run_result (docs/monitoring/business-monitoring.md, "Workflow run 结果" - Workflow run result): only the increment after this spec started capturing.
let telemetry: ConversationTelemetryCaptureHandle | undefined;
let reportBaseline = 0;

describe("动态工作流 · 停止在跑的 run", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWX-01 从 run 卡停止：卡、侧板、侧栏运行行都落到「已停止 · 你停止的」，没有一处还显示运行中", async function () {
    this.timeout(240000);
    telemetry = await beginConversationTelemetryCapture();
    reportBaseline = (await readAllEventReportRequests(telemetry)).length;
    await sendV4Prompt("E2E_DWX_START 使用工作流跑一个长时间等待的任务。");
    await approveV4Permission();
    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwx_create"))?.isError === false,
      { timeout: 60_000, timeoutMsg: "CreateWorkflow 未执行成功" },
    );
    // The launch round wraps up first, so the stop notification wakes its own round instead of being merged into the launch round.
    await waitForV4AssistantMessageContaining("E2E_DWX_STARTED", 60000);
    await waitForV4Pane((pane) => !pane.canStop, "启动轮没有结束", 30000);

    // Read from the DOM fresh every time: the card remounts when a tool row swaps from streaming to finalized, and cached element references go stale.
    let digests: DigestSnapshot[] = [];
    try {
      await browser.waitUntil(
        async () => {
          digests = await readDigests();
          return digests.some((item) => item.status === "running");
        },
        { timeout: 60000 },
      );
    } catch {
      throw new Error(`run 卡没有进入 running; digests=${JSON.stringify(digests)}`);
    }
    runId = digests.find((item) => item.status === "running")?.runId ?? "";
    expect(runId).not.toBe("");
    const digest = await $(`${RUN_DIGEST}[data-workflow-run-id="${runId}"]`);
    await expect(digest.$('[data-testid="workflow-card-kind"]')).toHaveText(
      expect.stringContaining("工作流运行中"),
    );

    // Before stopping, all three places say "运行中" (running): the sidebar running row, the composer badge, the side panel.
    const runLine = `[data-workflow-run-line][data-run-id="${runId}"]`;
    await browser.waitUntil(
      async () => (await $(runLine).getAttribute("data-run-status")) === "running",
      { timeout: 60000, timeoutMsg: "侧栏没有长出 running 的运行行" },
    );
    // The running row writes the current stage name ("The sidebar run line"). The stage marker may arrive a frame later than run-started, so wait for it;
    // do not assert it here: finish the stop chain first and judge at the end of the case, so a copy issue cannot block the stop evidence.
    let runLineText = "";
    let cardStationText = "";
    await browser
      .waitUntil(
        async () => {
          runLineText = await $(runLine).getText();
          return runLineText.includes("等待");
        },
        { timeout: 20000 },
      )
      .catch(() => undefined);
    cardStationText = await browser.execute(
      (selector) =>
        Array.from(document.querySelectorAll(selector))
          .map((station) => station.textContent ?? "")
          .join(" | "),
      `${RUN_DIGEST}[data-workflow-run-id="${runId}"] [data-testid="workflow-timeline-station"]`,
    );
    await browser.waitUntil(
      async () => (await getV4ComposerBackgroundWorkCounts())?.workflowCount === 1,
      { timeout: 30000, timeoutMsg: "composer 徽标没有计入在跑的工作流" },
    );
    await digest.$('[data-testid="workflow-card-open-details"]').click();
    const paneCancel = await $('[data-testid="workflow-run-cancel"]');
    await paneCancel.waitForDisplayed({ timeout: 30000 });
    await browser.waitUntil(async () => paneCancel.isEnabled(), {
      timeout: 30000,
      timeoutMsg: "侧板的「停止运行」在 running 时不可用",
    });
    await expect($('[data-testid="workflow-run-status"]')).toHaveText("运行中");

    // After the press the button disables and its name switches to "正在停止…" (stopping...), until the state change remounts it (no confirmation window). This is transient:
    // the projection may swap the state quickly, so hook the observer before clicking to record it, never racing to read the DOM.
    await browser.execute(() => {
      const probe = window as Window & { __dwxStoppingSeen?: boolean };
      probe.__dwxStoppingSeen = false;
      const seen = () =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>('[data-testid="workflow-digest-cancel"]'),
        ).some((button) => button.disabled && button.getAttribute("aria-label") === "正在停止…");
      const observer = new MutationObserver(() => {
        if (seen()) {
          probe.__dwxStoppingSeen = true;
          observer.disconnect();
        }
      });
      observer.observe(document.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ["disabled", "aria-label"],
      });
    });
    const cardCancel = await digest.$('[data-testid="workflow-digest-cancel"]');
    await expect(cardCancel).toHaveAttribute("aria-label", "停止运行");
    await cardCancel.click();

    // Card: the kind word switches to "工作流已停止" (workflow stopped), Stop exits, and a stopped run is resumable, so Resume enters.
    try {
      await browser.waitUntil(
        async () => {
          digests = await readDigests();
          return digests.some((item) => item.runId === runId && item.status === "stopped");
        },
        { timeout: 60000 },
      );
    } catch {
      throw new Error(`run 卡没有落到 stopped; digests=${JSON.stringify(digests)}`);
    }
    expect(
      await browser.execute(
        () => (window as Window & { __dwxStoppingSeen?: boolean }).__dwxStoppingSeen,
      ),
    ).toBe(true);
    await expect(digest.$('[data-testid="workflow-card-kind"]')).toHaveText(
      expect.stringContaining("工作流已停止"),
    );
    await expect(digest.$('[data-testid="workflow-digest-cancel"]')).not.toBeExisting();
    await expect(digest.$('[data-testid="workflow-digest-resume"]')).toBeDisplayed();

    // Side panel: the status row "已停止 · 你停止的" (stopped - stopped by you), Stop still present but disabled, Resume appears, the result panel reading "实例已停止 · 你停止的" (instance stopped - stopped by you).
    await expect($('[data-testid="workflow-run-status"]')).toHaveText("已停止");
    await expect($('[data-testid="workflow-run-status-reason"]')).toHaveText(
      expect.stringContaining("你停止的"),
    );
    await expect($('[data-testid="workflow-run-cancel"]')).toBeDisabled();
    await expect($('[data-testid="workflow-run-resume"]')).toBeDisplayed();
    const errorPanel = await $('[data-testid="workflow-run-error"]');
    await errorPanel.waitForDisplayed({ timeout: 30000 });
    expect(await errorPanel.getText()).toContain("实例已停止");
    await expect($('[data-testid="workflow-run-stop-reason"]')).toHaveText(
      expect.stringContaining("你停止的"),
    );

    // Sidebar: with the session open, the run ending before the reader's eyes is acknowledged right then, the running row folds; nowhere still has a running row.
    await browser.waitUntil(async () => !(await $(runLine).isExisting()), {
      timeout: 30000,
      timeoutMsg: "当前会话里停下的 run 的运行行没有折叠",
    });
    await expect($('[data-workflow-run-line][data-run-status="running"]')).not.toBeExisting();
    // The composer badge no longer counts this workflow.
    await browser.waitUntil(
      async () => ((await getV4ComposerBackgroundWorkCounts())?.workflowCount ?? 0) === 0,
      { timeout: 30000, timeoutMsg: "composer 徽标仍在计入已停止的工作流" },
    );
    expect({ runLineText, cardStationText }).toEqual({
      runLineText: expect.stringContaining("等待"),
      cardStationText: expect.stringContaining("等待"),
    });

    // Telemetry: a zero-subagent run also reports a result, user-stopped, hanging under the launch round.
    const reports = await reportsSinceBaseline();
    const launchMessageId = String(
      reports.find((r) => r.element_name === "send_btn")?.message_id ?? "",
    );
    expect(launchMessageId).not.toBe("");
    let results: ConversationTelemetryReport[] = [];
    await browser.waitUntil(
      async () => {
        results = await runResultsOf(runId);
        return results.length > 0;
      },
      { timeout: 30000, timeoutMsg: "停止的 run 没有上报 workflow_run_result" },
    );
    expect(results[0]?.message_id).toBe(launchMessageId);
    expect(detailOf(results[0]!)).toEqual({
      workflow_run_id: runId,
      status: "stopped",
      stop_reason: "user",
      actor_count: "0",
    });
  });

  it("DWX-02 主代理读到 stop-reason=user 的通知；通知行写「工作流已停止 · 你停止的」，对话可以继续", async function () {
    this.timeout(180000);
    // The terminal notification the model reads: status=stopped, stop-reason=user, the summary sentence and the "用户有意停止" (user stopped intentionally) delivery guidance.
    await waitForUpstreamRequest(
      {
        lastUserMessageIncludes: [
          "<task-notification>",
          "<status>stopped</status>",
          "<stop-reason>user</stop-reason>",
          `<description>${RUN_NAME}</description>`,
          // Quotes in the summary sentence are XML-escaped to &quot;, matched only at the sentence tail.
          "was stopped by the user.</summary>",
          "The user stopped this workflow on purpose.",
        ],
      },
      "主代理没有收到 stop-reason=user 的停止通知",
      60000,
    );
    await waitForV4AssistantMessageContaining("E2E_DWX_NOTIFIED", 60000);

    // Notification row: the workflow-icon tool row, the kind word carrying the reason word, the main text being the run name.
    const row = await $(
      `//*[starts-with(@data-testid, "chat-workflow-notification-row-")][contains(., "工作流已停止 · 你停止的")]`,
    );
    await row.waitForDisplayed({ timeout: 30000 });
    expect(await row.getText()).toContain(RUN_NAME);

    // The conversation continues: the next prompt gets a normal reply, and the stopped run stays stopped (the main agent did not resume it on its own).
    await waitForV4Pane((pane) => !pane.canStop, "停止通知的回复轮没有结束", 30000);
    await sendV4Prompt("E2E_DWX_AFTER 好的，接下来做别的。");
    await waitForV4AssistantMessageContaining("E2E_DWX_AFTER_OK", 60000);
    await expect($(`${RUN_DIGEST}[data-workflow-run-id="${runId}"]`)).toHaveAttribute(
      "data-workflow-run-status",
      "stopped",
    );
    // After the stop notification and the follow-up conversation both finish, this run still has exactly one result.
    expect((await runResultsOf(runId)).length).toBe(1);
  });
});

async function reportsSinceBaseline(): Promise<ConversationTelemetryReport[]> {
  if (!telemetry) throw new Error("埋点抓取未启动");
  return (await readAllEventReportRequests(telemetry)).slice(reportBaseline);
}

function detailOf(report: ConversationTelemetryReport): Record<string, string> {
  return (report.event_extra_detail ?? {}) as Record<string, string>;
}

async function runResultsOf(id: string): Promise<ConversationTelemetryReport[]> {
  return (await reportsSinceBaseline()).filter(
    (r) => r.element_name === "workflow_run_result" && detailOf(r).workflow_run_id === id,
  );
}

interface DigestSnapshot {
  runId: string | null;
  status: string | null;
  kind: string | null;
}

/** Read every run card's run id, status and kind word in the current DOM; report them together with the snapshot on failure. */
function readDigests(): Promise<DigestSnapshot[]> {
  return browser.execute((selector) => {
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).map((card) => ({
      runId: card.getAttribute("data-workflow-run-id"),
      status: card.getAttribute("data-workflow-run-status"),
      kind: card.querySelector('[data-testid="workflow-card-kind"]')?.textContent ?? null,
    }));
  }, RUN_DIGEST);
}
