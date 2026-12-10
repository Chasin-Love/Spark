/* Path rules are maintained centrally: legacy task snapshots and provider config paths are still wrapped up here. */
import { lstatSync } from "node:fs";
import { cp } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, join, win32 } from "node:path";
import { homedir } from "node:os";
import { readAssignedCredentialsFile } from "@spark/shared/credential-security";
import {
  DATA_BASE_DIR_FORBIDDEN_WINDOWS_INSTALL_DIR_ERROR_CODE,
  SPARK_AGENT_RUNTIME,
} from "@spark/shared";

let _dataBaseDir: string | null = null;
export const SPARK_WINDOWS_APP_INSTALL_DIR_ENV = "SPARK_WINDOWS_APP_INSTALL_DIR";
const envDataBaseDir = process.env.SPARK_DATA_BASE_DIR?.trim() || null;
const defaultDataBaseDir = process.env.HOME?.trim() || homedir();

export interface DataBaseDirTargetValidationOptions {
  platform?: NodeJS.Platform | string;
  env?: Record<string, string | undefined>;
  appInstallDir?: string | null;
}

export type DataBaseDirTargetValidationResult =
  | { ok: true }
  | {
      ok: false;
      code: typeof DATA_BASE_DIR_FORBIDDEN_WINDOWS_INSTALL_DIR_ERROR_CODE;
      forbiddenDir: string;
    };

/** Set the base directory for app data (replaces homedir() prefix). */
export function setDataBaseDir(dir: string | null): void {
  _dataBaseDir = dir?.trim() || null;
}

/** Get the current base directory. Priority: setDataBaseDir() > env SPARK_DATA_BASE_DIR > homedir(). */
export function getDataBaseDir(): string {
  if (_dataBaseDir) return _dataBaseDir;
  if (envDataBaseDir) return envDataBaseDir;
  // Service instances start background refresh tasks; if HOME were read dynamically on every call,
  // after a test or the host switches the environment variable, an old instance could write data into the new instance's directory.
  return defaultDataBaseDir;
}

/** {dataBaseDir}/.spark */
export function getSparkDataRootDir(): string {
  return join(getDataBaseDir(), ".spark");
}

/** Real working directory shared by non-project conversations; default ~/.spark/workspace/default. */
export function getConversationWorkspaceDir(): string {
  return join(getSparkDataRootDir(), "workspace", "default");
}

/** {dataBaseDir}/.spark/v2 */
export function getAppConfigDir(): string {
  return join(getSparkDataRootDir(), "v2");
}

/**
 * The credentials file this process reads and writes; the single resolution entry for all credential readers and writers.
 * The process-assembled SPARK_CREDENTIALS_FILE wins (only a Source Server Core using its own credential store sets it,
 * and its Agent inherits it); otherwise {appConfigDir}/credentials.json. Read at call time, not cached at module load.
 */
export function getCredentialsFilePath(): string {
  return readAssignedCredentialsFile(process.env) ?? join(getAppConfigDir(), "credentials.json");
}

/**
 * Home resolution for the Agent-side user-level default instructions (personalization) file.
 * Must match the CLI adapter (apps/spark-cli/packages/adapters/src/context/index.ts,
 * resolveUserHomeDir) exactly: only HOME/USERPROFILE are honored. Must not switch to
 * SPARK_DATA_BASE_DIR (the CLI ignores it when reading this file) or SPARK_DESKTOP_HOME_DIR
 * (the agent child process does not honor it), otherwise the file the App writes and the file the Agent reads diverge.
 */
export function resolveAgentUserInstructionsHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const envHome = env.HOME?.trim() || env.USERPROFILE?.trim();
  return envHome && envHome.length > 0 ? envHome : homedir();
}

/** `{home}/.spark/AGENTS.md`: the single source-of-truth file for user-defined instructions (personalization). */
export function getAgentUserInstructionsFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveAgentUserInstructionsHomeDir(env), ".spark", "AGENTS.md");
}

function readEnvValue(env: Record<string, string | undefined>, key: string): string | undefined {
  const direct = env[key]?.trim();
  if (direct) {
    return direct;
  }

  const lowerKey = key.toLowerCase();
  for (const [candidateKey, value] of Object.entries(env)) {
    if (candidateKey.toLowerCase() !== lowerKey) {
      continue;
    }
    const trimmed = value?.trim();
    if (trimmed) {
      return trimmed;
    }
  }

  return undefined;
}

function normalizeWindowsComparablePath(pathValue: string): string | null {
  const trimmed = pathValue.trim();
  if (!trimmed) {
    return null;
  }

  const normalized = win32.normalize(trimmed).replace(/[\\/]+$/, "");
  if (!normalized) {
    return null;
  }

  return win32
    .resolve(normalized)
    .replace(/[\\/]+$/, "")
    .toLowerCase();
}

