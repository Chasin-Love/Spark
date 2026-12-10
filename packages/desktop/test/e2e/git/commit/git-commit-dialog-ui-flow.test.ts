import { openStatusCapsule } from "#e2e/helpers/status-capsule";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { DEFAULT_WORKSPACE, clearAppData, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";
import {
  E2E_REPLY_TOKEN,
  buildReadonlyToolPrompt,
  ensureReadonlyToolFixtureFile,
} from "#e2e/helpers/conversation-session";
import { sel } from "#e2e/helpers/selectors";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const TEST_TIMEOUT_MS = 120000;
const COMMIT_MESSAGE = "test(git): verify commit dialog keyboard flow";
const TARGET_BRANCH = "e2e-target";
const TID_GIT_ACTION_TRIGGER = "git-action-trigger";
const TID_GIT_COMMIT_ACTION_COMMAND = "git-commit-action-command";
const TID_GIT_COMMIT_ACTION_ITEM = "git-commit-action-item";
const TID_GIT_COMMIT_DIALOG = "git-commit-dialog";
const TID_GIT_COMMIT_GENERATE_BUTTON = "git-commit-generate-button";
const TID_GIT_COMMIT_INCLUDE_UNSTAGED = "git-commit-include-unstaged";
const TID_GIT_COMMIT_MESSAGE_INPUT = "git-commit-message-input";
const GIT_FIXTURE_FILE = join(".forge-e2e", "git-commit-dialog", "tracked-file.md");
const GIT_FIXTURE_STAGED_FILE = join(".forge-e2e", "git-commit-dialog", "staged-file.md");
const execGit = promisify(execFile);

function testId(base: string, suffix: string): string {
  return `${base}-${suffix}`;
}

describe("Git 提交弹窗 UI manual-review E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("GCD-UI-01: 打开提交弹窗后可聚焦输入、切换未暂存范围、用方向键切换 Command 动作并展开分支列表", async function () {
    this.timeout(TEST_TIMEOUT_MS);

    await enlargeWindowIfSupported();
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30000);
    await prepareGitRepositoryFixture();
    await createActiveTaskForSummaryPanel();
    await expandSummaryPanelIfCollapsed();
    await openCommitDialog();
    await waitForCommitDialogReady();

    await assertDialogOverlayVisible();
    // Corner-radius spec migration: the commit dialog once locally overrode to xl; read the computed style to guard against overriding the shared 2xl default.
    const radius = await browser.execute((id) => {
      const dialog = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      if (!dialog) throw new Error("Git 提交弹窗不存在");
      return getComputedStyle(dialog).borderTopLeftRadius;
    }, TID_GIT_COMMIT_DIALOG);
    expect(radius).toBe("16px");
    await assertMessageInputFocused();
    await assertGenerateButtonIsIconOnly();
    await setCommitMessage(COMMIT_MESSAGE);
    await toggleIncludeUnstaged();

    await assertSelectedAction("commit");
    await pressArrowInMessageInput("ArrowDown");
    await assertSelectedAction("commitAndPush");
    await assertSelectedActionShowsShortcutOnly("commitAndPush");
    await pressArrowInMessageInput("ArrowUp");
    await assertSelectedAction("commit");

    await focusActionCommand();
    await browser.keys("ArrowDown");
    await assertSelectedAction("commitAndPush");

    await openBranchSwitcherFromDialog();
    await waitForBranchOption(TARGET_BRANCH);
  });
});

async function enlargeWindowIfSupported() {
  try {
    await browser.setWindowSize(1440, 900);
  } catch {
    // Electron Chromedriver does not always support window/rect; width only affects the summary panel's auto-expand strategy.
  }
}

async function prepareGitRepositoryFixture(): Promise<void> {
  const fixturePath = join(DEFAULT_WORKSPACE, GIT_FIXTURE_FILE);
  await mkdir(dirname(fixturePath), { recursive: true });
  await execGit("git", ["init", "-q"], { cwd: DEFAULT_WORKSPACE });
  await execGit("git", ["config", "user.email", "forge-e2e@example.invalid"], {
    cwd: DEFAULT_WORKSPACE,
  });
  await execGit("git", ["config", "user.name", "Forge E2E"], {
    cwd: DEFAULT_WORKSPACE,
  });
  await writeFile(fixturePath, "baseline\n", "utf8");
  await execGit("git", ["add", GIT_FIXTURE_FILE], { cwd: DEFAULT_WORKSPACE });
  await execGit("git", ["commit", "-qm", "test: git dialog baseline"], {
    cwd: DEFAULT_WORKSPACE,
  });
  await execGit("git", ["branch", "-f", TARGET_BRANCH], {
    cwd: DEFAULT_WORKSPACE,
  });
  // This case turns off "包含未暂存更改" (include unstaged changes). So the fixture must provide both a staged and an unstaged
  // change; with only unstaged changes before, the commit action correctly became disabled after the toggle, which was misjudged as a UI regression.
  await writeFile(
    join(DEFAULT_WORKSPACE, GIT_FIXTURE_STAGED_FILE),
    "staged working tree change\n",
    "utf8",
  );
  await execGit("git", ["add", GIT_FIXTURE_STAGED_FILE], {
    cwd: DEFAULT_WORKSPACE,
  });
  await writeFile(fixturePath, "baseline\nworking tree change\n", "utf8");
}

