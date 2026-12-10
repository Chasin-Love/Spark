import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setDataBaseDir } from "@spark/services/node";
import { SPARK_CREDENTIALS_FILE_ENV } from "@spark/shared/credential-security";

export function resolveBootstrapSettingsFile(homePath: string = homedir()): string {
  return join(homePath, ".spark", "v2", "setting.json");
}

export function extractBootstrapDataBaseDir(rawValue: unknown): string | null {
  if (!rawValue || typeof rawValue !== "object") {
    return null;
  }

  const dataBaseDir = (rawValue as { dataBaseDir?: unknown }).dataBaseDir;
  if (typeof dataBaseDir !== "string") {
    return null;
  }

  const trimmed = dataBaseDir.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readBootstrapDataBaseDirFromDisk(
  settingsFile: string = resolveBootstrapSettingsFile(),
): string | null {
  if (!existsSync(settingsFile)) {
    return null;
  }

  try {
    const raw = readFileSync(settingsFile, "utf-8");
    return extractBootstrapDataBaseDir(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function applyEarlyDataBaseDirBootstrap(): string | null {
  // Bug cause (review CR-01): SPARK_CREDENTIALS_FILE is Source Server Core's process assembly, and credential path resolution
  // prefers it. When Desktop starts from a shell / launchctl environment with that variable set, Main cipher, Host credential service
  // and Agent would all switch wholesale to the externally specified credential store (e.g. Server's own store). Desktop is not a legitimate source of that variable;
  // delete it once before any credential reader/writer is created and before the Host fork, so Main, Host and Agent all use only the Desktop data root.
  delete process.env[SPARK_CREDENTIALS_FILE_ENV];
  const dataBaseDir = readBootstrapDataBaseDirFromDisk();
  if (dataBaseDir) {
    // Inject dataBaseDir early at startup, avoiding logger / crashReporter building directories under the default HOME first,
    // which would leave logs and crash dumps split across two path sets after a later switch to a custom directory.
    setDataBaseDir(dataBaseDir);
  }
  return dataBaseDir;
}