function isWindowsPathEqualOrInside(pathValue: string, rootValue: string): boolean {
  const normalizedPath = normalizeWindowsComparablePath(pathValue);
  const normalizedRoot = normalizeWindowsComparablePath(rootValue);
  if (!normalizedPath || !normalizedRoot) {
    return false;
  }

  return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}\\`);
}

function collectWindowsForbiddenAppInstallDirs(
  options: Required<Pick<DataBaseDirTargetValidationOptions, "env">> &
    Pick<DataBaseDirTargetValidationOptions, "appInstallDir">,
): string[] {
  const env = options.env;
  const programFiles = readEnvValue(env, "ProgramFiles");
  const programFilesX86 = readEnvValue(env, "ProgramFiles(x86)");
  const programW6432 = readEnvValue(env, "ProgramW6432");
  const localAppData = readEnvValue(env, "LOCALAPPDATA");
  const candidates = [
    options.appInstallDir,
    readEnvValue(env, SPARK_WINDOWS_APP_INSTALL_DIR_ENV),
    programFiles ? win32.join(programFiles, "Forge") : null,
    programFilesX86 ? win32.join(programFilesX86, "Forge") : null,
    programW6432 ? win32.join(programW6432, "Forge") : null,
    localAppData ? win32.join(localAppData, "Programs", "Forge") : null,
  ];
  const seen = new Set<string>();
  const result: string[] = [];

  for (const candidate of candidates) {
    const normalized =
      typeof candidate === "string" ? normalizeWindowsComparablePath(candidate) : null;
    if (!candidate || !normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(candidate);
  }

  return result;
}

export function validateDataBaseDirTarget(
  targetBaseDir: string,
  options: DataBaseDirTargetValidationOptions = {},
): DataBaseDirTargetValidationResult {
  if ((options.platform ?? process.platform) !== "win32") {
    return { ok: true };
  }

  for (const forbiddenDir of collectWindowsForbiddenAppInstallDirs({
    env: options.env ?? process.env,
    appInstallDir: options.appInstallDir ?? null,
  })) {
    if (isWindowsPathEqualOrInside(targetBaseDir, forbiddenDir)) {
      return {
        ok: false,
        code: DATA_BASE_DIR_FORBIDDEN_WINDOWS_INSTALL_DIR_ERROR_CODE,
        forbiddenDir,
      };
    }
  }

  return { ok: true };
}

export function getExportLogStageDir(): string {
  return join(getSparkDataRootDir(), "export-log-stage");
}

export function getExportLogDir(): string {
  return join(getSparkDataRootDir(), "export-log");
}

export function getFeedbackRootDir(): string {
  return join(getSparkDataRootDir(), "feedback");
}

export function getFeedbackAttachmentDir(): string {
  return join(getFeedbackRootDir(), "attachments");
}

export function getFeedbackLogArchiveDir(): string {
  return join(getFeedbackRootDir(), "logs");
}

export function getGitCheckpointIndexRootDir(): string {
  return join(getSparkDataRootDir(), "git-checkpoint-index");
}

/** ~/.spark/v2/tasks-index.sqlite */
export function getTasksIndexDatabasePath(): string {
  return join(getAppConfigDir(), "tasks-index.sqlite");
}

/** Workspace-level identity key: remote prefers workspaceIdentity, local falls back to workspacePath. */
function getWorkspaceKey(workspacePath: string, workspaceIdentity?: string): string {
  return workspaceIdentity?.trim() || workspacePath;
}

/** Consistent with Spark session persistence: use the first 12 hex chars of the workspaceKey SHA-256 */
export function getWorkspaceHash(workspacePath: string, workspaceIdentity?: string): string {
  return createHash("sha256")
    .update(getWorkspaceKey(workspacePath, workspaceIdentity))
    .digest("hex")
    .slice(0, 12);
}

/** ~/.spark/v2/sessions/{workspaceHash} */
function getTaskSessionDir(workspacePath: string, workspaceIdentity?: string): string {
  return join(getAppConfigDir(), "sessions", getWorkspaceHash(workspacePath, workspaceIdentity));
}

/** ~/.spark/v2/sessions/{workspaceHash}/{taskId}.json */
export function getLegacyTaskSessionSnapshotPath(
  workspacePath: string,
  taskId: string,
  workspaceIdentity?: string,
): string {
  return join(getTaskSessionDir(workspacePath, workspaceIdentity), `${taskId}.json`);
}

/** ~/.spark/v2/sessions/{workspaceHash}/{taskId}.deleted.json */
export function getLegacyDeletedTaskSessionSnapshotPath(
  workspacePath: string,
  taskId: string,
  workspaceIdentity?: string,
): string {
  return join(getTaskSessionDir(workspacePath, workspaceIdentity), `${taskId}.deleted.json`);
}

/**
 * Config directory of GLM (the only agent provider): ~/.spark/cli.
 * Bugfix: GLM config now reads/writes the new forge-cli global config directory directly, without workspace isolation,
 * to avoid config drift between workspaces on the same machine.
 */
export function getProviderWorkspaceConfigDir(): string {
  return SPARK_AGENT_RUNTIME.nativeConfigDir
    ? join(getDataBaseDir(), SPARK_AGENT_RUNTIME.nativeConfigDir)
    : join(getDataBaseDir(), ".spark", "cli");
}

/**
 * Copy the .spark/v2 data directory from one base dir to another.
 * Excludes setting.json and its transient atomic-write siblings — bootstrap
 * state must only live at the default homedir location.
 */
export async function copyDataDirectory(oldBaseDir: string, newBaseDir: string): Promise<void> {
  const oldDir = join(oldBaseDir, ".spark", "v2");
  const newDir = join(newBaseDir, ".spark", "v2");
  await cp(oldDir, newDir, {
    recursive: true,
    force: false,
    filter: (source) => {
      const sourceName = basename(source);
      if (sourceName === "setting.json" || sourceName.startsWith("setting.json.")) {
        // setting.json.lock and setting.json.*.tmp are briefly created/deleted by atomic writes,
        // and a lock that disappears mid-copy scan triggers ENOENT and fails the data-directory migration.
        // These files are all bootstrap write intermediates and must not be migrated to the new data root.
        return false;
      }
      // In a non-elevated Windows environment fs.cp cannot copy symlinks (EPERM).
      // Skipping symlinks avoids fs.cp reporting EPERM in a non-elevated Windows environment.
      try {
        if (lstatSync(source).isSymbolicLink()) return false;
      } catch {
        // Let it through when lstat fails, and let cp handle it itself
      }
      return true;
    },
  });
}
