import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import {
  selectUpstreamProviderModelById,
  selectUpstreamThoughtLevelValue,
} from "#e2e/helpers/upstream-provider";
import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import {
  TID_WORKSPACE_HEADER,
  TID_WORKSPACE_MORE_BUTTON,
  TID_WORKSPACE_PATH,
} from "@spark/shared/test-ids";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import {
  addMarketplaceSourceThroughAgent,
  createPluginLifecycleFixture,
  getPluginOverview,
  getPluginList,
  installMarketplacePluginThroughAgent,
  PLUGIN_LIFECYCLE_ID,
  PLUGIN_LIFECYCLE_MARKETPLACE_ID,
  PLUGIN_LIFECYCLE_MCP_TOOL_NAME,
  PLUGIN_LIFECYCLE_NAME,
  PLUGIN_LIFECYCLE_RUNTIME_MARKER,
  pluginStoragePath,
} from "#e2e/helpers/plugin-management-lifecycle";
import {
  getUpstreamRequestRecordCount,
  getUpstreamRequestToolNames,
  getLatestUpstreamToolResultByToolCallId,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import { waitForToolCallBlockByToolName } from "#e2e/helpers/conversation-session-tool";
import {
  connectSSHWorkspaceAndSendFirstTurn,
  createSSHLifecycleProvider,
  SSH_LIFECYCLE_MODEL_ID,
  type SSHLifecycleProvider,
} from "#e2e/helpers/ssh-remote-lifecycle";
import {
  readSingleSSHWorkspaceRuntimeConfig,
  runSSHCommand,
  type SSHConnectionConfig,
} from "#e2e/helpers/ssh-remote-p0";
import {
  prepareV4ConversationE2E,
  approveV4Permission,
  hasV4PermissionDialog,
  getV4ConfigProjection,
  switchV4Mode,
  sendV4PromptAndWaitAccepted,
  waitForV4AssistantMessageContaining,
} from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_WPL_011_REMOTE_EXPLICIT_SYNC";
const RUNTIME_MARKER = `${PLUGIN_LIFECYCLE_RUNTIME_MARKER}_1.0.0`;
const RUNTIME_PROMPT = `${CASE_MARKER}_RUNTIME_PROMPT`;
const RUNTIME_REPLY = "WPL_011_REMOTE_EXPLICIT_SYNC_REPLY";

async function selectFullAccessMode(): Promise<void> {
  // The V4 menu does not use the old select-item/option; after the actual selection wait for the current workspace's config projection.
  await switchV4Mode("yolo");
  await browser.waitUntil(async () => (await getV4ConfigProjection()).mode === "yolo", {
    timeout: 15_000,
    timeoutMsg: `${CASE_MARKER}: 完全访问模式没有写入当前草稿配置`,
  });
}

describe("WPL-011 remote Workspace Plugin explicit sync E2E", () => {
  let provider: SSHLifecycleProvider | null = null;
  let target: SSHConnectionConfig | null = null;
  let workspacePath = "";

  after(async () => {
    await provider?.tunnel.close().catch(() => undefined);
    if (target && workspacePath) {
      await cleanupRemoteWorkspace(target, workspacePath).catch(() => undefined);
    }
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("does not copy a local package on connect, then materializes it only through Sync Plugin", async function () {
    this.timeout(45 * 60_000);

    const remote = readSingleSSHWorkspaceRuntimeConfig(CASE_MARKER);
    target = remote;
    workspacePath = remote.workspacePath;
    await seedRemoteWorkspace(target, workspacePath);

    await prepareV4ConversationE2E({ skipProvider: true });
    await selectFullAccessMode();

    const fixture = await createPluginLifecycleFixture("1.0.0");
    await addMarketplaceSourceThroughAgent(fixture.marketplaceRoot);
    await installMarketplacePluginThroughAgent(
      PLUGIN_LIFECYCLE_NAME,
      PLUGIN_LIFECYCLE_MARKETPLACE_ID,
    );
    const localOverview = await getPluginOverview();
    expect(localOverview.installedPlugins).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: PLUGIN_LIFECYCLE_ID,
          scope: "user",
          version: "1.0.0",
        }),
      ]),
    );

    const localConfigPath = join(getE2EAppDataPaths().storageRoot, "cli", "config.json");
    const localInstalledPath = pluginStoragePath("installed_plugins.json");
    const localConfigBefore = await readFile(localConfigPath, "utf8");
    const localInstalledBefore = await readFile(localInstalledPath, "utf8");
    const workspaceConfigBefore = await readRemoteFile(
      target,
      posix.join(workspacePath, ".spark", "config.json"),
    );

    provider = await createSSHLifecycleProvider(target, CASE_MARKER);
    const task = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config: target,
      label: "A",
      provider,
      workspacePath,
    });

    expect(
      await getUpstreamRequestToolNames({
        lastUserMessageIncludes: [task.firstPrompt],
      }),
    ).not.toContain(PLUGIN_LIFECYCLE_MCP_TOOL_NAME);
    expect(await readRemotePluginStorageState(target)).toEqual({
      cacheContainsPlugin: false,
      installedContainsPlugin: false,
      marketplaceContainsPlugin: false,
    });
    const missingRemotePlugin = (await getPluginList(workspacePath, task.identity)).plugins.find(
      (plugin) => plugin.id === PLUGIN_LIFECYCLE_ID,
    );
    expect(missingRemotePlugin).toMatchObject({
      enabled: true,
      enabledSource: "workspace",
      id: PLUGIN_LIFECYCLE_ID,
      packageStatus: "missing",
      source: "missing",
    });
    expect(await readRemoteFile(target, posix.join(workspacePath, ".spark", "config.json"))).toBe(
      workspaceConfigBefore,
    );

    // Ticket 14: the Header "Sync plugins" opens the data sync dialog, locating the plugin category of the device where the current workspace lives.
    await openRemotePluginSyncDialog(workspacePath);
    await waitForDataSyncDialogOnPlugins();
    await waitForRemotePluginCandidate(PLUGIN_LIFECYCLE_ID.toLowerCase());
    await startRemotePluginSync();
    await waitForRemotePluginSyncComplete(PLUGIN_LIFECYCLE_ID.toLowerCase());

    await browser.waitUntil(
      async () => {
        const state = await readRemotePluginStorageState(target!);
        return (
          state.cacheContainsPlugin &&
          state.installedContainsPlugin &&
          state.marketplaceContainsPlugin
        );
      },
      {
        timeout: 180_000,
        timeoutMsg: `${CASE_MARKER}: 显式同步完成后 remote package/cache 没有物化`,
      },
    );
    expect(await readRemoteFile(target, posix.join(workspacePath, ".spark", "config.json"))).toBe(
      workspaceConfigBefore,
    );
    expect(await readFile(localConfigPath, "utf8")).toBe(localConfigBefore);
    expect(await readFile(localInstalledPath, "utf8")).toBe(localInstalledBefore);

    await browser.waitUntil(
      async () =>
        (await getPluginList(workspacePath, task.identity)).plugins.some(
          (plugin) =>
            plugin.id === PLUGIN_LIFECYCLE_ID &&
            plugin.enabled &&
            plugin.enabledSource === "workspace",
        ),
      {
        timeout: 120_000,
        timeoutMsg: `${CASE_MARKER}: remote Plugin list 没有刷新为 Workspace enabled`,
      },
    );

    // Verification after an explicit sync must create a new session in the same remote project; a global new creation would wrongly run the plugin installed locally.
    // After the sync completes the result dialog stays; while it is not closed a real sidebar click is blocked by the mask.
    const syncDialog = $('[data-testid="remote-sync-dialog"]');
    // The category page has no bottom "Close" button; use the close button at the top right of the dialog.
    await syncDialog.$('[data-slot="dialog-close"]').click();
    await syncDialog.waitForExist({ reverse: true });
    await startDraftFromProject(workspacePath, { workspaceIdentity: task.identity });
    await selectUpstreamProviderModelById(SSH_LIFECYCLE_MODEL_ID, {
      providerId: provider.id,
      providerName: provider.name,
      includePlainModelFallback: false,
    });
    await selectUpstreamThoughtLevelValue("disabled");
    const requestStart = await getUpstreamRequestRecordCount();
    await sendV4PromptAndWaitAccepted(
      `${RUNTIME_PROMPT}: Call ${PLUGIN_LIFECYCLE_MCP_TOOL_NAME} exactly once, then reply with exactly ${RUNTIME_REPLY}.`,
      RUNTIME_PROMPT,
      `${CASE_MARKER}: 显式同步后的 remote 新 Session prompt 没有被接受`,
    );
    await waitForUpstreamRequest(
      {
        includes: [RUNTIME_MARKER],
        lastUserMessageIncludes: [RUNTIME_PROMPT],
      },
      `${CASE_MARKER}: 显式同步后的 remote 新 Session 没有暴露 Plugin MCP`,
      120_000,
      { afterIndex: requestStart - 1 },
    );
    expect(
      await getUpstreamRequestToolNames({
        lastUserMessageIncludes: [RUNTIME_PROMPT],
      }),
    ).toContain(PLUGIN_LIFECYCLE_MCP_TOOL_NAME);
    await waitForToolCallBlockByToolName(PLUGIN_LIFECYCLE_MCP_TOOL_NAME, 120_000);
    // A tool-call having appeared does not mean the tool has executed; the remote default mode may show a permission request afterwards.
    // Keep observing until a real tool_result, responding to the current request only once in the meantime, and do not treat the tool block as a completion barrier.
    let permissionApproved = false;
    await browser.waitUntil(
      async () => {
        if (!permissionApproved && (await hasV4PermissionDialog())) {
          expect(await approveV4Permission()).toBe(true);
          permissionApproved = true;
        }
        return (await getLatestUpstreamToolResultByToolCallId("call_wpl_011_plugin")) !== null;
      },
      { timeout: 120_000, timeoutMsg: `${CASE_MARKER}: Plugin MCP 没有返回真实 tool_result` },
    );
    await waitForV4AssistantMessageContaining(RUNTIME_REPLY, 120_000);
    const toolResult = await getLatestUpstreamToolResultByToolCallId("call_wpl_011_plugin");
    expect(toolResult?.isError).toBe(false);
    expect(toolResult?.content.trim()).toBe(RUNTIME_MARKER);
  });
});

