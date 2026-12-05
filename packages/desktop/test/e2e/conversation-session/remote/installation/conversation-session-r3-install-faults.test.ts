import { selectTaskOrganizeMode } from "#e2e/helpers/workspace-agent-warmup";
import { disconnectRemoteSource } from "#e2e/helpers/remote-project-actions";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME,
  parseRemoteWorkspaceIdentity,
  sourceServerReleaseDescriptorSchema,
  type SourceServerReleaseArchive,
} from "@spark/shared";
import {
  selectSourceServerReleaseArchive,
  withSourceServerReleaseFileFault,
} from "#e2e/helpers/source-server-release-faults";
import { clearAppData, DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import { openWorkspaceDraftFromSidebar } from "#e2e/helpers/workspace-agent-warmup";
import {
  clickLastEnabledSSHDialogButton,
  connectSSHWorkspace,
  fillSSHPasswordSettings,
  openSSHRemoteDialog,
  readDualSSHRuntimeConfig,
  readHostProcesses,
  readRemoteTabSnapshot,
  readSSHRuntimeConfig,
  runSSHCommand,
  selectSSHRemoteDirectory,
  waitForRemoteTab,
  waitForSSHDirectoryStep,
  type SSHConnectionConfig,
} from "#e2e/helpers/ssh-remote-p0";

const CASE_MARKER = "E2E_R3_INSTALL_FAULTS";
// Go back to desktop from the current spec, keeping the isolated mock-cdn and version file located correctly.
const DESKTOP_ROOT = resolve(import.meta.dirname, "../../../../..");
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-install-faults",
);

interface FaultRecord {
  fault: string;
  target: string;
  archiveFileName: string;
  port: number;
  dialogState: string;
  errorText: string;
  remoteInstalledAfter: string;
  remoteTabSessionId: string | null;
  hostsUnchanged: boolean;
}

/** On each run WDIO hard-links the mock-cdn release into the runId isolated directory; here only the files in the isolated directory are changed, unlinking first and then writing. */
async function stagedReleaseDir(): Promise<string> {
  const runId = process.env.SPARK_E2E_RUN_ID?.trim();
  if (!runId) throw new Error(`${CASE_MARKER}: SPARK_E2E_RUN_ID 缺失`);
  // The WDIO worker's SPARK_VERSION is a dev value, and the staged directory uses the repo version; file reads stay asynchronous.
  const { version } = JSON.parse(
    await readFile(resolve(DESKTOP_ROOT, "../../package.json"), "utf8"),
  );
  return join(DESKTOP_ROOT, ".e2e-cache", runId, "mock-cdn", "releases", version);
}

async function remoteInstalledState(config: SSHConnectionConfig): Promise<string> {
  const result = await runSSHCommand(
    config,
    'if [ -f "$HOME/.spark/server/current.json" ]; then grep -o \'"archiveSha256": *"[0-9a-f]*"\' "$HOME/.spark/server/current.json"; else echo none; fi',
  );
  return result.stdout.trim() || `exit=${result.code}`;
}

