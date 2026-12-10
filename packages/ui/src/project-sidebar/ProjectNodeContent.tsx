import { SidebarNativeTooltip, ControlHintTooltip } from "@/ControlHintTooltip.js";
import { ProjectIdentityHoverCard } from "@/project-sidebar/ProjectIdentityHoverCard.js";
import { remoteHostLabel } from "@/project-sidebar/RemoteHostSection.js";
import { memo, useEffect, useRef, useState } from "react";
import type { useSortable } from "@dnd-kit/sortable";
import {
  Ellipsis,
  FolderMinus,
  Folders,
  ListTree,
  Pin,
  PinOff,
  Pencil,
  Settings,
  Trash2,
  MessageCirclePlus,
} from "lucide-react";
import { ProjectFolderIcon } from "@/project-sidebar/ProjectFolderIcon.js";
import { sourceServerConnectionStateSchema } from "@spark/shared";
import type {
  ProjectTask,
  VirtualProject,
  ProjectSidebarProps,
  ProjectAvailability,
  ProjectRowAction,
  RemoteProjectHost,
} from "@/project-sidebar/contract.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible.js";
import { TaskRowActionButton } from "@/workspace-grouped-tasks/task-row-action-button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import { ProjectTaskRows } from "@/project-sidebar/ProjectTaskRows.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { resolveRemoteConnectionPresentation } from "@/lib/remoteConnectionPresentation.js";
import { RemoteConnectionStateIcon } from "@/remote-connection/RemoteConnectionStateIcon.js";
import { ManagedWorktreeCreatingRows } from "@/managed-worktrees/index.js";

// Fix reason: inline default objects/arrays in memo content create a new reference on every render, triggering the reference-stability gate.
const DEFAULT_AVAILABILITY: ProjectAvailability = { online: true };
const EMPTY_ADDITIONAL_ACTIONS: ProjectRowAction[] = [];

export type ProjectNodeProps = {
  project: VirtualProject;
  remoteHost?: RemoteProjectHost;
  deviceLabel?: string;
  hideDeviceName?: boolean;
  diagnostics?: { error?: string };
  expanded: boolean;
  onExpandedChange(value: boolean): void;
  tasks: ProjectTask[];
  hasUnread?: boolean;
  additionalActions?: ProjectRowAction[];
  onCreate(): void;
  onViewFiles?(rootPath: string): void;
  onEdit(): void;
  /** v127 (bug 4): direct rename from the project row menu; commits the new display name. */
  onRename?(name: string): void;
  onDelete(): void;
  onPin(): void;
  onMove(task: { workspacePath: string; workspaceIdentity?: string; taskId: string }): void;
  onSelect: ProjectSidebarProps["onSelectTask"];
  refresh(): Promise<void>;
  availability?: ProjectAvailability;
  onRemoveEntry?(): void;
  /** Provided only for desktop remote projects: jumps from the menu or pending details to "Settings › Remote devices". */
  onOpenDeviceSettings?(): void;
  /** Provided only on desktop: jumps to "Settings › Projects" for batch management. */
  onManageProjects?(): void;
};

