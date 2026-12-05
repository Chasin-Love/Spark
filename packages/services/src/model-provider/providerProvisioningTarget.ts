/* eslint-disable max-lines -- Provisioning target keeps transaction and rollback invariants together. */
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { atomicWritePrivateTextFile, withFileLock } from "@spark/shared/node";
import {
  type PersonalProviderConfigRepository,
  type ProviderConfigLayerUpdate,
} from "@spark/provider";
import { decodeProviderConfigFile, encodeProviderConfigFile } from "@spark/provider-node";
import {
  providerProvisioningEnvelopeSchema,
  OAUTH_SESSION_REVISION_KEY,
  providerProvisioningResultSchema,
  isProviderProvisioningAccountCredentialKey,
  type ProviderProvisioningEnvelope,
  type ProviderProvisioningResult,
  type ProviderProvisioningErrorCode,
} from "@spark/shared";
import type { LocalCredentialService } from "#src/credential/credentialService.js";
import type { ISettingService } from "../setting/setting.js";
import type { ProviderRuntime } from "./providerRuntime.js";
import type { AccountProviderService } from "@spark/provider";
import type { IProviderProvisioningTargetService } from "./providerProvisioning.js";
import {
  PROVIDER_PROVISIONING_OAUTH_CREDENTIAL_KEYS,
  PROVIDER_PROVISIONING_LEGACY_OAUTH_CREDENTIAL_KEYS,
  readProvisionablePersonalConfig,
} from "./providerProvisioningSource.js";

const PROVISIONING_SCHEMA_VERSION = 1 as const;

const OAUTH_CREDENTIAL_KEYS = new Set<string>(PROVIDER_PROVISIONING_OAUTH_CREDENTIAL_KEYS);

export interface ProviderProvisioningTargetOptions {
  readonly providerRuntime: ProviderRuntime;
  readonly personalRepository: PersonalProviderConfigRepository;
  readonly accountProviderSource: Pick<AccountProviderService, "refresh">;
  readonly credentialService: Pick<LocalCredentialService, "loadMany" | "updateMany">;
  readonly settingService: ISettingService;
  readonly personalConfigFilePath: string;
  readonly stateFilePath: string;
  readonly listProvisioningCredentialKeys?: () => Promise<readonly string[]>;
}

interface ProvisioningStateRecord {
  readonly syncId: string;
  readonly result: ProviderProvisioningResult;
}

interface ProvisioningStateFile {
  readonly schemaVersion: typeof PROVISIONING_SCHEMA_VERSION;
  readonly records: readonly ProvisioningStateRecord[];
}

