import type { AboutPanelOptionsOptions, BrowserWindow, MessageBoxReturnValue } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { arch, hostname, platform, release, type, version as osVersion } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_LOCALE,
  toZhOrEnLocale,
  type Locale,
  SPARK_BUILD_TIME,
  SPARK_COMMIT,
  SPARK_ENV,
  SPARK_VERSION,
} from "@spark/shared";
import { createCustomAboutDialogHtml } from "./aboutWindow.js";

interface DesktopBuildMetadata {
  appVersion?: string;
  buildCommitId?: string;
  buildTime?: string;
  electronBuilderVersion?: string;
}

interface AboutSnapshot {
  appVersion: string;
  buildCommitId: string;
  buildTime: string;
  environment: string;
  electronVersion: string;
  electronBuilderVersion: string;
  chromiumVersion: string;
  nodeVersion: string;
  v8Version: string;
  osType: string;
  osPlatform: string;
  osRelease: string;
  osVersion: string;
  osArch: string;
  hostname: string;
}

interface AboutSnapshotOptions {
  appVersion?: string;
  buildMetadata?: DesktopBuildMetadata | null;
  environment?: string;
  runtimeVersions?: Pick<NodeJS.ProcessVersions, "electron" | "chrome" | "node" | "v8">;
  osInfo?: {
    type: string;
    platform: string;
    release: string;
    version: string;
    arch: string;
    hostname: string;
  };
}

const ABOUT_APPLICATION_NAME = "Spark Desktop App";
// The custom About content body is 256x280; a native window of the same size would push the content against the transparent window edge.
// Here the BrowserWindow gets extra breathing room for the background, so the real About does not look more cramped than the demo.
const ABOUT_WINDOW_WIDTH = 256;
const ABOUT_WINDOW_HEIGHT = 312;
// The About window bundles only Chinese and English; other UI languages use English (previously falling back to DEFAULT_LOCALE showed Chinese).
const ABOUT_MESSAGES: Record<
  "zh-CN" | "en-US",
  {
    aboutTitle: string;
    versionLabel: string;
    okButtonLabel: string;
    optimizedForAppleSilicon: string;
    copyright: (year: number) => string;
  }
> = {
  "zh-CN": {
    aboutTitle: "About Spark",
    versionLabel: "version",
    okButtonLabel: "OK",
    optimizedForAppleSilicon: "Optimized for Apple Silicon.",
    copyright: (year) => `Copyright © ${year} Spark.`,
  },
  "en-US": {
    aboutTitle: "About Spark",
    versionLabel: "version",
    okButtonLabel: "OK",
    optimizedForAppleSilicon: "Optimized for Apple Silicon.",
    copyright: (year) => `Copyright © ${year} Spark.`,
  },
};

