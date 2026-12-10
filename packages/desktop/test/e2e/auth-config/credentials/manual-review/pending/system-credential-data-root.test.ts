import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { AsyncEntry } from "@napi-rs/keyring";
import { TID_LOGIN_TRIGGER } from "@spark/shared/test-ids";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";

// ZCT-2120723935487688704: since 3.18.0 system entries are distinguished by the credential file path, and when switching the data storage path only copies the file,
// the new root cannot decrypt the original credentials after starting, and cannot log in again either. This case verifies on the real system store that Main registers the key on switching.
const SERVICE = "Forge Credential Encryption";
const KEY = "bot:e2e:data-root";
const VALUE = "E2E_DATA_ROOT_SYNTHETIC_VALUE";
const RELOGIN_KEY = "bot:e2e:data-root-relogin";
const RELOGIN_VALUE = "E2E_DATA_ROOT_RELOGIN_VALUE";
const SHELL_SELECTOR_IDS = ["onboarding-page", "oauth-login-button"] as const;
const CASE_TIMEOUT_MS = 240_000;

type HostServiceName = "credentialService" | "settingService";

/** Call the real Host RPC through the Renderer's service accessor, using the same entry as the settings page and login page. */
async function callHostService(service: HostServiceName, method: string, args: unknown[]) {
  return browser.execute(
    async (loginTriggerId, extraIds, serviceName, methodName, methodArgs) => {
      const selector = [loginTriggerId, ...extraIds]
        .map((id) => `[data-testid="${id}"]`)
        .join(", ");
      const element = document.querySelector(selector)!;
      let fiber = (element as any)[
        Object.keys(element).find((name) => name.startsWith("__reactFiber"))!
      ];
      while (fiber) {
        const context = fiber.memoizedProps?.value;
        const services = context?.[serviceName] ? context : fiber.memoizedProps?.services;
        const target = services?.[serviceName];
        if (target) return target[methodName](...methodArgs);
        fiber = fiber.return;
      }
      throw new Error(`${serviceName} not found`);
    },
    TID_LOGIN_TRIGGER,
    [...SHELL_SELECTOR_IDS],
    service,
    method,
    args,
  );
}

async function waitForShell() {
  await browser.waitUntil(
    async () =>
      browser.execute(
        (loginTriggerId, extraIds) =>
          Boolean(
            document.querySelector(
              [loginTriggerId, ...extraIds].map((id) => `[data-testid="${id}"]`).join(", "),
            ),
          ),
        TID_LOGIN_TRIGGER,
        [...SHELL_SELECTOR_IDS],
      ),
    { timeout: 60_000, timeoutMsg: "数据根切换用例：应用外壳没有就绪" },
  );
}

const accountFor = (credentialsFile: string) =>
  createHash("sha256").update(credentialsFile).digest("hex");
const fingerprintOf = (ciphertext: string) => ciphertext.split(":")[3];

async function readRecord(file: string): Promise<Record<string, string>> {
  return JSON.parse(await readFile(file, "utf8")) as Record<string, string>;
}

/** macOS only queries whether the entry exists and does not read the key (only Main can access keys in the system store). */
async function hasMacKeychainEntry(account: string): Promise<boolean> {
  try {
    await promisify(execFile)("/usr/bin/security", [
      "find-generic-password",
      "-s",
      SERVICE,
      "-a",
      account,
    ]);
    return true;
  } catch (error) {
    if ((error as { code?: number }).code === 44) return false;
    throw error;
  }
}

async function deleteKeychainEntry(account: string) {
  if (process.platform === "darwin") {
    // The native entry is created by Main; the SDK delete of the runner would return an owner-edit error, so delete exactly by the unique account.
    await promisify(execFile)("/usr/bin/security", [
      "delete-generic-password",
      "-s",
      SERVICE,
      "-a",
      account,
    ]).catch((error: { code?: number }) => {
      if (error.code !== 44) throw error;
    });
    return;
  }
  await new AsyncEntry(SERVICE, account, { linux: { store: "secret-service" } })
    .deleteCredential()
    .catch(() => {});
}

describe("System credential storage across a data directory change", () => {
  it("registers the OS key for the new data root so credentials survive restart and new writes succeed", async function () {
    this.timeout(CASE_TIMEOUT_MS);
    const paths = getE2EAppDataPaths();
    const customBaseDir = join(paths.homeDir, "scs-data-root-custom");
    const customCredentialsFile = join(customBaseDir, ".spark", "v2", "credentials.json");
    const bootstrapSettingsFile = join(paths.appDataDir, "setting.json");
    const keychainLink = join(paths.homeDir, "Library", "Keychains");
    const accounts = [paths.credentialsFile, customCredentialsFile].map(accountFor);
    expect(await browser.electron.execute(() => Boolean(process.env.SPARK_CREDENTIAL_SECRET))).toBe(
      false,
    );
    try {
      await waitForShell();
      // 1) Default root: synthetic old plaintext is migrated to OS ciphertext by the real Host delegating to Main, and the default root's system entry is created.
      const existing = await readRecord(paths.credentialsFile);
      await writeFile(paths.credentialsFile, JSON.stringify({ ...existing, [KEY]: VALUE }));
      expect(await callHostService("credentialService", "load", [KEY])).toBe(VALUE);
      const migrated = (await readRecord(paths.credentialsFile))[KEY]!;
      expect(migrated).toMatch(/^enc:v2:os:/);
      const fingerprint = fingerprintOf(migrated);

      // 2) Switch the data storage path: the same Host RPC as the settings page; after the copy Main registers the target root entry.
      await rm(customBaseDir, { force: true, recursive: true });
      await mkdir(customBaseDir, { recursive: true });
      await callHostService("settingService", "updateDataBaseDir", [customBaseDir]);
      const bootstrap = await readRecord(bootstrapSettingsFile);
      expect(bootstrap.dataBaseDir).toBe(customBaseDir);
      expect((await readRecord(customCredentialsFile))[KEY]).toBe(migrated);
      if (process.platform === "darwin") {
        expect(await hasMacKeychainEntry(accounts[1]!)).toBe(true);
      }

      // 3) Cold restart: Main binds the new root credential path, and the copied ciphertext can still be read (before the fix, secure storage was unavailable).
      await reloadElectronSessionPreservingBrowserProfile(browser);
      await waitForShell();
      expect(await callHostService("credentialService", "load", [KEY])).toBe(VALUE);

      // 4) Writing a new credential on the new root (equivalent to writing after logging in again) succeeds, and keeps using the same key.
      await callHostService("credentialService", "save", [RELOGIN_KEY, RELOGIN_VALUE]);
      expect(await callHostService("credentialService", "load", [RELOGIN_KEY])).toBe(RELOGIN_VALUE);
      const customRecord = await readRecord(customCredentialsFile);
      expect(customRecord[RELOGIN_KEY]).toMatch(/^enc:v2:os:/);
      expect(fingerprintOf(customRecord[RELOGIN_KEY]!)).toBe(fingerprint);
      expect(JSON.stringify(customRecord)).not.toContain(RELOGIN_VALUE);
      // The original root file keeps copy semantics: still in place and not rewritten.
      await access(paths.credentialsFile);
      expect((await readRecord(paths.credentialsFile))[KEY]).toBe(migrated);
    } finally {
      await clearAppData();
      await rm(customBaseDir, { force: true, recursive: true });
      for (const account of accounts) await deleteKeychainEntry(account);
      if (process.platform === "darwin") await rm(keychainLink, { force: true });
    }
  });
});
