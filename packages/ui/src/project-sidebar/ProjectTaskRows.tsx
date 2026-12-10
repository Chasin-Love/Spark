import { Fragment, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ProjectTask, ProjectSidebarProps } from "@/project-sidebar/contract.js";
import { TaskGroupTaskMenu } from "@/project-sidebar/TaskGroupTaskMenu.js";
import { TaskList } from "@/TaskList.js";
import { Button } from "@/components/ui/button.js";
import { useProjectTaskActions } from "@/project-sidebar/useProjectTaskActions.js";
import { ProjectTaskListContext } from "@/project-sidebar/ProjectTaskListContext.js";
import { compareProjectTaskRows } from "@/project-sidebar/view.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { timelineDateHeadings } from "@/project-sidebar/timelineDates.js";
import { registerTaskArchiver, getTaskArchiver, selectClearable } from "@/lib/sparkTaskArchiveRegistry.js";
import { toast } from "@/components/ui/toast.js";
import { useSparkChatOrganise } from "@/hooks/useSparkChatOrganise.js";
import {
  addFolder,
  deleteFolder,
  groupTasks,
  moveToFolder,
  newFolderId,
  renameFolder,
  toggleFavourite,
  toggleFolder,
  FAVOURITES_KEY,
} from "@/lib/sparkChatOrganise.js";
import { ChatsPlusMenu, FolderHeader, OrganiseMenuItems, SectionLabel } from "@/ChatOrganiserParts.js";
import { chatColorKeyOf } from "@/lib/sparkFrameColor.js";
import { useOptionalProjectDirectory } from "@/project-sidebar/ProjectDirectoryProvider.js";
import { taskGroupKey, taskGroupTitleMessageId } from "@/project-sidebar/grouped-view.js";
import { CRON_DEFAULT_GROUP_ID, OFF_PEAK_DEFAULT_GROUP_ID } from "@spark/shared";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import { TASK_GROUP_SOLID_COLOR } from "@/project-sidebar/grouped/shared.js";
import { SplitGroupRow } from "@/project-sidebar/SplitGroupRow.js";
import { planSplitGroupEntries } from "@/project-sidebar/splitGroupEntries.js";
import { buildWorkbenchSessionKey, useWorkbenchGroupStore } from "@/v4/workbenchGroupStore.js";
import { useSidebarWorkspace } from "@/SidebarWorkspaceContext.js";
import { useV4SplitPaneEntry } from "@/v4/splitPaneEntryContext.js";

