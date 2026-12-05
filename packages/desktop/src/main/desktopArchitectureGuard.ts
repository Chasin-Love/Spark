import type { BrowserWindow, NativeImage } from "electron";
import {
  DEFAULT_SPARK_ENDPOINT_ORIGIN,
  buildSparkEndpointUrls,
  type Locale,
} from "@spark/shared";

export interface ArchitectureMismatch {
  /** The currently running binary's architecture, e.g. x64. */
  binaryArch: string;
  /** The recommended native architecture to install; translated runs currently only fall back to arm64. */
  nativeArch: string;
}

export interface DetectArchitectureMismatchOptions {
  platform?: NodeJS.Platform;
  binaryArch?: string;
  /**
   * Electron's app.runningUnderARM64Translation:
   * true when an x64/x86 install package runs translated on arm64 hardware
   * (Rosetta on macOS, Windows on ARM). This is exactly the typical "wrong architecture installed" scenario.
   */
  runningUnderARM64Translation?: boolean;
}

/**
 * Judge whether the current process runs under the "wrong architecture".
 *
 * Why runningUnderARM64Translation is authoritative instead of directly comparing process.arch and os.arch():
 * when Node runs an x64 package on Apple Silicon, os.arch() also returns "x64" (transparently translated by Rosetta),
 * so comparing the two alone cannot spot the difference. The translation flag is the only reliable signal.
 */
export function detectArchitectureMismatch(
  options: DetectArchitectureMismatchOptions = {},
): ArchitectureMismatch | null {
  const platform = options.platform ?? process.platform;
  const binaryArch = options.binaryArch ?? process.arch;
  const translated = options.runningUnderARM64Translation ?? false;

  if (!translated) {
    return null;
  }
  // Only macOS / Windows have ARM64 translated runs; other platforms pass directly, avoiding false positives.
  if (platform !== "darwin" && platform !== "win32") {
    return null;
  }

  return { binaryArch, nativeArch: "arm64" };
}

export function resolveArchitectureDownloadUrl(
  locale: Locale,
  endpointOrigin = DEFAULT_SPARK_ENDPOINT_ORIGIN,
): string {
  // Consistent with external links like the changelog: route to the official download page by app language.
  const origin = buildSparkEndpointUrls(endpointOrigin).origin;
  return locale === "zh-CN" ? `${origin}/cn` : `${origin}/en`;
}

interface ArchitectureMismatchDialogText {
  title: string;
  message: string;
  detail: string;
  downloadButton: string;
  dismissButton: string;
}

export function formatArchitectureMismatchDialogText(
  mismatch: ArchitectureMismatch,
  locale: Locale,
): ArchitectureMismatchDialogText {
  const isZh = locale === "zh-CN";
  if (isZh) {
    return {
      title: "Architecture mismatch",
      message: "The installed version does not match this computer",
      detail:
        `You are running the ${mismatch.binaryArch} build, but this computer is ${mismatch.nativeArch} (Apple silicon). ` +
        `It runs through system translation, which is slower and uses more power.

` +
        `For the best performance, download and install the native ${mismatch.nativeArch} build.`,
      downloadButton: "Go to download",
      dismissButton: "Not now",
    };
  }

  return {
    title: "Architecture Mismatch",
    message: "The installed build does not match your machine",
    detail:
      `You are running the ${mismatch.binaryArch} build, but this machine is ${mismatch.nativeArch}. ` +
      `It is currently running through system translation, which is slower and less power-efficient.\n\n` +
      `Please download and install the native ${mismatch.nativeArch} build for the best performance.`,
    downloadButton: "Download",
    dismissButton: "Not now",
  };
}

export interface ArchitectureGuardLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
}

/**
 * Check at startup whether the architecture matches; if the user installed a wrong-architecture version, prompt them to download the native one.
 * Non-blocking: the prompt opens asynchronously after detection, without holding up the main UI.
 */
export async function maybeWarnArchitectureMismatch(options: {
  locale: Locale;
  logger: ArchitectureGuardLogger;
  parentWindow?: BrowserWindow | null;
  icon?: NativeImage;
}): Promise<void> {
  const { app, dialog, shell } = await import("electron");

  const mismatch = detectArchitectureMismatch({
    runningUnderARM64Translation: app.runningUnderARM64Translation,
  });
  if (!mismatch) {
    return;
  }

  options.logger.warn(
    `[architecture] Architecture mismatch detected: running ${mismatch.binaryArch}, this computer is ${mismatch.nativeArch} (translated)`,
  );

  const text = formatArchitectureMismatchDialogText(mismatch, options.locale);
  const dialogOptions = {
    type: "warning" as const,
    buttons: [text.downloadButton, text.dismissButton],
    defaultId: 0,
    cancelId: 1,
    title: text.title,
    message: text.message,
    detail: text.detail,
    ...(options.icon && !options.icon.isEmpty() ? { icon: options.icon } : {}),
  };

  const { response } =
    options.parentWindow && !options.parentWindow.isDestroyed()
      ? await dialog.showMessageBox(options.parentWindow, dialogOptions)
      : await dialog.showMessageBox(dialogOptions);

  if (response === 0) {
    const url = resolveArchitectureDownloadUrl(options.locale);
    options.logger.info(`[architecture] The user chose to go to the download: ${url}`);
    await shell.openExternal(url);
  }
}
