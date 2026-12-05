import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

/**
 * Resolve a local Chromium-kernel browser usable by Playwright mobile web cases.
 *
 * Fix reason: mobile web cases default to `channel: "chrome"`, and Playwright only looks for Chrome under the current user's
 * LOCALAPPDATA and Program Files. The Windows CI runner runs as LocalSystem,
 * has no Chrome installed, and the case directly reports "Chromium distribution 'chrome' is not found".
 * Windows-bundled Edge has the same Chromium kernel as Chrome and can serve as an equivalent mobile web host;
 * the fallback applies only on Windows when not explicitly configured, macOS/Linux keep the original Chrome channel.
 */
export function resolveWindowsE2EMobileBrowserExecutable(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const roots = [env.LOCALAPPDATA, env.PROGRAMFILES, env["PROGRAMFILES(X86)"]].filter(
    (root): root is string => Boolean(root?.trim()),
  );
  const candidates = [
    ...roots.map((root) => join(root, "Google", "Chrome", "Application", "chrome.exe")),
    ...roots.map((root) => join(root, "Microsoft", "Edge", "Application", "msedge.exe")),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * The browser source and child process environment for mobile web cases' `chromium.launch`.
 *
 * Fix reason: wdio changes USERPROFILE to the isolated HOME; Windows Chrome inheriting it reports "DevTools remote
 * debugging requires a non-default data directory" and exits right at startup (reproduced locally in APD11), while the VP13 mobile case
 * starts normally after restoring USERPROFILE. The browser child process restores the real system user directory; the rest of the environment is unchanged.
 */
export function e2eMobileBrowserLaunchOptions(env: NodeJS.ProcessEnv = process.env) {
  const executablePath = env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE?.trim();
  return {
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    env: {
      ...env,
      ...(process.platform === "win32" ? { USERPROFILE: userInfo().homedir } : {}),
    } as Record<string, string>,
  };
}