const EMPTY: ProjectTask[] = [];
export const ProjectTaskRow = memo(function Row({
  task,
  onSelect,
  refresh,
  variant,
  showFiles,
  renameOnDoubleClick = true,
  orgKey,
  onFolderCreated,
}: {
  orgKey?: string;
  onFolderCreated?: (folderId: string) => void;
  task: ProjectTask;
  onSelect: ProjectSidebarProps["onSelectTask"];
  refresh(): Promise<void>;
  variant: "default" | "timeline";
  showFiles: boolean;
  renameOnDoubleClick?: boolean;
}) {
  const presentation = useContext(ProjectTaskListContext);
  const { remoteSessionId, rename, pin, archive, setArchived, remove, unread } = useProjectTaskActions(task, refresh);
  useEffect(() => {
    registerTaskArchiver(task.taskId, setArchived);
  }, [task.taskId, setArchived]);
  const workspaceKey = task.workspaceIdentity?.trim() || task.workspacePath;
  // Reason: if each row subscribed to the full activeTaskId, all rows of the same workspace would update with selection; subscribe only to its own selected state.
  const isActive = useSparkSessionStore(
    (state) => state.workspaces[workspaceKey]?.activeTaskId === task.taskId,
  );
  const rows = useMemo(() => [task], [task]);
  const select = useCallback(
    () =>
      onSelect(task.workspacePath, task.taskId, task.workspaceIdentity, undefined, task.unreadAt),
    [onSelect, task],
  );
  const openFiles = useCallback(
    () => presentation.onOpenTaskFiles?.(task, remoteSessionId ?? undefined),
    [presentation.onOpenTaskFiles, task, remoteSessionId],
  );
  // Reason: inline JSX creates a new reference every time, invalidating the memo comparison of TaskList.
  // v38: favourites (all projects) and folders (this list) join the right-click menu.
  const [folderOrg, updateFolders] = useSparkChatOrganise(orgKey ?? workspaceKey);
  const [favOrg, updateFavs] = useSparkChatOrganise(FAVOURITES_KEY);
  const { intl } = useSparkIntl();
  const openBeside = useV4SplitPaneEntry().openBeside;
  // v127 fix (bug 3): after a split ended, both chats stayed the "active" task of their workspace, so the
  // old !isActive gate hid Open beside on them forever while never-split tabs kept it. Hide the entry only
  // when the chat is really on screen: inside a live split group, or the open chat of the current workspace.
  const shellWorkspace = useSidebarWorkspace();
  const shellWorkspaceKey = shellWorkspace?.workspaceIdentity?.trim() || shellWorkspace?.workspaceAbsPath;
  const taskWorkbenchKey = buildWorkbenchSessionKey(
    {
      workspacePath: task.workspacePath,
      ...(task.workspaceIdentity?.trim() ? { workspaceIdentity: task.workspaceIdentity } : {}),
    },
    task.taskId,
  );
  const inLiveSplit = useWorkbenchGroupStore((state) => Boolean(state.sessionIndex[taskWorkbenchKey]));
  const onScreen = inLiveSplit || (isActive && workspaceKey === shellWorkspaceKey);
  const taskGroups = useOptionalProjectDirectory()?.groups;
  const rowGroupId = taskGroups?.available ? (taskGroups.parents.get(taskGroupKey(task)) ?? null) : null;
  const rowGroupNode = rowGroupId ? taskGroups?.structure.groups.find((g) => g.id === rowGroupId) : undefined;
  const rowGroupTitleId = rowGroupNode ? taskGroupTitleMessageId(rowGroupNode) : null;
  const rowGroup = rowGroupNode
    ? {
        color: rowGroupNode.color,
        title: rowGroupTitleId ? intl.formatMessage({ id: rowGroupTitleId }) : rowGroupNode.title,
      }
    : null;
  const organizationActions = useMemo(
    () => (
      <>
        <OrganiseMenuItems
          taskId={task.taskId}
          chatColorKey={chatColorKeyOf(task)}
          onOpenBeside={
            openBeside && !onScreen
              ? () =>
                  openBeside({
                    workspacePath: task.workspacePath,
                    ...(task.workspaceIdentity?.trim() ? { workspaceIdentity: task.workspaceIdentity } : {}),
                    ...(remoteSessionId ? { remoteSessionId } : {}),
                    sessionId: task.taskId,
                  })
              : undefined
          }
          folderOrg={folderOrg}
          favourites={favOrg.favourites}
          onToggleFavourite={() => updateFavs((o) => toggleFavourite(o, task.taskId))}
          onMove={(folderId) => updateFolders((o) => moveToFolder(o, task.taskId, folderId))}
          onMoveToNewFolder={() => {
            const id = newFolderId(folderOrg.folders);
            updateFolders((o) => {
              const created = addFolder(o, "New folder");
              return moveToFolder(created.next, task.taskId, created.id);
            });
            onFolderCreated?.(id);
          }}
        />
        <TaskGroupTaskMenu task={task} />
      </>
    ),
    [task, folderOrg, favOrg.favourites, updateFavs, updateFolders, onFolderCreated, openBeside, onScreen, remoteSessionId],
  );
  // Project identity details are carried only by the project entry; session rows use the task card and do not reuse the project details.
  // v127 (bug 4): right-click the group tag renames the group inline, from every list (grouped view already had it).
  const [groupRenaming, setGroupRenaming] = useState(false);
  const [groupRenameDraft, setGroupRenameDraft] = useState("");
  const isSystemGroup = rowGroupId === CRON_DEFAULT_GROUP_ID || rowGroupId === OFF_PEAK_DEFAULT_GROUP_ID;
  // v129: "Rename group" also lives in the chat row's Move-to-group menu; it asks this tag to open inline.
  useEffect(() => {
    if (!rowGroupId || isSystemGroup) return;
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ groupId?: string }>).detail;
      if (detail?.groupId !== rowGroupId) return;
      setGroupRenameDraft(rowGroup?.title ?? "");
      setGroupRenaming(true);
    };
    window.addEventListener("spark:rename-group-requested", onRequest);
    return () => window.removeEventListener("spark:rename-group-requested", onRequest);
  }, [rowGroupId, isSystemGroup, rowGroup?.title]);
  const commitGroupRename = () => {
    const next = groupRenameDraft.trim();
    setGroupRenaming(false);
    if (!next || !rowGroupId || !taskGroups || next === rowGroup?.title) return;
    void taskGroups.save({ id: rowGroupId, title: next }).catch(() => {
      toast(intl.formatMessage({ id: "taskGroup.renameFailed" }));
    });
  };
  return (
    // Each row renders TaskList independently, and the outer spacing keeps the selected and hover backgrounds from sticking together.
    <div className="py-px">
      {/* v116b item 39: a chat in a group shows its group name in the group colour, in every list (not only the By group view). */}
      {rowGroup ? (
        <div
          data-testid="task-row-group-tag"
          className="flex items-center gap-1 px-2.5 pt-0.5 text-[10px] font-bold leading-none"
        >
          {groupRenaming ? (
            <input
              data-testid="task-group-tag-rename-input"
              aria-label={intl.formatMessage({ id: "taskGroup.renameGroup" })}
              value={groupRenameDraft}
              autoFocus
              onClick={(event) => event.stopPropagation()}
              onChange={(event) => setGroupRenameDraft(event.target.value)}
              onBlur={commitGroupRename}
              onKeyDown={(event) => {
                if (event.key === "Enter") commitGroupRename();
                if (event.key === "Escape") setGroupRenaming(false);
              }}
              className="max-w-full rounded border border-border bg-surface px-1 text-[10px] font-bold leading-none text-foreground"
            />
          ) : (
            <ContextMenu modal={false}>
              <ContextMenuTrigger asChild>
                <span
                  onContextMenu={(event) => event.stopPropagation()}
                  className="inline-flex max-w-full items-center truncate rounded-full px-2 py-0.5 text-[#101018]"
                  style={{ backgroundColor: TASK_GROUP_SOLID_COLOR[rowGroup.color] }}
                >
                  {rowGroup.title}
                </span>
              </ContextMenuTrigger>
              {!isSystemGroup ? (
                <ContextMenuContent>
                  <ContextMenuItem
                    data-testid="task-group-tag-rename"
                    onSelect={() => {
                      setGroupRenameDraft(rowGroup.title);
                      setGroupRenaming(true);
                    }}
                  >
                    {intl.formatMessage({ id: "taskGroup.renameGroup" })}
                  </ContextMenuItem>
                </ContextMenuContent>
              ) : null}
            </ContextMenu>
          )}
        </div>
      ) : null}
      <TaskList
        organizationActions={organizationActions}
        workspacePath={task.workspacePath}
        workspaceIdentity={task.workspaceIdentity}
        remoteSessionId={remoteSessionId ?? undefined}
        // pinnedTasks is responsible only for the marker style; the real render set of TaskList is always tasks.
        tasks={rows}
        pinnedTasks={task.pinned ? rows : EMPTY}
        activeTaskId={isActive ? task.taskId : null}
        isWorkspaceActive={presentation.activeWorkspaceKey === workspaceKey}
        mobileActiveTaskKey={presentation.mobileActiveTaskKey}
        onOpenFileTree={
          presentation.onOpenTaskFiles &&
          showFiles &&
          (!task.workspaceIdentity?.trim() || remoteSessionId)
            ? openFiles
            : undefined
        }
        showCreateButton={false}
        showFooter={false}
        showEmptyState={false}
        // Reason: the old wiring passed only sorting and missed the timeline style, so the directory info and the idle gray dot disappeared.
        taskRowVariant={variant}
        hoverEnabled={!presentation.isWebRemoteControl}
        sortBy="updated"
        onSelectTask={select}
        onRenameTask={rename}
        onSetTaskPinned={pin}
        onArchiveTask={archive}
        onDeleteTask={remove}
        isArchived={task.archived}
        onSetTaskUnread={unread}
        renameOnDoubleClick={renameOnDoubleClick}
      />
    </div>
  );
});

