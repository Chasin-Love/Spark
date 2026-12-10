import { TID_CHAT_WORKFLOW_RUN_DIGEST } from "@spark/shared";
import { TID_LOGIN_USE_API_KEY_BUTTON, TID_TASK_ITEM, testId } from "@spark/shared/test-ids";
import { getLatestUpstreamToolResultByToolCallId } from "#e2e/helpers/conversation-session-network";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import {
  approveV4Permission,
  getV4PaneSnapshot,
  loginWithApiKey,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
  waitForV4PermissionDialog,
} from "#e2e/helpers/v4-conversation";

// Script transcript (docs/dynamic-workflow/transcript-and-notifications.md, "The script transcript"
// 「The epilogue fold」、docs/dynamic-workflow/authoring.md「Running commands: `world.run`」
// 「Progress: `log` and `report`」）：
// The first stage "检查" (check) runs four deterministic `node -e` commands: success with stdout, non-zero exit with stderr, a 260-line long output
// (body truncated at 200 lines), `output: { tail: 16 }` keeping only the tail, with one `log` before and after; the second stage has one subagent reviewing.
//
// The filename carries `gray-always-on`: the config mock gateway issues alwaysOn by filename, and only then are the workflow tools in the toolset.
// case-local replay decides only model calls; commands are executed by the real run engine and written to the journal, and the panel reads the real two journal queries.
// The reviewer's answer is suspended on a controlled stream: assert the panel's running state while the run is parked at stage two, then release, not raced by delay.
const RUN_NAME = "E2E 检查命令";
const RUN_DIGEST = `[data-testid^="${TID_CHAT_WORKFLOW_RUN_DIGEST}"]`;
const HELD_AGENT_FIXTURE = "dwt-agent";
const OK_STDOUT = "E2E_DWT_OK_1\nE2E_DWT_OK_2\nE2E_DWT_OK_3\nE2E_DWT_OK_4\n";
// The card shows the command line by argv: arguments with spaces or quotes are quoted as JSON strings (formatCommandLine).
const COMMANDS = [
  `node -e "console.log('E2E_DWT_OK_1');console.log('E2E_DWT_OK_2');console.log('E2E_DWT_OK_3');console.log('E2E_DWT_OK_4')"`,
  `node -e "console.error('Error: E2E_DWT_BAD config missing');process.exit(3)"`,
  `node -e "for(let i=1;i<=260;i++)console.log('E2E_DWT_LONG_'+i)"`,
  `node -e "process.stdout.write('E2E_DWT_HEAD_'.repeat(20)+'E2E_DWT_TAIL_END')"`,
];

interface ScriptCard {
  key: string | null;
  status: string | null;
  open: boolean;
  firstLine: string;
  command: string;
  statusWord: string;
  statusFailed: boolean;
  statusTitle: string | null;
  result: string;
  peek: { text: string; error: boolean }[];
}

let sessionId = "";
let runId = "";
let cardsBeforeReload: ScriptCard[] = [];

function paneSelector() {
  return `[data-testid="workflow-workspace-pane"][data-workflow-run-id="${runId}"]`;
}

/** Read out every card's visible material in the panel (using textContent: getText may be an empty string during the entry animation). */
function readScriptCards(): Promise<ScriptCard[]> {
  return browser.execute((selector: string) => {
    const pane = document.querySelector<HTMLElement>(selector);
    if (!pane) return [];
    const text = (element: Element | null | undefined) =>
      (element?.textContent ?? "").replace(/\s+/g, " ").trim();
    return Array.from(
      pane.querySelectorAll<HTMLElement>('[data-testid="workflow-workspace-card"]'),
    ).map((card) => {
      const status = card.querySelector<HTMLElement>('[data-testid="workflow-workspace-status"]');
      const peek = card.querySelector<HTMLElement>('[data-testid="workflow-workspace-peek"]');
      return {
        key: card.dataset.cardKey ?? null,
        status: card.dataset.status ?? null,
        open: card.dataset.open === "true",
        // The middle column's first row: verb + command line.
        firstLine: text(card.children[1]?.firstElementChild),
        command: card.querySelector("code")?.textContent ?? "",
        statusWord: text(status),
        statusFailed: status?.dataset.failed === "true",
        statusTitle: status?.getAttribute("title") ?? null,
        result: text(card.querySelector('[data-testid="workflow-workspace-result"]')),
        peek: Array.from(peek?.children ?? []).map((line) => ({
          text: line.textContent ?? "",
          error: line.classList.contains("text-destructive"),
        })),
      };
    });
  }, paneSelector());
}

