import { join } from "node:path";
import { clearAppData, pinE2ELocale } from "#e2e/helpers/desktop-app";
import { readDynamicWorkflowGrayMockStatus } from "#e2e/helpers/dynamic-workflow-gray";
import {
  hasV4PermissionDialog,
  prepareV4ConversationE2E,
  sendV4Prompt,
  startNewV4Draft,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
  waitForV4PermissionDialogInComposerDock,
} from "#e2e/helpers/v4-conversation";
import {
  getLatestUpstreamToolResultByToolCallId,
  type UpstreamToolResultSnapshot,
} from "#e2e/helpers/conversation-session-network";
import { isOutsideClosedHistory, openClosedHistoryFolds } from "#e2e/helpers/v4-history-folds";

// Scripts that fail to compile, the skill gate and draft files (docs/dynamic-workflow/launch.md, "Failures that never reach the
// window", "Script files"; docs/dynamic-workflow/authoring.md, "The skill gate"; appearance in
// docs/dynamic-workflow/presentation.md「Compiler feedback」）。
//
// The filename carries `gray-always-on`: the config mock gateway issues alwaysOn by filename, and only then are the workflow tools in the toolset.
// case-local replay pins only the model's Skill / Write / Edit / CreateWorkflow choices and wrap-up text; real Skill
// loading, skill gate, compile, draft persistence, draft confirmation-free, confirmation dialog and replies all go through the product chain. Confirmation dialogs uniformly reject wrap-up,
// no run starts. Each it opens a new session: whether the skill is loaded is judged per session history.
const WORKFLOW_BLOCK = '[data-workflow-permission-block="true"]';
const RUN_DIGEST = '[data-workflow-run-digest="true"]';
// Fix reason: the draft path the CLI hands to the model is a platform-native relative path, `.spark\workflow-drafts\...` on Windows;
// the old constant hardcoded `/`, so the diagnostic line prefix and NOTE matched nothing on Windows. Here the expected value is built with the platform separator.
const INLINE_DRAFT = join(".spark", "workflow-drafts", "E2E_DWE_INLINE.dwf.ts");
const PATH_DRAFT = join(".spark", "workflow-drafts", "e2e-dwe-path.dwf.ts");
const FEEDBACK_LEDE = "类型检查未通过，脚本未运行；反馈已交回模型，由它修改后重新提交。";

const triggerOf = (toolCallId: string) => `[data-testid="tool-summary-trigger-${toolCallId}"]`;

interface DraftRowState {
  text: string;
  ordinal: string | null;
  status: string | null;
  lamp: string | null;
}

interface FeedbackCardState {
  title: string;
  count: string;
  lede: string;
  lines: string[];
  hasScript: boolean;
}

/** Wait for the confirmation window to enter the composer dock, drawn for this exact call (recognized by workflow name). */
async function waitForWorkflowWindow(name: string) {
  await waitForV4PermissionDialogInComposerDock(120000);
  await browser.waitUntil(
    async () =>
      browser.execute(
        (selector: string, expected: string) =>
          document.querySelector<HTMLElement>(selector)?.innerText.includes(expected) ?? false,
        WORKFLOW_BLOCK,
        name,
      ),
    { timeout: 30000, timeoutMsg: `确认窗没有画出工作流 ${name}` },
  );
}

/** Rejecting the confirmation window: when unselected the first click only selects, a second click answers, so click until the window closes. */
async function rejectWorkflowWindow() {
  const clickReject = () =>
    browser.execute(() => {
      const option = document.querySelector<HTMLButtonElement>(
        '[data-v4-composer-dock="true"] [role="listbox"] button[role="option"][data-permission-option-kind="rejectOnce"]',
      );
      option?.click();
      return Boolean(option);
    });
  expect(await clickReject()).toBe(true);
  await browser.waitUntil(
    async () => {
      if (!(await hasV4PermissionDialog())) return true;
      await clickReject();
      return false;
    },
    { timeout: 15000, timeoutMsg: "选了拒绝后确认窗没有关闭" },
  );
}

async function waitForToolResult(toolCallId: string): Promise<UpstreamToolResultSnapshot> {
  let result: UpstreamToolResultSnapshot | null = null;
  await browser.waitUntil(
    async () => {
      result = await getLatestUpstreamToolResultByToolCallId(toolCallId);
      return result !== null;
    },
    { timeout: 60000, timeoutMsg: `${toolCallId} 的工具结果没有回到模型请求里` },
  );
  return result as unknown as UpstreamToolResultSnapshot;
}

