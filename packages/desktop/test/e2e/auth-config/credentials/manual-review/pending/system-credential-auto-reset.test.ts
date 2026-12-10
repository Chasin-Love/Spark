import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { TID_LOGIN_TRIGGER } from "@spark/shared/test-ids";
import { reloadElectronSessionPreservingBrowserProfile } from "#e2e/helpers/e2e-electron-reload";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";

// Spec: docs/plans/2026-10-29-system-credential-storage.md, "Bound directory: automatic reset".
const KEY = "bot:e2e:auto-reset";
const OLD_VALUE = "E2E_AUTO_RESET_OLD_SYNTHETIC_VALUE";
const NEW_VALUE = "E2E_AUTO_RESET_NEW_SYNTHETIC_VALUE";
const SERVICE = "Forge Credential Encryption";
const SHELL_SELECTOR = `[data-testid="${TID_LOGIN_TRIGGER}"], [data-testid="onboarding-page"], [data-testid="oauth-login-button"]`;

type HostResult = { ok: true; value: string | null } | { ok: false; message: string };

// Call the credential service through the real Renderer → Host → credential bridge → Main; failures return as structured results, which makes them easy to assert.
async function callHost(method: "load" | "save", args: string[]): Promise<HostResult> {
  return browser.execute(
    async (selector, name, params) => {
      const element = document.querySelector(selector)!;
      let fiber = (element as any)[
        Object.keys(element).find((key) => key.startsWith("__reactFiber"))!
      ];
      while (fiber) {
        const context = fiber.memoizedProps?.value;
        const services = context?.credentialService ? context : fiber.memoizedProps?.services;
        if (services?.credentialService) {
          try {
            const value = await services.credentialService[name](...params);
            return { ok: true as const, value: value ?? null };
          } catch (error) {
            return { ok: false as const, message: String((error as Error)?.message ?? error) };
          }
        }
        fiber = fiber.return;
      }
      throw new Error("Credential service not found");
    },
    SHELL_SELECTOR,
    method,
    args,
  );
}

async function waitForShell() {
  await browser.waitUntil(
    async () =>
      browser.execute((selector) => Boolean(document.querySelector(selector)), SHELL_SELECTOR),
    { timeout: 60000 },
  );
}

async function resetBackups(file: string) {
  const prefix = `${basename(file)}.key-unavailable-`;
  return (await readdir(dirname(file))).filter((name) => name.startsWith(prefix));
}

describe("System credential storage automatic reset", () => {
  it("resets a store whose OS key entry was lost, then saves and restores a new login", async function () {
    // Deleting the system entry depends on the macOS security tool; native behavior on Windows/Linux is in the unverified items of the spec.
    if (process.platform !== "darwin") this.skip();
    this.timeout(180000);
    const paths = getE2EAppDataPaths();
    const file = paths.credentialsFile;
    const account = createHash("sha256").update(file).digest("hex");
    const keychainLink = join(paths.homeDir, "Library", "Keychains");
    const sourceFile = join(dirname(file), "credential-source");
    // The native entry is created by Main; the SDK delete of the test runner would return an owner-edit error.
    // The system tool deletes exactly by this case's unique account, and does not read or export the key.
    const deleteEntry = () =>
      promisify(execFile)("/usr/bin/security", [
        "delete-generic-password",
        "-s",
        SERVICE,
        "-a",
        account,
      ]).catch((error: { code?: number }) => {
        if (error.code !== 44) throw error;
      });
    // Real system store special case: do not inject a managed key, otherwise the source is always env and never reaches the system store.
    expect(await browser.electron.execute(() => Boolean(process.env.SPARK_CREDENTIAL_SECRET))).toBe(
      false,
    );
    try {
      await waitForShell();
      // 1. Create a credential store already bound to os: synthetic plaintext is migrated to OS ciphertext by Host delegating to Main.
      const existing = JSON.parse(await readFile(file, "utf8"));
      await writeFile(file, JSON.stringify({ ...existing, [KEY]: OLD_VALUE }));
      expect(await callHost("load", [KEY])).toEqual({ ok: true, value: OLD_VALUE });
      const bound = await readFile(file);
      expect(JSON.parse(bound.toString("utf8"))[KEY]).toMatch(/^enc:v2:os:/);
      expect(await readFile(sourceFile, "utf8")).toBe("os\n");

      // 2. The system entry is lost (such as resetting the login keychain), then cold start: Main loads the key and gets missing.
      await deleteEntry();
      await reloadElectronSessionPreservingBrowserProfile(browser);
      await waitForShell();

      // 3. The first credential read makes Main load the key and get missing: this request fails, and Main then resets automatically in the background.
      // The startup stage of the isolated environment does not read credentials (runtime logs have only inspectStore), so the case must trigger the first read.
      const first = await callHost("load", [KEY]);
      expect(first.ok).toBe(false);
      // After the reset: the backup keeps the old store byte for byte, an empty store is written, and the source binding is released.
      await browser.waitUntil(async () => (await resetBackups(file)).length === 1, {
        timeout: 30000,
        timeoutMsg: "automatic credential reset did not produce a backup",
      });
      const [backup] = await resetBackups(file);
      expect((await readFile(join(dirname(file), backup!))).equals(bound)).toBe(true);
      await browser.waitUntil(
        async () => JSON.stringify(JSON.parse(await readFile(file, "utf8"))) === "{}",
        { timeout: 30000, timeoutMsg: "credential store was not cleared after the reset" },
      );
      await expect(readFile(sourceFile, "utf8")).rejects.toHaveProperty("code", "ENOENT");

      // 4. It can be saved again without a restart: the system store is available, the system key is rebuilt and os is pinned again.
      expect(await callHost("load", [KEY])).toEqual({ ok: true, value: null });
      expect(await callHost("save", [KEY, NEW_VALUE])).toEqual({ ok: true, value: null });
      expect(JSON.parse(await readFile(file, "utf8"))[KEY]).toMatch(/^enc:v2:os:/);
      expect(await readFile(sourceFile, "utf8")).toBe("os\n");

      // 5. After a cold start the new value is read back, and the store is not emptied again.
      await reloadElectronSessionPreservingBrowserProfile(browser);
      await waitForShell();
      expect(await callHost("load", [KEY])).toEqual({ ok: true, value: NEW_VALUE });
      expect(await resetBackups(file)).toHaveLength(1);
    } finally {
      await clearAppData();
      await deleteEntry();
      await rm(keychainLink, { force: true });
    }
  });
});
