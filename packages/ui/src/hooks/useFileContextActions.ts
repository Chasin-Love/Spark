import { useCallback } from "react";
import type { OpenInEditorRemoteTarget } from "@spark/shared";
import { toast } from "@/components/ui/toast.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { getContainingDirectoryPath } from "@/lib/path.js";
import { logger } from "@/logger.js";
import { getSystemFileLocatorEditorId } from "@/workspace-file-tree/helpers.js";

interface FileContextActionOptions {
  canOpenLocalFileManager?: boolean;
  isRemoteWorkspace?: boolean;
  remoteTarget?: OpenInEditorRemoteTarget;
  workspaceIdentity?: string;
  openFailedMessage?: string;
}

interface FileContextActionTarget {
  path: string;
  relativePath?: string;
  deleted?: boolean;
  kind?: "file" | "directory";
}

function resolveFileManagerOpenPath(target: FileContextActionTarget): string {
  if (target.kind === "directory") {
    return target.path;
  }

  // Interaction semantics: "Open in file manager" in the review panel is used to go back to the directory where the file lives,
  // and the file path must not be handed to the system directly, otherwise on some platforms the default app would open instead of the folder.
  return getContainingDirectoryPath(target.path) ?? target.path;
}

export function useFileContextActions(options: FileContextActionOptions = {}) {
  const platform = usePlatform();
  const { intl } = useSparkIntl();
  const canOpenLocalFileManager = Boolean(options.canOpenLocalFileManager);
  const isRemoteWorkspace = Boolean(options.isRemoteWorkspace);
  const remoteTarget = options.remoteTarget;
  const workspaceIdentity = options.workspaceIdentity;
  const openFailedMessage =
    options.openFailedMessage ?? intl.formatMessage({ id: "appHeader.openInFileManagerFailed" });

  const canRevealInFileManager = useCallback(
    (target: FileContextActionTarget) =>
      canOpenLocalFileManager &&
      !target.deleted &&
      (!isRemoteWorkspace || remoteTarget?.kind === "wsl"),
    [canOpenLocalFileManager, isRemoteWorkspace, remoteTarget?.kind],
  );

  const copyPathText = useCallback(async (path: string) => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      logger.warn("[FileContextActions] Failed to copy the file path", {
        path,
        error: "clipboard-unavailable",
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(path);
      logger.info("[FileContextActions] File path copied", { path });
    } catch (error) {
      logger.warn("[FileContextActions] Failed to copy the file path", {
        path,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);
  const copyPath = useCallback(
    (target: FileContextActionTarget) => copyPathText(target.path),
    [copyPathText],
  );
  const copyAbsolutePath = copyPath;
  const copyRelativePath = useCallback(
    (target: FileContextActionTarget) => copyPathText(target.relativePath ?? target.path),
    [copyPathText],
  );

  const revealInFileManager = useCallback(
    async (target: FileContextActionTarget) => {
      if (!canRevealInFileManager(target)) {
        return;
      }

      const openPath = resolveFileManagerOpenPath(target);
      // The review area used to disable all remote workspaces uniformly; if it were simply enabled, it would hand WSL's
      // Linux paths to the local file manager. Explorer is used only when a WSL target is resolved exactly,
      // and the existing semantics of this entry, "open the directory where the file lives", are kept, with main converting to UNC at the platform boundary.
      const result =
        remoteTarget?.kind === "wsl"
          ? await platform.openInEditor("explorer", openPath, {
              pathKind: "directory",
              remoteTarget,
              workspaceIdentity,
            })
          : await platform.openInFileManager(openPath);
      if (result.success) {
        return;
      }
      logger.warn("[FileContextActions] Failed to reveal the item in the file manager", {
        path: target.path,
        openPath,
        error: result.error ?? "unknown-error",
      });
      toast(openFailedMessage);
    },
    [canRevealInFileManager, openFailedMessage, platform, remoteTarget, workspaceIdentity],
  );

  // The locate item in the open dropdown should "go straight to the file": macOS Finder / Windows Explorer opens the containing directory and selects the file.
  // It reuses the finder / explorer branch of openInEditor (local uses shell.showItemInFolder, WSL uses UNC + /select),
  // with no new IPC; on a platform without system locate capability, or when locating fails, it falls back to opening only the containing directory.
  const revealFileInFileManager = useCallback(
    async (target: FileContextActionTarget) => {
      if (!canRevealInFileManager(target)) {
        return;
      }
      const locatorId = remoteTarget?.kind === "wsl" ? "explorer" : getSystemFileLocatorEditorId();
      if (!locatorId || target.kind === "directory") {
        await revealInFileManager(target);
        return;
      }
      const result = await platform.openInEditor(locatorId, target.path, {
        pathKind: "file",
        ...(remoteTarget?.kind === "wsl" ? { remoteTarget, workspaceIdentity } : {}),
      });
      if (result.success) {
        return;
      }
      logger.warn("[FileContextActions] Failed to locate and select the file, falling back to opening its folder", {
        path: target.path,
        locatorId,
        error: result.error ?? "unknown-error",
      });
      await revealInFileManager(target);
    },
    [canRevealInFileManager, platform, remoteTarget, revealInFileManager, workspaceIdentity],
  );

  return {
    canRevealInFileManager,
    copyAbsolutePath,
    copyPath,
    copyRelativePath,
    revealFileInFileManager,
    revealInFileManager,
  };
}
