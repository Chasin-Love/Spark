import { formatSparkAgentProcessName } from "@spark/shared";
import { startDraftFromProject, waitForProjectRow } from "./project-sidebar.js";
import {
  countAgentProcessRows,
  listAgentProcessIdentities,
  waitForAgentProcessCount,
  type AgentProcessIdentity,
} from "./resource-manager.js";

export function pickWorkspacePaths(workspacePaths: string[], indexes: readonly number[]): string[] {
  return indexes.map((index) => {
    const workspacePath = workspacePaths[index];
    if (!workspacePath) {
      throw new Error(`workspace fixture 缺少 index=${index}`);
    }
    return workspacePath;
  });
}

export async function waitForActiveWorkspacePath(
  expectedWorkspacePath: string,
  timeout = 30_000,
): Promise<void> {
  await browser.waitUntil(
    async () => {
      try {
        return await browser.execute((expectedPath) => {
          const tabStore = (
            window as Window & {
              __zcodeTabStoreE2E?: {
                getState?: () => { activeWorkspacePath?: string | null };
              };
            }
          ).__zcodeTabStoreE2E;
          return tabStore?.getState?.().activeWorkspacePath === expectedPath;
        }, expectedWorkspacePath);
      } catch {
        // During a renderer reload WebDriver briefly loses its execution context; keep waiting for the new page to mount the store.
        return false;
      }
    },
    {
      timeout,
      interval: 100,
      timeoutMsg: `active workspace 没有收敛为 ${expectedWorkspacePath}`,
    },
  );
}

export { waitForRestoredProjects } from "./project-sidebar.js";

/**
 * Open a new task draft for the given workspace from the sidebar. After the virtual project refactor, a workspace is no longer a clickable directory
 * node but a same-named project row; the project row's 「新建任务」 ("New task") button is the explicit draft navigation entry (cwd = primary directory),
 * replacing the old "collapse then expand" gesture.
 */
export async function openWorkspaceDraftFromSidebar(workspacePath: string): Promise<void> {
  await waitForProjectRow(workspacePath, {
    timeout: 15_000,
    timeoutMsg: `侧栏没有 dormant workspace 对应的项目: ${workspacePath}`,
  });
  await startDraftFromProject(workspacePath);
  await waitForActiveWorkspacePath(workspacePath);
}

export async function assertStableAgentSelection(
  allWorkspacePaths: string[],
  expectedWorkspacePaths: string[],
): Promise<AgentProcessIdentity[]> {
  await waitForAgentProcessCount(expectedWorkspacePaths.length);
  // The watch window spans at least one Process Monitor refresh cycle, avoiding a transient value from before the startup storm.
  await browser.pause(1_500);

  const identities = await listAgentProcessIdentities();
  expect(identities).toHaveLength(expectedWorkspacePaths.length);

  const expected = new Set(expectedWorkspacePaths);
  const placeholderPrefix = formatSparkAgentProcessName("placeholder");
  for (const workspacePath of allWorkspacePaths) {
    const formatted = formatSparkAgentProcessName("placeholder", workspacePath);
    const workspaceNameSuffix = formatted.slice(placeholderPrefix.length);
    const actual = await countAgentProcessRows({ workspaceNameSuffix });
    expect(actual).toBe(expected.has(workspacePath) ? 1 : 0);
  }

  return identities;
}

/** After the old organization-mode entry retired, all project-type cases uniformly pick the project view. */
export async function selectTaskOrganizeMode(_labels: string[]): Promise<void> {
  // A disconnect immediately followed by a reconnect once clicked the switch again during the menu closing animation and closed the menu in reverse; already in project view needs no repeat selection.
  if (await $('[data-testid="project-section"]').isDisplayed()) return;
  await $('[data-testid="sidebar-view-menu"]').click();
  const item = $('[role="menuitemradio"][data-testid="sidebar-view-projects"]');
  // The menu state attribute is component implementation; wait for the real project option to be operable instead of depending on the removed data-state.
  await item.waitForClickable();
  await item.click();
  await item.waitForExist({ reverse: true });
  await $('[data-testid="project-section"]').waitForDisplayed();
}