// This case runs rm -rf on the remote workspace, so only one agreed path may be reset, and arbitrary paths are not accepted. The default
// /root/workspace is the only root target that has run historically; the Linux e2e server uses the dev user, and through
// SPARK_E2E_WPL011_WORKSPACE specifies that machine's dedicated directory (it must not point to the shared workspace root).
const ALLOWED_REMOTE_WORKSPACE =
  process.env.SPARK_E2E_WPL011_WORKSPACE?.trim() || "/root/workspace";

async function seedRemoteWorkspace(
  target: SSHConnectionConfig,
  workspacePath: string,
): Promise<void> {
  if (workspacePath !== ALLOWED_REMOTE_WORKSPACE) {
    throw new Error(`${CASE_MARKER}: refusing to reset unexpected remote path ${workspacePath}`);
  }
  const config = {
    plugins: {
      enabledPlugins: {
        [PLUGIN_LIFECYCLE_ID]: true,
      },
    },
  };
  const command = [
    "set -eu",
    // The remote user is not necessarily root (it is dev on the server), and the config directory always expands via $HOME.
    `rm -rf -- "$HOME/.spark" ${quoteShell(workspacePath)}`,
    `mkdir -p -- ${quoteShell(posix.join(workspacePath, ".spark"))}`,
    writeBase64Command(
      posix.join(workspacePath, ".spark", "config.json"),
      `${JSON.stringify(config, null, 2)}\n`,
    ),
  ].join(" && ");
  const result = await runSSHCommand(target, command);
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
}