async function attemptConnectExpectingFailure(
  config: SSHConnectionConfig,
  fault: string,
  initialHosts: Array<{ name: string; pid: number }>,
  archive: SourceServerReleaseArchive,
): Promise<FaultRecord> {
  await openSSHRemoteDialog(CASE_MARKER);
  await fillSSHPasswordSettings(config);
  await clickLastEnabledSSHDialogButton(CASE_MARKER);
  // An uninstalled target first shows the install confirmation; after confirming, the release resolution must end with a clear error, and must not fall back to an unknown old package.
  let errorText = "";
  let dialogState = "waiting";
  let record: FaultRecord;
  try {
    await browser.waitUntil(
      async () => {
        const state = await browser.execute(() => {
          const error = document.querySelector<HTMLElement>('[data-testid="ssh-error"]');
          if (error?.getClientRects().length) return `error:${error.innerText.trim()}`;
          const dialog = document.querySelector('[data-testid="ssh-dialog"]');
          const install = Array.from(
            dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [],
          ).find(
            (item) =>
              item.getClientRects().length &&
              !item.disabled &&
              ["安装并继续", "Install and continue"].includes(item.innerText.trim()),
          );
          if (install) {
            install.click();
            return "confirmed";
          }
          return dialog ? "waiting" : "dialog-gone";
        });
        dialogState = state.startsWith("error:") ? "error" : state;
        // Leave the end state to an assertion outside the loop, so waitUntil does not swallow the exception and keep polling for 120 seconds.
        if (state === "dialog-gone") return true;
        if (state.startsWith("error:")) {
          errorText = state.slice("error:".length);
          return true;
        }
        return false;
      },
      { timeout: 120_000, interval: 300, timeoutMsg: `${CASE_MARKER}: ${fault} 没有显示明确错误` },
    );
  } finally {
    const snapshot = await readRemoteTabSnapshot();
    record = {
      fault,
      target: archive.target,
      archiveFileName: archive.fileName,
      port: config.port,
      dialogState,
      errorText,
      remoteInstalledAfter: await remoteInstalledState(config),
      remoteTabSessionId: snapshot.remoteSessionId,
      hostsUnchanged: JSON.stringify(await readHostProcesses()) === JSON.stringify(initialHosts),
    };
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, `${fault}.json`), JSON.stringify(record, null, 2));
  }
  if (dialogState === "dialog-gone") {
    throw new Error(`${CASE_MARKER}: ${fault} 未停留在错误态: ${JSON.stringify(record)}`);
  }
  // The current error panel by default shows a user-readable category, with the raw internal exception folded into the details; the main panel can no longer be required to show English implementation names directly.
  expect(record.errorText).toMatch(/资源|校验|安装包|release|archive|verification/iu);
  expect(record.errorText).not.toContain(config.password);
  expect(record.hostsUnchanged).toBe(true);
  await closeSSHDialogFromError();
  return record;
}

