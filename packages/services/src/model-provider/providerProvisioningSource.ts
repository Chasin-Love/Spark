import { createSystemCredentialCipher } from "@spark/shared/credential-security";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  providerProvisioningEnvelopeSchema,
  OAUTH_LINKED_BIGMODEL_KEY,
  OAUTH_SESSION_REVISION_KEY,
  type ProviderProvisioningCredentialEntry,
  type ProviderProvisioningEnvelope,
} from "@spark/shared";
import type {
  PersonalProviderConfigRepository,
  ProviderConfigLayerSnapshot,
} from "@spark/provider";
import { decodeProviderConfigFile, encodeProviderConfigFile } from "@spark/provider-node";
import { type CredentialCipherProvider } from "../credential/providers/credentialCipherProvider.js";
import type { ISettingService } from "../setting/setting.js";

export const PROVIDER_PROVISIONING_LEGACY_OAUTH_CREDENTIAL_KEYS = [
  "oauth:active_provider",
  "oauth:zai:access_token",
  "oauth:zai:refresh_token",
  "oauth:zai:user_info",
  "oauth:bigmodel:access_token",
  "oauth:bigmodel:refresh_token",
  "oauth:bigmodel:user_info",
  "zcodejwttoken",
] as const;

/** The v3 OAuth session group; the old envelope is not allowed to declare newly added fields. */
export const PROVIDER_PROVISIONING_OAUTH_CREDENTIAL_KEYS = [
  ...PROVIDER_PROVISIONING_LEGACY_OAUTH_CREDENTIAL_KEYS,
  // The renamed JWT credential key; the pre-rename `zcodejwttoken` stays in the legacy list above.
  "sparkjwttoken",
  OAUTH_SESSION_REVISION_KEY,
  OAUTH_LINKED_BIGMODEL_KEY,
  "oauth:zai_cn:access_token",
  "oauth:zai_cn:refresh_token",
  "oauth:zai_cn:user_info",
] as const;

export interface ProviderProvisioningSource {
  read(syncId: string): Promise<ProviderProvisioningEnvelope>;
}

export interface ProviderProvisioningSourceOptions {
  readonly personalRepository: PersonalProviderConfigRepository;
  readonly settingService: ISettingService;
  readonly credentialFilePath: string;
  readonly personalConfigFilePath: string;
  readonly cipherProvider?: CredentialCipherProvider;
}

/** Read Provision-able facts from the Local Environment; never reads or exports a full Registry Snapshot. */
export function createProviderProvisioningSource(
  options: ProviderProvisioningSourceOptions,
): ProviderProvisioningSource {
  // The sync source reads the snapshot repeatedly; reuse the cipher so every sync does not re-request system credential access.
  const cipher =
    options.cipherProvider ??
    createSystemCredentialCipher({ filePath: options.credentialFilePath });
  return {
    async read(syncId: string): Promise<ProviderProvisioningEnvelope> {
      const [personal, settings, credentials] = await Promise.all([
        readProvisionablePersonalConfig(options.personalRepository, options.personalConfigFilePath),
        options.settingService.get(),
        readProvisioningCredentials(options.credentialFilePath, cipher),
      ]);
      // Defaults and rules come from the same lock-held read; values from two reads must not be stitched into a config version that never existed.
      const personalConfig = encodeProviderConfigFile(personal).config;
      const accountSettings = {
        providerFamilyDomain: settings.providerFamilyDomain ?? null,
        providerFamilyConnectionSelections: settings.providerFamilyConnectionSelections ?? {},
      };
      return providerProvisioningEnvelopeSchema.parse({
        schemaVersion: 3,
        syncId,
        personalConfig,
        accountSettings,
        credentials,
      });
    },
  };
}

/** A distribution read must not treat the in-memory degradation of a bad file as authoritative; Source and Target use the same complete-read constraint. */
export async function readProvisionablePersonalConfig(
  repository: PersonalProviderConfigRepository,
  filePath: string,
): Promise<ProviderConfigLayerSnapshot> {
  const personal = await repository.read();
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isFileNotFound(error)) {
      const rules = personal.models.toPersonalJSON();
      // No Personal file on the first run is a legitimate empty config; once there is content, the file vanishing must not keep exporting the old snapshot.
      if (
        personal.providers.keys().length === 0 &&
        rules.providerModelRules.length === 0 &&
        rules.manualProviderModelRules.length === 0 &&
        !personal.providerOrder?.length &&
        personal.defaultModelSelection === undefined
      )
        return personal;
    }
    throw new Error(`The local Personal Provider Config cannot be synced: ${filePath}`, { cause: error });
  }
  try {
    const decoded = decodeProviderConfigFile(JSON.parse(raw) as unknown);
    const actualRevision = createHash("sha256")
      .update(JSON.stringify(encodeProviderConfigFile(decoded)))
      .digest("hex");
    if (actualRevision !== personal.revision) {
      throw new Error("The Personal Provider Config changed while it was being read");
    }
    return personal;
  } catch (error) {
    throw new Error(`The local Personal Provider Config cannot be synced: ${filePath}`, { cause: error });
  }
}

async function readProvisioningCredentials(
  credentialFilePath: string,
  cipher: CredentialCipherProvider,
): Promise<ProviderProvisioningCredentialEntry[]> {
  let raw: string;
  try {
    raw = await readFile(credentialFilePath, "utf8");
  } catch (error) {
    if (isFileNotFound(error)) return [];
    throw error;
  }
  const parsed = JSON.parse(raw) as unknown;
  if (!isRecord(parsed)) {
    throw new Error("The Credential Store must be a JSON object");
  }
  const allowedKeys = new Set<string>(PROVIDER_PROVISIONING_OAUTH_CREDENTIAL_KEYS);
  const entries: ProviderProvisioningCredentialEntry[] = [];
  // The Credential Store may also contain historical records that do not belong to the Provisioning allowlist;
  // those records are not facts of this sync, and their corrupted values must not block syncing legitimate account credentials.
  // Entries inside the allowlist still keep the string and decryption checks, avoiding transmitting unknown content as a Secret.
  for (const [key, encrypted] of Object.entries(parsed)) {
    // OAuth token exchange no longer depends on the old account Key; its corrupt ciphertext also must not block remote login-state sync.
    if (!allowedKeys.has(key)) continue;
    if (typeof encrypted !== "string") {
      throw new Error(`Credential allowlist value must be a string: ${key}`);
    }
    const value = await cipher.decrypt(encrypted);
    if (!value.trim()) continue;
    entries.push({ scope: "oauth-session", key, value });
  }
  return entries;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

function isFileNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

/** Enumerate only the physical keys of the Provisioning allowlist, for the target side to implement replace-allowlist delete semantics. */
export async function listProviderProvisioningCredentialKeys(
  credentialFilePath: string,
): Promise<readonly string[]> {
  let raw: string;
  try {
    raw = await readFile(credentialFilePath, "utf8");
  } catch (error) {
    if (isFileNotFound(error)) return [];
    throw error;
  }
  const parsed = JSON.parse(raw) as unknown;
  if (!isRecord(parsed)) throw new Error("The Credential Store must be a JSON object");
  const oauthKeys = new Set<string>(PROVIDER_PROVISIONING_OAUTH_CREDENTIAL_KEYS);
  return Object.keys(parsed).filter((key) => oauthKeys.has(key));
}
