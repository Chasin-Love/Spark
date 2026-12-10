import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import {
  approveV4Permission,
  prepareV4ConversationE2E,
  scrollV4TimelineToTop,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import {
  countUpstreamRequests,
  getLatestUpstreamToolResultByToolCallId,
} from "#e2e/helpers/conversation-session-network";
import { isOutsideClosedHistory, openClosedHistoryFolds } from "#e2e/helpers/v4-history-folds";
import {
  beginConversationTelemetryCapture,
  readAllEventReportRequests,
  type ConversationTelemetryCaptureHandle,
  type ConversationTelemetryReport,
} from "#e2e/helpers/conversation-telemetry-parity-capture";

// Amending a running workflow (docs/dynamic-workflow/launch.md, "The `AmendWorkflow` tool", "Amending this
// session's runs」、docs/dynamic-workflow/presentation.md「The tool row」「The run card」、
// docs/dynamic-workflow/concurrency.md, "Retuning a live run") through three desktop chains:
// changing only concurrency = takes effect in place, no new run; changing the script = a new run replaces the old, the old card keeping its completed work;
// what each of the two calls tells the model.
//
// case-local replay decides only model calls and subagent replies; real Skill, compile, approval, run, gap notification, in-place concurrency tuning,
// amend and replace all go through the product chain. The run stays running on a gap (engine alive, no timer needed),
// and the run id in the gap notification happens to backfill AmendWorkflow's run_id from the replay's `{{latestWorkflowRunId}}`.
const RUN_DIGEST = '[data-workflow-run-digest="true"]';
const digestOf = (runId: string) => $(`${RUN_DIGEST}[data-workflow-run-id="${runId}"]`);

async function readDigestRunIds(): Promise<string[]> {
  return browser.execute((selector) => {
    const ids = Array.from(document.querySelectorAll<HTMLElement>(selector)).map(
      (element) => element.dataset.workflowRunId ?? "",
    );
    return Array.from(new Set(ids.filter(Boolean)));
  }, RUN_DIGEST);
}

// The timeline is virtualized: after a few rounds, the starting round (the old run's card hangs under it) unmounts from the DOM.
// To read the old card, confirm it is present first; if absent, scroll to the top to mount that round back.
async function revealDigest(runId: string) {
  if (!(await digestOf(runId).isExisting())) await scrollV4TimelineToTop();
  await digestOf(runId).waitForExist({ timeout: 30000 });
  await digestOf(runId).scrollIntoView({ block: "center" });
  return digestOf(runId);
}

// A finished round's tool rows live in the "processed" collapse (collapsed by default), while a still-running round is drawn directly on the timeline. When reading a tool row,
// handle both states: if the row is not in the DOM, expand all collapsed folds until it appears, then wait for it visible.
async function revealToolRow(selector: string) {
  const row = $(selector);
  await withTimelineEvidence(() =>
    browser.waitUntil(
      async () => {
        if (await isOutsideClosedHistory(selector)) return true;
        await openClosedHistoryFolds();
        return false;
      },
      { timeout: 30000, timeoutMsg: `工具行没有出现：${selector}` },
    ),
  );
  await row.waitForDisplayed({ timeout: 30000 });
  return row;
}

// On failure, carry the last few timeline rows' testids and text in the error message: the container has no screenshot, so this is how to tell what the rows rendered as.
async function describeTimelineTail(): Promise<string> {
  return browser.execute(() => {
    const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-row-id]")).slice(-8);
    return rows
      .map((row) => {
        const ids = Array.from(row.querySelectorAll<HTMLElement>("[data-testid]"))
          .map((element) => element.dataset.testid)
          .slice(0, 12)
          .join(",");
        return `#${row.dataset.rowId} [${ids}] ${row.innerText.replace(/\s+/gu, " ").slice(0, 200)}`;
      })
      .join("\n")
      .concat(
        "\n--- run cards ---\n",
        Array.from(document.querySelectorAll<HTMLElement>('[data-workflow-run-digest="true"]'))
          .map(
            (card) =>
              `${card.dataset.workflowRunId} ${card.dataset.workflowRunStatus} ${card.getAttribute("aria-label")}`,
          )
          .join("\n"),
      );
  });
}

async function withTimelineEvidence<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    throw new Error(`${String(error)}\n--- timeline tail ---\n${await describeTimelineTail()}`, {
      cause: error,
    });
  }
}

