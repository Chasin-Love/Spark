import { z } from "zod";

// Permission tiers and protocol versions (docs/plugins/extension-host.md sections 7.3, 17.3, 17.6 and 17.7).
// A tier is a permission the plugin declares in the manifest and the user grants; each row of the capability table states the tier it needs (none means no authorization needed).
// Per-plugin authorization is for attribution and misuse prevention, not a security boundary: all extensions are in the same process (section 7.3).

/**
 * Tiers that need user authorization. Session tiers form a chain: fullAccess includes write, and write includes read;
 * notifications (section 18.1 H8) and the session tiers do not cover each other.
 * sessions.fullAccess (section 17.12, P3e): the plugin asks to switch sessions in its project to full access (yolo), and the authorization dialog gives it a separate line.
 */
export const EXTENSION_GRANTS = [
  "sessions.read",
  "sessions.write",
  "sessions.fullAccess",
  "notifications",
] as const;
export const extensionGrantSchema = z.enum(EXTENSION_GRANTS);
export type ExtensionGrant = z.infer<typeof extensionGrantSchema>;

/** The session tier chain, low to high (section 17.12): a higher tier includes the lower. */
const SESSION_GRANT_CHAIN: readonly ExtensionGrant[] = [
  "sessions.read",
  "sessions.write",
  "sessions.fullAccess",
];

/** Session tiers: enable confirmation looks only at these (section 17.7). */
export function isSessionGrant(grant: ExtensionGrant): boolean {
  return SESSION_GRANT_CHAIN.includes(grant);
}

/**
 * The version of the meaning of session tiers (section 17.12, "existing grants must be reconfirmed"). When the consentRevision recorded in grants.json is lower than this,
 * a plugin whose declared tiers cover sessions.write goes back to pending authorization. 1 = before P3e (old records without this field); 2 = sessions.write
 * can also answer approvals and questions and switch permission mode (user decision 2026-11-06: reconfirm). Add one whenever the meaning of session tiers widens again.
 */
export const EXTENSION_SESSION_CONSENT_REVISION = 2;

/**
 * Whether a record was consented to before session tiers widened determines whether to reconfirm. Only declarations covering sessions.write are looked at:
 * the meaning of sessions.read and notifications did not change, so the user is not disturbed. A missing consentRevision is treated as 1.
 */
export function needsSessionReconsent(
  declared: readonly ExtensionGrant[],
  consentRevision: number | undefined,
): boolean {
  return (
    grantsCover(declared, "sessions.write") &&
    (consentRevision ?? 1) < EXTENSION_SESSION_CONSENT_REVISION
  );
}

/** The tier needed by one row of the capability table. */
export type CapabilityGrant = "none" | ExtensionGrant;

/** Whether held covers needed: the same, or on the session tier chain held is not lower than needed (fullAccess includes write includes read). */
export function grantCovers(held: ExtensionGrant, needed: ExtensionGrant): boolean {
  if (held === needed) return true;
  const heldRank = SESSION_GRANT_CHAIN.indexOf(held);
  const neededRank = SESSION_GRANT_CHAIN.indexOf(needed);
  return heldRank >= 0 && neededRank >= 0 && heldRank > neededRank;
}

/** Whether a set of tiers covers needed; none is always covered. */
export function grantsCover(held: readonly ExtensionGrant[], needed: CapabilityGrant): boolean {
  return needed === "none" || held.some((grant) => grantCovers(grant, needed));
}

/** Whether every tier is covered by held (used to judge whether the permissions declared after a plugin update have increased). */
export function grantsCoverAll(
  held: readonly ExtensionGrant[],
  needed: readonly ExtensionGrant[],
): boolean {
  return needed.every((grant) => grantsCover(held, grant));
}

/** Dedupes and removes covered tiers, returning the minimal set in the order of EXTENSION_GRANTS: ["sessions.read","sessions.write"] -> ["sessions.write"]. */
export function normalizeGrants(grants: readonly ExtensionGrant[]): ExtensionGrant[] {
  const unique = [...new Set(grants)];
  return EXTENSION_GRANTS.filter(
    (grant) =>
      unique.includes(grant) &&
      !unique.some((other) => other !== grant && grantCovers(other, grant)),
  );
}

