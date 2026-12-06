import { emptyUserGroupIds } from "@/lib/sparkEmptyGroups.js";
import { buildTaskWorkspaceKey } from "@/lib/taskQueryCache.js";
import { useComposerClientNamespace } from "@/hooks/useServices.js";
import { readComposerWorkspaceScope } from "@/v4/composer/composerDraftStore.js";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type Dispatch,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { DndContext, DragOverlay } from "@dnd-kit/core";
import { Hash, Maximize2, Minimize2 } from "lucide-react";
import { OFF_PEAK_DEFAULT_GROUP_ID } from "@spark/shared";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { TaskRenameDialog } from "@/TaskRenameDialog.js";
import { useProjectDirectory } from "@/project-sidebar/ProjectDirectoryProvider.js";
import { ProjectTaskListContext } from "@/project-sidebar/ProjectTaskListContext.js";
import type {
  ProjectTask,
  ProjectSidebarProps,
  MoveGroupNode,
  TaskGroupColor,
} from "@/project-sidebar/contract.js";
import { groupTaskRef } from "@/project-sidebar/grouped-view.js";
import {
  readGroupedTaskCollapsedGroupIds,
  persistGroupedTaskCollapsedGroupIds,
} from "@/project-sidebar/grouped-expansion.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { buildGroupedTaskView, groupedMoveCommand } from "@/project-sidebar/grouped/model.js";
import { GroupItem } from "@/project-sidebar/grouped/group-item.js";
import { GroupedTaskItem } from "@/project-sidebar/grouped/task-item.js";
import { GroupedDraftTaskRow } from "@/project-sidebar/grouped/draft-task-row.js";
import { GroupDragOverlay } from "@/project-sidebar/grouped/group-drag-overlay.js";
import { StickyGroupHeader } from "@/project-sidebar/grouped/sticky-group-header.js";
import { StickyGroupHeaderSlot } from "@/project-sidebar/grouped/sticky-group-header-slot.js";
import { VirtualizedGroupedTopLevelList } from "@/project-sidebar/grouped/virtualized-top-level-list.js";
import { useGroupedDrag } from "@/project-sidebar/grouped/useGroupedDrag.js";
import {
  GROUPED_TASK_DROP_ANIMATION,
  findNearestScrollableAncestor,
  resolveStickyGroupedTaskGroupId,
} from "@/project-sidebar/grouped/drag.js";
import { taskKey } from "@/project-sidebar/grouped/ids.js";
import {
  findTaskInGroupedView,
  moveTaskByMenu,
  moveTaskToTopByMenu,
} from "@/project-sidebar/grouped/view.js";
import { mutateProjectTask, type ProjectTaskMutation } from "@/project-sidebar/task-mutation.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { resolveRemoteWorkspaceSessionIdForTarget } from "@/hooks/useResolvedRemoteWorkspaceSessionId.js";
import { useRemoteWorkspaceSessionStore } from "@/store/remoteWorkspaceSessionStore.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import {
  clearV4ComposerDraftTaskGroup,
  readV4ComposerDraft,
  V4_DRAFT_SCOPE_ROOT,
} from "@/v4/composer/composerDraftStore.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { toast } from "@/components/ui/toast.js";
import { logger } from "@/logger.js";

