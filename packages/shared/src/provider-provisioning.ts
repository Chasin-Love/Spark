import { z } from "zod";
import { modelSelectionSchema } from "./model-selection.js";
import { providerFamilyConnectionSelectionSettingsSchema } from "./provider-family-connection-selection.js";

const nonEmptyString = z.string().trim().min(1);

export const providerProvisioningTriggerSchema = z.enum([
  "environment-online",
  "personal-config",
  "configured-default",
  "account-settings",
  "credential",
  // A retry triggered by the user after the most recent failure in the data sync page 'Model providers' category; issued only by the Main coordinator.
  "user-retry",
]);
export type ProviderProvisioningTrigger = z.infer<typeof providerProvisioningTriggerSchema>;

/** The credential categories allowed to be transferred across Environments in Provisioning. */
export const providerProvisioningCredentialScopeSchema = z.enum([
  "oauth-session",
  "account-provider",
]);

export type ProviderProvisioningCredentialScope = z.infer<
  typeof providerProvisioningCredentialScopeSchema
>;

/** Used only to validate old schema v1 envelopes; a new Source does not export these historical Keys, and a new Target does not apply them. */
export function isProviderProvisioningAccountCredentialKey(key: string): boolean {
  const normalized = key.trim();
  return normalized === key && /^account-provider:.+:api-key$/.test(normalized);
}

/** The Envelope of Personal Config; the specific fields are validated again by @spark/provider in the target Environment. */
export const providerProvisioningPersonalConfigSchema = z
  .object({
    providerConfigRules: z.object({ providerRules: z.array(z.unknown()) }).strict(),
    modelConfigRules: z
      .object({
        providerModelRules: z.array(z.unknown()),
        manualProviderModelRules: z.array(z.unknown()),
      })
      .strict(),
    providerOrder: z.array(nonEmptyString).optional(),
    defaultModelSelection: modelSelectionSchema.optional(),
  })
  .strict();

export type ProviderProvisioningPersonalConfig = z.infer<
  typeof providerProvisioningPersonalConfigSchema
>;

export const providerProvisioningAccountSettingsSchema = z
  .object({
    providerFamilyDomain: z.enum(["zai", "bigmodel"]).nullable(),
    providerFamilyConnectionSelections: providerFamilyConnectionSelectionSettingsSchema,
  })
  .strict();

export type ProviderProvisioningAccountSettings = z.infer<
  typeof providerProvisioningAccountSettingsSchema
>;

export const providerProvisioningCredentialEntrySchema = z
  .object({
    scope: providerProvisioningCredentialScopeSchema,
    key: nonEmptyString,
    value: z.string(),
  })
  .strict();

export type ProviderProvisioningCredentialEntry = z.infer<
  typeof providerProvisioningCredentialEntrySchema
>;

export const providerProvisioningEnvelopeSchema = z
  .object({
    // v3 carries the domestic / associated sessions as a whole group; an old Target must reject an unknown version before any write.
    schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    syncId: nonEmptyString,
    personalConfig: providerProvisioningPersonalConfigSchema,
    accountSettings: providerProvisioningAccountSettingsSchema,
    credentials: z.array(providerProvisioningCredentialEntrySchema).max(256),
  })
  .strict()
  .refine(
    (value) =>
      value.schemaVersion === 1 ||
      value.credentials.every((entry) => entry.scope === "oauth-session"),
    { message: "Provisioning v2/v3 only accepts OAuth credentials", path: ["credentials"] },
  );

export type ProviderProvisioningEnvelope = z.infer<typeof providerProvisioningEnvelopeSchema>;

/** Across processes only a fixed stage code is passed through, and remote free text must not be used as publicly exposable diagnostic information. */
export const providerProvisioningErrorCodeSchema = z.enum([
  "source-read-failed",
  "target-call-failed",
  "target-write-failed",
  "target-refresh-failed",
  "target-commit-failed",
  "target-apply-failed",
  "capability-unavailable",
  "session-unavailable",
  "host-execution-failed",
]);
export type ProviderProvisioningErrorCode = z.infer<typeof providerProvisioningErrorCodeSchema>;

/** The trigger source by which the Host notifies Main after saving a local Source; the first-online and the user retry are produced only by the Main coordinator itself. */
export type ProviderProvisioningSourceTrigger = Exclude<
  ProviderProvisioningTrigger,
  "environment-online" | "user-retry"
>;

/**
 * The most recent execution result that the Main coordinator keeps in memory per lane (Environment key), queried by sourceServerId.
 * It flows only between the local Main -> Host -> Renderer, is not persisted, and does not enter the remote workspace RPC contract or the phone allowlist.
 * - `none`: the device has no registered lane (this machine has not opened a project on that device), so nothing is sent down and no retry is possible.
 * - `present`: a lane exists; `running` is whether a drain is currently executing; `lastResult` contains only the time, the result and a fixed stage code, and no Secret.
 */
export const providerProvisioningLaneStatusSchema = z.discriminatedUnion("lane", [
  z.object({ lane: z.literal("none") }).strict(),
  z
    .object({
      lane: z.literal("present"),
      running: z.boolean(),
      lastResult: z
        .object({
          at: z.number().int().nonnegative(),
          outcome: z.enum(["success", "failed"]),
          errorCode: providerProvisioningErrorCodeSchema.optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
]);
export type ProviderProvisioningLaneStatus = z.infer<typeof providerProvisioningLaneStatusSchema>;

export const providerProvisioningResultSchema = z
  .object({
    syncId: nonEmptyString,
    status: z.enum(["applied", "already-applied", "unsupported", "failed", "rollback_failed"]),
    personalProviderCount: z.number().int().nonnegative(),
    credentialCount: z.number().int().nonnegative(),
    configRevision: nonEmptyString.optional(),
    errorMessage: z.string().optional(),
    errorCode: providerProvisioningErrorCodeSchema.optional(),
    rolledBack: z.boolean(),
  })
  .strict();

export type ProviderProvisioningResult = z.infer<typeof providerProvisioningResultSchema>;