/** The Provisioning target running inside the target Environment; writes the formal Store and rolls back on failure. */
export function createProviderProvisioningTarget(
  options: ProviderProvisioningTargetOptions,
): IProviderProvisioningTargetService {
  return {
    async apply(input: ProviderProvisioningEnvelope): Promise<ProviderProvisioningResult> {
      const envelope = providerProvisioningEnvelopeSchema.parse(input);
      return withFileLock(options.stateFilePath, async () => {
        const previousState = await readStateFile(options.stateFilePath);
        const previousResult = previousState?.records.find(
          (record) => record.syncId === envelope.syncId,
        );
        if (previousResult) {
          return {
            ...previousResult.result,
            status: "already-applied",
          } satisfies ProviderProvisioningResult;
        }

        validateCredentialEntries(envelope);
        // schema v1 accepts the old Source's account Key field, but the new Host no longer reads or applies it.
        // Old/manual Keys stay in the original Store, so an upgrade sync does not wrongly delete credentials shared with other clients.
        const oauthCredentials = envelope.credentials.filter(
          (entry) => entry.scope === "oauth-session",
        );
        await options.providerRuntime.start();
        const before = await captureBeforeState(envelope, options);
        const personalUpdate = parsePersonalConfig(envelope);
        const applied: AppliedProvisioningState = {
          settings: false,
          settingsExpected: envelope.accountSettings,
          settingsVersion: Math.max(
            Date.now(),
            (before.settings.providerFamilyDomainUpdatedAt ?? 0) + 1,
          ),
          credentials: null,
          personalConfig: false,
          personalConfigExpected: personalUpdate,
        };

        let errorCode: ProviderProvisioningErrorCode = "target-write-failed";
        try {
          // Register first, then write: even if the underlying atomic write throws only after the replacement completes, it must enter the rollback set.
          applied.settings = true;
          await options.settingService.update(
            {
              providerFamilyDomainUpdatedAt: applied.settingsVersion,
              providerFamilyDomain: envelope.accountSettings.providerFamilyDomain ?? undefined,
              providerFamilyConnectionSelections:
                envelope.accountSettings.providerFamilyConnectionSelections,
            },
            {
              // Reason: Host sync also races with local connection selection; the commit must compare the captured full snapshot and version.
              providerFamilyDomain: before.settings.providerFamilyDomain,
              providerFamilyConnectionSelections:
                before.settings.providerFamilyConnectionSelections,
              providerFamilyDomainUpdatedAt: before.settings.providerFamilyDomainUpdatedAt ?? 0,
            },
          );

          const incomingCredentials = new Map(
            oauthCredentials.map((credential) => [credential.key, credential.value]),
          );
          const credentials = Object.fromEntries(
            Object.keys(before.credentials).map((key) => [
              key,
              incomingCredentials.get(key) ?? null,
            ]),
          );
          // The revision belongs to the target process's session commit and must not replay the Source's old generation to create A->B->A.
          // The same syncId already returned earlier with zero writes; every real apply generates a new target generation.
          credentials[OAUTH_SESSION_REVISION_KEY] = randomUUID();
          applied.credentials = credentials;
          if (
            !(await options.credentialService.updateMany(credentials, {
              expected: before.credentials,
            }))
          ) {
            throw new Error("The OAuth session was changed by another operation during the sync");
          }

          applied.personalConfig = true;
          await options.personalRepository.update((current) => {
            // Personal may have been edited while other domains were being written; the check and replace must happen inside the same file lock.
            if (!samePersonalConfig(current, before.personal)) {
              throw new Error("The Personal Provider Config was changed by another operation during the sync");
            }
            return personalUpdate;
          });

          errorCode = "target-refresh-failed";
          await options.accountProviderSource.refresh("provider-provisioning");
          const snapshot =
            await options.providerRuntime.registryService.refresh("provider-provisioning");
          // An invalid default is only a new-session preference; treating it as a hard sync condition would let a normal SSH be blocked by an old model/tier.
          // Keep the preference as is, to be resolved by the Host's existing recommendation logic; real write/refresh failures still roll back transactionally.

          const result = {
            syncId: envelope.syncId,
            status: "applied" as const,
            personalProviderCount: personalUpdate.providers.keys().length,
            credentialCount: oauthCredentials.length,
            configRevision: snapshot.sourceRevisions.config,
            rolledBack: false,
          } satisfies ProviderProvisioningResult;
          errorCode = "target-commit-failed";
          await writeStateFile(options.stateFilePath, appendStateRecord(previousState, result));
          return result;
        } catch (error) {
          // Before rollback, do a CAS-style check per domain; if another write happened in the meantime, better to report
          // rollback_failed than to overwrite or delete the user's new config with a stale snapshot.
          const rollbackError = await rollback(before, applied, options);
          if (rollbackError) {
            return {
              syncId: envelope.syncId,
              status: "rollback_failed",
              personalProviderCount: before.personal.providers.keys().length,
              credentialCount: oauthCredentials.length,
              errorMessage: `${formatError(error)}; rollback failed: ${formatError(rollbackError)}`,
              errorCode,
              rolledBack: false,
            } satisfies ProviderProvisioningResult;
          }
          return {
            syncId: envelope.syncId,
            status: "failed",
            personalProviderCount: before.personal.providers.keys().length,
            credentialCount: oauthCredentials.length,
            errorMessage: formatError(error),
            errorCode,
            rolledBack: true,
          } satisfies ProviderProvisioningResult;
        }
      });
    },
  };
}