async function cleanupRemoteWorkspace(
  target: SSHConnectionConfig,
  workspacePath: string,
): Promise<void> {
  if (workspacePath !== ALLOWED_REMOTE_WORKSPACE) {
    throw new Error(`${CASE_MARKER}: refusing to clean unexpected remote path ${workspacePath}`);
  }
  await runSSHCommand(target, `rm -rf -- ${quoteShell(workspacePath)}`);
}

async function readRemotePluginStorageState(target: SSHConnectionConfig): Promise<{
  cacheContainsPlugin: boolean;
  installedContainsPlugin: boolean;
  marketplaceContainsPlugin: boolean;
}> {
  const command = [
    "installed=false",
    `if test -f "$HOME/.spark/cli/plugins/installed_plugins.json" && grep -Fq -- ${quoteShell(PLUGIN_LIFECYCLE_ID)} "$HOME/.spark/cli/plugins/installed_plugins.json"; then installed=true; fi`,
    "cached=false",
    `if test -d "$HOME/.spark/cli/plugins/cache" && find "$HOME/.spark/cli/plugins/cache" -path ${quoteShell(`*${PLUGIN_LIFECYCLE_NAME}*`)} -print -quit | grep -q .; then cached=true; fi`,
    "marketplace=false",
    `if test -f "$HOME/.spark/cli/plugins/known_marketplaces.json" && grep -Fq -- ${quoteShell(PLUGIN_LIFECYCLE_MARKETPLACE_ID)} "$HOME/.spark/cli/plugins/known_marketplaces.json"; then marketplace=true; fi`,
    "printf '%s\\n' \"$installed $cached $marketplace\"",
  ].join("; ");
  const result = await runSSHCommand(target, command);
  expect(result.code).toBe(0);
  const [installed, cached, marketplace] = result.stdout.trim().split(/\s+/u);
  return {
    cacheContainsPlugin: cached === "true",
    installedContainsPlugin: installed === "true",
    marketplaceContainsPlugin: marketplace === "true",
  };
}

