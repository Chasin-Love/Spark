import {
  PlatformChannels,
  type FileApplicationInfo,
  type FileApplicationTarget,
} from "@spark/shared";

type Handler = (...args: unknown[]) => unknown;
declare global {
  var __apcFileApplications:
    | {
        calls: Array<{ applicationId: string; target: FileApplicationTarget }>;
        revealCalls: string[];
        locateCalls: Array<{ editorId: string; path: string; pathKind?: string }>;
        restore(): void;
      }
    | undefined;
}

/**
 * Replace the target file's IPC only in the isolated E2E main process; no real external app is started or installed.
 * During installation, "open in file manager" (OpenInFileManager opens the directory, OpenInEditor locates and selects the file)
 * only records arguments, never really launching Finder/Explorer.
 */
export async function installFileApplicationMenuProbe(
  targetPath: string,
  applications: FileApplicationInfo[],
) {
  await browser.electron.execute(
    (electron, channels, targetPath, applications) => {
      if (globalThis.__apcFileApplications)
        throw new Error("File application probe already installed");
      const handlers = (electron.ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const query = handlers.get(channels.GetFileApplications);
      const open = handlers.get(channels.OpenFileWithApplication);
      const reveal = handlers.get(channels.OpenInFileManager);
      const locate = handlers.get(channels.OpenInEditor);
      if (!query || !open || !reveal || !locate)
        throw new Error("File application IPC handlers unavailable");
      // Fix reason: the path separators / drive-letter casing coming from the Windows renderer process may differ from realpath, and strict === would make the probe
      // miss the match and fall back to real app enumeration, leaving the menu content inconsistent with the fixture; normalize to forward slashes before comparing.
      // Case is ignored only on Windows: POSIX filesystems are case-sensitive, and the probe must not swallow casing errors for the product.
      const normalizePath = (path: string) => {
        const slashed = path.split("\\").join("/");
        return process.platform === "win32" ? slashed.toLowerCase() : slashed;
      };
      const samePath = (candidate: unknown) =>
        typeof candidate === "string" && normalizePath(candidate) === normalizePath(targetPath);
      const probe = {
        calls: [] as Array<{ applicationId: string; target: FileApplicationTarget }>,
        revealCalls: [] as string[],
        locateCalls: [] as Array<{ editorId: string; path: string; pathKind?: string }>,
        restore() {
          handlers.set(channels.GetFileApplications, query);
          handlers.set(channels.OpenFileWithApplication, open);
          handlers.set(channels.OpenInFileManager, reveal);
          handlers.set(channels.OpenInEditor, locate);
          delete globalThis.__apcFileApplications;
        },
      };
      handlers.set(channels.GetFileApplications, (event, target) =>
        samePath((target as FileApplicationTarget)?.path) ? applications : query(event, target),
      );
      handlers.set(channels.OpenFileWithApplication, (event, payload) => {
        const request = payload as { applicationId: string; target: FileApplicationTarget };
        if (!samePath(request?.target?.path)) return open(event, payload);
        probe.calls.push(request);
        return { success: true };
      });
      handlers.set(channels.OpenInFileManager, (_event, path) => {
        probe.revealCalls.push(path as string);
        return { success: true };
      });
      handlers.set(channels.OpenInEditor, (_event, payload) => {
        const request = payload as {
          editorId: string;
          path: string;
          options?: { pathKind?: string };
        };
        probe.locateCalls.push({
          editorId: request.editorId,
          path: request.path,
          pathKind: request.options?.pathKind,
        });
        return { success: true };
      });
      globalThis.__apcFileApplications = probe;
    },
    PlatformChannels,
    targetPath,
    applications,
  );
}

export async function readFileApplicationMenuProbe() {
  return browser.electron.execute(() => globalThis.__apcFileApplications?.calls ?? []);
}

export async function readFileManagerRevealProbe() {
  return browser.electron.execute(() => globalThis.__apcFileApplications?.revealCalls ?? []);
}

export async function readFileLocateProbe() {
  return browser.electron.execute(() => globalThis.__apcFileApplications?.locateCalls ?? []);
}

export async function restoreFileApplicationMenuProbe() {
  await browser.electron.execute(() => globalThis.__apcFileApplications?.restore());
}