export function ProjectTaskRows({
  tasks,
  onSelect,
  refresh,
  kind = "project",
  showEmptyState = true,
}: {
  showEmptyState?: boolean;
  kind?: "project" | "pinned" | "timeline" | "unread";
  tasks: ProjectTask[];
  onSelect: ProjectSidebarProps["onSelectTask"];
  refresh(): Promise<void>;
}) {
  const { intl, locale } = useSparkIntl();
  const chronological = kind === "timeline" || kind === "unread";
  const pageSize = chronological ? 20 : 5;
  const [limit, setLimit] = useState(pageSize);
  const [showAll, setShowAll] = useState(false);
  const ordered = useMemo(
    () => [...tasks].sort((a, b) => compareProjectTaskRows(a, b, kind)),
    [tasks, kind],
  );
  // v38: folders apply to the plain project lists only (not pinned, timeline, unread).
  const foldersEnabled = kind === "project";
  const orgKey = useMemo(() => {
    const keys = new Set(tasks.map((task) => task.workspaceIdentity?.trim() || task.workspacePath));
    return keys.size === 1 ? [...keys][0] : "home";
  }, [tasks]);
  const [organise, updateOrganise] = useSparkChatOrganise(orgKey);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const draggingTaskIdRef = useRef<string | null>(null);
  const grouped = useMemo(
    () => (foldersEnabled ? groupTasks(ordered, organise) : null),
    [foldersEnabled, ordered, organise],
  );
  const listed = grouped ? grouped.loose : ordered;
  // v44 Clear (Zen idea): archive the chats that are neither favourite, pinned nor in a folder; Undo restores them.
  const [favForClear] = useSparkChatOrganise(FAVOURITES_KEY);
  const clearable = useMemo(
    () => (grouped ? selectClearable(grouped.loose, favForClear.favourites) : []),
    [grouped, favForClear.favourites],
  );
  const clearChats = useCallback(async () => {
    const ids = clearable.map((t) => t.taskId);
    // Only the visible rows are mounted (5 at first); show all so every chat has registered its archive function.
    setLimit(Math.max(ids.length + 5, 5));
    // v52: wait until every row has registered its archive function (up to 3 s) instead of a fixed 450 ms.
    for (let waited = 0; waited < 3000 && ids.some((id) => !getTaskArchiver(id)); waited += 150) {
      await new Promise((r) => setTimeout(r, 150));
    }
    const done: string[] = [];
    for (const id of ids) {
      const fn = getTaskArchiver(id);
      if (!fn) continue;
      try {
        await fn(true);
        done.push(id);
      } catch {
        // keep going; the toast reports how many worked
      }
    }
    await refresh();
    toast(`${done.length} chats archived. Favourites, pinned and folders stay. A schedule tied to an archived chat is paused; Undo does not resume it.`, {
      durationMs: 8000,
      actionLabel: "Undo",
      onAction: () => {
        void (async () => {
          for (const id of done) {
            try {
              await getTaskArchiver(id)?.(false);
            } catch {
              // ignore
            }
          }
          await refresh();
        })();
      },
    });
  }, [clearable, refresh]);
  const visible =
    kind === "pinned" ? (showAll ? ordered : ordered.slice(0, 20)) : listed.slice(0, limit);
  const hasMore = kind === "pinned" ? ordered.length > 20 : listed.length > limit;
  const splitIndex = useWorkbenchGroupStore((state) => state.sessionIndex);
  const splitGroups = useWorkbenchGroupStore((state) => state.groups);
  const splitPlan = useMemo(
    () => planSplitGroupEntries(visible, splitIndex, splitGroups),
    [visible, splitIndex, splitGroups],
  );
  // Item 29: the + asks what to create. New chat lands in this list's project (or the current one when the list mixes projects).
  const listContext = useContext(ProjectTaskListContext);
  const projectDirectory = useOptionalProjectDirectory();
  const projectGroups = projectDirectory?.groups ?? null;
  const setSidebarView = projectDirectory?.preferences?.setView;
  const newChat = useCallback(() => {
    const first = tasks[0];
    const sameWorkspace =
      first && new Set(tasks.map((t) => t.workspaceIdentity?.trim() || t.workspacePath)).size === 1;
    if (first && sameWorkspace) {
      listContext.onCreateTask?.({
        targetWorkspace: {
          ...(first.hostId !== "local" ? { hostId: first.hostId } : {}),
          workspacePath: first.workspacePath,
          ...(first.workspaceIdentity?.trim() ? { workspaceIdentity: first.workspaceIdentity } : {}),
        },
      });
    } else {
      listContext.onCreateTask?.();
    }
  }, [tasks, listContext]);
  const newGroup = useCallback(() => {
    if (!projectGroups) return;
    void projectGroups
      .save({ title: intl.formatMessage({ id: "taskGroup.defaultTitle" }) })
      .then(() => {
        // v116 item 32: groups are drawn only in the Grouped view. The Projects view showed nothing, so switch to it after creating.
        setSidebarView?.("grouped");
      })
      .catch(() => {
        toast(intl.formatMessage({ id: "taskGroup.createFailed" }));
        void projectGroups.refresh();
      });
  }, [projectGroups, intl, setSidebarView]);
  const renderRow = (task: ProjectTask) => (
    <ProjectTaskRow
      key={JSON.stringify([task.hostId, task.workspaceIdentity?.trim() || task.workspacePath, task.taskId])}
      task={task}
      onSelect={onSelect}
      refresh={refresh}
      variant="default"
      showFiles={false}
      orgKey={foldersEnabled ? orgKey : undefined}
      onFolderCreated={foldersEnabled ? setEditingFolderId : undefined}
    />
  );
  const headings = chronological
    ? timelineDateHeadings(
        visible.map((task) => task.updatedAt),
        Date.now(),
        locale,
      )
    : [];
  // Reason: after reusing TaskList row by row, an empty array no longer mounts the old empty state; the list owner shows it once, uniformly.
  if (!tasks.length)
    return kind === "pinned" || !showEmptyState ? null : (
      <div
        className="px-8.5 py-2 text-ui-base text-foreground-subtlest"
        data-testid="project-no-tasks"
      >
        {intl.formatMessage({
          id: kind === "unread" ? "taskList.noUnreadTasks" : "taskList.noTasks",
        })}
      </div>
    );
  return (
    <div
      onDragStartCapture={(e) => {
        const li = (e.target as HTMLElement).closest?.("[data-task-id]");
        draggingTaskIdRef.current = li?.getAttribute("data-task-id") ?? null;
      }}
      onDragEnd={() => {
        draggingTaskIdRef.current = null;
      }}
      className={kind === "pinned" || chronological ? "px-2" : undefined}
      data-testid={
        kind === "pinned"
          ? "project-pinned-tasks"
          : chronological
            ? `project-${kind}-tasks`
            : undefined
      }
    >
      {kind === "pinned" ? (
        // Reason: the refactor missed the outer spacing of the original pinned area, and downgraded the section title to the auxiliary font size.
        <h3 className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-foreground-subtlest">
          {intl.formatMessage({ id: "taskList.pinnedSection" })}
        </h3>
      ) : null}
      {foldersEnabled ? (
        <SectionLabel
          action={
            <span className="flex items-center gap-1">
              {clearable.length > 0 ? (
                <button
                  type="button"
                  data-testid="spark-clear-chats"
                  title="Archive every chat that is not a favourite, pinned or in a folder. You can undo."
                  onClick={clearChats}
                  className="rounded-md px-1.5 text-[10px] font-semibold normal-case tracking-normal text-foreground-subtle outline-none hover:bg-surface-hover hover:text-foreground"
                >
                  Clear {clearable.length}
                </button>
              ) : null}
              <ChatsPlusMenu
                onNewChat={newChat}
                onNewFolder={() => {
                  setEditingFolderId(newFolderId(organise.folders));
                  updateOrganise((o) => addFolder(o, "New folder").next);
                }}
                onNewGroup={projectGroups?.available ? newGroup : undefined}
              />
            </span>
          }
        >
          Chats
        </SectionLabel>
      ) : null}
      {grouped && organise.folders.length > 0 ? (
        <div
          data-testid="spark-folders"
          className="pb-1"
        >
          {organise.folders.map((folder) => (
            <div key={folder.id}>
              <FolderHeader
                folder={folder}
                count={grouped.byFolder[folder.id]?.length ?? 0}
                startEditing={editingFolderId === folder.id}
                onToggle={() => updateOrganise((o) => toggleFolder(o, folder.id))}
                onRename={(name) => {
                  setEditingFolderId(null);
                  updateOrganise((o) => renameFolder(o, folder.id, name));
                }}
                onDelete={() => updateOrganise((o) => deleteFolder(o, folder.id))}
                onDropTask={() => {
                  const id = draggingTaskIdRef.current;
                  draggingTaskIdRef.current = null;
                  if (id) updateOrganise((o) => moveToFolder(o, id, folder.id));
                }}
              />
              {folder.open ? (
                <div className="pl-3">{(grouped.byFolder[folder.id] ?? []).map(renderRow)}</div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {visible.map((task, index) => (
        // The date title and the rows share the full task key; an update across date segments must not remount the task row being operated on.
        <Fragment
          key={JSON.stringify([
            task.hostId,
            task.workspaceIdentity?.trim() || task.workspacePath,
            task.taskId,
          ])}
        >
          {headings[index] ? (
            <h3
              data-timeline-date-heading={headings[index].key}
              className="px-2.5 pt-2 pb-1 text-ui-base font-medium text-foreground-subtle"
            >
              {intl.formatMessage({ id: headings[index].id }, headings[index].values)}
            </h3>
          ) : null}
          {splitPlan.leaders.get(task.taskId) ? (
            <SplitGroupRow
              groupId={splitPlan.leaders.get(task.taskId)!.groupId}
              members={splitPlan.leaders.get(task.taskId)!.members}
            />
          ) : null}
          <div className={splitPlan.folded.has(task.taskId) ? "hidden" : undefined}>
          <ProjectTaskRow
            task={task}
            onSelect={onSelect}
            refresh={refresh}
            variant={chronological ? "timeline" : "default"}
            orgKey={foldersEnabled ? orgKey : undefined}
            onFolderCreated={foldersEnabled ? setEditingFolderId : undefined}
            showFiles={kind === "pinned"}
            // Clicking by unread first clears the unread and removes the row, leaving the second click no target; this view keeps right-click rename.
            renameOnDoubleClick={kind !== "unread"}
          />
          </div>
        </Fragment>
      ))}
      {hasMore ? (
        <Button
          data-task-list-show-more="true"
          variant="ghost"
          size="sm"
          // Reason: the pagination entry wrongly used the auxiliary font size and secondary color, inconsistent with the task title and empty state; brighten only on interaction.
          className="ml-8.5 h-auto p-0 text-ui-base text-foreground-subtlest hover:bg-transparent focus-visible:text-foreground"
          onClick={() =>
            kind === "pinned" ? setShowAll((value) => !value) : setLimit((n) => n + pageSize)
          }
        >
          {intl.formatMessage({
            id: kind === "pinned" && showAll ? "taskList.showLess" : "taskList.showMore",
          })}
        </Button>
      ) : null}
    </div>
  );
}
