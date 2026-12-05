import { createOpenInEditorRemoteTarget, type EditorInfo } from "@spark/shared";
import {
  CopyIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  GitBranchIcon,
  MoreHorizontalIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useFileContextActions } from "@/hooks/useFileContextActions.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { readLastSelectedEditorId } from "@/lib/editorPreference.js";
import { resolveWorkspaceEditorSelection } from "@/lib/workspaceEditorSelection.js";
import { logger } from "@/logger.js";
import { useSidebarWorkspace } from "@/SidebarWorkspaceContext.js";

/** Sidebar header 3-dot menu: open in editor, reveal in file manager, copy path, git status. */
export function SidebarWorkspaceMenu() {
  const tools = useSidebarWorkspace();
  const platform = usePlatform();
  const { intl } = useSparkIntl();
  const [installedEditors, setInstalledEditors] = useState<EditorInfo[]>([]);
  const remoteTarget = tools?.remoteTarget;
  const workspaceIdentity = tools?.workspaceIdentity;
  const fileActions = useFileContextActions({
    canOpenLocalFileManager: Boolean(platform.canOpenLocalFiles),
    isRemoteWorkspace: Boolean(remoteTarget || workspaceIdentity),
    remoteTarget,
    workspaceIdentity,
  });

  useEffect(() => {
    let disposed = false;
    platform
      .getInstalledEditors()
      .then((editors) => {
        if (!disposed)
          setInstalledEditors(Array.isArray(editors) ? editors : []);
      })
      .catch((error) => {
        logger.warn(
          "[SidebarWorkspaceMenu] Failed to get the installed editor list:",
          error,
        );
      });
    return () => {
      disposed = true;
    };
  }, [platform]);

  const { selectedEditor } = useMemo(
    () =>
      resolveWorkspaceEditorSelection({
        installedEditors,
        selectedEditorId: readLastSelectedEditorId(),
        remoteTarget,
      }),
    [installedEditors, remoteTarget],
  );

  if (!tools || remoteTarget?.kind === "server") return null;
  const path = tools.workspaceAbsPath;
  const disabled = Boolean(tools.readOnlyReason);

  const openInEditor = () => {
    if (!selectedEditor) return;
    const options =
      remoteTarget || workspaceIdentity
        ? {
            remoteTarget: remoteTarget
              ? createOpenInEditorRemoteTarget(remoteTarget)
              : undefined,
            workspaceIdentity,
          }
        : undefined;
    void platform
      .openInEditor(selectedEditor.id, path, options)
      .then((result) => {
        if (!result.success) {
          logger.warn("[SidebarWorkspaceMenu] Failed to open the editor", {
            editorId: selectedEditor.id,
            error: result.error ?? "unknown-error",
          });
        }
      });
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          data-testid="sidebar-workspace-menu"
          className="text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]"
          aria-label={intl.formatMessage({ id: "sidebar.workspaceMenu" })}
          title={intl.formatMessage({ id: "sidebar.workspaceMenu" })}
        >
          <MoreHorizontalIcon className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem
          disabled={disabled || !selectedEditor}
          onSelect={openInEditor}
        >
          <ExternalLinkIcon className="size-4" />
          {intl.formatMessage({ id: "sidebar.workspaceMenu.openInEditor" })}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!fileActions.canRevealInFileManager({ path })}
          onSelect={() =>
            void fileActions.revealFileInFileManager({
              path,
              kind: "directory",
            })
          }
        >
          <FolderOpenIcon className="size-4" />
          {intl.formatMessage({ id: "sidebar.workspaceMenu.reveal" })}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => void fileActions.copyAbsolutePath({ path })}
        >
          <CopyIcon className="size-4" />
          {intl.formatMessage({ id: "sidebar.workspaceMenu.copyPath" })}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={disabled} onSelect={tools.onOpenGit}>
          <GitBranchIcon className="size-4" />
          {intl.formatMessage({ id: "sidebar.workspaceMenu.gitStatus" })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
