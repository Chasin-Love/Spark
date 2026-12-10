import { basename as posixBasename } from "node:path/posix";
import { basename as win32Basename } from "node:path/win32";
import {
  TID_COMPOSER_WORKSPACE_TRIGGER,
  TID_TASK_ITEM,
  TID_V4_COMPOSER_INPUT,
  TID_V4_SESSION_PANE,
  TID_VIRTUAL_PROJECT_CREATE_TASK,
  TID_VIRTUAL_PROJECT_FILES,
  TID_VIRTUAL_PROJECT_MENU,
  TID_VIRTUAL_PROJECT_ROW,
  TID_VIRTUAL_PROJECT_TOGGLE,
  TID_WORKSPACE_FILE_TREE_PANEL,
  testId,
  virtualProjectActionTestId,
} from "@spark/shared/test-ids";

/** Start a real project drag; the caller keeps verifying and cancels via Escape / releaseActions. */
export async function startProjectPointerDrag(selector: string) {
  await browser.releaseActions();
  const position = await browser.execute((query) => {
    const rect = document.querySelector(query)!.getBoundingClientRect();
    return {
      x: Math.round(rect.left + 14),
      y: Math.round(rect.top + rect.height / 2),
      top: rect.top,
    };
  }, selector);
  await browser.performActions([
    {
      type: "pointer",
      id: "project-drag",
      parameters: { pointerType: "mouse" },
      actions: [
        { type: "pointerMove", x: position.x, y: position.y, duration: 0 },
        { type: "pointerDown", button: 0 },
        { type: "pointerMove", x: position.x, y: position.y + 8, duration: 0 },
      ],
    },
  ]);
  // A threshold-crossing event only activates the sensor; wait for that owner's state before sending the second move, avoiding event merging into zero displacement.
  await browser.waitUntil(async () => (await $(selector).getAttribute("aria-pressed")) === "true", {
    timeout: 5000,
    timeoutMsg: "项目拖拽未激活",
  });
  await browser.performActions([
    {
      type: "pointer",
      id: "project-drag",
      parameters: { pointerType: "mouse" },
      actions: [{ type: "pointerMove", x: position.x, y: position.y + 24, duration: 0 }],
    },
  ]);
  return position;
}

/**
 * Project sidebar E2E locating helper.
 *
 * After the 2026-09 virtual project refactor, the sidebar no longer renders real directory nodes (the old TID_WORKSPACE_ITEM);
 * an old workspace first migrates into a "same-named single-root project": project name = directory basename
 * (same rule as packages/services/src/project-storage/migrate-projects.ts),
 * and the project `<section>` carries data-project-id / data-project-name. Locating is unified by project name here,
 * and E2E fixture workspace basenames are unique to each other (SparkProject, PassiveWorkspace-01...).
 */
export function projectNameForWorkspace(workspacePath: string): string {
  return (
    (workspacePath.includes("\\") ? win32Basename(workspacePath) : posixBasename(workspacePath)) ||
    workspacePath
  );
}

export function projectSectionSelector(workspacePath: string): string {
  return `[data-project-id][data-project-name=${JSON.stringify(projectNameForWorkspace(workspacePath))}]`;
}

export function projectRowSelector(workspacePath: string): string {
  return `${projectSectionSelector(workspacePath)} [data-testid="${TID_VIRTUAL_PROJECT_ROW}"]`;
}

interface WaitOptions {
  timeout?: number;
  timeoutMsg?: string;
}

async function projectRowExists(workspacePath: string): Promise<boolean> {
  try {
    return await browser.execute(
      (selector) => Boolean(document.querySelector(selector)),
      projectRowSelector(workspacePath),
    );
  } catch {
    // During a renderer reload, WebDriver briefly loses the execution context, treated as not ready.
    return false;
  }
}

export async function waitForProjectRow(
  workspacePath: string,
  { timeout = 30_000, timeoutMsg = `侧栏没有显示项目: ${workspacePath}` }: WaitOptions = {},
): Promise<void> {
  await browser.waitUntil(() => projectRowExists(workspacePath), {
    timeout,
    interval: 100,
    timeoutMsg,
  });
}