// "No confirmation dialog pops up" is a negative over a period of time: install the observer before sending, record if the permission dialog appears for even one frame,
// never sampling with a fixed wait.
async function watchPermissionDialog() {
  await browser.execute(() => {
    const probe = window as Window & { __dwaPermissionSeen?: boolean };
    probe.__dwaPermissionSeen = false;
    const seen = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"]')).some((element) => {
        const label = (element.getAttribute("aria-label") ?? "").trim();
        return label === "Permission required" || label === "需要权限";
      });
    const observer = new MutationObserver(() => {
      if (seen()) {
        probe.__dwaPermissionSeen = true;
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
  });
}

async function permissionDialogSeen(): Promise<boolean> {
  return browser.execute(
    () => (window as Window & { __dwaPermissionSeen?: boolean }).__dwaPermissionSeen === true,
  );
}

// workflow_run_result (docs/monitoring/business-monitoring.md, "Workflow run result"): only the
// /event/report increment after this spec started capturing, taken by run id.
let telemetry: ConversationTelemetryCaptureHandle | undefined;
let reportBaseline = 0;

async function reportsSinceBaseline(): Promise<ConversationTelemetryReport[]> {
  if (!telemetry) throw new Error("埋点抓取未启动");
  return (await readAllEventReportRequests(telemetry)).slice(reportBaseline);
}

function detailOf(report: ConversationTelemetryReport): Record<string, string> {
  return (report.event_extra_detail ?? {}) as Record<string, string>;
}

async function runResultsOf(runId: string): Promise<ConversationTelemetryReport[]> {
  return (await reportsSinceBaseline()).filter(
    (r) => r.element_name === "workflow_run_result" && detailOf(r).workflow_run_id === runId,
  );
}

async function waitForRunResult(runId: string): Promise<ConversationTelemetryReport> {
  let results: ConversationTelemetryReport[] = [];
  await browser.waitUntil(
    async () => {
      results = await runResultsOf(runId);
      return results.length > 0;
    },
    { timeout: 30000, timeoutMsg: `run ${runId} 没有上报 workflow_run_result` },
  );
  return results[0]!;
}

describe("动态工作流 · 修订在跑的 run", () => {
  let firstRunId = "";
  let amendedRunId = "";
  // The send_btn.message_id of the round that started the run: both settlements' workflow_run_result hang under it.
  let launchMessageId = "";

  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWA-01 只改并发：不弹窗、不起新 run，卡不变，工具行是设置行，侧板芯片读出新界", async function () {
    this.timeout(300000);
    telemetry = await beginConversationTelemetryCapture();
    reportBaseline = (await readAllEventReportRequests(telemetry)).length;
    await sendV4Prompt("E2E_DWA_START 用工作流先整理条目，再等我决定下一步。");
    await approveV4Permission();
    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwa_create"))?.isError === false,
      { timeout: 60_000, timeoutMsg: "CreateWorkflow 未执行成功" },
    );
    const firstDigest = await $(RUN_DIGEST);
    await firstDigest.waitForDisplayed({ timeout: 120000 });
    firstRunId = (await firstDigest.getAttribute("data-workflow-run-id")) ?? "";
    expect(firstRunId).not.toBe("");
    const launchSend = (await reportsSinceBaseline()).find((r) => r.element_name === "send_btn");
    launchMessageId = String(launchSend?.message_id ?? "");
    expect(launchMessageId).not.toBe("");

    // The subagent finishes one step first (completed work), the run then parks on a gap, and the round woken by the gap notification ends.
    await browser.waitUntil(
      async () =>
        (await digestOf(firstRunId)
          .$('[data-testid="workflow-agent-pill"][data-agent-status="done"]')
          .isExisting()) &&
        (await digestOf(firstRunId)
          .$('[data-testid="workflow-timeline-station"][data-station-hole="waiting"]')
          .isExisting()),
      { timeout: 120000, timeoutMsg: "run 没有做完第一步并停在留白上" },
    );
    await waitForV4AssistantMessageContaining("E2E_DWA_WAITING", 120000);
    await waitForV4Pane((pane) => !pane.canStop, "留白通知回复未结束", 60000);
    expect(await digestOf(firstRunId).getAttribute("data-workflow-run-status")).toBe("running");

    await watchPermissionDialog();
    await sendV4Prompt("E2E_DWA_RETUNE 把这个工作流的最大并发改成 2。");
    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwa_retune"))?.isError === false,
      { timeout: 60_000, timeoutMsg: "只改并发的 AmendWorkflow 未执行成功" },
    );
    await waitForV4AssistantMessageContaining("E2E_DWA_RETUNED", 120000);
    await waitForV4Pane((pane) => !pane.canStop, "调并发那一轮未结束", 60000);
    // In-place concurrency tuning pops no dialog (launch.md, "No window, for any owner").
    expect(await permissionDialogSeen()).toBe(false);

    // The tool row is the settings row the GUI left: "已调整设置 · 最多 2 个同时运行" (settings adjusted - at most 2 running at once), naming the same run.
    const retuneRow = await revealToolRow(
      `[data-testid="workflow-retune-row"][data-workflow-retune-run-id="${firstRunId}"]`,
    );
    // A just-expanded collapse is still animating and innerText may be temporarily empty: read textContent and wait for it to fill in.
    await browser.waitUntil(
      async () => {
        const text = String(await retuneRow.getProperty("textContent"));
        return text.includes("已调整设置") && text.includes("最多 2 个同时运行");
      },
      { timeout: 15000, timeoutMsg: "设置行没有写「已调整设置 · 最多 2 个同时运行」" },
    );
    // No new run: no "工作流已调整" (workflow adjusted) summary row and no second card; the original card is still running, not replaced.
    await expect(
      $('[data-testid="workflow-tool-summary"][data-tool-call-id="toolu_dwa_retune"]'),
    ).not.toBeExisting();
    expect((await readDigestRunIds()).every((runId) => runId === firstRunId)).toBe(true);
    const digest = await revealDigest(firstRunId);
    expect(await digest.getAttribute("data-workflow-run-status")).toBe("running");
    expect(await digest.getAttribute("aria-label")).not.toBe("工作流已被替代");

    // What the user sees is the chip reading its boundary back out (presentation.md, last paragraph of "The settings popover").
    await digest.$('[data-testid="workflow-card-open-details"]').click();
    const chip = await $('[data-testid="workflow-run-concurrency"]');
    await browser.waitUntil(
      async () => (await chip.isExisting()) && /^最大并发数 2\b/u.test(await chip.getText()),
      { timeout: 30000, timeoutMsg: "run 侧板没有出现「最大并发数 2」芯片" },
    );
  });

  it("DWA-02 改脚本：本会话的 run 不弹窗；旧卡变「工作流已被替代」并留着已完成的一步，新卡跑到完成", async function () {
    this.timeout(300000);
    await watchPermissionDialog();
    await sendV4Prompt("E2E_DWA_AMEND 不用等了，改成整理完直接收尾。");
    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwa_amend"))?.isError === false,
      { timeout: 60_000, timeoutMsg: "改脚本的 AmendWorkflow 未执行成功" },
    );
    // Started by this session, not stopped by the user, no run brought in by a new provider: the amend starts directly (rule.session.workflowOwner).
    expect(await permissionDialogSeen()).toBe(false);

    // The amend row links to the new run: the "工作流已调整" (workflow adjusted) summary, with the new run's card hanging under this round.
    const summary = await revealToolRow(
      '[data-testid="workflow-tool-summary"][data-tool-call-id="toolu_dwa_amend"]',
    );
    await browser.waitUntil(
      async () => String(await summary.getProperty("textContent")).includes("工作流已调整"),
      { timeout: 15000, timeoutMsg: "修订行没有写「工作流已调整」" },
    );
    amendedRunId = (await summary.getAttribute("data-workflow-run-id")) ?? "";
    expect(amendedRunId).not.toBe("");
    expect(amendedRunId).not.toBe(firstRunId);
    await browser.waitUntil(
      async () =>
        (await digestOf(amendedRunId).isExisting()) &&
        (await digestOf(amendedRunId).getAttribute("data-workflow-run-status")) === "completed",
      { timeout: 120000, timeoutMsg: "修订后的新 run 没有跑到 completed" },
    );

    // The old card stays in place: replaced (stopped, kind word "工作流已被替代" - workflow replaced), with no Resume / Stop / Configure,
    // and the step it finished still drawn on the card.
    const oldDigest = await withTimelineEvidence(() => revealDigest(firstRunId));
    await withTimelineEvidence(() =>
      browser.waitUntil(
        async () =>
          (await oldDigest.isExisting()) &&
          (await oldDigest.getAttribute("aria-label")) === "工作流已被替代",
        { timeout: 60000, timeoutMsg: "旧 run 卡没有变成「工作流已被替代」" },
      ),
    );
    expect(await oldDigest.getAttribute("data-workflow-run-status")).toBe("stopped");
    await expect(oldDigest.$('[data-testid="workflow-digest-resume"]')).not.toBeExisting();
    await expect(oldDigest.$('[data-testid="workflow-digest-cancel"]')).not.toBeExisting();
    await expect(oldDigest.$('[data-testid="workflow-digest-configure"]')).not.toBeExisting();
    await expect(
      oldDigest.$('[data-testid="workflow-agent-pill"][data-agent-status="done"]'),
    ).toBeExisting();

    // The old run's finished step is imported as cache: the same sentence from the same-named subagent sends no second model request.
    expect(await countUpstreamRequests({ lastUserMessageIncludes: ["E2E_DWA_PREP"] })).toBe(1);

    // Telemetry: the old run records "被替代" (replaced), the new run records completion; both hang under the starting round (the amend reuses its predecessor's launch anchor).
    const superseded = await waitForRunResult(firstRunId);
    expect(superseded).toMatchObject({ talk_id: expect.any(String), message_id: launchMessageId });
    expect(detailOf(superseded)).toEqual({
      workflow_run_id: firstRunId,
      status: "stopped",
      stop_reason: "superseded",
      actor_count: "1",
    });
    const completed = await waitForRunResult(amendedRunId);
    expect(completed.message_id).toBe(launchMessageId);
    expect(completed.talk_id).toBe(superseded.talk_id);
    expect(detailOf(completed)).toMatchObject({
      workflow_run_id: amendedRunId,
      status: "completed",
      stop_reason: "",
    });
    expect(detailOf(completed).actor_count).toMatch(/^\d+$/u);
  });

  it("DWA-03 模型被告知：就地调并发只点名一个 run；修订点名被替代的旧 run 与新 run，旧 run 不再单独通知", async function () {
    this.timeout(180000);
    // The round woken by the new run's completion notification ends; any terminal notification from the old run should have arrived long before.
    await waitForV4AssistantMessageContaining("E2E_DWA_DONE", 120000);
    await waitForV4Pane((pane) => !pane.canStop, "完成通知回复未结束", 60000);

    // The in-place concurrency reply is the only fact on this route that crosses v4, its wording pinned verbatim (launch.md, "What comes back").
    const retune = await getLatestUpstreamToolResultByToolCallId("toolu_dwa_retune");
    expect(retune?.content).toContain(
      `Applied to the running run ${firstRunId}; at most 2 subagents run at once. Run ${firstRunId} keeps running under it: nothing was stopped and no new run was started.`,
    );

    // The amend's reply names both ends: the old run stopped and replaced, its completed work imported as cache, the amended script started as a new run.
    const amend = await getLatestUpstreamToolResultByToolCallId("toolu_dwa_amend");
    expect(amend?.isError).toBe(false);
    expect(amend?.content).toContain(`Run ${firstRunId} was still running`);
    expect(amend?.content).toContain("stopped and superseded");
    expect(amend?.content).toContain(
      `The revised script started in the background as run ${amendedRunId}`,
    );
    expect(amend?.content).toContain("It will not send a notification of its own.");

    // The new run's completion notification is delivered; the old run's terminal notification is not (the amend reply is the model's account of that stop).
    expect(
      await countUpstreamRequests({
        lastUserMessageIncludes: [
          "<task-notification>",
          amendedRunId,
          "<status>completed</status>",
        ],
      }),
    ).toBeGreaterThan(0);
    expect(
      await countUpstreamRequests({
        lastUserMessageIncludes: ["<task-notification>", `<task-id>${firstRunId}</task-id>`],
      }),
    ).toBe(0);

    // Each run settles only once, and the result is reported only once (still no duplicate after the completion-notification round finishes).
    expect((await runResultsOf(firstRunId)).length).toBe(1);
    expect((await runResultsOf(amendedRunId)).length).toBe(1);
  });
});
