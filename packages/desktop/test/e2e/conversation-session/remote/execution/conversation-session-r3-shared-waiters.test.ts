import { DatabaseSync } from "node:sqlite";
import { selectTaskOrganizeMode } from "#e2e/helpers/workspace-agent-warmup";
import { createStallableTcpProxy as createStallableProxy } from "#e2e/helpers/ssh-stallable-proxy";
import {
  disconnectRemoteSource,
  requestRemoteProjectConnection,
} from "#e2e/helpers/remote-project-actions";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseRemoteWorkspaceIdentity } from "@spark/shared";
import { TID_SETTINGS_BACK_BUTTON } from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  readSettings,
} from "#e2e/helpers/desktop-app";
import { removeRemoteProjectEntry } from "#e2e/helpers/ssh-remote-lifecycle";
import {
  connectSSHWorkspace,
  openSSHRemoteDialog,
  fillSSHPasswordSettings,
  clickLastEnabledSSHDialogButton,
  openSSHSourceDirectory,
  readHostProcesses,
  readRemoteTabSnapshot,
  readSSHRuntimeConfig,
  runSSHCommand,
  selectSSHRemoteDirectory,
  waitForRemoteTab,
  waitForSSHDirectoryStep,
  type SSHConnectionConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_R3_SHARED_WAITERS";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-shared-waiters",
);

async function readHostConnectRequests(): Promise<Set<string>> {
  const directory = process.env.SPARK_E2E_RUNTIME_LOG_DIR;
  if (!directory) throw new Error(`${CASE_MARKER}: 缺少本 worker 的日志目录`);
  const files = (await readdir(directory)).filter((name) => name.endsWith(".log"));
  const ids = new Set<string>();
  for (const content of await Promise.all(
    files.map((name) => readFile(join(directory, name), "utf8")),
  )) {
    for (const line of content.split("\n").slice(0, -1)) {
      const match = /connecting window-scoped remote source, requestId=([^,\s]+), target=.+$/u.exec(
        line,
      );
      if (match) ids.add(match[1]!);
    }
  }
  return ids;
}

