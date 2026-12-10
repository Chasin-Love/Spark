// Managed worktree tasks (docs/git/worktree.md section 12, WT-01 / WT-05 / WT-08 / WT-09 / WT-29 / WT-30 / WT-34 / WT-35)
// manual-review E2E。
// A worktree is only the session cwd: the workspace is always the project main directory, and the worktree is created by the Host after sending.
// Covers only the local desktop main path; Radix menus need a pointerdown gesture to open, always via openRadixMenu.
import { execFile } from "node:child_process";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import {
  TID_TASK_ROW_WORKTREE_ICON,
  TID_V4_FORK,
  TID_V4_FORK_HERE,
  TID_V4_FORK_TO_WORKTREE,
  TID_WORKSPACE_PATH,
  TID_WORKTREE_CREATED_MARKER,
  TID_WORKTREE_CREATION_CARD,
  TID_WORKTREE_TOGGLE,
} from "@spark/shared/test-ids";
import { DEFAULT_WORKSPACE, clearAppData, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";
import { E2E_REPLY_TOKEN } from "#e2e/helpers/conversation-session";
import { openProjectMenuAction, startDraftFromProject } from "#e2e/helpers/project-sidebar";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const execGit = promisify(execFile);
const TEST_TIMEOUT_MS = 180_000;
// E2E's SPARK_DATA_BASE_DIR is DEFAULT_WORKSPACE's parent directory; the managed root is derived by the same rule as the Host.
const MANAGED_ROOT = join(dirname(DEFAULT_WORKSPACE), ".spark", "worktrees");
const BASELINE_FILE = join(".zcode-e2e", "managed-worktree", "baseline.md");
const WORKTREE_MENU_ACTION = "worktrees";

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execGit("git", args, { cwd });
  return stdout.trim();
}

async function prepareSourceRepository(): Promise<string> {
  await mkdir(dirname(join(DEFAULT_WORKSPACE, BASELINE_FILE)), { recursive: true });
  await execGit("git", ["init", "-q", "-b", "main"], { cwd: DEFAULT_WORKSPACE });
  await git(DEFAULT_WORKSPACE, "config", "user.email", "zcode-e2e@example.invalid");
  await git(DEFAULT_WORKSPACE, "config", "user.name", "ZCode E2E");
  await writeFile(join(DEFAULT_WORKSPACE, BASELINE_FILE), "baseline\n", "utf8");
  await git(DEFAULT_WORKSPACE, "add", BASELINE_FILE);
  await git(DEFAULT_WORKSPACE, "commit", "-qm", "test: managed worktree baseline");
  return await git(DEFAULT_WORKSPACE, "rev-parse", "--abbrev-ref", "HEAD");
}

function isUnderManagedRoot(path: string | null | undefined): path is string {
  if (!path) return false;
  const rel = relative(MANAGED_ROOT, path);
  return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== "..";
}

/** Radix DropdownMenu only responds to the pointerdown gesture; element.click() does not open the portal menu. */
async function openRadixMenu(selector: string, timeoutMsg: string): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute((target) => {
        const element = document.querySelector<HTMLElement>(target);
        if (!element || element.getAttribute("aria-disabled") === "true") return false;
        const init = { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" } as const;
        element.dispatchEvent(new PointerEvent("pointerdown", init));
        element.dispatchEvent(new PointerEvent("pointerup", init));
        return true;
      }, selector),
    { timeout: 15_000, interval: 200, timeoutMsg },
  );
}

async function clickMenuItem(selector: string, timeoutMsg: string): Promise<void> {
  const item = $(selector);
  await item.waitForDisplayed({ timeout: 15_000, timeoutMsg });
  await browser.waitUntil(async () => (await item.getAttribute("data-disabled")) === null, {
    timeout: 15_000,
    timeoutMsg: `${timeoutMsg}（菜单项一直禁用）`,
  });
  await item.click();
}

/** Existing worktree roots under the managed root (<managed root>/<bucket>/<repo name>). */
async function listManagedWorktrees(): Promise<string[]> {
  const buckets = await readdir(MANAGED_ROOT, { withFileTypes: true }).catch(() => []);
  return buckets
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(MANAGED_ROOT, entry.name, basename(DEFAULT_WORKSPACE)));
}

/**
 * Wait for the new managed worktree checkout to finish: the bucket directory appears at allocation, while the worktree directory and the `.git` file exist only after
 * `git worktree add` ends; looking only at the bucket would run git before the checkout completes.
 */