export async function waitForProjectRowGone(
  workspacePath: string,
  { timeout = 30_000, timeoutMsg = `项目移除后仍在侧栏: ${workspacePath}` }: WaitOptions = {},
): Promise<void> {
  await browser.waitUntil(async () => !(await projectRowExists(workspacePath)), {
    timeout,
    interval: 100,
    timeoutMsg,
  });
}

/** Wait for the project rows of a set of workspaces to all appear in the sidebar (startup recovery / first migration complete). */
export async function waitForRestoredProjects(
  workspacePaths: string[],
  timeout = 30_000,
): Promise<void> {
  await browser.waitUntil(
    async () => {
      for (const workspacePath of workspacePaths) {
        if (!(await projectRowExists(workspacePath))) return false;
      }
      return true;
    },
    {
      timeout,
      interval: 250,
      timeoutMsg: `${workspacePaths.length} 个恢复 workspace 没有全部出现在项目侧栏`,
    },
  );
}

async function readProjectExpanded(workspacePath: string): Promise<boolean> {
  return browser.execute(
    (selector, toggleTestId) =>
      document
        .querySelector(selector)
        ?.querySelector(`[data-testid="${toggleTestId}"]`)
        ?.getAttribute("aria-expanded") === "true",
    projectSectionSelector(workspacePath),
    TID_VIRTUAL_PROJECT_TOGGLE,
  );
}

/** Ensure the project row is expanded (task list visible); corresponds to the old ensureWorkspaceItemExpanded. */
export async function ensureProjectExpanded(
  workspacePath: string,
  timeout = 30_000,
): Promise<void> {
  await waitForProjectRow(workspacePath, { timeout });
  if (!(await readProjectExpanded(workspacePath))) {
    await clickProjectAction(workspacePath, TID_VIRTUAL_PROJECT_TOGGLE, {
      timeout: 15_000,
      timeoutMsg: `侧栏项目不可展开: ${workspacePath}`,
    });
  }
  // Bug root cause: under slow rendering, a successful DOM click only means the event was dispatched; the project tree's React
  // expand commit may still land in a later frame; uniformly wait for the aria terminal state, avoiding each case looking for tasks early.
  await browser.waitUntil(() => readProjectExpanded(workspacePath), {
    timeout: 15_000,
    timeoutMsg: `侧栏项目没有完成展开: ${workspacePath}`,
  });
}

/**
 * Move the pointer off the project row, closing the project detail hover card.
 *
 * Fix reason: since 738c1488f1 local projects also have a directory detail hover card. Project row actions go through DOM clicks,
 * so the WebDriver pointer stays on the project row, the card stays open and covers the conversation area on the right (such as the Composer mode selector),
 * and later waitForClickable keeps failing. A real user moves the mouse away after clicking; here the pointer moves to blank space in the viewport's top-left corner.
 */
export async function leaveProjectRowHover(): Promise<void> {
  await browser.performActions([
    {
      type: "pointer",
      id: "project-hover-leave",
      parameters: { pointerType: "mouse" },
      actions: [{ type: "pointerMove", origin: "viewport", x: 1, y: 1, duration: 0 }],
    },
  ]);
  await browser.releaseActions();
}

/** Really hover the project row; the hover action area (file tree / new task / more) mounts by hover opacity. */
export async function hoverProjectRow(workspacePath: string, timeout = 15_000): Promise<void> {
  const row = $(projectRowSelector(workspacePath));
  await row.waitForDisplayed({ timeout, timeoutMsg: `侧栏没有可悬停的项目行: ${workspacePath}` });
  await row.moveTo();
}

/** DOM-click a data-testid inside a project section (toggle / files / create-task / menu...). */
export async function clickProjectAction(
  workspacePath: string,
  actionTestId: string,
  {
    timeout = 15_000,
    timeoutMsg = `项目 ${workspacePath} 没有可点击的 ${actionTestId}`,
  }: WaitOptions = {},
): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(
        (selector, targetTestId) => {
          const target = document
            .querySelector(selector)
            ?.querySelector<HTMLButtonElement>(`[data-testid="${targetTestId}"]`);
          if (!target || target.disabled) return false;
          target.click();
          return true;
        },
        projectSectionSelector(workspacePath),
        actionTestId,
      ),
    { timeout, interval: 100, timeoutMsg },
  );
}

