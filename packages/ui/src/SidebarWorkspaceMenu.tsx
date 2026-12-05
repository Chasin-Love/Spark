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
import {
  FRAME_COLOR_PRESETS,
  readFrameColorSeparation,
  readProjectFrameColor,
  setFrameColorSeparation,
  setProjectFrameColor,
  subscribeFrameColors,
} from "@/lib/sparkFrameColor.js";
import { useSidebarWorkspace } from "@/SidebarWorkspaceContext.js";

/** Row of colour swatches: sets the colour of the current project. One click, no sub menu. */
function ProjectColorRow({ projectKey }: { projectKey: string }) {
  const { intl } = useSparkIntl();
  const [current, setCurrent] = useState(() => readProjectFrameColor(projectKey));
  const [separation, setSeparation] = useState(() => readFrameColorSeparation());
  useEffect(() => {
    const sync = () => {
      setCurrent(readProjectFrameColor(projectKey));
      setSeparation(readFrameColorSeparation());
    };
    sync();
    return subscribeFrameColors(sync);
  }, [projectKey]);
  return (
    <div data-testid="sidebar-project-color-row" className="px-2 pb-1.5 pt-1">
      <div className="pb-1 text-ui-sm text-foreground-subtle">
        {intl.formatMessage({ id: "sidebar.workspaceMenu.frameColor" })}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {FRAME_COLOR_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            title={preset.name}
            aria-label={preset.name}
            aria-pressed={current === preset.hex}
            onClick={() => setProjectFrameColor(projectKey, preset.hex)}
            className="size-5 rounded-full border border-border outline-offset-2 aria-pressed:outline aria-pressed:outline-2 aria-pressed:outline-foreground"
            style={{ backgroundColor: preset.hex }}
          />
        ))}
        <label
          title={intl.formatMessage({ id: "sidebar.workspaceMenu.frameColorCustom" })}
          className="relative size-5 cursor-pointer overflow-hidden rounded-full border border-border"
          style={{ background: "conic-gradient(#e66, #ee6, #6e6, #6ee, #66e, #e6e, #e66)" }}
        >
          <input
            type="color"
            aria-label={intl.formatMessage({ id: "sidebar.workspaceMenu.frameColorCustom" })}
            value={current}
            onChange={(event) => setProjectFrameColor(projectKey, event.target.value)}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3 pt-1.5 text-ui-sm">
        <button
          type="button"
          className="text-brand underline-offset-2 hover:underline"
          onClick={() => {
            // Item 23: confirm, then this project goes back to the default colour. Pick any colour again to restore.
            if (window.confirm(intl.formatMessage({ id: "sidebar.workspaceMenu.frameColorResetConfirm" })))
              setProjectFrameColor(projectKey, null);
          }}
        >
          {intl.formatMessage({ id: "sidebar.workspaceMenu.frameColorReset" })}
        </button>
        <button
          type="button"
          className="text-brand underline-offset-2 hover:underline"
          onClick={() => {
            if (separation) {
              if (!window.confirm(intl.formatMessage({ id: "sidebar.workspaceMenu.frameColorSeparationOffConfirm" }))) return;
              setFrameColorSeparation(false);
            } else setFrameColorSeparation(true);
          }}
        >
          {intl.formatMessage({
            id: separation
              ? "sidebar.workspaceMenu.frameColorSeparationOff"
              : "sidebar.workspaceMenu.frameColorSeparationOn",
          })}
        </button>
      </div>
    </div>
  );
}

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
        <ProjectColorRow projectKey={tools.workspaceIdentity?.trim() || path} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