async function readRemoteFile(target: SSHConnectionConfig, path: string): Promise<string> {
  const result = await runSSHCommand(target, `cat -- ${quoteShell(path)}`);
  expect(result.code).toBe(0);
  return result.stdout;
}

async function openRemotePluginSyncDialog(workspacePath: string): Promise<void> {
  // This step chains "find the target workspace's header" → "open the more menu" → "click sync Plugin",
  // and before this, if any of the three links failed it reported only a one-line timeout. Two lessons are written into the implementation:
  // 1. timeoutMsg is a template string, evaluated when waitUntil is called, so the visible=[] printed before was
  //    the initial value before probing, not a fact from the scene - diagnostics must be collected after the timeout.
  // 2. If the menu is clicked only once in the first round, once that click did not take effect (the Radix trigger has toggle semantics)
  //    the following 30 seconds are spent waiting for a menu that will not appear. Click again as needed each round, so it can self-heal.
  type MenuProbe = {
    stage:
      | "header-missing"
      | "more-missing"
      | "more-disabled"
      | "menu-closed"
      | "item-missing"
      | "clicked";
    headers: Array<{ visible: boolean; pathAbs: string | null; hasMoreButton: boolean }>;
    moreState: string | null;
    menuCount: number;
    visibleItems: string[];
  };
  let probe: MenuProbe = {
    stage: "header-missing",
    headers: [],
    moreState: null,
    menuCount: 0,
    visibleItems: [],
  };
  await browser
    .waitUntil(
      async () => {
        probe = await browser.execute(
          (headerTestId, moreTestId, pathTestId, expectedPath) => {
            const headers = Array.from(
              document.querySelectorAll<HTMLElement>(`[data-testid="${headerTestId}"]`),
            );
            const facts = headers.map((candidate) => {
              const path = candidate.querySelector<HTMLElement>(`[data-testid="${pathTestId}"]`);
              return {
                visible: candidate.getClientRects().length > 0,
                pathAbs: path?.dataset.workspaceAbsPath ?? null,
                hasMoreButton: Boolean(
                  candidate.querySelector<HTMLButtonElement>(`[data-testid="${moreTestId}"]`),
                ),
              };
            });
            const menus = Array.from(
              document.querySelectorAll<HTMLElement>('[role="menu"]'),
            ).filter((menu) => menu.getClientRects().length > 0);
            const visibleItems = Array.from(
              document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
            )
              .filter((candidate) => candidate.getClientRects().length > 0)
              .map((candidate) => candidate.innerText.trim());
            const header = headers.find((candidate) => {
              if (candidate.getClientRects().length === 0) return false;
              const path = candidate.querySelector<HTMLElement>(`[data-testid="${pathTestId}"]`);
              // Reason for the fix: after the header context moved to being carried by a tooltip the button has no DOM title,
              // and only data-workspace-abs-path still stably carries the workspace absolute path.
              return path?.dataset.workspaceAbsPath?.startsWith(expectedPath) ?? false;
            });
            const base = { headers: facts, menuCount: menus.length, visibleItems };
            if (!header) return { ...base, stage: "header-missing" as const, moreState: null };
            const button = header.querySelector<HTMLButtonElement>(`[data-testid="${moreTestId}"]`);
            if (!button) return { ...base, stage: "more-missing" as const, moreState: null };
            const moreState = button.dataset.state ?? button.getAttribute("aria-expanded") ?? null;
            if (button.disabled) return { ...base, stage: "more-disabled" as const, moreState };
            if (menus.length === 0) {
              // Radix DropdownMenuTrigger opens on pointerdown; dispatching click alone is not enough.
              button.dispatchEvent(
                new PointerEvent("pointerdown", {
                  bubbles: true,
                  cancelable: true,
                  button: 0,
                  pointerId: 1,
                  pointerType: "mouse",
                }),
              );
              button.dispatchEvent(
                new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }),
              );
              button.click();
              return { ...base, stage: "menu-closed" as const, moreState };
            }
            const item = Array.from(
              document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
            ).find(
              (candidate) =>
                candidate.getClientRects().length > 0 &&
                candidate.dataset.testid === "data-sync-entry-plugins" &&
                candidate.getAttribute("aria-disabled") !== "true",
            );
            if (!item) return { ...base, stage: "item-missing" as const, moreState };
            item.click();
            return { ...base, stage: "clicked" as const, moreState };
          },
          TID_WORKSPACE_HEADER,
          TID_WORKSPACE_MORE_BUTTON,
          TID_WORKSPACE_PATH,
          workspacePath,
        );
        return probe.stage === "clicked";
      },
      { timeout: 60_000, interval: 500 },
    )
    .catch((error: unknown) => {
      throw new Error(
        `${CASE_MARKER}: 没能从 remote task header 打开“同步 Plugin”（expected=${workspacePath}）；现场: ${JSON.stringify(probe)}`,
        { cause: error },
      );
    });
}

