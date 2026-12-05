import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { TID_CHAT_TOOL_CALL_BLOCK, testId } from "@spark/shared/test-ids";
import { reloadElectronSessionSafely } from "#e2e/helpers/e2e-electron-reload";
import {
  getLatestUpstreamToolResultByToolCallId,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import { resolveE2ERuntimePath } from "#e2e/helpers/e2e-runtime-paths";
import { isOutsideClosedHistory, openClosedHistoryFolds } from "#e2e/helpers/v4-history-folds";
import {
  approveV4Permission,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

// The two tool cards for querying workflow instances (docs/dynamic-workflow/launch.md, "Run introspection tools"
// 「`ListWorkflowRuns`」「`GetWorkflowRun`」「Their cards」）：
// - A live run: the status card's summary sentence, stage track, roster, health line and pending questions; one row of the list card;
// - Another session reading the same run: not marked "本会话" (this session), warned "可能已中断" (may be interrupted), and explicitly cannot see pending questions;
// - After an amend: the list card reads the replacement relationship and truncation, the completed run card gives its result first;
// - Full restart: the old cards character-for-character identical, new queries reading the same content from the journal.
//
// case-local replay decides only model calls; Skill, compile, approval, run engine, escalation parking, amend replacement, journal read side and
// tool cards all go through the product chain. The run stays running parked on the subagent's `escalate`, no timer needed.
const RUN_DIGEST = '[data-workflow-run-digest="true"]';
const RUN_NAME = "E2E 查询工作流";
const QUESTION = "E2E_DWL_QUESTION 条目二该不该保留？";

/**
 * The replay's `{{latestWorkflowRunId}}` only reads the `<run-id>` in the request's `<workflow-hole>` block, and this case's run has no gap.
 * The model's run id may legitimately come from the user's words: write the id the case read from the card into the prompt, matching the replay's read rule,
 * without stuffing an extra gap into the script just to get an id, and without changing the shared replay helper.
 */
function runIdHint(runId: string) {
  return `<workflow-hole><run-id>${runId}</run-id></workflow-hole>`;
}

function gatePath() {
  return resolveE2ERuntimePath("dwl-gate");
}

/** Write the gate file: the script's `world.run("node", ...)` exits when it sees it, and the second subagent starts work. */
async function openGate() {
  const path = gatePath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "open\n");
}

function blockSelector(toolId: string) {
  return `[data-testid="${testId(TID_CHAT_TOOL_CALL_BLOCK, toolId)}"]`;
}

async function blockText(toolId: string) {
  return String(await $(blockSelector(toolId)).getProperty("textContent"));
}

/**
 * A tool card may sit in the "processed" fold or be unmounted by virtualization: expand all folds, then scroll up screen by screen (back to the bottom after the top)
 * until the card mounts. Scroll with wheel first: ConversationTimeline only treats scroll with user intent as real (see scrollV4TimelineToTop).
 */
async function revealCard(toolId: string) {
  const selector = blockSelector(toolId);
  await browser.waitUntil(
    async () => {
      if (await isOutsideClosedHistory(selector)) return true;
      await openClosedHistoryFolds();
      await browser.execute(() => {
        const timeline = document.querySelector<HTMLElement>('[data-testid="v4-timeline"]');
        if (!timeline) return;
        timeline.dispatchEvent(
          new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -600 }),
        );
        timeline.scrollTop =
          timeline.scrollTop <= 0 ? timeline.scrollHeight : timeline.scrollTop - 500;
        timeline.dispatchEvent(new Event("scroll"));
      });
      return false;
    },
    { timeout: 60_000, interval: 300, timeoutMsg: `工具卡没有出现：${toolId}` },
  );
  await $(selector).scrollIntoView({ block: "center" });
}

/** Expand the tool card (no-op if already expanded), and wait for `bodySelector` to have text inside the card. */
async function openCard(toolId: string, bodySelector: string) {
  await revealCard(toolId);
  const selector = blockSelector(toolId);
  const body = $(`${selector} ${bodySelector}`);
  // A just-expanded fold is still laying out, so a coordinate click may miss; virtualization remounting may also re-collapse: use DOM clicks, re-checking each round.
  // Folds collapse in place when a round ends (see helpers/v4-history-folds.ts): re-open collapsed folds each round, then expand the card.
  await browser.waitUntil(
    async () => {
      await openClosedHistoryFolds();
      if (
        (await body.isExisting()) &&
        String(await body.getProperty("textContent")).trim() !== ""
      ) {
        return true;
      }
      await browser.execute((toggleSelector) => {
        document.querySelector<HTMLElement>(toggleSelector)?.click();
      }, `${selector} [aria-expanded="false"]`);
      return false;
    },
    { timeout: 15_000, interval: 300, timeoutMsg: `工具卡展开后没有内容：${toolId}` },
  );
}

