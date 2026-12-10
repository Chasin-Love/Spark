/* oxlint-disable eslint(max-lines) -- the AppSettings schema aggregates historical migrations, defaults and patch validation, and splitting it would weaken the single entry of settings migration. */
import { z } from "zod";
import {
  appToolSearchModeSchema,
  DEFAULT_APP_TOOL_SEARCH_MODE,
} from "./app-runtime-preferences.js";
import { DEFAULT_LEAN_TOOLS_MODE, leanToolsModeSchema } from "./lean-tools.js";
import { SUPPORTED_LOCALES, type AppSettings } from "./protocol.js";
import { resolvePersistedUiLocale, resolvePersistedUiLocalePreference } from "./locale.js";
import { REMOTE_ASSET_INSTALL_MODES } from "./remoteAssetInstallMode.js";
import { isKnownRemoteResourcePackageId } from "./remoteResourcePackages.js";
import { wslUserSchema } from "./wslUserValidation.js";
import { sparkRecipeListSchema, sparkRecipeSchema } from "./recipe-types.js";
import { SPARK_ENABLED_AGENT_PROVIDERS } from "./forge-agent-policy.js";
import { DYNAMIC_WORKFLOW_MODES } from "./dynamic-workflow-feature.js";
import { normalizeSparkEndpointOrigin } from "./forgeEndpoint.js";
import {
  DEFAULT_EMBEDDED_BROWSER_VIEWPORT_PREFERENCE,
  embeddedBrowserViewportPreferenceSchema,
} from "./browser-use/command-metadata.js";
import { providerFamilyConnectionSelectionSettingsSchema } from "./provider-family-connection-selection.js";
import {
  connectionProfileSchema,
  sourceServerRecordSchema,
  sourceServerWorkspaceHistoryEntrySchema,
} from "./source-server/contracts.js";

/** The onboarding role enum; exported separately so onboarding can do narrow validation when it backfills settings. */
const appSettingsOccupationSchema = z.enum([
  "office",
  "developer",
  "independent",
  "infrastructure",
  "product",
  "design",
  "student",
  "creator",
  "operations",
  "marketing",
  "finance",
  "accounting",
  "legal",
  "other",
]);
export const appSettingsOccupationEnum = appSettingsOccupationSchema;

const nonEmptyStringSchema = z.string().trim().min(1);

export const localeSchema = z.enum(SUPPORTED_LOCALES);
export const localePreferenceSchema = z.enum(["system", ...SUPPORTED_LOCALES]);
/** The Agent reply language: a language name freely typed by the user, see docs/i18n/agent-reply-language.md. */
export const REPLY_LANGUAGE_MAX_LENGTH = 256;
export const replyLanguageSchema = z.string().trim().min(1).max(REPLY_LANGUAGE_MAX_LENGTH);
const sparkInteractionBehaviorSchema = z.enum(["queue", "guide"]);
// launch.md "The user's choice": an unknown value met when reading a file (a value written by a newer version, read after a downgrade) is treated as "follow",
// and one preference field must not break the whole settings read.
const dynamicWorkflowModeSettingSchema = z.enum(DYNAMIC_WORKFLOW_MODES).optional().catch(undefined);
const electronReleaseChannelSchema = z.enum(["stable", "preview"]);
const desktopZoomLevelSchema = z.number().int().min(-3).max(5);
const desktopWindowSizeSchema = z.object({
  width: z.number().int().min(480),
  height: z.number().int().min(640),
  maximized: z.boolean(),
});
export const integratedTerminalShellSelectionSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("auto"),
  }),
  z.object({
    mode: z.literal("shell"),
    dialect: z.enum(["cmd", "git-bash"]),
    id: nonEmptyStringSchema,
    label: nonEmptyStringSchema,
    path: nonEmptyStringSchema,
  }),
]);
const enabledBuiltinAgentCliProvidersSchema = z
  // Compatible with old settings: the historical list may still hold third-party CLI providers, and after parsing they are normalized uniformly to Spark Agent.
  .array(z.enum(["claude", "opencode", "gemini", "codex", "glm"]))
  .transform(() => [...SPARK_ENABLED_AGENT_PROVIDERS]);
const providerFamilyDomainSchema = z.enum(["zai", "bigmodel"]);

export const postUpdateReleaseNotesPayloadSchema = z.object({
  version: nonEmptyStringSchema,
  title: nonEmptyStringSchema,
  markdown: nonEmptyStringSchema,
  releaseDate: nonEmptyStringSchema.optional(),
  releaseNotesByLocale: z
    .partialRecord(
      localeSchema,
      z.object({ title: nonEmptyStringSchema, markdown: nonEmptyStringSchema }),
    )
    .optional(),
});

