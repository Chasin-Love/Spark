import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { toZhOrEnLocale, type Locale } from "@spark/shared";

// New installs register the Spark key. The `ZCode` key name is kept ONLY as a legacy
// recognizer so cleanup still finds and removes entries written by historical installs.
const MENU_KEY_NAME = "Spark.OpenInSpark";
const LEGACY_MENU_KEY_NAME = "ZCode.OpenInZCode";
const DIRECTORY_MENU_KEY = `HKCU\\Software\\Classes\\Directory\\shell\\${MENU_KEY_NAME}`;
const DRIVE_MENU_KEY = `HKCU\\Software\\Classes\\Drive\\shell\\${MENU_KEY_NAME}`;
// The system context menu only ships Chinese and English; other UI languages use English.
const MENU_LABELS: Record<"zh-CN" | "en-US", string> = {
  "zh-CN": "Open in Spark",
  "en-US": "Open in Spark",
};

type Logger = {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
};

export interface WindowsOpenFolderRegistryOperation {
  args: string[];
}

export function getWindowsOpenFolderMenuName(locale: Locale): string {
  return MENU_LABELS[toZhOrEnLocale(locale)];
}

function quoteWindowsCommandArg(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

export function buildWindowsOpenFolderCommand(
  executablePath: string,
  appArgs: readonly string[] = [],
): string {
  return [
    quoteWindowsCommandArg(executablePath),
    ...appArgs.map(quoteWindowsCommandArg),
    "--open-workspace",
    '"%1"',
  ].join(" ");
}

export function buildWindowsOpenFolderRegistryOperations(options: {
  executablePath: string;
  appArgs?: readonly string[];
  locale: Locale;
}): WindowsOpenFolderRegistryOperation[] {
  const command = buildWindowsOpenFolderCommand(options.executablePath, options.appArgs ?? []);
  const menuName = getWindowsOpenFolderMenuName(options.locale);
  const menuKeys = [DIRECTORY_MENU_KEY, DRIVE_MENU_KEY];

  return menuKeys.flatMap((menuKey) => [
    { args: ["add", menuKey, "/ve", "/d", menuName, "/f"] },
    { args: ["add", menuKey, "/v", "MUIVerb", "/t", "REG_SZ", "/d", menuName, "/f"] },
    { args: ["add", menuKey, "/v", "Icon", "/t", "REG_SZ", "/d", options.executablePath, "/f"] },
    { args: ["add", `${menuKey}\\command`, "/ve", "/d", command, "/f"] },
  ]);
}

/** Decision (his, 6:59 PM): the Explorer right-click entry is removed. Only our own keys are deleted (current Spark pair + legacy `ZCode` pair). */
export function buildWindowsOpenFolderRemoveOperations(): WindowsOpenFolderRegistryOperation[] {
  const legacyKeys = [
    `HKCU\\Software\\Classes\\Directory\\shell\\${LEGACY_MENU_KEY_NAME}`,
    `HKCU\\Software\\Classes\\Drive\\shell\\${LEGACY_MENU_KEY_NAME}`,
  ];
  return [DIRECTORY_MENU_KEY, DRIVE_MENU_KEY, ...legacyKeys].map((menuKey) => ({
    args: ["delete", menuKey, "/f"],
  }));
}

export function isWindowsOpenFolderMenuEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SPARK_EXPLORER_MENU === "1";
}

function runRegAdd(args: readonly string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("reg.exe", [...args], {
      stdio: "ignore",
      windowsHide: true,
    });

    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolvePromise();
        return;
      }

      reject(new Error(`reg.exe exited with code ${code ?? "unknown"}`));
    });
  });
}

export async function installWindowsOpenFolderContextMenu(options: {
  platform: NodeJS.Platform;
  executablePath: string;
  argv: readonly string[];
  isDefaultApp: boolean;
  locale: Locale;
  logger: Logger;
}): Promise<void> {
  if (options.platform !== "win32") {
    return;
  }

  if (!isWindowsOpenFolderMenuEnabled()) {
    // Off by default. Remove an entry that an earlier run may have left. A missing key is fine.
    await Promise.all(buildWindowsOpenFolderRemoveOperations().map((op) => runRegAdd(op.args).catch(() => undefined)));
    options.logger.info("[open-folder] The Windows Explorer context menu is off (set SPARK_EXPLORER_MENU=1 to turn it on)");
    return;
  }

  const appArgs =
    // Under dev on Windows, process.execPath is the Electron executable.
    // The registry command must also carry the app entry, or the Explorer right-click menu can only launch an empty Electron.
    options.isDefaultApp && options.argv[1] ? [resolve(options.argv[1])] : [];
  const operations = buildWindowsOpenFolderRegistryOperations({
    executablePath: options.executablePath,
    appArgs,
    locale: options.locale,
  });

  try {
    await Promise.all(operations.map((operation) => runRegAdd(operation.args)));

    options.logger.info("[open-folder] The Windows Explorer context menu was installed or updated", {
      executablePath: options.executablePath,
      hasDefaultAppEntry: appArgs.length > 0,
      locale: options.locale,
    });
  } catch (error) {
    options.logger.warn("[open-folder] Failed to install the Windows Explorer context menu", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
