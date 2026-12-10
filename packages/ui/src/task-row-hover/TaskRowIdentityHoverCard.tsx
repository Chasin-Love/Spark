import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Cloud, Folder, FolderGit2, GitBranch } from "lucide-react";
import type { GitRepositorySummary, SparkTaskMeta } from "@spark/shared";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card.js";
import { cn } from "@/components/lib/utils.js";
import { resolveGitBranchTriggerLabel } from "@/git-branch-switcher/display.js";
import {
  useBaseWorkspaceServices,
  useWorkspaceServicesResolution,
} from "@/hooks/useWorkspaceServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { getTaskChangeSummary } from "@/lib/taskChangeSummary.js";
import { formatWorktreeLabel } from "@/managed-worktrees/index.js";
import { RemoteTaskDeviceLabel } from "@/remote-connection/RemoteTaskDeviceLabel.js";
import type { TaskRowIdentityHoverCardProps } from "@/task-row-hover/contract.js";
import { WorkspaceContextPath } from "@/WorkspaceHeaderSections/WorkspaceContextPath.js";
import { WorkspaceLastActivity } from "@/WorkspaceHeaderSections/WorkspaceLastActivity.js";
import { formatWorkspaceContextPath } from "@/WorkspaceHeaderSections/workspaceContextPathFormat.js";

const HOVER_OPEN_DELAY_MS = 300;
const CHANGE_PARTS_EMPTY: string[] = [];

type WorkspaceServiceAccessor = ReturnType<typeof useBaseWorkspaceServices>;

/**
 * Session row hover card: both local and remote tasks show the task's own directory, recent activity and HEAD.
 *
 * Content mounts only after opening, so Git/remote home queries happen only when the user really stays; closing drops the snapshot,
 * and the row's hover state is not written into the task or workspace store.
 */
export function TaskRowIdentityHoverCard({
  task,
  workspaceLabel,
  remoteSessionId,
  disabled = false,
  children,
}: TaskRowIdentityHoverCardProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLAnchorElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const overDetails = useRef(false);

  const changeOpen = (next: boolean) => {
    clearTimeout(openTimer.current);
    setOpen(next);
  };
  const scheduleOpen = () => {
    // Focus/pointer events in the menu and the row fire consecutively; keep only one open task, to avoid an old timer popping it up again after leaving.
    clearTimeout(openTimer.current);
    openTimer.current = setTimeout(() => setOpen(true), HOVER_OPEN_DELAY_MS);
  };
  const containsPointerTarget = (next: EventTarget | null) =>
    next instanceof Node &&
    Boolean(triggerRef.current?.contains(next) || detailsRef.current?.contains(next));
  const leave = (event: PointerEvent<HTMLElement>) => {
    event.preventDefault();
    if (containsPointerTarget(event.relatedTarget)) return;
    changeOpen(false);
  };
  useEffect(() => {
    // When the session is replaced, the disabled state changes or the row unmounts, revoke the old overlay, so the previous row's display state is not carried to the next row.
    clearTimeout(openTimer.current);
    setOpen(false);
    overDetails.current = false;
    return () => clearTimeout(openTimer.current);
  }, [disabled, task.taskId, task.workspaceIdentity, task.workspacePath]);

  if (disabled) return children;

  return (
    <HoverCard open={open} onOpenChange={changeOpen}>
      <HoverCardTrigger
        asChild
        ref={triggerRef}
        onPointerEnter={(event) => {
          event.preventDefault();
          // A touch tap also synthesizes pointerenter; allow opening only on entry by mouse/trackpad.
          if (event.pointerType !== "touch") scheduleOpen();
        }}
        onPointerLeave={leave}
        onFocus={(event) => {
          event.preventDefault();
          // Clicking a session row also focuses it; only keyboard focus opens the card, to avoid leaving an overlay after a click.
          if (event.target.matches(":focus-visible")) scheduleOpen();
        }}
        onBlur={(event) => {
          event.preventDefault();
          if (containsPointerTarget(event.relatedTarget)) return;
          // Clicking the card text makes the row lose focus without a new focus; while still inside the card, keep selection and copy.
          if (event.relatedTarget || !overDetails.current) changeOpen(false);
        }}
      >
        {children}
      </HoverCardTrigger>
      {open ? (
        <HoverCardContent
          ref={detailsRef}
          data-testid="task-row-details"
          role="tooltip"
          side="right"
          align="start"
          onPointerEnter={(event) => {
            event.preventDefault();
            overDetails.current = true;
            clearTimeout(openTimer.current);
          }}
          onPointerLeave={(event) => {
            overDetails.current = false;
            leave(event);
          }}
          onContextMenu={(event) => {
            // Portal changes only the DOM position, and React synthetic events still bubble to the ContextMenuTrigger
            // outside TaskList; without intercepting, Radix would swallow the native right-click menu, and the path could not be copied inside the card.
            event.stopPropagation();
          }}
          // Narrow screens and long paths must not burst the overlay: shrink to Radix's available width, and scroll inside.
          className={cn(
            "w-80 max-w-(--radix-hover-card-content-available-width) rounded-xl p-0 text-ui-sm",
            "before:absolute before:inset-y-0 before:w-1 data-[side=right]:before:-left-1",
          )}
        >
          <TaskRowIdentityDetails
            task={task}
            workspaceLabel={workspaceLabel}
            remoteSessionId={remoteSessionId}
          />
        </HoverCardContent>
      ) : null}
    </HoverCard>
  );
}

