import { RemoteTaskDeviceLabel } from "@/remote-connection/RemoteTaskDeviceLabel.js";
/* eslint-disable max-lines -- The task item carries shared interactions of both the default list and timeline two-row layouts; keep the action chain centralized first to avoid archive/pin regressions. */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  Clock,
  CloudUpload,
  GitBranch,
  LoaderCircle,
  ListTree,
  Moon,
  Pin,
  Smartphone,
} from "lucide-react";
import { isCronTask, isOffPeakTask, type SparkTaskMeta } from "@spark/shared";
import {
  TID_TASK_ARCHIVE,
  TID_TASK_ITEM,
  TID_TASK_ROW_WORKTREE_ICON,
  testId,
} from "@spark/shared/test-ids";
import { formatWorktreeLabel } from "@/managed-worktrees/index.js";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { getPathLeaf } from "@/lib/path.js";
import { formatTaskTitleWithChanges, getTaskChangeSummary } from "@/lib/taskChangeSummary.js";
import { TaskRowIdentityHoverCard } from "@/task-row-hover/index.js";
import {
  deriveTaskLeadingIndicator,
  formatTaskRelativeTime,
  isTaskRowRenameBlockedTarget,
} from "@/lib/taskListItemPresentation.js";
import {
  getTaskListAttention,
  getTaskListRowActivity,
  isTaskListRowRunning,
} from "@/v4/taskListRowActivity.js";
import { TaskListItemContextMenu } from "@/TaskListItemContextMenu.js";
import { TaskInteractionBadge } from "@/TaskInteractionBadge.js";
import { useTaskListItemContextActions } from "@/useTaskListItemContextActions.js";
import { useFeedbackStore } from "@/feedback/feedbackStore.js";
import { useModelTrajectoryStore } from "@/store/modelTrajectoryStore.js";
import { buildTaskFeedbackDescription } from "@/lib/taskFeedbackDraft.js";
import { toast } from "@/components/ui/toast.js";
import { buildTaskWorkspaceKey } from "@/lib/taskQueryCache.js";
import { useV4SplitPaneEntry } from "@/v4/splitPaneEntryContext.js";
import { buildWorkbenchSessionKey, useWorkbenchGroupStore } from "@/v4/workbenchGroupStore.js";
import { useTaskInteractionAutoResolutionSnooze } from "@/hooks/useTaskInteractionAutoResolutionSnooze.js";
import {
  WORKBENCH_SESSION_DRAG_MIME,
  clearActiveWorkbenchSessionDragPayload,
  serializeWorkbenchSessionDragPayload,
  setActiveWorkbenchSessionDragPayload,
} from "@/v4/workbenchDragDrop.js";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import { isWorkspaceReadOnly } from "@/store/tabStore.js";
import { TaskTitleOverflowText } from "@/components/TaskTitleOverflowText.js";
import { createTaskWorkbenchDragPreview } from "@/lib/taskWorkbenchDragPreview.js";
import { resolveTaskSourceLabel } from "@/lib/taskSourceAttribution.js";
import { logger } from "@/logger.js";
import { runUserAction, runUserActionAsync } from "@/lib/userActionTelemetry.js";
import { TaskRowActionButton } from "@/workspace-grouped-tasks/task-row-action-button.js";
import { TaskWorkflowRunLines } from "@/components/workflow-run-line/TaskWorkflowRunLines.js";

type TaskListItemIntl = {
  formatMessage: (desc: { id: string }, values?: Record<string, string>) => string;
};

interface TaskListItemProps {
  workspacePath: string;
  remoteSessionId?: string;
  task: SparkTaskMeta;
  isPinned: boolean;
  isArchived?: boolean;
  isActive: boolean;
  isMobileActive?: boolean;
  hoverEnabled?: boolean;
  connectionOverlay?: "disconnected" | "reconnecting";
  onSelectTask: (taskId: string) => void;
  onArchiveTaskInline: (e: React.MouseEvent, taskId: string) => void;
  onCancelArchiveConfirm: () => void;
  isArchiveConfirming: boolean;
  onTogglePinTask: (taskId: string, pinned: boolean) => void;
  onStartRenameTask: (taskId: string, currentTitle: string) => void;
  onArchiveTask: (taskId: string) => void;
  onMarkTaskAsUnread: (taskId: string) => void;
  onOpenTaskContextMenu?: (taskId: string) => void;
  onOpenFileTree?: () => void | Promise<void>;
  variant?: "default" | "timeline";
  showPinAction?: boolean;
  intl: TaskListItemIntl;
  actionsDisabled?: boolean;
  actionsDisabledReason?: string;
  renameOnDoubleClick?: boolean;
}

export function shouldShowRemoteConnectionOverlay(params: {
  workspaceIdentity?: string;
  connectionOverlay?: "disconnected" | "reconnecting";
}): boolean {
  const workspaceIdentity = params.workspaceIdentity?.trim() ?? "";
  return Boolean(workspaceIdentity.startsWith("remote:") && params.connectionOverlay);
}

function areJsonFieldsEqual(left: unknown, right: unknown) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function getTaskAutomationIdentity(task: SparkTaskMeta): string | undefined {
  return task.cronAutomationId ?? (task as SparkTaskMeta & { automationId?: string }).automationId;
}

