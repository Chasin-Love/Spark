import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import {
  clickLastEnabledSSHDialogButton,
  fillSSHPasswordSettings,
  openSSHRemoteDialog,
  readHostProcesses,
  readRemoteTabSnapshot,
  readSSHRuntimeConfig,
  runSSHCommand,
  selectSSHRemoteDirectory,
  waitForRemoteTab,
  waitForSSHDirectoryStep,
  type SSHConnectionConfig,
  type SSHRuntimeConfig,
} from "#e2e/helpers/ssh-remote-p0";

const CASE_MARKER = "E2E_R3_INSTALL_ENVIRONMENT";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/r3-install-environment",
);
// old-glibc-runtime needs a real remote image with glibc < 2.28, and does not inject getconf. The server queue has no such tier,
// so it can only run locally; for the build and run commands see harness/remote/README.md "Low-version glibc target".
type InstallEnvironmentCase =
  | "noexec-tmp"
  | "no-tar"
  | "no-forwarding"
  | "old-glibc"
  | "old-glibc-runtime";
const SUBCASES: InstallEnvironmentCase[] = [
  "noexec-tmp",
  "no-tar",
  "no-forwarding",
  "old-glibc",
  "old-glibc-runtime",
];
const SUBCASE = (process.env.R3_INSTALL_ENV_CASE ?? "") as InstallEnvironmentCase;

async function readRemoteFacts(config: SSHConnectionConfig) {
  const facts = await runSSHCommand(
    config,
    'echo "tmp=$(mount | grep " /tmp " | head -n1)"; echo "tar=$(command -v tar || echo none)"; ' +
      'echo "forwarding=$(grep -iE "^AllowTcpForwarding" /etc/ssh/sshd_config | tail -n1)"; ' +
      'echo "current=$(test -f "$HOME/.spark/server/current.json" && grep -o \'"archiveSha256": *"[0-9a-f]*"\' "$HOME/.spark/server/current.json" || echo none)"; ' +
      'echo "staging=$(ls -d "$HOME"/.spark/server/staging* "$HOME"/.spark/server/bootstrap* 2>/dev/null | tr "\\n" ",")"; ' +
      'echo "serverRoot=$(ls -A "$HOME/.spark/server" 2>/dev/null | tr "\\n" ",")"; ' +
      'echo "libc=$(getconf GNU_LIBC_VERSION 2>/dev/null || echo none)"; ' +
      'echo "tmpEntries=$(ls /tmp 2>/dev/null | tr "\\n" ",")"; echo "status=$(cat "$HOME/.spark/server/run/status.json" 2>/dev/null | tr -d "\\n ")"',
  );
  return Object.fromEntries(
    facts.stdout
      .trim()
      .split("\n")
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  ) as Record<string, string>;
}

/** Complete the first install, directory choice and binding along the current project-first flow; only a real wizard error counts as a failure result. */
async function connectUntilErrorOrReady(config: SSHRuntimeConfig): Promise<{
  errorText: string;
  connectionLog: string;
  ready: boolean;
}> {
  await openSSHRemoteDialog(CASE_MARKER);
  await fillSSHPasswordSettings(config);
  await clickLastEnabledSSHDialogButton(CASE_MARKER);
  try {
    // The original script waited for the wizard to close itself, but a successful first connect stops at the directory page, so even a successful connection used up 180 seconds.
    const phase = await waitForSSHDirectoryStep(CASE_MARKER, 180_000);
    expect(phase).toBe("directory");
    await selectSSHRemoteDirectory(config.workspacePaths[0]!, CASE_MARKER);
    const project = await waitForRemoteTab({
      caseMarker: CASE_MARKER,
      expectedPath: config.workspacePaths[0]!,
    });
    expect(project.remoteSessionId).toBeTruthy();
    return { errorText: "", connectionLog: "", ready: true };
  } catch (error) {
    const failure = await browser.execute(() => {
      const panel = document.querySelector<HTMLElement>('[data-testid="ssh-error"]');
      if (!panel?.getClientRects().length) return null;
      return {
        errorText: panel.innerText.trim(),
        connectionLog:
          document.querySelector<HTMLElement>('[data-testid="ssh-dialog"]')?.innerText ?? "",
        ready: false,
      };
    });
    if (!failure) throw error;
    return failure;
  }
}