// Reason: the activation/measuring/drop-point updates of useSortable used to continuously re-render the menus and Tooltips of 41 projects.
// The shell passes only stable activator props into the memo content, so displacement and blue-line changes do not penetrate the whole content tree.
export const ProjectNodeContent = memo(function ProjectNodeContent({
  project,
  remoteHost,
  deviceLabel,
  hideDeviceName = false,
  diagnostics,
  tasks,
  hasUnread = false,
  onCreate,
  onViewFiles,
  onEdit,
  onRename,
  onDelete,
  onPin,
  onSelect,
  refresh,
  availability = DEFAULT_AVAILABILITY,
  onRemoveEntry,
  onOpenDeviceSettings,
  onManageProjects,
  additionalActions = EMPTY_ADDITIONAL_ACTIONS,
  editable,
  isOpen,
  attributes,
  listeners,
  setActivatorNodeRef,
  dragEnabled,
}: ProjectNodeProps &
  Pick<ReturnType<typeof useSortable>, "attributes" | "listeners" | "setActivatorNodeRef"> & {
    dragEnabled: boolean;
    editable: boolean;
    canOpen: boolean;
    isOpen: boolean;
  }) {
  const { intl } = useSparkIntl();
  const msg = (id: string) => intl.formatMessage({ id: `project.${id}` });
  // v127 (bug 4): inline rename of the project display name, started from the row menu.
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(project.name);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!renaming) return;
    const frame = window.requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [renaming]);
  const commitRename = () => {
    const next = renameDraft.trim();
    setRenaming(false);
    if (next && next !== project.name) onRename?.(next);
    else setRenameDraft(project.name);
  };
  // Fix reason: a new project row used to show a local folder unconditionally; the remote icon reads only the Host's existing projection, reusing the unified five states.
  const remotePresentation = remoteHost
    ? resolveRemoteConnectionPresentation({
        state:
          sourceServerConnectionStateSchema.safeParse(remoteHost.lastConnectionStatus).data ??
          remoteHost.connectionStatus,
        attached: availability.online,
        upgradeTarget: remoteHost.upgradeTarget,
        projectError: diagnostics?.error ?? remoteHost.lastConnectionError,
      })
    : undefined;
  const primaryRootDisabledReason =
    project.primaryRootStatus === "missing"
      ? msg("primaryRootMissing")
      : project.primaryRootStatus === "unavailable"
        ? msg("primaryRootUnavailable")
        : undefined;
  const showFiles = intl.formatMessage({ id: "workspaceSidebar.showFileTree" });
  const more = intl.formatMessage({ id: "common.more" });
  // Reason: right-click supplements the quick entry; it shares the action definitions with the more menu, to avoid dropping the hover feature again.
  const management: ProjectRowAction[] = [
    ...additionalActions,
    ...(onOpenDeviceSettings
      ? [
          {
            id: "device-settings",
            label: msg("deviceSettings"),
            icon: Settings,
            run: onOpenDeviceSettings,
          },
        ]
      : []),
    ...(editable
      ? [
          { id: "rename", label: msg("rename"), icon: Pencil, run: () => { setRenameDraft(project.name); setRenaming(true); } },
          { id: "edit", label: msg("edit"), icon: Pencil, run: onEdit },
          {
            id: "pin",
            label: project.pinned ? msg("unpin") : msg("pin"),
            icon: project.pinned ? PinOff : Pin,
            run: onPin,
          },
          { id: "delete", label: msg("delete"), icon: Trash2, run: onDelete, destructive: true },
        ]
      : []),
    // The editable remote project menu matches the local project; removing from this machine is only a fallback when the project cannot be deleted (offline, legacy single root).
    ...(!editable && availability.entryId && onRemoveEntry
      ? [{ id: "remove-entry", label: msg("removeEntry"), icon: FolderMinus, run: onRemoveEntry }]
      : []),
    ...(onManageProjects
      ? [
          {
            id: "manage-projects",
            label: intl.formatMessage({ id: "projectManagement.manage" }),
            icon: Folders,
            run: onManageProjects,
            separatorBefore: true,
          },
        ]
      : []),
  ];
  // The single-directory branch used to omit the path; uniformly show the full rootPath, so the right-click menu always makes the file target clear.
  const files: ProjectRowAction[] = project.roots.map((root, index) => ({
    id: `files-${index}`,
    label: `${showFiles} · ${root.rootPath}`,
    icon: ListTree,
    run: () => onViewFiles?.(root.rootPath),
    disabled: Boolean(primaryRootDisabledReason) || !onViewFiles,
  }));
  const contextActions = [
    ...(availability.online
      ? [
          {
            id: "create-task",
            label: msg("createTask"),
            icon: MessageCirclePlus,
            run: onCreate,
            disabled: Boolean(primaryRootDisabledReason),
          },
          ...files,
        ]
      : []),
    ...management,
  ];
  return (
    <>
      <ContextMenu modal={false}>
        {/* The title area does not include the trailing buttons, and as an anchor the floating layer would cover the actions; it is positioned by the whole row boundary, keeping the more/new entries clickable. */}
        <ProjectIdentityHoverCard
          host={remoteHost}
          title={project.name}
          deviceName={deviceLabel}
          paths={project.roots.map((root) => root.rootPath)}
          connectionError={diagnostics?.error}
          onOpenDeviceSettings={onOpenDeviceSettings}
        >
          <ContextMenuTrigger asChild>
            <div
              data-testid="virtual-project-row"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  event.currentTarget.dispatchEvent(
                    new MouseEvent("contextmenu", {
                      bubbles: true,
                      clientX: rect.left + 24,
                      clientY: rect.bottom,
                    }),
                  );
                }
              }}
              className="group/project-row ml-2 flex h-8 min-w-0 items-center gap-1 rounded-lg pr-1 hover:bg-surface-hover"
            >
              {/* The title can still expand history; the invalid hint is bound only to the disabled action button, so hovering the whole row does not pop it up. */}
              <span className="flex min-w-0 flex-1 shrink-0">
                <CollapsibleTrigger asChild>
                  <Button
                    ref={setActivatorNodeRef}
                    {...(dragEnabled ? attributes : {})}
                    {...(dragEnabled ? listeners : {})}
                    variant="ghost"
                    className={cn(
                      dragEnabled ? "touch-none" : "touch-pan-y",
                      "flex h-8 min-w-0 flex-1 justify-start gap-2 rounded-lg pl-2.5 pr-1 text-left text-foreground hover:bg-transparent hover:text-foreground aria-expanded:bg-transparent aria-expanded:text-foreground",
                      primaryRootDisabledReason && "opacity-50",
                    )}
                    data-testid="virtual-project-toggle"
                    // dnd-kit's attributes give aria-disabled by sortability, and must not override the title's own unavailable state.
                    aria-disabled={false}
                  >
                    {/* The pin hint reuses the fixed slot on the left; the icon is replaced only on hover, to avoid a permanent pin taking space to the right of the name. */}
                    <span
                      className="flex size-4 shrink-0 items-center justify-center"
                      aria-hidden="true"
                    >
                      <span
                        className={cn(
                          "inline-flex",
                          project.pinned && "group-hover/project-row:hidden",
                        )}
                      >
                        {remotePresentation ? (
                          <RemoteConnectionStateIcon presentation={remotePresentation} project />
                        ) : (
                          <ProjectFolderIcon
                            rootCount={project.roots.length}
                            open={isOpen}
                            className="size-4 shrink-0 text-foreground-subtle"
                          />
                        )}
                      </span>
                      {project.pinned ? (
                        <Pin className="hidden size-4 text-foreground-subtle group-hover/project-row:block" />
                      ) : null}
                    </span>
                    {/* Centering by box at different font sizes would float the device name baseline up; the text is aligned to the baseline separately, and the outer icon is still centered. */}
                    <span className="flex min-w-0 items-baseline gap-2">
                      {renaming ? (
                        <input
                          ref={renameInputRef}
                          data-testid="project-rename-input"
                          aria-label={msg("rename")}
                          value={renameDraft}
                          onChange={(event) => setRenameDraft(event.target.value)}
                          onBlur={commitRename}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") commitRename();
                            if (event.key === "Escape") {
                              setRenameDraft(project.name);
                              setRenaming(false);
                            }
                          }}
                          onClick={(event) => event.stopPropagation()}
                          className="min-w-0 flex-1 rounded border border-border bg-surface px-1 text-ui-base text-foreground"
                        />
                      ) : (
                        <span className="truncate text-ui-base text-foreground-subtle">
                          {project.name}
                        </span>
                      )}
                      {remoteHost && !hideDeviceName ? (
                        <span
                          data-testid="project-device"
                          className="max-w-24 truncate text-ui-sm text-remote-foreground-muted"
                        >
                          {deviceLabel || remoteHostLabel(remoteHost)}
                        </span>
                      ) : null}
                    </span>
                    {!isOpen && availability.online && hasUnread ? (
                      <span
                        data-testid="virtual-project-unread"
                        data-workspace-unread-indicator="true"
                        role="img"
                        aria-label={intl.formatMessage({ id: "project.hasUnread" })}
                        className="size-1.5 shrink-0 rounded-full bg-icon-blue"
                      />
                    ) : null}
                    {project.legacySingleRoot ? (
                      <SidebarNativeTooltip>
                        <span
                          className="shrink-0 text-ui-sm text-foreground-subtle"
                          title={msg("legacyUpgradeRequired")}
                        >
                          {msg("legacySingleRoot")}
                        </span>
                      </SidebarNativeTooltip>
                    ) : null}
                    {/* Fix reason: pending devices used to all show "Offline", indistinguishable from ordinary offline; the model's short status is shown instead.
                        Connecting/failed also used to fall into the "Offline" branch, giving the contradiction of a spinning icon with the text Offline; only ordinary offline shows "Offline". */}
                    {!availability.online ? (
                      <span
                        data-testid="project-status-label"
                        className={cn(
                          "text-ui-sm",
                          remotePresentation?.status === "pending" && !availability.unresolved
                            ? remotePresentation.foreground
                            : "text-foreground-subtle",
                        )}
                      >
                        {availability.unresolved
                          ? msg("unresolved")
                          : remotePresentation && remotePresentation.status !== "offline"
                            ? intl.formatMessage({ id: remotePresentation.shortMessageId })
                            : msg("offline")}
                      </span>
                    ) : null}
                  </Button>
                </CollapsibleTrigger>
              </span>
              <div
                data-testid="virtual-project-actions"
                className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover/project-row:opacity-100 group-focus-within/project-row:opacity-100 [&:has([data-state=open])]:opacity-100 [@media(hover:none)]:opacity-100"
              >
                <DropdownMenu modal={false}>
                  <ControlHintTooltip title={more}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        data-testid="virtual-project-menu"
                        variant="ghost"
                        size="icon-sm"
                        disabled={!management.length}
                        aria-label={more}
                        className="text-foreground-subtle hover:text-foreground"
                      >
                        <Ellipsis className="size-3.5" />
                      </Button>
                    </DropdownMenuTrigger>
                  </ControlHintTooltip>
                  <DropdownMenuContent align="end">
                    <ProjectMenuItems actions={management} />
                  </DropdownMenuContent>
                </DropdownMenu>
                {availability.online ? (
                  <>
                    {/* When the primary directory is invalid, multiple roots also reuse the disabled button, so the menu cannot still open additional directories. */}
                    {files.length > 1 && !primaryRootDisabledReason ? (
                      <DropdownMenu modal={false}>
                        <ControlHintTooltip title={showFiles}>
                          <DropdownMenuTrigger asChild>
                            <Button
                              data-testid="virtual-project-files"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={showFiles}
                              className="text-foreground-subtle hover:text-foreground"
                            >
                              <ListTree className="size-3.5" />
                            </Button>
                          </DropdownMenuTrigger>
                        </ControlHintTooltip>
                        <DropdownMenuContent
                          align="end"
                          className="max-w-(--radix-dropdown-menu-content-available-width)"
                        >
                          <ProjectMenuItems actions={files} />
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : (
                      <TaskRowActionButton
                        testId="virtual-project-files"
                        label={showFiles}
                        showTooltip
                        disabledReason={
                          primaryRootDisabledReason ??
                          (!files.length || !onViewFiles ? msg("noFolders") : undefined)
                        }
                        className="text-foreground-subtle hover:text-foreground"
                        onClick={() => files[0]?.run()}
                      >
                        <ListTree className="size-3.5" />
                      </TaskRowActionButton>
                    )}
                    <TaskRowActionButton
                      testId="virtual-project-create-task"
                      label={msg("createTask")}
                      showTooltip
                      disabledReason={primaryRootDisabledReason}
                      className="text-foreground-subtle hover:text-foreground"
                      onClick={onCreate}
                    >
                      <MessageCirclePlus className="size-3.5" />
                    </TaskRowActionButton>
                  </>
                ) : null}
              </div>
            </div>
          </ContextMenuTrigger>
        </ProjectIdentityHoverCard>
        {/* A non-modal menu only handles navigation, to avoid a leftover pointer lock after the exit animation interleaves with the edit dialog. */}
        {/* The full path may be wider than a narrow screen; it is capped by the floating layer's available width, then file items wrap, so the target directory is not clipped. */}
        <ContextMenuContent className="max-w-(--radix-context-menu-content-available-width)">
          <ProjectMenuItems actions={contextActions} context />
        </ContextMenuContent>
      </ContextMenu>
      {/* Direct conditional unmounting used to skip the collapse animation; the controlled height/opacity lifecycle of the old sidebar is reused. */}
      <CollapsibleContent data-testid="virtual-project-tasks">
        {/* Reason: outside the 34px indent of the old task text only 8px of spacing is needed, keeping the empty state aligned with the project name. */}
        <div className="pl-2 pt-1">
          {/* Tasks being started in a new worktree are ordered before real tasks (docs/git/worktree.md §3.3). */}
          <ManagedWorktreeCreatingRows projectId={project.id} />
          <ProjectTaskRows tasks={tasks} onSelect={onSelect} refresh={refresh} />
        </div>
      </CollapsibleContent>
    </>
  );
});

function ProjectMenuItems({
  actions,
  context = false,
}: {
  actions: ProjectRowAction[];
  context?: boolean;
}) {
  const Item = context ? ContextMenuItem : DropdownMenuItem;
  const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator;
  return actions.map((action, index) => [
    action.separatorBefore && index > 0 ? <Separator key={`${action.id}-separator`} /> : null,
    <Item
      key={action.id}
      disabled={action.disabled}
      data-testid={`virtual-project-${context && (action.id.startsWith("files-") || action.id === "create-task") ? "context-" : ""}${action.id}`}
      className={cn(
        action.destructive && "text-destructive",
        action.id.startsWith("files-") && "break-all",
      )}
      onSelect={action.run}
    >
      {action.icon ? <action.icon className="size-4 shrink-0" aria-hidden="true" /> : null}
      {action.label}
    </Item>,
  ]);
}