function areTaskListItemTaskFieldsEqual(left: SparkTaskMeta, right: SparkTaskMeta) {
  if (left === right) {
    return true;
  }

  return (
    left.taskId === right.taskId &&
    left.workspacePath === right.workspacePath &&
    left.workspaceIdentity === right.workspaceIdentity &&
    left.provider === right.provider &&
    left.title === right.title &&
    left.forkedFromTaskId === right.forkedFromTaskId &&
    left.updatedAt === right.updatedAt &&
    left.unreadAt === right.unreadAt &&
    getTaskAutomationIdentity(left) === getTaskAutomationIdentity(right) &&
    left.status === right.status &&
    resolveTaskSourceLabel(left) === resolveTaskSourceLabel(right) &&
    areJsonFieldsEqual(left.pendingInteraction, right.pendingInteraction) &&
    areJsonFieldsEqual(getTaskListRowActivity(left), getTaskListRowActivity(right)) &&
    areJsonFieldsEqual(left.changeSummary, right.changeSummary)
  );
}

function areTaskListItemPropsEqual(left: TaskListItemProps, right: TaskListItemProps) {
  return (
    left.workspacePath === right.workspacePath &&
    left.remoteSessionId === right.remoteSessionId &&
    areTaskListItemTaskFieldsEqual(left.task, right.task) &&
    left.isPinned === right.isPinned &&
    left.isArchived === right.isArchived &&
    left.isActive === right.isActive &&
    left.isMobileActive === right.isMobileActive &&
    left.hoverEnabled === right.hoverEnabled &&
    left.connectionOverlay === right.connectionOverlay &&
    left.isArchiveConfirming === right.isArchiveConfirming &&
    left.variant === right.variant &&
    left.showPinAction === right.showPinAction &&
    left.intl === right.intl &&
    left.actionsDisabled === right.actionsDisabled &&
    left.actionsDisabledReason === right.actionsDisabledReason &&
    left.renameOnDoubleClick === right.renameOnDoubleClick &&
    left.onSelectTask === right.onSelectTask &&
    left.onArchiveTaskInline === right.onArchiveTaskInline &&
    left.onCancelArchiveConfirm === right.onCancelArchiveConfirm &&
    left.onTogglePinTask === right.onTogglePinTask &&
    left.onStartRenameTask === right.onStartRenameTask &&
    left.onArchiveTask === right.onArchiveTask &&
    left.onMarkTaskAsUnread === right.onMarkTaskAsUnread &&
    left.onOpenTaskContextMenu === right.onOpenTaskContextMenu &&
    left.onOpenFileTree === right.onOpenFileTree
  );
}

