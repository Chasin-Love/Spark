import { realpath } from "node:fs/promises";
import { basename, win32 } from "node:path";
import type { Locale } from "@spark/shared";
import { BrowserWindow, dialog } from "electron";

/**
 * Confirmation for executable-type files before handing them to the system to open (spec: docs/file-preview-open-apps.md "open confirmation for executable-type files").
 *
 * Bug root cause: a share import once persisted a publisher-controlled filename as .terminal, and clicking "Open in Terminal" executed the commands inside.
 * The import side has fixed the persisted extension; this is the second line of defense for every local file opened via system association - confirm only, never forbid.
 * The suffix table is split per platform: it lists only types that platform would execute when handed to the system, avoiding repeated nagging over ordinary source code.
 */
const EXECUTABLE_EXTENSIONS: Partial<Record<NodeJS.Platform, ReadonlySet<string>>> = {
  darwin: new Set([
    "app",
    "command",
    "tool",
    "terminal",
    "scpt",
    "scptd",
    "applescript",
    "workflow",
    "action",
    "pkg",
    "mpkg",
    "fileloc",
    "inetloc",
    "webloc",
    "mobileconfig",
    "jar",
    "osax",
    "prefpane",
  ]),
  win32: new Set([
    "exe",
    "com",
    "bat",
    "cmd",
    "ps1",
    "psm1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "hta",
    "lnk",
    "url",
    "scr",
    "pif",
    "msi",
    "msp",
    "reg",
    "cpl",
    "inf",
    "appref-ms",
    "settingcontent-ms",
    "jar",
  ]),
  linux: new Set(["desktop", "sh", "run", "appimage", "jar"]),
};

/** Apps on macOS that would execute any file as a script (the darwin-bundle identity of file-open-apps). */
const MACOS_SCRIPT_RUNNER_IDENTITIES = new Set([
  "darwin-bundle:com.apple.terminal",
  "darwin-bundle:com.googlecode.iterm2",
  "darwin-bundle:com.apple.scripteditor2",
  "darwin-bundle:com.apple.automator",
]);

function fileExtension(path: string): string {
  // Windows paths may carry backslashes; NFKC makes full-width suffixes match the ASCII suffixes the system recognizes.
  const name = win32.basename(basename(path)).normalize("NFKC").trim().toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
}

/** Returns true when the path itself or its real target (symlink) hits the current platform's executable-type suffix. */
export async function isExecutableFilePath(
  path: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const extensions = EXECUTABLE_EXTENSIONS[platform];
  if (!extensions) return false;
  const target = await realpath(path).catch(() => path);
  return extensions.has(fileExtension(path)) || extensions.has(fileExtension(target));
}

export function isScriptRunnerApplication(
  identity: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return (
    platform === "darwin" &&
    MACOS_SCRIPT_RUNNER_IDENTITIES.has(identity?.trim().toLowerCase() ?? "")
  );
}

const MESSAGES: Record<
  Locale,
  { message: string; detail: (name: string) => string; open: string; cancel: string }
> = {
  "zh-CN": {
    message: "Opening this file may run commands",
    detail: (name) =>
      `The system will run "${name}" as a program or script. Continue only if you trust where it came from.`,
    open: "Open anyway",
    cancel: "Cancel",
  },
  "en-US": {
    message: "Opening this file may run commands",
    detail: (name) =>
      `The system will run "${name}" as a program or script. Continue only if you trust where it came from.`,
    open: "Open anyway",
    cancel: "Cancel",
  },
  "ja-JP": {
    message: "Opening this file may run commands",
    detail: (name) =>
      `The system will run "${name}" as a program or script. Continue only if you trust where it came from.`,
    open: "Open anyway",
    cancel: "Cancel",
  },
  "ru-RU": {
    message: "Opening this file may run commands",
    detail: (name) =>
      `The system will run "${name}" as a program or script. Continue only if you trust where it came from.`,
    open: "Open anyway",
    cancel: "Cancel",
  },
  "ko-KR": {
    message: "Opening this file may run commands",
    detail: (name) =>
      `The system will run "${name}" as a program or script. Continue only if you trust where it came from.`,
    open: "Open anyway",
    cancel: "Cancel",
  },
};

/** Returns true after user confirmation; both the default button and Esc cancel. */
export type ConfirmExecutableFileOpen = (path: string) => Promise<boolean>;

export function createExecutableFileOpenConfirmer(
  getLocale: () => Locale,
): ConfirmExecutableFileOpen {
  return async (path) => {
    const messages = MESSAGES[getLocale()];
    const options = {
      type: "warning" as const,
      title: "Spark",
      message: messages.message,
      detail: messages.detail(win32.basename(basename(path))),
      buttons: [messages.cancel, messages.open],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    };
    const parent = BrowserWindow.getFocusedWindow();
    const { response } = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    return response === 1;
  };
}
