import { openStatusCapsule } from "#e2e/helpers/status-capsule";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  TID_AUTOMATIONS_PAGE_TAB,
  TID_CHAT_WORKFLOW_RUN_DIGEST,
  TID_WORKFLOW_ACTION_DELETE,
  TID_WORKFLOW_ACTION_MOVE,
  TID_WORKFLOW_ARTIFACT_CARD,
  TID_WORKFLOW_ARTIFACT_PANE,
  TID_WORKFLOW_CARD,
  TID_WORKFLOW_CARD_MENU,
  TID_WORKFLOW_CARD_RUN,
  TID_WORKFLOW_DETAIL,
  TID_WORKFLOW_DETAIL_DESCRIPTION,
  TID_WORKFLOW_DETAIL_MENU,
  TID_WORKFLOW_DETAIL_PROJECT,
  TID_WORKFLOW_GLOBAL_GROUP,
  TID_WORKFLOW_LAUNCH_ARG,
  TID_WORKFLOW_LAUNCH_DIALOG,
  TID_WORKFLOW_LAUNCH_ERROR,
  TID_WORKFLOW_LAUNCH_FIELDS,
  TID_WORKFLOW_LAUNCH_SUBMIT,
  TID_WORKFLOW_META_SAVE,
  TID_WORKFLOW_MOVE_DIALOG,
  TID_WORKFLOW_MOVE_DIALOG_SUBMIT,
  TID_WORKFLOW_PROJECT_GROUP,
  TID_WORKFLOWS_CREATE_VIA_CHAT,
  TID_WORKFLOWS_EMPTY,
} from "@spark/shared";
import {
  TID_AUTOMATIONS_OPEN,
  TID_CONFIRM_DIALOG_CONFIRM,
  TID_TASK_ITEM,
  TID_V4_TIMELINE,
  testId,
} from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  clickTestIdByDom,
  clickTestIdByWebDriver,
  pinE2ELocale,
  setInputValueByTestIdDom,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import {
  getMessages,
  prepareConversationE2E,
  waitForUserMessageContaining,
} from "#e2e/helpers/conversation-session";
import { getV4ComposerBackgroundWorkCounts } from "#e2e/helpers/v4-conversation";
import { readDynamicWorkflowGrayMockStatus } from "#e2e/helpers/dynamic-workflow-gray";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";

const WORKFLOW_NAME = "release-check";
const WORKFLOWS_DIR = join(DEFAULT_WORKSPACE, ".spark", "workflows");
const WORKFLOW_FILE = join(WORKFLOWS_DIR, `${WORKFLOW_NAME}.dwf.ts`);
const EDITED_DESCRIPTION = "发布前检查（E2E 已编辑）";
// Script body: metadata editing changes only the frontmatter at the top of the file, and this part must be preserved byte for byte (invariant 4).
const SCRIPT = [
  "export default async ({ agent }) => {",
  '  await agent("跑测试并整理发布说明");',
  "};",
  "",
].join("\n");
const SEED = [
  "/* forge-workflow",
  "description: 发布前检查",
  "whenToUse: 准备发版时",
  "args:",
  "  branch:",
  "    type: string",
  "    required: true",
  "*/",
  SCRIPT,
].join("\n");

interface GroupHeaderInfo {
  groupTestId: string | null;
  text: string;
  createTestId: string | null;
}

beforeEach(async () => {
  // Bug cause: the worker defers cleanup, and the automations page and compile-failure dialog of the previous case are still there.
  // First close the dialog and create the task from the default project; the global create entry goes into a project-less draft, which cannot satisfy the preparation flow.
  const launchDialog = $(`[data-testid="${TID_WORKFLOW_LAUNCH_DIALOG}"]`);
  if (await launchDialog.isDisplayed()) {
    await browser.keys("Escape");
    await launchDialog.waitForDisplayed({ reverse: true });
  }
  const automationsOpen = await browser.execute(() =>
    Boolean(document.querySelector("[data-automations-content]")),
  );
  if (automationsOpen) {
    await startDraftFromProject(DEFAULT_WORKSPACE);
  }
});

/**
 * Preparation for each case: only the workspace needs to be ready, no account or model provider is needed.
 * The assertions use Chinese text, so the UI language is pinned right after, not following the host system language (English by default in the container);
 * it must be called after the workspace is ready (before that the renderer has not yet registered __testActions), and called for every case:
 * the after of each describe runs clearAppData, which clears the language setting along with it.
 */
async function prepareHubCase(): Promise<void> {
  await prepareConversationE2E({ skipProvider: true });
  await pinE2ELocale("zh-CN");
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readTestIdText(currentTestId: string): Promise<string | null> {
  return browser.execute((tid) => {
    const element = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
      (item) => item.dataset.testid === tid && item.checkVisibility(),
    );
    return element?.textContent?.trim() ?? null;
  }, currentTestId);
}

async function clickRunSidePaneControl(currentTestId: string): Promise<void> {
  // Bug cause: inactive sidebar pages are still mounted; taking the first item globally by test id would operate on the run of the previous case.
  // Limit to the active tab and click through a real pointer, to avoid hidden controls causing a false pass or polluting other runs.
  const control = $(`[role="tabpanel"][data-state="active"] [data-testid="${currentTestId}"]`);
  await control.waitForClickable();
  await control.click();
}

/**
 * Saved workflows hub "list → details → edit metadata → delete" end to end (docs/dynamic-workflow/launch.md).
 *
 * Touches only the UI + `.spark/workflows/` in the project directory: no prompt sent, no dependence on model replay, so it is deterministic.
 * The cases where "Run" goes through a conversation are filed separately under conversation-session/ (they need a replay provider).
 */