const skippedElectronUpdateVersionsSchema = z
  .partialRecord(electronReleaseChannelSchema, nonEmptyStringSchema)
  .default({});

const remoteWorkspaceTargetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ssh"),
    host: nonEmptyStringSchema,
    port: z.number().int().positive().max(65535).optional(),
    username: nonEmptyStringSchema,
    sshConfigAlias: nonEmptyStringSchema.optional(),
    privateKeyPath: z.string().optional(),
    assetInstallMode: z.enum(REMOTE_ASSET_INSTALL_MODES).optional(),
    resourcePackages: z
      .object({
        selectedPackageIds: z.array(z.string().refine(isKnownRemoteResourcePackageId)).optional(),
      })
      .optional(),
    passwordCredentialKey: nonEmptyStringSchema.optional(),
    privateKeyPassphraseCredentialKey: nonEmptyStringSchema.optional(),
  }),
  z.object({
    kind: z.literal("wsl"),
    distro: z.string().optional(),
    // Remote history reconnect uses the WSL user in settings directly, so it must share validation with the connection entry, to avoid polluting identity/logs after bypassing the UI.
    user: wslUserSchema.optional(),
  }),
  z.object({
    kind: z.literal("docker"),
    container: nonEmptyStringSchema,
  }),
  z.object({
    kind: z.literal("server"),
    url: z.string().url(),
    name: nonEmptyStringSchema.optional(),
    workspacePath: z.string().optional(),
    serverId: nonEmptyStringSchema.optional(),
    tokenCredentialKey: nonEmptyStringSchema.optional(),
  }),
]);

const appWorkspaceSessionEntrySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("local"),
    workspacePath: nonEmptyStringSchema,
    workspacePurpose: z.enum(["project", "conversation"]).default("project"),
  }),
  z.object({
    kind: z.literal("remote"),
    workspacePath: nonEmptyStringSchema,
    workspacePurpose: z.enum(["project", "conversation"]).default("project"),
    localWorkspacePath: nonEmptyStringSchema.optional(),
    workspaceIdentity: nonEmptyStringSchema.optional(),
    target: remoteWorkspaceTargetSchema,
    lastOpenedAt: z.number().int().nonnegative(),
    lastConnectionStatus: z.enum(["connected", "failed"]),
    lastConnectionError: z.string().optional(),
    lastConnectionErrorCode: z.string().optional(),
  }),
]);

const webRemoteControlRelayV2DeviceSchema = z.object({
  deviceSid: z.string().min(1),
  userId: z.string().min(1),
  endpointOrigin: z.url(),
});
const remoteConversationWorkspaceRecordSchema = z
  .object({
    workspacePath: nonEmptyStringSchema,
    lastResolvedAt: z.number().int().nonnegative(),
  })
  .strict();

const webRemoteControlExternalRelayDeviceSchema = z.object({
  deviceSid: nonEmptyStringSchema,
});
const webRemoteControlLastEnabledContextSchema = z.object({
  workspacePath: nonEmptyStringSchema,
  workspaceIdentity: nonEmptyStringSchema.optional(),
  initialTaskId: nonEmptyStringSchema.optional(),
});
const sparkEndpointOriginSchema = z.preprocess((value) => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    return normalizeSparkEndpointOrigin(trimmed);
  } catch {
    return undefined;
  }
}, z.string().optional());

function sanitizeSparkEndpointOrigin(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  let raw = value as Record<string, unknown>;
  // LEGACY COMPAT: settings written before the key rename carry `forgeEndpointOrigin`;
  // read it as the new key (the old key is then dropped by the strict schema, never rewritten).
  if (!("sparkEndpointOrigin" in raw) && "forgeEndpointOrigin" in raw) {
    const { forgeEndpointOrigin: legacyValue, ...rest } = raw;
    raw = { ...rest, sparkEndpointOrigin: legacyValue };
  }
  if (!("sparkEndpointOrigin" in raw)) {
    return value;
  }
  const parsed = sparkEndpointOriginSchema.safeParse(raw.sparkEndpointOrigin);
  if (parsed.success && typeof parsed.data === "string") {
    return { ...raw, sparkEndpointOrigin: parsed.data };
  }
  const { sparkEndpointOrigin: _sparkEndpointOrigin, ...next } = raw;
  // A non-production endpoint override is a development aid field; a bad value drops only that field, and must not break the whole settings read.
  return next;
}

