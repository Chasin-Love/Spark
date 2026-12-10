import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { AsyncEntry } from "@napi-rs/keyring";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { TID_LOGIN_TRIGGER } from "@spark/shared/test-ids";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";

const KEY = "bot:e2e:secure-storage";
const VALUE = "E2E_SYSTEM_STORAGE_SYNTHETIC_VALUE";
async function readThroughHost() {
  return browser.execute(
    async (id, key) => {
      const element = document.querySelector(
        `[data-testid="${id}"], [data-testid="onboarding-page"], [data-testid="oauth-login-button"]`,
      )!;
      let fiber = (element as any)[
        Object.keys(element).find((name) => name.startsWith("__reactFiber"))!
      ];
      while (fiber) {
        const context = fiber.memoizedProps?.value;
        const services = context?.credentialService ? context : fiber.memoizedProps?.services;
        if (services?.credentialService) return services.credentialService.load(key);
        fiber = fiber.return;
      }
      throw new Error("Credential service not found");
    },
    TID_LOGIN_TRIGGER,
    KEY,
  );
}
async function waitForShell() {
  await browser.waitUntil(
    async () =>
      browser.execute(
        (id) =>
          Boolean(
            document.querySelector(
              `[data-testid="${id}"], [data-testid="onboarding-page"], [data-testid="oauth-login-button"]`,
            ),
          ),
        TID_LOGIN_TRIGGER,
      ),
    { timeout: 60000 },
  );
}

describe("System credential storage", () => {
  it("migrates a legacy secret through the real Host and restores it across restart using the OS key store", async function () {
    this.timeout(120000);
    const paths = getE2EAppDataPaths();
    const file = paths.credentialsFile;
    const keychainLink = join(paths.homeDir, "Library", "Keychains");
    // The test HOME does not contain the macOS default keychain; only the system store location is linked, and app data stays in the isolated directory.
    // Only temporary entries named by this case's hashed directory name are created/cleaned, and the system default keychain settings are not modified.
    // The link is prepared by beforeSession before Main starts, and cannot be added after the first access fails.
    const entry = new AsyncEntry(
      "Forge Credential Encryption",
      createHash("sha256").update(file).digest("hex"),
      { linux: { store: "secret-service" } },
    );
    expect(await browser.electron.execute(() => Boolean(process.env.SPARK_CREDENTIAL_SECRET))).toBe(
      false,
    );
    try {
      await waitForShell();
      const existing = JSON.parse(await readFile(file, "utf8"));
      await writeFile(file, JSON.stringify({ ...existing, [KEY]: VALUE }));
      expect(await readThroughHost()).toBe(VALUE);
      const raw = JSON.parse(await readFile(file, "utf8"));
      expect(raw[KEY]).toMatch(/^enc:v2:os:/);
      expect(JSON.stringify(raw)).not.toContain(VALUE);
      // The new contract allows only Main to access the system store, and the runner no longer reads keys with a separate Node identity.
      for (let index = 0; index < 10; index++) expect(await readThroughHost()).toBe(VALUE);
      await reloadElectronSessionPreservingBrowserProfile(browser);
      await waitForShell();
      expect(await readThroughHost()).toBe(VALUE);
    } finally {
      await clearAppData();
      if (process.platform === "darwin") {
        // The native entry is created by Main; the SDK delete of the test runner would return an owner-edit error.
        // The system tool deletes exactly by this case's unique account, and does not read or export the key.
        await promisify(execFile)("/usr/bin/security", [
          "delete-generic-password",
          "-s",
          "Forge Credential Encryption",
          "-a",
          createHash("sha256").update(file).digest("hex"),
        ]).catch((error: { code?: number }) => {
          if (error.code !== 44) throw error;
        });
      } else {
        await entry.deleteCredential();
      }
      if (process.platform === "darwin") await rm(keychainLink, { force: true });
    }
  });
});