describe("已保存工作流中枢 E2E", () => {
  before(async () => {
    await mkdir(WORKFLOWS_DIR, { recursive: true });
    await writeFile(WORKFLOW_FILE, SEED, "utf-8");
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await rm(WORKFLOWS_DIR, { recursive: true, force: true });
    await clearAppData();
  });

  it("预置的工作流可见，改说明只重写 frontmatter，删除后回到空态", async function () {
    this.timeout(150000);

    // Only a ready workspace is needed to enter the automations page; no account or configured model provider is needed.
    await prepareHubCase();

    const configStatus = await readDynamicWorkflowGrayMockStatus();
    expect(configStatus.mode).toBe("alwaysOn");
    expect(configStatus.configRequests).toBeGreaterThan(0);

    // 1) Open the automations page, and the page title switches to "Workflows".
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, {
      timeoutMsg: "侧栏没有出现自动化入口",
    });
    await clickTestIdByDom(testId(TID_AUTOMATIONS_PAGE_TAB, "workflow"), {
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });

    // 2) The global view is grouped by project: the default workspace (folder name SparkProject) forms its own group, the group header carries the name,
    //    and the "Create via conversation" button in the group carries a test id ending in workspaceKey.
    //    The test id suffix of group / create is workspaceKey (usually = workspacePath locally), but
    //    if resolveWorkspaceKey normalizes a local path (case / trailing slash removal / realpath) the suffix would not equal
    //    DEFAULT_WORKSPACE - so wait and assert only by prefix, without pinning the whole string.
    const readGroupInfo = () =>
      browser.execute(
        (groupPrefix: string, createPrefix: string) => {
          const group = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
            (item) => item.dataset.testid?.startsWith(groupPrefix),
          );
          if (!group) return null;
          const createButton = group.querySelector<HTMLElement>(`[data-testid^="${createPrefix}"]`);
          return {
            groupTestId: group.dataset.testid ?? null,
            text: group.textContent ?? "",
            createTestId: createButton?.dataset.testid ?? null,
          };
        },
        TID_WORKFLOW_PROJECT_GROUP,
        // testId(base, "") = `${base}-`: the prefix of the create button's test id.
        testId(TID_WORKFLOWS_CREATE_VIA_CHAT, ""),
      ) as Promise<GroupHeaderInfo | null>;

    let groupInfo: GroupHeaderInfo | null = null;
    await browser.waitUntil(
      async () => {
        groupInfo = await readGroupInfo();
        return Boolean(groupInfo && groupInfo.createTestId);
      },
      { timeout: 20000, timeoutMsg: "工作流页没有出现默认工作区的项目组" },
    );
    const seen = groupInfo as GroupHeaderInfo | null;
    expect(seen?.groupTestId?.startsWith(TID_WORKFLOW_PROJECT_GROUP)).toBe(true);
    expect(seen?.text).toContain("SparkProject");
    expect(seen?.createTestId?.startsWith(testId(TID_WORKFLOWS_CREATE_VIA_CHAT, ""))).toBe(true);
    expect(seen?.createTestId).toContain("SparkProject");

    // 3) The preset file appears as a card: the name + the description in the frontmatter.
    const cardTestId = testId(TID_WORKFLOW_CARD, WORKFLOW_NAME);
    await waitForTestIdByDom(cardTestId, {
      timeout: 20000,
      timeoutMsg: "工作流列表没有出现预置的 release-check 卡片",
    });
    expect(await readTestIdText(cardTestId)).toContain("发布前检查");

    // 4) Click the card to enter details, edit the description and save.
    await clickTestIdByDom(cardTestId, { timeoutMsg: "无法点击工作流卡片进入详情" });
    await waitForTestIdByDom(TID_WORKFLOW_DETAIL, { timeoutMsg: "没有进入工作流详情页" });

    // 4a) The breadcrumb has only two levels, "Automations › workflow name": a project is not a page, and should not take up a breadcrumb level that cannot be clicked;
    //     the project ownership is written in the small label next to the title.
    await waitForTestIdByDom(TID_WORKFLOW_DETAIL_PROJECT, {
      timeoutMsg: "详情页标题旁没有项目归属小标",
    });
    expect(await readTestIdText(TID_WORKFLOW_DETAIL_PROJECT)).toBe("SparkProject");
    const crumbs = (await browser.execute(() => {
      const nav = document.querySelector('[data-testid="automations-main-drag-region"] nav');
      return nav
        ? Array.from(nav.querySelectorAll("li")).map((item) => ({
            text: item.textContent?.trim() ?? "",
            clickable: item.querySelector("button") !== null,
          }))
        : null;
    })) as { text: string; clickable: boolean }[] | null;
    expect(crumbs).toHaveLength(2);
    expect(crumbs?.[1]?.text).toBe(WORKFLOW_NAME);
    expect(crumbs?.map((crumb) => crumb.clickable)).toEqual([true, false]);

    // 4b) The first-level breadcrumb returns to the list, and the card is still there; click the card again to return to the details.
    await clickTestIdByDom("settings-breadcrumb-section", {
      timeoutMsg: "详情页没有可点的一级面包屑",
    });
    await waitForTestIdByDom(cardTestId, { timeoutMsg: "点一级面包屑后没有回到工作流列表" });
    await clickTestIdByDom(cardTestId, { timeoutMsg: "无法再次点击工作流卡片进入详情" });
    await waitForTestIdByDom(TID_WORKFLOW_DETAIL, { timeoutMsg: "没有再次进入工作流详情页" });

    await setInputValueByTestIdDom(TID_WORKFLOW_DETAIL_DESCRIPTION, EDITED_DESCRIPTION, {
      timeoutMsg: "详情页没有出现说明输入框",
    });
    await clickTestIdByDom(TID_WORKFLOW_META_SAVE, {
      timeoutMsg: "改说明后没有出现「保存元数据」",
    });

    // 5) Disk: the frontmatter is updated, and the script body is unchanged byte for byte.
    await browser.waitUntil(
      async () => (await readFile(WORKFLOW_FILE, "utf-8")).includes(EDITED_DESCRIPTION),
      { timeout: 15000, timeoutMsg: "保存后磁盘文件的说明没有更新" },
    );
    const saved = await readFile(WORKFLOW_FILE, "utf-8");
    expect(saved.startsWith("/* forge-workflow\n")).toBe(true);
    expect(saved.endsWith(`*/\n${SCRIPT}`)).toBe(true);
    expect(saved).toContain("whenToUse: 准备发版时");
    expect(saved).toContain("required: true");

    // 6) Detail page ⋯ menu → delete → second confirmation → back to the empty list state, and the file disappears.
    await clickTestIdByWebDriver(TID_WORKFLOW_DETAIL_MENU, {
      timeoutMsg: "详情页没有「更多操作」菜单",
    });
    await clickTestIdByDom(testId(TID_WORKFLOW_ACTION_DELETE, WORKFLOW_NAME), {
      timeoutMsg: "详情页菜单没有「删除工作流」项",
    });
    await clickTestIdByDom(TID_CONFIRM_DIALOG_CONFIRM, {
      timeoutMsg: "删除二次确认弹窗没有出现",
    });
    await waitForTestIdByDom(TID_WORKFLOWS_EMPTY, {
      timeout: 15000,
      timeoutMsg: "删除后没有回到工作流空态",
    });
    await browser.waitUntil(async () => !(await fileExists(WORKFLOW_FILE)), {
      timeout: 10000,
      timeoutMsg: "删除后磁盘文件仍然存在",
    });
  });
});

// ── Global workflows: pinned "Global" group + moving files from global → project + project → global AI summary (docs/dynamic-workflow/launch.md)──
// E2E_HOME_DIR is set by the wdio config to an isolated directory and written into HOME (wdio.conf.ts:520), and both the app / agent processes inherit it,
// so the agent's os.homedir() resolves here, and the global root = `<E2E_HOME>/.spark/workflows/`.
const E2E_HOME = dirname(DEFAULT_WORKSPACE);
const GLOBAL_WORKFLOW_NAME = "global-note";
const GLOBAL_WORKFLOWS_DIR = join(E2E_HOME, ".spark", "workflows");
const GLOBAL_WORKFLOW_FILE = join(GLOBAL_WORKFLOWS_DIR, `${GLOBAL_WORKFLOW_NAME}.dwf.ts`);
const GLOBAL_PROJECT_WORKFLOWS_DIR = join(DEFAULT_WORKSPACE, ".spark", "workflows");
const GLOBAL_PROJECT_WORKFLOW_FILE = join(
  GLOBAL_PROJECT_WORKFLOWS_DIR,
  `${GLOBAL_WORKFLOW_NAME}.dwf.ts`,
);
// A global workflow with no arguments: "Move to project..." moves the file byte for byte, and the script body must be exactly identical on both ends.
const GLOBAL_SCRIPT = [
  "export default async ({ agent }) => {",
  '  await agent("做一次深度调研");',
  "};",
  "",
].join("\n");
const GLOBAL_SEED = [
  "/* forge-workflow",
  "description: 深度调研（全局）",
  "*/",
  GLOBAL_SCRIPT,
].join("\n");

