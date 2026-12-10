import { Buffer } from "node:buffer";
import { posix } from "node:path";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { getPluginList, getPluginReferenceCatalog } from "#e2e/helpers/plugin-management-lifecycle";
import {
  connectSSHWorkspaceAndSendFirstTurn,
  createSSHLifecycleProvider,
  type SSHLifecycleProvider,
} from "#e2e/helpers/ssh-remote-lifecycle";
import {
  readDualSSHRuntimeConfig,
  readHostProcesses,
  runSSHCommand,
  waitForRemoteTab,
  type SSHConnectionConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E, selectV4TaskById } from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_WPL_010_REMOTE_IDENTITY";
const PLUGIN_NAME = "wpl-remote-identity";
const PLUGIN_ID = `${PLUGIN_NAME}@inline`;
// The server queue continues to use /workspace; a local non-root Docker user must explicitly provide a dedicated directory for this round.
const ALLOWED_REMOTE_WORKSPACE = process.env.SPARK_E2E_WPL010_WORKSPACE?.trim() || "/workspace";

describe("WPL-010 remote Workspace Plugin identity/path authority E2E", () => {
  let providerA: SSHLifecycleProvider | null = null;
  let providerB: SSHLifecycleProvider | null = null;
  let targetA: SSHConnectionConfig | null = null;
  let targetB: SSHConnectionConfig | null = null;
  let workspacePath = "";

  after(async () => {
    await providerA?.tunnel.close().catch(() => undefined);
    await providerB?.tunnel.close().catch(() => undefined);
    if (targetA && workspacePath) {
      await cleanupRemoteFixture(targetA, workspacePath).catch(() => undefined);
    }
    if (targetB && workspacePath) {
      await cleanupRemoteFixture(targetB, workspacePath).catch(() => undefined);
    }
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("reads the same path from each target while isolating catalog and runtime by identity", async function () {
    this.timeout(40 * 60_000);

    const dual = readDualSSHRuntimeConfig(CASE_MARKER);
    [targetA, targetB] = dual.targets;
    workspacePath = dual.workspacePath;
    await seedRemoteFixture(targetA, workspacePath, "A");
    await seedRemoteFixture(targetB, workspacePath, "B");

    const remoteConfigA = await readRemoteWorkspaceConfig(targetA, workspacePath);
    const remoteConfigB = await readRemoteWorkspaceConfig(targetB, workspacePath);
    expect(remoteConfigA).toContain('"marker": "A"');
    expect(remoteConfigA).not.toContain('"marker": "B"');
    expect(remoteConfigB).toContain('"marker": "B"');
    expect(remoteConfigB).not.toContain('"marker": "A"');

    await prepareV4ConversationE2E({ skipProvider: true });
    const initialHosts = await readHostProcesses();
    expect(initialHosts).toHaveLength(1);

    providerA = await createSSHLifecycleProvider(targetA, `${CASE_MARKER}_A`);
    const taskA = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config: targetA,
      label: "A",
      provider: providerA,
      workspacePath,
    });
    const workspaceCatalogA = await getPluginReferenceCatalog({
      workspaceIdentity: taskA.identity,
      workspacePath,
    });
    expectCatalogMarker(workspaceCatalogA.plugins, "A");
    const pluginA = (await getPluginList(workspacePath, taskA.identity)).plugins.find(
      (plugin) => plugin.id === PLUGIN_ID,
    );
    expect(pluginA).toMatchObject({
      configuredOptions: { marker: "A" },
      enabled: true,
      enabledSource: "workspace",
      rootPath: posix.join(workspacePath, "plugin"),
    });
    const sessionCatalogA = await getPluginReferenceCatalog({
      sessionId: taskA.taskId,
      workspaceIdentity: taskA.identity,
      workspacePath,
    });
    expect(sessionCatalogA.authority).toBe("session");
    expectCatalogMarker(sessionCatalogA.plugins, "A");

    // Bug root cause: the two remote lifecycle providers use the same test model id; if before connecting A
    // A/B are created consecutively, the later-created B would replace A in the model list. Creating serially by target keeps the real switching order,
    // and also avoids the test fixtures overwriting each other ahead of the identity isolation assertion.
    providerB = await createSSHLifecycleProvider(targetB, `${CASE_MARKER}_B`);
    const taskB = await connectSSHWorkspaceAndSendFirstTurn({
      caseMarker: CASE_MARKER,
      config: targetB,
      label: "B",
      provider: providerB,
      workspacePath,
    });
    const workspaceCatalogB = await getPluginReferenceCatalog({
      workspaceIdentity: taskB.identity,
      workspacePath,
    });
    expectCatalogMarker(workspaceCatalogB.plugins, "B");
    const pluginB = (await getPluginList(workspacePath, taskB.identity)).plugins.find(
      (plugin) => plugin.id === PLUGIN_ID,
    );
    expect(pluginB).toMatchObject({
      configuredOptions: { marker: "B" },
      enabled: true,
      enabledSource: "workspace",
      rootPath: posix.join(workspacePath, "plugin"),
    });
    const sessionCatalogB = await getPluginReferenceCatalog({
      sessionId: taskB.taskId,
      workspaceIdentity: taskB.identity,
      workspacePath,
    });
    expect(sessionCatalogB.authority).toBe("session");
    expectCatalogMarker(sessionCatalogB.plugins, "B");

    expect(taskA.workspacePath).toBe(taskB.workspacePath);
    expect(taskA.identity).not.toBe(taskB.identity);
    expect(taskA.remoteSessionId).not.toBe(taskB.remoteSessionId);
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskA.identity,
      expectedPath: workspacePath,
      expectedRemoteSessionId: taskA.remoteSessionId,
      requireActive: false,
    });
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskB.identity,
      expectedPath: workspacePath,
      expectedRemoteSessionId: taskB.remoteSessionId,
    });
    expect(await readHostProcesses()).toEqual(initialHosts);

    // An inactive remote Session is not kept inside the Agent of the current target; first switch back to A through real task navigation,
    // and then query its session-owned catalog, proving that B's async loading did not overwrite A's workspace-keyed state.
    await selectV4TaskById(taskA.taskId, 30_000);
    await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: taskA.identity,
      expectedPath: workspacePath,
      expectedRemoteSessionId: taskA.remoteSessionId,
    });
    expectCatalogMarker(
      (
        await getPluginReferenceCatalog({
          sessionId: taskA.taskId,
          workspaceIdentity: taskA.identity,
          workspacePath,
        })
      ).plugins,
      "A",
    );
    expectCatalogMarker(sessionCatalogA.plugins, "A");
    expectCatalogMarker(sessionCatalogB.plugins, "B");
  });
});

