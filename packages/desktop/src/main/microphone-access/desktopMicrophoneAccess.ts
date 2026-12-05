import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type {
  MicrophoneAccessResetResult,
  MicrophoneAccessResult,
  MicrophoneSettingsTarget,
} from "@spark/shared";
import { PlatformChannels } from "@spark/shared";
import { app, ipcMain, shell, systemPreferences } from "electron";

const execFileAsync = promisify(execFile);
const SAFE_BUNDLE_ID = /^[A-Za-z0-9.-]+$/;

// Only the fixed addresses listed here may be opened; the renderer can only pick a target, never pass an arbitrary URL.
// Linux desktop environments have no unified settings page address, so no jump is offered (docs/chat/composer-voice-input.md).
const MICROPHONE_SETTINGS_URLS: Partial<
  Record<NodeJS.Platform, Record<MicrophoneSettingsTarget, string>>
> = {
  darwin: {
    privacy: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
    sound: "x-apple.systempreferences:com.apple.preference.sound?input",
  },
  win32: {
    privacy: "ms-settings:privacy-microphone",
    sound: "ms-settings:sound",
  },
};

export async function ensureMicrophoneAccess(
  platform: NodeJS.Platform = process.platform,
): Promise<MicrophoneAccessResult> {
  if (platform !== "darwin" && platform !== "win32") return "unsupported";
  const status = systemPreferences.getMediaAccessStatus("microphone");
  if (status === "granted") return "granted";
  if (platform === "darwin" && status === "not-determined") {
    return (await systemPreferences.askForMediaAccess("microphone")) ? "granted" : "denied";
  }
  // Windows' "unknown" / "not-determined" cannot prove denial; leave it to getUserMedia's real result.
  return status === "denied" || status === "restricted" ? "denied" : "unsupported";
}

/** The current App's bundle id, read from the running .app's Info.plist (TCC records authorization by it) */
async function readOwnBundleId(): Promise<string> {
  // process.execPath = <App>.app/Contents/MacOS/<executable>
  const plist = join(dirname(dirname(process.execPath)), "Info.plist");
  const { stdout } = await execFileAsync("/usr/libexec/PlistBuddy", [
    "-c",
    "Print :CFBundleIdentifier",
    plist,
  ]);
  const bundleId = stdout.trim();
  if (!SAFE_BUNDLE_ID.test(bundleId)) throw new Error(`invalid bundle id: ${bundleId}`);
  return bundleId;
}

/**
 * macOS "re-authorize" (docs/chat/composer-voice-input.md "permission onboarding floating layer").
 * Reason: the macOS microphone list has no "+", and after a user denial or a silent system denial, askForMediaAccess no longer prompts,
 * and Spark may not even be findable on the settings page. Reset only Spark's own record so the system prompts again; the user still has to click "Allow".
 * Whether a restart is needed is decided by the post-reset state, with no timing judgment.
 */
export async function resetMicrophoneAccess(logger: {
  warn: (...args: unknown[]) => void;
}): Promise<MicrophoneAccessResetResult> {
  if (process.platform !== "darwin") return "failed";
  const before = systemPreferences.getMediaAccessStatus("microphone");
  // Do not reset when already allowed (e.g. the user just turned it on in System Settings), avoiding deleting a valid authorization.
  if (before === "granted") return "granted";
  // An MDM restriction cannot be lifted by the user, so resetting is pointless.
  if (before === "restricted") return "failed";
  // Dev builds all share the unrenamed Electron bundle id com.github.Electron, TCC records by path, resetting by bundle id is ineffective,
  // and it would affect other projects, so tccutil runs only on packaged builds.
  if (app.isPackaged) {
    try {
      await execFileAsync("/usr/bin/tccutil", ["reset", "Microphone", await readOwnBundleId()]);
    } catch (error) {
      logger.warn(
        `[voice-input] reset microphone access failed error=${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return "failed";
    }
  }
  const status = systemPreferences.getMediaAccessStatus("microphone");
  if (status === "granted") return "granted";
  if (status === "not-determined") {
    return (await systemPreferences.askForMediaAccess("microphone")) ? "granted" : "denied";
  }
  // After a reset the current process still reads the old result: the prompt reappears only after a restart.
  return "restart-required";
}

export function registerDesktopMicrophoneIpcHandlers(logger: {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
}) {
  ipcMain.handle(PlatformChannels.MicrophoneAccess, async (): Promise<MicrophoneAccessResult> => {
    const result = await ensureMicrophoneAccess();
    logger.info(`[voice-input] microphone access platform=${process.platform} result=${result}`);
    return result;
  });
  // Resets serialize in the main process: multiple input boxes clicking "re-authorize" at once share one result,
  // without concurrently running tccutil and the system authorization request.
  let pendingReset: Promise<MicrophoneAccessResetResult> | null = null;
  ipcMain.handle(PlatformChannels.ResetMicrophoneAccess, () => {
    pendingReset ??= resetMicrophoneAccess(logger)
      .catch((error: unknown): MicrophoneAccessResetResult => {
        logger.warn(
          `[voice-input] reset microphone access error=${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return "failed";
      })
      .then((result) => {
        logger.info(
          `[voice-input] reset microphone access result=${result} packaged=${app.isPackaged}`,
        );
        return result;
      })
      .finally(() => {
        pendingReset = null;
      });
    return pendingReset;
  });
  ipcMain.handle(
    PlatformChannels.OpenMicrophoneSettings,
    async (_event, target: unknown): Promise<boolean> => {
      if (target !== "privacy" && target !== "sound") return false;
      const url = MICROPHONE_SETTINGS_URLS[process.platform]?.[target];
      if (!url) return false;
      try {
        await shell.openExternal(url);
        return true;
      } catch (error) {
        logger.warn(
          `[voice-input] open microphone settings failed target=${target} error=${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        return false;
      }
    },
  );
}