function sanitizeDesktopWindowSize(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const raw = value as Record<string, unknown>;
  if (!("desktopWindowSize" in raw)) {
    return value;
  }
  const parsed = desktopWindowSizeSchema.safeParse(raw.desktopWindowSize);
  if (parsed.success) {
    return value;
  }
  const { desktopWindowSize: _desktopWindowSize, ...next } = raw;
  // Window size is a non-critical preference; if a bad value took part in whole-schema validation, all the other valid settings would fall back to defaults.
  // When reading historical settings only the corrupted field is dropped; a write patch still keeps strict validation, to avoid producing more bad data.
  return next;
}

function sanitizeEmbeddedBrowserViewportPreference(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const raw = value as Record<string, unknown>;
  if (!("embeddedBrowserViewportPreference" in raw)) {
    return value;
  }
  const parsed = embeddedBrowserViewportPreferenceSchema.safeParse(
    raw.embeddedBrowserViewportPreference,
  );
  if (parsed.success) {
    return value;
  }
  const { embeddedBrowserViewportPreference: _embeddedBrowserViewportPreference, ...next } = raw;
  // Display preferences are not critical startup state, and a single corrupted field should not get the whole setting.json quarantined.
  // On read only the bad preference is dropped and returns to the default; a patch write still strictly rejects illegal sizes and zoom.
  return next;
}

function migrateRemoteBoundaryIntroAcknowledgement(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  if (raw.remoteBoundaryOnboardingVersion !== 3) return value;
  // Reason: old clients accept only 2, and writing 3 would make the whole settings fall back to defaults. The confirmed 3 is migrated to the new field,
  // while the old field contract is restored; the schema cannot merely be narrowed, otherwise the fixed version reading an existing 3 would also lose settings.
  return {
    ...raw,
    remoteBoundaryOnboardingVersion: 2,
    remoteBoundaryIntroAcknowledgedVersion: 1,
  };
}

function migrateTaskAutoArchiveReset(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  if (raw.taskAutoArchiveResetVersion === 1) return value;
  // With the old version, a switch that was turned on may not have run; reusing it directly after the fix would suddenly archive historical conversations at startup.
  // On first read it is turned off uniformly and a marker is persisted, and after the user turns it on again it is no longer reset.
  return { ...raw, taskAutoArchiveEnabled: false, taskAutoArchiveResetVersion: 1 };
}

function migrateCloseToTrayOnWindowsDefault(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const raw = value as Record<string, unknown>;
  if (raw.closeToTrayOnWindowsMigrationInitialized === true) {
    return value;
  }
  return {
    ...raw,
    // Initialization reason: the old version saved the default false and the user's manual off as the same value, which cannot be told apart reliably.
    // This version turns it on once uniformly; after the migration marker is written, true/false is kept according to the user's explicit choice.
    closeToTrayOnWindows: true,
    closeToTrayOnWindowsMigrationInitialized: true,
  };
}

function migrateMessageStreamShowReasoningDefault(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const raw = value as Record<string, unknown>;
  if (raw.messageStreamShowReasoningMigrationInitialized === true) {
    return value;
  }
  return {
    ...raw,
    // Initialization reason: the old version saved the default false and the user's manual off as the same value, which cannot be told apart reliably.
    // This version turns it on once uniformly; after the migration marker is written, true/false is kept according to the user's explicit choice.
    messageStreamShowReasoning: true,
    messageStreamShowReasoningMigrationInitialized: true,
  };
}

/**
 * Merge the uiLocale / uiLocalePreference of setting.json (the real UI language) back into the in-memory fields locale / localePreference.
 * When written to disk the old fields store only Chinese and English, for compatibility with the old version schema, see "setting.json UI language storage format" in locale.ts.
 * The new fields do not enter appSettingsObjectSchema: the in-memory AppSettings has only one real language, and z.object strips them by default.
 */
function applyPersistedUiLocaleFields(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }
  const raw = value as Record<string, unknown>;
  if (!("uiLocale" in raw) && !("uiLocalePreference" in raw)) {
    return value;
  }
  const merged: Record<string, unknown> = { ...raw };
  const locale = resolvePersistedUiLocale(raw);
  const localePreference = resolvePersistedUiLocalePreference(raw);
  if (locale !== undefined) merged.locale = locale;
  if (localePreference !== undefined) merged.localePreference = localePreference;
  return merged;
}