async function seedRemoteFixture(
  target: SSHConnectionConfig,
  workspacePath: string,
  marker: "A" | "B",
): Promise<void> {
  const pluginRoot = posix.join(workspacePath, "plugin");
  const manifest = {
    name: PLUGIN_NAME,
    version: "0.0.0",
    description: `WPL-010 target ${marker}`,
    skills: "skills",
    userConfig: {
      marker: {
        type: "string",
        title: "Target marker",
      },
    },
  };
  const config = {
    plugins: {
      dirs: [pluginRoot],
      enabledPlugins: { [PLUGIN_ID]: true },
      options: { [PLUGIN_ID]: { marker } },
    },
  };
  const skill = [
    "---",
    `name: target-${marker.toLowerCase()}`,
    `description: WPL-010 target ${marker} runtime marker`,
    "---",
    "",
    `WPL_010_TARGET_${marker}`,
    "",
  ].join("\n");
  const command = [
    "set -eu",
    `rm -rf -- ${quoteShell(workspacePath)}`,
    `mkdir -p -- ${quoteShell(posix.join(pluginRoot, ".zcode-plugin"))}`,
    `mkdir -p -- ${quoteShell(posix.join(pluginRoot, "skills", "identity"))}`,
    `mkdir -p -- ${quoteShell(posix.join(workspacePath, ".spark"))}`,
    writeBase64Command(
      posix.join(pluginRoot, ".zcode-plugin", "plugin.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    ),
    writeBase64Command(posix.join(pluginRoot, "skills", "identity", "SKILL.md"), skill),
    writeBase64Command(
      posix.join(workspacePath, ".spark", "config.json"),
      `${JSON.stringify(config, null, 2)}\n`,
    ),
  ].join(" && ");
  const result = await runSSHCommand(target, command);
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
}

async function readRemoteWorkspaceConfig(
  target: SSHConnectionConfig,
  workspacePath: string,
): Promise<string> {
  const result = await runSSHCommand(
    target,
    `cat -- ${quoteShell(posix.join(workspacePath, ".spark", "config.json"))}`,
  );
  expect(result.code).toBe(0);
  return result.stdout;
}

async function cleanupRemoteFixture(
  target: SSHConnectionConfig,
  workspacePath: string,
): Promise<void> {
  if (workspacePath !== ALLOWED_REMOTE_WORKSPACE) {
    throw new Error(`${CASE_MARKER}: refusing to clean unexpected remote path ${workspacePath}`);
  }
  await runSSHCommand(target, `rm -rf -- ${quoteShell(workspacePath)}`);
}

function expectCatalogMarker(
  plugins: Awaited<ReturnType<typeof getPluginReferenceCatalog>>["plugins"],
  marker: "A" | "B",
): void {
  const plugin = plugins.find((entry) => entry.pluginId === PLUGIN_ID);
  expect(plugin).toMatchObject({
    enabled: true,
    skillQualifiedNames: [`${PLUGIN_NAME}:target-${marker.toLowerCase()}`],
  });
  expect(plugin?.skillQualifiedNames).not.toContain(
    `${PLUGIN_NAME}:target-${marker === "A" ? "b" : "a"}`,
  );
}

function writeBase64Command(path: string, content: string): string {
  const encoded = Buffer.from(content, "utf8").toString("base64");
  return `printf '%s' ${quoteShell(encoded)} | base64 -d > ${quoteShell(path)}`;
}

function quoteShell(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