/**
 * The stable protocol version a plugin can depend on (section 17.6). sessions is the session projection (list rows and the body of readSession), and rows is
 * Full rows (following the v4 protocol). Only adding fields does not bump the version; removing a field or changing its meaning does. When the version declared in the manifest does not match,
 * the corresponding capability reports incompatible; when none is declared, the current version is used.
 */
export const EXTENSION_PROTOCOL_VERSIONS = { sessions: 1, rows: 4 } as const;
export type ExtensionProtocolName = keyof typeof EXTENSION_PROTOCOL_VERSIONS;
export const SESSIONS_PROJECTION_VERSION = EXTENSION_PROTOCOL_VERSIONS.sessions;

/** The manifest `extension.protocols`: which version the plugin reads these projections by. */
export const extensionProtocolsSchema = z.strictObject({
  sessions: z.number().int().positive().optional(),
  rows: z.number().int().positive().optional(),
});
export type ExtensionProtocols = z.infer<typeof extensionProtocolsSchema>;

/** Whether the declared protocol version matches the host; no declaration is treated as a match. */
export function isProtocolCompatible(
  declared: ExtensionProtocols,
  name: ExtensionProtocolName,
): boolean {
  const version = declared[name];
  return version === undefined || version === EXTENSION_PROTOCOL_VERSIONS[name];
}

// Inputs of the authorization state, audit entries and authorization facade (sections 17.7 and 17.8)

/**
 * The authorization state of a plugin (owner: the extensions-service of the Window Host, recorded in grants.json).
 * - granted: all tiers declared in the manifest are granted, and a call can use the tiers in `granted`.
 * - needs-consent: the manifest declared tiers but they are not granted yet, or the declaration grew after a plugin update; session capabilities report not-granted.
 * - inactive: there is an authorization record but the plugin is not in the current static table (disabled). Disabling does not delete the record.
 */
export const extensionGrantStatusSchema = z.enum(["granted", "needs-consent", "inactive"]);
export type ExtensionGrantStatus = z.infer<typeof extensionGrantStatusSchema>;

export const extensionGrantStateSchema = z.strictObject({
  pluginId: z.string().min(1),
  /** The plugin display name (from the static table or the latest one in the record). */
  name: z.string().min(1),
  /** The tiers declared in the manifest (with covered ones removed); empty when inactive. */
  declared: z.array(extensionGrantSchema),
  /** The tiers currently in effect; empty for needs-consent and inactive. */
  granted: z.array(extensionGrantSchema),
  /** The tiers already granted in the record (given when inactive, for the authorization UI to display and revoke). */
  recorded: z.array(extensionGrantSchema),
  status: extensionGrantStatusSchema,
  consentedVersion: z.string().optional(),
  /** The time the user confirmed the authorization (milliseconds). */
  consentedAt: z.number().int().nonnegative().optional(),
  /** The details page "System notifications" switch (section 18.1 H8, on by default); appears only when the notifications tier is in effect. */
  notificationsEnabled: z.boolean().optional(),
});
export type ExtensionGrantState = z.infer<typeof extensionGrantStateSchema>;

/** The whole authorization state: rev increases monotonically within one Window Host, and the receiver replaces the whole state. */
export const extensionGrantsSnapshotSchema = z.strictObject({
  rev: z.number().int().nonnegative(),
  plugins: z.array(extensionGrantStateSchema),
});
export type ExtensionGrantsSnapshot = z.infer<typeof extensionGrantsSnapshotSchema>;

export const grantExtensionInputSchema = z.strictObject({
  pluginId: z.string().min(1),
  /** The tiers shown in the authorization dialog. They must equal the tiers currently declared in the manifest, otherwise the request is expired (the manifest changed while the dialog was open). */
  grants: z.array(extensionGrantSchema).min(1),
});
export type GrantExtensionInput = z.infer<typeof grantExtensionInputSchema>;

export const revokeExtensionInputSchema = z.strictObject({ pluginId: z.string().min(1) });
export type RevokeExtensionInput = z.infer<typeof revokeExtensionInputSchema>;