export const MemoTaskItem = memo(function TaskListItem({
  workspacePath,
  remoteSessionId,
  task,
  isPinned,
  isArchived = false,
  isActive,
  isMobileActive = false,
  hoverEnabled = true,
  connectionOverlay,
  onSelectTask,
  onArchiveTaskInline,
  onCancelArchiveConfirm,
  isArchiveConfirming,
  onTogglePinTask,
  onStartRenameTask,
  onOpenTaskContextMenu,
  onOpenFileTree,
  variant = "default",
  showPinAction = true,
  intl,
  actionsDisabled = false,
  actionsDisabledReason,
  renameOnDoubleClick = true,
}: TaskListItemProps) {
  const [hoverActionsVisible, setHoverActionsVisible] = useState(false);
  const [focusActionsVisible, setFocusActionsVisible] = useState(false);
  const [isHoverNone] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(hover: none)").matches,
  );
  const itemRef = useRef<HTMLLIElement | null>(null);
  const workspaceActionsDisabled = useOptionalTabStore(
    (state) =>
      actionsDisabled || isWorkspaceReadOnly(state, task.workspacePath, task.workspaceIdentity),
  );
  const workspaceActionsDisabledReason = workspaceActionsDisabled
    ? (actionsDisabledReason ??
      intl.formatMessage({ id: "workspaceSidebar.unavailableLocalDirectory" }))
    : undefined;
  const snoozeInteractionAutoResolution = useTaskInteractionAutoResolutionSnooze({
    workspacePath,
    ...(task.workspaceIdentity ? { workspaceIdentity: task.workspaceIdentity } : {}),
    ...(remoteSessionId ? { remoteSessionId } : {}),
    sessionId: task.taskId,
  });

  useEffect(() => {
    if (!isArchiveConfirming) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onCancelArchiveConfirm();
      }
    }

    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Node && itemRef.current?.contains(target)) {
        return;
      }
      onCancelArchiveConfirm();
    }

    // The global timeline and pinned list's confirmation keys contain workspacePath, and Windows
    // backslashes spliced into a CSS selector are treated as escapes, so the confirm button was misjudged as an outside-the-item click.
    // Confirmation items judge event boundaries by their own ref directly, avoiding business keys coupling with CSS syntax.
    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [isArchiveConfirming, onCancelArchiveConfirm]);

  const splitPaneEntryEnabled = useV4SplitPaneEntry().enabled;
  const taskWorkspaceScope = useMemo(
    () => ({
      workspacePath,
      ...(task.workspaceIdentity?.trim() ? { workspaceIdentity: task.workspaceIdentity } : {}),
      ...(remoteSessionId ? { remoteSessionId } : {}),
    }),
    [remoteSessionId, task.workspaceIdentity, workspacePath],
  );
  const taskWorkbenchSessionKey = useMemo(
    () => buildWorkbenchSessionKey(taskWorkspaceScope, task.taskId),
    [task.taskId, taskWorkspaceScope],
  );
  const isSessionInWorkbenchGroup = useWorkbenchGroupStore((state) =>
    Boolean(state.sessionIndex[taskWorkbenchSessionKey]),
  );
  const canDragToWorkbench =
    !workspaceActionsDisabled && splitPaneEntryEnabled && !isSessionInWorkbenchGroup;

  // V4 runtime/interaction is already projected by sessions-index; the old Zustand map no longer receives
  // background session deltas. The row directly consumes the activity sidecar arriving with the list item, avoiding spinner/attention false stillness.
  const taskActivity = getTaskListRowActivity(task);
  const taskAttention = getTaskListAttention(task);
  const hasPendingInteraction = Boolean(task.pendingInteraction) || taskAttention !== null;
  const taskAttentionLabel = taskAttention
    ? intl.formatMessage({
        id: taskAttention.kind === "userInput" ? "taskList.userInputTag" : "taskList.permissionTag",
      })
    : null;
  const taskAttentionDisplay =
    taskAttention && taskAttentionLabel && taskAttention.count > 1
      ? intl.formatMessage(
          { id: "taskList.attentionCount" },
          { label: taskAttentionLabel, count: String(taskAttention.count) },
        )
      : taskAttentionLabel;
  const taskSourceLabel = resolveTaskSourceLabel(task);
  const taskTitle =
    task.title ||
    intl.formatMessage({
      id: task.forkedFromTaskId ? "taskList.forkedUntitled" : "taskList.untitled",
    });
  const handleSelect = useCallback(() => {
    runUserAction({
      input: { featureId: "task.lifecycle", action: "open", trigger: "button" },
      operation: () => onSelectTask(task.taskId),
      completed: { resultSource: "optimistic_projection" },
      failureStage: "task_open",
    });
  }, [onSelectTask, task.taskId]);
  const handleRowClick = useCallback(
    (event: React.MouseEvent<HTMLLIElement>) => {
      // The second click of a double-click goes to onDoubleClick's rename, avoiding duplicate task opens or duplicate remote connections.
      if (event.detail > 1) return;
      handleSelect();
    },
    [handleSelect],
  );
  const handleRowDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLLIElement>) => {
      if (!renameOnDoubleClick || workspaceActionsDisabled || isArchived) return;
      if (isArchiveConfirming || isHoverNone || event.defaultPrevented) return;
      if (isTaskRowRenameBlockedTarget(event.target)) return;
      onStartRenameTask(task.taskId, task.title);
    },
    [
      isArchiveConfirming,
      isArchived,
      isHoverNone,
      onStartRenameTask,
      renameOnDoubleClick,
      task.taskId,
      task.title,
      workspaceActionsDisabled,
    ],
  );
  const handleDragStart = useCallback(
    (event: React.DragEvent<HTMLLIElement>) => {
      if (!canDragToWorkbench) {
        event.preventDefault();
        return;
      }
      // Reason: this row can both copy to split view and move to a project; allowing only copy would make the browser refuse the project's move/drop.
      event.dataTransfer.effectAllowed = "copyMove";
      const payload = {
        kind: "forge/session" as const,
        workspacePath,
        ...(task.workspaceIdentity?.trim() ? { workspaceIdentity: task.workspaceIdentity } : {}),
        ...(remoteSessionId ? { remoteSessionId } : {}),
        sessionId: task.taskId,
      };
      setActiveWorkbenchSessionDragPayload(payload);
      event.dataTransfer.setData(
        WORKBENCH_SESSION_DRAG_MIME,
        serializeWorkbenchSessionDragPayload(payload),
      );
      event.dataTransfer.setData("text/plain", taskTitle);
      // Bugfix: the browser's default drag preview has a transparent background and unclear bounds; keep the original row content,
      // only filling in the background, border and shadow the drag overlay uses.
      const cleanupDragPreview = createTaskWorkbenchDragPreview({
        clientX: event.clientX,
        clientY: event.clientY,
        dataTransfer: event.dataTransfer,
        source: event.currentTarget,
      });
      const ownerWindow = event.currentTarget.ownerDocument.defaultView;
      if (ownerWindow) {
        ownerWindow.requestAnimationFrame(cleanupDragPreview);
      } else {
        cleanupDragPreview();
      }
    },
    [
      canDragToWorkbench,
      remoteSessionId,
      task.taskId,
      task.workspaceIdentity,
      taskTitle,
      workspacePath,
    ],
  );
  const handleDragEnd = useCallback(() => {
    clearActiveWorkbenchSessionDragPayload();
  }, []);
  const handleContextMenu = useCallback(() => {
    onOpenTaskContextMenu?.(task.taskId);
  }, [onOpenTaskContextMenu, task.taskId]);
  // Archiving writes only the task index and does not stop the agent turn: archived mid-run, later browser commands still create new tabs with the same sessionId
  // while the task has left the list and no scope can show or close them. Archiving mid-run is forbidden, so the user stops the task first.
  const archiveDisabledReason =
    !isArchived && isTaskListRowRunning(task)
      ? intl.formatMessage({ id: "taskList.archiveBlockedWhileRunning" })
      : undefined;
  const handleArchive = useCallback(
    (event: React.MouseEvent) => {
      if (workspaceActionsDisabled || archiveDisabledReason) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      runUserAction({
        input: { featureId: "task.lifecycle", action: "archive", trigger: "button" },
        operation: () => onArchiveTaskInline(event, task.taskId),
        completed: { resultSource: "optimistic_projection" },
        failureStage: "task_archive",
      });
    },
    [archiveDisabledReason, onArchiveTaskInline, task.taskId, workspaceActionsDisabled],
  );
  const handleTogglePin = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (workspaceActionsDisabled) {
        return;
      }
      onTogglePinTask(task.taskId, !isPinned);
    },
    [isPinned, onTogglePinTask, task.taskId, workspaceActionsDisabled],
  );
  const handleMouseEnter = useCallback(() => {
    setHoverActionsVisible(true);
  }, []);
  const handleMouseLeave = useCallback(() => {
    setHoverActionsVisible(false);
    // Archive confirmation depends on the user's second click; when the mouse leaves the row, just clear the hover display.
    // If the confirmation were cancelled synchronously, the confirm button would disappear after the user moves the mouse slightly off the task row, so the second confirmation could not complete reliably.
  }, []);

  const leadingIndicator = useMemo(
    () => deriveTaskLeadingIndicator(task, taskActivity),
    [task, taskActivity],
  );
  const isTaskCron = isCronTask(task);
  // The moon identity switched to a persisted meta flag; an off-peak store reverse lookup would lose
  // session provenance after the task is deleted, and would make every row carry one more global store subscription.
  const isTaskOffPeak = isOffPeakTask(task);
  // The worktree marker reads only the task's worktree root (tasks-index worktree_root, docs/git/worktree.md section 3.7).
  const worktreeLabel = formatWorktreeLabel(intl, task.worktreeRoot);
  const worktreeIcon = worktreeLabel ? (
    <GitBranch
      data-testid={TID_TASK_ROW_WORKTREE_ICON}
      aria-label={intl.formatMessage({ id: "taskList.managedWorktreeLabel" })}
      className="size-3.5 shrink-0"
    />
  ) : null;
  // Bugfix: the phone remote-control marker and the pinned state share the left leading slot.
  // A pinned task keeping Pin always visible would overlap the absolutely positioned phone icon; phone-active defaults to the phone icon winning, with the Pin action on hover.
  const showPinnedState = isPinned && leadingIndicator === "none" && !isMobileActive;
  // Fix reason: phones synthesize mouseenter/focus before click; switching content then would make the first tap only enter hover.
  // The remote-control entry fixes the action area and meta info, avoiding touch-triggered DOM switching; desktop keeps hover/focus display.
  const shouldSuppressWorkspaceTaskMetadata =
    hoverEnabled && (hoverActionsVisible || focusActionsVisible);
  const shouldMountWorkspaceTaskActions =
    !hoverEnabled || shouldSuppressWorkspaceTaskMetadata || isHoverNone;
  const taskTimeLabel = formatTaskRelativeTime(task.updatedAt, intl);
  const taskChangeSummary = getTaskChangeSummary(task);
  const isRemoteTask = Boolean(task.workspaceIdentity?.trim());
  const remoteConnectionUnavailable = shouldShowRemoteConnectionOverlay({
    workspaceIdentity: task.workspaceIdentity,
    connectionOverlay,
  });
  const remoteConnectionBadge = remoteConnectionUnavailable ? (
    <Badge
      data-remote-connection-overlay="true"
      className="h-5 shrink-0 border-transparent bg-warning-surface px-2 text-ui-xs font-medium text-warning-surface-foreground"
    >
      {intl.formatMessage({ id: "taskList.remoteConnectionUnknown" })}
    </Badge>
  ) : null;
  const archiveLabel = intl.formatMessage({
    id: isArchiveConfirming
      ? "common.confirm"
      : isArchived
        ? "taskList.unarchive"
        : "taskList.archive",
  });
  const taskTitleWithChanges = formatTaskTitleWithChanges(taskTitle, taskChangeSummary, intl);
  const workspaceLabel = getPathLeaf(task.workspacePath);
  const taskItemKey = `${buildTaskWorkspaceKey(task.workspacePath, task.workspaceIdentity)}:${task.taskId}`;
  // The workflow run row: a second lane under the title,
  // sharing no slot with the leading 16px slot (error > unread > spinner). The component mounts only when the conversation carries a run summary.
  const hasWorkflowRunLines = taskActivity?.workflowActivity !== undefined;
  const workflowRunLinesNode = hasWorkflowRunLines ? (
    <TaskWorkflowRunLines
      activity={taskActivity.workflowActivity}
      isActive={isActive}
      intl={intl}
      session={{
        workspacePath: task.workspacePath,
        ...(task.workspaceIdentity ? { workspaceIdentity: task.workspaceIdentity } : {}),
        sessionId: task.taskId,
      }}
    />
  ) : null;
  const changeSummaryNode =
    !hasPendingInteraction && taskChangeSummary ? (
      <span className="shrink-0 text-ui-base">
        {taskChangeSummary.added > 0 ? (
          <span className="text-diff-added">+{taskChangeSummary.added}</span>
        ) : null}
        {taskChangeSummary.removed > 0 ? (
          <span className="ml-1 text-diff-removed">-{taskChangeSummary.removed}</span>
        ) : null}
      </span>
    ) : null;
  const shouldRenderArchiveAction =
    !workspaceActionsDisabled &&
    !hasPendingInteraction &&
    (shouldMountWorkspaceTaskActions || isArchiveConfirming);
  const archiveActionVisibilityClassName = isArchiveConfirming ? "flex" : "flex";
  const archiveActionNode = shouldRenderArchiveAction ? (
    /* Interaction adjustment: after a task enters "awaiting archive confirmation", the right hover area no longer shows the archive button.
       Otherwise one item shows both "pending confirmation" and "archive action", and their visual weights would fight. */
    <div className={cn("items-center gap-0.5", archiveActionVisibilityClassName)}>
      {isArchiveConfirming ? (
        <ControlHintTooltip title={archiveLabel} side="top" align="center">
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onMouseDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={handleArchive}
            data-testid={testId(TID_TASK_ARCHIVE, task.taskId)}
            // Bugfix: the archive-confirmation state explicitly waits for a user decision and must keep showing the destructive button.
            className={cn("shrink-0 border-destructive/20 px-2", archiveActionVisibilityClassName)}
            aria-label={archiveLabel}
          >
            <span>{intl.formatMessage({ id: "common.confirm" })}</span>
          </Button>
        </ControlHintTooltip>
      ) : (
        // The ordinary archive state reuses the shared action's hover background, size and tooltip.
        <TaskRowActionButton
          label={archiveLabel}
          onClick={handleArchive}
          showTooltip
          {...(archiveDisabledReason ? { disabledReason: archiveDisabledReason } : {})}
          testId={testId(TID_TASK_ARCHIVE, task.taskId)}
        >
          {isRemoteTask ? (
            // With local and remote tasks mixed in, a unified archive icon cannot hint which sqlite the operation lands on.
            // Remote tasks use the cloud semantic icon, avoiding users mistaking a remote archive for a local one.
            <CloudUpload className="h-3.5 w-3.5" />
          ) : (
            <Archive className="h-3.5 w-3.5" />
          )}
        </TaskRowActionButton>
      )}
    </div>
  ) : null;
  // Reason: pinned tasks often span projects, and viewing files must keep its own entry; reuse the shared action, avoiding clicks selecting the task.
  const fileTreeActionNode =
    onOpenFileTree &&
    !workspaceActionsDisabled &&
    !hasPendingInteraction &&
    (shouldMountWorkspaceTaskActions || isMobileActive) ? (
      <TaskRowActionButton
        label={intl.formatMessage({ id: "git.action.showTree" })}
        showTooltip
        testId={`task-files-${task.taskId}`}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          void runUserActionAsync({
            input: { featureId: "workbench.file", action: "open_tree", trigger: "button" },
            operation: async () => onOpenFileTree?.(),
            completed: { resultSource: "local_commit" },
            failureStage: "file_tree_open",
          }).catch((cause) => {
            logger.error("[task-list] Failed to view the file", cause);
            toast(String(cause));
          });
        }}
      >
        <ListTree className="size-3.5" />
      </TaskRowActionButton>
    ) : null;
  const taskActionGroupNode =
    fileTreeActionNode || archiveActionNode ? (
      <span data-task-row-actions="true" className="flex shrink-0 items-center gap-0.5">
        {fileTreeActionNode}
        {archiveActionNode}
      </span>
    ) : null;
  const pinActionButton = (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      disabled={workspaceActionsDisabled}
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={handleTogglePin}
      className="inline-flex size-4 min-w-0 rounded-sm p-0 text-foreground-subtle !bg-transparent hover:text-foreground"
      aria-label={intl.formatMessage({
        id: isPinned ? "taskList.unpin" : "taskList.pin",
      })}
    >
      <Pin className="size-4" />
    </Button>
  );
  // hover:none only keeps the right task actions resident; if it also took over the leading slot,
  // touch devices' error, unread and loading states would be permanently replaced by Pin.
  const shouldRenderPinAction =
    showPinAction && (showPinnedState || shouldSuppressWorkspaceTaskMetadata);
  const taskRow = (
    <li
      ref={itemRef}
      data-testid={testId(TID_TASK_ITEM, task.taskId)}
      data-task-item-key={taskItemKey}
      data-task-id={task.taskId}
      data-mobile-active-task={isMobileActive ? "true" : undefined}
      data-archive-confirming-task-id={isArchiveConfirming ? task.taskId : undefined}
      onClick={handleRowClick}
      onDoubleClick={handleRowDoubleClick}
      onContextMenu={handleContextMenu}
      draggable={canDragToWorkbench}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onMouseEnter={hoverEnabled ? handleMouseEnter : undefined}
      onMouseLeave={hoverEnabled ? handleMouseLeave : undefined}
      onFocusCapture={hoverEnabled ? () => setFocusActionsVisible(true) : undefined}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocusActionsVisible(false);
        }
      }}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) {
          return;
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          handleSelect();
        }
      }}
      className={cn(
        "group/task-item flex cursor-pointer gap-2 rounded-lg pl-2.5 pr-1 py-1 transition-[background-color,border-color,box-shadow]",
        // With the default 32px row the leading slot centers on the whole row; with the workflow run row grown in, the row body is a two-line vertical column and the slot aligns to the first line.
        variant === "timeline"
          ? "items-start py-1.5"
          : hasWorkflowRunLines
            ? "items-start"
            : "items-center",
        isActive ? "bg-selected" : hoverEnabled && "hover:bg-surface-hover",
      )}
    >
      {/* Bugfix: the task list used to rely on divide-y to draw divider lines, and in the dark sidebar every item had an obvious black line above and below,
              which visually looked squeezed between two borders. It is changed to "list spacing + each item carries its own rounded state",
              so the hover/active level is carried by the card background and no longer relies on divider lines. */}

      <div
        className={cn(
          "relative flex size-4 shrink-0 items-center justify-center",
          // When the row body is a vertical column (title row + run row), the leading slot aligns to the first row, not the whole row: the default 24px first row centered = 4px top space.
          variant === "timeline" ? "mt-0.5" : hasWorkflowRunLines ? "mt-1" : undefined,
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "flex size-4 items-center justify-center transition-opacity",
            // Rotating the SVG itself would recompute styles every frame; the existing HTML slot composites the rotation, keeping the icon and state semantics.
            leadingIndicator === "loading" && "animate-spin",
            shouldRenderPinAction && "hidden",
            isMobileActive && "invisible",
          )}
        >
          {/* With no status, only the alignment slot is kept, and no placeholder dot representing idle is shown. */}
          {leadingIndicator === "error" ? (
            <span data-error-indicator="true" className="h-1.5 w-1.5 rounded-full bg-destructive" />
          ) : leadingIndicator === "unread" ? (
            <span data-unread-indicator="true" className="size-[7px] rounded-full bg-icon-blue" />
          ) : leadingIndicator === "loading" ? (
            <LoaderCircle className="size-4 text-foreground-subtle" />
          ) : null}
        </span>
        {shouldRenderPinAction ? (
          <ControlHintTooltip
            title={
              workspaceActionsDisabledReason ??
              intl.formatMessage({
                id: isPinned ? "taskList.unpin" : "taskList.pin",
              })
            }
            side="top"
            align="center"
          >
            {pinActionButton}
          </ControlHintTooltip>
        ) : null}
      </div>

      {variant === "timeline" ? (
        <div className="relative flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            {isMobileActive && !shouldSuppressWorkspaceTaskMetadata ? (
              <ControlHintTooltip
                title={intl.formatMessage({ id: "taskList.mobileActive" })}
                side="right"
                align="center"
                triggerClassName="absolute -left-6 top-2 z-10 -translate-y-1/2"
              >
                <span
                  data-mobile-active-task="true"
                  className="inline-flex size-4 items-center justify-center rounded-sm text-success"
                  aria-label={intl.formatMessage({
                    id: "taskList.mobileActive",
                  })}
                >
                  <Smartphone className="size-3.5" />
                </span>
              </ControlHintTooltip>
            ) : null}
            {remoteConnectionBadge}
            <TaskTitleOverflowText
              className="text-ui-base text-foreground"
              title={taskTitleWithChanges}
            >
              {/* Bugfix: the task title used truncate before, which shows an ellipsis at the end of a long title;
                      it is changed uniformly to a fade on the right, to avoid two truncation semantics in the same sidebar. */}
              {taskTitle}
            </TaskTitleOverflowText>
            {task.pendingInteraction ? (
              <TaskInteractionBadge
                interaction={task.pendingInteraction}
                formatMessage={(id) => intl.formatMessage({ id })}
                onSnoozeCountdown={snoozeInteractionAutoResolution}
              />
            ) : taskAttentionDisplay ? (
              <Badge className="h-5 shrink-0 border-transparent bg-success/14 px-2 text-ui-base font-medium text-success dark:bg-success/18">
                {taskAttentionDisplay}
              </Badge>
            ) : null}
          </div>
          <div className="flex min-w-0 items-center justify-between gap-2 text-ui-base text-foreground-subtle h-6">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate" data-task-workspace-label="true">
                {worktreeLabel ?? workspaceLabel}
              </span>
              {taskSourceLabel ? (
                <>
                  <span aria-hidden="true" className="text-foreground-subtlest">
                    ·
                  </span>
                  <RemoteTaskDeviceLabel task={task} className="truncate" />
                </>
              ) : null}
            </div>
            <div className="ml-auto flex shrink-0 items-center justify-end gap-1.5">
              {!hasPendingInteraction ? (
                <span
                  data-task-row-metadata="true"
                  className={cn(
                    "flex items-center gap-1.5",
                    isArchiveConfirming || shouldSuppressWorkspaceTaskMetadata
                      ? "hidden"
                      : undefined,
                  )}
                >
                  {changeSummaryNode}
                  {changeSummaryNode ? (
                    <span aria-hidden="true" className="shrink-0 text-foreground-subtlest">
                      ·
                    </span>
                  ) : null}
                  {isTaskCron ? (
                    // Bugfix: the scheduled-task icon must not occupy the left status slot; unread, running and pin hover all take that over.
                    // Placed before the time, in the same column as other meta info, and it does not get lost on state changes.
                    <Clock
                      data-cron-task-icon="true"
                      aria-label={intl.formatMessage({
                        id: "taskList.cronTaskLabel",
                      })}
                      className="size-3.5 shrink-0"
                    />
                  ) : isTaskOffPeak ? (
                    <Moon
                      data-off-peak-task-icon="true"
                      aria-label={intl.formatMessage({
                        id: "taskList.offPeakTaskLabel",
                      })}
                      className="size-3.5 shrink-0"
                    />
                  ) : null}
                  {worktreeIcon}
                  <span className="mr-1">{taskTimeLabel}</span>
                </span>
              ) : null}
              {taskActionGroupNode}
            </div>
          </div>
          {workflowRunLinesNode}
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-w-0 items-center gap-2">
            <div className="relative min-w-0 flex h-6 flex-1 flex-wrap items-center gap-1.5">
              {isMobileActive && !shouldSuppressWorkspaceTaskMetadata ? (
                <ControlHintTooltip
                  title={intl.formatMessage({ id: "taskList.mobileActive" })}
                  side="right"
                  align="center"
                  triggerClassName="absolute -left-6 top-1/2 z-10 -translate-y-1/2"
                >
                  <span
                    data-mobile-active-task="true"
                    className="inline-flex size-4 items-center justify-center rounded-sm text-success"
                    aria-label={intl.formatMessage({
                      id: "taskList.mobileActive",
                    })}
                  >
                    {/* Bugfix: mobileViewState can already tell the desktop which task the phone is viewing,
                        but the list did not consume this state, so users would mistakenly think only the desktop was operating. The previous version put the icon as a flex child before the title,
                        which pushed the current row title to the right and misaligned the titles of tasks above and below; it is changed to absolute positioning in the original leading slot,
                        so the title text still starts from its original position; on hover the phone marker is hidden, giving the original pin button back to the user. */}
                    <Smartphone className="size-3.5" />
                  </span>
                </ControlHintTooltip>
              ) : null}
              {/* The default row and the timeline share the remote disconnect projection, and the multi-row workflow layout does not change the connection state. */}
              {remoteConnectionBadge}
              <TaskTitleOverflowText
                className="text-ui-base text-foreground"
                title={taskTitleWithChanges}
              >
                {/* Bugfix: the default workspace task item and the timeline item share the title overflow rule;
                        a mask fade is used instead of an ellipsis, consistent with the grouped task row. */}
                {taskTitle}
              </TaskTitleOverflowText>
              {changeSummaryNode ? (
                <span
                  className={cn(
                    isArchiveConfirming || shouldSuppressWorkspaceTaskMetadata
                      ? "hidden"
                      : undefined,
                  )}
                >
                  {changeSummaryNode}
                </span>
              ) : null}
              {task.pendingInteraction ? (
                <TaskInteractionBadge
                  interaction={task.pendingInteraction}
                  formatMessage={(id) => intl.formatMessage({ id })}
                  onSnoozeCountdown={snoozeInteractionAutoResolution}
                />
              ) : taskAttentionDisplay ? (
                <Badge className="h-5 shrink-0 border-transparent bg-success/14 px-2 text-ui-sm font-medium text-success dark:bg-success/18">
                  {taskAttentionDisplay}
                </Badge>
              ) : null}
            </div>

            {!hasPendingInteraction ? (
              // The interaction capsule already occupies the right status slot; keeping relative time would squeeze the title side by side with "waiting for confirmation".
              <span
                data-task-row-metadata="true"
                className={cn(
                  "mr-0.5 flex shrink-0 items-center gap-1 text-ui-sm text-foreground-subtle",
                  isArchiveConfirming || shouldSuppressWorkspaceTaskMetadata ? "hidden" : undefined,
                )}
              >
                {isTaskCron ? (
                  // The scheduled-task icon belongs to the time meta info, not the left status slot; otherwise unread/loading would push it off.
                  <Clock
                    data-cron-task-icon="true"
                    aria-label={intl.formatMessage({
                      id: "taskList.cronTaskLabel",
                    })}
                    className="size-3.5 shrink-0"
                  />
                ) : isTaskOffPeak ? (
                  <Moon
                    data-off-peak-task-icon="true"
                    aria-label={intl.formatMessage({ id: "taskList.offPeakTaskLabel" })}
                    className="size-3.5 shrink-0"
                  />
                ) : null}
                {worktreeIcon}
                {taskTimeLabel}
              </span>
            ) : null}

            {taskActionGroupNode}
          </div>
          {workflowRunLinesNode}
        </div>
      )}
    </li>
  );
  // The hover card mounts only under desktop hover semantics; phone remote control/Web remote keep single-click opening the conversation directly.
  return hoverEnabled ? (
    <TaskRowIdentityHoverCard
      task={task}
      workspaceLabel={workspaceLabel}
      remoteSessionId={remoteSessionId}
    >
      {taskRow}
    </TaskRowIdentityHoverCard>
  ) : (
    taskRow
  );
}, areTaskListItemPropsEqual);

