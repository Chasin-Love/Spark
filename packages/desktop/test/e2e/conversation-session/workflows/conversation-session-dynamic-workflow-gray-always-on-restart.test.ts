import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getLatestUpstreamToolResultByToolCallId } from "#e2e/helpers/conversation-session-network";
import { reloadElectronSessionSafely } from "#e2e/helpers/e2e-electron-reload";
import { TID_LOGIN_USE_API_KEY_BUTTON, TID_TASK_ITEM, testId } from "@spark/shared/test-ids";
import { DEFAULT_WORKSPACE, clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import {
  approveV4Permission,
  getV4PaneSnapshot,
  loginWithApiKey,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

// Restart and reload (docs/dynamic-workflow/presentation.md, "Cold replay", "Joining cards to runs",
// docs/dynamic-workflow/transcript-and-notifications.md「The pipeline and cold restore」「What a run
// leaves behind」、apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md「Engine ownership」）
// in three desktop chains:
// - A renderer reload leaves Host and CLI untouched: the run keeps going, the card is still running after reload, and it walks itself to terminal;
// - Full restart of Electron / Host / CLI: a completed run is cold-replayed by the CLI into the projection, card, completion card and side panel identical to before the restart;
// - Full restart while the run is still going: the engine writes stopped(interrupted) itself before the App closes, the terminal notification is dropped with the runtime shutdown,
//   and after reopening it shows as stopped and resumable via cold replay, with no terminal notification row.
//
// case-local replay decides only the main model's and subagents' answers; Skill, compile, approval, engine, shutdown wrap-up and cold replay all go through the product chain.
// Run A parks on a `world.run("node", ...)` that only watches a release file; the test writes the file to release it, no timed waits.
const RELEASE_FILE = join(DEFAULT_WORKSPACE, ".e2e-dwp-release");
const DIGEST = '[data-workflow-run-digest="true"]';
const NOTIFICATION_ROW = '[data-testid^="chat-workflow-notification-row-"]';
const COMPLETION_CARD = '[data-workflow-completion-card="true"]';

interface DigestSnapshot {
  runId: string | null;
  status: string | null;
  kind: string;
  stations: { status: string | null; text: string }[];
  pills: { status: string | null; text: string }[];
}

interface CompletedSurfaces {
  digest: DigestSnapshot;
  notification: string;
  figures: Record<string, string>;
  phases: { id: string | null; status: string | null; text: string }[];
}

let sessionA = "";
let runA = "";
let completedBefore: CompletedSurfaces | undefined;

function digestFor(runId: string) {
  return `${DIGEST}[data-workflow-run-id="${runId}"]`;
}

function readDigest(runId: string): Promise<DigestSnapshot | null> {
  return browser.execute((selector) => {
    const root = document.querySelector<HTMLElement>(selector);
    if (!root) return null;
    const text = (element: Element | null) =>
      ((element as HTMLElement | null)?.innerText ?? "").replace(/\s+/g, " ").trim();
    return {
      runId: root.dataset.workflowRunId ?? null,
      status: root.dataset.workflowRunStatus ?? null,
      kind: text(root.querySelector('[data-testid="workflow-card-kind"]')),
      stations: Array.from(
        root.querySelectorAll<HTMLElement>('[data-testid="workflow-timeline-station"]'),
      ).map((station) => ({ status: station.dataset.stationStatus ?? null, text: text(station) })),
      pills: Array.from(
        root.querySelectorAll<HTMLElement>('[data-testid="workflow-agent-pill"]'),
      ).map((pill) => ({ status: pill.dataset.agentStatus ?? null, text: text(pill) })),
    };
  }, digestFor(runId));
}

async function waitForDigest(
  runId: string,
  accept: (snapshot: DigestSnapshot) => boolean,
  timeoutMsg: string,
  timeout = 120_000,
): Promise<DigestSnapshot> {
  let latest: DigestSnapshot | null = null;
  await browser.waitUntil(
    async () => {
      latest = await readDigest(runId);
      return latest !== null && accept(latest);
    },
    { timeout, timeoutMsg: `${timeoutMsg}；最后一次读到 ${JSON.stringify(latest)}` },
  );
  return latest!;
}

/** The run id of the newest run card on the card (this session has only one). */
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

/** Reopen the run side panel (expand icon), and read the stage list and status rows. */
async function readRunPane(runId: string) {
  await $(digestFor(runId)).$('[data-testid="workflow-card-open-details"]').click();
  await $('[data-testid="workflow-run-status-row"]').waitForDisplayed({ timeout: 60_000 });
  await $('[data-testid="workflow-run-phase"]').waitForExist({ timeout: 60_000 });
  return browser.execute(() => {
    const text = (element: Element | null) =>
      ((element as HTMLElement | null)?.innerText ?? "").replace(/\s+/g, " ").trim();
    const toggle = (phase: HTMLElement) =>
      phase.querySelector('[data-testid="workflow-run-phase-toggle"]');
    return {
      status: text(document.querySelector('[data-testid="workflow-run-status-row"]')),
      reason: text(document.querySelector('[data-testid="workflow-run-status-reason"]')),
      resumable: Boolean(document.querySelector('[data-testid="workflow-run-status-resumable"]')),
      phases: Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid="workflow-run-phase"]'),
      ).map((phase) => ({
        id: phase.dataset.phaseId ?? null,
        status: phase.dataset.phaseStatus ?? null,
        text: text(toggle(phase)),
      })),
    };
  });
}

