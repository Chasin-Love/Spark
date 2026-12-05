import { openStatusCapsule } from "#e2e/helpers/status-capsule";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  countUpstreamRequests,
  getLatestUpstreamToolResultByToolCallId,
  waitForUpstreamRequest,
  type UpstreamRequestQuery,
} from "#e2e/helpers/conversation-session-network";
import { reloadElectronSessionSafely } from "#e2e/helpers/e2e-electron-reload";
import { DEFAULT_WORKSPACE, clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import {
  approveV4Permission,
  getV4ComposerBackgroundWorkCounts,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  scrollV4TimelineToTop,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";
import { isOutsideClosedHistory, openClosedHistoryFolds } from "#e2e/helpers/v4-history-folds";

// Resuming a stopped run (docs/dynamic-workflow/presentation.md, "The run card", "The run pane",
// docs/dynamic-workflow/transcript-and-notifications.md「Reminding an idle main agent」「The time figure」、
// docs/dynamic-workflow/launch.md「The `FillWorkflowHole` tool」、
// apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md「Resume by replay」「Cancel and resume」）
// in three desktop chains:
// - Resume from the run card after a user stop: finished asks and world.run are answered from the journal, unfinished asks re-execute;
// - A run cut by a full restart resumes from the side panel: same run id, exactly one terminal notification;
// - The main agent resumes with ResumeWorkflowRun: while stopped, gap-filling is refused and pointed at resume; after resume the gap asks again, and the run finishes once filled.
//
// case-local replay decides only the main model's and subagents' answers; stop, shutdown wrap-up, replay, gaps and notifications all go through the product chain.
// Timing advances through controlled replay (subagents) and the release file (world.run), not timed waits.
const COUNT_FILE = join(DEFAULT_WORKSPACE, ".e2e-dwu-a-count");
const RELEASE_FILE = join(DEFAULT_WORKSPACE, ".e2e-dwu-b-release");
const HELD_RETRY_FIXTURE = "dwu-a-agent-held-retry";
const SUBAGENT_LINE = "You are a subagent inside a dynamic workflow run";
const DIGEST = '[data-workflow-run-digest="true"]';
const NOTIFICATION_ROW = '[data-testid^="chat-workflow-notification-row-"]';
const COMPLETION_CARD = '[data-workflow-completion-card="true"]';
// A gap id is keyed by name (apps/spark-cli/packages/dynamic-workflow/docs/analysis.md, "Sites"): "决定分组" (decide grouping) -> this id.
const HOLE_ID = "hole#21b40fca";
const RESUMED_BY_AGENT_NAME = "E2E 恢复工作流丙";

let resumedByAgentRunId = "";

interface DigestSnapshot {
  runId: string | null;
  status: string | null;
  kind: string;
  stations: { status: string | null; text: string }[];
  pills: { status: string | null; text: string }[];
}

function digestFor(runId: string) {
  return `${DIGEST}[data-workflow-run-id="${runId}"]`;
}

const subagentAsk = (marker: string): UpstreamRequestQuery => ({
  includes: [SUBAGENT_LINE],
  lastUserMessageIncludes: [marker],
});

/** A notification of a given run as the model read it. With `status` omitted, all terminal notifications of this run are counted. */
const terminalNotice = (runId: string, status?: string): UpstreamRequestQuery => ({
  lastUserMessageIncludes: [
    "<task-notification>",
    `<task-id>${runId}</task-id>`,
    ...(status === undefined ? [] : [`<status>${status}</status>`]),
  ],
});

/** A run can have several cards (one from the launch round, one from the ResumeWorkflowRun round): read them all out. */
function readDigests(runId: string): Promise<DigestSnapshot[]> {
  return browser.execute((selector) => {
    const text = (element: Element | null) =>
      (element?.textContent ?? "").replace(/\s+/g, " ").trim();
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).map((root) => ({
      runId: root.dataset.workflowRunId ?? null,
      status: root.dataset.workflowRunStatus ?? null,
      kind: text(root.querySelector('[data-testid="workflow-card-kind"]')),
      stations: Array.from(
        root.querySelectorAll<HTMLElement>('[data-testid="workflow-timeline-station"]'),
      ).map((station) => ({ status: station.dataset.stationStatus ?? null, text: text(station) })),
      pills: Array.from(
        root.querySelectorAll<HTMLElement>('[data-testid="workflow-agent-pill"]'),
      ).map((pill) => ({ status: pill.dataset.agentStatus ?? null, text: text(pill) })),
    }));
  }, digestFor(runId));
}

/** Wait until all of this run's cards satisfy the condition; when only waiting on state, judge by the `status` field and return the first. */
async function waitForDigest(
  runId: string,
  accept: (snapshot: DigestSnapshot) => boolean,
  timeoutMsg: string,
  timeout = 120_000,
): Promise<DigestSnapshot> {
  let latest: DigestSnapshot[] = [];
  try {
    await browser.waitUntil(
      async () => {
        latest = await readDigests(runId);
        return latest.length > 0 && latest.every(accept);
      },
      { timeout },
    );
  } catch {
    throw new Error(`${timeoutMsg}；最后一次读到 ${JSON.stringify(latest)}`);
  }
  return latest[0]!;
}

async function waitForOnlyRunId(): Promise<string> {
  let runId: string | null = null;
  await browser.waitUntil(
    async () => {
      runId = await browser.execute((selector) => {
        const cards = document.querySelectorAll<HTMLElement>(selector);
        return cards.length === 1 ? (cards[0]!.dataset.workflowRunId ?? null) : null;
      }, DIGEST);
      return Boolean(runId);
    },
    { timeout: 120_000, timeoutMsg: "会话里没有长出唯一一张带 run id 的 run 卡" },
  );
  return runId!;
}

async function launchWorkflow(tag: "A" | "B" | "C", prompt: string, readyMarker: string) {
  await sendV4Prompt(`E2E_DWU_${tag}_START ${prompt}`);
  await approveV4Permission();
  const toolCallId = `toolu_dwu_${tag.toLowerCase()}_create`;
  await browser.waitUntil(
    async () => (await getLatestUpstreamToolResultByToolCallId(toolCallId))?.isError === false,
    { timeout: 60_000, timeoutMsg: `${tag}: CreateWorkflow 未执行成功` },
  );
  await waitForV4AssistantMessageContaining(readyMarker, 60_000);
  await waitForV4Pane((pane) => !pane.canStop, `${tag}: 启动轮没有结束`, 60_000);
  const sessionId = (await getV4PaneSnapshot()).sessionId;
  if (!sessionId || sessionId === "draft") throw new Error(`${tag}: 没有真实 sessionId`);
  return { sessionId, runId: await waitForOnlyRunId() };
}

/** Full restart: Electron, Host and CLI all become new processes, so the session can only cold-materialize from persisted data. */
async function relaunchApp(sessionId: string) {
  await reloadElectronSessionSafely(browser);
  await pinE2ELocale("zh-CN");
  if ((await getV4PaneSnapshot()).sessionId !== sessionId) {
    await selectV4TaskById(sessionId, 60_000);
  }
  await waitForV4Pane(
    (snapshot) => snapshot.sessionId === sessionId,
    `没有重新打开会话 ${sessionId}`,
    60_000,
  );
}

/** Stop from the card, wait for it to land on stopped, then wait for the stop notification's round to wrap up: resume does not race this round. */
async function stopFromCard(runId: string, notedMarker: string) {
  await $(digestFor(runId)).$('[data-testid="workflow-digest-cancel"]').click();
  await waitForDigest(runId, (card) => card.status === "stopped", "run 卡没有落到已停止");
  await waitForV4AssistantMessageContaining(notedMarker, 60_000);
  await waitForV4Pane((pane) => !pane.canStop, "停止通知那一轮没有结束", 60_000);
}

/** Count the notification rows of a given kind word (notification rows are short and are not recycled by the virtual list). */
function countNotificationRows(kindLabel: string): Promise<number> {
  return browser.execute(
    (selector, label) =>
      Array.from(document.querySelectorAll(selector)).filter((row) =>
        (row.textContent ?? "").includes(label),
      ).length,
    NOTIFICATION_ROW,
    kindLabel,
  );
}

/** Final values of the completion card's four cells: the numbers flip right after mounting, and only two adjacent equal reads count as settled. */
async function readSettledFigures(): Promise<Record<string, string>> {
  await $(COMPLETION_CARD).waitForDisplayed({ timeout: 60_000 });
  let figures: Record<string, string> = {};
  let previous = "";
  await browser.waitUntil(
    async () => {
      figures = await browser.execute((selector) => {
        const root = document.querySelector(selector);
        const values: Record<string, string> = {};
        for (const key of ["subagents", "phases"]) {
          values[key] =
            root
              ?.querySelector<HTMLElement>(`[data-testid="workflow-completion-figure-${key}"]`)
              ?.getAttribute("data-value") ?? "—";
        }
        return values;
      }, COMPLETION_CARD);
      const current = JSON.stringify(figures);
      const settled = current === previous;
      previous = current;
      return settled;
    },
    { timeout: 30_000, interval: 1_000, timeoutMsg: "完成卡的四格数字没有停下来" },
  );
  return figures;
}

/** The tool row sits in a finished round's "processed" fold: expand all collapsed folds until it appears. */
async function revealToolRow(selector: string) {
  const row = $(selector);
  await browser.waitUntil(
    async () => {
      if (await isOutsideClosedHistory(selector)) return true;
      await openClosedHistoryFolds();
      return false;
    },
    { timeout: 30_000, timeoutMsg: `工具行没有出现：${selector}` },
  );
  return row;
}

// Use the real projection and DOM to prove the summary count differs from the avatar count, and pin the final left-right order.
async function expectActivityAvatarSummary(running: boolean) {
  await browser.waitUntil(
    async () => {
      const snapshot = await browser.execute(() => {
        const capsule = document.querySelector('[data-status-capsule="activity"]');
        return {
          label: capsule?.querySelector("[data-capsule-label]")?.textContent?.trim(),
          count: capsule?.querySelector("[data-status-capsule-secondary]")?.textContent?.trim(),
          faces: Array.from(capsule?.querySelectorAll("[data-subagent-avatar]") ?? []).map(
            (face) => ({
              state: face.getAttribute("data-face-state"),
              result:
                face
                  .querySelector("[data-agent-result-badge]")
                  ?.getAttribute("data-agent-result-badge") ?? null,
            }),
          ),
        };
      });
      return (
        snapshot.label === (running ? "活跃中" : "已完成") &&
        snapshot.count === "1" &&
        snapshot.faces.length === 2 &&
        snapshot.faces[0]?.state === "content" &&
        snapshot.faces[0]?.result === "completed" &&
        snapshot.faces[1]?.state === (running ? "scanning" : "content") &&
        snapshot.faces[1]?.result === (running ? null : "completed")
      );
    },
    {
      timeout: 30_000,
      timeoutMsg: running
        ? "活动胶囊未显示活跃中 1 和完成/运行头像"
        : "活动胶囊未显示已完成 1 和两个完成头像",
    },
  );
}

describe("动态工作流 · 恢复停下的 run", () => {
  before(async () => {
    await Promise.all([rm(COUNT_FILE, { force: true }), rm(RELEASE_FILE, { force: true })]);
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await Promise.all([rm(COUNT_FILE, { force: true }), rm(RELEASE_FILE, { force: true })]);
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWU-01 用户停止后从 run 卡恢复：做完的步骤来自缓存，未完成的 ask 重新执行，同一个 run 跑完，只有一条完成通知", async function () {
    this.timeout(360_000);
    const { runId } = await launchWorkflow(
      "A",
      "使用工作流：记录员写记录，再由核对员核对。",
      "E2E_DWU_A_STARTED",
    );
    // The checker's request hangs on the latch once sent: stopping now leaves only the recorder and that world.run finished.
    await waitForUpstreamRequest(
      subagentAsk("E2E_DWU_A_HELD_TASK"),
      "核对员的请求没有发出",
      120_000,
    );
    await waitForDigest(
      runId,
      (card) => card.status === "running" && card.stations[1]?.status === "running",
      "run 没有停在「核对」站上",
    );

    await expectActivityAvatarSummary(true);
    await browser.saveScreenshot(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "activity-mixed-avatar-order.png"),
    );

    await stopFromCard(runId, "E2E_DWU_A_STOP_NOTED");
    const digest = $(digestFor(runId));
    await expect(digest.$('[data-testid="workflow-digest-resume"]')).toBeDisplayed();
    expect(await countUpstreamRequests(terminalNotice(runId, "stopped"))).toBe(1);
    expect(await countUpstreamRequests(terminalNotice(runId, "completed"))).toBe(0);

    // The resume is the same run: the card returns to running in place, Resume exits and Stop returns, the composer badge counts it again,
    // and no second card grows (a GUI Resume produces no ResumeWorkflowRun tool row, see launch.md's entry table).
    await digest.$('[data-testid="workflow-digest-resume"]').click();
    const resumed = await waitForDigest(
      runId,
      (card) => card.status === "running" && card.stations[1]?.status === "running",
      "恢复后 run 卡没有回到运行中",
    );
    expect(resumed.kind).toContain("工作流运行中");
    await expect($$(DIGEST)).toBeElementsArrayOfSize(1);
    await expect(digest.$('[data-testid="workflow-digest-resume"]')).not.toBeExisting();
    await expect(digest.$('[data-testid="workflow-digest-cancel"]')).toBeDisplayed();
    await browser.waitUntil(
      async () => (await getV4ComposerBackgroundWorkCounts())?.workflowCount === 1,
      { timeout: 30_000, timeoutMsg: "composer 徽标没有重新计入恢复的工作流" },
    );

    // The unfinished ask sends its request a second time (hanging on the second latch); the finished ask sends nothing again.
    await browser.waitUntil(
      async () => (await countUpstreamRequests(subagentAsk("E2E_DWU_A_HELD_TASK"))) === 2,
      { timeout: 60_000, timeoutMsg: "恢复后未完成的 ask 没有重新执行" },
    );
    expect(await countUpstreamRequests(subagentAsk("E2E_DWU_A_DONE_TASK"))).toBe(1);
    await expectActivityAvatarSummary(true);

    // Script steps panel: that world.run's card carries a replayed chip (the command did not run again).
    await digest
      .$('button[data-testid="workflow-agent-pill"][aria-label="打开 记录 处的脚本步骤"]')
      .click();
    await $(
      `[data-testid="workflow-workspace-pane"][data-workflow-run-id="${runId}"] [data-testid="workflow-workspace-replayed"]`,
    ).waitForExist({ timeout: 30_000, timeoutMsg: "world.run 的卡没有 replayed 芯片" });

    await releaseControlledReplay(HELD_RETRY_FIXTURE);
    await waitForDigest(runId, (card) => card.status === "completed", "恢复后 run 没有跑完");
    await waitForV4AssistantMessageContaining("E2E_DWU_A_DONE", 120_000);
    await waitForV4Pane((pane) => !pane.canStop, "完成通知那一轮没有结束", 60_000);

    await expectActivityAvatarSummary(false);
    await browser.saveScreenshot(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "activity-completed-avatars.png"),
    );

    // The command ran only once: the side-effect file has a single line.
    expect((await readFile(COUNT_FILE, "utf8")).trim().split("\n")).toHaveLength(1);
    expect(await countUpstreamRequests(subagentAsk("E2E_DWU_A_DONE_TASK"))).toBe(1);
    expect(await countUpstreamRequests(subagentAsk("E2E_DWU_A_HELD_TASK"))).toBe(2);

    // The result concatenates the first matched cached answer with the re-run answer; the stopped answer never entered the result.
    await waitForUpstreamRequest(
      {
        lastUserMessageIncludes: [
          `<task-id>${runId}</task-id>`,
          "<status>completed</status>",
          "E2E_DWU_A_DONE_ANSWER",
          "E2E_DWU_A_HELD_ANSWER",
        ],
        lastUserMessageExcludes: ["E2E_DWU_A_LOST_ANSWER"],
      },
      "完成通知没有带上两份答案",
      30_000,
    );
    expect(await countUpstreamRequests(terminalNotice(runId, "completed"))).toBe(1);
    expect(await countUpstreamRequests(terminalNotice(runId))).toBe(2);
    expect(await countNotificationRows("工作流已完成")).toBe(1);
    expect(await countNotificationRows("工作流已停止")).toBe(1);
    expect(await readSettledFigures()).toEqual({ subagents: "2", phases: "2" });
  });

  it("DWU-02 完整重启切断的 run 从侧板恢复：同一个 run id，做完的 ask 不重发，跑完后模型只读到一条终态通知", async function () {
    this.timeout(420_000);
    await prepareV4ConversationE2E();
    const { sessionId, runId } = await launchWorkflow(
      "B",
      "使用工作流：先写记录，等待放行后收尾。",
      "E2E_DWU_B_STARTED",
    );
    await waitForDigest(
      runId,
      (card) => card.status === "running" && card.stations[1]?.status === "running",
      "run 没有停在「等待放行」站上",
    );

    await relaunchApp(sessionId);
    await waitForDigest(runId, (card) => card.status === "stopped", "重启后 run 没有显示为已停止");
    await $(digestFor(runId)).$('[data-testid="workflow-card-open-details"]').click();
    const paneResume = $('[data-testid="workflow-run-resume"]');
    await paneResume.waitForDisplayed({ timeout: 60_000 });
    await expect($('[data-testid="workflow-run-status-reason"]')).toHaveText(
      expect.stringContaining("进程已退出"),
    );
    await expect($('[data-testid="workflow-run-status-resumable"]')).toBeDisplayed();

    // Side panel: the status word returns to "运行中" (running), "可恢复" (resumable) and Resume exit, Stop is clickable. The release file is written only now, making the running state assertable.
    await paneResume.click();
    await browser.waitUntil(
      async () => (await $('[data-testid="workflow-run-status"]').getText()) === "运行中",
      { timeout: 60_000, timeoutMsg: "恢复后侧板状态没有回到运行中" },
    );
    await expect($('[data-testid="workflow-run-resume"]')).not.toBeExisting();
    await expect($('[data-testid="workflow-run-status-resumable"]')).not.toBeExisting();
    await expect($('[data-testid="workflow-run-cancel"]')).toBeEnabled();
    // A resume is not a new lineage: same run id, no "改自" (amended from) row in the side panel.
    await expect($('[data-testid="workflow-run-amends"]')).not.toBeExisting();
    const running = await waitForDigest(
      runId,
      (card) =>
        card.status === "running" &&
        card.stations[1]?.status === "running" &&
        card.pills.some((pill) => pill.text.includes("记录员")),
      "恢复后卡没有回到「等待放行」站，或者记录员丢了",
    );
    expect(running.stations[0]?.status).toBe("done");
    await expect($$(DIGEST)).toBeElementsArrayOfSize(1);

    await writeFile(RELEASE_FILE, "go\n");
    await waitForDigest(runId, (card) => card.status === "completed", "放行后 run 没有跑完");
    await waitForV4AssistantMessageContaining("E2E_DWU_B_DONE", 120_000);
    await waitForV4Pane((pane) => !pane.canStop, "完成通知那一轮没有结束", 60_000);

    expect(await countUpstreamRequests(subagentAsk("E2E_DWU_B_DONE_TASK"))).toBe(1);
    expect(await countUpstreamRequests(subagentAsk("E2E_DWU_B_LAST_TASK"))).toBe(1);
    // The stopped(interrupted) notification at shutdown was dropped with the runtime: the model only reads this one post-resume notification.
    expect(await countUpstreamRequests(terminalNotice(runId, "completed"))).toBe(1);
    expect(await countUpstreamRequests(terminalNotice(runId))).toBe(1);
    expect(await countNotificationRows("工作流已完成")).toBe(1);
    expect(await countNotificationRows("工作流已停止")).toBe(0);
    expect(await readSettledFigures()).toEqual({ subagents: "2", phases: "3" });
  });

  it("DWU-03 主代理恢复：停着时补全被拒并指向 ResumeWorkflowRun；恢复后是同一个 run，留白再问一次，补全后跑完", async function () {
    this.timeout(360_000);
    await prepareV4ConversationE2E();
    const { runId } = await launchWorkflow(
      "C",
      "使用工作流：分组留给你补全。",
      "E2E_DWU_C_WAITING",
    );
    resumedByAgentRunId = runId;
    const holeNotice: UpstreamRequestQuery = {
      lastUserMessageIncludes: ["<workflow-hole>", `<run-id>${runId}</run-id>`, HOLE_ID],
    };
    expect(await countUpstreamRequests(holeNotice)).toBe(1);

    await stopFromCard(runId, "E2E_DWU_C_STOP_NOTED");

    // A stopped run is not in flight: gap-filling is refused (hole_not_waiting), the message pointing at ResumeWorkflowRun (launch.md's refusal table).
    await sendV4Prompt("E2E_DWU_C_EARLY_FILL 现在补全分组。");
    await browser.waitUntil(
      async () => (await getLatestUpstreamToolResultByToolCallId("toolu_dwu_c_early")) != null,
      { timeout: 60_000, timeoutMsg: "停着时的 FillWorkflowHole 没有结果" },
    );
    const refused = await getLatestUpstreamToolResultByToolCallId("toolu_dwu_c_early");
    expect(refused?.isError).toBe(true);
    expect(refused?.content).toContain("ResumeWorkflowRun");
    await waitForV4AssistantMessageContaining("E2E_DWU_C_EARLY_REFUSED", 60_000);
    await waitForV4Pane((pane) => !pane.canStop, "拒绝那一轮没有结束", 60_000);
    await waitForDigest(runId, (card) => card.status === "stopped", "被拒之后 run 不该变状态");

    // Ended details fold away once real input is accepted; a resume with the same runId must not inherit the old cleared flag.
    // The old implementation mismarked the directory entry as active; with no successful items it shows 0 completed, a stop not counting as success.
    const activityCapsule = $('[data-status-capsule="activity"]');
    await browser.waitUntil(
      async () =>
        (await activityCapsule.isDisplayed()) &&
        (await activityCapsule.$("[data-status-capsule-secondary]").getText()) === "0",
      { timeout: 30_000, timeoutMsg: "历史目录胶囊没有显示已完成 0" },
    );
    await activityCapsule.click();
    const workflowDirectory = $(
      '[data-status-capsule-content="activity"] [data-testid="activity-workflow-directory"]',
    );
    await workflowDirectory.waitForClickable({ timeoutMsg: "收起后没有可打开的工作流目录入口" });
    expect(
      await $('[data-status-capsule-content="activity"] [data-activity-result]').isExisting(),
    ).toBe(false);
    await browser.keys("Escape");
    await $('[data-status-capsule-content="activity"]').waitForExist({ reverse: true });

    // Main-agent resume: the tool goes through the same port, no confirmation window, returning the same run id.
    await sendV4Prompt("E2E_DWU_C_RESUME 继续这个工作流。");
    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwu_c_resume"))?.isError === false,
      { timeout: 60_000, timeoutMsg: "ResumeWorkflowRun 未执行成功" },
    );
    const resumedResult = await getLatestUpstreamToolResultByToolCallId("toolu_dwu_c_resume");
    expect(resumedResult?.content).toContain(runId);

    // The gap asks again: same run, same gap, a second notification.
    await browser.waitUntil(async () => (await countUpstreamRequests(holeNotice)) === 2, {
      timeout: 60_000,
      timeoutMsg: "恢复后留白没有重新询问",
    });
    await waitForV4Pane((pane) => !pane.canStop, "恢复那一轮没有结束", 60_000);

    // The resume row is a compact one-line card ("工作流实例已恢复" - workflow instance resumed + run id + lamp and word). This round also grows a card for this run,
    // and it says the same thing as the launch round's card (presentation.md, "The run card"'s source table).
    const compact = await revealToolRow(
      `[data-testid="workflow-run-card"][data-workflow-run-id="${runId}"]`,
    );
    await browser.waitUntil(
      async () => String(await compact.getProperty("textContent")).includes("工作流实例已恢复"),
      { timeout: 15_000, timeoutMsg: "恢复行没有写「工作流实例已恢复」" },
    );
    expect(String(await compact.getProperty("textContent"))).toContain(runId);
    await waitForDigest(runId, (card) => card.status === "running", "恢复后卡没有回到运行中");
    // The round holding the resume row has its own card: ordered after the resume row in the DOM.
    expect(
      await browser.execute(
        (rowSelector, cardSelector) => {
          const row = document.querySelector(rowSelector);
          return Array.from(document.querySelectorAll(cardSelector)).some(
            (card) =>
              row !== null &&
              (row.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
          );
        },
        `[data-testid="workflow-run-card"][data-workflow-run-id="${runId}"]`,
        digestFor(runId),
      ),
    ).toBe(true);
    // The launch round's card is still in place (the timeline is a virtual list, mounted only after scrolling up), likewise back to running.
    await scrollV4TimelineToTop();
    await browser.waitUntil(
      async () =>
        (await readDigests(runId)).some(
          (card) => card.status === "running" && card.stations.length > 0,
        ),
      { timeout: 30_000, timeoutMsg: "发起轮的 run 卡没有回到运行中" },
    );

    await sendV4Prompt("E2E_DWU_C_FILL_NOW 现在补全分组。");
    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwu_c_fill"))?.isError === false,
      { timeout: 60_000, timeoutMsg: "恢复后的 FillWorkflowHole 未执行成功" },
    );
    // On Windows the Workflow may finish before FillWorkflowHole returns, the result absorbed by the active-loop,
    // producing no standalone notification row. This case verifies the standalone notification, so the main round must end first, then the real summary subtask is released.
    await waitForUpstreamRequest(
      subagentAsk("E2E_DWU_C_COMPLETION_GATE"),
      "汇总子任务未进入受控等待",
      60000,
    );
    await waitForV4AssistantMessageContaining("E2E_DWU_C_FILLED", 60000);
    await waitForV4Pane((pane) => !pane.canStop, "补全主轮没有结束", 60000);
    expect(await countUpstreamRequests(terminalNotice(runId, "completed"))).toBe(0);
    await releaseControlledReplay("dwu-c-agent-completion-gate");
    await waitForDigest(runId, (card) => card.status === "completed", "补全后 run 没有跑完");
    await waitForV4AssistantMessageContaining("E2E_DWU_C_DONE", 120_000);
    await waitForV4Pane((pane) => !pane.canStop, "完成通知那一轮没有结束", 60_000);
    expect(await countUpstreamRequests(terminalNotice(runId, "completed"))).toBe(1);
    expect(await countNotificationRows("工作流已完成")).toBe(1);
    await openStatusCapsule("activity");
    await $(
      `[data-status-capsule-content="activity"] [data-activity-id="workflow:${runId}"] [data-activity-result="completed"]`,
    ).waitForDisplayed({ timeout: 30000 });
    await browser.saveScreenshot(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "activity-workflow-resumed-completed.png"),
    );
    await browser.keys("Escape");
  });

  // Docs (transcript-and-notifications.md, "What the model reads", "The notification row"):
  // `<description>` and the notification row's main text are both the run name, not distinguishing who resumed it.
  it("DWU-04 主代理恢复的 run，完成通知的 description 与通知行写的是 run 名，不是 run id", async function () {
    this.timeout(60_000);
    if (!resumedByAgentRunId) throw new Error("DWU-03 没有留下 run");
    const named = await countUpstreamRequests({
      lastUserMessageIncludes: [
        `<task-id>${resumedByAgentRunId}</task-id>`,
        "<status>completed</status>",
        `<description>${RESUMED_BY_AGENT_NAME}</description>`,
      ],
    });
    const rowText = await browser.execute((selector) => {
      const rows = Array.from(document.querySelectorAll(selector));
      const row = rows.find((item) => (item.textContent ?? "").includes("工作流已完成"));
      return row?.textContent ?? "";
    }, NOTIFICATION_ROW);
    expect({ named, rowHasName: rowText.includes(RESUMED_BY_AGENT_NAME) }).toEqual({
      named: 1,
      rowHasName: true,
    });
  });
});