describe("全局工作流中枢 E2E", () => {
  before(async () => {
    await mkdir(GLOBAL_WORKFLOWS_DIR, { recursive: true });
    await writeFile(GLOBAL_WORKFLOW_FILE, GLOBAL_SEED, "utf-8");
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await rm(GLOBAL_WORKFLOW_FILE, { force: true });
    await rm(GLOBAL_PROJECT_WORKFLOW_FILE, { force: true });
    await clearAppData();
  });

  it("全局组置顶；全局→项目搬文件；项目→全局开新会话发概括提示、文件不动", async function () {
    this.timeout(150000);

    await prepareHubCase();

    // 1) Automations page → "Workflows" tab.
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有出现自动化入口" });
    await clickTestIdByDom(testId(TID_AUTOMATIONS_PAGE_TAB, "workflow"), {
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });

    // 2) The top "Global" group appears, and contains the preset global-note card.
    await waitForTestIdByDom(TID_WORKFLOW_GLOBAL_GROUP, {
      timeout: 20000,
      timeoutMsg: "工作流页没有出现「全局」组",
    });
    const globalCardTestId = testId(TID_WORKFLOW_CARD, GLOBAL_WORKFLOW_NAME);
    await waitForTestIdByDom(globalCardTestId, {
      timeout: 20000,
      timeoutMsg: "「全局」组里没有出现预置的 global-note 卡片",
    });

    // 3) Card ⋯ → "Move to project..." → move dialog → submit.
    await clickTestIdByWebDriver(testId(TID_WORKFLOW_CARD_MENU, GLOBAL_WORKFLOW_NAME), {
      timeoutMsg: "全局卡片没有「更多操作」菜单",
    });
    await clickTestIdByDom(testId(TID_WORKFLOW_ACTION_MOVE, GLOBAL_WORKFLOW_NAME), {
      timeoutMsg: "全局卡片菜单没有「移到项目…」项",
    });
    await waitForTestIdByDom(TID_WORKFLOW_MOVE_DIALOG, { timeoutMsg: "没有出现「移到项目」窗" });
    await clickTestIdByDom(TID_WORKFLOW_MOVE_DIALOG_SUBMIT, {
      timeoutMsg: "「移到项目」窗没有提交按钮",
    });

    // 4) Disk: the file has moved to the project directory and disappeared from HOME.
    await browser.waitUntil(async () => fileExists(GLOBAL_PROJECT_WORKFLOW_FILE), {
      timeout: 15000,
      timeoutMsg: "移到项目后文件没有出现在项目目录",
    });
    await browser.waitUntil(async () => !(await fileExists(GLOBAL_WORKFLOW_FILE)), {
      timeout: 10000,
      timeoutMsg: "移到项目后 HOME 里的文件仍然存在",
    });

    // 5) The card now sits in the project group, and the "Global" group is still above the project group (compare DOM order).
    const projectGroupTestId = await browser.waitUntil(
      async () => {
        const tid = await browser.execute((prefix: string) => {
          const group = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
            (item) => item.dataset.testid?.startsWith(prefix),
          );
          return group?.dataset.testid ?? null;
        }, TID_WORKFLOW_PROJECT_GROUP);
        return tid ?? false;
      },
      { timeout: 15000, timeoutMsg: "移到项目后没有出现项目组" },
    );
    const order = await browser.execute(
      (globalTid: string, projectTid: string) => {
        const globalEl = document.querySelector<HTMLElement>(`[data-testid="${globalTid}"]`);
        const projectEl = document.querySelector<HTMLElement>(`[data-testid="${projectTid}"]`);
        if (!globalEl || !projectEl) return null;
        // Node.DOCUMENT_POSITION_FOLLOWING = 4: project comes after global.
        return (globalEl.compareDocumentPosition(projectEl) & 4) !== 0
          ? "global-first"
          : "project-first";
      },
      TID_WORKFLOW_GLOBAL_GROUP,
      projectGroupTestId as string,
    );
    expect(order).toBe("global-first");
    // The card is still visible (now in the project group).
    await waitForTestIdByDom(globalCardTestId, { timeoutMsg: "移到项目后卡片消失了" });

    // 6) Project card ⋯ → "Promote to global" (added 2026-09-04): does not move files, but opens a new session in this project and automatically sends
    //    a summary prompt (createSession.firstInput). Assertion: switch to the new session, and the first user message contains the workflow name, the path and the
    //    scope: "global" instruction; neither of the two files is touched (invariant 9: promotion neither moves nor deletes). The model turn itself is not asserted
    //    (under skipProvider there is no provider, and whether that hop fails has nothing to do with this feature).
    await clickTestIdByWebDriver(testId(TID_WORKFLOW_CARD_MENU, GLOBAL_WORKFLOW_NAME), {
      timeoutMsg: "项目卡片没有「更多操作」菜单",
    });
    await clickTestIdByDom(testId(TID_WORKFLOW_ACTION_MOVE, GLOBAL_WORKFLOW_NAME), {
      timeoutMsg: "项目卡片菜单没有「提升为全局」项",
    });
    await waitForUserMessageContaining(GLOBAL_WORKFLOW_NAME);
    const promoteMessage = (await getMessages("user")).find((message) =>
      message.text.includes(GLOBAL_WORKFLOW_NAME),
    );
    expect(promoteMessage?.text ?? "").toContain(GLOBAL_PROJECT_WORKFLOW_FILE);
    expect(promoteMessage?.text ?? "").toContain('scope: "global"');
    // The file is not moved: the project copy is still there, and no same-named file has been moved back into HOME.
    expect(await fileExists(GLOBAL_PROJECT_WORKFLOW_FILE)).toBe(true);
    expect(await fileExists(GLOBAL_WORKFLOW_FILE)).toBe(false);
  });
});

// ── Direct launch: hub "Run" → launch card at the top of a new session (docs/dynamic-workflow/launch.md) ─────────
// Like the previous two groups it touches only the UI + `.spark/workflows/` in the project directory, and deliberately uses a constant workflow with **no agent()/model calls**:
// the run starts no sub-agents at all, so the whole path (create session → startSavedWorkflow → run settle)
// needs no provider replay, and can run to completed under skipProvider. After the run's final state the existing completion
// notification turn is triggered (that hop is the first to need a model), and this group **deliberately asserts only up to the launch card being completed**, without depending on a model -
// consistent with the spec test map: "handle the completion notification turn by the existing replay convention, or assert up to the notification behavior".
const LAUNCH_OK_NAME = "direct-launch-ok";
const LAUNCH_OK_ARG = "topic";
const LAUNCH_OK_ARG_VALUE = "adaptive concurrency in agent runtimes";
const LAUNCH_OK_FILE = join(WORKFLOWS_DIR, `${LAUNCH_OK_NAME}.dwf.ts`);
// Script body: no agent(), returns a constant immediately. It declares one required argument `topic`, so that "Run" pops up the argument dialog
// (a project file with no arguments runs on click without a dialog, see the spec). It compiles clean (`return <literal>` is a valid script body).
const LAUNCH_OK_SEED = [
  "/* forge-workflow",
  "description: 常量工作流（直接启动 E2E）",
  "args:",
  "  topic:",
  "    type: string",
  "    required: true",
  "*/",
  "return { ok: true };",
  "",
].join("\n");

// A constant workflow that runs for a while (composer badge direct-access E2E, docs/dynamic-workflow/presentation.md):
// Zero agents, zero providers, staying in running by `world.run("sleep", …)` - the only means in the sandbox that needs no model
// and can still hold the run (the sandbox realm has only ES intrinsics, no setTimeout). cmd is a compile-time literal,
// and direct launch compiles it into declaredRunCommands, needing no confirmation dialog. A project file with no arguments runs on "Run", with no argument dialog.
// Note: `sleep` depends on a POSIX environment; desktop e2e runs only in macOS / Linux containers.
const LAUNCH_SLEEP_NAME = "direct-launch-sleeping";
const LAUNCH_SLEEP_FILE = join(WORKFLOWS_DIR, `${LAUNCH_SLEEP_NAME}.dwf.ts`);
const LAUNCH_SLEEP_SEED = [
  "/* forge-workflow",
  "description: 停留 running 的常量工作流（composer 徽标直达 E2E）",
  "*/",
  'await world.run("sleep", ["40"]);',
  "return { ok: true };",
  "",
].join("\n");

// Save / run again (docs/dynamic-workflow/transcript-and-notifications.md "Saving the run, and running
// it again"): a project file with no arguments runs on clicking "Run". The script body differs byte for byte from the other constant workflows of this group - the rule "the one that
// ran per run recognizes it as saved" must hit only its own.
const LAUNCH_SAVE_NAME = "direct-launch-save";
const LAUNCH_SAVE_FILE = join(WORKFLOWS_DIR, `${LAUNCH_SAVE_NAME}.dwf.ts`);
const LAUNCH_SAVE_SCRIPT = "return { ok: true, savedFromRun: 1 };\n";
const LAUNCH_SAVE_SEED = [
  "/* forge-workflow",
  "description: 保存与再次运行（直接启动 E2E）",
  "*/",
  LAUNCH_SAVE_SCRIPT,
].join("\n");

// "Open as file" (docs/dynamic-workflow/authoring.md "How the user sees them"): a zero-agent constant workflow
// publishes one markdown artifact, and after the run completes open the artifacts tab from the side panel and click "Open as file". The hop to the system default App is
// caught by a mock of shell.openPath - what is asserted is the path it receives, and that the bytes of this version really landed at that path.
const LAUNCH_ARTIFACT_NAME = "direct-launch-artifact";
const LAUNCH_ARTIFACT_FILE = join(WORKFLOWS_DIR, `${LAUNCH_ARTIFACT_NAME}.dwf.ts`);
const LAUNCH_ARTIFACT_ID = "e2e-report";
const LAUNCH_ARTIFACT_MARKDOWN = "# E2E 报告\n\n作为文件打开。\n";
const LAUNCH_ARTIFACT_SEED = [
  "/* forge-workflow",
  "description: 发布 markdown 产物（作为文件打开 E2E）",
  "*/",
  `await artifact.markdown(${JSON.stringify(LAUNCH_ARTIFACT_ID)}, ${JSON.stringify(
    LAUNCH_ARTIFACT_MARKDOWN,
  )}, { title: "E2E 报告" });`,
  "return { ok: true };",
  "",
].join("\n");