describe(`${CASE_MARKER}: 同一 target 的多个等待者与连接中项目入口移除`, () => {
  let proxy: Awaited<ReturnType<typeof createStallableProxy>> | null = null;
  const facts: Record<string, unknown> = {};

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "shared-waiters.json"), JSON.stringify(facts, null, 2));
    await proxy?.close().catch(() => undefined);
    proxy = null;
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("R3A-CON-04 取消向导等待者不取消原项目连接；连接中移除 B 入口后不复活，A 正常上线", async function () {
    this.timeout(30 * 60_000);
    const direct = readSSHRuntimeConfig(CASE_MARKER);
    proxy = await createStallableProxy(direct);
    const proxied: SSHConnectionConfig = {
      host: direct.host,
      password: direct.password,
      port: proxy.port,
      username: direct.username,
    };
    const [workspaceA, workspaceB] = direct.workspacePaths;
    await prepareV4ConversationE2E({ skipProvider: true });
    const initialHosts = await readHostProcesses();

    // Online: project a and project b share one Source connection (the same target).
    const tabA = await connectSSHWorkspace({
      caseMarker: CASE_MARKER,
      config: proxied,
      workspacePath: workspaceA,
    });
    const sourceId = parseRemoteWorkspaceIdentity(tabA.workspaceIdentity!)?.sourceServerId ?? "";
    await openSSHSourceDirectory(proxied, CASE_MARKER);
    await waitForSSHDirectoryStep(CASE_MARKER);
    await selectSSHRemoteDirectory(workspaceB, CASE_MARKER);
    const tabB = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedPath: workspaceB,
      timeoutMs: 120_000,
    });
    expect(parseRemoteWorkspaceIdentity(tabB.workspaceIdentity!)?.sourceServerId).toBe(sourceId);
    const projectAId = await $(
      `[data-project-workspace-identity="${tabA.workspaceIdentity}"]`,
    ).getAttribute("data-project-id");
    const projectBId = await $(
      `[data-project-workspace-identity="${tabB.workspaceIdentity}"]`,
    ).getAttribute("data-project-id");
    if (!projectAId || !projectBId) throw new Error(`${CASE_MARKER}: 缺少项目身份`);
    const entryPresent = (projectId: string) => {
      // node:sqlite has only synchronous connections; read only the committed membership, and do not take the navigation cache as the authority of the project entry.
      const db = new DatabaseSync(join(getE2EAppDataPaths().appDataDir, "tasks-index.sqlite"), {
        readOnly: true,
      });
      try {
        return Boolean(
          db
            .prepare("SELECT 1 FROM remote_project_entries WHERE host_id=? AND remote_project_id=?")
            .get(`remote:server:${sourceId}`, projectId),
        );
      } finally {
        db.close();
      }
    };
    expect(entryPresent(projectBId)).toBe(true);
    facts.online = {
      a: tabA.remoteSessionId,
      b: tabB.remoteSessionId,
      sharedSession: tabA.remoteSessionId === tabB.remoteSessionId,
      accepted: proxy.acceptedCount(),
    };

    // Explicit disconnect -> the new connection stalls -> click reconnect: the a/b workspaces become waiters of the same target.
    await selectTaskOrganizeMode(["项目", "Project"]);

    await disconnectRemoteSource(sourceId!, CASE_MARKER, {
      workspaceIdentities: [tabA.workspaceIdentity!, tabB.workspaceIdentity!],
    });

    proxy.setStall(true);
    const acceptedBeforeReconnect = proxy.acceptedCount();
    await requestRemoteProjectConnection(tabA.workspaceIdentity!, CASE_MARKER);
    await browser.waitUntil(() => Promise.resolve(proxy!.pendingCount() > 0), {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 重连没有产生停摆的 TCP 连接`,
    });
    await browser.waitUntil(
      async () =>
        (await $(`[data-project-workspace-identity="${tabA.workspaceIdentity}"]`).getAttribute(
          "data-connection-state",
        )) === "connecting",
      { timeout: 15_000 },
    );
    facts.waiting = {
      status: "connecting",
      pendingConnections: proxy.pendingCount(),
      acceptedSinceReconnect: proxy.acceptedCount() - acceptedBeforeReconnect,
    };

    // The new project's connection action belongs to the Source; the separate settings wizard provides a cancellable second real waiter.
    const requestsBeforeWizard = await readHostConnectRequests();
    // The helper by default enters from the project form; this case needs a separate settings waiter, otherwise after cancelling there is no settings return button.
    await openSSHRemoteDialog(CASE_MARKER, { entry: "settings" });
    await $('[data-testid="settings-page"]').waitForDisplayed();
    await fillSSHPasswordSettings(proxied);
    await clickLastEnabledSSHDialogButton(CASE_MARKER);
    // That Host log is followed immediately by the synchronous registration of the logical waiter; a cancel IPC can only be handled after this handler yields.
    // The wait request has reached the Host, to avoid cancelling only a frontend form not yet submitted and wrongly claiming the shared waiter was covered.
    await browser.waitUntil(
      async () => {
        const requests = await readHostConnectRequests();
        return [...requests].some((id) => !requestsBeforeWizard.has(id));
      },
      { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 第二个等待者没有到达 Host` },
    );
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const button = [
            ...document.querySelectorAll<HTMLButtonElement>('[data-testid="ssh-dialog"] button'),
          ].find(
            (item) =>
              ["取消连接", "Cancel connection"].includes(item.innerText.trim()) && !item.disabled,
          );
          button?.click();
          return Boolean(button);
        }),
      { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 第二个向导等待者没有取消入口` },
    );
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const dialog = document.querySelector('[data-testid="ssh-dialog"]');
          return !dialog || /已取消|Cancelled/u.test(dialog.textContent ?? "");
        }),
      { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 向导取消没有收口` },
    );
    if (await $('[data-testid="ssh-dialog"]').isExisting()) {
      await $('[data-testid="ssh-dialog"]')
        .$('.//button[normalize-space(.)="关闭" or normalize-space(.)="Close"]')
        .click();
      await $('[data-testid="ssh-dialog"]').waitForExist({ reverse: true });
    }
    await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);
    expect(proxy.pendingCount()).toBe(1);
    facts.cancelledWizardDidNotCancelProject = true;

    // The current contract removes only the local membership. The tab-store user-close fallback can no longer be used to quietly close the running state.
    await removeRemoteProjectEntry(workspaceB, CASE_MARKER);
    const bEntryGone = !(await $(
      `[data-project-workspace-identity="${tabB.workspaceIdentity}"]`,
    ).isExisting());
    facts.closedBVia = "sidebar-entry-removal";
    const afterClose = await browser.execute((key) => {
      const row = document.querySelector<HTMLElement>(`[data-project-workspace-identity="${key}"]`);
      return row?.dataset.connectionState ?? null;
    }, tabA.workspaceIdentity!);
    const entriesAfterClose = (await readSettings()).lastWorkspaceSession ?? [];
    const bTabGone = !(await readRemoteTabSnapshot(tabB.workspaceIdentity!)).workspaceIdentity;
    facts.afterCloseB = {
      sourceStatus: afterClose,
      pendingConnections: proxy.pendingCount(),
      aEntryPresent: entryPresent(projectAId),
      bEntryPresent: entryPresent(projectBId),
      bRemovedFromSettings: !entriesAfterClose.some(
        (entry) => entry.kind === "remote" && entry.workspacePath === workspaceB,
      ),
      bEntryGone,
      bTabGone,
    };
    expect(facts.afterCloseB).toMatchObject({
      aEntryPresent: true,
      bEntryPresent: false,
      bEntryGone: true,
    });
    expect(proxy.pendingCount()).toBeGreaterThan(0);

    // The proxy must keep the SSH banner; releasing the original waiter should recover, and a manual retry must no longer mask a cancel or handshake failure.
    const released = proxy.release();
    proxy.setStall(false);
    facts.released = released;
    expect(released).toBeGreaterThan(0);
    const restored = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedIdentity: tabA.workspaceIdentity!,
      expectedPath: workspaceA,
      requireActive: false,
      timeoutMs: 60_000,
    });
    const sessionA = restored.remoteSessionId;
    facts.cameOnlineAfterRelease = true;
    expect(sessionA).not.toBe(tabA.remoteSessionId);
    await browser.pause(5_000);
    const finalEntries = (await readSettings()).lastWorkspaceSession ?? [];
    const finalB = await readRemoteTabSnapshot(tabB.workspaceIdentity!);
    facts.final = {
      sessionA,
      regenerated: sessionA !== tabA.remoteSessionId,
      bTabPresent: Boolean(finalB?.workspaceIdentity),
      bEntryPresent: entryPresent(projectBId),
      bNavigationEntryPresent: finalEntries.some(
        (entry) => entry.kind === "remote" && entry.workspacePath === workspaceB,
      ),
      accepted: proxy.acceptedCount(),
    };
    expect(
      await $(`[data-project-workspace-identity="${tabB.workspaceIdentity}"]`).isExisting(),
    ).toBe(false);
    expect(proxy.acceptedCount() - acceptedBeforeReconnect).toBe(1);
    expect(entryPresent(projectAId)).toBe(true);
    expect(entryPresent(projectBId)).toBe(false);
    expect(await readHostProcesses()).toEqual(initialHosts);
    // agent spawnArgs is always "app-server --stdio" (3.12+ release prefers the glm native binary,
    // and only the old dev mode is node spark.cjs); matching by args is independent of the implementation form.
    const remoteAgents = await runSSHCommand(
      direct,
      `for d in /proc/[0-9]*; do c=$(tr "\\0" " " < "$d/cmdline" 2>/dev/null) || continue; case "$c" in *"app-server --stdi"[o]*) echo "$(readlink $d/cwd)";; esac; done`,
    );
    facts.remoteAgentCwds = remoteAgents.stdout.trim().split("\n").filter(Boolean);
  });
});