function migrateLegacyLocalePreference(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }

  const raw = value as Record<string, unknown>;
  if ("localePreference" in raw || !("locale" in raw)) {
    return value;
  }

  const parsedLocale = localeSchema.safeParse(raw.locale);
  if (!parsedLocale.success) {
    return value;
  }

  return {
    ...raw,
    // An old setting.json has only locale, and cannot tell "the user explicitly chose zh-CN" from "the default zh-CN".
    // For an old config already on disk, the original locale is kept as an explicit preference, to avoid wrongly switching to system after upgrade.
    localePreference: parsedLocale.data,
  };
}

const legacyRemoteWorkspaceHistoryEntrySchema = z.object({
  id: nonEmptyStringSchema,
  workspacePath: nonEmptyStringSchema,
  localWorkspacePath: nonEmptyStringSchema.optional(),
  workspaceIdentity: nonEmptyStringSchema.optional(),
  target: remoteWorkspaceTargetSchema,
  lastOpenedAt: z.number().int().nonnegative(),
  lastConnectionStatus: z.enum(["connected", "failed"]),
  lastConnectionError: z.string().optional(),
});

function migrateLegacyBuiltinAgentCliProviders(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }

  const raw = value as {
    enabledBuiltinAgentCliProviders?: unknown;
  };

  // Bugfix: after the single Spark Agent migration, an old setting.json may still save the enabled state of removed third-party CLI providers.
  // If these values kept entering the provider options of the UI / bot, they would clash with the only glm state on the server side.
  // Here, at the schema entry, they are normalized uniformly to Spark Agent, so the core provider state has only one source of truth.
  return {
    ...raw,
    enabledBuiltinAgentCliProviders: [...SPARK_ENABLED_AGENT_PROVIDERS],
  };
}

function stripHistoricalRemoteResourcePackages(target: unknown): unknown {
  if (!target || typeof target !== "object" || Array.isArray(target)) {
    return target;
  }

  const rawTarget = target as Record<string, unknown>;
  if (rawTarget.kind !== "ssh" || !("resourcePackages" in rawTarget)) {
    return target;
  }

  const { resourcePackages: _resourcePackages, ...nextTarget } = rawTarget;
  // SSH deployment always uses the full active resource set; resourcePackages in an old setting.json is a historical trimming,
  // and is cleared at the config entry, so later reconnects or tab restores do not keep reading it.
  return nextTarget;
}