/** Wait for all four cards drawn and every collapsed card's peek fetched (a peek fetches its body only when the card scrolls into view; an expanded card has no peek). */
async function waitForSettledCards(timeoutMsg: string): Promise<ScriptCard[]> {
  let cards: ScriptCard[] = [];
  await browser.waitUntil(
    async () => {
      cards = await readScriptCards();
      return (
        cards.length === 4 &&
        cards.every((card) => card.status === "completed" && (card.open || card.peek.length > 0))
      );
    },
    { timeout: 60000, timeoutMsg: `${timeoutMsg}；最后一次读到 ${JSON.stringify(cards)}` },
  );
  return cards;
}

/** Clicking a card's result row toggles expansion: the card's dead center may land on the peek, and clicks inside the peek do not collapse (docs, "Cards"). */
async function toggleCard(index: number) {
  const card = (await $(paneSelector()).$$('[data-testid="workflow-workspace-card"]'))[index]!;
  await card.$('[data-testid="workflow-workspace-result"]').click();
  return card;
}

/** An expanded card: wait for the body to be fetched (the footer appears), then read the body, the stderr section, the footer and the truncation note. */
async function readCardBody(index: number) {
  let body: {
    text: string;
    stdout: string;
    stderr: string | null;
    footer: string;
    note: string | null;
  } | null = null;
  await browser.waitUntil(
    async () => {
      body = await browser.execute(
        (selector: string, position: number) => {
          const card = document.querySelectorAll(
            `${selector} [data-testid="workflow-workspace-card"]`,
          )[position];
          const root = card?.querySelector('[data-testid="workflow-workspace-card-body"]');
          const footer = root?.querySelector('[data-testid="workflow-workspace-card-footer"]');
          if (!root || !footer) return null;
          // The body's stdout is the first <pre> after the command line, outside the stderr section.
          const stdout = Array.from(root.querySelectorAll("pre")).find(
            (pre) =>
              !pre.closest('[data-testid="workflow-workspace-stderr"]') &&
              pre.previousElementSibling?.textContent !== "$",
          );
          const stderr = root.querySelector('[data-testid="workflow-workspace-stderr"] pre');
          return {
            text: root.textContent ?? "",
            stdout: stdout?.textContent ?? "",
            stderr: stderr?.textContent ?? null,
            footer: (footer.textContent ?? "").replace(/\s+/g, " ").trim(),
            note: footer.querySelector("p")?.textContent ?? null,
          };
        },
        paneSelector(),
        index,
      );
      return body !== null;
    },
    { timeout: 30000, timeoutMsg: `第 ${index + 1} 张卡的正文没有取回` },
  );
  return body!;
}

/** Open the script transcript from the run card's "检查" (check) station (the pill's accessible name is "打开 {phase} 处的脚本步骤" - open the script steps at {phase}). */
async function openScriptTranscript() {
  const pill = await $(`${RUN_DIGEST}[data-workflow-run-id="${runId}"]`).$(
    'button[data-testid="workflow-agent-pill"][aria-label="打开 检查 处的脚本步骤"]',
  );
  await pill.waitForClickable({ timeout: 60000 });
  await pill.click();
  await $(paneSelector()).waitForDisplayed({ timeout: 30000 });
}

/** Renderer reload: Host and CLI untouched, only a fresh renderer (the body cache is cleared with it). */
async function reloadRenderer() {
  await browser.refresh();
  const login = $(`[data-testid="${TID_LOGIN_USE_API_KEY_BUTTON}"]`);
  const task = $(`[data-testid="${testId(TID_TASK_ITEM, sessionId)}"]`);
  await browser.waitUntil(async () => (await login.isDisplayed()) || (await task.isExisting()), {
    timeout: 60000,
    timeoutMsg: "renderer 重载后既没有登录页也没有任务项",
  });
  if (await login.isDisplayed()) await loginWithApiKey();
  // The pinned language lives only in memory; the new renderer must be pinned again.
  await pinE2ELocale("zh-CN");
  if ((await getV4PaneSnapshot()).sessionId !== sessionId) {
    await selectV4TaskById(sessionId, 60000);
  }
  await waitForV4Pane(
    (snapshot) => snapshot.sessionId === sessionId,
    `没有重新打开会话 ${sessionId}`,
    60000,
  );
}