/** Open the file tree panel of the project's main directory; corresponds to the old "hover workspace row -> file tree button". */
export async function openProjectFileTree(
  workspacePath: string,
  { timeout = 15_000, timeoutMsg = "没有找到项目文件树入口" }: WaitOptions = {},
): Promise<void> {
  await hoverProjectRow(workspacePath, timeout);
  await clickProjectAction(workspacePath, TID_VIRTUAL_PROJECT_FILES, { timeout, timeoutMsg });
  await leaveProjectRowHover();
  await browser.waitUntil(
    () =>
      browser.execute(
        (panelTestId) => Boolean(document.querySelector(`[data-testid="${panelTestId}"]`)),
        TID_WORKSPACE_FILE_TREE_PANEL,
      ),
    { timeout, timeoutMsg: "文件树面板没有打开" },
  );
}

/** Start a new task draft from the project row (cwd = the project's main directory). */
export async function startDraftFromProject(
  workspacePath: string,
  options: { workspaceIdentity?: string } = {},
): Promise<void> {
  let workspaceIdentity = options.workspaceIdentity?.trim();
  let projectName = projectNameForWorkspace(workspacePath);
  if (!workspaceIdentity) {
    const project = $(projectSectionSelector(workspacePath));
    await project.waitForDisplayed({ timeout: 30_000 });
    workspaceIdentity =
      (await project.getAttribute("data-project-workspace-identity")) || undefined;
  }
  // Remote drafts are stored by Source identity; when only a directory is passed, the identity is still read from the target project, never waiting forever for a nonexistent path key.
  const draftKey = workspaceIdentity || workspacePath;
  const previousDraftVersion = await browser.execute((key) => {
    const bridge = (
      window as unknown as {
        __forgeSessionStoreE2E?: {
          getState(): { workspaces: Record<string, { draftFocusVersion?: number }> };
        };
      }
    ).__forgeSessionStoreE2E;
    return bridge?.getState().workspaces[key]?.draftFocusVersion ?? 0;
  }, draftKey);
  if (workspaceIdentity) {
    // Same-named same-path projects can exist across Sources; with an explicit identity it must not land on the first row matching by name.
    const project = $(`[data-project-workspace-identity=${JSON.stringify(workspaceIdentity)}]`);
    await project.waitForDisplayed({ timeout: 30_000 });
    // When reusing a remote server, project names may get an automatic duplicate suffix; navigation locates by identity, and display assertions must read the real name.
    const actualProjectName = await project.getAttribute("data-project-name");
    if (!actualProjectName) throw new Error(`远端项目缺少显示名: ${workspaceIdentity}`);
    projectName = actualProjectName;
    await project.moveTo();
    await project.$(`[data-testid="${TID_VIRTUAL_PROJECT_CREATE_TASK}"]`).click();
  } else {
    await hoverProjectRow(workspacePath);
    await clickProjectAction(workspacePath, TID_VIRTUAL_PROJECT_CREATE_TASK, {
      timeoutMsg: `项目 ${workspacePath} 没有可用的新建任务入口`,
    });
  }
  await leaveProjectRowHover();
  // Merge adaptation: switching projects briefly keeps the old input box during the exit animation; waiting only for the navigation path would send to the old session.
  // Count only the main pane; a side chat legitimately keeps its own input box, so the whole page cannot be required to have just one input box.
  // Wait for the main pane's old input box to be removed, then confirm the target project's empty draft, preventing sends to the exiting session.
  await browser.waitUntil(
    () =>
      browser.execute(
        (inputId, panePrefix, workspaceTriggerId, projectName, identity, key, previousVersion) => {
          const inputs = document.querySelectorAll(
            `[data-testid="${panePrefix}-workspace-main"] [data-testid="${inputId}"]`,
          );
          const pane = inputs[0]?.closest<HTMLElement>(`[data-testid^="${panePrefix}-"]`);
          const trigger = document.querySelector<HTMLElement>(
            `[data-testid="${workspaceTriggerId}"]`,
          );
          const activeIdentity = identity
            ? (
                window as Window & {
                  __forgeTabStoreE2E?: {
                    getState(): { activeWorkspaceIdentity?: string | null };
                  };
                }
              ).__forgeTabStoreE2E?.getState().activeWorkspaceIdentity
            : undefined;
          return (
            // Directory preparation is async; when the same project already shows a draft, the old DOM cannot prove this new-task creation was submitted.
            ((
              window as unknown as {
                __forgeSessionStoreE2E?: {
                  getState(): { workspaces: Record<string, { draftFocusVersion?: number }> };
                };
              }
            ).__forgeSessionStoreE2E?.getState().workspaces[key]?.draftFocusVersion ?? 0) >
              previousVersion &&
            (!identity || activeIdentity === identity) &&
            inputs.length === 1 &&
            pane?.dataset.sessionId === "draft" &&
            trigger?.innerText.trim() === projectName
          );
        },
        TID_V4_COMPOSER_INPUT,
        TID_V4_SESSION_PANE,
        TID_COMPOSER_WORKSPACE_TRIGGER,
        projectName,
        workspaceIdentity,
        draftKey,
        previousDraftVersion,
      ),
    { timeout: 30_000, timeoutMsg: `项目 ${workspacePath} 的新任务输入框尚未就绪` },
  );
}