function normalizeValue(value: string | undefined | null): string {
  if (typeof value !== "string") {
    return "unknown";
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : "unknown";
}

function normalizePackageVersion(version: string | undefined): string {
  const normalized = normalizeValue(version);
  return normalized === "unknown" ? normalized : normalized.replace(/^[^\d]*/, "") || normalized;
}

function getAboutMessages(locale: Locale): (typeof ABOUT_MESSAGES)["en-US"] {
  return ABOUT_MESSAGES[toZhOrEnLocale(locale)];
}

function readJsonFile<T>(filePath: string): T | null {
  if (!existsSync(filePath)) {
    return null;
  }

  try {
    return JSON.parse(readFileSync(filePath, "utf-8")) as T;
  } catch {
    return null;
  }
}

function resolveBuildMetadataPath(): string {
  return join(import.meta.dirname, "../metadata/build-meta.json");
}

export function readBuildMetadata(
  filePath = resolveBuildMetadataPath(),
): DesktopBuildMetadata | null {
  // Previously About read compile-time-injected constants directly, whose commit/time only represented the moment tsup ran.
  // Why: build and packaging run as separate steps, and the about inside the installer needs the "final artifact" unified metadata, not a snapshot of one compile sub-step.
  // Prefer the build-meta.json generated before packaging; fall back to compile-time constants only when the file is missing.
  return readJsonFile<DesktopBuildMetadata>(filePath);
}

function resolveElectronBuilderVersion(buildMetadata: DesktopBuildMetadata | null): string {
  if (buildMetadata?.electronBuilderVersion) {
    return normalizeValue(buildMetadata.electronBuilderVersion);
  }

  const packageJson = readJsonFile<{ devDependencies?: Record<string, string> }>(
    join(import.meta.dirname, "../../package.json"),
  );
  return normalizePackageVersion(packageJson?.devDependencies?.["electron-builder"]);
}

export function createAboutSnapshot(options: AboutSnapshotOptions = {}): AboutSnapshot {
  const buildMetadata = options.buildMetadata ?? null;
  const runtimeVersions = options.runtimeVersions ?? process.versions;
  const osInfo = options.osInfo ?? {
    type: type(),
    platform: platform(),
    release: release(),
    version: osVersion(),
    arch: arch(),
    hostname: hostname(),
  };

  return {
    appVersion: normalizeValue(options.appVersion ?? buildMetadata?.appVersion ?? SPARK_VERSION),
    buildCommitId: normalizeValue(buildMetadata?.buildCommitId ?? SPARK_COMMIT),
    buildTime: normalizeValue(buildMetadata?.buildTime ?? SPARK_BUILD_TIME),
    environment: normalizeValue(options.environment ?? SPARK_ENV),
    electronVersion: normalizeValue(runtimeVersions.electron),
    electronBuilderVersion: resolveElectronBuilderVersion(buildMetadata),
    chromiumVersion: normalizeValue(runtimeVersions.chrome),
    nodeVersion: normalizeValue(runtimeVersions.node),
    v8Version: normalizeValue(runtimeVersions.v8),
    osType: normalizeValue(osInfo.type),
    osPlatform: normalizeValue(osInfo.platform),
    osRelease: normalizeValue(osInfo.release),
    osVersion: normalizeValue(osInfo.version),
    osArch: normalizeValue(osInfo.arch),
    hostname: normalizeValue(osInfo.hostname),
  };
}

export function formatAboutDetail(snapshot: AboutSnapshot): string {
  return [
    `Version: ${snapshot.appVersion}`,
    `Commit: ${snapshot.buildCommitId}`,
    `Build Time: ${snapshot.buildTime}`,
    `Environment: ${snapshot.environment}`,
    "",
    `Electron: ${snapshot.electronVersion}`,
    `Electron Builder: ${snapshot.electronBuilderVersion}`,
    `Chromium: ${snapshot.chromiumVersion}`,
    `Node.js: ${snapshot.nodeVersion}`,
    `V8: ${snapshot.v8Version}`,
    "",
    `OS Type: ${snapshot.osType}`,
    `OS Platform: ${snapshot.osPlatform}`,
    `OS Release: ${snapshot.osRelease}`,
    `OS Version: ${snapshot.osVersion}`,
    `OS Arch: ${snapshot.osArch}`,
    `Hostname: ${snapshot.hostname}`,
  ].join("\n");
}

export function formatAboutCopyright(
  year = new Date().getFullYear(),
  locale: Locale = DEFAULT_LOCALE,
): string {
  return getAboutMessages(locale).copyright(year);
}

export function formatAboutOptimizationLine(
  snapshot: Pick<AboutSnapshot, "osPlatform" | "osArch">,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (snapshot.osPlatform === "darwin" && snapshot.osArch === "arm64") {
    return getAboutMessages(locale).optimizedForAppleSilicon;
  }

  return "";
}

export function createSystemAboutPanelOptions(
  snapshot: AboutSnapshot,
  year = new Date().getFullYear(),
  locale: Locale = DEFAULT_LOCALE,
): AboutPanelOptionsOptions {
  const messages = getAboutMessages(locale);
  const credits = formatAboutOptimizationLine(snapshot, locale);
  return {
    applicationName: ABOUT_APPLICATION_NAME,
    applicationVersion: `${messages.versionLabel} ${snapshot.appVersion}`,
    copyright: formatAboutCopyright(year, locale),
    // Design reason: the credits area of the macOS About Panel is the closest match to the hardware-optimization note position in the reference image.
    // Keep the info rendered by the system-level panel, avoiding a style split between a self-drawn window and the native About popup.
    ...(credits ? { credits } : {}),
  };
}

function resolveAboutIconPath(isPackaged: boolean): string {
  return isPackaged
    ? join(process.resourcesPath, "icon.png")
    : join(import.meta.dirname, "../../build/icon.png");
}

// The About window loads a data: URL, so the icon rides along as a data URL too.
// A missing icon must never break About: fall back to a fully transparent pixel.
const ABOUT_ICON_FALLBACK_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function readAboutIconDataUrl(iconPath: string): string {
  try {
    if (!existsSync(iconPath)) return ABOUT_ICON_FALLBACK_DATA_URL;
    return `data:image/png;base64,${readFileSync(iconPath).toString("base64")}`;
  } catch {
    return ABOUT_ICON_FALLBACK_DATA_URL;
  }
}

export async function showAboutDialog(
  parentWindow?: BrowserWindow,
  locale: Locale = DEFAULT_LOCALE,
): Promise<MessageBoxReturnValue> {
  const { app, BrowserWindow } = await import("electron");
  const snapshot = createAboutSnapshot({
    appVersion: app.getVersion(),
    buildMetadata: readBuildMetadata(),
  });
  const aboutMessages = getAboutMessages(locale);
  // Previously only macOS used the self-drawn About; Windows/Linux still used the native message box.
  // Why: the layout, icon, and button styles of each platform's native message box differ too much to reuse the macOS reference style.
  // A self-drawn modal is used uniformly, keeping About's branding and multilingual copy consistent across all three platforms.
  const iconPath = resolveAboutIconPath(app.isPackaged);
  const aboutWindow = new BrowserWindow({
    width: ABOUT_WINDOW_WIDTH,
    height: ABOUT_WINDOW_HEIGHT,
    parent: parentWindow && !parentWindow.isDestroyed() ? parentWindow : undefined,
    modal: Boolean(parentWindow && !parentWindow.isDestroyed()),
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    title: aboutMessages.aboutTitle,
    icon: existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  aboutWindow.setMenuBarVisibility(false);
  aboutWindow.once("ready-to-show", () => {
    aboutWindow.show();
  });
  void aboutWindow.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(
      createCustomAboutDialogHtml({
        applicationName: ABOUT_APPLICATION_NAME,
        appVersion: snapshot.appVersion,
        iconDataUrl: readAboutIconDataUrl(iconPath),
        copyright: formatAboutCopyright(undefined, locale),
        optimizationLine: formatAboutOptimizationLine(snapshot, locale),
        versionLabel: aboutMessages.versionLabel,
        okButtonLabel: aboutMessages.okButtonLabel,
      }),
    )}`,
  );
  return { response: 0, checkboxChecked: false };
}