async function createActiveTaskForSummaryPanel() {
  await ensureReadonlyToolFixtureFile();
  await prepareV4ConversationE2E();
  const marker = `E2E_GIT_COMMIT_DIALOG_${Date.now()}`;
  await sendV4Prompt(buildReadonlyToolPrompt(marker));
  await waitForV4TimelineContaining(marker);
  await waitForV4TimelineContaining(E2E_REPLY_TOKEN, 90000);
  await waitForV4Pane(
    (snapshot) =>
      !snapshot.canStop && Boolean(snapshot.sessionId) && snapshot.sessionId !== "draft",
    "Git 提交弹窗 E2E 的真实 v4 session 没有完成",
    90000,
  );

  // Reason for the fix: stuffing a task the CLI does not have into Zustand directly gets cleared by the v4 session subscription validation,
  // causing activeTaskId to race back to zero. The test must build the active task through real createSession/sendText.
  await $('[data-status-capsule="git"]').waitForDisplayed({
    timeout: 30000,
    timeoutMsg: "Git 提交弹窗 E2E 没有显示摘要面板",
  });
}

interface SummaryPanelSnapshot {
  buttonCount?: number;
  exists: boolean;
  gitActionVisible?: boolean;
  state?: string | null;
  text?: string;
}

async function expandSummaryPanelIfCollapsed() {
  await openStatusCapsule("git");
}

async function openCommitDialog() {
  let latest: SummaryPanelSnapshot | null = null;

  try {
    await browser.waitUntil(
      async () => {
        const result = (await browser.execute(
          (panelTestId: string, triggerTestId: string) => {
            const panel = document.querySelector<HTMLElement>(panelTestId);
            const testIdTrigger = Array.from(
              document.querySelectorAll<HTMLElement>(`[data-testid="${triggerTestId}"]`),
            ).find((element) => {
              const disabled =
                (element instanceof HTMLButtonElement ||
                  element instanceof HTMLInputElement ||
                  element instanceof HTMLTextAreaElement) &&
                element.disabled;
              // macOS ChromeDriver may report an already-rendered
              // button as 0x0 after the status panel's container query switches; the test id and disabled are the interaction contract here, and DOM click
              // is exactly the path the generic helper uses to handle this WebDriver limitation cross-platform.
              return !disabled;
            });
            // The Git summary card composes change stats into the visible copy (e.g. "提交或推送更改+3-0" (commit or push changes +3-0)).
            // Keep test id priority, staying compatible with old render trees that expose only the copy entry.
            const trigger =
              testIdTrigger ??
              Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((element) => {
                const text = element.innerText.trim();
                const label = element.getAttribute("aria-label")?.trim();
                return (
                  !element.disabled &&
                  [text, label].some(
                    (value) =>
                      value?.startsWith("Commit or push") || value?.startsWith("提交或推送"),
                  )
                );
              });
            trigger?.click();
            return {
              buttonCount: panel?.querySelectorAll("button").length,
              exists: Boolean(trigger),
              gitActionVisible: Boolean(trigger),
              state: panel?.getAttribute("data-state"),
              text: panel?.textContent?.trim().slice(0, 200) ?? "",
            };
          },
          '[data-status-capsule-content="git"]',
          TID_GIT_ACTION_TRIGGER,
        )) as SummaryPanelSnapshot;
        latest = result;
        return result.gitActionVisible === true;
      },
      {
        timeout: 30000,
        timeoutMsg: "Git 提交或推送入口没有出现或不可点击",
      },
    );
  } catch (error) {
    throw new Error(`Git 提交或推送入口没有出现或不可点击: ${JSON.stringify(latest)}`, {
      cause: error,
    });
  }
}

async function waitForCommitDialogReady() {
  await $(sel(TID_GIT_COMMIT_DIALOG)).waitForDisplayed({
    timeout: 30000,
    timeoutMsg: "Git 提交弹窗没有打开",
  });
  await $(sel(TID_GIT_COMMIT_MESSAGE_INPUT)).waitForDisplayed({
    timeout: 30000,
    timeoutMsg: "Git 提交信息输入框没有出现",
  });
}

async function assertDialogOverlayVisible() {
  await browser.waitUntil(
    () => browser.execute(() => Boolean(document.querySelector('[data-slot="dialog-overlay"]'))),
    {
      timeout: 10000,
      timeoutMsg: "Git 提交弹窗没有显示 overlay",
    },
  );
}