/** Open the project row's more menu and pick an action (edit / pin / delete / remove-entry). */
export async function openProjectMenuAction(
  workspacePath: string,
  actionId: string,
  { timeout = 30_000 }: WaitOptions = {},
): Promise<void> {
  await hoverProjectRow(workspacePath, timeout);
  // Bug root cause: the Radix DropdownMenu trigger depends on the pointerdown gesture; element.click() only dispatches
  // click, so the portal menu does not open; the pointer chain is completed here.
  await browser.waitUntil(
    () =>
      browser.execute(
        (selector, menuTestId) => {
          const trigger = document
            .querySelector(selector)
            ?.querySelector<HTMLButtonElement>(`[data-testid="${menuTestId}"]`);
          if (!trigger || trigger.disabled) return false;
          trigger.dispatchEvent(
            new PointerEvent("pointerdown", {
              bubbles: true,
              cancelable: true,
              button: 0,
              pointerId: 1,
              pointerType: "mouse",
            }),
          );
          trigger.dispatchEvent(
            new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }),
          );
          trigger.click();
          return true;
        },
        projectSectionSelector(workspacePath),
        TID_VIRTUAL_PROJECT_MENU,
      ),
    { timeout, timeoutMsg: `项目 ${workspacePath} 没有显示更多菜单入口` },
  );
  const itemTestId = virtualProjectActionTestId(actionId);
  await browser.waitUntil(
    () =>
      browser.execute((targetTestId) => {
        const item = document.querySelector<HTMLElement>(`[data-testid="${targetTestId}"]`);
        if (!item || item.getAttribute("aria-disabled") === "true") return false;
        item.click();
        return true;
      }, itemTestId),
    { timeout: 15_000, timeoutMsg: `项目 ${workspacePath} 菜单没有 ${actionId} 动作` },
  );
}

export interface ProjectTaskRowState {
  active: boolean;
  error: boolean;
  exists: boolean;
  inProject: boolean;
  running: boolean;
}

/** Read whether a task row exists inside the target project section and its display state. */
export async function readProjectTaskRowState(
  taskId: string,
  workspacePath: string,
  workspaceIdentity?: string,
): Promise<ProjectTaskRowState> {
  return browser.execute(
    (taskTestId, sectionSelector) => {
      const taskRow = Array.from(document.querySelectorAll<HTMLElement>("[data-testid]")).find(
        (element) => element.dataset.testid === taskTestId,
      );
      const section = document.querySelector(sectionSelector);
      return {
        active: taskRow?.classList.contains("bg-selected") ?? false,
        error: Boolean(taskRow?.querySelector('[data-error-indicator="true"]')),
        exists: Boolean(taskRow),
        inProject: Boolean(taskRow && section?.contains(taskRow)),
        running: Boolean(taskRow?.querySelector(".animate-spin")),
      };
    },
    testId(TID_TASK_ITEM, taskId),
    // A remote project's display name may carry device info, so ownership cannot be inferred from the directory basename; match the stable identity first.
    workspaceIdentity
      ? `[data-project-id][data-project-workspace-identity=${JSON.stringify(workspaceIdentity)}]`
      : projectSectionSelector(workspacePath),
  );
}