function migrateLegacyWorkspaceSession(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }

  const raw = value as {
    lastOpenTabs?: unknown;
    lastWorkspaceSession?: unknown;
    remoteWorkspaceHistory?: unknown;
  };
  const migrated = { ...raw } as Record<string, unknown>;
  const lastWorkspaceSession = Array.isArray(raw.lastWorkspaceSession)
    ? raw.lastWorkspaceSession
    : [];

  const hasLegacyRemoteEntries = lastWorkspaceSession.some((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return false;
    }
    return "historyId" in (entry as Record<string, unknown>);
  });

  const legacyRemoteHistory = Array.isArray(raw.remoteWorkspaceHistory)
    ? raw.remoteWorkspaceHistory
    : [];
  const legacyRemoteHistoryById = new Map(
    legacyRemoteHistory.flatMap((entry) => {
      const sanitizedEntry =
        entry && typeof entry === "object" && !Array.isArray(entry)
          ? {
              ...(entry as Record<string, unknown>),
              // An older remoteWorkspaceHistory may have saved retired resource pack IDs.
              // Strip the historical selection first and then go through the schema, to avoid wrongly deleting a whole remote history entry during migration.
              target: stripHistoricalRemoteResourcePackages(
                (entry as Record<string, unknown>).target,
              ),
            }
          : entry;
      const parsed = legacyRemoteWorkspaceHistoryEntrySchema.safeParse(sanitizedEntry);
      return parsed.success ? [[parsed.data.id, parsed.data] as const] : [];
    }),
  );

  const migratedWorkspaceSessionEntries: Record<string, unknown>[] =
    lastWorkspaceSession.length > 0
      ? lastWorkspaceSession.flatMap((entry): Record<string, unknown>[] => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            return [];
          }

          const rawEntry = entry as Record<string, unknown>;
          if (rawEntry.kind === "local" && typeof rawEntry.workspacePath === "string") {
            return [
              {
                kind: "local",
                workspacePath: rawEntry.workspacePath,
                workspacePurpose:
                  rawEntry.workspacePurpose === "conversation" ? "conversation" : "project",
              },
            ];
          }

          if (rawEntry.kind === "remote") {
            if (typeof rawEntry.workspacePath === "string" && rawEntry.target) {
              return [
                {
                  ...rawEntry,
                  target: stripHistoricalRemoteResourcePackages(rawEntry.target),
                },
              ];
            }

            if (typeof rawEntry.historyId === "string") {
              const legacyRemoteEntry = legacyRemoteHistoryById.get(rawEntry.historyId);
              return legacyRemoteEntry
                ? [
                    {
                      kind: "remote",
                      workspacePath: legacyRemoteEntry.workspacePath,
                      ...(legacyRemoteEntry.localWorkspacePath
                        ? { localWorkspacePath: legacyRemoteEntry.localWorkspacePath }
                        : {}),
                      ...(legacyRemoteEntry.workspaceIdentity
                        ? { workspaceIdentity: legacyRemoteEntry.workspaceIdentity }
                        : {}),
                      target: stripHistoricalRemoteResourcePackages(legacyRemoteEntry.target),
                      lastOpenedAt: legacyRemoteEntry.lastOpenedAt,
                      lastConnectionStatus: legacyRemoteEntry.lastConnectionStatus,
                      ...(legacyRemoteEntry.lastConnectionError
                        ? { lastConnectionError: legacyRemoteEntry.lastConnectionError }
                        : {}),
                    },
                  ]
                : [];
            }
          }

          return [];
        })
      : [];
  const migratedLegacyLocalEntries = Array.isArray(raw.lastOpenTabs)
    ? raw.lastOpenTabs.flatMap((workspacePath) =>
        typeof workspacePath === "string"
          ? [
              {
                kind: "local" as const,
                workspacePath,
                workspacePurpose: "project" as const,
              },
            ]
          : [],
      )
    : [];
  const existingLocalWorkspacePaths = new Set(
    migratedWorkspaceSessionEntries.flatMap((entry) =>
      entry.kind === "local" && typeof entry.workspacePath === "string"
        ? [entry.workspacePath]
        : [],
    ),
  );
  const nextWorkspaceSession = [
    ...migratedWorkspaceSessionEntries,
    ...migratedLegacyLocalEntries.filter(
      (entry) => !existingLocalWorkspacePaths.has(entry.workspacePath),
    ),
  ];

  // An old setting.json stored the local session, the remote history and the combined session in three places,
  // and once only one of them is deleted, startup restore ends up in a diverged state such as "the list is still there but cannot be restored" or "remote data left over".
  // Here, at the schema parse stage, they are merged uniformly into lastWorkspaceSession and the old fields are actively removed,
  // ensuring all later reads and writes revolve around a single source of truth.
  if (
    nextWorkspaceSession.length > 0 ||
    hasLegacyRemoteEntries ||
    Array.isArray(raw.lastOpenTabs)
  ) {
    migrated.lastWorkspaceSession = nextWorkspaceSession;
  }
  delete migrated.lastOpenTabs;
  delete migrated.remoteWorkspaceHistory;
  return migrated;
}

