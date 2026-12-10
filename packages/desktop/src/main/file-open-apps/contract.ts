import type { FileApplicationInfo, FileApplicationTarget } from "@spark/shared";

/** The system association's real identity never crosses IPC; only its digest goes to the renderer. */
export interface NativeFileApplication {
  key: string;
  name: string;
  isDefault: boolean;
  iconPath?: string | null;
  /** Windows native resource extraction was attempted; null means failure, with no fallback to a plain exe file icon. */
  iconDataUrl?: string | null;
  iconIndex?: number;
  iconLocationHresult?: number;
  /** Windows suite identity, format handler identity and icon resource identity are kept separately. */
  appId?: string | null;
  progId?: string | null;
  iconIdentity?: string | null;
  suiteIconPath?: string | null;
  suiteIconDataUrl?: string | null;
  /** The bundle/package/desktop identity; install copies of the same app share it, and a display name cannot replace it. */
  identity?: string;
  /** The system-provided version, used only for deterministic selection among same-identity, non-default copies. */
  version?: string;
  /** Without GIO on Linux, keep only entries a system default launcher can confirm opening. */
  launchKind?: "system-default";
}

export interface FileApplicationNativeAdapter {
  query(path: string, options?: { includeIcons?: boolean }): Promise<NativeFileApplication[]>;
  open(application: NativeFileApplication, path: string): Promise<void>;
}

export interface FileOpenAppsContract {
  /** No persistent state; anything other than a local real file and any system failure returns an empty array. */
  getFileApplications(target: FileApplicationTarget): Promise<FileApplicationInfo[]>;
  /**
   * Re-query the association every time; never executes a renderer-provided path/command as an app.
   * Combinations that would execute a file get user confirmation first; a user cancel returns `{ success: true, cancelled: true }`.
   */
  openFileWithApplication(
    applicationId: string,
    target: FileApplicationTarget,
  ): Promise<{ success: boolean; error?: string; cancelled?: boolean }>;
}