export async function waitForTaskRowInProject(
  taskId: string,
  workspacePath: string,
  {
    timeout = 30_000,
    timeoutMsg = `task ${taskId} 没有出现在项目 ${workspacePath} 下`,
  }: WaitOptions = {},
): Promise<void> {
  await waitForProjectRow(workspacePath, { timeout });
  await browser.waitUntil(
    async () => {
      // A remote project offline has its toggle disabled and task list unrendered; this only expands best-effort,
      // with the task row itself appearing as the criterion that the host is back online and the task is in place.
      if (!(await readProjectExpanded(workspacePath))) {
        await browser.execute(
          (selector, toggleTestId) => {
            const toggle = document
              .querySelector(selector)
              ?.querySelector<HTMLButtonElement>(`[data-testid="${toggleTestId}"]`);
            if (toggle && !toggle.disabled) toggle.click();
          },
          projectSectionSelector(workspacePath),
          TID_VIRTUAL_PROJECT_TOGGLE,
        );
      }
      const state = await readProjectTaskRowState(taskId, workspacePath);
      return state.exists && state.inProject && !state.error;
    },
    { timeout, interval: 250, timeoutMsg },
  );
}

/** The remote identity comes from the project row; the Host wrapper layer no longer exists. */
export async function readRemoteHostIdForProject(workspacePath: string): Promise<string | null> {
  return browser.execute(
    (selector) => document.querySelector(selector)?.getAttribute("data-project-host") ?? null,
    projectSectionSelector(workspacePath),
  );
}

/** Device connect actions live in the project row menu, still handed to the same Host connection port. */
export async function clickRemoteHostConnect(
  workspacePath: string,
  options: WaitOptions = {},
): Promise<void> {
  await openProjectMenuAction(workspacePath, "connect", options);
}

/** Only the system dialog's user choice is replaced; the real renderer -> preload -> main multi-directory chain is kept. */
export async function selectNativeProjectDirectories(paths: string[]) {
  const picker = await browser.electron.mock("dialog", "showOpenDialog");
  try {
    await picker.mockResolvedValueOnce({ canceled: paths.length === 0, filePaths: paths });
    await $('[data-testid="virtual-project-browse"]').click();
    await expect(picker).toHaveBeenCalledWith({
      properties: ["openDirectory", "createDirectory", "multiSelections"],
    });
    await $('[data-testid="virtual-project-save"]').waitForEnabled();
    expect(await $('[data-testid="virtual-project-directory-browser"]').isExisting()).toBe(false);
    for (const path of paths) {
      await $(
        `[data-testid="virtual-project-root-name"][title=${JSON.stringify(path)}]`,
      ).waitForDisplayed();
    }
  } finally {
    await picker.mockRestore();
  }
}

/** Remote directories are browsed by their owning Host, not borrowed through the local system file picker. */
export async function selectRemoteProjectDirectory(path: string) {
  if (!(await $('[data-testid="virtual-project-directory-browser"]').isDisplayed()))
    await $('[data-testid="virtual-project-browse"]').click();
  const picker = $('[data-testid="virtual-project-directory-browser"]');
  const input = picker.$('input[type="text"]');
  await input.waitForDisplayed();
  await browser.waitUntil(async () => Boolean(await input.getValue()));
  await browser.execute((value) => {
    const element = document.querySelector<HTMLInputElement>(
      '[data-testid="virtual-project-directory-browser"] input[type="text"]',
    )!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, path);
  await input.click();
  await browser.keys("Enter");
  const select = picker.$(
    './/button[normalize-space(.)="选择文件夹" or normalize-space(.)="Choose folder"]',
  );
  await select.waitForEnabled();
  await select.click();
  await picker.waitForExist({ reverse: true });
  await $(
    `[data-testid="virtual-project-root-name"][title=${JSON.stringify(path)}]`,
  ).waitForDisplayed();
}