async function assertMessageInputFocused() {
  await browser.waitUntil(
    () =>
      browser.execute(
        (inputTestId: string) =>
          document.activeElement?.getAttribute("data-testid") === inputTestId,
        TID_GIT_COMMIT_MESSAGE_INPUT,
      ),
    {
      timeout: 10000,
      timeoutMsg: "提交弹窗打开后没有自动聚焦提交信息输入框",
    },
  );
}

async function assertGenerateButtonIsIconOnly() {
  const snapshot = (await browser.execute((buttonTestId: string) => {
    const button = document.querySelector<HTMLElement>(`[data-testid="${buttonTestId}"]`);
    return {
      exists: Boolean(button),
      hasIcon: Boolean(button?.querySelector("svg")),
      text: button?.textContent?.trim() ?? "",
    };
  }, TID_GIT_COMMIT_GENERATE_BUTTON)) as {
    exists: boolean;
    hasIcon: boolean;
    text: string;
  };

  expect(snapshot).toEqual({ exists: true, hasIcon: true, text: "" });
}

async function setCommitMessage(message: string) {
  const input = $(sel(TID_GIT_COMMIT_MESSAGE_INPUT));
  await input.setValue(message);
  expect(await input.getValue()).toBe(message);
}

async function toggleIncludeUnstaged() {
  const checkbox = $(sel(TID_GIT_COMMIT_INCLUDE_UNSTAGED));
  await checkbox.waitForDisplayed({
    timeout: 10000,
    timeoutMsg: "包含未暂存更改 checkbox 没有出现",
  });
  expect(await checkbox.getAttribute("aria-checked")).toBe("true");
  await checkbox.click();
  await browser.waitUntil(async () => (await checkbox.getAttribute("aria-checked")) === "false", {
    timeout: 10000,
    timeoutMsg: "包含未暂存更改 checkbox 点击后没有切到 false",
  });
}

async function pressArrowInMessageInput(key: "ArrowDown" | "ArrowUp") {
  const input = $(sel(TID_GIT_COMMIT_MESSAGE_INPUT));
  await input.click();
  await browser.keys(key);
}

async function focusActionCommand() {
  await browser.execute((commandTestId: string) => {
    const command = document.querySelector<HTMLElement>(`[data-testid="${commandTestId}"]`);
    command?.focus();
  }, TID_GIT_COMMIT_ACTION_COMMAND);
}

async function assertSelectedAction(actionId: string) {
  await browser.waitUntil(async () => (await getSelectedActionId()) === actionId, {
    timeout: 10000,
    timeoutMsg: `提交弹窗选中动作不是 ${actionId}`,
  });
}

async function getSelectedActionId() {
  return browser.execute((actionItemBaseTestId: string) => {
    const prefix = `${actionItemBaseTestId}-`;
    const selected = Array.from(
      document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"][data-selected="true"]`),
    )[0];
    return selected?.dataset.testid?.slice(prefix.length) ?? null;
  }, TID_GIT_COMMIT_ACTION_ITEM);
}

async function assertSelectedActionShowsShortcutOnly(actionId: string) {
  const actionTestId = testId(TID_GIT_COMMIT_ACTION_ITEM, actionId);
  const snapshot = (await browser.execute((currentActionTestId: string) => {
    const action = document.querySelector<HTMLElement>(`[data-testid="${currentActionTestId}"]`);
    return {
      checked: action?.getAttribute("data-checked") ?? null,
      hasShortcut: Boolean(action?.querySelector('[data-slot="command-shortcut"]')),
    };
  }, actionTestId)) as { checked: string | null; hasShortcut: boolean };

  expect(snapshot).toEqual({ checked: null, hasShortcut: true });
}

async function openBranchSwitcherFromDialog() {
  await browser.waitUntil(
    async () =>
      browser.execute((dialogTestId: string) => {
        const dialog = document.querySelector(`[data-testid="${dialogTestId}"]`);
        const trigger = dialog
          ?.querySelector('[data-branch-switcher-primary-icon="true"]')
          ?.closest("button");
        trigger?.click();
        return Boolean(trigger);
      }, TID_GIT_COMMIT_DIALOG),
    {
      timeout: 10000,
      timeoutMsg: "提交弹窗顶部的分支切换入口没有出现",
    },
  );
}

async function waitForBranchOption(branchName: string) {
  await browser.waitUntil(
    () =>
      browser.execute(() =>
        Array.from(document.querySelectorAll<HTMLElement>('[data-slot="command-item"]')).some(
          (item) => item.textContent?.includes("e2e-target"),
        ),
      ),
    {
      timeout: 15000,
      timeoutMsg: `分支下拉列表没有展示可切换分支 ${branchName}`,
    },
  );
}