interface BeforeState {
  readonly personal: ProviderConfigLayerUpdate;
  readonly settings: Awaited<ReturnType<ISettingService["get"]>>;
  readonly credentials: Readonly<Record<string, string | null>>;
}

interface AppliedProvisioningState {
  settings: boolean;
  settingsExpected: ProviderProvisioningEnvelope["accountSettings"];
  settingsVersion: number;
  credentials: Readonly<Record<string, string | null>> | null;
  personalConfig: boolean;
  personalConfigExpected: ProviderConfigLayerUpdate;
}

function parsePersonalConfig(envelope: ProviderProvisioningEnvelope): ProviderConfigLayerUpdate {
  // The envelope and the local save reuse the formal Personal codec, without building a separate field list or mode checks on the receiving end.
  return decodeProviderConfigFile({ schemaVersion: 1, config: envelope.personalConfig });
}

async function captureBeforeState(
  envelope: ProviderProvisioningEnvelope,
  options: ProviderProvisioningTargetOptions,
): Promise<BeforeState> {
  const [personal, settings] = await Promise.all([
    readProvisionablePersonalConfig(options.personalRepository, options.personalConfigFilePath),
    options.settingService.get(),
  ]);
  const credentialKeys = new Set<string>([
    ...OAUTH_CREDENTIAL_KEYS,
    ...((await options.listProvisioningCredentialKeys?.()) ?? []),
    ...envelope.credentials.map((entry) => entry.key),
  ]);
  const credentials = await options.credentialService.loadMany(
    [...credentialKeys].filter((key) => OAUTH_CREDENTIAL_KEYS.has(key)),
  );
  return {
    personal,
    settings,
    credentials,
  };
}

