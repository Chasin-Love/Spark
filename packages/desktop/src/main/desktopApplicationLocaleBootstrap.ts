import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isLocale, resolvePersistedUiLocale } from "@spark/shared";
import type { Locale } from "@spark/shared";

/**
 * Same priority as settingService's resolveUserHomeDir: standalone Dev instances use SPARK_DESKTOP_HOME_DIR,
 * otherwise HOME / USERPROFILE. os.homedir() must not be used directly, or an isolated instance would read the real user's settings.
 */
function resolveBootstrapHomeDir(): string {
  const envHome =
    process.env.SPARK_DESKTOP_HOME_DIR?.trim() ||
    process.env.HOME?.trim() ||
    process.env.USERPROFILE?.trim();
  return envHome && envHome.length > 0 ? envHome : homedir();
}

export function resolveApplicationLocaleBootstrapSettingsFile(
  homePath: string = resolveBootstrapHomeDir(),
): string {
  return join(homePath, ".spark", "v2", "setting.json");
}

export function extractBootstrapApplicationLocale(rawValue: unknown): Locale | undefined {
  if (!rawValue || typeof rawValue !== "object" || Array.isArray(rawValue)) {
    return undefined;
  }
  // setting.json's uiLocale (falling back to the old field locale when missing) is the "actual UI language": with localePreference=system,
  // the renderer also writes the resolved system language back here, so Main does not need to resolve system early.
  // The old field locale is a compatibility downgrade holding only Chinese/English; resolvePersistedUiLocale must prefer the new field,
  // otherwise a ja/ru/ko user's first cold-start request would send X-Client-Language degraded to en-US.
  const locale = resolvePersistedUiLocale(rawValue as Record<string, unknown>);
  return isLocale(locale) ? locale : undefined;
}

/**
 * Synchronously read the persisted UI language at Main module load, as the initial value of currentApplicationLocale.
 *
 * Bug cause: currentApplicationLocale used to start as DEFAULT_LOCALE (zh-CN), assigned only after the async
 * settingService.get() completed in whenReady; while remote-control notification/status polling starts at module load,
 * so a user with UI language ja/ru/ko sent X-Client-Language=zh-CN on the first cold-start request.
 * setting.json is only a few KB, so the sync read's startup cost is negligible (same as the early bootstrap of dataBaseDir / hardware acceleration).
 * When the file does not exist (first launch) or the read fails, return undefined, and the caller settles on the system language after app ready.
 */
export function readBootstrapApplicationLocale(
  settingsFile: string = resolveApplicationLocaleBootstrapSettingsFile(),
): Locale | undefined {
  if (!existsSync(settingsFile)) {
    return undefined;
  }
  try {
    return extractBootstrapApplicationLocale(JSON.parse(readFileSync(settingsFile, "utf-8")));
  } catch {
    return undefined;
  }
}
