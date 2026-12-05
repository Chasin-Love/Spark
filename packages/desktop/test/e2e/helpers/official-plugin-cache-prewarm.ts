import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

/*
 * Official plugin cache prewarm (docs/testing/conversation-session-automatic-e2e-ci.md, "official plugin cache prewarm").
 *
 * Fix reason: every spec's beforeSession resets HOME. The CLI, on first handling a request, synchronously
 * seeds about 1100 official plugin files on the event loop, blocking 8-15s on Windows, with session/create queued behind it, so the first-send case's
 * "input box cleared" wait times out. Here the launcher seeds the template once with the same CLI, then copies it into each HOME
 * before Electron starts; once the CLI's seed marker check hits it does not rewrite, and business cases no longer pay the cold-start cost.
 */

const execFileAsync = promisify(execFile);
const OFFICIAL_PLUGIN_CACHE_SEGMENTS = [
  ".spark",
  "cli",
  "plugins",
  "cache",
  "zcode-plugins-official",
] as const;
const SEED_TIMEOUT_MS = 180_000;

function officialPluginCacheDir(homeDir: string): string {
  return join(homeDir, ...OFFICIAL_PLUGIN_CACHE_SEGMENTS);
}

/** Seed the official plugin cache in the template HOME with the CLI E2E actually launches; `plugin list` exits after completing the seed. */
export async function prepareOfficialPluginCacheTemplate(input: {
  cliEntryPoint: string;
  templateHome: string;
}): Promise<void> {
  await rm(input.templateHome, { force: true, recursive: true });
  await mkdir(input.templateHome, { recursive: true });
  await execFileAsync(process.execPath, [input.cliEntryPoint, "plugin", "list"], {
    env: {
      ...process.env,
      HOME: input.templateHome,
      USERPROFILE: input.templateHome,
      SPARK_DATA_BASE_DIR: input.templateHome,
      SPARK_DESKTOP_HOME_DIR: input.templateHome,
    },
    timeout: SEED_TIMEOUT_MS,
    windowsHide: true,
  });
  if (!existsSync(officialPluginCacheDir(input.templateHome))) {
    throw new Error(`官方插件缓存预热没有生成 cache 目录: ${input.templateHome}`);
  }
}

/** Copy the template cache into a new HOME; returns false when the template does not exist, and the CLI cold-seeds as usual. */
export async function installOfficialPluginCacheTemplate(input: {
  homeDir: string;
  templateHome: string;
}): Promise<boolean> {
  const source = officialPluginCacheDir(input.templateHome);
  if (!existsSync(source)) return false;
  await cp(source, officialPluginCacheDir(input.homeDir), { recursive: true });
  return true;
}
