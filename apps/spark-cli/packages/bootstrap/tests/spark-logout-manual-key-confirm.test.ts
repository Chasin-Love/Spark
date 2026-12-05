// Spark item 29: logout must ask before removing API keys the user typed in himself.
// Warn, never block: --yes (assumeYes) skips the question; a caller without a
// confirm callback keeps the old library behavior.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  SHARED_ZCODE_CREDENTIAL_KEYS,
  createSharedSparkCredentialStore,
} from "@spark/adapters/auth";
import { BUILTIN_MODEL_PROVIDER_IDS } from "@spark/shared";
import {
  standaloneAccountAuthSourceCredentialKey,
  standaloneAccountIdentityCredentialKey,
  standaloneAccountProviderCredentialKey,
} from "../src/app/standalone-account-provider-runtime.js";
import { logoutSparkCli } from "../src/auth-login.js";

const TEST_ENV = {
  SPARK_CREDENTIAL_SECRET: "bootstrap-test-secret",
  SPARK_BUILTIN_PROVIDER_CONFIG_FILE: fileURLToPath(
    new URL("../../../../../config/provider/zcode-builtin.json", import.meta.url),
  ),
};

async function seedManualKeyStore() {
  const dir = await mkdtemp(join(tmpdir(), "spark-logout-confirm-"));
  const credentialStore = createSharedSparkCredentialStore({ baseDir: dir, env: TEST_ENV });
  const providerId = BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan;
  const apiKeyKey = standaloneAccountProviderCredentialKey({
    providerId,
    accountIdentity: "u_1",
  });
  await credentialStore.saveZaiLoginCredentials({
    accessToken: "tok",
    jwtToken: "jwt",
    user: { user_id: "u_1" },
  });
  await credentialStore.saveMany({
    [standaloneAccountIdentityCredentialKey(providerId)]: "u_1",
    [standaloneAccountAuthSourceCredentialKey(providerId)]: "manual",
    [apiKeyKey]: "hand-typed-key",
  });
  return { dir, credentialStore, providerId, apiKeyKey };
}

describe("Spark logout confirm wall for manually entered API keys", () => {
  it("asks before removing manual API keys and removes nothing when declined", async () => {
    const { dir, credentialStore, apiKeyKey } = await seedManualKeyStore();
    try {
      const confirm = vi.fn(async () => false);
      const result = await logoutSparkCli({
        credentialStore,
        env: TEST_ENV,
        confirmManualKeyRemoval: confirm,
      });
      expect(confirm).toHaveBeenCalledWith(1);
      expect(result.cancelled).toBe(true);
      expect(result.manualApiKeyCount).toBe(1);
      expect(await credentialStore.load(apiKeyKey)).toBe("hand-typed-key");
      expect(await credentialStore.load(SHARED_ZCODE_CREDENTIAL_KEYS.zaiAccessToken)).toBe("tok");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("removes manual keys only after confirmation", async () => {
    const { dir, credentialStore, apiKeyKey } = await seedManualKeyStore();
    try {
      const confirm = vi.fn(async () => true);
      const result = await logoutSparkCli({
        credentialStore,
        env: TEST_ENV,
        confirmManualKeyRemoval: confirm,
      });
      expect(confirm).toHaveBeenCalledWith(1);
      expect(result.cancelled).toBeFalsy();
      expect(result.manualApiKeyCount).toBe(1);
      expect(await credentialStore.load(apiKeyKey)).toBeNull();
      expect(await credentialStore.load(SHARED_ZCODE_CREDENTIAL_KEYS.zaiAccessToken)).toBeNull();
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("assumeYes (--yes) skips the question", async () => {
    const { dir, credentialStore, apiKeyKey } = await seedManualKeyStore();
    try {
      const confirm = vi.fn(async () => {
        throw new Error("must not be called when --yes is given");
      });
      const result = await logoutSparkCli({
        credentialStore,
        env: TEST_ENV,
        assumeYes: true,
        confirmManualKeyRemoval: confirm,
      });
      expect(confirm).not.toHaveBeenCalled();
      expect(result.cancelled).toBeFalsy();
      expect(await credentialStore.load(apiKeyKey)).toBeNull();
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