async function waitForNewWorktree(known: readonly string[]): Promise<string> {
  let created: string | undefined;
  await browser.waitUntil(
    async () => {
      for (const path of await listManagedWorktrees()) {
        if (known.includes(path)) continue;
        const dotGit = await stat(join(path, ".git")).catch(() => null);
        if (dotGit?.isFile()) {
          created = path;
          return true;
        }
      }
      return false;
    },
    { timeout: 60_000, interval: 250, timeoutMsg: "受管根目录下没有出现新的 worktree" },
  );
  return created!;
}

/** The header project pill's name is `<repo name> - <bucket>` (section 3.7); the workspace path is still the project main directory. */
async function waitForHeaderWorktree(worktreeRoot: string): Promise<void> {
  const bucket = basename(dirname(worktreeRoot));
  let last = "";
  await browser
    .waitUntil(
      async () => {
        const badge = $(`[data-testid="${TID_WORKSPACE_PATH}"]`);
        if (!(await badge.isExisting())) return false;
        const path = await badge.getAttribute("data-workspace-abs-path");
        const label = (await badge.getAttribute("aria-label")) ?? "";
        last = `path=${path} label=${label}`;
        return path === DEFAULT_WORKSPACE && label.includes(`· ${bucket}`);
      },
      { timeout: 30_000, interval: 250 },
    )
    .catch(() => {
      throw new Error(`头部没有显示 worktree ${bucket}（最后一次：${last}）`);
    });
}

/** The fork button testid suffix of the current last assistant row. */
async function lastForkRowSuffix(): Promise<string> {
  const forkTrigger = await browser.execute((prefix) => {
    const triggers = document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}-"]`);
    return triggers.length > 0 ? triggers[triggers.length - 1]!.getAttribute("data-testid") : null;
  }, TID_V4_FORK);
  if (!forkTrigger) throw new Error("没有可分叉的 assistant 行");
  await openRadixMenu(`[data-testid="${forkTrigger}"]`, "分叉目的地菜单没有打开");
  return forkTrigger.slice(`${TID_V4_FORK}-`.length);
}