const appSettingsObjectSchema = z.object({
  recentProjects: z.array(z.string()).default([]),
  // One-click starters (Settings > Recipes); read-side tolerant per entry, a bad one is dropped not fatal.
  recipes: sparkRecipeListSchema.default([]),
  locale: localeSchema.default("zh-CN"),
  // User shortcut overrides (semantic validation is fault-tolerant at the ui/src/shortcuts effective-table stage, and the schema only handles the shape)
  shortcutBindings: z.record(z.string(), z.array(z.string())).optional(),
  localePreference: localePreferenceSchema.default("system"),
  terminalInheritSystemProfile: z.boolean().default(true),
  terminalFontFamily: nonEmptyStringSchema.optional(),
  integratedTerminalShell: integratedTerminalShellSelectionSchema.optional(),
  httpProxy: nonEmptyStringSchema.optional(),
  httpProxyNoProxy: nonEmptyStringSchema.optional(),
  httpProxyCaCertPath: nonEmptyStringSchema.optional(),
  preinstalledToolsAutoInstall: z.boolean().optional(),
  preinstalledToolsAgentDisabled: z.array(z.string().min(1)).optional(),
  embeddedBrowserAllowInsecureCertificates: z.boolean().default(false),
  fileTreeHtmlClickOpensBrowser: z.boolean().default(false),
  vendorEngineEnabled: z.boolean().default(false),
  remoteSetupTimeLimitMinutes: z.number().int().min(0).max(1440).default(0),
  cafeModeMinutes: z.number().int().min(0).max(1440).default(0),
  cafeModeExpiresAt: z.number().min(0).default(0),
  aiCommentWatchEnabled: z.boolean().default(false),
  // v142: private update check, on by default; he can switch it off in Settings.
  privateUpdateCheckEnabled: z.boolean().default(true),
  // v148: welcome animation on a normal launch, on by default; he can switch it off in Settings.
  welcomeAnimationEnabled: z.boolean().default(true),
  welcomeDesktopCaptureEnabled: z.boolean().default(true),
  privateUpdateLastCheckMs: z.number().min(0).optional(),
  embeddedBrowserViewportPreference: embeddedBrowserViewportPreferenceSchema.default(
    DEFAULT_EMBEDDED_BROWSER_VIEWPORT_PREFERENCE,
  ),
  // The input-box computer-use entry is changed to not shown by default; the setting is kept, default off.
  // default applies only to omitted fields, and users who explicitly saved false still keep it shown.
  computerUseComposerEntryHidden: z.boolean().default(true),
  taskAutoArchiveEnabled: z.boolean().default(false),
  taskAutoArchiveResetVersion: z.literal(1).default(1),
  taskAutoArchiveOlderThanDays: z.number().int().positive().max(365).default(30),
  closeToTrayOnWindows: z.boolean().default(true),
  closeToTrayOnWindowsMigrationInitialized: z.boolean().default(true),
  // default(false): fresh installs and existing users are both treated as not yet relocated at first launch, and the main process decides by platform whether to migrate.
  closeToTrayLinuxMigrationInitialized: z.boolean().default(false),
  keepAwakeWhileRunning: z.boolean().default(false),
  // The local offline push reporting switch (spec: docs/web-remote-control/mobile-event-push.md 6.4).
  // It must be declared in the full schema, otherwise an explicit false is stripped after merging.
  mobilePushEnabled: z.boolean().default(true),
  desktopZoomLevel: desktopZoomLevelSchema.optional(),
  desktopWindowSize: desktopWindowSizeSchema.optional(),
  desktopChromiumHardwareAccelerationEnabled: z.boolean().default(true),
  messageStreamShowReasoning: z.boolean().default(true),
  messageStreamShowReasoningMigrationInitialized: z.boolean().default(true),
  messageStreamShowTodos: z.boolean().default(false),
  sparkInteractionBehavior: sparkInteractionBehaviorSchema.default("queue"),
  askUserQuestionAutoResolutionEnabled: z.boolean().default(false),
  pluginAutoRecommendationEnabled: z.boolean().default(false),
  modelIoFullRetentionEnabled: z.boolean().default(false),
  modelIoRecordingEnabled: z.boolean().default(false),
  gitContextSharingEnabled: z.boolean().default(true),
  dynamicWorkflowMode: dynamicWorkflowModeSettingSchema,
  enabledBuiltinAgentCliProviders: enabledBuiltinAgentCliProvidersSchema.default([
    ...SPARK_ENABLED_AGENT_PROVIDERS,
  ]),
  startPlanRecommendationDismissed: z.boolean().default(true),
  providerFamilyConnectionSelections: providerFamilyConnectionSelectionSettingsSchema.default({}),
  providerFamilyDomain: providerFamilyDomainSchema.optional(),
  providerFamilyDomainUpdatedAt: z.number().int().nonnegative().optional(),
  providerFamilyDomainMigrated: z.boolean().default(false),
  nativeSearchEnhancementsEnabled: z.boolean().default(true),
  toolSearchMode: appToolSearchModeSchema.default(DEFAULT_APP_TOOL_SEARCH_MODE),
  leanToolsMode: leanToolsModeSchema.default(DEFAULT_LEAN_TOOLS_MODE),
  totalTokensReminderEnabled: z.boolean().default(false),
  agentAlwaysBackgroundEnabled: z.boolean().default(true),
  onboardingOccupation: appSettingsOccupationSchema.nullish(),
  proactiveSuggestionsEnabled: z.boolean().optional(),
  memoryEnabled: z.boolean().default(false),
  // An illegal value edited by hand (empty string, over-long) is treated as unset, and this one item must not break the whole settings read.
  replyLanguage: replyLanguageSchema.optional().catch(undefined),
  lastWorkspaceSession: z.array(appWorkspaceSessionEntrySchema).default([]),
  lastActiveWorkspace: appWorkspaceSessionEntrySchema.nullable().optional(),
  remoteConversationWorkspaceBySourceServerId: z
    .record(nonEmptyStringSchema, remoteConversationWorkspaceRecordSchema)
    .optional(),
  sourceServers: z.array(sourceServerRecordSchema).default([]),
  connectionProfiles: z.array(connectionProfileSchema).default([]),
  sourceServerWorkspaceHistory: z.array(sourceServerWorkspaceHistoryEntrySchema).default([]),
  // Cause of the bug: this switch used to be declared only in the patch schema, and when SettingService merged and then went through the full schema it stripped
  // an explicit false, so after restart it returned to the default on. The full schema must own this persisted fact.
  remoteStartupAutoReconnectEnabled: z.boolean().optional(),
  sourceServerDirectoryMigrationVersion: z.literal(1).optional(),
  remoteBoundaryOnboardingVersion: z.literal(2).optional(),
  remoteBoundaryIntroAcknowledgedVersion: z.literal(1).optional(),
  lastActiveTabIndex: z.number().int().nonnegative().default(0),
  lastActiveTaskByWorkspace: z.record(z.string(), z.string()).optional(),
  dataBaseDir: z.string().trim().min(1).optional(),
  pendingPostUpdateReleaseNotes: postUpdateReleaseNotesPayloadSchema.optional(),
  receivePreviewUpdates: z.boolean().default(false),
  autoDownloadAndInstallUpdates: z.boolean().default(false),
  skippedElectronUpdateVersions: skippedElectronUpdateVersionsSchema,
  settingsSyncFirstRunPromptHandled: z.boolean().optional(),
  webRemoteControlRelayV2Device: webRemoteControlRelayV2DeviceSchema.optional(),
  webRemoteControlExternalRelayDevice: webRemoteControlExternalRelayDeviceSchema.optional(),
  webRemoteControlLastEnabledContext: webRemoteControlLastEnabledContextSchema.optional(),
  sparkEndpointOrigin: sparkEndpointOriginSchema.optional(),
});

