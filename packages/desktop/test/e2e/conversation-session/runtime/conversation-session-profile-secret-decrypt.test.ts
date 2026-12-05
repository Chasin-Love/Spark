// LRCD-02: the saved password of an existing SSH Profile cannot be decrypted locally (~/.spark moved to another machine / user).
// After a cold start click "Connect" from the sidebar project menu: the connection screen asks to supply the password, and after supplying it connects to the original project and overwrites the original credential.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { TID_SSH_DIALOG, TID_SSH_PASSWORD_INPUT } from "@spark/shared/test-ids";
import {
  DEFAULT_WORKSPACE,
  clearAppData,
  getE2EAppDataPaths,
  readSettings,
  seedSettings,
  setInputValueByTestIdDom,
} from "#e2e/helpers/desktop-app";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { waitForProjectRow } from "#e2e/helpers/project-sidebar";
import { requestRemoteProjectConnection } from "#e2e/helpers/remote-project-actions";
import { waitForRendererAfterColdRestart } from "#e2e/helpers/ssh-remote-lifecycle";
import {
  clickLastEnabledSSHDialogButton,
  connectSSHWorkspace,
  readSSHRuntimeConfig,
  selectSSHRemoteDirectory,
  waitForRemoteTab,
  waitForSSHDirectoryStep,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

const MARKER = "E2E_PROFILE_SECRET_DECRYPT";
const artifactDir = resolve(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? ".e2e-artifacts/profile-secret-decrypt",
);
// IV/AuthTag lengths are valid and the content is zeros: no local key can pass GCM verification (the same construction as LRCD-01).
const UNDECRYPTABLE_VALUE = [
  "enc:v1:",
  Buffer.alloc(12).toString("base64url"),
  ".",
  Buffer.alloc(16).toString("base64url"),
  ".",
  Buffer.from(MARKER).toString("base64url"),
].join("");

type SSHProfileLike = { target: { kind: string; port?: number; passwordCredentialKey?: string } };

async function readPasswordCredentialKey(port: number): Promise<string | undefined> {
  const profiles = ((await readSettings()).connectionProfiles ?? []) as SSHProfileLike[];
  return profiles.find((item) => item.target.kind === "ssh" && item.target.port === port)?.target
    .passwordCredentialKey;
}

function isPasswordPromptVisible(): Promise<boolean> {
  return browser.execute(
    (dialogTestId, inputTestId) =>
      Boolean(
        document
          .querySelector(`[data-testid="${dialogTestId}"] [data-testid="${inputTestId}"]`)
          ?.getClientRects().length,
      ),
    TID_SSH_DIALOG,
    TID_SSH_PASSWORD_INPUT,
  );
}

describe(`${MARKER}: Profile 密码在本机无法解密`, () => {
  const facts: Record<string, unknown> = {};
  after(async () => {
    await mkdir(artifactDir, { recursive: true });
    await writeFile(resolve(artifactDir, "profile-secret.json"), JSON.stringify(facts, null, 2));
    await clearAppData();
  });

  it("LRCD-02 点项目连接要求补充密码，补充后连上原项目并覆盖原凭据", async function () {
    this.timeout(15 * 60_000);
    const config = readSSHRuntimeConfig(MARKER);
    const workspacePath = config.workspacePaths[0]!;
    const { credentialsFile } = getE2EAppDataPaths();
    await prepareV4ConversationE2E({ skipProvider: true });
    const kept = await connectSSHWorkspace({ caseMarker: MARKER, config, workspacePath });
    const key = await readPasswordCredentialKey(config.port);
    expect(key).toBeTruthy();

    // After quitting the app replace this password with a ciphertext the local machine cannot decrypt, equivalent to bringing ~/.spark to another machine.
    await reloadElectronSessionPreservingBrowserProfile(browser, {
      afterElectronProcessExit: async () => {
        const credentials = JSON.parse(await readFile(credentialsFile, "utf-8")) as Record<
          string,
          string
        >;
        credentials[key!] = UNDECRYPTABLE_VALUE;
        await writeFile(credentialsFile, JSON.stringify(credentials), "utf-8");
        await seedSettings({ remoteStartupAutoReconnectEnabled: true });
      },
    });
    await waitForRendererAfterColdRestart(MARKER);
    await waitForProjectRow(DEFAULT_WORKSPACE, {
      timeout: 60_000,
      timeoutMsg: `${MARKER}: 冷启动后本地项目没有出现在侧栏`,
    });

    await requestRemoteProjectConnection(kept.workspaceIdentity!, MARKER);
    // Before the fix the Renderer read the credential directly and the decryption error was treated as an ordinary failure: the project row showed "Connection failed" and no password box appeared.
    await browser
      .waitUntil(isPasswordPromptVisible, { timeout: 90_000, interval: 500 })
      .catch(() => undefined);
    facts.passwordPrompted = await isPasswordPromptVisible();
    facts.dialogText = await browser.execute(
      (dialogTestId) =>
        document.querySelector<HTMLElement>(`[data-testid="${dialogTestId}"]`)?.innerText ?? null,
      TID_SSH_DIALOG,
    );
    facts.rowText = await browser.execute(
      (identity) =>
        document.querySelector<HTMLElement>(
          `[data-project-workspace-identity=${JSON.stringify(identity)}]`,
        )?.innerText ?? null,
      kept.workspaceIdentity!,
    );
    await mkdir(artifactDir, { recursive: true });
    await browser.saveScreenshot(resolve(artifactDir, "needs-password.png"));
    expect(facts.passwordPrompted).toBe(true);

    await setInputValueByTestIdDom(TID_SSH_PASSWORD_INPUT, config.password);
    await clickLastEnabledSSHDialogButton(MARKER);
    if ((await waitForSSHDirectoryStep(MARKER)) === "directory") {
      await selectSSHRemoteDirectory(workspacePath, MARKER);
    }
    const tab = await waitForRemoteTab({
      caseMarker: MARKER,
      expectedIdentity: kept.workspaceIdentity!,
      expectedPath: workspacePath,
    });
    facts.reconnectedSessionId = tab.remoteSessionId ?? null;
    expect(tab.remoteSessionId).toBeTruthy();

    // The supplied password is written back to the key the Profile references, and is no longer the undecryptable old ciphertext.
    const keyAfter = await readPasswordCredentialKey(config.port);
    const credentialsAfter = JSON.parse(await readFile(credentialsFile, "utf-8")) as Record<
      string,
      string
    >;
    facts.credentialReplaced = Boolean(
      keyAfter && credentialsAfter[keyAfter] && credentialsAfter[keyAfter] !== UNDECRYPTABLE_VALUE,
    );
    expect(facts.credentialReplaced).toBe(true);
  });
});
