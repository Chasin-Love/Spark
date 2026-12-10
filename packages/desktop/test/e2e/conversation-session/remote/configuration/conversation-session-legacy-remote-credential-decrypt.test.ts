import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  getE2EAppDataPaths,
  readSettings,
  seedSettings,
} from "#e2e/helpers/desktop-app";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { waitForProjectRow } from "#e2e/helpers/project-sidebar";
import { waitForRendererAfterColdRestart } from "#e2e/helpers/ssh-remote-lifecycle";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_LEGACY_REMOTE_CREDENTIAL_DECRYPT";
const LEGACY_HOST = "127.0.0.1";
const LEGACY_PORT = 9;
const LEGACY_USER = "e2e-legacy";
const LEGACY_WORKSPACE_PATH = "/e2e/legacy-decrypt";
const LEGACY_IDENTITY = `remote:ssh:${LEGACY_HOST}:${LEGACY_PORT}:${LEGACY_USER}:${LEGACY_WORKSPACE_PATH}`;
const LEGACY_PASSWORD_KEY = `remote-workspace:${LEGACY_IDENTITY}:password`;
// The IV/AuthTag lengths are valid and the content is all zeros: no local key can pass the GCM check,
// and decrypt reliably throws "key mismatch or ciphertext corrupted", equivalent to old ciphertext after changing machine or user.
const UNDECRYPTABLE_VALUE = [
  "enc:v1:",
  Buffer.alloc(12).toString("base64url"),
  ".",
  Buffer.alloc(16).toString("base64url"),
  ".",
  Buffer.from(CASE_MARKER).toString("base64url"),
].join("");

describe(`${CASE_MARKER}: 旧远程凭据无法解密时升级启动`, () => {
  const { credentialsFile, homeDir } = getE2EAppDataPaths();
  const tasksIndexFile = join(homeDir, ".spark/v2/tasks-index.sqlite");

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("LRCD-01 旧远程密码不可解密：冷启动后本地项目可见，Source Directory 完成迁移且不改写旧凭据", async function () {
    this.timeout(240_000);
    await prepareV4ConversationE2E({ skipProvider: true });

    // Reason: the legacy migration once failed as a whole after reading an old password that cannot be decrypted,
    // the Source Directory was unavailable, and the whole sidebar tree (including local projects) was empty. Write the file only after exit, so a running Host does not overwrite the fixture.
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        // At 3.16 startup lastWorkspaceSession is rewritten by one-way projection from the project store; old remote entries enter remote_project_entries
        // only at the first project store migration. Delete the project store to simulate the upgrade launch where 3.15 settings first enter 3.16.
        for (const suffix of ["", "-wal", "-shm"]) {
          await rm(`${tasksIndexFile}${suffix}`, { force: true });
        }
        const current = await readSettings();
        await seedSettings({
          // undefined is dropped by JSON, simulating a 3.15 settings file that has not yet run the Source Directory migration.
          sourceServerDirectoryMigrationVersion: undefined,
          connectionProfiles: [],
          sourceServerWorkspaceHistory: [],
          remoteStartupAutoReconnectEnabled: false,
          lastWorkspaceSession: [
            ...(current.lastWorkspaceSession ?? []),
            {
              kind: "remote",
              workspacePath: LEGACY_WORKSPACE_PATH,
              workspaceIdentity: LEGACY_IDENTITY,
              target: {
                kind: "ssh",
                host: LEGACY_HOST,
                port: LEGACY_PORT,
                username: LEGACY_USER,
                passwordCredentialKey: LEGACY_PASSWORD_KEY,
              },
              lastOpenedAt: Date.now(),
              lastConnectionStatus: "connected",
            },
          ],
        });
        const credentials = JSON.parse(await readFile(credentialsFile, "utf-8")) as Record<
          string,
          string
        >;
        credentials[LEGACY_PASSWORD_KEY] = UNDECRYPTABLE_VALUE;
        await writeFile(credentialsFile, JSON.stringify(credentials), "utf-8");
      },
    });
    await waitForRendererAfterColdRestart(CASE_MARKER);

    // (a) The local project is still visible in the sidebar.
    await waitForProjectRow(DEFAULT_WORKSPACE, {
      timeout: 60_000,
      timeoutMsg: `${CASE_MARKER}: 冷启动后本地项目没有出现在侧栏`,
    });

    // (b) The Source Directory migration completes; an undecryptable old password produces no Profile password reference.
    await browser.waitUntil(
      async () => (await readSettings()).sourceServerDirectoryMigrationVersion === 1,
      {
        timeout: 30_000,
        interval: 500,
        timeoutMsg: `${CASE_MARKER}: Source Directory 迁移版本没有写入`,
      },
    );
    const settings = await readSettings();
    const legacyProfiles = (settings.connectionProfiles ?? []).filter(
      (profile) =>
        profile.target.kind === "ssh" &&
        profile.target.host === LEGACY_HOST &&
        profile.target.port === LEGACY_PORT &&
        profile.target.username === LEGACY_USER,
    );
    expect(legacyProfiles).toHaveLength(1);
    expect(legacyProfiles[0]!.target).not.toHaveProperty("passwordCredentialKey");

    // (c) The old credential's original value is kept, neither deleted nor rewritten.
    const credentials = JSON.parse(await readFile(credentialsFile, "utf-8")) as Record<
      string,
      string
    >;
    expect(credentials[LEGACY_PASSWORD_KEY]).toBe(UNDECRYPTABLE_VALUE);
  });
});