async function readCompletedSurfaces(runId: string): Promise<CompletedSurfaces> {
  const digest = await waitForDigest(
    runId,
    (snapshot) => snapshot.status === "completed" && snapshot.stations.length > 0,
    "run 卡没有显示为已完成",
  );
  const row = $(NOTIFICATION_ROW);
  await row.waitForDisplayed({ timeout: 60_000 });
  const card = $(COMPLETION_CARD);
  await card.waitForDisplayed({ timeout: 60_000 });
  // The four grid numbers count up from 0 right after mounting (640 ms, under prefers-reduced-motion: no-preference);
  // the first round read mid-flip and got a halfway number. Read only when two adjacent reads agree, that is the final value.
  let figures: Record<string, string> = {};
  let previous = "";
  await browser.waitUntil(
    async () => {
      figures = await browser.execute((selector) => {
        const root = document.querySelector(selector);
        const values: Record<string, string> = {};
        for (const key of ["time", "tokens", "subagents", "phases"]) {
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
  const pane = await readRunPane(runId);
  return { digest, notification: await row.getText(), figures, phases: pane.phases };
}

/** Renderer reload: Host and CLI untouched, only a fresh renderer. */
async function reloadRenderer(sessionId: string) {
  await browser.refresh();
  const login = $(`[data-testid="${TID_LOGIN_USE_API_KEY_BUTTON}"]`);
  const task = $(`[data-testid="${testId(TID_TASK_ITEM, sessionId)}"]`);
  await browser.waitUntil(async () => (await login.isDisplayed()) || (await task.isExisting()), {
    timeout: 60_000,
    timeoutMsg: "renderer 重载后既没有登录页也没有任务项",
  });
  if (await login.isDisplayed()) await loginWithApiKey();
  // The pinned language lives only in memory; the new renderer must be pinned again.
  await pinE2ELocale("zh-CN");
  await reopenSession(sessionId);
}

/** Full restart: Electron, Host and CLI all become new processes, so the session can only cold-materialize from persisted data. */
async function relaunchApp(sessionId: string) {
  await reloadElectronSessionSafely(browser);
  await pinE2ELocale("zh-CN");
  await reopenSession(sessionId);
}

async function reopenSession(sessionId: string) {
  if ((await getV4PaneSnapshot()).sessionId !== sessionId) {
    await selectV4TaskById(sessionId, 60_000);
  }
  await waitForV4Pane(
    (snapshot) => snapshot.sessionId === sessionId,
    `没有重新打开会话 ${sessionId}`,
    60_000,
  );
}

async function launchWorkflow(tag: "A" | "B", prompt: string) {
  await sendV4Prompt(`E2E_DWP_${tag}_START ${prompt}`);
  await approveV4Permission();
  const toolCallId = `toolu_dwp_${tag.toLowerCase()}_create`;
  await browser.waitUntil(
    async () => (await getLatestUpstreamToolResultByToolCallId(toolCallId))?.isError === false,
    { timeout: 60_000, timeoutMsg: `${tag}: CreateWorkflow 未执行成功` },
  );
  await waitForV4AssistantMessageContaining(`E2E_DWP_${tag}_STARTED`, 60_000);
  const sessionId = (await getV4PaneSnapshot()).sessionId;
  if (!sessionId || sessionId === "draft") throw new Error(`${tag}: 没有真实 sessionId`);
  return { sessionId, runId: await waitForOnlyRunId() };
}

describe("动态工作流 · 重启与重载", () => {
  before(async () => {
    await rm(RELEASE_FILE, { force: true });
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await rm(RELEASE_FILE, { force: true });
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWP-01 renderer 重载时 run 在跑：重载后卡仍是 running，放行后自己走到已完成并长出通知与完成卡", async function () {
    this.timeout(360_000);
    ({ sessionId: sessionA, runId: runA } = await launchWorkflow(
      "A",
      "使用工作流：记录员先写一句记录，再等待放行。",
    ));
    // The subagents have answered and the run is parked on the second station's world.run: only now is a reload a "run in flight".
    const running = await waitForDigest(
      runA,
      (snapshot) => snapshot.status === "running" && snapshot.stations[1]?.status === "running",
      "run 没有停在「等待放行」站上",
    );
    expect(running.stations[0]?.text).toContain("准备");
    expect(running.pills.some((pill) => pill.text.includes("记录员"))).toBe(true);

    await reloadRenderer(sessionA);
    const afterReload = await waitForDigest(
      runA,
      (snapshot) => snapshot.status === "running" && snapshot.stations.length > 0,
      "renderer 重载后 run 卡没有显示为 running",
      60_000,
    );
    expect(afterReload.stations.map((station) => station.status)).toEqual(
      running.stations.map((station) => station.status),
    );
    await expect($$(NOTIFICATION_ROW)).toBeElementsArrayOfSize(0);

    // Release: the run walks to terminal with no user action; the terminal notification wakes the main agent, and a completion card grows at the reply's tail.
    await writeFile(RELEASE_FILE, "go\n");
    await waitForDigest(
      runA,
      (snapshot) => snapshot.status === "completed",
      "放行后 run 卡没有走到已完成",
    );
    await waitForV4AssistantMessageContaining("E2E_DWP_A_DONE", 120_000);
    await waitForV4Pane((pane) => !pane.canStop, "终态通知轮没有结束", 60_000);
    const row = $(NOTIFICATION_ROW);
    await row.waitForDisplayed({ timeout: 60_000 });
    expect(await row.getText()).toContain("工作流已完成");
    await $(COMPLETION_CARD).waitForDisplayed({ timeout: 60_000 });
  });

  it("DWP-02 完整重启后冷回放：run 卡、通知行、完成卡与侧板阶段和重启前一致", async function () {
    this.timeout(300_000);
    if (!sessionA || !runA) throw new Error("DWP-01 没有留下会话与 run");
    completedBefore = await readCompletedSurfaces(runA);
    expect(completedBefore.digest.stations.map((station) => station.text).join(" ")).toContain(
      "等待放行",
    );
    expect(completedBefore.digest.pills.map((pill) => pill.text).join(" ")).toContain("记录员");
    expect(completedBefore.phases.length).toBeGreaterThanOrEqual(2);
    // The stage cell is the number of stages entered, the subagent cell is the actors count (docs, "Where the numbers come from").
    expect(completedBefore.figures.phases).toBe("2");
    expect(completedBefore.figures.subagents).toBe("1");

    await relaunchApp(sessionA);
    const after = await readCompletedSurfaces(runA);
    expect(after.digest).toEqual(completedBefore.digest);
    expect(after.notification).toBe(completedBefore.notification);
    expect(after.figures).toEqual(completedBefore.figures);
    expect(after.phases).toEqual(completedBefore.phases);
    // Cold replay adds no resume button or Stop to a completed run.
    await expect($(digestFor(runA)).$('[data-testid="workflow-digest-resume"]')).not.toBeExisting();
  });

  it("DWP-03 完整重启时 run 在跑：重开后 run 已停止（进程已退出）、可恢复，且没有终态通知行", async function () {
    this.timeout(360_000);
    await prepareV4ConversationE2E();
    const { sessionId, runId } = await launchWorkflow("B", "使用工作流：长时间等待。");
    await waitForDigest(
      runId,
      (snapshot) => snapshot.status === "running" && snapshot.stations[0]?.status === "running",
      "run B 没有进入 running",
    );

    // Before the App closes the engine writes stopped(interrupted) itself; the runtime is already shutting down, the terminal notification is dropped, and the model is not woken.
    await relaunchApp(sessionId);
    const stopped = await waitForDigest(
      runId,
      (snapshot) => snapshot.status === "stopped",
      "重启后 run B 没有显示为已停止",
    );
    expect(stopped.kind).toContain("已停止");
    await expect($(digestFor(runId)).$('[data-testid="workflow-digest-resume"]')).toBeDisplayed();
    const pane = await readRunPane(runId);
    expect(pane.status).toContain("已停止");
    expect(pane.reason).toContain("进程已退出");
    expect(pane.resumable).toBe(true);
    await expect($$(NOTIFICATION_ROW)).toBeElementsArrayOfSize(0);
    expect((await getV4PaneSnapshot()).canStop).toBe(false);
  });
});