const LAUNCH_FAIL_NAME = "direct-launch-broken";
const LAUNCH_FAIL_FILE = join(WORKFLOWS_DIR, `${LAUNCH_FAIL_NAME}.dwf.ts`);
// The frontmatter is still valid (the card appears as usual, the argument dialog pops up as usual), and the script body carries a type error (TS2322: assigning a string
// to number). Compilation happens only in stage ② of launch, so the error comes back in the ACK of startSavedWorkflow as
// compile_failed, caught by the inline error area of the argument dialog - the session does not exist before this (invariant 2).
const LAUNCH_FAIL_SEED = [
  "/* forge-workflow",
  "description: 编译失败工作流（直接启动 E2E）",
  "args:",
  "  topic:",
  "    type: string",
  "    required: true",
  "*/",
  'const answer: number = "not a number";',
  "return answer;",
  "",
].join("\n");

// The script names a model that is not in the local catalog (docs/dynamic-workflow/launch.md "Models the script names"):
// the compilation itself is clean, and a name that cannot be resolved is rejected as 9011 by the same path as compile diagnostics (compile_failed). The script only **declares**
// this sub-agent and never asks it, so even if resolution unexpectedly let it through, no provider would be touched.
const LAUNCH_MODEL_NAME = "direct-launch-unknown-model";
const LAUNCH_MODEL_FILE = join(WORKFLOWS_DIR, `${LAUNCH_MODEL_NAME}.dwf.ts`);
const LAUNCH_MODEL_UNKNOWN = "no-such-model-e2e";
const LAUNCH_MODEL_SEED = [
  "/* forge-workflow",
  "description: 点名未知模型的工作流（直接启动 E2E）",
  "args:",
  "  topic:",
  "    type: string",
  "    required: true",
  "*/",
  `agent("judge", { model: "${LAUNCH_MODEL_UNKNOWN}" });`,
  "return 1;",
  "",
].join("\n");

// A workflow with many arguments (the three-section layout of docs/dynamic-workflow/launch.md "The launch dialog"): 40 declared
// arguments are far above the viewport, and one in the middle is a required item with no default - it asserts both that the window does not overflow and the button is reachable, and also that
// on validation failure that field is brought into view. One in every three is a boolean: the switch carries an absolutely positioned hidden native
// control in the form, which once escaped the argument scroll area and made the window itself grow a scrollbar. The script body is a constant, and this case never really launches it.
const LAUNCH_MANY_NAME = "direct-launch-many-args";
const LAUNCH_MANY_FILE = join(WORKFLOWS_DIR, `${LAUNCH_MANY_NAME}.dwf.ts`);
const LAUNCH_MANY_COUNT = 40;
const LAUNCH_MANY_REQUIRED = "arg20";
const LAUNCH_MANY_SEED = [
  "/* forge-workflow",
  "description: 实参很多的常量工作流（实参窗限高 E2E）",
  "args:",
  ...Array.from({ length: LAUNCH_MANY_COUNT }, (_, index) => {
    const name = `arg${String(index).padStart(2, "0")}`;
    if (name === LAUNCH_MANY_REQUIRED) {
      return [`  ${name}:`, "    type: string", "    required: true"];
    }
    return index % 3 === 0
      ? [`  ${name}:`, "    type: boolean", "    default: true"]
      : [`  ${name}:`, "    type: string", `    default: v${index}`];
  }).flat(),
  "*/",
  "return { ok: true };",
  "",
].join("\n");

interface LaunchDialogGeometry {
  viewportHeight: number;
  dialogTop: number;
  dialogBottom: number;
  /** The topmost element at the center point of the submit button is the button itself (not clipped, not covered, inside the viewport). */
  submitHit: boolean;
  /** Whether the window itself can scroll: outside the argument area there should be no second scrollbar. */
  dialogScrolls: boolean;
  fieldsClientHeight: number;
  fieldsScrollHeight: number;
  /** Whether the given argument control lies entirely within the visible range of the scroll area. */
  argVisible: boolean;
  argFocused: boolean;
}

/** Measure the argument dialog: the relation between window and viewport, whether the submit button can be clicked, the height of the scroll area, and the visibility of a given argument control. */
async function readLaunchDialogGeometry(argName: string): Promise<LaunchDialogGeometry | null> {
  return browser.execute(
    (dialogTid, fieldsTid, submitTid, argTid) => {
      const byTestId = (tid: string) =>
        Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
          (item) => item.dataset.testid === tid,
        );
      const dialog = byTestId(dialogTid);
      const fields = byTestId(fieldsTid);
      const submit = byTestId(submitTid);
      const arg = byTestId(argTid);
      if (!dialog || !fields || !submit || !arg) return null;
      const dialogRect = dialog.getBoundingClientRect();
      const submitRect = submit.getBoundingClientRect();
      const fieldsRect = fields.getBoundingClientRect();
      const argRect = arg.getBoundingClientRect();
      const top = document.elementFromPoint(
        submitRect.left + submitRect.width / 2,
        submitRect.top + submitRect.height / 2,
      );
      return {
        viewportHeight: window.innerHeight,
        dialogTop: dialogRect.top,
        dialogBottom: dialogRect.bottom,
        submitHit: top !== null && submit.contains(top),
        dialogScrolls: dialog.scrollHeight > dialog.clientHeight,
        fieldsClientHeight: fields.clientHeight,
        fieldsScrollHeight: fields.scrollHeight,
        argVisible: argRect.top >= fieldsRect.top && argRect.bottom <= fieldsRect.bottom,
        argFocused: document.activeElement === arg,
      };
    },
    TID_WORKFLOW_LAUNCH_DIALOG,
    TID_WORKFLOW_LAUNCH_FIELDS,
    TID_WORKFLOW_LAUNCH_SUBMIT,
    testId(TID_WORKFLOW_LAUNCH_ARG, argName),
  );
}

/** Read the visible text of an element by testid prefix (the testid suffix of launch cards / task items is a key known only at runtime). */
async function readTestIdPrefixText(prefix: string): Promise<string | null> {
  return browser.execute((currentPrefix) => {
    const element = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
      (item) => item.dataset.testid?.startsWith(currentPrefix),
    );
    return element?.textContent?.replace(/ /g, " ").trim() ?? null;
  }, prefix);
}

/**
 * The run status (`data-workflow-run-status`) of the current launch-turn run card; null when the card is absent. What grows at the top of a directly launched session
 * is the ordinary end-of-turn run card (docs/dynamic-workflow/presentation.md "The run card"), not some other card.
 */
async function readLaunchCardStatus(): Promise<string | null> {
  return browser.execute(
    (prefix) => {
      const card = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
        (item) => item.dataset.testid?.startsWith(prefix),
      );
      return card?.getAttribute("data-workflow-run-status") ?? null;
    },
    testId(TID_CHAT_WORKFLOW_RUN_DIGEST, ""),
  );
}

/** Read the visible text of the background section of the run details side panel (docs/dynamic-workflow/launch.md "The launch turn"). */
async function readLaunchProvenanceText(): Promise<string | null> {
  return browser.execute(() => {
    const element = document.querySelector<HTMLElement>('[data-testid="workflow-run-provenance"]');
    return element?.textContent?.replace(/ /g, " ").trim() ?? null;
  });
}

/** Number of sidebar task items (the compile_failed case compares that it is unchanged before and after the submit). */
async function countTaskItems(): Promise<number> {
  return browser.execute(
    (prefix) => document.querySelectorAll(`[data-testid^="${prefix}"]`).length,
    testId(TID_TASK_ITEM, ""),
  );
}