/** Restores the components and gestures from before deletion (fd2f4f38a4a^1); only the old fact cache/applyOrder is rewired to the current owner. */
export function TaskGroupedView({
  tasks,
  onSelect,
  refresh,
  onCreate,
  workspacePath,
  workspaceIdentity,
  onOpenAutomations,
  toolbarTarget,
  stickyTarget,
  scrollRef,
}: {
  tasks: ProjectTask[];
  onSelect: ProjectSidebarProps["onSelectTask"];
  refresh(): Promise<void>;
  onCreate(groupId: string | null): void;
  workspacePath: string;
  workspaceIdentity?: string;
  onOpenAutomations?: () => void;
  toolbarTarget: HTMLElement | null;
  stickyTarget: HTMLElement | null;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const { groups: organization, loading } = useProjectDirectory();
  const { intl } = useSparkIntl();
  const presentation = useContext(ProjectTaskListContext);
  const { sparkTaskService: service, windowControllerService: controller } =
    useBaseWorkspaceServices();
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const composerClientNamespace = useComposerClientNamespace();
  const draftScope = readComposerWorkspaceScope(
    workspacePath,
    workspaceIdentity,
    composerClientNamespace,
  );
  const activeTaskId = useSparkSessionStore(
    (state) => state.workspaces[workspaceKey]?.activeTaskId ?? null,
  );
  const draftFocusVersion = useSparkSessionStore(
    (state) => state.workspaces[workspaceKey]?.draftFocusVersion,
  );
  // An empty body is no longer persisted; group rows subscribe to the existing in-memory draft, and cannot rely on localStorage or manual redraw to maintain ownership.
  const currentDraftGroupId = useSparkSessionStore(
    (state) => state.workspaces[workspaceKey]?.draftTaskGroupId,
  );
  // When viewing a session only the not-yet-submitted text draft is shown; the first send has removed the saved record, and an old in-memory placement must not be revived.
  const draftGroupId = activeTaskId
    ? readV4ComposerDraft(workspacePath, workspaceIdentity, V4_DRAFT_SCOPE_ROOT, draftScope)
        ?.taskGroupId
    : currentDraftGroupId;
  const [collapsed, setCollapsed] = useState(readGroupedTaskCollapsedGroupIds);
  const changeCollapsed = useCallback<Dispatch<SetStateAction<Set<string>>>>((update) => {
    setCollapsed((current) => (typeof update === "function" ? update(current) : update));
  }, []);
  useEffect(() => {
    persistGroupedTaskCollapsedGroupIds(collapsed);
  }, [collapsed]);
  const [newGroupSetupId, setNewGroupSetupId] = useState<string | null>(null);
  const confirmDialog = useConfirmDialog();
  const [renamingTask, setRenamingTask] = useState<ProjectTask | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!renamingTask) return;
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [renamingTask]);
  const remoteState = useRemoteWorkspaceSessionStore(
    useShallow((state) => ({
      sessionsById: state.sessionsById,
      sessionIdByWorkspaceIdentity: state.sessionIdByWorkspaceIdentity,
      sessionIdByWorkspacePath: state.sessionIdByWorkspacePath,
    })),
  );
  const getTaskRemoteSessionId = useCallback(
    (task: ProjectTask) => {
      // Resolve only the existing attachment; the full identity keeps another remote with the same path from being crossed.
      return (
        resolveRemoteWorkspaceSessionIdForTarget({
          ...task,
          state: remoteState,
        }) ?? undefined
      );
    },
    [remoteState],
  );
  const authoritativeView = useMemo(
    () => buildGroupedTaskView(tasks, organization.structure),
    [tasks, organization.structure],
  );
  const report = (error: unknown, messageId = "taskGroup.updateFailed") => {
    logger.error("[task-groups] Group operation failed", error);
    toast(intl.formatMessage({ id: messageId }));
  };
  const action = (work: () => Promise<unknown>, messageId?: string) => {
    void work().catch((error) => report(error, messageId));
  };
  const move = async (command: MoveGroupNode) => {
    try {
      await organization.move(command);
    } catch (error) {
      report(error);
      await organization.refresh();
    }
  };
  const drag = useGroupedDrag({
    authoritativeView,
    collapsedGroupIds: collapsed,
    onCollapsedGroupIdsChange: changeCollapsed,
    onMove: move,
  });
  const selectGroups = useShallow((nodes: typeof drag.view.nodes) =>
    nodes.flatMap((node) => (node.type === "group" ? [node.group] : [])),
  );
  const groups = selectGroups(drag.view.nodes);
  const allExpanded = groups.every((group) => !collapsed.has(group.id));
  const toggleCollapsed = (id: string) =>
    changeCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const createTask = (groupId: string | null) => {
    if (groupId === OFF_PEAK_DEFAULT_GROUP_ID) {
      onOpenAutomations?.();
      return;
    }
    if (groupId)
      changeCollapsed((current) => {
        const next = new Set(current);
        next.delete(groupId);
        return next;
      });
    onCreate(groupId);
  };
  const closeDraft = () => {
    clearV4ComposerDraftTaskGroup(workspacePath, workspaceIdentity, draftScope);
    useSparkSessionStore.getState().clearDraftTaskGroup(workspacePath, workspaceIdentity);
  };
  useEffect(() => {
    if (draftGroupId !== null || !drag.root.current) return;
    const root = drag.root.current;
    const frame = requestAnimationFrame(() =>
      findNearestScrollableAncestor(root)?.scrollTo({ top: 0 }),
    );
    return () => cancelAnimationFrame(frame);
  }, [draftFocusVersion, draftGroupId, drag.root]);
  const mutate = async (task: ProjectTask, mutation: ProjectTaskMutation) => {
    const result = await mutateProjectTask(
      { service, controller },
      task,
      mutation,
      getTaskRemoteSessionId(task),
    );
    if ((mutation.kind === "archive" && mutation.archived) || mutation.kind === "delete")
      useSparkSessionStore
        .getState()
        .removeTaskState(task.workspacePath, task.taskId, task.workspaceIdentity);
    await refresh();
    return result;
  };
  const moveTask = (task: ProjectTask, groupId?: string | null) => {
    const next =
      groupId === undefined
        ? moveTaskToTopByMenu(authoritativeView, task)
        : moveTaskByMenu(authoritativeView, task, groupId);
    const command = groupedMoveCommand(authoritativeView, next, {
      type: "task",
      task: groupTaskRef(task),
    });
    if (command) void move(command);
  };
  const updateColor = (id: string, color: TaskGroupColor) =>
    action(() => organization.save({ id, color }));
  // v133: Delete group. The group goes away, its chats stay and become ungrouped (nothing is deleted).
  const ungroup = (id: string) =>
    action(async () => {
      const node = authoritativeView.nodes.find((n) => n.type === "group" && n.group.id === id);
      const count = node && node.type === "group" ? node.tasks.length : 0;
      if (count > 0) {
        const ok = await confirmDialog({
          intent: "task-group-delete",
          title: intl.formatMessage({ id: "taskGroup.deleteConfirmTitle" }, { count }),
          description: intl.formatMessage({ id: "taskGroup.deleteConfirmBody" }),
        });
        if (!ok) return;
      }
      await organization.ungroup(id);
    }, "taskGroup.ungroupFailed");
  const emptyGroups = emptyUserGroupIds(authoritativeView);
  const deleteEmptyGroups = () =>
    action(async () => {
      const ids = emptyUserGroupIds(authoritativeView);
      if (!ids.length) return;
      const ok = await confirmDialog({
        intent: "task-group-delete-empty",
        title: intl.formatMessage({ id: "taskGroup.deleteEmptyTitle" }, { count: ids.length }),
        description: intl.formatMessage({ id: "taskGroup.deleteEmptyBody" }),
      });
      if (!ok) return;
      for (const id of ids) await organization.ungroup(id);
    }, "taskGroup.ungroupFailed");
  const getWorkspaceLabel = (task: Pick<ProjectTask, "workspacePath" | "workspacePurpose">) =>
    task.workspacePurpose === "conversation"
      ? intl.formatMessage({ id: "workspaceSidebar.conversationsSection" })
      : task.workspacePath.split(/[\\/]/).filter(Boolean).at(-1) || task.workspacePath;
  const rowActions = {
    onSelectTask: (path: string, id: string, identity?: string) => {
      const task = findTaskInGroupedView(
        authoritativeView,
        taskKey({ workspacePath: path, taskId: id, workspaceIdentity: identity }),
      );
      onSelect(path, id, identity, task ? getTaskRemoteSessionId(task) : undefined, task?.unreadAt);
    },
    onCloseTask: (task: ProjectTask) =>
      action(() => mutate(task, { kind: "archive", archived: true }), "taskList.archiveFailed"),
    onArchiveTask: (task: ProjectTask) =>
      action(() => mutate(task, { kind: "archive", archived: true }), "taskList.archiveFailed"),
    // Spark: Delete = a safe copy is written to ~/.spark/v2/trash first, then the task is hidden. Nothing is erased.
    onDeleteTask: (task: ProjectTask) =>
      action(async () => {
        const ok = await confirmDialog({
          title: intl.formatMessage({ id: "taskList.deleteConfirmTitle" }, { title: task.title ?? "" }),
          description: intl.formatMessage({ id: "taskList.deleteConfirmBody" }),
        });
        if (!ok) return;
        await mutate(task, { kind: "delete" });
      }, "taskList.deleteFailed"),
    onOpenFileTree: presentation.onOpenTaskFiles
      ? (task: ProjectTask) =>
          action(() => presentation.onOpenTaskFiles!(task, getTaskRemoteSessionId(task)))
      : undefined,
    onMoveTaskToGroup: (task: ProjectTask, id: string | null) => moveTask(task, id),
    onMoveTaskToTop: (task: ProjectTask) => moveTask(task),
    onStartRenameTask: (task: ProjectTask) => {
      setRenamingTask(task);
      setRenameDraft(task.title ?? "");
    },
    onMarkTaskAsUnread: (task: ProjectTask) =>
      action(() => mutate(task, { kind: "mark-unread" }), "taskList.markAsUnreadFailed"),
  };
  // Bug root cause: one task activity rebuilds the whole group's row callbacks, breaking through the memo of all unchanged tasks.
  // Row events are forwarded only to the most recently committed implementation, which both stabilizes references and avoids capturing stale tasks/groups and remote addresses.
  const rowActionsRef = useRef(rowActions);
  useLayoutEffect(() => {
    rowActionsRef.current = rowActions;
  });
  const stableRowActions = useMemo(
    () => ({
      onSelectTask: (...args: Parameters<typeof rowActions.onSelectTask>) =>
        rowActionsRef.current.onSelectTask(...args),
      onCloseTask: (task: ProjectTask) => rowActionsRef.current.onCloseTask(task),
      onArchiveTask: (task: ProjectTask) => rowActionsRef.current.onArchiveTask(task),
      onDeleteTask: (task: ProjectTask) => rowActionsRef.current.onDeleteTask(task),
      onOpenFileTree: (task: ProjectTask) => rowActionsRef.current.onOpenFileTree?.(task),
      onMoveTaskToGroup: (task: ProjectTask, id: string | null) =>
        rowActionsRef.current.onMoveTaskToGroup(task, id),
      onMoveTaskToTop: (task: ProjectTask) => rowActionsRef.current.onMoveTaskToTop(task),
      onStartRenameTask: (task: ProjectTask) => rowActionsRef.current.onStartRenameTask(task),
      onMarkTaskAsUnread: (task: ProjectTask) => rowActionsRef.current.onMarkTaskAsUnread(task),
    }),
    [],
  );
  const rowCallbacks = {
    ...stableRowActions,
    onOpenFileTree: presentation.onOpenTaskFiles ? stableRowActions.onOpenFileTree : undefined,
    groups,
    tooltipsDisabled: drag.dragging,
  };
  // Bug root cause: first-send admission changes the global activeTaskId, and passing it to every row refreshes even the outer layer of unselected rows.
  // Derive the row's own selected state at list assembly, keeping the memo inputs of the whole unrelated row unchanged.
  const rowSelection = (task: ProjectTask) => {
    const key = buildTaskWorkspaceKey(task.workspacePath, task.workspaceIdentity);
    return {
      isActive:
        buildTaskWorkspaceKey(workspacePath, workspaceIdentity) === key &&
        activeTaskId === task.taskId,
      isMobileActive: presentation.mobileActiveTaskKey === `${key}:${task.taskId}`,
    };
  };
  const [stickyId, setStickyId] = useState<string | null>(null);
  useEffect(() => {
    const root = drag.root.current;
    if (!root || drag.dragging) {
      setStickyId(null);
      return;
    }
    // On the first frame of the expand animation there is no overflow yet, and that must not cause later scrolls to go unsubscribed; the current scroll owner is provided directly by the sidebar.
    const scroll = scrollRef.current;
    if (!scroll) {
      setStickyId(null);
      return;
    }
    let frame: number | null = null;
    const update = () => {
      frame = null;
      setStickyId(resolveStickyGroupedTaskGroupId(root));
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(update);
    };
    update();
    scroll.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      scroll.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
    };
  }, [scrollRef, drag.root, drag.dragging, drag.view.nodes, collapsed, draftGroupId]);
  const sticky = drag.view.nodes.find(
    (node) => node.type === "group" && node.group.id === stickyId,
  );
  const activeTask = drag.activeTaskKey
    ? findTaskInGroupedView(drag.view, drag.activeTaskKey)
    : null;
  const activeGroup = drag.view.nodes.find(
    (node) => node.type === "group" && node.group.id === drag.activeGroupId,
  );
  const overlayStyle = drag.width ? { width: `${drag.width}px` } : undefined;
  const toggleLabel = intl.formatMessage({
    id: allExpanded ? "taskGroup.collapseAll" : "taskGroup.expandAll",
  });
  return (
    <>
      {toolbarTarget &&
        createPortal(
          <>
            <ControlHintTooltip title={toggleLabel}>
              <Button
                variant="ghost"
                size="icon-sm"
                className="shrink-0 text-foreground-subtle hover:text-foreground"
                aria-label={toggleLabel}
                data-testid="task-group-toggle-all"
                disabled={!groups.length}
                onClick={() =>
                  changeCollapsed(
                    allExpanded ? new Set(groups.map((group) => group.id)) : new Set(),
                  )
                }
              >
                {allExpanded ? (
                  <Minimize2 className="size-3.5" />
                ) : (
                  <Maximize2 className="size-3.5" />
                )}
              </Button>
            </ControlHintTooltip>
            <ControlHintTooltip title={intl.formatMessage({ id: "taskGroup.newGroup" })}>
              <Button
                variant="ghost"
                size="icon-sm"
                className="shrink-0 text-foreground-subtle hover:text-foreground"
                data-testid="task-group-add"
                aria-label={intl.formatMessage({ id: "taskGroup.newGroup" })}
                disabled={!organization.available}
                onClick={() =>
                  action(async () => {
                    const group = await organization.save({
                      title: intl.formatMessage({ id: "taskGroup.defaultTitle" }),
                    });
                    setNewGroupSetupId(group.id);
                  }, "taskGroup.createFailed")
                }
              >
                <Hash className="size-3.5" />
              </Button>
            </ControlHintTooltip>
          </>,
          toolbarTarget,
        )}
      {stickyTarget &&
        createPortal(
          <StickyGroupHeaderSlot
            header={
              sticky?.type === "group" ? (
                <StickyGroupHeader
                  node={sticky}
                  collapsed={collapsed.has(sticky.group.id)}
                  tooltipsDisabled={drag.dragging}
                  onCreateTask={() => createTask(sticky.group.id)}
                  onToggleCollapsed={toggleCollapsed}
                  onUpdateGroupColor={updateColor}
                  onUngroupGroup={ungroup}
                  emptyGroupCount={emptyGroups.length}
                  onDeleteEmptyGroups={deleteEmptyGroups}
                />
              ) : null
            }
          />,
          stickyTarget,
        )}
      <TaskRenameDialog
        open={renamingTask !== null}
        value={renameDraft}
        inputRef={renameInputRef}
        intl={intl}
        onOpenChange={(open) => {
          if (!open) setRenamingTask(null);
        }}
        onChange={setRenameDraft}
        onCancel={() => setRenamingTask(null)}
        onConfirm={() =>
          action(async () => {
            if (!renamingTask) return;
            await mutate(renamingTask, { kind: "rename", title: renameDraft.trim() });
            setRenamingTask(null);
          }, "taskList.renameFailed")
        }
      />
      <DndContext {...drag.dnd}>
        <div ref={drag.root} className="px-2 pb-4" data-testid="task-grouped-view">
          {draftGroupId === null && (
            <GroupedDraftTaskRow
              active={!activeTaskId}
              workspaceLabel={getWorkspaceLabel({ workspacePath })}
              onSelect={() => createTask(null)}
              onClose={closeDraft}
            />
          )}
          <VirtualizedGroupedTopLevelList
            nodes={drag.view.nodes}
            isGroupCollapsed={(id) => collapsed.has(id)}
            renderNode={(node) =>
              node.type === "group" ? (
                <div key={node.group.id} data-grouped-layout-key={`group:${node.group.id}`}>
                  <GroupItem
                    {...rowCallbacks}
                    activeWorkspacePath={workspacePath}
                    activeWorkspaceIdentity={workspaceIdentity}
                    activeTaskId={activeTaskId}
                    mobileActiveTaskKey={presentation.mobileActiveTaskKey}
                    node={node}
                    getTaskRemoteSessionId={getTaskRemoteSessionId}
                    getTaskWorkspaceLabel={getWorkspaceLabel}
                    onCreateTask={() => createTask(node.group.id)}
                    hasDraftTask={draftGroupId === node.group.id}
                    draftTaskActive={!activeTaskId}
                    draftWorkspaceLabel={getWorkspaceLabel({ workspacePath })}
                    onSelectDraftTask={() => createTask(node.group.id)}
                    onCloseDraftTask={closeDraft}
                    onRenameGroup={(id, title) =>
                      action(() => organization.save({ id, title }), "taskGroup.renameFailed")
                    }
                    onUpdateGroupColor={updateColor}
                    onUngroupGroup={ungroup}
                  emptyGroupCount={emptyGroups.length}
                  onDeleteEmptyGroups={deleteEmptyGroups}
                    newGroupSetup={newGroupSetupId === node.group.id}
                    onNewGroupSetupStarted={(id) =>
                      setNewGroupSetupId((current) => (current === id ? null : current))
                    }
                    collapsed={collapsed.has(node.group.id)}
                    onToggleCollapsed={toggleCollapsed}
                    activeDragTaskKey={drag.activeTaskKey}
                    activeDragGroupId={drag.activeGroupId}
                  />
                </div>
              ) : (
                <GroupedTaskItem
                  {...rowCallbacks}
                  key={taskKey(node.task)}
                  {...rowSelection(node.task)}
                  task={node.task}
                  remoteSessionId={getTaskRemoteSessionId(node.task)}
                  workspaceLabel={getWorkspaceLabel(node.task)}
                  dragId={taskKey(node.task)}
                  dragging={drag.activeTaskKey === taskKey(node.task)}
                />
              )
            }
          />
          {drag.view.nodes.length === 0 && draftGroupId === undefined && !loading && (
            <div className="px-3 py-2 text-ui-base text-foreground-subtle">
              {intl.formatMessage({ id: "taskList.noTasks" })}
            </div>
          )}
          {organization.error && (
            <p role="alert" className="px-3 text-ui-sm text-destructive">
              {organization.error}
            </p>
          )}
        </div>
        {createPortal(
          <DragOverlay dropAnimation={GROUPED_TASK_DROP_ANIMATION}>
            {activeTask ? (
              <div
                className="transition-[width,max-width] duration-150 ease-out motion-reduce:transition-none"
                style={overlayStyle}
              >
                <GroupedTaskItem
                  {...rowCallbacks}
                  {...rowSelection(activeTask)}
                  task={activeTask}
                  remoteSessionId={getTaskRemoteSessionId(activeTask)}
                  workspaceLabel={getWorkspaceLabel(activeTask)}
                  dragId={drag.activeTaskKey ?? undefined}
                  dragOverlay
                />
              </div>
            ) : activeGroup?.type === "group" ? (
              <GroupDragOverlay
                node={activeGroup}
                style={overlayStyle}
                className="transition-[width,max-width] duration-150 ease-out motion-reduce:transition-none"
              />
            ) : null}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
    </>
  );
}