/** The composer header's and input box's geometry, used to check that toggling the checkbox causes no layout shift (WT-34). */
async function readComposerGeometry(): Promise<string> {
  return await browser.execute((toggleId) => {
    const label = document.querySelector(`[data-testid="${toggleId}"]`)?.closest("label");
    const header = label?.parentElement;
    const input = document.querySelector('[data-testid="v4-composer-input"]');
    const rect = (el: Element | null | undefined) => {
      if (!el) return "missing";
      const r = el.getBoundingClientRect();
      return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}x${Math.round(r.height)}`;
    };
    return `toggle=${rect(label)} header=${rect(header)} input=${rect(input)}`;
  }, TID_WORKTREE_TOGGLE);
}

/**
 * Record the main area frame by frame: whether the create card exists, the main pane's bound session and the timeline row count (WT-35).
 * Returns a stop function; a frame whose result is "bound to a real session, empty timeline and no create card" is a blank frame.
 */
async function startBlankFrameSampler(): Promise<() => Promise<string[]>> {
  await browser.execute((cardId) => {
    const w = window as unknown as { __wtFrames: string[]; __wtStop: boolean };
    w.__wtFrames = [];
    w.__wtStop = false;
    const tick = () => {
      if (w.__wtStop) return;
      const pane = document.querySelector('[data-testid="v4-session-pane-workspace-main"]');
      const session = pane?.getAttribute("data-session-id") ?? null;
      const rows = pane?.querySelectorAll('[data-testid="v4-timeline"] [data-row-id]').length ?? 0;
      const card = Boolean(document.querySelector(`[data-testid="${cardId}"]`));
      if (!card && session && session !== "draft" && rows === 0)
        w.__wtFrames.push(`session=${session} rows=0 card=false`);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, TID_WORKTREE_CREATION_CARD);
  return async () =>
    await browser.execute(() => {
      const w = window as unknown as { __wtFrames: string[]; __wtStop: boolean };
      w.__wtStop = true;
      return w.__wtFrames;
    });
}

async function sendAndWaitCompleted(marker: string): Promise<void> {
  // No read-only tool prompt: its read target is inside the source repo, and the replay continuation fixture is only registered in the conversation cases;
  // the reply token appears in the prompt itself, so the assistant message must be awaited rather than timeline text, otherwise it passes too early.
  await sendV4Prompt(`${marker}: Reply with exactly "${E2E_REPLY_TOKEN}" and no other text.`);
  await waitForV4TimelineContaining(marker);
  await waitForV4AssistantMessageContaining(E2E_REPLY_TOKEN, 90_000);
  await waitForV4Pane(
    (snapshot) =>
      !snapshot.canStop && Boolean(snapshot.sessionId) && snapshot.sessionId !== "draft",
    `${marker} 的 v4 会话没有完成`,
    90_000,
  );
}

describe("受管 worktree 任务 manual-review E2E", () => {
  let sourceBranch = "";
  let firstWorktree = "";
  let forkWorktree = "";

  before(async () => {
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 30_000);
    sourceBranch = await prepareSourceRepository();
    await prepareV4ConversationE2E();
  });

  after(async () => {
    await rm(MANAGED_ROOT, { recursive: true, force: true });
    await clearAppData();
  });

  it("WT-01: 勾选 worktree 后发送，发送后才创建 worktree，任务在 detached 的 worktree 中运行", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    await startDraftFromProject(DEFAULT_WORKSPACE);
    const toggle = $(`[data-testid="${TID_WORKTREE_TOGGLE}"]`);
    await toggle.waitForDisplayed({ timeout: 30_000, timeoutMsg: "worktree 复选框没有出现" });
    await browser.waitUntil(async () => (await toggle.getAttribute("disabled")) === null, {
      timeout: 30_000,
      timeoutMsg: "worktree 复选框一直禁用（CLI 未声明 worktreeCwd）",
    });
    const geometryBefore = await readComposerGeometry();
    await toggle.click();
    await browser.waitUntil(async () => (await toggle.getAttribute("data-state")) === "checked", {
      timeout: 10_000,
      timeoutMsg: "worktree 复选框没有勾选",
    });
    // WT-34: after switching the branch pill, the composer header's height and control positions stay unchanged.
    expect(await readComposerGeometry()).toBe(geometryBefore);
    // The selection stage creates nothing (section 3.2).
    expect(await listManagedWorktrees()).toEqual([]);

    const stopSampler = await startBlankFrameSampler();
    await sendAndWaitCompleted(`E2E_MANAGED_WORKTREE_CREATE_${Date.now()}`);
    // WT-35: the create view persists until the timeline's first round appears, with no blank frame in between.
    expect(await stopSampler()).toEqual([]);
    firstWorktree = await waitForNewWorktree([]);

    expect(await git(firstWorktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
    expect(await git(DEFAULT_WORKSPACE, "rev-parse", "--abbrev-ref", "HEAD")).toBe(sourceBranch);
    await $(`[data-testid="${TID_WORKTREE_CREATED_MARKER}"]`).waitForExist({
      timeout: 30_000,
      timeoutMsg: '会话历史中没有"已创建 worktree"',
    });
    await $(`[data-testid="${TID_TASK_ROW_WORKTREE_ICON}"]`).waitForExist({
      timeout: 30_000,
      timeoutMsg: "侧栏任务行没有显示 worktree 图标",
    });
    await waitForHeaderWorktree(firstWorktree);
  });

  it("WT-05 / WT-29: 在新 worktree 中分叉，子任务 cwd 是另一个 worktree，并带上父任务的未提交改动", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    if (!isUnderManagedRoot(firstWorktree)) throw new Error("WT-01 没有产出受管 worktree 路径");
    // Prepare three kinds of changes in the parent task cwd: staged, unstaged, untracked.
    await writeFile(join(firstWorktree, "e2e-staged.txt"), "staged\n", "utf8");
    await git(firstWorktree, "add", "e2e-staged.txt");
    await writeFile(join(firstWorktree, BASELINE_FILE), "baseline\nunstaged\n", "utf8");
    await writeFile(join(firstWorktree, "e2e-untracked.txt"), "untracked\n", "utf8");
    const parentStatus = await git(firstWorktree, "status", "--porcelain");
    const rowSuffix = await lastForkRowSuffix();
    await clickMenuItem(
      `[data-testid="${TID_V4_FORK_TO_WORKTREE}-${rowSuffix}"]`,
      "分叉菜单没有在新 worktree 中分叉的选项",
    );

    forkWorktree = await waitForNewWorktree([firstWorktree]);
    expect(await git(forkWorktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
    await waitForV4AssistantMessageContaining(E2E_REPLY_TOKEN, 60_000);
    await $(`[data-testid="${TID_WORKTREE_CREATED_MARKER}"]`).waitForExist({
      timeout: 30_000,
      timeoutMsg: '子任务历史中没有"已创建 worktree"',
    });
    await waitForHeaderWorktree(forkWorktree);
    // WT-29: the child task opening means the creation (with carried-over changes) is done. The staging split stays unchanged, untracked files are copied;
    // the parent directory's git state is unchanged.
    expect(await git(forkWorktree, "diff", "--cached", "--name-only")).toBe("e2e-staged.txt");
    expect(await git(forkWorktree, "diff", "--name-only")).toBe(BASELINE_FILE.split(sep).join("/"));
    expect(await git(forkWorktree, "ls-files", "--others", "--exclude-standard")).toBe(
      "e2e-untracked.txt",
    );
    expect(await git(firstWorktree, "status", "--porcelain")).toBe(parentStatus);
    // Restore the parent worktree; WT-08 deletes a clean worktree.
    await git(firstWorktree, "reset", "--hard", "-q");
    await git(firstWorktree, "clean", "-fdq");
  });

  it('WT-30: 在 worktree 任务中"在当前 worktree 中分叉"，子任务共用同一个 worktree', async function () {
    this.timeout(TEST_TIMEOUT_MS);
    if (!isUnderManagedRoot(forkWorktree)) throw new Error("WT-05 没有产出受管 worktree 路径");
    const iconsBefore = await $$(`[data-testid="${TID_TASK_ROW_WORKTREE_ICON}"]`).length;
    const parentSession = await $(`[data-testid="v4-session-pane-workspace-main"]`).getAttribute(
      "data-session-id",
    );
    const rowSuffix = await lastForkRowSuffix();
    const here = $(`[data-testid="${TID_V4_FORK_HERE}-${rowSuffix}"]`);
    await here.waitForDisplayed({ timeout: 15_000, timeoutMsg: "分叉菜单没有第一项" });
    expect((await here.getText()).toLowerCase()).toContain("worktree");
    const known = await listManagedWorktrees();
    await here.click();
    await browser.waitUntil(
      async () =>
        (await $(`[data-testid="v4-session-pane-workspace-main"]`).getAttribute(
          "data-session-id",
        )) !== parentSession,
      { timeout: 30_000, timeoutMsg: "没有打开分叉出的子任务" },
    );
    await waitForHeaderWorktree(forkWorktree);
    await browser.waitUntil(
      async () => (await $$(`[data-testid="${TID_TASK_ROW_WORKTREE_ICON}"]`).length) > iconsBefore,
      { timeout: 30_000, timeoutMsg: "子任务行没有显示 worktree 图标" },
    );
    // Share the parent task's worktree, creating no new one.
    expect(await listManagedWorktrees()).toEqual(known);
  });

  it("WT-08/WT-09: 管理弹窗中有改动的 worktree 不可删除，干净的 worktree 删除后目录消失", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    // Depends on the paths produced by WT-01/WT-05; fail directly when missing, avoiding writing dirty files into the process cwd.
    if (!isUnderManagedRoot(firstWorktree) || !isUnderManagedRoot(forkWorktree))
      throw new Error("前置用例没有产出受管 worktree 路径");
    const dirtyFile = join(forkWorktree, "e2e-dirty.txt");
    await writeFile(dirtyFile, "dirty\n", "utf8");
    await openProjectMenuAction(DEFAULT_WORKSPACE, WORKTREE_MENU_ACTION);
    await $(`[data-testid="managed-worktrees-dialog"]`).waitForDisplayed({
      timeout: 15_000,
      timeoutMsg: "Worktrees 管理弹窗没有打开",
    });
    const rowSelector = (path: string) =>
      `[data-testid="managed-worktree-row"][data-path=${JSON.stringify(path)}]`;
    await $(rowSelector(firstWorktree)).waitForDisplayed({ timeout: 30_000 });
    await $(rowSelector(forkWorktree)).waitForDisplayed({ timeout: 30_000 });

    const dirtyDelete = $(`${rowSelector(forkWorktree)} [data-testid="managed-worktree-delete"]`);
    expect(await dirtyDelete.getAttribute("aria-disabled")).toBe("true");

    await $(`${rowSelector(firstWorktree)} [data-testid="managed-worktree-delete"]`).click();
    const confirm = $(`[data-testid="managed-worktree-delete-confirm-action"]`);
    await confirm.waitForDisplayed({ timeout: 15_000, timeoutMsg: "删除确认框没有出现" });
    await confirm.click();
    await $(rowSelector(firstWorktree)).waitForExist({
      reverse: true,
      timeout: 60_000,
      timeoutMsg: "删除后 worktree 行仍在列表中",
    });
    const removed = await stat(firstWorktree).then(
      () => false,
      () => true,
    );
    expect(removed).toBe(true);
    await rm(dirtyFile, { force: true });
  });
});