async function waitForTurnIdle(timeoutMsg: string) {
  await waitForV4Pane((pane) => !pane.canStop, timeoutMsg, 60000);
}

// "No confirmation window pops up" is a negative over a period of time: install the observer before sending and count how many times a permission dialog goes from absent to present,
// never sampling with a fixed wait. If Write / Edit / the failing-to-compile submission ever popped a window, the count would exceed 1 by the real workflow confirmation window.
async function watchPermissionDialogs() {
  await browser.execute(() => {
    const probe = window as Window & {
      __dweDialogs?: number;
      __dweObserver?: MutationObserver;
    };
    probe.__dweObserver?.disconnect();
    probe.__dweDialogs = 0;
    const seen = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[role="listbox"]')).some((element) => {
        const label = (element.getAttribute("aria-label") ?? "").trim();
        return label === "Permission required" || label === "需要权限";
      });
    let present = seen();
    const observer = new MutationObserver(() => {
      const now = seen();
      if (now && !present) probe.__dweDialogs = (probe.__dweDialogs ?? 0) + 1;
      present = now;
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    probe.__dweObserver = observer;
  });
}

function permissionDialogCount(): Promise<number> {
  return browser.execute(() => (window as Window & { __dweDialogs?: number }).__dweDialogs ?? 0);
}

// A finished round's tool rows live in the "processed" collapse (collapsed by default), while a still-running round is drawn directly on the timeline.
// If the row is not in the DOM, expand all collapsed folds until it appears.
async function revealToolRow(toolCallId: string) {
  const row = $(triggerOf(toolCallId));
  await browser.waitUntil(
    async () => {
      if (await isOutsideClosedHistory(triggerOf(toolCallId))) return true;
      await openClosedHistoryFolds();
      return false;
    },
    { timeout: 30000, timeoutMsg: `工具行没有出现：${toolCallId}` },
  );
  await browser.execute((selector: string) => {
    document.querySelector(selector)?.scrollIntoView({ block: "center" });
  }, triggerOf(toolCallId));
  return row;
}

/** Each slot on the row: getText may be empty during the collapse animation, so always read textContent. */
function readDraftRow(toolCallId: string): Promise<DraftRowState | null> {
  return browser.execute((selector: string) => {
    const trigger = document.querySelector<HTMLElement>(selector);
    if (!trigger) return null;
    const read = (testId: string) =>
      trigger.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.textContent?.trim() ?? null;
    return {
      text: (trigger.textContent ?? "").replace(/\s+/g, " ").trim(),
      ordinal: read("workflow-draft-ordinal"),
      // Fix reason: the status slot is now two spans, "待修正" (to be fixed) and "未运行" (not run), separated by gap-2 (no more middle dot),
      // and textContent would concatenate the two segments directly; read per child node and join with a space, matching the two text segments the user sees.
      status: (() => {
        const status = trigger.querySelector<HTMLElement>('[data-testid="workflow-draft-status"]');
        if (!status) return null;
        return Array.from(status.children)
          .map((child) => child.textContent?.trim() ?? "")
          .filter(Boolean)
          .join(" ");
      })(),
      lamp:
        trigger
          .querySelector<HTMLElement>('[data-testid="workflow-draft-lamp"]')
          ?.getAttribute("data-draft-lamp") ?? null,
    };
  }, triggerOf(toolCallId));
}

async function waitForDraftRow(
  toolCallId: string,
  accept: (row: DraftRowState) => boolean,
  timeoutMsg: string,
): Promise<DraftRowState> {
  await revealToolRow(toolCallId);
  let last: DraftRowState | null = null;
  await browser
    .waitUntil(
      async () => {
        last = await readDraftRow(toolCallId);
        return last !== null && accept(last);
      },
      { timeout: 30000 },
    )
    .catch((error: unknown) => {
      throw new Error(`${timeoutMsg}；最后读到 ${JSON.stringify(last)}`, { cause: error });
    });
  return last as unknown as DraftRowState;
}