describe("动态工作流 · 脚本 transcript", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWT-01 从「检查」站的脚本药丸打开 tab：表头写 run 名与运行中，一章四张命令卡按执行顺序，log 不成卡；成功卡 peek 末三行、展开有 $ 命令行与 Copy；失败卡退出码 3 标红、stderr 单独成段", async function () {
    this.timeout(300000);
    await sendV4Prompt("E2E_DWT_START 用工作流跑几条检查命令，再让子代理复核。");
    await waitForV4PermissionDialog();
    await approveV4Permission();
    await browser.waitUntil(
      async () =>
        (await getLatestUpstreamToolResultByToolCallId("toolu_dwt_create"))?.isError === false,
      { timeout: 60000, timeoutMsg: "CreateWorkflow 未执行成功" },
    );
    const toolResult = await getLatestUpstreamToolResultByToolCallId("toolu_dwt_create");
    const launched = /started in the background with ID: (\S+?)\./.exec(toolResult?.content ?? "");
    expect(launched).not.toBeNull();
    runId = launched![1]!;
    await waitForV4AssistantMessageContaining("E2E_DWT_STARTED", 60000);
    sessionId = (await getV4PaneSnapshot()).sessionId ?? "";
    expect(sessionId).not.toBe("draft");

    // The run is parked at stage two: the reviewer's answer suspended, all four commands already finished.
    const digest = await $(`${RUN_DIGEST}[data-workflow-run-id="${runId}"]`);
    await digest.waitForDisplayed({ timeout: 120000 });
    await browser.waitUntil(
      async () =>
        (await digest.$$('[data-testid="workflow-agent-pill"][data-agent-status="running"]')
          .length) === 1,
      { timeout: 120000, timeoutMsg: "复核员没有进入运行态" },
    );

    await openScriptTranscript();
    const pane = $(paneSelector());
    await expect(pane.$('[data-testid="workflow-workspace-title"]')).toHaveText(RUN_NAME);
    await expect(pane.$('[data-testid="workflow-workspace-run-status"]')).toHaveText("运行中");

    const cards = await waitForSettledCards("面板没有画出四张已结束的命令卡");
    // One card per world.run, in admission order; `log` has no station, does not enter the journal, and forms no card.
    expect(cards.map((card) => card.command)).toEqual(COMMANDS);
    for (const card of cards) {
      expect(card.firstLine.startsWith("已执行")).toBe(true);
      expect(card.firstLine).not.toContain("E2E_DWT_LOG");
    }
    // Chapter: consecutive cards of the same stage form one chapter, the chapter header being the stage name and "4 步" (4 steps); the second header row counts stages, steps and duration.
    const chapters = await pane.$$('[data-testid="workflow-workspace-chapter"]');
    expect(chapters).toHaveLength(1);
    const chapterText = await chapters[0]!.getText();
    expect(chapterText).toContain("检查");
    expect(chapterText).toContain("4 步");
    const summary = await pane.$('[data-testid="workflow-workspace-summary"]').getText();
    expect(summary).toContain("1 个阶段");
    expect(summary).toContain("4 步");

    // Success card: exit code 0 in green; collapsed, the peek is stdout's last three non-empty lines.
    const [ok, bad] = cards;
    expect(ok!.statusWord).toBe("退出码 0");
    expect(ok!.statusFailed).toBe(false);
    expect(ok!.peek.map((line) => line.text)).toEqual([
      "E2E_DWT_OK_2",
      "E2E_DWT_OK_3",
      "E2E_DWT_OK_4",
    ]);
    // Failure card: the non-zero exit is the value, the status word "退出码 3" (exit code 3) in red, hover gives the command line; when stdout is empty the peek takes stderr,
    // with error-like lines in red. The result row's byte count is stdout's 0 B.
    expect(bad!.statusWord).toBe("退出码 3");
    expect(bad!.statusFailed).toBe(true);
    expect(bad!.statusTitle).toBe(COMMANDS[1]);
    expect(bad!.result).toContain("0 B");
    expect(bad!.peek).toEqual([{ text: "Error: E2E_DWT_BAD config missing", error: true }]);

    // Expand a success card: `$ command line`, stdout, the footer "退出码 0" (exit code 0) and Copy; no stderr section and no truncation note.
    await toggleCard(0);
    const okBody = await readCardBody(0);
    expect(okBody.text).toContain(`$${COMMANDS[0]}`);
    expect(okBody.stdout).toBe(OK_STDOUT);
    expect(okBody.stderr).toBeNull();
    expect(okBody.footer).toContain("退出码 0");
    expect(okBody.note).toBeNull();
    // Once expanded, the peek yields to the body.
    expect((await readScriptCards())[0]!.peek).toEqual([]);
    // Copy copies stdout; clicks inside the body do not collapse the card.
    await browser.electron.execute((electron) => electron.clipboard.clear());
    const copy = (await pane.$$('[data-testid="workflow-workspace-card"]'))[0]!.$(
      '[data-testid="workflow-workspace-copy"]',
    );
    await copy.click();
    // "已复制" (copied) stays only 1.5 s: wait for it first, then verify the clipboard.
    await expect(copy).toHaveText(expect.stringContaining("已复制"));
    // Failure reason: the Windows system clipboard stores plain-text LF as CRLF, so it reads back as `\r\n`; what the app wrote
    // is still the verbatim stdout. Compare after LF normalization; the assertion is still "what was copied is the verbatim stdout".
    let clipboardText = "";
    await browser
      .waitUntil(
        async () => {
          clipboardText = await browser.electron.execute((electron) =>
            electron.clipboard.readText(),
          );
          return clipboardText.replaceAll("\r\n", "\n") === OK_STDOUT;
        },
        { timeout: 10000, timeoutMsg: "Copy 没有把 stdout 写进剪贴板" },
      )
      .catch((error: unknown) => {
        throw new Error(`Copy 没有把 stdout 写进剪贴板: ${JSON.stringify(clipboardText)}`, {
          cause: error,
        });
      });
    expect((await readScriptCards())[0]!.open).toBe(true);

    // Expand a failure card: with no stdout it does not write "没有输出" (no output), stderr sits in its own section; the footer "退出码 3" (exit code 3).
    await toggleCard(1);
    const badBody = await readCardBody(1);
    expect(badBody.text).toContain(`$${COMMANDS[1]}`);
    expect(badBody.stderr).toBe("Error: E2E_DWT_BAD config missing\n");
    expect(badBody.text).not.toContain("没有输出");
    expect(badBody.footer).toContain("退出码 3");
  });

  it("DWT-02 长输出：peek 是最后三行，展开只画前 200 行并写截断说明；tail 模式的卡写的是保留下来的 16 B，正文只有尾巴", async function () {
    this.timeout(120000);
    if (!runId) throw new Error("DWT-01 没有留下 run");
    const cards = await readScriptCards();
    const [, , long, tail] = cards;

    // 260 lines of stdout: the peek takes the last three non-empty lines; the result row writes stdout's byte count (4312 B).
    expect(long!.statusWord).toBe("退出码 0");
    expect(long!.peek.map((line) => line.text)).toEqual([
      "E2E_DWT_LONG_258",
      "E2E_DWT_LONG_259",
      "E2E_DWT_LONG_260",
    ]);
    expect(long!.result).toContain("4.2 KB");
    await toggleCard(2);
    const longBody = await readCardBody(2);
    const shown = longBody.stdout.split("\n");
    expect(shown).toHaveLength(200);
    expect(shown[0]).toBe("E2E_DWT_LONG_1");
    expect(shown[199]).toBe("E2E_DWT_LONG_200");
    expect(longBody.stdout).not.toContain("E2E_DWT_LONG_201");
    expect(longBody.note).toMatch(
      /^只显示前 200 行（共 [\d.]+ (B|KB)）；完整结果仍在 journal 里。$/,
    );

    // `output: { tail: 16 }`: the process printed 276 bytes, the journal stores only the last 16, and the card reads 16 B.
    expect(tail!.statusWord).toBe("退出码 0");
    expect(tail!.result).toContain("16 B");
    expect(tail!.peek.map((line) => line.text)).toEqual(["E2E_DWT_TAIL_END"]);
    await toggleCard(3);
    const tailBody = await readCardBody(3);
    expect(tailBody.stdout).toBe("E2E_DWT_TAIL_END");
    expect(tailBody.note).toBeNull();
    expect(tailBody.footer).toContain("16 B");
  });

  it("DWT-03 run 结束后表头转为已完成；子代理 transcript 里 ask 正文之外的引擎尾注折进默认收起的披露；renderer 重载后重开 tab，从 journal 画出同样的卡与正文", async function () {
    this.timeout(300000);
    if (!runId || !sessionId) throw new Error("DWT-01 没有留下会话与 run");
    await releaseControlledReplay(HELD_AGENT_FIXTURE);
    const digest = $(`${RUN_DIGEST}[data-workflow-run-id="${runId}"]`);
    await browser.waitUntil(
      async () => (await digest.getAttribute("data-workflow-run-status")) === "completed",
      { timeout: 120000, timeoutMsg: "run 没有到达完成态" },
    );
    // The panel subscribes to the parent session projection: the run's status word follows.
    await expect($(paneSelector()).$('[data-testid="workflow-workspace-run-status"]')).toHaveText(
      "已完成",
    );
    await waitForV4AssistantMessageContaining("E2E_DWT_DONE", 120000);
    // Collapse the cards expanded in the previous two cases and the peeks come back: the post-reload expanded-state memory is empty, so the comparison is against the same collapsed look.
    for (const [index, card] of (await readScriptCards()).entries()) {
      if (card.open) await toggleCard(index);
    }
    cardsBeforeReload = await waitForSettledCards("完成后面板的四张卡没有停在已结束");
    expect(cardsBeforeReload.every((card) => !card.open && card.peek.length > 0)).toBe(true);

    // Subagent transcript: the bubble body is the instruction the script wrote (with world.run's exit code), and the quality footnote folds into
    // "工作流引擎附加说明" (workflow engine addendum), collapsed by default; expanded, the leading `---` is stripped and it shows monospace.
    let opened = false;
    for (const pill of await digest.$$(
      '[data-testid="workflow-agent-pill"][data-agent-open="true"]',
    )) {
      if ((await pill.getText()).includes("复核员")) {
        await pill.click();
        opened = true;
        break;
      }
    }
    expect(opened).toBe(true);
    const readBubble = () =>
      browser.execute(() => {
        const bubble = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-session-id^="sess_dwf-"] [data-v4-user-input-bubble="true"]',
          ),
        ).find((element) => (element.textContent ?? "").includes("E2E_DWT_TASK"));
        if (!bubble) return null;
        const fold = bubble.querySelector<HTMLElement>('[data-v4-user-input-epilogue="true"]');
        const toggle = fold?.querySelector<HTMLButtonElement>("button");
        const body = fold?.querySelector<HTMLElement>('[data-v4-user-input-epilogue-body="true"]');
        return {
          text: bubble.textContent ?? "",
          label: toggle?.textContent ?? null,
          expanded: toggle?.getAttribute("aria-expanded") ?? null,
          body: body?.textContent ?? null,
        };
      });
    let bubble: Awaited<ReturnType<typeof readBubble>> = null;
    await browser.waitUntil(
      async () => {
        bubble = await readBubble();
        return bubble !== null && bubble.label !== null;
      },
      {
        timeout: 60000,
        timeoutMsg: `子代理 transcript 没有画出带尾注披露的 ask 气泡；最后一次读到 ${JSON.stringify(bubble)}`,
      },
    );
    expect(bubble!.text).toContain("E2E_DWT_TASK 依据两条检查的退出码 0 与 3 给出一句结论。");
    expect(bubble!.label).toBe("工作流引擎附加说明");
    expect(bubble!.expanded).toBe("false");
    expect(bubble!.body).toBeNull();
    expect(bubble!.text).not.toContain("Standard for this result");
    await browser.execute(() => {
      const bubble = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-session-id^="sess_dwf-"] [data-v4-user-input-bubble="true"]',
        ),
      ).find((element) => (element.textContent ?? "").includes("E2E_DWT_TASK"));
      bubble
        ?.querySelector<HTMLButtonElement>('[data-v4-user-input-epilogue="true"] button')
        ?.click();
    });
    await browser.waitUntil(async () => (await readBubble())?.body != null, {
      timeout: 10000,
      timeoutMsg: "点开披露后没有出现尾注正文",
    });
    const epilogue = (await readBubble())!.body!;
    expect(epilogue.startsWith("Standard for this result:")).toBe(true);
    expect(epilogue).toContain("call `escalate`");

    // Cold read: the renderer reload cleared the body cache and expanded-state memory; reopening the tab rereads both the list and bodies from the journal.
    await reloadRenderer();
    await openScriptTranscript();
    const cardsAfterReload = await waitForSettledCards("重载后面板没有画出四张已结束的命令卡");
    expect(cardsAfterReload).toEqual(cardsBeforeReload);
    await toggleCard(1);
    const badBody = await readCardBody(1);
    expect(badBody.stderr).toBe("Error: E2E_DWT_BAD config missing\n");
    expect(badBody.footer).toContain("退出码 3");
  });
});