async function rollback(
  before: BeforeState,
  applied: AppliedProvisioningState,
  options: ProviderProvisioningTargetOptions,
): Promise<Error | undefined> {
  const errors: unknown[] = [];
  if (applied.personalConfig) {
    try {
      await options.personalRepository.update((current) => {
        if (samePersonalConfig(current, before.personal)) return current;
        if (!samePersonalConfig(current, applied.personalConfigExpected)) {
          throw new Error("The Personal Provider Config was changed by another operation during the sync, rollback skipped");
        }
        // The default selection shares one CAS with Provider/Model; they must not be rolled back separately, creating a mixed state or overwriting a new selection.
        return before.personal;
      });
    } catch (error) {
      errors.push(error);
    }
  }
  if (applied.credentials) {
    try {
      const current = await options.credentialService.loadMany(Object.keys(before.credentials));
      if (!sameCredentials(current, before.credentials)) {
        // Compare and rollback writes are completed inside the same credential lock; on concurrent login the whole group is kept, not splicing two generations of session key by key.
        if (
          !(await options.credentialService.updateMany(
            { ...before.credentials, [OAUTH_SESSION_REVISION_KEY]: randomUUID() },
            { expected: applied.credentials },
          ))
        ) {
          throw new Error("The OAuth session was changed by another operation during the sync, rolling back the whole group skipped");
        }
      }
    } catch (error) {
      errors.push(error);
    }
  }
  if (applied.settings) {
    try {
      const current = await options.settingService.get();
      const previousSettings = toProvisioningAccountSettings(before.settings);
      if (sameAccountSettings(current, previousSettings)) {
        // The write failure happened before persisting, so the target is already in its pre-rollback state.
      } else if (
        !sameAccountSettings(current, applied.settingsExpected) ||
        (current.providerFamilyDomainUpdatedAt ?? 0) !== applied.settingsVersion
      ) {
        errors.push(new Error("Account Settings were changed by another operation during the sync, rollback skipped"));
      } else {
        await options.settingService.update(
          {
            providerFamilyDomain: before.settings.providerFamilyDomain,
            providerFamilyConnectionSelections: before.settings.providerFamilyConnectionSelections,
          },
          {
            // Reason: a race remains between the ownership check and the write; rollback must also compare this commit's version inside the lock.
            providerFamilyDomain: current.providerFamilyDomain,
            providerFamilyConnectionSelections: current.providerFamilyConnectionSelections,
            providerFamilyDomainUpdatedAt: applied.settingsVersion,
          },
        );
      }
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) {
    return new Error(errors.map(formatError).join("; "));
  }
  try {
    await options.accountProviderSource.refresh("provider-provisioning-rollback");
    await options.providerRuntime.registryService.refresh("provider-provisioning-rollback");
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  return undefined;
}

function samePersonalConfig(
  left: ProviderConfigLayerUpdate,
  right: ProviderConfigLayerUpdate,
): boolean {
  return (
    JSON.stringify(encodeProviderConfigFile(left)) ===
    JSON.stringify(encodeProviderConfigFile(right))
  );
}

function toProvisioningAccountSettings(
  settings: Awaited<ReturnType<ISettingService["get"]>>,
): ProviderProvisioningEnvelope["accountSettings"] {
  return {
    providerFamilyDomain: settings.providerFamilyDomain ?? null,
    providerFamilyConnectionSelections: settings.providerFamilyConnectionSelections ?? {},
  };
}

function sameAccountSettings(
  current: Awaited<ReturnType<ISettingService["get"]>>,
  expected: ProviderProvisioningEnvelope["accountSettings"],
): boolean {
  return JSON.stringify(toProvisioningAccountSettings(current)) === JSON.stringify(expected);
}

function sameCredentials(
  left: Readonly<Record<string, string | null>>,
  right: Readonly<Record<string, string | null>>,
): boolean {
  return Object.keys(right).every((key) => left[key] === right[key]);
}

function validateCredentialEntries(envelope: ProviderProvisioningEnvelope): void {
  const seen = new Set<string>();
  const oauthKeys =
    envelope.schemaVersion === 3
      ? OAUTH_CREDENTIAL_KEYS
      : new Set<string>(PROVIDER_PROVISIONING_LEGACY_OAUTH_CREDENTIAL_KEYS);
  for (const entry of envelope.credentials) {
    if (seen.has(entry.key)) throw new Error(`Duplicate Provisioning Credential key: ${entry.key}`);
    seen.add(entry.key);
    const allowed =
      (entry.scope === "oauth-session" && oauthKeys.has(entry.key)) ||
      (entry.scope === "account-provider" && isProviderProvisioningAccountCredentialKey(entry.key));
    if (!allowed) throw new Error(`Credential key not allowed to sync: ${entry.key}`);
  }
}

async function readStateFile(filePath: string): Promise<ProvisioningStateFile | null> {
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>;
    if (parsed.schemaVersion !== PROVISIONING_SCHEMA_VERSION) {
      return null;
    }
    const rawRecords = Array.isArray(parsed.records)
      ? parsed.records
      : parsed.syncId && parsed.result
        ? [{ syncId: parsed.syncId, result: parsed.result }]
        : [];
    const records = rawRecords.flatMap((record) => {
      if (typeof record !== "object" || record === null) return [];
      const candidate = record as Record<string, unknown>;
      if (typeof candidate.syncId !== "string" || !candidate.syncId.trim()) return [];
      const result = providerProvisioningResultSchema.safeParse(candidate.result);
      return result.success ? [{ syncId: candidate.syncId, result: result.data }] : [];
    });
    return { schemaVersion: PROVISIONING_SCHEMA_VERSION, records };
  } catch (error) {
    if (isFileNotFound(error)) return null;
    return null;
  }
}

function appendStateRecord(
  previousState: ProvisioningStateFile | null,
  result: ProviderProvisioningResult,
): ProvisioningStateFile {
  const records = [
    ...(previousState?.records ?? []).filter((record) => record.syncId !== result.syncId),
    { syncId: result.syncId, result },
  ];
  return {
    schemaVersion: PROVISIONING_SCHEMA_VERSION,
    records,
  };
}

function writeStateFile(filePath: string, state: ProvisioningStateFile): Promise<void> {
  return atomicWritePrivateTextFile(filePath, `${JSON.stringify(state, null, 2)}\n`);
}

function isFileNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
