import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clearAppData, DEFAULT_WORKSPACE, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import {
  getPluginReferenceCatalog,
  restartPluginLifecycleApp,
} from "#e2e/helpers/plugin-management-lifecycle";
import {
  captureArtifactAdvertisesToolName,
  findUpstreamRequestContaining,
  PLUGIN_MCP_PLUGIN_ID,
  PLUGIN_MCP_TOOL_NAME,
} from "#e2e/helpers/plugin-mcp-skill";
import { waitForToolCallBlockByToolName } from "#e2e/helpers/conversation-session-tool";
import {
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  getV4PaneSnapshot,
} from "#e2e/helpers/v4-conversation";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { waitForUpstreamRequestContaining } from "#e2e/helpers/conversation-session-network";
import { ensureToolCrossProductFullAccessMode } from "#e2e/helpers/conversation-session-tool-cross-product";

const RESIDENT_MARKER = "E2E_WPL_008_RESIDENT_ENABLED";
const NEW_SESSION_MARKER = "E2E_WPL_008_NEW_SESSION_DISABLED";
const COLD_RESUME_MARKER = "E2E_WPL_008_COLD_RESUME_DISABLED";
const RESIDENT_REPLY = "wpl-008-resident-ok";
const NEW_SESSION_REPLY = "wpl-008-new-session-ok";
const COLD_RESUME_REPLY = "wpl-008-cold-resume-ok";

describe("WPL-008 Workspace Plugin resident freeze and cold resume E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("freezes resident S1, reloads new S2, and cold-resumes S1 with the new config", async function () {
    this.timeout(300000);

    await prepareV4ConversationE2E();
    await ensureToolCrossProductFullAccessMode();
    // The preparation stage has already entered the project's empty draft; setting the permission and then creating anew would lose that draft's full-access selection.
    await sendV4Prompt(
      `${RESIDENT_MARKER}: Call ${PLUGIN_MCP_TOOL_NAME} exactly once, then reply with exactly ${RESIDENT_REPLY}.`,
    );
    await assertPluginToolAdvertisementAndCompletion(RESIDENT_MARKER, RESIDENT_REPLY);

    const residentSessionId = (await getV4PaneSnapshot()).sessionId;
    expect(residentSessionId).not.toBeNull();
    if (!residentSessionId) return;

    const residentCatalog = await getPluginReferenceCatalog({ sessionId: residentSessionId });
    expect(residentCatalog.authority).toBe("session");
    expectPluginCatalogState(residentCatalog.plugins, true);

    await disableWorkspacePlugin();

    const workspaceCatalog = await getPluginReferenceCatalog();
    expect(workspaceCatalog.authority).toBe("workspace");
    expectPluginCatalogState(workspaceCatalog.plugins, false);

    // The Session-owned catalog of the same resident App does not hot load the new config.
    const stillResidentCatalog = await getPluginReferenceCatalog({ sessionId: residentSessionId });
    expectPluginCatalogState(stillResidentCatalog.plugins, true);

    await startDraftFromProject(DEFAULT_WORKSPACE);
    await sendV4Prompt(
      `${NEW_SESSION_MARKER}: Do not call tools; reply with exactly ${NEW_SESSION_REPLY}.`,
    );
    await assertPluginToolNotAdvertised(NEW_SESSION_MARKER);
    await waitForV4AssistantMessageContaining(NEW_SESSION_REPLY);

    // After a full restart of Desktop/Host/CLI, open S1 again, proving that cold resume reads the current Workspace config when rebuilding the App.
    await restartPluginLifecycleApp();
    await selectV4TaskById(residentSessionId);
    await browser.waitUntil(
      async () => (await getV4PaneSnapshot()).sessionId === residentSessionId,
      { timeout: 60000, timeoutMsg: `S1 没有在 cold resume 后恢复: ${residentSessionId}` },
    );
    const coldCatalog = await waitForSessionPluginReferenceCatalog(residentSessionId);
    expect(coldCatalog.authority).toBe("session");
    expectPluginCatalogState(coldCatalog.plugins, false);

    await sendV4Prompt(
      `${COLD_RESUME_MARKER}: Do not call tools; reply with exactly ${COLD_RESUME_REPLY}.`,
    );
    await assertPluginToolNotAdvertised(COLD_RESUME_MARKER);
    await waitForV4AssistantMessageContaining(COLD_RESUME_REPLY);
  });
});