/** Expand the feedback row and read the compile feedback card under it. */
async function openFeedbackCard(toolCallId: string): Promise<FeedbackCardState> {
  await revealToolRow(toolCallId);
  const readCard = () =>
    browser.execute((selector: string) => {
      const trigger = document.querySelector<HTMLElement>(selector);
      const root = trigger?.parentElement;
      const card = root?.querySelector<HTMLElement>('[data-testid="workflow-compiler-feedback"]');
      if (!trigger || !root || !card) return null;
      const read = (testId: string) =>
        card.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
      return {
        title: read("workflow-compiler-feedback-title"),
        count: read("workflow-compiler-feedback-count"),
        lede: read("workflow-compiler-feedback-lede"),
        lines: Array.from(
          card.querySelectorAll<HTMLElement>('[data-testid="workflow-compiler-feedback-line"]'),
        )
          // Coordinates, body and code are three adjacent elements, and textContent would glue them together: read each one and join with spaces.
          .map((line) =>
            Array.from(line.children)
              .map((part) => (part.textContent ?? "").replace(/\s+/g, " ").trim())
              .join(" "),
          ),
        hasScript: Boolean(root.querySelector('[data-testid="workflow-script-codeblock"]')),
      };
    }, triggerOf(toolCallId));
  let card: FeedbackCardState | null = null;
  await browser.waitUntil(
    async () => {
      card = await readCard();
      if (card) return true;
      await browser.execute((selector: string) => {
        // Fix reason: after a round ends the assistant history is collapsed by default, and the expanded state also resets to default when the group key changes;
        // with only one expand in revealToolRow, the group may collapse again while the card is being read (measured: open=false, tool row not in DOM).
        // Each round re-opens the collapsed history the way a user would, then expands the feedback row.
        for (const history of document.querySelectorAll<HTMLElement>(
          '[data-testid^="chat-assistant-history-trigger-"][data-history-open="false"]',
        )) {
          history.click();
        }
        const trigger = document.querySelector<HTMLElement>(selector);
        if (trigger?.getAttribute("aria-expanded") !== "true") trigger?.click();
      }, triggerOf(toolCallId));
      return false;
    },
    { timeout: 30000, timeoutMsg: `${toolCallId} 展开后没有编译反馈卡` },
  );
  return card as unknown as FeedbackCardState;
}

/** The model-facing diagnostic line: `{path}:L{line}:C{column} {message}`. */
function modelDiagnosticLines(content: string, path: string): string[] {
  return content.split("\n").filter((line) => line.startsWith(`${path}:L`));
}