/**
 * Local tasks and remote tasks use different service sources: a local task must be pinned to the base services,
 * and must not inherit a remote session because a remote tab with the same path is active.
 */
function TaskRowIdentityDetails({
  task,
  workspaceLabel,
  remoteSessionId,
}: {
  task: SparkTaskMeta;
  workspaceLabel: string;
  remoteSessionId?: string;
}) {
  return task.workspaceIdentity?.trim() ? (
    <RemoteTaskRowIdentityDetails
      task={task}
      workspaceLabel={workspaceLabel}
      remoteSessionId={remoteSessionId}
    />
  ) : (
    <LocalTaskRowIdentityDetails task={task} workspaceLabel={workspaceLabel} />
  );
}

function LocalTaskRowIdentityDetails({
  task,
  workspaceLabel,
}: {
  task: SparkTaskMeta;
  workspaceLabel: string;
}) {
  const services = useBaseWorkspaceServices();
  const branchLabel = useGitBranchLabel(task, services, true);
  const taskCwd = task.cwd ?? task.workspacePath;
  return (
    <TaskRowIdentityDetailsBody
      task={task}
      workspaceLabel={workspaceLabel}
      isRemote={false}
      pathNode={<LocalWorkspaceContextPath path={taskCwd} services={services} />}
      branchLabel={branchLabel}
    />
  );
}

function RemoteTaskRowIdentityDetails({
  task,
  workspaceLabel,
  remoteSessionId,
}: {
  task: SparkTaskMeta;
  workspaceLabel: string;
  remoteSessionId?: string;
}) {
  const { services, rpcReady } = useWorkspaceServicesResolution(
    task.workspacePath,
    remoteSessionId,
    task.workspaceIdentity,
  );
  const branchLabel = useGitBranchLabel(task, services, rpcReady);
  const taskCwd = task.cwd ?? task.workspacePath;
  return (
    <TaskRowIdentityDetailsBody
      task={task}
      workspaceLabel={workspaceLabel}
      isRemote
      pathNode={
        rpcReady ? (
          <WorkspaceContextPath
            // A worktree task shows its own cwd, not the project main directory.
            workspacePath={taskCwd}
            workspaceIdentity={task.workspaceIdentity}
            remoteSessionId={remoteSessionId}
          />
        ) : (
          // When disconnected, do not abbreviate home, to avoid sending system.info to a disconnected proxy.
          <RawWorkspaceContextPath path={taskCwd} />
        )
      }
      branchLabel={branchLabel}
    />
  );
}