interface StatusCard {
  header: string;
  summaryLine: string;
  summary: string;
  phases: string[];
  subagents: string[];
  health: string;
  questionsUnknown: boolean;
  body: string;
}

/** Read the status card. innerText may be empty during the fold animation, so always read textContent; cells in a row are joined with spaces. */
async function readStatusCard(toolId: string): Promise<StatusCard> {
  await openCard(toolId, '[data-testid="workflow-status-body"]');
  return browser.execute((selector) => {
    const root = document.querySelector<HTMLElement>(selector)!;
    const text = (element: Element | null | undefined) =>
      (element?.textContent ?? "").replace(/\s+/g, " ").trim();
    // A roster row has nesting (row + task rows), a stage track row is flat: take cells by leaf elements in both.
    const cells = (row: Element) =>
      Array.from(row.querySelectorAll("span, p"))
        .filter((element) => element.children.length === 0)
        .map((element) => text(element))
        .join(" ");
    const rows = (testid: string) =>
      Array.from(root.querySelector(`[data-testid="${testid}"]`)?.children ?? []).map(cells);
    return {
      header: text(root.querySelector('[data-testid="workflow-run-summary-line"]')?.parentElement),
      summaryLine: text(root.querySelector('[data-testid="workflow-run-summary-line"]')),
      summary: text(root.querySelector('[data-testid="workflow-run-summary"]')),
      phases: rows("workflow-run-phases"),
      subagents: rows("workflow-run-subagents"),
      health: text(root.querySelector('[data-testid="workflow-run-health"]')),
      questionsUnknown:
        root.querySelector('[data-testid="workflow-run-questions-unknown"]') !== null,
      body: text(root.querySelector('[data-testid="workflow-status-body"]')),
    };
  }, blockSelector(toolId));
}

interface ListCard {
  count: string;
  rows: { id: string | null; status: string | null; cells: string[]; title: string | null }[];
  text: string;
}

async function readListCard(toolId: string): Promise<ListCard> {
  await openCard(toolId, "[data-workflow-run-list]");
  return browser.execute((selector) => {
    const root = document.querySelector<HTMLElement>(selector)!;
    const text = (element: Element | null | undefined) =>
      (element?.textContent ?? "").replace(/\s+/g, " ").trim();
    return {
      count: text(root),
      rows: Array.from(root.querySelectorAll<HTMLElement>("[data-workflow-run-row]")).map(
        (row) => ({
          id: row.getAttribute("data-workflow-run-row"),
          status: row.getAttribute("data-workflow-run-row-status"),
          cells: Array.from(row.children).map((cell) => text(cell)),
          title: row.querySelector("[title]")?.getAttribute("title") ?? null,
        }),
      ),
      text: text(root),
    };
  }, blockSelector(toolId));
}

/**
 * The JSON result is drawn by CodeViewer in a shadow DOM, unreachable by textContent, and highlighting is async:
 * read the full text through the shadow root, wait for the result to appear, and confirm it ranks before the stage track.
 */
async function expectResultBeforePhases(toolId: string) {
  let deep = "";
  await browser.waitUntil(
    async () => {
      deep = await browser.execute(
        (selector) => {
          const read = (node: Node): string => {
            if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
            const root = (node as Element).shadowRoot;
            const own = Array.from(node.childNodes).map(read).join("");
            return root ? Array.from(root.childNodes).map(read).join("") + own : own;
          };
          const body = document.querySelector(selector);
          return body ? read(body) : "";
        },
        `${blockSelector(toolId)} [data-testid="workflow-status-body"]`,
      );
      return deep.includes('"amended": true');
    },
    { timeout: 30_000, timeoutMsg: `状态卡没有画出 JSON 结果：${toolId}` },
  );
  expect(deep.indexOf('"amended": true')).toBeLessThan(deep.indexOf("1.准备"));
  expect(deep.indexOf("1.准备")).toBeGreaterThan(-1);
}