describe("动态工作流 · 编译反馈、技能门与草稿文件", () => {
  before(async () => {
    await prepareV4ConversationE2E();
    // Assert the Chinese copy: the UI language is pinned, not following the host system language (English by default in the container).
    await pinE2ELocale("zh-CN");
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DWE-01 内联脚本编不过：不弹窗，行显示编译反馈，诊断按草稿文件行交回模型；下一轮直接改草稿再按 path 重提，确认窗出现", async function () {
    this.timeout(300000);
    expect((await readDynamicWorkflowGrayMockStatus()).scenario).toBe("alwaysOn");

    await startNewV4Draft();
    await watchPermissionDialogs();
    await sendV4Prompt("E2E_DWE_INLINE 用工作流检查一下仓库");

    // The model's next request carries the diagnostics: the draft is persisted, the diagnostic line names the draft file, and the NOTE tells it to fix the file and resubmit by path.
    const result = await waitForToolResult("toolu_dwe_inline_create");
    const diagnostics = modelDiagnosticLines(result.content, INLINE_DRAFT);
    expect(result.content).toContain("The workflow script has errors:");
    // Three agents share the same name: the analyzer reports one 9005 at each of the two later spots (analyzer rules do not run when TypeScript has errors, so the script only commits this class of error).
    expect(diagnostics).toHaveLength(2);
    expect(diagnostics[0]).toMatch(
      /:L3:C\d+ two actors are named "E2E_DWE_REVIEWER" \(the first is on line 2\)/,
    );
    expect(diagnostics[1]).toMatch(
      /:L4:C\d+ two actors are named "E2E_DWE_REVIEWER" \(the first is on line 2\)/,
    );
    expect(result.content).toContain(
      `NOTE: The workflow was NOT executed. The script is saved at ${INLINE_DRAFT}. Edit that file in place and resubmit with \`path: "${INLINE_DRAFT}"\``,
    );
    await waitForV4AssistantMessageContaining("E2E_DWE_INLINE_DONE", 60000);
    await waitForTurnIdle("编译反馈之后 turn 没有收口");

    // A script that fails to compile pops no window in any mode, and starts no run.
    expect(await permissionDialogCount()).toBe(0);
    expect(await $(RUN_DIGEST).isExisting()).toBe(false);

    // Row: kind word "工作流草稿" (workflow draft), draft 1, "n 处待修正 未运行" (n to fix, not run), the latest draft's lamp in warning color (open).
    const count = diagnostics.length;
    const row = await waitForDraftRow(
      "toolu_dwe_inline_create",
      (state) => state.status !== null,
      "编译反馈行没有画出状态词",
    );
    expect(row.text).toContain("工作流草稿");
    expect(row.text).toContain("E2E_DWE_INLINE");
    expect(row.ordinal).toBe("第 1 稿");
    expect(row.status).toBe(`${count} 处待修正 未运行`);
    expect(row.lamp).toBe("open");

    // Expanded: script + compile feedback card (title, count, that sentence, per-item diagnostics; analyzer's own codes written as "规则 n" (rule n), not TSn).
    const card = await openFeedbackCard("toolu_dwe_inline_create");
    expect(card.hasScript).toBe(true);
    expect(card.title).toBe("编译反馈");
    expect(card.count).toBe(`${count} 条`);
    expect(card.lede).toBe(FEEDBACK_LEDE);
    expect(card.lines).toHaveLength(count);
    expect(card.lines[0]).toMatch(/^L3:C\d+ two actors are named "E2E_DWE_REVIEWER".*规则 9005$/);
    expect(card.lines[1]).toMatch(/^L4:C\d+ two actors are named "E2E_DWE_REVIEWER".*规则 9005$/);

    // Next round: the model directly Edits the inline draft (no Read), resubmitting by path; the first window to appear is the workflow confirmation window.
    await sendV4Prompt("E2E_DWE_INLINE_FIX 按反馈修改草稿后重新提交");
    await waitForWorkflowWindow("E2E_DWE_INLINE_FIXED");
    expect(await permissionDialogCount()).toBe(1);
    // An inline draft counts as a file the model wrote: Edit does not require a prior Read.
    const edit = await waitForToolResult("toolu_dwe_inline_edit");
    expect(edit.isError).toBe(false);
    expect(edit.content).toContain("E2E_DWE_INLINE.dwf.ts");

    // With a newer row in the same lineage, the old feedback row's lamp fades to neutral (settled), everything else unchanged.
    const superseded = await waitForDraftRow(
      "toolu_dwe_inline_create",
      (state) => state.lamp === "settled",
      "有了更新的一稿后旧反馈行的灯没有褪色",
    );
    expect(superseded.ordinal).toBe("第 1 稿");
    expect(superseded.status).toBe(`${count} 处待修正 未运行`);

    await rejectWorkflowWindow();
    expect((await waitForToolResult("toolu_dwe_inline_resubmit")).isError).toBe(true);
    await waitForV4AssistantMessageContaining("E2E_DWE_INLINE_FIX_DONE", 60000);
    await waitForTurnIdle("重提的确认窗被拒绝后 turn 没有收口");
    expect(await $(RUN_DIGEST).isExisting()).toBe(false);
  });

  it("DWE-02 技能门：没加载 dynamic-workflows 技能时 CreateWorkflow 被拒（工具错误点名技能），不弹窗；加载技能后同样的调用打开确认窗", async function () {
    this.timeout(240000);
    await startNewV4Draft();
    await watchPermissionDialogs();
    await sendV4Prompt("E2E_DWE_GATE 用工作流检查一下仓库");

    const refused = await waitForToolResult("toolu_dwe_gate_create_1");
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain(
      "CreateWorkflow needs the `dynamic-workflows` skill loaded in this session before it accepts a script.",
    );
    expect(refused.content).toContain('Call the Skill tool with skill "dynamic-workflows" first');
    expect(refused.content).toContain("then call CreateWorkflow again. Nothing was started.");

    // The model resubmits after loading the skill: the first and only window to appear is drawn for the second call.
    await waitForWorkflowWindow("E2E_DWE_GATE_RUN_2");
    expect(await permissionDialogCount()).toBe(1);
    expect(
      await browser.execute(
        (selector: string) => document.querySelector<HTMLElement>(selector)?.innerText ?? "",
        WORKFLOW_BLOCK,
      ),
    ).not.toContain("E2E_DWE_GATE_RUN_1");
    expect((await waitForToolResult("toolu_dwe_gate_skill")).isError).toBe(false);

    // A gate-rejected row has no display: no numbering, no compile feedback drawn.
    const gated = await waitForDraftRow(
      "toolu_dwe_gate_create_1",
      () => true,
      "被技能门拒绝的行没有画出",
    );
    expect(gated.ordinal).toBeNull();
    expect(gated.status).toBeNull();

    await rejectWorkflowWindow();
    expect((await waitForToolResult("toolu_dwe_gate_create_2")).isError).toBe(true);
    await waitForV4AssistantMessageContaining("E2E_DWE_GATE_DONE", 60000);
    await waitForTurnIdle("技能门之后的确认窗被拒绝后 turn 没有收口");
    expect(await $(RUN_DIGEST).isExisting()).toBe(false);
  });

  it("DWE-03 path 草稿：模型在草稿目录写脚本文件、按 path 提交，诊断按文件行（含元数据块）交回、卡上按正文行；改草稿免确认，重提后确认窗出现", async function () {
    this.timeout(240000);
    await startNewV4Draft();
    await watchPermissionDialogs();
    await sendV4Prompt("E2E_DWE_PATH 用工作流检查一下仓库");

    // Write -> CreateWorkflow(path) fails to compile -> Edit -> CreateWorkflow(path): the whole way only the final workflow confirmation window.
    await waitForWorkflowWindow("E2E_DWE_PATH_RUN");
    expect(await permissionDialogCount()).toBe(1);

    expect((await waitForToolResult("toolu_dwe_path_write")).isError).toBe(false);
    // The file's first 3 lines are the metadata block: an error on body line 2 reaches the model as file line 5, pasteable directly into Edit.
    const failed = await waitForToolResult("toolu_dwe_path_create_1");
    const diagnostics = modelDiagnosticLines(failed.content, PATH_DRAFT);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toContain(
      `${PATH_DRAFT}:L5:C7 Type 'string' is not assignable to type 'number'`,
    );
    expect(failed.content).toContain(
      `NOTE: The workflow was NOT executed. The script file is ${PATH_DRAFT}. Edit that file in place and resubmit with \`path: "${PATH_DRAFT}"\``,
    );
    expect((await waitForToolResult("toolu_dwe_path_edit")).isError).toBe(false);

    // Feedback row: draft 1, 1 to fix; with a newer draft already, the lamp has faded. The card's coordinates follow body lines (L2).
    const feedbackRow = await waitForDraftRow(
      "toolu_dwe_path_create_1",
      (state) => state.status !== null && state.lamp === "settled",
      "path 提交的反馈行没有画成被取代的第 1 稿",
    );
    expect(feedbackRow.ordinal).toBe("第 1 稿");
    expect(feedbackRow.status).toBe("1 处待修正 未运行");
    const card = await openFeedbackCard("toolu_dwe_path_create_1");
    expect(card.count).toBe("1 条");
    expect(card.lines).toHaveLength(1);
    expect(card.lines[0]?.startsWith("L2:C7")).toBe(true);
    expect(card.lines[0]?.endsWith("TS2322")).toBe(true);

    // The pending resubmission row: draft 2 of the same lineage in the same turn; while in flight the detail slot reads "第 2 稿" (draft 2).
    const pending = await waitForDraftRow(
      "toolu_dwe_path_create_2",
      (state) => state.ordinal !== null,
      "待确认的重提行没有写稿号",
    );
    expect(pending.ordinal).toBe("第 2 稿");
    expect(pending.text).toContain("工作流待确认");
    expect(pending.status).toBeNull();

    await rejectWorkflowWindow();
    expect((await waitForToolResult("toolu_dwe_path_create_2")).isError).toBe(true);
    await waitForV4AssistantMessageContaining("E2E_DWE_PATH_DONE", 60000);
    await waitForTurnIdle("path 重提的确认窗被拒绝后 turn 没有收口");
    expect(await $(RUN_DIGEST).isExisting()).toBe(false);
  });
});