async function closeSSHDialogFromError(): Promise<void> {
  await browser.waitUntil(
    () =>
      browser.execute(() => {
        const dialog = document.querySelector<HTMLElement>('[data-testid="ssh-dialog"]');
        if (!dialog) return true;
        const back = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button")).find(
          (item) =>
            item.getClientRects().length &&
            !item.disabled &&
            ["返回配置", "Back to settings", "关闭", "Close"].includes(item.innerText.trim()),
        );
        back?.click();
        const close = document.querySelector<HTMLButtonElement>(
          '[data-testid="ssh-dialog"] button[aria-label="Close"], [data-testid="ssh-dialog"] button[aria-label="关闭"]',
        );
        close?.click();
        return false;
      }),
    { timeout: 30_000, interval: 300, timeoutMsg: `${CASE_MARKER}: 失败后无法关闭 SSH 向导` },
  );
  await browser.keys(["Escape"]);
  await browser.waitUntil(
    () => browser.execute(() => !document.querySelector('[data-testid="ssh-dialog"]')),
    { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: SSH 向导没有关闭` },
  );
}

describe(`${CASE_MARKER}: 本地 release 产物缺失/校验失败与安装确认取消`, () => {
  const records: FaultRecord[] = [];

  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "install-faults.json"), JSON.stringify(records, null, 2));
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("R3A-BLD-04/06 descriptor 缺失、archive 缺失、SHA/size 不符均明确失败且不落地；取消确认后重试成功", async function () {
    this.timeout(30 * 60_000);
    const fresh = readSSHRuntimeConfig(CASE_MARKER);
    const dual = readDualSSHRuntimeConfig(CASE_MARKER);
    const installedTarget = dual.targets[1];
    // The pre-installed control target must also complete the desktop initialization first; it must not click new task directly while login/recovery is not ready.
    await prepareV4ConversationE2E({ skipProvider: true });
    const initialHosts = await readHostProcesses();
    expect(initialHosts).toHaveLength(1);
    expect(await remoteInstalledState(fresh)).toBe("none");
    // The runner's dual is two brand-new containers: B serves as the "already installed target" control (the precondition of the installed-target
    // tampered step and the installedBefore assertion below), and must first go through a full connection install once.
    const preinstalled = await connectSSHWorkspace({
      caseMarker: CASE_MARKER,
      config: installedTarget,
      workspacePath: dual.workspacePath,
    });
    expect(preinstalled.remoteSessionId).toBeTruthy();
    const installedBefore = await remoteInstalledState(installedTarget);
    expect(installedBefore).toContain("archiveSha256");

    // Root cause: when B is still online after the first install it reuses the existing session directly, and never reads the tampered local package.
    // Disconnecting through the real UI and waiting for the same identity to go offline is what covers the revalidation path of an installed target.
    const installedIdentity = preinstalled.workspaceIdentity!;
    const installedSourceId = parseRemoteWorkspaceIdentity(installedIdentity)?.sourceServerId;
    expect(installedSourceId).toBeTruthy();
    await selectTaskOrganizeMode(["项目", "Project"]);
    await disconnectRemoteSource(installedSourceId!, CASE_MARKER, {
      workspaceIdentities: [installedIdentity],
    });
    // After disconnecting the main area still stays on B's offline page; the preparation helper only waits for readiness, and does not switch back to local.
    await openWorkspaceDraftFromSidebar(DEFAULT_WORKSPACE);

    const releaseDir = await stagedReleaseDir();
    const descriptorPath = join(releaseDir, SOURCE_SERVER_RELEASE_DESCRIPTOR_FILE_NAME);
    const originalDescriptor = await readFile(descriptorPath, "utf8");
    const descriptor = sourceServerReleaseDescriptorSchema.parse(JSON.parse(originalDescriptor));
    const readTargetArchive = async (config: SSHConnectionConfig) => {
      const environment = await runSSHCommand(config, "uname -s && uname -m");
      expect(environment.code).toBe(0);
      const [platform = "", arch = ""] = environment.stdout.trim().split(/\r?\n/);
      const entry = selectSourceServerReleaseArchive(descriptor, { platform, arch });
      const path = join(releaseDir, entry.fileName);
      const bytes = await readFile(path);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(entry.sha256);
      expect((await stat(path)).size).toBe(entry.sizeBytes);
      return { entry, path, bytes };
    };
    const freshArchive = await readTargetArchive(fresh);
    const installedArchive = await readTargetArchive(installedTarget);
    expect(installedBefore).toContain(installedArchive.entry.sha256);

    expect(await readHostProcesses()).toEqual(initialHosts);

    const expectFreshFailure = async (fault: string) => {
      const record = await attemptConnectExpectingFailure(
        fresh,
        fault,
        initialHosts,
        freshArchive.entry,
      );
      records.push(record);
      expect(record.remoteInstalledAfter).toBe("none");
      expect(record.remoteTabSessionId).toBeNull();
    };

    // 1. descriptor missing; every later injection is restored in finally, and does not depend on a successful assertion to wrap up.
    await withSourceServerReleaseFileFault(descriptorPath, null, () =>
      expectFreshFailure("descriptor-missing"),
    );

    // 2. The package A actually uses must be moved away; an x64 constant cannot simulate an ARM64 install failure.
    await withSourceServerReleaseFileFault(freshArchive.path, null, () =>
      expectFreshFailure("archive-missing"),
    );

    // 3. Keep size unchanged and break only the SHA, to avoid the size check rejecting early and leaving the SHA check uncovered.
    const tamperedArchive = Buffer.from(freshArchive.bytes);
    tamperedArchive[0] = tamperedArchive[0]! ^ 1;
    await withSourceServerReleaseFileFault(freshArchive.path, tamperedArchive, () =>
      expectFreshFailure("archive-sha-mismatch"),
    );

    // 4. Modify only the size of A's descriptor entry, with the SHA and archive kept correct.
    const sizeTampered = {
      ...descriptor,
      archives: descriptor.archives.map((entry) =>
        entry.target === freshArchive.entry.target
          ? { ...entry, sizeBytes: entry.sizeBytes + 1 }
          : entry,
      ),
    };
    await withSourceServerReleaseFileFault(descriptorPath, JSON.stringify(sizeTampered), () =>
      expectFreshFailure("descriptor-size-mismatch"),
    );

    // 5. B's architecture is chosen independently; a damaged local artifact must not rewrite B's existing remote install.
    await withSourceServerReleaseFileFault(
      installedArchive.path,
      Buffer.concat([installedArchive.bytes, Buffer.from("e2e-tamper")]),
      async () => {
        const record = await attemptConnectExpectingFailure(
          installedTarget,
          "installed-target-local-archive-tampered",
          initialHosts,
          installedArchive.entry,
        );
        records.push(record);
        expect(record.remoteInstalledAfter).toBe(installedBefore);
      },
    );

    // 6. BLD-06: after the artifact is restored, cancel at the install confirmation -> no remote install and no pending session; reconnect and confirm -> install succeeds
    await openSSHRemoteDialog(CASE_MARKER);
    await fillSSHPasswordSettings(fresh);
    await clickLastEnabledSSHDialogButton(CASE_MARKER);
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const dialog = document.querySelector('[data-testid="ssh-dialog"]');
          const buttons = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? []);
          const install = buttons.find(
            (item) =>
              item.getClientRects().length &&
              ["安装并继续", "Install and continue"].includes(item.innerText.trim()),
          );
          if (!install) return false;
          const cancel = buttons.find(
            (item) =>
              item.getClientRects().length &&
              !item.disabled &&
              ["取消", "Cancel"].includes(item.innerText.trim()),
          );
          if (!cancel) return false;
          cancel.click();
          return true;
        }),
      { timeout: 90_000, interval: 300, timeoutMsg: `${CASE_MARKER}: 没有出现可取消的安装确认` },
    );
    await browser.pause(3000);
    const afterCancel = {
      remoteInstalled: await remoteInstalledState(fresh),
      remoteTabSessionId: (await readRemoteTabSnapshot()).remoteSessionId,
      dialogState: await browser.execute(() => {
        const dialog = document.querySelector<HTMLElement>('[data-testid="ssh-dialog"]');
        return dialog ? dialog.innerText.slice(0, 400) : "dialog-gone";
      }),
      hosts: await readHostProcesses(),
    };
    expect(afterCancel.remoteInstalled).toBe("none");
    expect(afterCancel.remoteTabSessionId).toBeNull();
    expect(afterCancel.hosts).toEqual(initialHosts);
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, "install-cancel.json"),
      JSON.stringify(afterCancel, null, 2),
    );
    if (afterCancel.dialogState !== "dialog-gone") {
      await browser.keys(["Escape"]);
      await browser.waitUntil(
        () => browser.execute(() => !document.querySelector('[data-testid="ssh-dialog"]')),
        { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 取消安装后向导没有关闭` },
      );
    }

    await openSSHRemoteDialog(CASE_MARKER);
    await fillSSHPasswordSettings(fresh);
    await clickLastEnabledSSHDialogButton(CASE_MARKER);
    // After cancelling the install the remote still has no server, and connecting again still stops at the install confirmation (inline in the connecting
    // step); without this step the install confirmation hangs and the conversation never opens (settings-scopes 0910
    // confirmed: auth succeeds -> probe INSTALLED=0 -> no later channel activity until timeout).
    await waitForSSHDirectoryStep(CASE_MARKER);
    await selectSSHRemoteDirectory(fresh.workspacePaths[0], CASE_MARKER);
    const tab = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedPath: fresh.workspacePaths[0],
    });
    expect(tab.remoteSessionId).toBeTruthy();
    expect(await remoteInstalledState(fresh)).toContain(freshArchive.entry.sha256);
    expect(await readHostProcesses()).toEqual(initialHosts);
    const project = await connectSSHWorkspace({
      caseMarker: CASE_MARKER,
      config: fresh,
      workspacePath: fresh.workspacePaths[0],
    });
    expect(project.remoteSessionId).toBeTruthy();
  });
});
