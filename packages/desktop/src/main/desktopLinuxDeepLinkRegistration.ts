import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { installLinuxAppImageDesktopIconBestEffort } from "./desktopLinuxAppImageIcon.js";
import {
  runXdgCommand,
  XDG_COMMAND_TIMEOUT_MS,
  type LinuxDesktopCommandRunner,
  type LinuxDeepLinkRegistrationLogger,
} from "./desktopLinuxXdg.js";

const LINUX_DEEP_LINK_DESKTOP_FILE = "spark.desktop";
const LINUX_DEEP_LINK_MIME_TYPE = "x-scheme-handler/spark";
// The system-level entry name varies with install form: current deb/rpm/pacman generate spark.desktop from executableName (Preview:
// spark-preview.desktop), and historical versions generated zcode.desktop. All three are evidence of "system-installed",
// so the shadowing cleanup of the user-level zcode.desktop and the xdg-mime default target must cover every candidate.
const LINUX_SYSTEM_DESKTOP_FILE_CANDIDATES = [
  "spark.desktop",
  "spark-preview.desktop",
  "zcode.desktop",
];
// Ownership marker: identifies whether the user-level zcode.desktop was written by this app (every historical version carries this Comment line).
// New .desktop files carry the Spark marker. The `ZCode` marker is kept ONLY as a legacy
// recognizer so cleanup still owns files written by every historical version.
const LINUX_DESKTOP_ENTRY_OWNERSHIP_MARKER = "Comment=Spark Desktop App";
const LINUX_DESKTOP_ENTRY_LEGACY_OWNERSHIP_MARKER = "Comment=ZCode Desktop App";

type LinuxDesktopEnv = {
  APPIMAGE?: string;
  XDG_DATA_HOME?: string;
  XDG_DATA_DIRS?: string;
};

interface RegisterLinuxDeepLinkProtocolOptions {
  executablePath: string;
  homeDir: string;
  productName?: string;
  iconSourcePath?: string;
  env?: LinuxDesktopEnv;
  argv?: string[];
  logger: LinuxDeepLinkRegistrationLogger;
  runCommand?: LinuxDesktopCommandRunner;
  systemApplicationDirs?: string[];
}

interface LinuxDeepLinkCommand {
  executablePath: string;
  args: string[];
}

const APPIMAGE_DEEP_LINK_ARG_NAMES = new Set([
  "--no-sandbox",
  "--disable-gpu",
  "--disable-software-rasterizer",
]);

const APPIMAGE_DEEP_LINK_ARG_PREFIXES = [
  "--use-gl=",
  "--use-angle=",
  "--disable-features=",
  "--enable-features=",
];

export function resolveLinuxDeepLinkCommand(params: {
  env?: { APPIMAGE?: string };
  executablePath: string;
  argv?: string[];
}): LinuxDeepLinkCommand {
  const appImagePath = params.env?.APPIMAGE?.trim();
  if (!appImagePath) {
    return { executablePath: params.executablePath, args: [] };
  }

  return {
    executablePath: appImagePath,
    // The AppImage's `zcode://` callback gets launched a second time by xdg-open via the .desktop Exec.
    // The sandbox/GPU flags appended on a manual launch are not inherited automatically, and the second launch may crash before Electron initializes.
    // Only persist the allowlist flags that affect whether startup succeeds, avoiding hardcoding the deep link URL, debug port, or workspace path.
    args: resolveAppImageDeepLinkArgs(params.argv ?? []),
  };
}

function quoteDesktopExecPath(value: string): string {
  return `"${value.replace(/[\\"`$]/g, (match) => `\\${match}`)}"`;
}

function isAllowedAppImageDeepLinkArg(arg: string): boolean {
  return (
    APPIMAGE_DEEP_LINK_ARG_NAMES.has(arg) ||
    APPIMAGE_DEEP_LINK_ARG_PREFIXES.some((prefix) => arg.startsWith(prefix))
  );
}

function resolveAppImageDeepLinkArgs(argv: string[]): string[] {
  const args: string[] = [];
  const seen = new Set<string>();
  for (const arg of argv) {
    if (!isAllowedAppImageDeepLinkArg(arg) || seen.has(arg)) {
      continue;
    }
    seen.add(arg);
    args.push(arg);
  }
  return args;
}

function quoteDesktopExecToken(value: string): string {
  return quoteDesktopExecPath(value);
}

function formatDesktopExec(command: LinuxDeepLinkCommand): string {
  return [command.executablePath, ...command.args]
    .map(quoteDesktopExecToken)
    .concat("%U")
    .join(" ");
}

