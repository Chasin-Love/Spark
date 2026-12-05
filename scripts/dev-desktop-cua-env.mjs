import { join } from "node:path";

export const WINDOWS_CUA_DEV_ROOT_ENV = "SPARK_CUA_DEV_ROOT";

/**
 * The producer's position inside the workspace relative to the repo root. Windows runtime resolution requires DEV_ROOT to be a physical directory
 * (root must not be a symlink/junction), and packages/spark-cua is a real directory inside the checkout, satisfying that constraint.
 */
export const WINDOWS_CUA_PRODUCER_SEGMENTS = ["packages", "zcode-cua"];

/**
 * The CUA runtime root that a standard dev start binds on Windows.
 *
 * Fix rationale, 2026-08-18: macOS `pnpm dev:desktop` binds SPARK_CUA_BUNDLED_HELPER_APP_PATH
 * to the Helper.app built from this checkout, working out of the box; Windows used to inject nothing, so host fell through to the
 * product branch and read process.resourcesPath - which under dev is node_modules/electron/dist/resources,
 * containing only default_app.asar and no tools/cua-helper, so resolution inevitably failed with invalid-runtime-manifest.
 * As a result, computer use on a standard Windows dev start was permanently unavailable and depended on the developer remembering to set
 * SPARK_CUA_DEV_ROOT. This fills in the same principle macOS already had: bind by default to this checkout's workspace
 * producer (packages/spark-cua, same source as the product build).
 *
 * An explicit SPARK_CUA_DEV_ROOT from the developer (e.g. pointing at their own zcode-cua source checkout) is always respected
 * its value, never overriding it; this only fills the default and does not change the runtime side's existing boundary of "only honoring SPARK_CUA_DEV_ROOT".
 */
export function resolveDevDesktopWindowsCuaEnv({ platform, repoRoot, env }) {
  if (platform !== "win32") return {};
  if (typeof repoRoot !== "string" || !repoRoot.trim()) {
    throw new Error("[dev-desktop-cua-env] repoRoot is required to resolve the Windows CUA root");
  }
  if (!env || typeof env !== "object") {
    throw new Error("[dev-desktop-cua-env] env is required to resolve the Windows CUA root");
  }
  // The runtime side likewise treats pure whitespace as unconfigured; keep that consistent here, so "   " neither enables the override nor grants the default.
  if (env[WINDOWS_CUA_DEV_ROOT_ENV]?.trim()) return {};
  return { [WINDOWS_CUA_DEV_ROOT_ENV]: join(repoRoot, ...WINDOWS_CUA_PRODUCER_SEGMENTS) };
}