async function modelText(toolCallId: string): Promise<string> {
  let content = "";
  await browser.waitUntil(
    async () => {
      const result = await getLatestUpstreamToolResultByToolCallId(toolCallId);
      if (result?.isError !== false) return false;
      content = String(result.content);
      return true;
    },
    { timeout: 60_000, timeoutMsg: `工具没有执行成功：${toolCallId}` },
  );
  return content;
}

async function finishTurn(marker: string) {
  await waitForV4AssistantMessageContaining(marker, 120_000);
  await waitForV4Pane((pane) => !pane.canStop, `${marker} 那一轮没有结束`, 60_000);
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

describe("动态工作流 · 查询实例的工具卡", () => {
  let sessionA = "";
  let runA = "";
  let runB = "";
  let qid = "";
  let getALive: StatusCard | undefined;
  let getAStopped: StatusCard | undefined;
  let getB: StatusCard | undefined;
  let listLive: ListCard | undefined;
  let listFinal: ListCard | undefined;
  let listLimited: ListCard | undefined;

  before(async () => {
    await rm(gatePath(), { force: true });
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await rm(gatePath(), { force: true });
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWL-01 活着的 run：状态卡读出摘要句、阶段轨、花名册、健康行与待答问题，列表卡一行且标「本会话」", async function () {
    this.timeout(360_000);
    await sendV4Prompt("E2E_DWL_START 用工作流整理并核对条目。");
    await approveV4Permission();
    await modelText("toolu_dwl_create");
    await finishTurn("E2E_DWL_STARTED");
    const digest = $(`${RUN_DIGEST}[data-workflow-run-status="running"]`);
    await digest.waitForExist({ timeout: 60_000 });
    runA = (await digest.getAttribute("data-workflow-run-id")) ?? "";
    expect(runA).not.toBe("");
    const paneSession = (await getV4PaneSnapshot()).sessionId;
    if (!paneSession || paneSession === "draft") throw new Error("没有真实 sessionId");
    sessionA = paneSession;

    // Open the gate: the second subagent starts and parks; after the round woken by the escalation notification wraps up, the main agent is idle and the run is still running.
    await openGate();
    await waitForUpstreamRequest(
      { lastUserMessageIncludes: ["<workflow-escalation>"] },
      "升级通知没有唤起主代理",
      120_000,
    );
    await finishTurn("E2E_DWL_SEEN");

    await sendV4Prompt(`E2E_DWL_LOOK ${runIdHint(runA)} 看看这个工作流走到哪了。`);
    const model = await modelText("toolu_dwl_look_get");
    const listModel = await modelText("toolu_dwl_look_list");
    await finishTurn("E2E_DWL_LOOK_DONE");

    getALive = await readStatusCard("toolu_dwl_look_get");
    // The summary sentence is assembled by the tool from structured fields, not through the model; the folded row and the expanded body's lead are the same sentence.
    expect(getALive.summary).toMatch(
      /^Running for .+, in phase 2 of 3 \(核对\)\. \d+ of \d+ dispatched steps settled, 1 running \(1 parked\)\. 1 question awaiting your answer\. Last progress .+ ago\.$/u,
    );
    expect(getALive.summaryLine).toBe(getALive.summary);
    expect(
      String(await $(blockSelector("toolu_dwl_look_get")).getProperty("textContent")),
    ).toContain("工作流状态");
    expect(getALive.header).toContain(RUN_NAME);

    // Stage track: declaration order, walked / current / not yet reached; `ahead` has neither rounds nor steps.
    expect(getALive.phases).toHaveLength(3);
    expect(getALive.phases[0]).toContain("1. 准备 已完成 1 轮");
    expect(getALive.phases[1]).toContain("2. 核对 进行中 1 轮");
    expect(getALive.phases[1]).toContain("1 步运行中");
    expect(getALive.phases[1]).toContain("已进行");
    expect(getALive.phases[2]).toBe("3. 收尾 待开始");

    // Roster: who, address, phase, stage, plus what that phase should say; while the run is live, an answered one is "空闲" (idle), a parked one says which question it awaits.
    expect(getALive.subagents).toHaveLength(2);
    expect(getALive.subagents[0]).toMatch(/^整理员 \S+@\d+ 空闲 阶段 准备 1 步/u);
    expect(getALive.subagents[1]).toMatch(
      /^核对员 \S+@\d+ 停驻 阶段 核对 等待问题 dwfq-\S+ 的答复/u,
    );
    expect(getALive.subagents[1]).toContain("任务：E2E_DWL_CHECK");
    qid = /dwfq-[^\s]+/u.exec(getALive.subagents[1] ?? "")?.[0] ?? "";
    expect(qid).not.toBe("");

    // Health line and footer: a live run reports recent progress, not stalled, node count; this session owns the run and can see the pending questions.
    expect(getALive.health).toContain("最近进展");
    expect(getALive.health).toContain("未停滞");
    expect(getALive.questionsUnknown).toBe(false);
    expect(getALive.body).toMatch(/运行中·?\s*·?\s*\d+\/\d+ 步/u);
    expect(getALive.body).toContain("1 个节点运行中");
    // A non-completed run draws its log tail on the card.
    expect(getALive.body).toContain("E2E_DWL_LOG 条目已列出");

    // The same facts the model reads: pending questions rank before health, roster and log, and name the answering tool.
    expect(model).toContain(`<run_id>${runA}</run_id>`);
    expect(model).toContain("<owned_by_this_session>true</owned_by_this_session>");
    expect(model).toContain(qid);
    expect(model).toContain(QUESTION);
    expect(model).toContain("ResolveWorkflowQuestion");
    expect(model.indexOf("<pending_questions>")).toBeGreaterThan(-1);
    expect(model.indexOf("<pending_questions>")).toBeLessThan(model.indexOf("<health>"));
    expect(model.indexOf("<health>")).toBeLessThan(model.indexOf("<subagents>"));
    expect(model).toContain("<amendable>");

    // List card: one row, running, label is the run name, marked "本会话" (this session), no warning.
    listLive = await readListCard("toolu_dwl_look_list");
    expect(listLive.rows.map((row) => [row.id, row.status])).toEqual([[runA, "running"]]);
    expect(listLive.text).toContain("运行中");
    expect(listLive.text).toContain(RUN_NAME);
    expect(listLive.text).toContain("本会话");
    expect(listLive.text).not.toContain("可能已中断");
    expect(
      String(await $(blockSelector("toolu_dwl_look_list")).getProperty("textContent")),
    ).toContain("1 个实例");
    expect(listModel).toMatch(new RegExp(`id="${runA}"[^\\n]*status="running"`, "u"));
    expect(listModel).toContain('owned_by_this_session="true"');
    expect(listModel).toContain('label_source="name"');
  });

  it("DWL-02 别的会话读同一个活着的 run：不标「本会话」、警示「可能已中断」，明说看不到待答问题，没有人被标停驻", async function () {
    this.timeout(240_000);
    // The prepare helper returns to a new draft in the fixture project: same cwd, or the list cannot find this run.
    await prepareV4ConversationE2E();
    await sendV4Prompt(`E2E_DWL_PEEK ${runIdHint(runA)} 看看这个项目里别的工作流。`);
    const listModel = await modelText("toolu_dwl_peek_list");
    const model = await modelText("toolu_dwl_peek_get");
    await finishTurn("E2E_DWL_PEEK_DONE");

    const list = await readListCard("toolu_dwl_peek_list");
    expect(list.rows.map((row) => [row.id, row.status])).toEqual([[runA, "running"]]);
    expect(list.text).toContain("可能已中断");
    expect(list.text).not.toContain("本会话");
    expect(listModel).toContain('owned_by_this_session="false"');
    expect(listModel).toContain('possibly_interrupted="true"');

    const card = await readStatusCard("toolu_dwl_peek_get");
    expect(card.questionsUnknown).toBe(true);
    expect(card.body).toContain("本会话看不到这个实例的待答问题");
    expect(card.body).toContain("本会话无法证实这个实例仍在运行");
    expect(card.summary).toContain("Pending questions are unknown from this session.");
    expect(card.summary).toContain("Owned by another session.");
    expect(card.summary).not.toContain("awaiting your answer");
    // Without the pending-questions table, no subagent is reported as parked.
    expect(card.subagents.join("\n")).not.toContain("停驻");
    expect(model).toContain("<owned_by_this_session>false</owned_by_this_session>");
    expect(model).toContain("<pending_questions>");
    expect(model).not.toContain(qid);

    await selectV4TaskById(sessionA, 60_000);
    await waitForV4Pane((pane) => pane.sessionId === sessionA, "没有回到原会话", 60_000);
  });

  it("DWL-03 修订之后：模型面读出谱系与截断；被替代的 run 与已完成的新 run 的状态卡", async function () {
    this.timeout(300_000);
    await sendV4Prompt("E2E_DWL_AMEND 不用核对了，改成整理完直接收尾。");
    await modelText("toolu_dwl_amend");
    const summary = $('[data-testid="workflow-tool-summary"][data-tool-call-id="toolu_dwl_amend"]');
    await browser.waitUntil(
      async () => {
        // The replayed round is short: by the time it is queried the round may have ended, the amend row folding away with it, absent from the DOM.
        await openClosedHistoryFolds();
        runB = (await summary.isExisting())
          ? ((await summary.getAttribute("data-workflow-run-id")) ?? "")
          : "";
        return runB !== "";
      },
      { timeout: 60_000, timeoutMsg: "修订行没有联接到新 run" },
    );
    expect(runB).not.toBe(runA);
    await finishTurn("E2E_DWL_DONE");

    await sendV4Prompt("E2E_DWL_LIST 列一下这个项目的工作流实例。");
    const listModel = await modelText("toolu_dwl_list_final");
    const limitedModel = await modelText("toolu_dwl_list_limited");
    const stoppedModel = await modelText("toolu_dwl_get_a_stopped");
    await finishTurn("E2E_DWL_LIST_DONE");

    // The lineage lives only on the model side: latest updated first, the two ends naming each other.
    expect(listModel.indexOf(`id="${runB}"`)).toBeLessThan(listModel.indexOf(`id="${runA}"`));
    expect(listModel).toMatch(
      new RegExp(
        `id="${runA}" status="stopped" stop_reason="superseded"[^\\n]*superseded[-_]by="${runB}"`,
        "u",
      ),
    );
    expect(listModel).toMatch(
      new RegExp(`id="${runB}" status="completed"[^\\n]*resumed[-_]from="${runA}"`, "u"),
    );
    // limit admits one row, and one extra row is fetched to judge truncation.
    expect(limitedModel).toContain('count="1" truncated="true"');
    expect(limitedModel).toContain(`id="${runB}"`);
    expect(limitedModel).not.toContain(`id="${runA}"`);

    // The replaced run: the process has not exited and recovery would be refused, so all three places must say the same thing; a stage walked halfway is not marked done.
    expect(stoppedModel).toContain("1 was still running when the run was superseded");
    expect(stoppedModel).not.toContain("owning process exited");
    expect(stoppedModel).not.toContain("the exited process");
    expect(stoppedModel).toMatch(/2\. \S+\s+unfinished/u);
    expect(stoppedModel).toMatch(/in phase 2 of 3/u);
    // The replaced run: the card carries the reason word, the model side points to the successor and no longer mentions recovery.
    getAStopped = await readStatusCard("toolu_dwl_get_a_stopped");
    expect(getAStopped.summary).toMatch(/^Stopped \(superseded\)/u);
    expect(getAStopped.body).toContain("已被替代");
    expect(getAStopped.questionsUnknown).toBe(false);
    expect(stoppedModel).toContain("<superseded>");
    expect(stoppedModel).toContain(`<superseded_by>${runB}</superseded_by>`);
    expect(stoppedModel).not.toContain("<resumable>");

    await sendV4Prompt(`E2E_DWL_GET_B ${runIdHint(runB)} 新实例怎么样了？`);
    await modelText("toolu_dwl_get_b");
    await finishTurn("E2E_DWL_GET_B_DONE");
    getB = await readStatusCard("toolu_dwl_get_b");
    expect(getB.summary).toMatch(
      /^Completed in .+, across 2 phases\. 1 step settled, .+ tokens\.$/u,
    );
    // The completed card's result ranks before the stage track (the JSON result goes through the code block).
    await expectResultBeforePhases("toolu_dwl_get_b");
    expect(getB.phases).toHaveLength(2);
    expect(getB.phases[0]).toContain("1. 准备 已完成");
    expect(getB.phases[1]).toContain("2. 收尾 已完成");
    expect(getB.subagents).toHaveLength(1);
    expect(getB.subagents[0]).toMatch(/^整理员 \S+@\d+ 已完成 阶段 准备 1 步/u);
    // That step was cache imported from the old run: the health line can say so, and the terminal state no longer says "未停滞" (not stalled).
    expect(getB.health).toContain("1 步命中缓存");
    expect(getB.health).not.toContain("未停滞");
    expect(getB.questionsUnknown).toBe(false);
  });

  // launch.md, "Their cards": the list card has one count and one row per run, with no "except runs with a lineage".
  it("DWL-04 修订之后的列表卡：计数、新 run 已完成在前、旧 run 已停止 · 已被替代，都标「本会话」，截断有说明", async function () {
    this.timeout(120_000);
    await revealCard("toolu_dwl_list_final");
    expect(await blockText("toolu_dwl_list_final")).toContain("2 个实例");
    listFinal = await readListCard("toolu_dwl_list_final");
    expectFinalRows(listFinal);
    expect(listFinal.text).not.toContain("只显示最近的实例");

    await revealCard("toolu_dwl_list_limited");
    expect(await blockText("toolu_dwl_list_limited")).toContain("1 个实例");
    listLimited = await readListCard("toolu_dwl_list_limited");
    expect(listLimited.rows.map((row) => row.id)).toEqual([runB]);
    expect(await blockText("toolu_dwl_list_limited")).toContain("只显示最近的实例");
  });

  it("DWL-05 完整重启：旧状态卡一字不差，新查询从 journal 读出同样的内容", async function () {
    this.timeout(360_000);
    await relaunchApp(sessionA);

    // An old card draws the snapshot of its time: age is computed against the snapshot moment, so a restart does not drift the reading.
    expect(await readStatusCard("toolu_dwl_get_b")).toEqual(getB);
    expect(await readStatusCard("toolu_dwl_get_a_stopped")).toEqual(getAStopped);
    expect(await readListCard("toolu_dwl_look_list")).toEqual(listLive);
    expect(await readStatusCard("toolu_dwl_look_get")).toEqual(getALive);

    await sendV4Prompt(`E2E_DWL_AFTER ${runIdHint(runB)} 重启后再看一次。`);
    await modelText("toolu_dwl_after_get");
    const listModel = await modelText("toolu_dwl_after_list");
    await finishTurn("E2E_DWL_AFTER_DONE");

    // The new process holds no in-memory state of these runs and reads everything from the journal: summary, stages and roster identical to before the restart.
    const fresh = await readStatusCard("toolu_dwl_after_get");
    expect(fresh.summary).toBe(getB?.summary);
    expect(fresh.phases).toEqual(getB?.phases);
    expect(fresh.subagents).toEqual(getB?.subagents);
    expect(fresh.health).toContain("1 步命中缓存");
    await expectResultBeforePhases("toolu_dwl_after_get");

    // The parent session is still this session, so it still belongs here after restart; both are terminal, no "可能已中断" (may be interrupted).
    expect(listModel.match(/owned_by_this_session="true"/gu)).toHaveLength(2);
    expect(listModel).not.toContain("possibly_interrupted");
  });

  it("DWL-06 完整重启后的列表卡：旧卡不变，新查询读出同样的行", async function () {
    this.timeout(120_000);
    await revealCard("toolu_dwl_after_list");
    expect(await blockText("toolu_dwl_after_list")).toContain("2 个实例");
    const freshList = await readListCard("toolu_dwl_after_list");
    expectFinalRows(freshList);
    expect(freshList.text).not.toContain("可能已中断");
    // Time and tokens both come from the journal, cell for cell identical; DWL-04 had no baseline when red, so only the rows above are compared.
    if (listFinal) {
      expect(freshList.rows).toEqual(listFinal.rows);
      expect(await readListCard("toolu_dwl_list_final")).toEqual(listFinal);
      expect(await readListCard("toolu_dwl_list_limited")).toEqual(listLimited);
    }
  });

  /** The post-amend list: latest updated first; the new run completed, the old run stopped with reason word "已被替代" (replaced); both belong to this session. */
  function expectFinalRows(card: ListCard) {
    expect(card.rows.map((row) => [row.id, row.status])).toEqual([
      [runB, "completed"],
      [runA, "stopped"],
    ]);
    expect(card.rows[0]?.cells.join(" ")).toContain("已完成");
    expect(card.rows[1]?.cells.join(" ")).toContain("已停止");
    expect(card.rows[1]?.cells.join(" ")).toContain("已被替代");
    for (const row of card.rows) {
      expect(row.cells.join(" ")).toContain(RUN_NAME);
      expect(row.cells.join(" ")).toContain("本会话");
      // A row also carries time and tokens: status, label, this-session, plus two more cells.
      expect(row.cells.length).toBeGreaterThanOrEqual(5);
      expect(row.title).toBe(row.id);
    }
  }
});