export function createLinuxDeepLinkDesktopEntry(params: {
  executablePath: string;
  args?: string[];
  productName?: string;
  iconName?: string;
}): string {
  const productName = params.productName ?? "Spark";
  const iconName = params.iconName ?? "spark";
  const command = {
    executablePath: params.executablePath,
    args: params.args ?? [],
  };
  return [
    "[Desktop Entry]",
    `Name=${productName}`,
    LINUX_DESKTOP_ENTRY_OWNERSHIP_MARKER,
    `Exec=${formatDesktopExec(command)}`,
    "Terminal=false",
    "Type=Application",
    `Icon=${iconName}`,
    "Categories=Development;",
    `MimeType=${LINUX_DEEP_LINK_MIME_TYPE};`,
    `StartupWMClass=${productName}`,
    "",
  ].join("\n");
}

export function resolveLinuxUserDataDir(params: {
  env?: { XDG_DATA_HOME?: string };
  homeDir: string;
}): string {
  const xdgDataHome = params.env?.XDG_DATA_HOME?.trim();
  return xdgDataHome || join(params.homeDir, ".local", "share");
}

export function resolveLinuxSystemApplicationDirs(env?: { XDG_DATA_DIRS?: string }): string[] {
  const raw = env?.XDG_DATA_DIRS?.trim();
  const entries = raw
    ? raw
        .split(":")
        .map((entry) => entry.trim())
        .filter(Boolean)
    : [];
  // The XDG spec default is /usr/local/share:/usr/share; an all-empty XDG_DATA_DIRS also falls back to the default.
  const dataDirs = entries.length > 0 ? entries : ["/usr/local/share", "/usr/share"];
  return dataDirs.map((dir) => join(dir, "applications"));
}