async function waitForDataSyncDialogOnPlugins(): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(() => {
        const dialog = document.querySelector('[data-testid="remote-sync-dialog"]');
        const tab = document.querySelector('[data-testid="remote-sync-tab-plugins"]');
        const device = document.querySelector('[data-testid="remote-sync-dialog-device"]');
        return Boolean(
          dialog && device?.textContent?.trim() && tab?.getAttribute("aria-current") === "page",
        );
      }),
    {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: Header「同步插件」没有打开数据同步弹窗的插件分类`,
    },
  );
}

async function readRemotePluginRow(rowKey: string) {
  return await browser.execute((rowTestId) => {
    const row = document.querySelector<HTMLElement>(`[data-testid="${rowTestId}"]`);
    return row
      ? { status: row.dataset.syncStatus ?? null, checked: row.getAttribute("aria-checked") }
      : null;
  }, `remote-sync-row-${rowKey}`);
}

async function waitForRemotePluginCandidate(rowKey: string): Promise<void> {
  await browser.waitUntil(
    async () => {
      const row = await readRemotePluginRow(rowKey);
      return row?.status === "push" && row.checked === "true";
    },
    {
      timeout: 120_000,
      timeoutMsg: `${CASE_MARKER}: 数据同步弹窗没有把 ${rowKey} 显示为默认勾选的「推送」`,
    },
  );
}

async function startRemotePluginSync(): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(() => {
        const button = document.querySelector<HTMLButtonElement>(
          '[data-testid="remote-sync-push"]',
        );
        if (!button || button.disabled) return false;
        button.click();
        return true;
      }),
    {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 插件分类的推送按钮不可点击`,
    },
  );
}

async function waitForRemotePluginSyncComplete(rowKey: string): Promise<void> {
  await browser.waitUntil(async () => (await readRemotePluginRow(rowKey))?.status === "synced", {
    timeout: 240_000,
    timeoutMsg: `${CASE_MARKER}: 推送后 ${rowKey} 没有变为「已同步」`,
  });
  const failed = await browser.execute(() =>
    Boolean(document.querySelector('[data-testid^="remote-sync-row-error-"]')),
  );
  expect(failed).toBe(false);
}

function writeBase64Command(path: string, content: string): string {
  const encoded = Buffer.from(content, "utf8").toString("base64");
  return `printf '%s' ${quoteShell(encoded)} | base64 -d > ${quoteShell(path)}`;
}

function quoteShell(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