function TaskRowIdentityDetailsBody({
  task,
  workspaceLabel,
  isRemote,
  pathNode,
  branchLabel,
}: {
  task: SparkTaskMeta;
  workspaceLabel: string;
  isRemote: boolean;
  pathNode: ReactNode;
  branchLabel: string | null;
}) {
  const { intl } = useSparkIntl();
  const changeSummary = getTaskChangeSummary(task);
  const changeParts = changeSummary ? formatChangeParts(changeSummary) : CHANGE_PARTS_EMPTY;
  return (
    <div className="@container/task-row-details max-h-(--radix-hover-card-content-available-height) overflow-y-auto p-3">
      <div className="flex min-w-0 items-start gap-2">
        <TaskRowIdentityIcon task={task} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            {formatWorktreeLabel(intl, task.worktreeRoot) ?? workspaceLabel}
          </span>
          {isRemote ? <RemoteTaskDeviceLabel task={task} /> : null}
          {pathNode}
        </span>
      </div>
      <div className="mt-3 flex min-w-0 flex-col gap-3">
        <WorkspaceLastActivity task={task} />
        {branchLabel ? (
          <span
            data-task-row-branch="true"
            className="flex min-w-0 items-center gap-2 border-t border-border/50 pt-3"
          >
            <GitBranch aria-hidden="true" className="size-4 shrink-0" />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">{branchLabel}</span>
          </span>
        ) : null}
        {changeParts.length > 0 ? (
          <span className="flex min-w-0 items-center gap-1 border-t border-border/50 pt-3">
            {changeParts.map((part) => (
              <span
                key={part}
                className={part.startsWith("+") ? "text-diff-added" : "text-diff-removed"}
              >
                {part}
              </span>
            ))}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** A local path explicitly uses the home of the base services, not going through the workspace service inferred from the active tab. */
function LocalWorkspaceContextPath({
  path,
  services,
}: {
  path: string;
  services: WorkspaceServiceAccessor;
}) {
  const [home, setHome] = useState<string | undefined>(undefined);
  useEffect(() => {
    let disposed = false;
    void services.systemService.info().then(
      (info) => {
        if (!disposed) setHome(info.homedir);
      },
      () => {},
    );
    return () => {
      disposed = true;
    };
  }, [services]);
  return <RawWorkspaceContextPath path={formatWorkspaceContextPath(path, home)} />;
}

function RawWorkspaceContextPath({ path }: { path: string }) {
  return (
    <span
      data-workspace-context-path=""
      className="min-w-0 break-words text-ui-sm font-normal text-foreground-subtle [overflow-wrap:anywhere]"
    >
      {path}
    </span>
  );
}

function useGitBranchLabel(
  task: SparkTaskMeta,
  services: WorkspaceServiceAccessor,
  enabled: boolean,
): string | null {
  const { intl } = useSparkIntl();
  const [summary, setSummary] = useState<GitRepositorySummary | null>(null);
  const gitWorkspacePath = task.cwd ?? task.workspacePath;
  useEffect(() => {
    setSummary(null);
    // When the remote is not connected, do not query Git and do not actively establish a connection; the card keeps the known label, path and activity time.
    if (!enabled) return;
    let disposed = false;
    void services.gitService.getRepositorySummary({ workspacePath: gitWorkspacePath }).then(
      (next) => {
        if (!disposed) setSummary(next);
      },
      () => {
        // Git unavailable, a deleted directory, or a remote disconnect all go to the empty state; a hover hint must not amplify a failed read-only query into an error.
      },
    );
    return () => {
      disposed = true;
    };
  }, [enabled, gitWorkspacePath, services]);

  if (!summary?.isGitAvailable || !summary.isRepository) return null;
  return resolveGitBranchTriggerLabel({
    headRefType: summary.headRefType,
    currentBranchName: summary.branchName,
    detachedLabel: intl.formatMessage({ id: "git.head.detached" }),
    fallbackLabel: intl.formatMessage({ id: "git.branchSwitcher.label" }),
  });
}

function TaskRowIdentityIcon({ task }: { task: SparkTaskMeta }) {
  if (task.workspaceIdentity?.trim()) {
    return <Cloud aria-hidden="true" className="mt-0.5 size-4 shrink-0" />;
  }
  if (task.worktreeRoot) {
    return <FolderGit2 aria-hidden="true" className="mt-0.5 size-4 shrink-0" />;
  }
  return <Folder aria-hidden="true" className="mt-0.5 size-4 shrink-0" />;
}

function formatChangeParts(summary: ReturnType<typeof getTaskChangeSummary>): string[] {
  if (!summary) return CHANGE_PARTS_EMPTY;
  const parts: string[] = [];
  if (summary.added > 0) parts.push(`+${summary.added}`);
  if (summary.removed > 0) parts.push(`-${summary.removed}`);
  return parts;
}