export const appSettingsSchema = z.preprocess(
  (value) =>
    sanitizeEmbeddedBrowserViewportPreference(
      sanitizeDesktopWindowSize(
        migrateMessageStreamShowReasoningDefault(
          migrateCloseToTrayOnWindowsDefault(
            migrateLegacyLocalePreference(
              applyPersistedUiLocaleFields(
                sanitizeSparkEndpointOrigin(
                  migrateLegacyWorkspaceSession(
                    migrateLegacyBuiltinAgentCliProviders(
                      migrateRemoteBoundaryIntroAcknowledgement(migrateTaskAutoArchiveReset(value)),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  appSettingsObjectSchema,
);

export const appSettingsPatchSchema = z.object({
  recentProjects: z.array(z.string()).optional(),
  recipes: z.array(sparkRecipeSchema).optional(),
  locale: localeSchema.optional(),
  shortcutBindings: z.record(z.string(), z.array(z.string())).optional(),
  localePreference: localePreferenceSchema.optional(),
  terminalInheritSystemProfile: z.boolean().optional(),
  terminalFontFamily: nonEmptyStringSchema.optional(),
  integratedTerminalShell: integratedTerminalShellSelectionSchema.optional(),
  httpProxy: nonEmptyStringSchema.optional(),
  httpProxyNoProxy: nonEmptyStringSchema.optional(),
  httpProxyCaCertPath: nonEmptyStringSchema.optional(),
  preinstalledToolsAutoInstall: z.boolean().optional(),
  preinstalledToolsAgentDisabled: z.array(z.string().min(1)).optional(),
  embeddedBrowserAllowInsecureCertificates: z.boolean().optional(),
  fileTreeHtmlClickOpensBrowser: z.boolean().optional(),
  vendorEngineEnabled: z.boolean().optional(),
  remoteSetupTimeLimitMinutes: z.number().int().min(0).max(1440).optional(),
  cafeModeMinutes: z.number().int().min(0).max(1440).optional(),
  cafeModeExpiresAt: z.number().min(0).optional(),
  aiCommentWatchEnabled: z.boolean().optional(),
  privateUpdateCheckEnabled: z.boolean().optional(),
  welcomeAnimationEnabled: z.boolean().optional(),
  welcomeDesktopCaptureEnabled: z.boolean().optional(),
  privateUpdateLastCheckMs: z.number().min(0).optional(),
  embeddedBrowserViewportPreference: embeddedBrowserViewportPreferenceSchema.optional(),
  computerUseComposerEntryHidden: z.boolean().optional(),
  taskAutoArchiveEnabled: z.boolean().optional(),
  taskAutoArchiveOlderThanDays: z.number().int().positive().max(365).optional(),
  closeToTrayOnWindows: z.boolean().optional(),
  keepAwakeWhileRunning: z.boolean().optional(),
  mobilePushEnabled: z.boolean().optional(),
  closeToTrayOnWindowsMigrationInitialized: z.boolean().optional(),
  closeToTrayLinuxMigrationInitialized: z.boolean().optional(),
  desktopZoomLevel: desktopZoomLevelSchema.optional(),
  desktopWindowSize: desktopWindowSizeSchema.optional(),
  desktopChromiumHardwareAccelerationEnabled: z.boolean().optional(),
  messageStreamShowReasoning: z.boolean().optional(),
  messageStreamShowReasoningMigrationInitialized: z.boolean().optional(),
  messageStreamShowTodos: z.boolean().optional(),
  sparkInteractionBehavior: sparkInteractionBehaviorSchema.optional(),
  askUserQuestionAutoResolutionEnabled: z.boolean().optional(),
  pluginAutoRecommendationEnabled: z.boolean().optional(),
  modelIoFullRetentionEnabled: z.boolean().optional(),
  modelIoRecordingEnabled: z.boolean().optional(),
  gitContextSharingEnabled: z.boolean().optional(),
  // An empty string is the sentinel for "delete the choice and go back to follow": RPC swallows undefined, and normalizeSettingsPatch normalizes it into a deletion.
  dynamicWorkflowMode: z.union([z.enum(DYNAMIC_WORKFLOW_MODES), z.literal("")]).optional(),
  enabledBuiltinAgentCliProviders: enabledBuiltinAgentCliProvidersSchema.optional(),
  startPlanRecommendationDismissed: z.boolean().optional(),
  providerFamilyConnectionSelections: providerFamilyConnectionSelectionSettingsSchema.optional(),
  providerFamilyDomain: z.union([providerFamilyDomainSchema, z.literal("")]).optional(),
  providerFamilyDomainUpdatedAt: z.number().int().nonnegative().optional(),
  providerFamilyDomainMigrated: z.boolean().optional(),
  nativeSearchEnhancementsEnabled: z.boolean().optional(),
  toolSearchMode: appToolSearchModeSchema.optional(),
  leanToolsMode: leanToolsModeSchema.optional(),
  totalTokensReminderEnabled: z.boolean().optional(),
  agentAlwaysBackgroundEnabled: z.boolean().optional(),
  onboardingOccupation: z
    .enum([
      "office",
      "developer",
      "independent",
      "infrastructure",
      "product",
      "design",
      "student",
      "creator",
      "operations",
      "marketing",
      "finance",
      "accounting",
      "legal",
      "other",
    ])
    .nullish(),
  proactiveSuggestionsEnabled: z.boolean().optional(),
  memoryEnabled: z.boolean().optional(),
  replyLanguage: replyLanguageSchema.optional(),
  lastWorkspaceSession: z.array(appWorkspaceSessionEntrySchema).optional(),
  lastActiveWorkspace: appWorkspaceSessionEntrySchema.nullable().optional(),
  remoteConversationWorkspaceBySourceServerId: z
    .record(nonEmptyStringSchema, remoteConversationWorkspaceRecordSchema)
    .optional(),
  sourceServers: z.array(sourceServerRecordSchema).optional(),
  connectionProfiles: z.array(connectionProfileSchema).optional(),
  sourceServerWorkspaceHistory: z.array(sourceServerWorkspaceHistoryEntrySchema).optional(),
  remoteStartupAutoReconnectEnabled: z.boolean().optional(),
  sourceServerDirectoryMigrationVersion: z.literal(1).optional(),
  remoteBoundaryOnboardingVersion: z.literal(2).optional(),
  remoteBoundaryIntroAcknowledgedVersion: z.literal(1).optional(),
  lastActiveTabIndex: z.number().int().nonnegative().optional(),
  lastActiveTaskByWorkspace: z.record(z.string(), z.string()).optional(),
  dataBaseDir: z.string().trim().min(1).optional(),
  pendingPostUpdateReleaseNotes: postUpdateReleaseNotesPayloadSchema.optional(),
  receivePreviewUpdates: z.boolean().optional(),
  autoDownloadAndInstallUpdates: z.boolean().optional(),
  skippedElectronUpdateVersions: z
    .partialRecord(electronReleaseChannelSchema, nonEmptyStringSchema)
    .optional(),
  settingsSyncFirstRunPromptHandled: z.boolean().optional(),
  webRemoteControlRelayV2Device: webRemoteControlRelayV2DeviceSchema.optional(),
  webRemoteControlExternalRelayDevice: webRemoteControlExternalRelayDeviceSchema.optional(),
  webRemoteControlLastEnabledContext: webRemoteControlLastEnabledContextSchema.optional(),
  sparkEndpointOrigin: sparkEndpointOriginSchema.optional(),
});