/** The concatenated text of all sidebar task items (asserting the workflow name appears in the session title). */
async function readTaskItemsText(): Promise<string> {
  return browser.execute(
    (prefix) =>
      Array.from(document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"]`))
        .map((item) => item.textContent?.replace(/ /g, " ") ?? "")
        .join("\n"),
    testId(TID_TASK_ITEM, ""),
  );
}

/** The full text of the session transcript (v4 timeline) (asserting the old synthetic prompt text is absent). */
async function readTimelineText(): Promise<string> {
  return browser.execute((timelineTestId) => {
    const element = document.querySelector<HTMLElement>(`[data-testid="${timelineTestId}"]`);
    return element?.textContent?.replace(/ /g, " ") ?? "";
  }, TID_V4_TIMELINE);
}

describe("直接启动 E2E", () => {
  before(async () => {
    await mkdir(WORKFLOWS_DIR, { recursive: true });
    await writeFile(LAUNCH_OK_FILE, LAUNCH_OK_SEED, "utf-8");
    await writeFile(LAUNCH_FAIL_FILE, LAUNCH_FAIL_SEED, "utf-8");
    await writeFile(LAUNCH_MANY_FILE, LAUNCH_MANY_SEED, "utf-8");
    await writeFile(LAUNCH_MODEL_FILE, LAUNCH_MODEL_SEED, "utf-8");
    await writeFile(LAUNCH_SLEEP_FILE, LAUNCH_SLEEP_SEED, "utf-8");
    await writeFile(LAUNCH_SAVE_FILE, LAUNCH_SAVE_SEED, "utf-8");
    await writeFile(LAUNCH_ARTIFACT_FILE, LAUNCH_ARTIFACT_SEED, "utf-8");
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await rm(WORKFLOWS_DIR, { recursive: true, force: true });
    await clearAppData();
  });

  it("中枢「运行」常量工作流：新会话顶部启动卡跑到 completed，无用户气泡、无确认窗", async function () {
    this.timeout(180000);

    // Only login + workspace are needed, and ready is enough; constant workflows do not touch the provider (see the group comment).
    await prepareHubCase();

    // 1) Automations page → "Workflows" tab → the card of the constant workflow.
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有出现自动化入口" });
    await clickTestIdByDom(testId(TID_AUTOMATIONS_PAGE_TAB, "workflow"), {
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });
    const okCardTestId = testId(TID_WORKFLOW_CARD, LAUNCH_OK_NAME);
    await waitForTestIdByDom(okCardTestId, {
      timeout: 20000,
      timeoutMsg: "工作流列表没有出现常量工作流卡片",
    });

    // 2) Click the card's "Run" → a project file with arguments pops up the argument dialog: header = name + scope badge, and carries the "new session" note.
    await clickTestIdByDom(testId(TID_WORKFLOW_CARD_RUN, LAUNCH_OK_NAME), {
      timeoutMsg: "常量工作流卡片没有「运行」按钮",
    });
    await waitForTestIdByDom(TID_WORKFLOW_LAUNCH_DIALOG, {
      timeout: 15000,
      timeoutMsg: "点「运行」后没有弹出实参窗",
    });
    const dialogText = (await readTestIdPrefixText(TID_WORKFLOW_LAUNCH_DIALOG)) ?? "";
    expect(dialogText).toContain(LAUNCH_OK_NAME); // Name (mono)
    expect(dialogText).toContain("项目"); // Scope badge (scope.project)
    expect(dialogText).toContain("的新会话中运行"); // The note "Will run immediately in a new session of X"

    // 3) Fill the arguments and submit. Note the task count before submitting; the new session should later add one more than it.
    const tasksBeforeLaunch = await countTaskItems();
    await setInputValueByTestIdDom(
      testId(TID_WORKFLOW_LAUNCH_ARG, LAUNCH_OK_ARG),
      LAUNCH_OK_ARG_VALUE,
      {
        timeoutMsg: "实参窗没有出现 topic 输入框",
      },
    );
    await clickTestIdByDom(TID_WORKFLOW_LAUNCH_SUBMIT, {
      timeoutMsg: "实参窗没有「运行」提交按钮",
    });

    // 4) The app switches to the new session, and a run card grows at the top of the transcript (not a user bubble, not a CreateWorkflow tool row),
    //    the card carries the workflow name; the argument values are not on the card, but in the background section of the run details side panel.
    const launchCardPrefix = testId(TID_CHAT_WORKFLOW_RUN_DIGEST, "");
    await browser.waitUntil(
      async () =>
        (await readLaunchCardStatus()) !== null ||
        Boolean(await readTestIdPrefixText(launchCardPrefix)),
      {
        timeout: 60000,
        timeoutMsg: "新会话顶部没有出现 run 卡",
      },
    );
    const cardText = (await readTestIdPrefixText(launchCardPrefix)) ?? "";
    expect(cardText).toContain(LAUNCH_OK_NAME);
    expect(cardText).not.toContain(LAUNCH_OK_ARG_VALUE);

    // 4b) The ⤢ on the card opens the run details side panel: the background section says "Launched by you from the workflow hub", the scope and the argument values just filled in.
    await clickTestIdByDom("workflow-card-open-details", {
      timeoutMsg: "run 卡上没有「打开运行详情」",
    });
    await browser.waitUntil(async () => (await readLaunchProvenanceText()) !== null, {
      timeout: 30000,
      timeoutMsg: "run 详情侧板没有出现来龙去脉节",
    });
    const provenanceText = (await readLaunchProvenanceText()) ?? "";
    expect(provenanceText).toContain(LAUNCH_OK_ARG_VALUE);

    // 5) No user bubble and no old synthetic prompt text: the transcript does not contain composer text like "Run the saved workflow"
    //    that this spec removed.
    expect(await readTimelineText()).not.toContain("Run the saved workflow");

    // 6) No confirmation dialog: direct launch is a documented confirmation bypass, and the generic second confirmation dialog should not appear.
    const hasConfirmDialog = await browser.execute(
      (confirmTestId) => Boolean(document.querySelector(`[data-testid="${confirmTestId}"]`)),
      TID_CONFIRM_DIALOG_CONFIRM,
    );
    expect(hasConfirmDialog).toBe(false);

    // 7) The run card's status reaches completed (a constant workflow has zero agents and settles immediately). Wide timeout:
    //    run-started → run-settled goes through the subprocess of the real dwf runtime.
    await browser.waitUntil(async () => (await readLaunchCardStatus()) === "completed", {
      timeout: 90000,
      timeoutMsg: "run 卡的状态没有跑到 completed",
    });

    // 8) Sidebar session title = workflow name (titleSource: first_input, not the full message text, not waiting for the LLM);
    //    and a session was indeed newly opened.
    await browser.waitUntil(async () => (await countTaskItems()) === tasksBeforeLaunch + 1, {
      timeout: 20000,
      timeoutMsg: "直接启动后没有新增一个会话",
    });
    expect(await readTaskItemsText()).toContain(LAUNCH_OK_NAME);
  });

  it("编译失败的工作流：实参窗行内错误显示 compile_failed，会话列表不新增", async function () {
    this.timeout(150000);

    await prepareHubCase();

    // 1) Automations page → "Workflows" tab → the card of the compile-failing workflow (valid frontmatter, the card appears as usual).
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有出现自动化入口" });
    await clickTestIdByDom(testId(TID_AUTOMATIONS_PAGE_TAB, "workflow"), {
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });
    const failCardTestId = testId(TID_WORKFLOW_CARD, LAUNCH_FAIL_NAME);
    await waitForTestIdByDom(failCardTestId, {
      timeout: 20000,
      timeoutMsg: "工作流列表没有出现编译失败工作流卡片",
    });

    // 2) "Run" → argument dialog → fill the arguments and submit. Note the task count before the submit.
    await clickTestIdByDom(testId(TID_WORKFLOW_CARD_RUN, LAUNCH_FAIL_NAME), {
      timeoutMsg: "编译失败工作流卡片没有「运行」按钮",
    });
    await waitForTestIdByDom(TID_WORKFLOW_LAUNCH_DIALOG, {
      timeout: 15000,
      timeoutMsg: "点「运行」后没有弹出实参窗",
    });
    const tasksBeforeReject = await countTaskItems();
    await setInputValueByTestIdDom(testId(TID_WORKFLOW_LAUNCH_ARG, LAUNCH_OK_ARG), "x", {
      timeoutMsg: "实参窗没有出现 topic 输入框",
    });
    await clickTestIdByDom(TID_WORKFLOW_LAUNCH_SUBMIT, {
      timeoutMsg: "实参窗没有「运行」提交按钮",
    });

    // 3) The inline error area appears, with the title being the compile_failed text; the argument dialog stays (no navigation, no session left).
    await waitForTestIdByDom(TID_WORKFLOW_LAUNCH_ERROR, {
      timeout: 30000,
      timeoutMsg: "编译失败没有在实参窗行内错误区显示",
    });
    const errorText = (await readTestIdPrefixText(TID_WORKFLOW_LAUNCH_ERROR)) ?? "";
    expect(errorText).toContain("工作流脚本编译失败");
    // The argument dialog is still there (failure does not close the dialog).
    await waitForTestIdByDom(TID_WORKFLOW_LAUNCH_DIALOG, {
      timeoutMsg: "编译失败后实参窗被意外关闭",
    });

    // 4) The session list has no new entry: on the agent side no row is created before stages ① ② fail, and the GUI side then does deleteSession
    //    to take back the empty session just created (invariant 2).
    await browser.waitUntil(async () => (await countTaskItems()) === tasksBeforeReject, {
      timeout: 15000,
      timeoutMsg: "编译失败却新增了一个会话",
    });
  });

  it("实参很多的工作流：实参窗不溢出视口，实参区自己滚动，校验失败把出错字段带进视野", async function () {
    this.timeout(150000);

    await prepareHubCase();

    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有出现自动化入口" });
    await clickTestIdByDom(testId(TID_AUTOMATIONS_PAGE_TAB, "workflow"), {
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });
    await waitForTestIdByDom(testId(TID_WORKFLOW_CARD, LAUNCH_MANY_NAME), {
      timeout: 20000,
      timeoutMsg: "工作流列表没有出现实参很多的工作流卡片",
    });
    await clickTestIdByDom(testId(TID_WORKFLOW_CARD_RUN, LAUNCH_MANY_NAME), {
      timeoutMsg: "实参很多的工作流卡片没有「运行」按钮",
    });
    await waitForTestIdByDom(TID_WORKFLOW_LAUNCH_DIALOG, {
      timeout: 15000,
      timeoutMsg: "点「运行」后没有弹出实参窗",
    });
    const tasksBefore = await countTaskItems();

    // 1) The window is entirely inside the viewport and the submit button is clickable; the content of the argument area is longer than its visible height and scrolls by itself.
    //    The required item is in the middle of the list, and is still outside the visible area at this moment. Measure after the window-open animation (scaling) ends.
    await browser.waitUntil(
      async () => {
        const geometry = await readLaunchDialogGeometry(LAUNCH_MANY_REQUIRED);
        return (
          geometry !== null &&
          geometry.dialogTop >= 0 &&
          geometry.dialogBottom <= geometry.viewportHeight &&
          geometry.submitHit
        );
      },
      { timeout: 15000, timeoutMsg: "实参很多时实参窗溢出了视口，或提交按钮点不到" },
    );
    const opened = await readLaunchDialogGeometry(LAUNCH_MANY_REQUIRED);
    expect(opened?.fieldsScrollHeight ?? 0).toBeGreaterThan(opened?.fieldsClientHeight ?? 0);
    expect(opened?.argVisible).toBe(false);
    // Only the argument area has a scrollbar: the window itself cannot scroll.
    expect(opened?.dialogScrolls).toBe(false);

    // 2) Submit directly with the required item left blank: validation fails, that field is scrolled into the visible area and gets focus; the button is still clickable.
    await clickTestIdByDom(TID_WORKFLOW_LAUNCH_SUBMIT, {
      timeoutMsg: "实参窗没有「运行」提交按钮",
    });
    await browser.waitUntil(
      async () => {
        const geometry = await readLaunchDialogGeometry(LAUNCH_MANY_REQUIRED);
        return geometry !== null && geometry.argVisible && geometry.argFocused;
      },
      { timeout: 15000, timeoutMsg: "校验失败后出错的必填字段没有被带进视野并聚焦" },
    );
    const revealed = await readLaunchDialogGeometry(LAUNCH_MANY_REQUIRED);
    expect(revealed?.submitHit).toBe(true);
    expect(revealed?.dialogScrolls).toBe(false);
    expect(revealed?.dialogTop ?? -1).toBeGreaterThanOrEqual(0);

    // 3) A validation failure does not launch: the argument dialog stays, and the session list gets no new entry.
    await waitForTestIdByDom(TID_WORKFLOW_LAUNCH_DIALOG, {
      timeoutMsg: "校验失败后实参窗被意外关闭",
    });
    expect(await countTaskItems()).toBe(tasksBefore);
  });

  it("脚本点名的模型解不出来：实参窗行内显示 compile_failed 与那个名字的 9011，会话列表不新增", async function () {
    this.timeout(150000);

    await prepareHubCase();

    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有出现自动化入口" });
    await clickTestIdByDom(testId(TID_AUTOMATIONS_PAGE_TAB, "workflow"), {
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });
    await waitForTestIdByDom(testId(TID_WORKFLOW_CARD, LAUNCH_MODEL_NAME), {
      timeout: 20000,
      timeoutMsg: "工作流列表没有出现点名未知模型的工作流卡片",
    });

    await clickTestIdByDom(testId(TID_WORKFLOW_CARD_RUN, LAUNCH_MODEL_NAME), {
      timeoutMsg: "点名未知模型的工作流卡片没有「运行」按钮",
    });
    await waitForTestIdByDom(TID_WORKFLOW_LAUNCH_DIALOG, {
      timeout: 15000,
      timeoutMsg: "点「运行」后没有弹出实参窗",
    });
    const tasksBefore = await countTaskItems();
    await setInputValueByTestIdDom(testId(TID_WORKFLOW_LAUNCH_ARG, LAUNCH_OK_ARG), "x", {
      timeoutMsg: "实参窗没有出现 topic 输入框",
    });
    await clickTestIdByDom(TID_WORKFLOW_LAUNCH_SUBMIT, {
      timeoutMsg: "实参窗没有「运行」提交按钮",
    });

    // The same exit as a script that does not compile: the title is the compile_failed text, and the detail is a diagnostic with a position.
    // When the host has a catalog the detail names the model; with no catalog it says "this host cannot select models" - both are fixed on the script side.
    await waitForTestIdByDom(TID_WORKFLOW_LAUNCH_ERROR, {
      timeout: 30000,
      timeoutMsg: "解不出来的模型没有在实参窗行内错误区显示",
    });
    const errorText = (await readTestIdPrefixText(TID_WORKFLOW_LAUNCH_ERROR)) ?? "";
    expect(errorText).toContain("工作流脚本编译失败");
    expect(errorText).toMatch(/L\d+:C\d+/);
    expect(
      errorText.includes(LAUNCH_MODEL_UNKNOWN) || errorText.includes("cannot choose models"),
    ).toBe(true);
    await waitForTestIdByDom(TID_WORKFLOW_LAUNCH_DIALOG, {
      timeoutMsg: "解不出来的模型让实参窗被意外关闭",
    });
    await browser.waitUntil(async () => (await countTaskItems()) === tasksBefore, {
      timeout: 15000,
      timeoutMsg: "解不出来的模型却新增了一个会话",
    });
  });

  // Composer badge direct access (docs/dynamic-workflow/presentation.md "Other places a run appears"):
  // When the only thing running in the session is a workflow, clicking the badge does not expand the status capsule, but directly opens that run's details side tab.
  it("唯一在跑的工作流：Activity 胶囊展开后从运行行打开详情 side tab", async function () {
    this.timeout(180000);

    await prepareHubCase();

    // 1) Automations page → "Workflows" tab → a project file with no arguments runs on "Run" (no argument dialog, no confirmation dialog).
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有出现自动化入口" });
    await clickTestIdByDom(testId(TID_AUTOMATIONS_PAGE_TAB, "workflow"), {
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });
    await waitForTestIdByDom(testId(TID_WORKFLOW_CARD, LAUNCH_SLEEP_NAME), {
      timeout: 20000,
      timeoutMsg: "工作流列表没有出现停留 running 的常量工作流卡片",
    });
    await clickTestIdByDom(testId(TID_WORKFLOW_CARD_RUN, LAUNCH_SLEEP_NAME), {
      timeoutMsg: "常量工作流卡片没有「运行」按钮",
    });

    // 2) A run card grows at the top of the new session, and the run enters running (the sleep of world.run holds it here).
    const launchCardPrefix = testId(TID_CHAT_WORKFLOW_RUN_DIGEST, "");
    await browser.waitUntil(async () => Boolean(await readTestIdPrefixText(launchCardPrefix)), {
      timeout: 60000,
      timeoutMsg: "新会话顶部没有出现 run 卡",
    });

    // 2b) Sidebar run line (docs/dynamic-workflow/presentation.md "The sidebar run line"): the session row that launched it, under the title
    //     grows a running run row; the sleep script has no phase() markers, so the track is one implicit station.
    await browser.waitUntil(
      async () =>
        browser.execute(
          (prefix) => {
            const rows = Array.from(
              document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"]`),
            );
            return rows.some((row) => {
              const line = row.querySelector<HTMLElement>(
                '[data-workflow-run-line][data-run-status="running"]',
              );
              return (
                line !== null &&
                line.querySelector('[data-workflow-run-rail][data-implicit="true"]') !== null
              );
            });
          },
          testId(TID_TASK_ITEM, ""),
        ),
      { timeout: 60000, timeoutMsg: "侧栏里发起工作流的会话行没有长出 running 的运行行" },
    );

    // The unified Activity count entry replaces the old workflow name capsule.
    await $('[data-status-capsule="activity"]').waitForDisplayed({ timeout: 30000 });

    // 2d) The capsule does not cover the launch card (docs/dynamic-workflow/presentation.md "The run card", transcript top inset):
    //     the launch turn is the first turn of the session and has no bubble, and the card header's configure / stop / ⤢ used to land under the capsule. clickTestIdByDom does a DOM
    //     click without hit testing, so here elementFromPoint is taken at the button center, and what it hits must be the button itself.
    const coveredHeaderButtons = await browser.execute(() => {
      const header = document.querySelector<HTMLElement>('[data-testid="workflow-card-header"]');
      const buttons = Array.from(header?.querySelectorAll<HTMLElement>("button") ?? []);
      if (buttons.length === 0) return ["<no header buttons>"];
      return buttons
        .filter((button) => {
          const rect = button.getBoundingClientRect();
          const hit = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          return !button.contains(hit);
        })
        .map((button) => button.getAttribute("aria-label") ?? button.outerHTML.slice(0, 80));
    });
    expect(coveredHeaderButtons).toEqual([]);

    // 3) Activity count: exactly one workflow, with no terminals or standalone sub-agents.
    await browser.waitUntil(
      async () => {
        const counts = await getV4ComposerBackgroundWorkCounts();
        return (
          counts?.workflowCount === 1 &&
          counts.bashCount === 0 &&
          counts.subagentCount === 0 &&
          counts.totalCount === 1
        );
      },
      { timeout: 60000, timeoutMsg: "Activity 没有显示唯一在跑的工作流" },
    );
    // Click Activity to open the overlay, then click the workflow row to enter the details; no longer jump directly from the capsule.
    await openStatusCapsule("activity");
    await $('[data-workflow-run-details-trigger="true"]').click();
    await $('[data-side-pane-tab-id^="workflow-run:"]').waitForDisplayed({ timeout: 30000 });
    await openStatusCapsule("activity");
    const rowSelector = 'li[data-background-task-kind="workflow"]';
    await browser.waitUntil(
      async () =>
        browser.execute((selector) => {
          const row = document.querySelector<HTMLElement>(selector);
          return Boolean(
            row &&
            row.querySelector('[data-workflow-run-lamp="running"]') &&
            /\d/.test(row.querySelector(".tabular-nums")?.textContent ?? "") &&
            row.querySelector('[data-testid^="v4-background-work-cancel-"]'),
          );
        }, rowSelector),
      {
        timeout: 15000,
        timeoutMsg: "点开 Activity 后没有运行灯和单项停止控件",
      },
    );
    // Expanding the panel moves the run row; hover again by the current layout, and confirm a real hover before checking Stop.
    await browser.waitUntil(
      async () => {
        await $(rowSelector).moveTo();
        return browser.execute((selector) => {
          const row = document.querySelector<HTMLElement>(selector);
          const stop = row?.querySelector<HTMLElement>(
            '[data-testid^="v4-background-work-cancel-"]',
          );
          return Boolean(row?.matches(":hover") && stop && getComputedStyle(stop).opacity === "1");
        }, rowSelector);
      },
      { timeout: 5000, timeoutMsg: "悬停 run 行时 Stop 没有出现" },
    );
  });

  // Concurrency chip (docs/dynamic-workflow/concurrency.md "What the user sees"): the number on the chip is a limit, and the text is
  // "Max concurrency"; it comes and goes together with Configure - when the limit is lowered in place while the run is running, the chip appears; after the run completes the chip leaves,
  // no longer presenting a limit under which nothing is running any more as a live readout.
  it("并发芯片：在跑的 run 就地调小界后显示「最大并发数 N」，run 完成后芯片离开", async function () {
    this.timeout(180000);

    await prepareHubCase();

    // 1) Run the constant workflow that stays in running (world.run sleep 40s), and open its run side panel.
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有出现自动化入口" });
    await clickTestIdByDom(testId(TID_AUTOMATIONS_PAGE_TAB, "workflow"), {
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });
    await waitForTestIdByDom(testId(TID_WORKFLOW_CARD, LAUNCH_SLEEP_NAME), {
      timeout: 20000,
      timeoutMsg: "工作流列表没有出现停留 running 的常量工作流卡片",
    });
    await clickTestIdByDom(testId(TID_WORKFLOW_CARD_RUN, LAUNCH_SLEEP_NAME), {
      timeoutMsg: "常量工作流卡片没有「运行」按钮",
    });
    await browser.waitUntil(async () => (await readLaunchCardStatus()) === "running", {
      timeout: 60000,
      timeoutMsg: "run 卡没有进入 running",
    });
    await clickTestIdByDom("workflow-card-open-details", {
      timeoutMsg: "run 卡上没有「打开运行详情」",
    });
    await waitForTestIdByDom("workflow-run-configure", {
      timeout: 30000,
      timeoutMsg: "在跑的 run 侧板上没有 Configure",
    });

    // 2) Running at the default concurrency D (no limit of its own): no chip.
    expect(await readTestIdText("workflow-run-concurrency")).toBeNull();

    // 3) Configure → stepper minus one → Apply: only the limit changes, the run is running, and it takes effect in place (no new run is started).
    await clickRunSidePaneControl("workflow-run-configure");
    await waitForTestIdByDom("workflow-run-settings-popover", {
      timeoutMsg: "点 Configure 后没有设置弹层",
    });
    // The stepper stays at the default concurrency D = max(4, min(16, cores − 2)), so there is always room to lower it by one.
    // The control has become an input; textContent is always empty, and Number("") would misread the default limit as 0.
    const boundInput = $('[data-testid="workflow-run-settings-bound-value"]');
    const defaultBound = Number(await boundInput.getValue());
    expect(defaultBound).toBeGreaterThan(1);
    // Not changed yet: there is no consequence sentence (reading either sentence before the change could be wrong).
    expect(await readTestIdText("workflow-run-settings-consequence")).toBe("");
    await clickTestIdByDom("workflow-run-settings-bound-decrease", {
      timeoutMsg: "设置弹层没有「降低最大并发数」",
    });
    await expect(boundInput).toHaveValue(String(defaultBound - 1));
    // Only the limit changes and the run is running: the consequence sentence is "takes effect in place", not "will stop the current run".
    expect(await readTestIdText("workflow-run-settings-consequence")).toMatch(
      /^(立即应用到当前运行，不会新起一次运行。|Applies to this run right away; no new run is started\.)$/,
    );
    await clickTestIdByDom("workflow-run-settings-apply", { timeoutMsg: "设置弹层没有「应用」" });

    // 4) The chip appears, its text is the limit's text, and its number is the lowered limit.
    await browser.waitUntil(
      async () => {
        const text = await readTestIdText("workflow-run-concurrency");
        return (
          text !== null &&
          new RegExp(`^(最大并发数|Max concurrency) ${defaultBound - 1}\\b`).test(text)
        );
      },
      { timeout: 30000, timeoutMsg: "就地调小界后 run 侧板没有出现「最大并发数 N」芯片" },
    );

    // 5) The run finishes (sleep ends): Configure and the chip leave together.
    await browser.waitUntil(async () => (await readLaunchCardStatus()) === "completed", {
      timeout: 90000,
      timeoutMsg: "run 卡的状态没有跑到 completed",
    });
    await browser.waitUntil(
      async () =>
        (await readTestIdText("workflow-run-concurrency")) === null &&
        (await readTestIdText("workflow-run-configure")) === null,
      { timeout: 20000, timeoutMsg: "run 完成后侧板上仍有并发芯片或 Configure" },
    );
  });

  it("完成的 run：侧板有「已保存」与「再次运行」，芯片直达中枢；删掉后「保存」按原样写回同一份脚本", async function () {
    this.timeout(240000);

    await prepareHubCase();

    // 1) Hub "Run" on a project file with no arguments: runs on click, and the run card at the top of the new session reaches completed.
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有出现自动化入口" });
    await clickTestIdByDom(testId(TID_AUTOMATIONS_PAGE_TAB, "workflow"), {
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });
    await waitForTestIdByDom(testId(TID_WORKFLOW_CARD, LAUNCH_SAVE_NAME), {
      timeout: 20000,
      timeoutMsg: "工作流列表没有出现保存用例的工作流卡片",
    });
    await clickTestIdByDom(testId(TID_WORKFLOW_CARD_RUN, LAUNCH_SAVE_NAME), {
      timeoutMsg: "保存用例的工作流卡片没有「运行」按钮",
    });
    await browser.waitUntil(async () => (await readLaunchCardStatus()) === "completed", {
      timeout: 90000,
      timeoutMsg: "run 卡的状态没有跑到 completed",
    });

    // 2) ⤢ opens the run side panel: a run launched from the hub is naturally "saved" by the name rule - the chip is on the status line, and the verb is "Run again".
    await clickTestIdByDom("workflow-card-open-details", {
      timeoutMsg: "run 卡上没有「打开运行详情」",
    });
    await waitForTestIdByDom("workflow-saved-chip", {
      timeout: 30000,
      timeoutMsg: "run 侧板状态行没有出现「已保存」芯片",
    });
    await waitForTestIdByDom("workflow-save-run-again", {
      timeout: 10000,
      timeoutMsg: "run 侧板没有「再次运行」",
    });

    // 3) The chip goes directly to the detail page of that workflow in the hub.
    await clickRunSidePaneControl("workflow-saved-chip");
    await waitForTestIdByDom(TID_WORKFLOW_DETAIL, {
      timeout: 20000,
      timeoutMsg: "点芯片后没有进入工作流详情页",
    });
    expect((await readTestIdText(TID_WORKFLOW_DETAIL)) ?? "").toContain(LAUNCH_SAVE_NAME);

    // 4) Delete it in the hub: the hub refresh invalidates the card's read cache, and this run is no longer "saved".
    await clickTestIdByWebDriver(TID_WORKFLOW_DETAIL_MENU, {
      timeoutMsg: "详情页没有「更多操作」菜单",
    });
    await clickTestIdByDom(testId(TID_WORKFLOW_ACTION_DELETE, LAUNCH_SAVE_NAME), {
      timeoutMsg: "详情页菜单没有「删除工作流」项",
    });
    await clickTestIdByDom(TID_CONFIRM_DIALOG_CONFIRM, {
      timeoutMsg: "删除二次确认弹窗没有出现",
    });
    await browser.waitUntil(async () => !(await fileExists(LAUNCH_SAVE_FILE)), {
      timeout: 10000,
      timeoutMsg: "删除后磁盘文件仍然存在",
    });

    // 5) Return to the session that launched it, and the verb on the side panel flips back to "Save".
    const sessionTaskTestId = await browser.execute(
      (prefix, name) =>
        Array.from(document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"]`)).find(
          (item) => item.textContent?.includes(name),
        )?.dataset.testid ?? null,
      testId(TID_TASK_ITEM, ""),
      LAUNCH_SAVE_NAME,
    );
    expect(sessionTaskTestId).not.toBeNull();
    await clickTestIdByDom(sessionTaskTestId!, { timeoutMsg: "侧栏里点不到发起它的会话" });
    await clickTestIdByDom("workflow-card-open-details", {
      timeout: 20000,
      timeoutMsg: "回到会话后 run 卡上没有「打开运行详情」",
    });
    await waitForTestIdByDom("workflow-save-open", {
      timeout: 30000,
      timeoutMsg: "删掉工作流之后 run 侧板没有翻回「保存」",
    });

    // 6) "Save" → popup → save as is directly: no model turn, and what is written is the very script that this run actually executed.
    await clickRunSidePaneControl("workflow-save-open");
    await waitForTestIdByDom("workflow-save-popover", { timeoutMsg: "点「保存」后没有弹层" });
    await setInputValueByTestIdDom("workflow-save-name", LAUNCH_SAVE_NAME, {
      timeoutMsg: "保存弹层没有名称输入框",
    });
    await clickTestIdByDom("workflow-save-submit", { timeoutMsg: "保存弹层没有「直接保存」" });
    await browser.waitUntil(async () => fileExists(LAUNCH_SAVE_FILE), {
      timeout: 20000,
      timeoutMsg: "直接保存后磁盘上没有出现工作流文件",
    });
    const written = await readFile(LAUNCH_SAVE_FILE, "utf-8");
    expect(written.startsWith("/* forge-workflow")).toBe(true);
    expect(written.endsWith(`*/\n${LAUNCH_SAVE_SCRIPT}`)).toBe(true);

    // 7) The card flips back at once: the chip returns, and the verb is "Run again" again.
    await waitForTestIdByDom("workflow-saved-chip", {
      timeout: 20000,
      timeoutMsg: "直接保存后 run 侧板没有出现「已保存」芯片",
    });
    await waitForTestIdByDom("workflow-save-run-again", {
      timeout: 10000,
      timeoutMsg: "直接保存后 run 侧板没有翻成「再次运行」",
    });
  });

  it("产物 tab「作为文件打开」：把这一版的 markdown 落成本机副本，交给系统默认 App", async function () {
    this.timeout(240000);

    await prepareHubCase();

    // 1) Hub "Run" on a project file with no arguments: runs on click, and the run is completed after publishing one markdown artifact.
    await clickTestIdByDom(TID_AUTOMATIONS_OPEN, { timeoutMsg: "侧栏没有出现自动化入口" });
    await clickTestIdByDom(testId(TID_AUTOMATIONS_PAGE_TAB, "workflow"), {
      timeoutMsg: "自动化页标题没有「工作流」切换",
    });
    await waitForTestIdByDom(testId(TID_WORKFLOW_CARD, LAUNCH_ARTIFACT_NAME), {
      timeout: 20000,
      timeoutMsg: "工作流列表没有出现产物用例的工作流卡片",
    });
    await clickTestIdByDom(testId(TID_WORKFLOW_CARD_RUN, LAUNCH_ARTIFACT_NAME), {
      timeoutMsg: "产物用例的工作流卡片没有「运行」按钮",
    });
    await browser.waitUntil(async () => (await readLaunchCardStatus()) === "completed", {
      timeout: 90000,
      timeoutMsg: "run 卡的状态没有跑到 completed",
    });

    // 2) ⤢ opens the run side panel → the only artifact is the main artifact row → artifacts tab, with the body being markdown.
    await clickTestIdByDom("workflow-card-open-details", {
      timeoutMsg: "run 卡上没有「打开运行详情」",
    });
    await clickTestIdByDom(TID_WORKFLOW_ARTIFACT_CARD, {
      timeout: 30000,
      timeoutMsg: "run 侧板没有出现产物行",
    });
    await waitForTestIdByDom(TID_WORKFLOW_ARTIFACT_PANE, {
      timeout: 20000,
      timeoutMsg: "点产物行后没有打开产物 tab",
    });
    await browser.waitUntil(
      async () =>
        browser.execute(() => Boolean(document.querySelector('[data-artifact-body="markdown"]'))),
      { timeout: 20000, timeoutMsg: "产物 tab 没有画出 markdown 正文" },
    );

    // 3) Click "Open as file": main writes a copy, then hands it to the system default App via shell.openPath (caught by a mock here).
    const openPath = await browser.electron.mock("shell", "openPath");
    await openPath.mockResolvedValue("");
    try {
      const readOpenedPaths = async (): Promise<string[]> => {
        await openPath.update();
        return openPath.mock.calls.map(([path]) => String(path));
      };
      await clickTestIdByDom("workflow-artifact-open-as-file", {
        timeoutMsg: "产物 tab 头部没有「作为文件打开」",
      });
      await browser.waitUntil(async () => (await readOpenedPaths()).length === 1, {
        timeout: 15000,
        timeoutMsg: "「作为文件打开」没有经 shell.openPath 打开文件",
      });
      const [openedPath] = await readOpenedPaths();
      expect(openedPath).toContain(join("tmp", "workflow-artifacts"));
      expect(openedPath!.endsWith(join("v1", `${LAUNCH_ARTIFACT_ID}.md`))).toBe(true);
      expect(await readFile(openedPath!, "utf-8")).toBe(LAUNCH_ARTIFACT_MARKDOWN);

      // 4) Click again: the same version opens the same copy.
      await clickTestIdByDom("workflow-artifact-open-as-file", {
        timeoutMsg: "产物 tab 头部没有「作为文件打开」",
      });
      await browser.waitUntil(async () => (await readOpenedPaths()).length === 2, {
        timeout: 15000,
        timeoutMsg: "第二次「作为文件打开」没有打开文件",
      });
      expect((await readOpenedPaths())[1]).toBe(openedPath);
    } finally {
      await browser.electron.restoreAllMocks();
    }
  });
});