function findSystemLevelDesktopEntryPath(systemApplicationDirs: string[]): string | undefined {
  for (const dir of systemApplicationDirs) {
    for (const fileName of LINUX_SYSTEM_DESKTOP_FILE_CANDIDATES) {
      const candidate = join(dir, fileName);
      // Boundary: directories or corrupted paths must not count as valid system-level entries, or a pure AppImage user's
      // user-level registration would be wrongly suppressed by a pathological path. Only regular files participate in the shadowing check.
      try {
        if (statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // The path does not exist or cannot be stat'ed (permissions); skip this candidate directory.
      }
    }
  }
  return undefined;
}

function isOwnedDesktopEntry(path: string): boolean {
  try {
    const content = readFileSync(path, "utf8");
    // Strip \r and leading/trailing whitespace, tolerating CRLF line endings or extra whitespace from manual editors,
    // avoiding a cleanable leftover entry being misjudged as user-customized and left forever.
    return content
      .split("\n")
      .some((line) => {
        const normalized = line.replaceAll("\r", "").trim();
        return (
          normalized === LINUX_DESKTOP_ENTRY_OWNERSHIP_MARKER ||
          normalized === LINUX_DESKTOP_ENTRY_LEGACY_OWNERSHIP_MARKER
        );
      });
  } catch {
    return false;
  }
}

function removeOwnedUserDesktopEntry(
  desktopFilePath: string,
  logger: LinuxDeepLinkRegistrationLogger,
): void {
  if (!existsSync(desktopFilePath)) {
    return;
  }
  if (!isOwnedDesktopEntry(desktopFilePath)) {
    logger.warn("[deep-link] The Linux user-level zcode.desktop was not written by this app, keeping it without cleanup", {
      desktopFilePath,
    });
    return;
  }
  try {
    rmSync(desktopFilePath);
    logger.info("[deep-link] Cleaned the leftover user-level zcode.desktop and restored the system-level entry", {
      desktopFilePath,
    });
  } catch (error) {
    logger.warn("[deep-link] Failed to clean the leftover user-level zcode.desktop", { desktopFilePath, error });
  }
}

function resolveLinuxDeepLinkDesktopFilePath(dataDir: string): string {
  return join(dataDir, "applications", LINUX_DEEP_LINK_DESKTOP_FILE);
}

function writeFileIfChanged(path: string, content: string): boolean {
  if (existsSync(path) && readFileSync(path, "utf8") === content) {
    return false;
  }

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
  return true;
}

export function registerLinuxDeepLinkProtocol(options: RegisterLinuxDeepLinkProtocolOptions): void {
  const command = resolveLinuxDeepLinkCommand({
    env: options.env,
    executablePath: options.executablePath,
    argv: options.argv,
  });
  const dataDir = resolveLinuxUserDataDir({ env: options.env, homeDir: options.homeDir });
  const desktopFilePath = resolveLinuxDeepLinkDesktopFilePath(dataDir);
  const applicationsDir = dirname(desktopFilePath);
  const desktopEntry = createLinuxDeepLinkDesktopEntry({
    ...command,
    productName: options.productName,
  });
  let protocolRegistered = false;
  const runCommand = options.runCommand ?? runXdgCommand;

  // The user-level zcode.desktop always wins over the same-named system-level entry in XDG
  // resolution. After an rpm/deb install, the user-level entry an old AppImage wrote keeps shadowing the
  // system-level entry, and shortcuts and the `zcode://` deep link keep
  // pointing at the old AppImage (while the file exists) or break outright (after the file is deleted), until a new version is run once manually to overwrite it.
  // From now on, whenever a system-level entry with the same ID is detected:
  // - a system install form (rpm/deb) running: remove the leftover user-level entries this app wrote, and stop writing user-level;
  // - an AppImage running: stop writing user-level entries and user-level icons, avoiding the old AppImage shadowing the system install again.
  // A user's own handwritten zcode.desktop (no ownership marker) is unaffected and left untouched.
  const systemDesktopEntryPath = findSystemLevelDesktopEntryPath(
    options.systemApplicationDirs ?? resolveLinuxSystemApplicationDirs(options.env),
  );

  try {
    let changed = false;
    if (systemDesktopEntryPath) {
      options.logger.info("[deep-link] The Linux system-level desktop entry already exists", {
        systemDesktopEntryPath,
        desktopFilePath,
      });
      removeOwnedUserDesktopEntry(desktopFilePath, options.logger);
    } else {
      changed = writeFileIfChanged(desktopFilePath, desktopEntry);
    }
    // Running the AppImage directly does not reliably write a system desktop entry the way a deb package install does.
    // The deep link is the core chain for OAuth/payment/workspace opening, so the user-level protocol handler refresh must finish first;
    // icon installation is an optional enhancement, degrading independently after the core registration succeeds, avoiding widening the login-callback failure domain.
    const updateResult = runCommand("update-desktop-database", [applicationsDir]);
    // With a system install present the user-level entry has been cleaned up, and the default must point at the system entry's real filename (new packages:
    // spark.desktop / spark-preview.desktop, historical packages: zcode.desktop); still writing zcode.desktop
    // would point the x-scheme-handler default at an entry that has been deleted.
    const defaultDesktopFile = systemDesktopEntryPath
      ? basename(systemDesktopEntryPath)
      : LINUX_DEEP_LINK_DESKTOP_FILE;
    const defaultResult = runCommand("xdg-mime", [
      "default",
      defaultDesktopFile,
      LINUX_DEEP_LINK_MIME_TYPE,
    ]);

    if (defaultResult.status === 0) {
      protocolRegistered = true;
      options.logger.info("[deep-link] Linux user-level protocol registration succeeded", {
        desktopFilePath,
        executablePath: command.executablePath,
        args: command.args,
        changed,
        systemDesktopEntryPath,
      });
    } else {
      options.logger.warn("[deep-link] Linux user-level protocol registration failed", {
        desktopFilePath,
        executablePath: command.executablePath,
        args: command.args,
        status: defaultResult.status,
        signal: defaultResult.signal,
        timeoutMs: defaultResult.signal === "SIGTERM" ? XDG_COMMAND_TIMEOUT_MS : undefined,
        error: defaultResult.error?.message,
        stderr: defaultResult.stderr?.trim(),
      });
    }

    if (updateResult.error) {
      options.logger.warn("[deep-link] update-desktop-database is unavailable, skipped", {
        desktopFilePath,
        message: updateResult.error.message,
      });
    } else if (updateResult.signal === "SIGTERM") {
      options.logger.warn("[deep-link] update-desktop-database timed out, skipped", {
        desktopFilePath,
        timeoutMs: XDG_COMMAND_TIMEOUT_MS,
      });
    } else if (updateResult.status !== 0) {
      options.logger.warn("[deep-link] update-desktop-database failed, skipped", {
        desktopFilePath,
        status: updateResult.status,
        signal: updateResult.signal,
        stderr: updateResult.stderr?.trim(),
      });
    }
  } catch (error) {
    options.logger.warn("[deep-link] Linux user-level protocol registration error", {
      desktopFilePath,
      executablePath: command.executablePath,
      args: command.args,
      error,
    });
  }

  const iconInstallResult = systemDesktopEntryPath
    ? null
    : installLinuxAppImageDesktopIconBestEffort({
        dataDir,
        env: options.env,
        iconSourcePath: options.iconSourcePath,
        logger: options.logger,
        runCommand,
      });
  if (iconInstallResult) {
    options.logger.info("[deep-link] The Linux AppImage user-level icon install finished", {
      protocolRegistered,
      iconFilePath: iconInstallResult.iconFilePath,
      iconInstalled: iconInstallResult.installed,
      iconChanged: iconInstallResult.changed,
    });
  }
}
