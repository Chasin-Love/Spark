import { readFile, mkdir, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import type {
  AppSettings,
  ProviderFamilyDomain,
  ProviderFamilyConnectionSelectionSettings,
} from "@spark/shared";
import {
  appSettingsPatchSchema,
  appSettingsSchema,
  formatLogPrefix,
  formatZodError,
  hasLegacyIncompatiblePersistedLocale,
  toPersistedSettingsLocaleFields,
  USER_INSTRUCTIONS_MAX_BYTES,
  USER_INSTRUCTIONS_TOO_LARGE_ERROR_CODE,
} from "@spark/shared";
import { atomicWritePrivateTextFile } from "@spark/shared/node";
import type { ISettingService, WorkspaceSettingsProjection } from "./setting.js";
import { normalizeSettingsPatch } from "#src/setting/normalizeSettingsPatch.js";
import {
  copyDataDirectory,
  getAgentUserInstructionsFilePath,
  getDataBaseDir,
  validateDataBaseDirTarget,
} from "../paths.js";
import { isEffectiveDevelopmentNodeEnv } from "../runtime-tools/nodeEnv.js";
import { maybeThrowInjectedFsFault } from "../fs/fsFaultInjection.js";
import { atomicWriteText, withAtomicFileLock } from "../fs/atomicFileUtils.js";
import { withSettingsWriteQueueTimeout } from "./settingsWriteQueue.js";
import {
  migrateLegacyAccountConnectionSettings,
  needsLegacyAccountConnectionMigration,
  readLegacyAccountConnectionSettingsFile,
  readIncompleteLegacyTeamConnections,
  retainLegacyAccountConnectionFields,
  type LegacyTeamConnection,
} from "#src/setting/legacyAccountConnectionSettings.js";
const MAX_RECENT_PROJECTS = 10;
const SETTINGS_PARSE_RETRY_DELAY_MS = 300;
const SETTINGS_PARSE_RETRY_COUNT = 3;

const log = (...args: unknown[]) =>
  console.log(formatLogPrefix("settingService", process.pid), ...args);
const debugLog = (...args: unknown[]) => {
  // NODE_ENV coming from the user's shell can mislead the service layer's debug switch; use SPARK_RUNTIME_ENV uniformly.
  if (!isEffectiveDevelopmentNodeEnv()) {
    return;
  }
  console.debug(formatLogPrefix("settingService", process.pid), ...args);
};

function resolveUserHomeDir() {
  // A standalone desktop Dev instance has set its own home, yet the settings service still wrote the real HOME,
  // so startup migrations and appearance operations polluted other instances. Kept consistent with Electron's explicit home override.
  const envHome =
    process.env.SPARK_DESKTOP_HOME_DIR?.trim() ||
    process.env.HOME?.trim() ||
    process.env.USERPROFILE?.trim();
  return envHome && envHome.length > 0 ? envHome : homedir();
}

function defaultSettings(): AppSettings {
  return appSettingsSchema.parse({});
}

function buildCorruptSettingsBackupPath(settingsFile: string): string {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${settingsFile}.corrupt-${timestamp}`;
}

async function quarantineCorruptSettingsFile(settingsFile: string, error: unknown): Promise<void> {
  const backupPath = buildCorruptSettingsBackupPath(settingsFile);
  try {
    // A manual user edit or a remote disk fault may leave setting.json as non-JSON (for example ":wq").
    // Returning only defaults without quarantining the bad file would repeat the parse failure on every startup; here a backup is kept and a later update rebuilds a valid config.
    maybeThrowInjectedFsFault({ operation: "rename", path: settingsFile });
    await rename(settingsFile, backupPath);
    log("invalid settings json backed up:", backupPath, "error:", error);
  } catch (renameError) {
    if (
      renameError &&
      typeof renameError === "object" &&
      "code" in renameError &&
      (renameError as { code?: string }).code === "ENOENT"
    ) {
      // At startup several services may read the same bad setting.json at once.
      // After the first reader finishes quarantining, later renames hit ENOENT; this is the expected result under concurrency and must not spam error logs as a backup failure.
      log("invalid settings json already quarantined by another reader, returning defaults");
      return;
    }
    log("invalid settings json backup failed, returning defaults. error:", renameError);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldPersistSettingsMigrations(rawValue: unknown): boolean {
  if (!rawValue || typeof rawValue !== "object" || Array.isArray(rawValue)) return false;
  const raw = rawValue as Record<string, unknown>;
  return (
    // Reason: migrating only in memory would leave 3 on disk for rollback clients; it must be persisted through the existing write lock.
    raw.remoteBoundaryOnboardingVersion === 3 ||
    // Reason: during development of this feature, internal builds wrote ja-JP and the like into the old fields locale/localePreference;
    // old versions reading that would reset the whole settings, so when read it is immediately persisted in the new format (old field downgraded + new uiLocale field).
    hasLegacyIncompatiblePersistedLocale(raw) ||
    (needsLegacyAccountConnectionMigration(rawValue) &&
      readIncompleteLegacyTeamConnections(rawValue).length === 0) ||
    raw.closeToTrayOnWindowsMigrationInitialized !== true ||
    raw.messageStreamShowReasoningMigrationInitialized !== true ||
    raw.taskAutoArchiveResetVersion !== 1
  );
}

interface ReadSettingsResult {
  settings: AppSettings;
  needsMigrationPersist: boolean;
}

async function readSettingsWithMetaAt(settingsFile: string): Promise<ReadSettingsResult> {
  try {
    // settingService.get() is called at high frequency by the UI and remote sessions.
    // Previously every read wrote the full config to the production log, causing log bloat and exposing path/config details; ordinary reads now keep only dev-mode debug.
    debugLog("reading settings from:", settingsFile);
    const raw = await readFile(settingsFile, "utf-8");
    let rawValue: unknown;
    try {
      rawValue = JSON.parse(raw);
    } catch (parseError) {
      let lastParseError: unknown = parseError;
      // setting.json may be overwritten by another update at the moment, and a reader can briefly see half-written JSON.
      // Retry briefly first and quarantine as a bad file only after consecutive failures, to avoid wrongly clearing a normal session config to defaults.
      for (let retryAttempt = 1; retryAttempt <= SETTINGS_PARSE_RETRY_COUNT; retryAttempt += 1) {
        await delay(SETTINGS_PARSE_RETRY_DELAY_MS);
        try {
          rawValue = JSON.parse(await readFile(settingsFile, "utf-8"));
          break;
        } catch (retryParseError) {
          lastParseError = retryParseError;
        }
      }
      if (rawValue === undefined) {
        await quarantineCorruptSettingsFile(settingsFile, lastParseError);
        return {
          settings: defaultSettings(),
          needsMigrationPersist: false,
        };
      }
    }
    const result = appSettingsSchema.safeParse(migrateLegacyAccountConnectionSettings(rawValue));
    if (!result.success) {
      log(
        "read failed schema validation, returning defaults. error:",
        formatZodError(result.error),
      );
      // Neutral/safety fix 15: keep the user's file instead of letting the next update() overwrite it with defaults.
      await quarantineCorruptSettingsFile(settingsFile, formatZodError(result.error));
      return {
        settings: defaultSettings(),
        needsMigrationPersist: false,
      };
    }
    return {
      settings: result.data,
      needsMigrationPersist: shouldPersistSettingsMigrations(rawValue),
    };
  } catch (err) {
    if (
      err &&
      typeof err === "object" &&
      "code" in err &&
      (err as { code?: string }).code === "ENOENT"
    ) {
      debugLog("settings file missing, using defaults");
      return {
        settings: defaultSettings(),
        needsMigrationPersist: false,
      };
    }

    // Fallback: return defaults on exceptions such as file parse failure
    log("read failed, returning defaults. error:", err);
    return {
      settings: defaultSettings(),
      needsMigrationPersist: false,
    };
  }
}

async function writeSettingsAt(
  settingsFile: string,
  settings: AppSettings,
  shouldCommit: () => boolean = () => true,
  enterCommitPhase: () => void = () => undefined,
  commitAccountSelection = false,
): Promise<void> {
  const settingsDir = dirname(settingsFile);
  // Neutral/safety fix 15: never print the whole settings object (proxy URLs may hold credentials).
  log("writing settings to:", settingsFile, "keys:", Object.keys(settings).join(","));
  maybeThrowInjectedFsFault({ operation: "mkdir", path: settingsDir });
  await mkdir(settingsDir, { recursive: true });
  if (!shouldCommit()) return;
  maybeThrowInjectedFsFault({ operation: "writeFile", path: settingsFile });
  const raw = await readLegacyAccountConnectionSettingsFile(settingsFile);
  const rollbackFields = retainLegacyAccountConnectionFields(raw);
  // UI language is always persisted through toPersistedSettingsLocaleFields: the old fields locale/localePreference only write Chinese/English,
  // the real choice goes to uiLocale/uiLocalePreference, so old versions reading new values like ja-JP do not reset the whole settings.
  const persisted = {
    ...rollbackFields,
    ...settings,
    ...toPersistedSettingsLocaleFields(settings),
  };
  // While an old Team still awaits OAuth to fill in the organization, the schema's default {} is not the user's new choice.
  // An ordinary preference save must keep the new field absent; only a migration commit or an explicit user connection choice ends the old import.
  if (!commitAccountSelection && readIncompleteLegacyTeamConnections(raw).length > 0) {
    delete persisted.providerFamilyConnectionSelections;
  }
  await atomicWriteText(settingsFile, JSON.stringify(persisted, null, 2), {
    useFileLock: false,
    beforeRename: () => {
      if (!shouldCommit()) {
        // An old write that timed out before commit may only clean up its temp file; it must not rename late and overwrite the new language preference.
        throw new Error("stale settings write skipped before atomic rename");
      }
      enterCommitPhase();
    },
  });
  log("write done");
}

export function createSettingService(): ISettingService {
  return createSettingServiceWithMigrations().service;
}

export interface SettingServiceDependencies {
  /**
   * Injected by the Desktop Host: after the data directory is copied, asks Main to register the system key against the target data root.
   * On failure the switch aborts and the path is unchanged. Not injected by Server/Web: managed keys are path-independent or are copied with the directory.
   */
  shareCredentialKeyWithDataRoot?: (targetBaseDir: string) => Promise<void>;
}

/** Host-private migration entry, not added to the Setting RPC; ordinary get/update never wait for OAuth queries. */
export function createSettingServiceWithMigrations(dependencies: SettingServiceDependencies = {}): {
  service: ISettingService;
  setWorkspaceProjection: (
    reader: (settings: AppSettings) => Promise<WorkspaceSettingsProjection>,
  ) => void;
  prepareLegacyAccountConnections: (
    resolveOrganization: (connection: LegacyTeamConnection) => Promise<string | null>,
  ) => Promise<readonly ProviderFamilyDomain[]>;
} {
  // Reason: reading HOME dynamically on every IO would let old async projections write into a later instance's directory.
  // Taking the value at instance creation supports tests/Host injection and keeps reads, file locks and replacement always from the same source.
  const settingsFile = join(resolveUserHomeDir(), ".spark", "v2", "setting.json");
  // The personalization instructions file is the same as settingsFile: taken at instance creation, so reads and writes always share a source.
  const userInstructionsFile = getAgentUserInstructionsFilePath();
  // Fix reason (review CR-01): atomicWriteText only guarantees a single replacement is complete, not the commit order of multiple saves;
  // under slow IO an old write's rename can land after a new write and overwrite the saved new content with old content. Writes of
  // personalization instructions must be queued FIFO in-process (components enqueue in draft age order, the queue tail is the newest content), with cross-instance writes
  // backstopped by a file lock; reads drain the queue first, so reopening right after a save never reads old content.
  let userInstructionsWriteQueue: Promise<unknown> = Promise.resolve();
  const enqueueUserInstructionsWrite = <T>(write: () => Promise<T>): Promise<T> => {
    const queued = userInstructionsWriteQueue.then(write, write);
    userInstructionsWriteQueue = queued.catch(() => {});
    return queued;
  };
  const getSettingsFile = () => settingsFile;
  const getSettingsDir = () => dirname(settingsFile);
  const readSettingsWithMeta = () => readSettingsWithMetaAt(settingsFile);
  const readSettings = async () => (await readSettingsWithMeta()).settings;
  const writeSettings = (
    settings: AppSettings,
    shouldCommit?: () => boolean,
    enterCommitPhase?: () => void,
    commitAccountSelection?: boolean,
  ) =>
    writeSettingsAt(settingsFile, settings, shouldCommit, enterCommitPhase, commitAccountSelection);
  let updateQueue = Promise.resolve();
  let writeQueueGeneration = 0;
  let workspaceProjection:
    | ((settings: AppSettings) => Promise<WorkspaceSettingsProjection>)
    | undefined;
  const projectSettings = async (settings: AppSettings): Promise<AppSettings> =>
    workspaceProjection
      ? appSettingsSchema.parse({ ...settings, ...(await workspaceProjection(settings)) })
      : settings;

  const enqueueSettingsWrite = async (
    runUpdate: (shouldCommit: () => boolean, enterCommitPhase: () => void) => Promise<void>,
  ) => {
    const runCurrentUpdate = async () => {
      const currentGeneration = ++writeQueueGeneration;
      const shouldCommit = () => currentGeneration === writeQueueGeneration;
      await mkdir(getSettingsDir(), { recursive: true });
      // Main's window size and the Host's remote directories save the same file concurrently. Locking only the rename would let the later writer
      // overwrite the other's fields with an old snapshot read outside the lock; the transaction must re-read, merge and commit inside the lock.
      return withAtomicFileLock(getSettingsFile(), () =>
        withSettingsWriteQueueTimeout(
          (enterCommitPhase) => runUpdate(shouldCommit, enterCommitPhase),
          () => {
            if (writeQueueGeneration === currentGeneration) {
              writeQueueGeneration += 1;
            }
          },
        ),
      );
    };
    const queued = updateQueue.then(
      () => runCurrentUpdate(),
      () => runCurrentUpdate(),
    );
    updateQueue = queued.catch(() => {});
    await queued;
  };

  const service: ISettingService = {
    async get(): Promise<AppSettings> {
      // After a setting switch a Session may be created or cold-resumed immediately; if the read overtook an already-queued write,
      // the runtime would pin the old switch value. Wait for the existing write queue first so the startup preference read sees the committed choice.
      await updateQueue;
      const result = await readSettingsWithMeta();
      const projected = await projectSettings(result.settings);
      if (
        !result.needsMigrationPersist &&
        JSON.stringify(projected) === JSON.stringify(result.settings)
      ) {
        return projected;
      }

      await enqueueSettingsWrite(async (shouldCommit, enterCommitPhase) => {
        const latest = await readSettingsWithMeta();
        const projected = await projectSettings(latest.settings);
        if (
          !latest.needsMigrationPersist &&
          JSON.stringify(projected) === JSON.stringify(latest.settings)
        ) {
          return;
        }

        // Initialization reason: legacy settings may have persisted defaults whose source cannot be told apart; after upgrade migrate once uniformly by schema.
        // The migration write must go through updateQueue and re-read the latest file inside the queue, to avoid overwriting other settings saved concurrently.
        await writeSettings(projected, shouldCommit, enterCommitPhase);
      });

      return readSettings();
    },

    async update(patch: Partial<AppSettings>, expectedAccountSettings): Promise<void> {
      const runUpdate = async (shouldCommit: () => boolean, enterCommitPhase: () => void) => {
        const validatedPatch = appSettingsPatchSchema.parse(normalizeSettingsPatch(patch));
        const current = await readSettings();
        // Reason: the full connection map comes from a read-modify-write snapshot; any unversioned writer could bypass the CAS of other windows.
        const writesConnections = Object.hasOwn(patch, "providerFamilyConnectionSelections");
        if (
          writesConnections &&
          expectedAccountSettings?.providerFamilyDomainUpdatedAt === undefined
        ) {
          throw new Error("Account connection CAS required");
        }
        if (expectedAccountSettings) {
          // The user may have switched manually during the account query. Validate inside the same write queue; do not rely on the caller reading first and writing after.
          const expected = appSettingsPatchSchema.parse(expectedAccountSettings);
          if (
            current.providerFamilyDomain !== expected.providerFamilyDomain ||
            // Reason: when another window re-selects the same identity the map value is unchanged; an old rollback must still be rejected by operation version.
            (expected.providerFamilyDomainUpdatedAt !== undefined &&
              (current.providerFamilyDomainUpdatedAt ?? 0) !==
                expected.providerFamilyDomainUpdatedAt) ||
            JSON.stringify(current.providerFamilyConnectionSelections ?? {}) !==
              JSON.stringify(expected.providerFamilyConnectionSelections ?? {})
          ) {
            throw new Error("Account connection settings changed");
          }
        }
        const merged = appSettingsSchema.parse({
          ...current,
          ...validatedPatch,
        });

        if (writesConnections) {
          // Even with the same selected value it counts as a new operation; the version is guaranteed monotonically increasing by the same write lock.
          merged.providerFamilyDomainUpdatedAt = Math.max(
            validatedPatch.providerFamilyDomainUpdatedAt ?? Date.now(),
            (current.providerFamilyDomainUpdatedAt ?? 0) + 1,
          );
        }

        // After opening a workspace, recentProjects and lastWorkspaceSession are written almost simultaneously.
        // Previously both updates overwrote the file based on their own stale read of settings,
        // so the later patch wiped out the previous field wholesale, and the session could not be restored on the next startup.
        // Writes are serialized here so each patch merges on top of the latest state actually persisted by the previous one.
        if (merged.recentProjects) {
          merged.recentProjects = [...new Set(merged.recentProjects)].slice(0, MAX_RECENT_PROJECTS);
        }

        await writeSettings(
          await projectSettings(merged),
          shouldCommit,
          enterCommitPhase,
          Object.hasOwn(patch, "providerFamilyConnectionSelections"),
        );
      };

      await enqueueSettingsWrite(runUpdate);
    },

    async updateDataBaseDir(newDir: string | undefined): Promise<void> {
      const currentBaseDir = getDataBaseDir();
      const targetBaseDir = newDir?.trim() || homedir();
      const validation = validateDataBaseDirTarget(targetBaseDir);
      if (!validation.ok) {
        // The Windows install directory is managed by the installer/auto-update; putting .spark/v2 in it may get it overwritten on upgrade.
        // Intercept at the service layer before migrating, so UI entry changes or RPC calls cannot bypass the frontend check.
        const error = new Error(`${validation.code}: ${validation.forbiddenDir}`);
        (error as Error & { code: string }).code = validation.code;
        throw error;
      }

      if (currentBaseDir !== targetBaseDir) {
        log("copying data directory from", currentBaseDir, "to", targetBaseDir);
        await copyDataDirectory(currentBaseDir, targetBaseDir);
        // Fix reason (ZCT-2120723935487688704): since 3.18.0 the credential key is stored in the system store with one entry per credential file path,
        // copying only credentials.json leaves the new root without a matching entry, so after restart the user is logged out and cannot log in again.
        // It must be registered before saving the new path; on failure throw directly and leave the path unchanged.
        await dependencies.shareCredentialKeyWithDataRoot?.(targetBaseDir);
        log("data directory copy done");
      }

      await this.update({ dataBaseDir: newDir });
    },

    async getUserInstructions(): Promise<{ content: string; filePath: string }> {
      // Reads wait for accepted writes to drain: after saving and immediately reopening the partition, old content must not be taken as the baseline.
      await userInstructionsWriteQueue;
      try {
        const content = await readFile(userInstructionsFile, "utf8");
        return { content, filePath: userInstructionsFile };
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          (error as { code?: string }).code === "ENOENT"
        ) {
          // A missing file is equivalent to no personalization instructions configured, not an error.
          return { content: "", filePath: userInstructionsFile };
        }
        throw error;
      }
    },

    async saveUserInstructions(content: string): Promise<{ filePath: string }> {
      // Final validation uses the shared constant consistent with the CLI read, preventing other RPC callers from bypassing the UI to write oversized content
      // (the Agent reads only the first 100KB, and saving beyond that would make users think all of it takes effect).
      if (Buffer.byteLength(content, "utf8") > USER_INSTRUCTIONS_MAX_BYTES) {
        const error = new Error(`user instructions exceed ${USER_INSTRUCTIONS_MAX_BYTES} bytes`);
        (error as Error & { code: string }).code = USER_INSTRUCTIONS_TOO_LARGE_ERROR_CODE;
        throw error;
      }
      await enqueueUserInstructionsWrite(async () => {
        // Fix reason (review CR-01 regression): acquireFileLock creates the lock file with mkdir(lockFile) without recursive,
        // and when the parent directory ~/.spark does not exist it throws ENOENT; the directory must be created before taking the lock,
        // otherwise the first save (directory not yet existing) fails forever.
        maybeThrowInjectedFsFault({ operation: "mkdir", path: dirname(userInstructionsFile) });
        await mkdir(dirname(userInstructionsFile), { recursive: true });
        await withAtomicFileLock(userInstructionsFile, async () => {
          maybeThrowInjectedFsFault({ operation: "writeFile", path: userInstructionsFile });
          // Fix reason (review CR-01 permissions): atomicWriteText's temp file carries no mode, and after the rename swaps the inode
          // an existing 0600 file is loosened to the umask default (commonly 0644), readable by other accounts on the same machine.
          // Private writes are fixed at 0600, which only tightens and never loosens permissions.
          await atomicWritePrivateTextFile(userInstructionsFile, content);
        });
      });
      return { filePath: userInstructionsFile };
    },
  };

  let inFlight: Promise<readonly ProviderFamilyDomain[]> | null = null;
  let migrationComplete = false;
  return {
    service,
    setWorkspaceProjection(reader) {
      if (workspaceProjection) throw new Error("settings.workspace-projection-already-bound");
      workspaceProjection = reader;
    },
    prepareLegacyAccountConnections(resolveOrganization) {
      // Once the import is complete, do not re-read the migration file on every request authentication. Restoring an old backup requires restarting the Host.
      if (migrationComplete) return Promise.resolve([]);
      if (inFlight) return inFlight;
      const run = async (): Promise<readonly ProviderFamilyDomain[]> => {
        await service.get();
        const original = await readLegacyAccountConnectionSettingsFile(getSettingsFile());
        const incomplete = readIncompleteLegacyTeamConnections(original);
        if (incomplete.length === 0) return [];
        // The network is outside the write queue: proxy settings reads and user actions can continue, forming no get -> HTTP -> get loop.
        const resolved = await Promise.all(
          incomplete.map(async (connection) => ({
            ...connection,
            organizationId: await resolveOrganization(connection).catch(() => null),
          })),
        );
        await enqueueSettingsWrite(async (shouldCommit, enterCommitPhase) => {
          const latest = await readLegacyAccountConnectionSettingsFile(getSettingsFile());
          // Only verify the migration inputs, so ordinary language/window setting changes do not lose a valid result nor override the user's new account intent.
          if (
            Object.hasOwn(latest, "providerFamilyConnectionSelections") ||
            latest.providerFamilyDomain !== original.providerFamilyDomain ||
            JSON.stringify(retainLegacyAccountConnectionFields(latest)) !==
              JSON.stringify(retainLegacyAccountConnectionFields(original))
          )
            return;
          if (resolved.some((entry) => !entry.organizationId?.trim())) return;
          const migrated = appSettingsSchema.parse(migrateLegacyAccountConnectionSettings(latest));
          const selections: ProviderFamilyConnectionSelectionSettings = {
            ...migrated.providerFamilyConnectionSelections,
          };
          for (const { family, productId, projectId, organizationId } of resolved) {
            selections[family] = {
              kind: "team-coding-plan",
              productId,
              projectId,
              organizationId: organizationId!.trim(),
            };
          }
          await writeSettings(
            await projectSettings({ ...migrated, providerFamilyConnectionSelections: selections }),
            shouldCommit,
            enterCommitPhase,
            true,
          );
        });
        return readIncompleteLegacyTeamConnections(
          await readLegacyAccountConnectionSettingsFile(getSettingsFile()),
        ).map((entry) => entry.family);
      };
      const pending = run();
      inFlight = pending;
      void pending.then(
        (unresolved) => {
          migrationComplete = unresolved.length === 0;
          if (inFlight === pending) inFlight = null;
        },
        () => {
          if (inFlight === pending) inFlight = null;
        },
      );
      return pending;
    },
  };
}