async function disableWorkspacePlugin(): Promise<void> {
  const { workspace } = getE2EAppDataPaths();
  const configPath = join(workspace, ".spark", "config.json");
  const config = JSON.parse(await readFile(configPath, "utf8")) as {
    plugins?: { enabledPlugins?: Record<string, boolean> };
  };
  await writeFile(
    configPath,
    `${JSON.stringify(
      {
        ...config,
        plugins: {
          ...config.plugins,
          enabledPlugins: {
            ...config.plugins?.enabledPlugins,
            [PLUGIN_MCP_PLUGIN_ID]: false,
          },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

async function assertPluginToolAdvertisementAndCompletion(
  marker: string,
  expectedReply: string,
): Promise<void> {
  await waitForUpstreamRequestContaining(marker, 60000);
  const requestRecord = await findUpstreamRequestContaining(marker, 60000, {
    advertisedToolName: PLUGIN_MCP_TOOL_NAME,
  });
  expect(requestRecord).not.toBeNull();
  if (!requestRecord) return;
  expect(captureArtifactAdvertisesToolName(requestRecord.requestJson, PLUGIN_MCP_TOOL_NAME)).toBe(
    true,
  );
  // Both the resident and cold resume cases must be able to observe collapsed tool records.
  await waitForToolCallBlockByToolName(PLUGIN_MCP_TOOL_NAME, 60000);
  await waitForV4AssistantMessageContaining(expectedReply);
}

function expectPluginCatalogState(
  plugins: Awaited<ReturnType<typeof getPluginReferenceCatalog>>["plugins"],
  enabled: boolean,
): void {
  const plugin = plugins.find((entry) => entry.pluginId === PLUGIN_MCP_PLUGIN_ID);
  expect(plugin).toBeDefined();
  expect(plugin?.enabled).toBe(enabled);
  if (!enabled) {
    expect(plugin?.mcpServerNames).toEqual([]);
  }
}

async function waitForSessionPluginReferenceCatalog(
  sessionId: string,
): Promise<Awaited<ReturnType<typeof getPluginReferenceCatalog>>> {
  let catalog: Awaited<ReturnType<typeof getPluginReferenceCatalog>> | undefined;
  await browser.waitUntil(
    async () => {
      try {
        catalog = await getPluginReferenceCatalog({ sessionId });
        return true;
      } catch (error) {
        // On cold resume the Renderer first restores the selected state, and the CLI App completes session/resume only afterwards;
        // treat only this explicit transient state as not ready, and expose other protocol errors immediately.
        if (
          error instanceof Error &&
          error.message.includes(`Session is not active: ${sessionId}`)
        ) {
          return false;
        }
        throw error;
      }
    },
    {
      interval: 250,
      timeout: 60000,
      timeoutMsg: `S1 cold resume 后 Plugin catalog 没有就绪: ${sessionId}`,
    },
  );
  if (!catalog) throw new Error(`S1 cold resume 后缺少 Plugin catalog: ${sessionId}`);
  return catalog;
}

async function assertPluginToolNotAdvertised(marker: string): Promise<void> {
  await waitForUpstreamRequestContaining(marker, 60000);
  const requestRecord = await findUpstreamRequestContaining(marker, 60000);
  expect(requestRecord).not.toBeNull();
  if (!requestRecord) return;
  expect(captureArtifactAdvertisesToolName(requestRecord.requestJson, PLUGIN_MCP_TOOL_NAME)).toBe(
    false,
  );
}