describe(`${CASE_MARKER}: 受限远端环境下的安装与连接（${SUBCASE}）`, () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it(`R3A-BLD-09/CON-06 ${SUBCASE}`, async function () {
    this.timeout(20 * 60_000);
    if (!SUBCASES.includes(SUBCASE)) {
      throw new Error(`${CASE_MARKER}: R3_INSTALL_ENV_CASE 必须为 ${SUBCASES.join("|")}`);
    }
    const config = readSSHRuntimeConfig(CASE_MARKER);
    const before = await readRemoteFacts(config);
    expect(before.current).toBe("none");
    await prepareV4ConversationE2E({ skipProvider: true });
    await browser.execute(() => {
      const state = window as Window & {
        __installEnvironmentLogs?: Array<{ message: string; level: string }>;
        zcode?: {
          onRemoteConnectionLog: (
            callback: (entry: { message: string; level: string }) => void,
          ) => () => void;
        };
      };
      state.__installEnvironmentLogs = [];
      if (!state.zcode) throw new Error("Missing desktop platform");
      state.zcode.onRemoteConnectionLog(({ message, level }) =>
        state.__installEnvironmentLogs!.push({ message, level }),
      );
    });
    const initialHosts = await readHostProcesses();
    expect(initialHosts).toHaveLength(1);

    const outcome = await connectUntilErrorOrReady(config);
    const connectionLogs = await browser.execute(
      () =>
        (
          window as Window & {
            __installEnvironmentLogs?: Array<{ message: string; level: string }>;
          }
        ).__installEnvironmentLogs ?? [],
    );
    const after = await readRemoteFacts(config);
    const hosts = await readHostProcesses();
    await mkdir(artifactDir, { recursive: true });
    await writeFile(
      resolve(artifactDir, `${SUBCASE}.json`),
      JSON.stringify({ subcase: SUBCASE, before, outcome, connectionLogs, after, hosts }, null, 2),
    );
    expect(hosts).toEqual(initialHosts);
    expect(outcome.errorText).not.toContain(config.password);

    if (SUBCASE === "noexec-tmp") {
      // /tmp is a restricted noexec tmpfs: the archive and bootstrap must land in the Server root's private staging, and the install succeeds as usual.
      expect(before.tmp).toContain("noexec");
      if (!outcome.ready)
        throw new Error(`${CASE_MARKER}: noexec-tmp 安装失败: ${outcome.errorText}`);
      expect(after.current).toMatch(/archiveSha256/u);
      expect(after.status).toContain('"state":"ready"');
      expect(after.tmpEntries).not.toContain("zcode-server");
      return;
    }
    if (SUBCASE === "no-tar") {
      // A missing tar should fail early at preflight before upload: no 74MB upload, no staging left, no current written.
      expect(before.tar).toBe("none");
      expect(outcome.ready).toBe(false);
      // The main panel gives the environment category per the current contract, and the original reason for the missing tool is in the expanded connection log.
      expect(outcome.errorText).toMatch(/环境|environment/iu);
      expect(outcome.connectionLog.toLowerCase()).toContain("tar");
      expect(outcome.connectionLog).not.toMatch(/Uploading|上传/u);
      expect(after.current).toBe("none");
      return;
    }
    if (SUBCASE === "old-glibc") {
      // Only a low-version report with getconf injected, while the real runtime still runs: the warning must not block the first install, the handshake and project binding.
      expect(before.libc).toBe("glibc 2.17");
      expect(connectionLogs).toContainEqual(
        expect.objectContaining({
          level: "warn",
          message: expect.stringMatching(/glibc 2\.17.*glibc 2\.28.*may fail.*Continuing/u),
        }),
      );
      expect(outcome.errorText).toBe("");
      expect(outcome.ready).toBe(true);
      expect(after.current).toMatch(/archiveSha256/u);
      expect(after.status).toContain('"state":"ready"');
      return;
    }
    if (SUBCASE === "old-glibc-runtime") {
      // Real low-version glibc: the bundled Node fails dynamic linking in the update command after extraction, and the install fails through the original error channel.
      // ZCT-2115996335380615168: the connection log must mask paths, but keep the missing symbol the dynamic linker reports.
      expect(before.libc).toMatch(/^glibc 2\.(?:1\d|2[0-7])$/u);
      expect(outcome.ready).toBe(false);
      expect(connectionLogs).toContainEqual(
        expect.objectContaining({
          level: "warn",
          message: expect.stringMatching(/glibc 2\.\d+.*glibc 2\.28.*may fail.*Continuing/u),
        }),
      );
      const errorLogs = connectionLogs.filter((entry) => entry.level === "error");
      expect(errorLogs.map((entry) => entry.message).join("\n")).toMatch(
        /\[redacted-path\]: version `GLIBC_2\.28' not found \(required by \[redacted-path\]\)/u,
      );
      for (const entry of connectionLogs) {
        expect(entry.message).not.toMatch(/\/home\/dev|\.bootstrap-/u);
      }
      expect(after.current).toBe("none");
      return;
    }
    // The main spec and the Transport Adapter explicitly support falling back to proxy-stdio after direct-tcpip is disabled.
    // Any non-empty error cannot count as a pass; it must be proved that the install, handshake, directory RPC and project binding all succeeded.
    expect((before.forwarding ?? "").toLowerCase()).toContain("allowtcpforwarding no");
    expect(outcome.errorText).toBe("");
    expect(outcome.ready).toBe(true);
    expect(after.current).toMatch(/archiveSha256/u);
    expect(after.status).toContain('"state":"ready"');
    expect(
      (await readRemoteTabSnapshot(undefined, config.workspacePaths[0])).remoteSessionId,
    ).toBeTruthy();
  });
});
