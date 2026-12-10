import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import { clearAppData, clickTestIdByDom, waitForTestIdByDom } from "#e2e/helpers/desktop-app";
import { openProjectMenuAction } from "#e2e/helpers/project-sidebar";
import {
  connectSSHWorkspace,
  prepareSSHConnectionPage,
  readSSHRuntimeConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// DSYNC-14: the old sync entries uniformly open the data sync popup (docs/remote/data-sync.md "Old entries").
// The sidebar remote project menu and the sync buttons of the Skills / MCP / Plugins settings pages all open the same popup, locating to the current device and the chosen category.
// The Header More menu entry is covered by WPL-011 (pushing a marketplace plugin to the same remote device).
const CASE_MARKER = "E2E_DSYNC_14_LEGACY_ENTRIES";

type DataSyncCategory = "skills" | "mcp" | "plugins";

interface DialogFacts {
  open: boolean;
  activeTab: string | null;
  device: string;
}

async function readDialogFacts(): Promise<DialogFacts> {
  return await browser.execute(() => {
    const dialog = document.querySelector('[data-testid="remote-sync-dialog"]');
    const active = document.querySelector('[data-testid^="remote-sync-tab-"][aria-current="page"]');
    return {
      open: Boolean(dialog),
      activeTab: active?.getAttribute("data-testid")?.replace("remote-sync-tab-", "") ?? null,
      device:
        document.querySelector('[data-testid="remote-sync-dialog-device"]')?.textContent?.trim() ??
        "",
    };
  });
}

/** Assert that what opens is the data sync popup, located at the chosen category and the current SSH device, and then close it. */
async function expectDataSyncDialogAndClose(
  entry: string,
  category: DataSyncCategory,
  host: string,
): Promise<void> {
  let facts: DialogFacts = { open: false, activeTab: null, device: "" };
  await browser
    .waitUntil(
      async () => {
        facts = await readDialogFacts();
        return facts.open && facts.activeTab === category && facts.device.includes(host);
      },
      { timeout: 30_000, interval: 300 },
    )
    .catch((error: unknown) => {
      throw new Error(
        `${CASE_MARKER}: ${entry} 没有打开数据同步弹窗的 ${category} 分类；现场: ${JSON.stringify(facts)}`,
        { cause: error },
      );
    });
  expect(facts.device).toContain("SSH");
  // The category page has no bottom "Close" button; use the close button at the popup's top-right.
  await $('[data-testid="remote-sync-dialog"] [data-slot="dialog-close"]').click();
  await browser.waitUntil(async () => !(await readDialogFacts()).open, {
    timeout: 15_000,
    timeoutMsg: `${CASE_MARKER}: ${entry} 打开的数据同步弹窗没有关闭`,
  });
}

/** The three sections of the settings page share the plugin container with forceMount; click only the currently visible sync button. */
async function clickVisibleEnabledTestId(id: string, timeoutMsg: string): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute((target) => {
        const button = Array.from(
          document.querySelectorAll<HTMLButtonElement>(`[data-testid="${target}"]`),
        ).find((element) => element.getClientRects().length > 0);
        if (!button || button.disabled) return false;
        button.click();
        return true;
      }, id),
    { timeout: 60_000, interval: 500, timeoutMsg: `${CASE_MARKER}: ${timeoutMsg}` },
  );
}

describe(`${CASE_MARKER}: 旧同步入口打开数据同步弹窗`, () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DSYNC-14-01 侧栏项目菜单、技能 / MCP / 插件设置页入口都打开数据同步弹窗并定位到设备和分类", async function () {
    this.timeout(20 * 60_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    const workspacePath = config.workspacePaths[0];

    await prepareSSHConnectionPage(CASE_MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });

    // The connection wizard's directory step (the page holding "One-click sync") appears only after a non-device-management connection completes; the existing project, settings and input box entries
    // all complete the connection via device management or the project editor, so E2E cannot reach it through the normal flow. The original UI unit test has been retired,
    // and the connection wizard directory step is still a coverage gap, not counted in this case.
    await connectSSHWorkspace({ caseMarker: CASE_MARKER, config, workspacePath });

    // (1) Sidebar remote project menu -> sync plugins.
    await openProjectMenuAction(workspacePath, "sync-plugins-0");
    await expectDataSyncDialogAndClose("侧栏项目菜单", "plugins", config.host);

    // (2) Settings page: the sync buttons of the Skills, MCP and Plugins sections each locate to the matching category.
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 30_000 });
    await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 30_000 });
    for (const [section, category] of [
      ["skill", "skills"],
      ["mcp", "mcp"],
      ["plugin", "plugins"],
    ] as const) {
      await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, section), {
        timeout: 30_000,
        timeoutMsg: `${CASE_MARKER}: 设置页没有 ${section} 分区`,
      });
      await clickVisibleEnabledTestId(
        `data-sync-entry-${category}`,
        `${section} 设置页没有可用的同步按钮`,
      );
      await expectDataSyncDialogAndClose(`${section} 设置页同步按钮`, category, config.host);
    }
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, { timeout: 15_000 });
  });
});