/**
 * The confirmation after installing from the plugin store and before activation (section 17.7, P3b): when another extension already holds session permissions, a newly installed extension with code is not activated first.
 * pending: waiting for the user to confirm; declined: the user chose not to activate. The owner is grants.json.
 */
export const extensionActivationHoldSchema = z.enum(["pending", "declined"]);
export type ExtensionActivationHold = z.infer<typeof extensionActivationHoldSchema>;

/** The user's decision on "needs confirmation": when allow is true it activates, and when false it is recorded as declined. */
export const decideExtensionActivationInputSchema = z.strictObject({
  pluginId: z.string().min(1),
  allow: z.boolean(),
});
export type DecideExtensionActivationInput = z.infer<typeof decideExtensionActivationInputSchema>;

/** The details page "System notifications" switch (section 18.1 H8). */
export const setExtensionNotificationsInputSchema = z.strictObject({
  pluginId: z.string().min(1),
  enabled: z.boolean(),
});
export type SetExtensionNotificationsInput = z.infer<typeof setExtensionNotificationsInputSchema>;

export const describeExtensionEnableInputSchema = z.strictObject({ pluginId: z.string().min(1) });
export type DescribeExtensionEnableInput = z.infer<typeof describeExtensionEnableInputSchema>;

/**
 * The basis for the confirmation before enabling a plugin (section 17.7, "enable confirmation"): when another extension already holds session permissions and this plugin has extension code
 * (valid, compatible, with main), confirm is true, and holders lists the plugins holding permissions.
 */
export const extensionEnableImpactSchema = z.strictObject({
  confirm: z.boolean(),
  holders: z.array(
    z.strictObject({
      pluginId: z.string().min(1),
      name: z.string().min(1),
      granted: z.array(extensionGrantSchema),
    }),
  ),
});
export type ExtensionEnableImpact = z.infer<typeof extensionEnableImpactSchema>;

/**
 * One line of the audit log (`~/.spark/v2/extensions/audit/<date>.jsonl`, section 17.8). Each write operation gets one line; authorization and revocation are each recorded as
 * one line (capability is `grants.grant` / `grants.revoke`). It does not record prompts, titles, body text, paths, setting values or raw error text.
 * pluginId is self-reported by the extension process in a capability call, and is used only for attribution (section 7.3).
 */
export const extensionAuditEntrySchema = z.strictObject({
  v: z.literal(1),
  /** Millisecond timestamp. */
  ts: z.number().int().nonnegative(),
  /** The extension process generation; null when there is no connected extension process (for example the extension process was stopped when acting in the authorization UI). */
  gen: z.number().int().nonnegative().nullable(),
  pluginId: z.string().min(1),
  capability: z.string().min(1),
  grant: z.union([extensionGrantSchema, z.literal("none")]).optional(),
  requestId: z.string().optional(),
  commandId: z.string().optional(),
  target: z
    .strictObject({
      sourceServerId: z.string().optional(),
      sessionId: z.string().optional(),
      projectId: z.string().optional(),
    })
    .optional(),
  outcome: z.enum(["ok", "error"]),
  errorCode: z.string().optional(),
  promptChars: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  /** The interaction kind answered (section 17.12). */
  interactionKind: z.enum(["permission", "userInput"]).optional(),
  /** The choice of the answer: permission records the option kind (or fullAccess), and userInput records answer / decline / cancel. Content is not recorded. */
  choice: z.string().max(40).optional(),
  /** The permission mode when switching or creating. */
  mode: z.string().max(40).optional(),
});
export type ExtensionAuditEntry = z.infer<typeof extensionAuditEntrySchema>;

/** The number of days audit files are kept. */
export const EXTENSION_AUDIT_RETENTION_DAYS = 30;

export const getExtensionRecentActionsInputSchema = z.strictObject({
  pluginId: z.string().min(1),
  limit: z.number().int().min(1).max(50).optional(),
});
export type GetExtensionRecentActionsInput = z.infer<typeof getExtensionRecentActionsInputSchema>;