MemoTaskItem.displayName = "MemoTaskItem";

export function TaskListItemContextMenuContent({
  organizationActions,
  workspacePath,
  remoteSessionId,
  task,
  isPinned,
  isArchived = false,
  intl,
  onTogglePinTask,
  onStartRenameTask,
  onArchiveTask,
  onDeleteTask,
  onMarkTaskAsUnread,
  disableTaskActions = false,
  disabledReason,
}: {
  organizationActions?: React.ReactNode;
  workspacePath: string;
  remoteSessionId?: string;
  task: SparkTaskMeta;
  isPinned: boolean;
  isArchived?: boolean;
  intl: TaskListItemIntl;
  onTogglePinTask: (taskId: string, pinned: boolean) => void;
  onStartRenameTask: (taskId: string, currentTitle: string) => void;
  onArchiveTask: (taskId: string) => void;
  onDeleteTask?: (taskId: string) => void;
  onMarkTaskAsUnread: (taskId: string) => void;
  disableTaskActions?: boolean;
  disabledReason?: string;
}) {
  const workspaceActionsDisabled = useOptionalTabStore(
    (state) =>
      disableTaskActions || isWorkspaceReadOnly(state, task.workspacePath, task.workspaceIdentity),
  );
  const archiveDisabledReason =
    !isArchived && isTaskListRowRunning(task)
      ? intl.formatMessage({ id: "taskList.archiveBlockedWhileRunning" })
      : undefined;
  const workspaceActionsDisabledReason = workspaceActionsDisabled
    ? (disabledReason ?? intl.formatMessage({ id: "workspaceSidebar.unavailableLocalDirectory" }))
    : undefined;
  const openFeedbackSubmit = useFeedbackStore((state) => state.openSubmit);
  const {
    taskSessionFile,
    taskNativeSessionLogFile,
    providerConfigFile,
    fileManagerLabel,
    handleCopyText,
    handleOpenTaskPathInFileManager,
    handleOpenProviderConfig,
  } = useTaskListItemContextActions({
    workspacePath,
    remoteSessionId,
    workspaceIdentity: task.workspaceIdentity,
    taskId: task.taskId,
    provider: task.provider,
    intl,
    // The row-level menu has converged to a list-level singleton; this component mounts only while the menu is truly open.
    // So path detection and provider config detection can run directly with the open state, avoiding every idle row subscribing and computing.
    loadTaskPaths: true,
    loadProviderConfig: true,
  });
  const taskTitle =
    task.title ||
    intl.formatMessage({
      id: task.forkedFromTaskId ? "taskList.forkedUntitled" : "taskList.untitled",
    });

  const handleOpenTaskFeedback = useCallback(async () => {
    // The task context menu used to copy only logs/paths, leaving feedback without task context.
    // Here the feedback center draft is reused, prefilled only with the desensitized task clues; attachments are the user's active choice.
    openFeedbackSubmit({
      title: intl
        .formatMessage(
          { id: "feedback.submit.template.section.taskFeedbackTitle" },
          { title: taskTitle },
        )
        .slice(0, 80),
      type: "bug",
      module: "Agent任务执行失败",
      severity: "P2-中",
      includeLogs: false,
      description: buildTaskFeedbackDescription({
        taskTitle,
        taskId: task.taskId,
        workspacePath,
        taskSessionPath: taskSessionFile.path,
        taskLogPath: taskNativeSessionLogFile.path,
        formatMessage: (id: string, values?: Record<string, string>) =>
          intl.formatMessage({ id }, values),
      }),
      screenshots: [],
    });
    toast(intl.formatMessage({ id: "taskList.feedbackOpened" }));
  }, [
    intl,
    openFeedbackSubmit,
    task.taskId,
    taskNativeSessionLogFile.path,
    taskSessionFile.path,
    taskTitle,
    workspacePath,
  ]);

  return (
    <TaskListItemContextMenu
      organizationActions={organizationActions}
      intl={intl}
      isPinned={isPinned}
      isArchived={isArchived}
      fileManagerLabel={fileManagerLabel}
      taskSessionFile={taskSessionFile}
      activeSessionId={task.taskId}
      taskNativeSessionLogFile={taskNativeSessionLogFile}
      providerConfigFile={providerConfigFile}
      disableTaskActions={workspaceActionsDisabled}
      disabledReason={workspaceActionsDisabledReason}
      archiveDisabledReason={archiveDisabledReason}
      onTogglePinTask={() => {
        onTogglePinTask(task.taskId, !isPinned);
      }}
      onStartRenameTask={() => {
        onStartRenameTask(task.taskId, task.title);
      }}
      onArchiveTask={() => {
        onArchiveTask(task.taskId);
      }}
      onDeleteTask={
        onDeleteTask
          ? () => {
              onDeleteTask(task.taskId);
            }
          : undefined
      }
      onMarkTaskAsUnread={() => {
        onMarkTaskAsUnread(task.taskId);
      }}
      onOpenTaskFeedback={() => {
        void handleOpenTaskFeedback();
      }}
      onOpenTaskPathInFileManager={() => {
        void handleOpenTaskPathInFileManager();
      }}
      onCopyWorkspacePath={() => {
        void handleCopyText(intl.formatMessage({ id: "appHeader.copyPath" }), workspacePath);
      }}
      onCopyTaskPath={() => {
        void handleCopyText(
          intl.formatMessage({ id: "appHeader.copyTaskPath" }),
          taskSessionFile.path,
        );
      }}
      onCopyTaskLogPath={() => {
        void handleCopyText(
          intl.formatMessage({ id: "appHeader.copyLogPath" }),
          taskNativeSessionLogFile.path,
        );
      }}
      onCopySessionId={() => {
        void handleCopyText(intl.formatMessage({ id: "appHeader.copySessionId" }), task.taskId);
      }}
      onViewModelTrajectory={() => {
        // Through the singleton store, the "open trajectory" request goes to the owning workspace's sidebar controller (useAppPanels).
        useModelTrajectoryStore.getState().requestOpen({
          taskId: task.taskId,
          workspaceKey: task.workspaceIdentity?.trim() || workspacePath,
          title: taskTitle,
        });
      }}
      onOpenProviderConfig={() => {
        void handleOpenProviderConfig();
      }}
    />
  );
}
