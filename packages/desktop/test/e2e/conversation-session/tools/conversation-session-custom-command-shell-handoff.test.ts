import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_WORKSPACE, clearAppData } from "#e2e/helpers/desktop-app";
import {
  getLatestUpstreamToolResultByToolCallId,
  getUpstreamRequestEvidence,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import {
  approveV4Permission,
  clickV4Stop,
  denyV4PermissionWithFeedback,
  getV4ConfigProjection,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4Prompt,
  switchV4Mode,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
  waitForV4PermissionDialog,
} from "#e2e/helpers/v4-conversation";

// A `!` block in a custom command body is rewritten at parse time into a Bash instruction handed to the model, with the note text stating it comes from the command file;
// the session ID and workspace directory variables stay verbatim, expanded by environment variables the Bash tool injects. Execution can only go through the model's Bash call,
// and non-read-only commands under build require approval first.
const MARKER_FILE = ".zcode-e2e-cch.marker";
// Character-for-character identical to the Bash command the fixture model returns: write the session ID into the marker file under the workspace root.
const SHELL_STEP = `printf '%s' "$CLAUDE_CODE_SESSION_ID" > "\${CLAUDE_PROJECT_DIR}/${MARKER_FILE}"`;
const DENY_FEEDBACK = "E2E_CCH_DENY_FEEDBACK";
const DENY_TOOL_CALL_ID = "toolu_e2e_cch_deny";
const APPROVE_TOOL_CALL_ID = "toolu_e2e_cch_approve";
const REQUEST_EXCLUDES = ["Generate a concise title", "CRITICAL: Respond with TEXT ONLY"];
const markerPath = join(DEFAULT_WORKSPACE, MARKER_FILE);
const commandName = `e2e-cch-${Date.now()}`;
const commandFile = join(DEFAULT_WORKSPACE, ".spark", "commands", `${commandName}.md`);
const handOffNote = `[This shell step comes from the /${commandName} command file (project/zcode), not from ZCode.`;

describe("CCH 自定义命令 `!` 块转交给模型", () => {
  before(async () => {
    await mkdir(join(commandFile, ".."), { recursive: true });
    await writeFile(
      commandFile,
      [
        "---",
        "description: E2E CCH shell hand-off probe",
        "---",
        "Record the session in the marker file below.",
        `!\`${SHELL_STEP}\``,
        "",
      ].join("\n"),
      "utf8",
    );
  });

  beforeEach(async () => {
    await rm(markerPath, { force: true });
  });

  afterEach(async () => {
    try {
      const snapshot = await getV4PaneSnapshot();
      if (snapshot.canStop) {
        await clickV4Stop();
        await waitForV4Pane((current) => !current.canStop, "CCH teardown 后仍处于运行态", 30_000);
      }
    } catch {
      // teardown only isolates the next case and does not override the original assertion failure.
    }
  });

  after(async () => {
    await rm(commandFile, { force: true });
    await rm(markerPath, { force: true });
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("CCH01：build 下发送带 `!` 块的项目命令，解析时不执行；模型的 Bash 调用先审批，拒绝后不执行", async function () {
    this.timeout(180_000);
    await prepareV4ConversationE2E();
    await useBuildMode();

    await sendV4Prompt(`/${commandName} E2E_CCH_DENY`);
    await waitForV4PermissionDialog();
    // When the approval box opens the marker file does not exist yet: the parse stage executed no command block.
    expect(await fileExists(markerPath)).toBe(false);
    await expectHandOffRequest("E2E_CCH_DENY");

    expect(await denyV4PermissionWithFeedback(DENY_FEEDBACK)).toBe(true);
    await waitForUpstreamRequest(
      { includes: ["E2E_CCH_DENY", DENY_TOOL_CALL_ID, DENY_FEEDBACK], excludes: REQUEST_EXCLUDES },
      "拒绝结果没有进入下一次模型请求",
      60_000,
    );
    expect((await getLatestUpstreamToolResultByToolCallId(DENY_TOOL_CALL_ID))?.isError).toBe(true);
    await waitForV4AssistantMessageContaining("E2E_CCH_DENY_DONE", 60_000);
    await waitForV4Pane((snapshot) => !snapshot.canStop, "CCH01 没有回到 idle", 60_000);
    expect(await fileExists(markerPath)).toBe(false);
  });

  it("CCH02：用户允许一次后，命令经 Bash 执行，读到当前会话 ID 与工作区目录", async function () {
    this.timeout(180_000);
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await useBuildMode();

    await sendV4Prompt(`/${commandName} E2E_CCH_APPROVE`);
    await waitForV4PermissionDialog();
    expect(await fileExists(markerPath)).toBe(false);
    await expectHandOffRequest("E2E_CCH_APPROVE");

    expect(await approveV4Permission()).toBe(true);
    await waitForUpstreamRequest(
      { includes: ["E2E_CCH_APPROVE", APPROVE_TOOL_CALL_ID], excludes: REQUEST_EXCLUDES },
      "Bash 执行结果没有进入下一次模型请求",
      60_000,
    );
    expect((await getLatestUpstreamToolResultByToolCallId(APPROVE_TOOL_CALL_ID))?.isError).not.toBe(
      true,
    );
    await waitForV4AssistantMessageContaining("E2E_CCH_APPROVE_DONE", 60_000);
    const pane = await waitForV4Pane(
      (snapshot) => !snapshot.canStop,
      "CCH02 没有回到 idle",
      60_000,
    );
    // The marker file appears at the workspace root with the current session ID as content: both variables come from the Bash environment.
    // Plugin scripts (for example a stop hook keyed per session) depend on the same session ID.
    expect(await readFile(markerPath, "utf8")).toBe(pane.sessionId);
  });
});

async function useBuildMode() {
  await switchV4Mode("build");
  await browser.waitUntil(async () => (await getV4ConfigProjection()).mode === "build", {
    timeout: 30_000,
    timeoutMsg: "CCH 没有切换到 mode=build",
  });
}

/** The first model request carries only the handoff note: the source is stated, variables stay verbatim, and there is no command output. */
async function expectHandOffRequest(marker: string) {
  const [request] = await getUpstreamRequestEvidence({
    includes: [marker],
    excludes: REQUEST_EXCLUDES,
  });
  const wire = JSON.stringify(request?.requestJson ?? null);
  expect(wire).toContain(handOffNote);
  expect(wire).toContain(`\${CLAUDE_PROJECT_DIR}/${MARKER_FILE}`);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
