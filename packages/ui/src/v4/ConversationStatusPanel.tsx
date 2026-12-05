import { stationLampClass } from "@/components/workflow-timeline/WorkflowTimelineLedge.js";
import { FileDisplayIcon, resolveFileDisplayDescriptor } from "@/lib/fileDisplay.js";
import {
  WorkflowAgentFace,
  AgentResultBadge,
  SubagentCollectionIcon,
} from "@/components/workflow-timeline/WorkflowAgentFace.js";
import { SUBAGENT_WORKFLOW_COLOR } from "@/lib/subagentColors.js";
import { useToolPresentationCapabilities } from "@/ToolCallBlocks/presentationCapabilities.js";
/* oxlint-disable eslint(max-lines) -- the status capsules reuse the various details and existing actions, keeping the summary and details on the same data source. */
import { useIsOfficeMode } from "@/hooks/useInterfaceMode.js";
import {
  createContext,
  useContext,
  useRef,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  createLucideIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleCheckBigIcon,
  CircleIcon,
  FileDiffIcon,
  GitBranchIcon,
  GoalIcon,
  ListChecksIcon,
  PauseIcon,
  PlayIcon,
  CircleStopIcon,
  SquareTerminalIcon,
  WorkflowIcon,
} from "lucide-react";
import {
  TID_V4_BACKGROUND_WORK_CANCEL,
  TID_V4_BACKGROUND_WORK_ITEM,
  testId,
} from "@spark/shared/test-ids";
import type {
  GitChangeSourceId,
  GitRepositorySummary,
  SparkSessionRunningSubagent,
  SparkTaskChangeSummary,
} from "@spark/shared";
import type {
  BackgroundWorkSummary,
  ConversationSnapshot,
  SubagentProjectionState,
  GoalState,
  PlanState,
  WorkflowRunState,
} from "@spark/shared/zcode-protocol-v4";
import { cn } from "@/components/lib/utils.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { GitStatusRepositoryContext } from "@/hooks/useGitRepository.js";
import { Button } from "@/components/ui/button.js";
import { ScrollFadeViewport } from "@/components/ui/scroll-fade-viewport.js";
import { useNowTicker } from "@/components/workflow-graph/use-now-ticker.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { formatBackgroundTaskElapsedLabel } from "@/BackgroundTaskElapsedLabel.js";
import { GitActionMenu } from "@/GitActionMenu.js";
import { HostedGitBranchSwitcher } from "@/GitBranchSwitcher.js";
import { resolveGitBranchTriggerLabel } from "@/git-branch-switcher/display.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type {
  OpenSubagentDirectorySideTabRequest,
  OpenSubagentSideTabRequest,
  OpenWorkflowRunDirectorySideTabRequest,
} from "@/lib/workspaceSidePane.js";
import {
  buildConversationStatusPanelModel,
  type ConversationStatusPanelRunningSubagent,
  type ConversationStatusPanelModel,
  type ConversationStatusPanelWorkflowRun,
} from "@/v4/conversationStatusPanelModel.js";
import type { ConversationStatusPanelWorkflowRunTarget } from "@/v4/conversationStatusPanelModel.js";
import { workflowRunOpenTarget } from "@/v4/conversationStatusPanelModel.js";
import {
  buildConversationGoalIterationSummaries,
  getConversationGoalElapsedSeconds,
} from "@/v4/conversationGoalSummaryModel.js";

// The current icon library has no MonitorActivity; use a single SVG stroke, to avoid the background of stacked icons covering the monitor outline.
const MonitorActivityIcon = createLucideIcon("MonitorActivity", [
  ["rect", { x: "2", y: "3", width: "20", height: "14", rx: "2", key: "screen" }],
  ["path", { d: "M8 21h8M12 17v4M5 10h3l2-4 3 8 2-4h4", key: "activity" }],
]);

// Capsules share only the expansion identity and do not copy session state; the same input box opens only one detail at a time.
const StatusCapsuleContext = createContext<{
  hiddenLabels: readonly string[];
  open: string | null;
  setOpen: React.Dispatch<React.SetStateAction<string | null>>;
} | null>(null);

export function ComposerStatusRow({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<string | null>(null);
  const row = useRef<HTMLDivElement>(null);
  const [hiddenLabels, setHiddenLabels] = useState<string[]>([]);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    // Compute the needed width from the full copy, not by the collapsed width, to judge recovery, to avoid repeated show/hide jumping.
    const measure = () => {
      const buttons = [...element.querySelectorAll<HTMLElement>("[data-status-capsule]")];
      const sizes = buttons.map((button) => {
        const css = getComputedStyle(button);
        const title = button.querySelector("[data-capsule-label]");
        const range = document.createRange();
        if (title) range.selectNodeContents(title.firstElementChild ?? title);
        const textWidth = title ? range.getBoundingClientRect().width : 0;
        const icon = button.firstElementChild?.getBoundingClientRect().width ?? 0;
        const secondary = button.querySelector("[data-status-capsule-secondary]");
        const fixed =
          icon +
          (secondary?.getBoundingClientRect().width ?? 0) +
          parseFloat(css.paddingLeft) +
          parseFloat(css.paddingRight) +
          parseFloat(css.borderLeftWidth) +
          parseFloat(css.borderRightWidth) +
          parseFloat(css.columnGap) * (secondary ? 2 : 1);
        return {
          id: button.dataset.statusCapsule!,
          full: fixed + textWidth,
          max: parseFloat(css.maxWidth),
        };
      });
      const total =
        sizes.reduce((sum, item) => sum + Math.min(item.full, item.max), 0) +
        Math.max(0, sizes.length - 1) * parseFloat(getComputedStyle(element).columnGap);
      const next = sizes
        .filter(
          (item) =>
            ["todo", "git", "activity"].includes(item.id) &&
            (total > element.clientWidth + 0.5 || item.full > item.max + 0.5),
        )
        .map((item) => item.id);
      setHiddenLabels((previous) => (previous.join() === next.join() ? previous : next));
      buttons.forEach((button) => resize.observe(button));
    };
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    const mutation = new MutationObserver(measure);
    mutation.observe(element, { childList: true, characterData: true, subtree: true });
    measure();
    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, []);
  const value = useMemo(() => ({ open, setOpen, hiddenLabels }), [open, hiddenLabels]);
  return (
    <StatusCapsuleContext.Provider value={value}>
      <div className="@container min-w-0 max-w-full px-3">
        <div
          ref={row}
          data-testid="composer-status-row"
          // Aligned with the input box's bottom pb-4 and the scroll button's mb-4; no top padding is stacked.
          className="flex min-w-0 max-w-full items-center justify-center gap-2 pb-4 empty:hidden @max-[640px]:gap-1"
        >
          {children}
        </div>
      </div>
    </StatusCapsuleContext.Provider>
  );
}

function StatusCapsuleTitle({ title }: { title: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    // The Goal title keeps the overflow fade-out; other capsules are collapsed uniformly as decided by the status bar.
    const measure = () => setOverflow(element.scrollWidth > element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [title]);
  return (
    <span
      ref={ref}
      className={cn(
        "block min-w-0 overflow-hidden whitespace-nowrap",
        overflow && "[mask-image:linear-gradient(to_right,black_calc(100%_-_1rem),transparent)]",
      )}
    >
      {title}
    </span>
  );
}

export function StatusCapsule({
  id,
  label,
  secondary,
  icon,
  children,
  tone,
  attention = false,
  dataAttributes,
}: {
  id: string;
  label: ReactNode;
  secondary?: ReactNode;
  icon: ReactNode;
  children: ReactNode;
  tone?: "warning" | "destructive";
  attention?: boolean;
  dataAttributes?: Record<`data-${string}`, string | number | undefined>;
}) {
  const shared = useContext(StatusCapsuleContext);
  const hideLabel = shared?.hiddenLabels.includes(id) ?? false;
  const [localOpen, setLocalOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const setSharedOpen = shared?.setOpen;
  useEffect(
    () => () => {
      // When a state disappears, clear the expansion identity, to avoid auto-expanding when a state of the same kind appears again.
      setSharedOpen?.((current) => (current === id ? null : current));
    },
    [id, setSharedOpen],
  );
  const open = shared ? shared.open === id : localOpen;
  useEffect(() => {
    if (attention) trigger.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [attention]);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => (shared ? shared.setOpen(next ? id : null) : setLocalOpen(next))}
    >
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="outline"
          size="sm"
          data-status-capsule={id}
          {...dataAttributes}
          aria-label={hideLabel && typeof label === "string" ? label : undefined}
          // The base Button's bg-clip-padding leaves no background under the border; the capsule overrides it locally to keep the edge continuous.
          className={cn(
            "relative grid h-8 min-w-min max-w-64 shrink gap-1.5 rounded-full border-[0.5px] border-input-border bg-input bg-clip-border backdrop-blur-md pl-2 pr-2.5 text-ui-base shadow-(--shadow-composer-soft) @max-[640px]:gap-1",
            // flex's min-w-0 would shrink the outer frame narrower than the fixed icon and number; the Grid minimum column width protects these slots.
            hideLabel
              ? "grid-cols-[auto_auto] shrink-0"
              : secondary != null
                ? "grid-cols-[auto_minmax(0,1fr)_auto]"
                : "grid-cols-[auto_minmax(0,1fr)]",
            tone === "warning" && "text-warning",
            tone === "destructive" && "text-destructive",
          )}
        >
          <span
            className={cn(
              "flex h-4 shrink-0 items-center justify-center",
              id === "activity" ? "min-w-4" : "w-4",
            )}
          >
            {icon}
          </span>
          <span
            data-capsule-label
            className={cn(
              "min-w-0 text-ui-base",
              hideLabel
                ? "pointer-events-none invisible absolute w-max whitespace-nowrap"
                : "overflow-hidden",
            )}
          >
            {typeof label === "string" ? <StatusCapsuleTitle title={label} /> : label}
          </span>
          {secondary != null ? (
            <span
              data-status-capsule-secondary
              className="flex shrink-0 items-center gap-1 text-ui-sm text-foreground-subtle tabular-nums"
            >
              {secondary}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      {open ? (
        <PopoverContent
          side="top"
          align="center"
          collisionPadding={12}
          data-status-capsule-content={id}
          className={cn(
            "composer-status-popover w-80 max-w-[calc(100vw-1.5rem)] max-h-[min(60dvh,var(--radix-popover-content-available-height))] overflow-y-auto rounded-xl p-2",
            // The divider in the action area already provides spacing, so avoid stacking the shared overlay's gap-4.
            (id === "git" || id === "activity") && "gap-0",
          )}
        >
          {children}
        </PopoverContent>
      ) : null}
    </Popover>
  );
}

export interface ConversationStatusPanelProps {
  workspacePath: string;
  /** The directory where Git operations run; a worktree task is the session cwd, and defaults to workspacePath (docs/git/worktree.md §3.7). */
  gitCwd?: string;
  workspaceIdentity?: string;
  gitSummary?: GitRepositorySummary | null;
  gitDirtyFileCount?: number;
  gitWorktreeReviewSourceId?: GitChangeSourceId | null;
  gitWorktreeChangeSummary?: { added: number; removed: number } | null;
  activeTaskChangeSummary?: SparkTaskChangeSummary | null;
  goal?: GoalState | null;
  plan?: PlanState | null;
  backgroundWorks?: readonly BackgroundWorkSummary[];
  runningSubagents?: readonly ConversationStatusPanelRunningSubagent[];
  endedSubagents?: SubagentProjectionState["ended"];
  activitySummaryDismissed?: ConversationSnapshot["activitySummaryDismissed"];
  pendingSubagentStops?: ReadonlySet<string>;
  /**
   * true when the runtime is offline: the running items of the three sections (terminal, workflow, agent) all execute in the runtime, so at this point none has an
   * executor, and the timer stops at the moment before the disconnect (the stop / cancel entries are hidden by the host not sending callbacks).
   */
  timersPaused?: boolean;
  /** This session's `snapshot.workflowRuns.runs`; joined with backgroundWorks at the model layer by workId == runId. */
  workflowRuns?: readonly WorkflowRunState[];
  /**
   * The number of ended workflow runs (journal basis, `countEndedWorkflowRuns`).
   * The panel does not compute it itself: the projection it holds is memory-only live state, empty after a restart, while this count is exactly what must
   * stay correct after a restart.
   */
  endedWorkflowRunCount?: number;
  /** The CLI's full-history success count, excluding Bash; when absent, falls back to the old CLI's preview count. */
  completedActivityCount?: number | null;
  endedSubagentCount?: number;
  rootSessionId?: string;
  parentSessionId?: string;
  onRefreshGit?: () => void;
  onOpenGitReview?: (sourceId?: GitChangeSourceId) => void;
  onPauseGoal?: () => void;
  onResumeGoal?: () => void;
  onOpenBackgroundBash?: (work: BackgroundWorkSummary) => void;
  onCancelBackgroundWork?: (workId: string) => void;
  onStopSubagent?: (control: { taskId: string; executionId: string }) => void;
  onOpenSubagentSession?: (request: OpenSubagentSideTabRequest) => void;
  onOpenSubagentDirectory?: (request: OpenSubagentDirectorySideTabRequest) => void;
  onOpenWorkflowRun?: (target: ConversationStatusPanelWorkflowRunTarget) => void;
  onOpenWorkflowRunDirectory?: (request: OpenWorkflowRunDirectorySideTabRequest) => void;
}
const EMPTY_RUNNING_SUBAGENTS: readonly ConversationStatusPanelRunningSubagent[] = [];
const EMPTY_WORKFLOW_RUNS: readonly WorkflowRunState[] = [];

function formatDurationUnits(
  totalSeconds: number,
  formatMessage: ReturnType<typeof useSparkIntl>["intl"]["formatMessage"],
) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const restSeconds = seconds % 60;
  const hourUnit = formatMessage({ id: "chat.summaryPanel.duration.hours" });
  const minuteUnit = formatMessage({ id: "chat.summaryPanel.duration.minutes" });
  const secondUnit = formatMessage({ id: "chat.summaryPanel.duration.seconds" });
  const parts: string[] = [];

  if (hours > 0) {
    parts.push(`${hours}${hourUnit}`);
  }
  if (minutes > 0) {
    parts.push(`${minutes}${minuteUnit}`);
  }
  if (restSeconds > 0 || parts.length === 0) {
    parts.push(`${restSeconds}${secondUnit}`);
  }
  return parts.join(" ");
}

function getBackgroundWorkElapsedMs(work: BackgroundWorkSummary, now: number) {
  return Math.max(0, now - work.startedAt);
}

function GoalStatusSection({
  model,
  onPauseGoal,
  onResumeGoal,
}: {
  model: ConversationStatusPanelModel;
  onPauseGoal?: () => void;
  onResumeGoal?: () => void;
}) {
  const { intl } = useSparkIntl();
  const goal = model.goal;
  const isPausable =
    goal?.status === "active" || goal?.status === "verifying" || goal?.status === "notSatisfied";
  const isPaused = goal?.status === "paused";
  const isDone = goal?.status === "verified";
  const iterationRows = useMemo(
    () => (goal ? buildConversationGoalIterationSummaries(goal) : []),
    [goal],
  );
  // The elapsed-time ticker looks only at the single boolean "is it running". The effect cannot depend on the whole goal object:
  // every goal event synchronously calls setNow and rebuilds the interval -- inside the synchronous commit of a projection frame, adding to React's nested update count
  // (same shape as the workflow card's React #185 crash).
  const now = useNowTicker(isPausable && goal?.activeRunStartedAtMs != null);

  if (!goal) return null;

  const elapsed = formatDurationUnits(
    getConversationGoalElapsedSeconds(goal, now),
    intl.formatMessage,
  );
  const control = isPausable ? (
    <ControlHintTooltip title={intl.formatMessage({ id: "chat.target.pause" })}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="shrink-0"
        data-goal-action="pause"
        disabled={!onPauseGoal}
        aria-label={intl.formatMessage({ id: "chat.target.pause" })}
        onClick={onPauseGoal}
      >
        <PauseIcon className="size-3.5" />
        {intl.formatMessage({ id: "chat.target.pause" })}
      </Button>
    </ControlHintTooltip>
  ) : isPaused ? (
    <ControlHintTooltip title={intl.formatMessage({ id: "chat.target.resume" })}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="shrink-0"
        data-goal-action="resume"
        disabled={!onResumeGoal}
        aria-label={intl.formatMessage({ id: "chat.target.resume" })}
        onClick={onResumeGoal}
      >
        <PlayIcon className="size-3.5" />
        {intl.formatMessage({ id: "chat.target.resume" })}
      </Button>
    </ControlHintTooltip>
  ) : isDone ? (
    <CircleCheckBigIcon
      aria-label={intl.formatMessage({ id: "chat.goalVerification.complete" })}
      className="size-4 shrink-0 text-success"
    />
  ) : null;

  return (
    <section data-status-section="goal" className="min-w-0">
      <div className="px-2 pt-2 text-ui-base break-words">{goal.objective}</div>
      <div className="flex min-h-8 items-center justify-between gap-2 px-2 py-2 text-ui-sm text-foreground-subtle">
        <span
          className="tabular-nums"
          data-goal-elapsed-seconds={getConversationGoalElapsedSeconds(goal, now)}
        >
          {intl.formatMessage({ id: "chat.target.elapsed" }, { duration: elapsed })}
        </span>
        {control}
      </div>
      <div className="space-y-0">
        {/* The first-turn summary is a placeholder generated automatically by the model; when there is no turn data the short goal title is not repeated. */}
        {iterationRows
          .filter(
            (row) =>
              row.iteration > 1 ||
              row.totalCount > 0 ||
              row.verificationOutcome != null ||
              goal.iterations?.some((entry) => entry.iteration === row.iteration),
          )
          .map((row) => {
            const title =
              row.title ??
              intl.formatMessage(
                { id: "chat.summaryPanel.goalIterationValue" },
                { count: String(row.iteration) },
              );
            return (
              <div
                key={row.iteration}
                data-goal-iteration={row.iteration}
                data-goal-iteration-completed={row.completed}
                data-goal-verification-outcome={row.verificationOutcome ?? undefined}
                className="flex min-w-0 cursor-default items-start gap-2 rounded-lg px-2 py-2 hover:bg-hover"
                title={title}
              >
                {row.completed ? (
                  <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-success text-ui-xs tabular-nums text-success">
                    {row.iteration}
                  </span>
                ) : (
                  <GoalIcon className="size-4 shrink-0 text-foreground-subtle" />
                )}
                <p className="line-clamp-3 min-w-0 flex-1 text-ui-base leading-4 text-foreground">
                  {title}
                </p>
                {row.totalCount > 0 ? (
                  <span className="shrink-0 text-ui-sm tabular-nums text-foreground-subtle">
                    {row.completedCount}/{row.totalCount}
                  </span>
                ) : null}
              </div>
            );
          })}
      </div>
    </section>
  );
}

function PlanStatusIcon({ status }: { status: PlanState["items"][number]["status"] }) {
  if (status === "completed") {
    return <CheckCircle2Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-success" />;
  }
  if (status === "inProgress") {
    return <ArrowRightIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-foreground" />;
  }
  return <CircleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-foreground-subtlest" />;
}

function PlanStatusItemRows({ items }: { items: PlanState["items"] }) {
  return items.map((item) => (
    <li
      key={item.id}
      data-plan-status={item.status}
      className="flex min-h-8 items-start gap-2 rounded-lg px-2 py-1.5 text-ui-base hover:bg-hover"
    >
      <PlanStatusIcon status={item.status} />
      <span
        title={item.content}
        className={cn(
          "min-w-0 flex-1 break-words leading-5",
          item.status === "completed" ? "text-foreground-subtlest line-through" : "text-foreground",
        )}
      >
        {item.content}
      </span>
    </li>
  ));
}

function PlanStatusSection({ model }: { model: ConversationStatusPanelModel }) {
  const focusCurrent = useCallback((node: HTMLUListElement | null) => {
    node?.querySelector('[data-plan-status="inProgress"]')?.scrollIntoView({ block: "nearest" });
  }, []);
  const plan = model.plan;
  if (!plan) return null;

  return (
    <section data-status-section="plan" className="min-w-0">
      <ul ref={focusCurrent}>
        <PlanStatusItemRows items={plan.items} />
      </ul>
    </section>
  );
}

function RunningWorkCancelButton({
  workId,
  onCancel,
}: {
  workId: string;
  onCancel?: (workId: string) => void;
}) {
  const { intl } = useSparkIntl();
  const handleClick = useCallback(
    (event: MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      onCancel?.(workId);
    },
    [onCancel, workId],
  );

  if (!onCancel) return null;

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-testid={testId(TID_V4_BACKGROUND_WORK_CANCEL, workId)}
      aria-label={intl.formatMessage({
        id: "chat.summaryPanel.stopRunningBackgroundTask",
      })}
      onClick={handleClick}
      className="pointer-events-auto relative z-[2] ml-auto h-6 shrink-0 px-1.5 text-ui-base text-foreground"
    >
      <CircleStopIcon aria-hidden className="size-3" />
      {intl.formatMessage({ id: "chat.statusPanel.runningStop" })}
    </Button>
  );
}

export function buildRunningSubagentOpenRequest({
  parentSessionId,
  rootSessionId,
  subagent,
}: {
  parentSessionId?: string;
  rootSessionId?: string;
  subagent: SparkSessionRunningSubagent;
}): OpenSubagentSideTabRequest | null {
  if (!parentSessionId) return null;
  return {
    rootSessionId: rootSessionId ?? parentSessionId,
    parentSessionId,
    childSessionId: subagent.childSessionId,
    subagentType: subagent.subagentType,
    title: subagent.title,
  };
}

function RunningStatusItem({
  now,
  onOpenBackgroundBash,
  onCancelBackgroundWork,
  work,
}: {
  now: number;
  onOpenBackgroundBash?: (work: BackgroundWorkSummary) => void;
  onCancelBackgroundWork?: (workId: string) => void;
  work: BackgroundWorkSummary;
}) {
  const { intl } = useSparkIntl();

  return (
    <li
      data-testid={testId(TID_V4_BACKGROUND_WORK_ITEM, work.workId)}
      data-background-task-kind={work.kind}
      data-work-id={work.workId}
      data-work-status={work.status}
      className="group relative flex min-w-0 items-start gap-2 rounded-lg px-2 py-2 hover:bg-hover"
    >
      {onOpenBackgroundBash ? (
        <button
          type="button"
          className="absolute inset-0 rounded-lg focus-visible:outline-ring"
          aria-label={intl.formatMessage({ id: "bashOutput.open" }, { title: work.title })}
          data-testid="background-bash-open"
          onClick={() => onOpenBackgroundBash(work)}
        />
      ) : null}
      <SquareTerminalIcon className="pointer-events-none relative z-[1] mt-0.5 size-4 shrink-0 text-foreground-subtle" />
      <div className="pointer-events-none relative z-[1] flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="line-clamp-2 text-ui-base leading-5 text-foreground">{work.title}</p>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-base">
          <span className="shrink-0 text-ui-sm tabular-nums text-foreground-subtle">
            {formatBackgroundTaskElapsedLabel(
              getBackgroundWorkElapsedMs(work, now),
              intl.formatMessage,
            )}
          </span>
          {work.cancellable !== false ? (
            <RunningWorkCancelButton workId={work.workId} onCancel={onCancelBackgroundWork} />
          ) : null}
        </div>
      </div>
    </li>
  );
}

/** Unnamed check: `title == runId` (see `ConversationStatusPanelWorkflowRun.title`). */
function workflowRunDisplayName(run: ConversationStatusPanelWorkflowRun): string | null {
  return run.title && run.title !== run.runId ? run.title : null;
}

/** A single status light (pending hollow, running pulsing), using the same `STATUS_DOT` as the card and sidebar. */
function WorkflowRunLamp({ status }: { status: "pending" | "running" }) {
  return (
    <span aria-hidden="true" data-workflow-run-lamp={status} className={stationLampClass(status)} />
  );
}

// The active row is layered by title, avatar, elapsed time and actions, to avoid the stop button covering the elapsed time on hover.
function WorkflowRunRow({
  now,
  onCancelBackgroundWork,
  onOpenWorkflowRun,
  run,
  actors,
}: {
  now: number;
  onCancelBackgroundWork?: (workId: string) => void;
  onOpenWorkflowRun?: (target: ConversationStatusPanelWorkflowRunTarget) => void;
  run: ConversationStatusPanelWorkflowRun;
  actors?: WorkflowRunState["actors"];
}) {
  const { intl } = useSparkIntl();
  const openTarget = onOpenWorkflowRun ? workflowRunOpenTarget(run) : null;
  const displayName =
    workflowRunDisplayName(run) ??
    intl.formatMessage({ id: "chat.toolCall.workflow.fallbackName" });
  const canStop = Boolean(run.workId && run.cancellable !== false && onCancelBackgroundWork);
  return (
    <li
      data-testid={run.workId ? testId(TID_V4_BACKGROUND_WORK_ITEM, run.workId) : undefined}
      data-background-task-kind="workflow"
      data-workflow-run-id={run.runId}
      data-work-id={run.workId}
      data-work-status={run.status}
      className="group relative flex min-w-0 items-start gap-2 rounded-lg p-2 hover:bg-hover"
    >
      {openTarget ? (
        <button
          type="button"
          data-workflow-run-details-trigger="true"
          data-workflow-run-id={run.runId}
          aria-label={intl.formatMessage({ id: "chat.toolCall.workflow.openRunDetails" })}
          onClick={() => onOpenWorkflowRun?.(openTarget)}
          className="absolute inset-0 z-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-input-border-focused"
        />
      ) : null}
      <span className="pointer-events-none relative z-[1] flex h-5 w-4 shrink-0 items-center justify-center">
        {run.status ? <WorkflowRunLamp status={run.status} /> : null}
      </span>
      <div className="pointer-events-none relative z-[1] flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="line-clamp-2 text-ui-base leading-5 text-foreground">{displayName}</span>
        {actors?.length ? (
          <span className="flex flex-wrap items-center gap-2">
            {actors.map((actor) => (
              <WorkflowAgentFace
                key={`${actor.siteId}:${actor.ordinal}`}
                avatarIndex={undefined}
                name={actor.name || actor.siteId}
                status={
                  actor.status === "completed"
                    ? "done"
                    : actor.status === "running"
                      ? "running"
                      : undefined
                }
                showCompletionMark={actor.status === "completed"}
                className="size-4 min-h-4! min-w-4!"
              />
            ))}
          </span>
        ) : null}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {run.startedAt !== undefined && run.status !== "pending" ? (
            <span className="text-ui-sm tabular-nums text-foreground-subtle">
              {formatBackgroundTaskElapsedLabel(
                Math.max(0, now - run.startedAt),
                intl.formatMessage,
              )}
            </span>
          ) : null}
          {canStop && run.workId ? (
            <RunningWorkCancelButton workId={run.workId} onCancel={onCancelBackgroundWork} />
          ) : null}
        </div>
      </div>
    </li>
  );
}

function SubagentStatusSection({
  timersPaused = false,
  onStopSubagent,
  pendingSubagentStops,
  onOpenSubagentSession,
  parentSessionId,
  rootSessionId,
  subagents,
}: {
  timersPaused?: boolean;
  onStopSubagent?: (control: { taskId: string; executionId: string }) => void;
  pendingSubagentStops?: ReadonlySet<string>;
  onOpenSubagentSession?: (request: OpenSubagentSideTabRequest) => void;
  parentSessionId?: string;
  rootSessionId?: string;
  subagents: readonly ConversationStatusPanelRunningSubagent[];
}) {
  const { intl } = useSparkIntl();
  const [now, setNow] = useState(() => Date.now());
  const presentation = useToolPresentationCapabilities();
  const ordered = useMemo(
    () => [...subagents].sort((left, right) => (left.startedAt ?? 0) - (right.startedAt ?? 0)),
    [subagents],
  );
  useEffect(() => {
    if (subagents.length === 0 || timersPaused) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [subagents.length, timersPaused]);
  if (subagents.length === 0) return null;
  const rows = (
    <ul className="space-y-0">
      {ordered.map((subagent) => {
        const configuredColor = presentation.agentColor?.(subagent.subagentType);
        const request = buildRunningSubagentOpenRequest({
          parentSessionId,
          rootSessionId,
          subagent,
        });
        const canOpenSubagentSession = Boolean(request && onOpenSubagentSession);
        const stopControl = subagent.stopControl;
        const pendingStopKey = stopControl
          ? JSON.stringify([stopControl.taskId, stopControl.executionId])
          : null;
        const stopPending = Boolean(pendingStopKey && pendingSubagentStops?.has(pendingStopKey));
        const canStopSubagent = Boolean(stopControl && onStopSubagent);
        return (
          <li
            key={subagent.childSessionId}
            data-testid="v4-running-subagent-item"
            data-background-task-kind="agent"
            data-child-session-id={subagent.childSessionId}
            data-subagent-task-id={stopControl?.taskId}
            data-subagent-execution-id={stopControl?.executionId}
            data-work-status="running"
            className={cn(
              "group relative flex min-w-0 items-start gap-2 rounded-lg px-2 py-2 hover:bg-hover",
              canOpenSubagentSession && "cursor-pointer",
            )}
          >
            {canOpenSubagentSession ? (
              // An Agent row contains both "open details" and Stop, so it cannot be wrapped in a whole-row button,
              // or Stop would become a nested button. A transparent sibling button takes the details, and Stop stays an independent interaction layer that stops propagation.
              <button
                type="button"
                data-running-subagent-session-trigger="true"
                data-child-session-id={subagent.childSessionId}
                aria-label={intl.formatMessage({
                  id: "chat.summaryPanel.openRunningSubagentSession",
                })}
                onClick={() => request && onOpenSubagentSession?.(request)}
                className="absolute inset-0 z-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-input-border-focused"
              />
            ) : null}
            {/* Activity items uniformly use a 16px icon column; it overrides the avatar minimum size and is centered on the first line of the title. */}
            <span className="pointer-events-none relative z-[1] flex h-5 w-4 shrink-0 items-center justify-center">
              <WorkflowAgentFace
                avatarIndex={undefined}
                name={subagent.subagentType}
                status="running"
                color={configuredColor ? SUBAGENT_WORKFLOW_COLOR[configuredColor] : undefined}
                className="size-4 min-h-4! min-w-4!"
              />
            </span>
            <div className="pointer-events-none relative z-[1] flex min-w-0 flex-1 flex-col gap-1.5">
              <span className="line-clamp-2 text-ui-base leading-5 text-foreground">
                {subagent.title}
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-base">
                <span className="text-ui-sm tabular-nums text-foreground-subtle">
                  {formatBackgroundTaskElapsedLabel(
                    Math.max(0, now - (subagent.startedAt ?? now)),
                    intl.formatMessage,
                  )}
                </span>
                {canStopSubagent && stopControl ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-testid="v4-running-subagent-stop"
                    data-subagent-task-id={stopControl.taskId}
                    data-subagent-execution-id={stopControl.executionId}
                    aria-label={intl.formatMessage({
                      id: "chat.summaryPanel.stopRunningSubagent",
                    })}
                    aria-busy={stopPending}
                    disabled={stopPending}
                    onClick={(event) => {
                      event.stopPropagation();
                      onStopSubagent?.(stopControl);
                    }}
                    className="pointer-events-auto relative z-[2] ml-auto h-6 shrink-0 px-1.5 text-ui-base text-foreground"
                  >
                    <CircleStopIcon aria-hidden className="size-3" />
                    {intl.formatMessage({ id: "chat.statusPanel.runningStop" })}
                  </Button>
                ) : null}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
  return <li>{rows}</li>;
}

/**
 * The "Ended X · N >" footer row: the entry in a section that leads to the directory page.
 *
 * Agents and Workflows **share this one** affordance (icon/copy/count/callback supplied by the caller). The reason for extracting it
 * is not to save lines but to avoid a second way of drawing it: if the footer rows of the two sections were each written once, they would over time grow different
 * spacing, different hover and different count positions, while to the reader they are the same action.
 *
 * With `count <= 0` or a missing callback the whole row is absent: an entry that does nothing when clicked is worse than no entry.
 */
function EndedDirectoryRow({
  count,
  icon,
  label,
  onOpen,
  separated,
  testId,
}: {
  count: number;
  icon: ReactNode;
  label: string;
  onOpen?: () => void;
  separated: boolean;
  testId?: string;
}) {
  if (count <= 0 || !onOpen) return null;
  return (
    <div className={cn(separated && "mt-1 border-t-[0.5px] border-border/50 pt-1")}>
      <button
        type="button"
        data-testid={testId}
        className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-ui-base text-foreground hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-input-border-focused"
        onClick={onOpen}
      >
        {icon}
        <span>{label}</span>
        <span className="ml-auto text-ui-sm tabular-nums text-foreground-subtle">{count}</span>
        <ChevronRightIcon className="size-4 text-foreground-subtle" />
      </button>
    </div>
  );
}

type ActivityResult = "completed" | "stopped" | "failed";
function EndedActivityItem({
  title,
  summary,
  result,
  icon,
  actors,
  startedAt,
  endedAt,
  onOpen,
}: {
  title: string;
  summary?: string;
  result: ActivityResult;
  icon: ReactNode;
  actors?: WorkflowRunState["actors"];
  startedAt?: number;
  endedAt?: number;
  onOpen?: () => void;
}) {
  const { intl } = useSparkIntl();
  return (
    <li
      data-activity-result={result}
      className="relative flex items-start gap-2 rounded-lg p-2 hover:bg-hover"
    >
      {onOpen ? (
        <button
          type="button"
          className="absolute inset-0 rounded-lg"
          aria-label={title}
          onClick={onOpen}
        />
      ) : null}
      <span className="pointer-events-none relative mt-0.5 size-4 shrink-0">{icon}</span>
      <div className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="line-clamp-2 text-ui-base leading-5">{title}</span>
        {actors?.length ? (
          <span className="flex flex-wrap gap-2">
            {actors.map((actor) => (
              <WorkflowAgentFace
                key={`${actor.siteId}:${actor.ordinal}`}
                avatarIndex={undefined}
                name={actor.name || actor.siteId}
                status={actor.status === "completed" ? "done" : undefined}
                showCompletionMark={actor.status === "completed"}
                className="size-4 min-h-4! min-w-4!"
              />
            ))}
          </span>
        ) : null}
        {/* The ending summary may reuse the start description, and when it equals the title it is not repeated; the original text of differing summaries is kept. */}
        {summary?.trim() && summary.trim() !== title.trim() ? (
          <span className="line-clamp-2 text-ui-sm text-foreground-subtle">{summary}</span>
        ) : null}
        <span className="flex gap-2 text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: `chat.capsule.activity.${result}` })}
          {startedAt !== undefined && endedAt !== undefined ? (
            <span className="tabular-nums">
              {formatDurationUnits(
                Math.max(0, Math.floor((endedAt - startedAt) / 1000)),
                intl.formatMessage,
              )}
            </span>
          ) : null}
        </span>
      </div>
    </li>
  );
}

function ConversationStatusPanelImpl(props: ConversationStatusPanelProps) {
  const { intl } = useSparkIntl();
  const presentation = useToolPresentationCapabilities();
  const capsuleContext = useContext(StatusCapsuleContext);
  const isOfficeMode = useIsOfficeMode();
  const repository = useContext(GitStatusRepositoryContext);
  const {
    workspacePath,
    gitCwd,
    workspaceIdentity,
    gitSummary,
    onRefreshGit,
    parentSessionId,
    rootSessionId,
    onCancelBackgroundWork,
    onStopSubagent,
    pendingSubagentStops,
  } = props;
  // Switching child-session tabs only hides the forceMount content and does not unmount it; close the Portal before navigating, to avoid losing the anchor.
  const closeOnNavigate = <Args extends unknown[]>(action: ((...args: Args) => void) | undefined) =>
    action
      ? (...args: Args) => {
          capsuleContext?.setOpen(null);
          action(...args);
        }
      : undefined;
  const onOpenGitReview = closeOnNavigate(props.onOpenGitReview);
  const onOpenBackgroundBash = closeOnNavigate(props.onOpenBackgroundBash);
  const onOpenWorkflowRun = closeOnNavigate(props.onOpenWorkflowRun);
  const onOpenSubagentSession = closeOnNavigate(props.onOpenSubagentSession);
  const onOpenSubagentDirectory = closeOnNavigate(props.onOpenSubagentDirectory);
  const onOpenWorkflowRunDirectory = closeOnNavigate(props.onOpenWorkflowRunDirectory);
  const workflowRuns = props.workflowRuns ?? EMPTY_WORKFLOW_RUNS;
  // actor.sessionId is the ownership fact in the protocol; old data without an association is neither guessed at nor hidden.
  const workflowChildren = new Set(
    workflowRuns.flatMap((run) =>
      run.actors.flatMap((actor) => (actor.sessionId ? [actor.sessionId] : [])),
    ),
  );
  const model = buildConversationStatusPanelModel({
    ...props,
    isOfficeMode,
    runningSubagents: (props.runningSubagents ?? EMPTY_RUNNING_SUBAGENTS).filter(
      (agent) => !workflowChildren.has(agent.childSessionId),
    ),
  });
  const endedAgents = (props.endedSubagents ?? []).filter(
    (agent) =>
      !workflowChildren.has(agent.childSessionId) &&
      (!props.activitySummaryDismissed?.subagentIds.includes(agent.childSessionId) ||
        (agent.endedAt ?? 0) > props.activitySummaryDismissed.at),
  );
  const endedRuns = workflowRuns.filter(
    (run) =>
      run.status !== "pending" &&
      run.status !== "running" &&
      !props.activitySummaryDismissed?.workflowRunIds.includes(run.runId),
  );
  const endedWorks = (props.backgroundWorks ?? []).filter(
    (work) =>
      work.kind === "bash" &&
      work.status !== "running" &&
      !props.activitySummaryDismissed?.workIds.includes(work.workId),
  );
  const now = useNowTicker(
    !props.timersPaused &&
      (model.runningBashWorks.length + model.runningWorkflowRuns.length > 0 ||
        (model.goal?.status === "active" && model.goal.activeRunStartedAtMs != null)),
  );
  const gitData = repository?.workspacePath === (gitCwd ?? workspacePath) ? repository : null;
  const changes = gitData
    ? ["unstaged", "staged"].flatMap((source) =>
        gitData.state.datasets[source as "unstaged" | "staged"].sections.flatMap((section) =>
          section.changes.map((change) => ({ change, source: source as "unstaged" | "staged" })),
        ),
      )
    : [];
  const files = [...new Set(changes.map(({ change }) => change.path))];
  const branchLabel = gitSummary
    ? resolveGitBranchTriggerLabel({
        headRefType: gitSummary.headRefType,
        currentBranchName: gitSummary.branchName,
        detachedLabel: intl.formatMessage({ id: "git.head.detached" }),
        fallbackLabel: intl.formatMessage({ id: "git.branchSwitcher.label" }),
      })
    : "";
  const canGit = Boolean(
    !isOfficeMode &&
    gitSummary?.isRepository &&
    (files.length || (props.gitDirtyFileCount ?? 0) > 0),
  );
  // Running and ended items come from the authoritative projection; the ended summary is kept until the next successful send boundary.
  const activities = [
    ...model.runningBashWorks.map((work) => ({
      id: "bash:" + work.workId,
      startedAt: work.startedAt,
      node: (
        <RunningStatusItem
          work={work}
          now={now}
          onOpenBackgroundBash={onOpenBackgroundBash}
          onCancelBackgroundWork={onCancelBackgroundWork}
        />
      ),
    })),
    ...model.runningWorkflowRuns.map((run) => ({
      id: "workflow:" + run.runId,
      startedAt: run.startedAt,
      node: (
        <WorkflowRunRow
          run={run}
          actors={workflowRuns.find((item) => item.runId === run.runId)?.actors}
          now={now}
          onOpenWorkflowRun={onOpenWorkflowRun}
          onCancelBackgroundWork={onCancelBackgroundWork}
        />
      ),
    })),
    ...model.runningSubagentWorks.map((agent) => ({
      id: "agent:" + agent.childSessionId,
      startedAt: agent.startedAt,
      node: (
        <SubagentStatusSection
          timersPaused={props.timersPaused}
          subagents={[agent]}
          parentSessionId={parentSessionId}
          rootSessionId={rootSessionId}
          onStopSubagent={onStopSubagent}
          pendingSubagentStops={pendingSubagentStops}
          onOpenSubagentSession={onOpenSubagentSession}
        />
      ),
    })),
  ].sort(
    (a, b) =>
      (a.startedAt ?? Number.MAX_SAFE_INTEGER) - (b.startedAt ?? Number.MAX_SAFE_INTEGER) ||
      a.id.localeCompare(b.id),
  );
  const endedActivities: { id: string; result: ActivityResult; node: ReactNode }[] = [
    ...endedWorks.map((work) => {
      const result: ActivityResult =
        work.status === "failed" ? "failed" : work.status === "cancelled" ? "stopped" : "completed";
      return {
        id: `bash:${work.workId}`,
        result,
        node: (
          <EndedActivityItem
            title={work.title}
            summary={work.resultSummary}
            result={result}
            icon={<SquareTerminalIcon className="size-4" />}
            startedAt={work.startedAt}
            endedAt={work.endedAt}
            onOpen={onOpenBackgroundBash ? () => onOpenBackgroundBash(work) : undefined}
          />
        ),
      };
    }),
    ...endedRuns.map((run) => {
      const work = props.backgroundWorks?.find((item) => item.workId === run.runId);
      const result: ActivityResult =
        run.status === "errored" ? "failed" : run.status === "stopped" ? "stopped" : "completed";
      const title =
        work?.title && work.title !== run.runId
          ? work.title
          : intl.formatMessage({ id: "chat.toolCall.workflow.fallbackName" });
      return {
        id: `workflow:${run.runId}`,
        result,
        node: (
          <EndedActivityItem
            title={title}
            result={result}
            summary={run.error || run.resultPreview}
            icon={
              <span
                className={cn(
                  "mt-1 block size-1.5 rounded-full",
                  result === "completed"
                    ? "bg-success"
                    : result === "failed"
                      ? "bg-destructive"
                      : "bg-foreground-subtle",
                )}
              />
            }
            actors={run.actors}
            startedAt={work?.startedAt}
            endedAt={work?.endedAt}
            onOpen={
              run.toolCallId && onOpenWorkflowRun
                ? () =>
                    onOpenWorkflowRun({
                      runId: run.runId,
                      toolCallId: run.toolCallId!,
                      workflowName: title,
                    })
                : undefined
            }
          />
        ),
      };
    }),
    ...endedAgents.map((agent) => {
      const configuredColor = presentation.agentColor?.(agent.subagentType);
      const result: ActivityResult =
        agent.status === "failed"
          ? "failed"
          : agent.status === "cancelled"
            ? "stopped"
            : "completed";
      return {
        id: `agent:${agent.childSessionId}`,
        result,
        node: (
          <EndedActivityItem
            title={agent.title}
            result={result}
            summary={agent.summary}
            icon={
              <WorkflowAgentFace
                avatarIndex={undefined}
                name={agent.subagentType}
                color={configuredColor ? SUBAGENT_WORKFLOW_COLOR[configuredColor] : undefined}
                // Stop and failure must not fall back to undefined, otherwise the avatar would show the waiting three dots.
                status={
                  result === "completed" ? "done" : result === "failed" ? "failed" : undefined
                }
                idle={result === "stopped"}
                result={result}
                className="size-4 min-h-4! min-w-4!"
              />
            }
            startedAt={agent.startedAt}
            endedAt={agent.endedAt}
            onOpen={
              parentSessionId && onOpenSubagentSession
                ? () =>
                    onOpenSubagentSession({
                      parentSessionId,
                      rootSessionId: rootSessionId ?? parentSessionId,
                      childSessionId: agent.childSessionId,
                      subagentType: agent.subagentType,
                      title: agent.title,
                    })
                : undefined
            }
          />
        ),
      };
    }),
  ];
  // The old implementation used the turn's ended details to block the directory uniformly, so when a new terminal finished, the previous turn's history entry disappeared.
  // The two kinds of directory are shown independently by their own collapsed identity, coexisting with this turn's result; the first completion does not show the directory early.
  const hasSubagentDirectory = Boolean(
    props.activitySummaryDismissed?.subagentIds.length &&
    parentSessionId &&
    onOpenSubagentDirectory &&
    (props.endedSubagentCount ?? 0) > 0,
  );
  const hasWorkflowDirectory = Boolean(
    props.activitySummaryDismissed?.workflowRunIds.length &&
    parentSessionId &&
    onOpenWorkflowRunDirectory &&
    (props.endedWorkflowRunCount ?? 0) > 0,
  );
  const hasHistoryEntry = hasSubagentDirectory || hasWorkflowDirectory;
  // Collapsing details clears only old failures; Bash keeps only this turn's successes, while independent child/Workflow items persist across turns.
  const failedCount = endedActivities.filter((item) => item.result === "failed").length;
  const completedBashCount = endedWorks.filter((work) => work.status === "resultPending").length;
  const previewCompletedCount =
    workflowRuns.filter((run) => run.status === "completed").length +
    (props.endedSubagents ?? []).filter(
      (agent) => agent.status === "success" && !workflowChildren.has(agent.childSessionId),
    ).length;
  // null only means the full count is unknown and must not erase an already observed success state; undefined is for compatibility with the old CLI.
  const completedCount =
    props.completedActivityCount === null
      ? null
      : completedBashCount + (props.completedActivityCount ?? previewCompletedCount);
  const hasCompletedResult =
    (completedCount ?? 0) > 0 || completedBashCount + previewCompletedCount > 0;
  const activityResult: ActivityResult = failedCount
    ? "failed"
    : !hasCompletedResult && endedActivities.some((item) => item.result === "stopped")
      ? "stopped"
      : "completed";
  const activityLabel = activities.length
    ? "chat.capsule.activity.running"
    : activityResult === "stopped"
      ? "chat.capsule.activityLabel"
      : `chat.capsule.activity.${activityResult}`;
  const activityCount = activities.length || failedCount || completedCount;
  const avatarResult: ActivityResult | undefined = activities.length ? undefined : activityResult;
  // The avatar group keeps running and successful items and cannot reuse the summary status filter; each avatar shows its badge by its own facts.
  const avatarAgents = [
    ...model.runningSubagentWorks,
    ...(activities.length || avatarResult === "completed"
      ? (props.endedSubagents ?? []).filter(
          (agent) => agent.status === "success" && !workflowChildren.has(agent.childSessionId),
        )
      : endedAgents.filter((agent) =>
          avatarResult === "failed" ? agent.status === "failed" : agent.status === "cancelled",
        )),
  ];
  const activityAvatars = Array.from(
    new Map<
      string,
      {
        name: string;
        status: "running" | "done" | "failed" | undefined;
        result: ActivityResult | undefined;
        color?: string;
      }
    >([
      ...workflowRuns
        // A parent run stopping or failing does not revoke the fact that the actor completed; only the ended runs still visible this turn are added.
        .filter(
          (run) =>
            endedRuns.includes(run) ||
            (activities.length
              ? run.status === "running" || run.status === "pending" || run.status === "completed"
              : avatarResult === "completed" && run.status === "completed"),
        )
        .flatMap((run) =>
          run.actors
            .filter(
              (actor) =>
                actor.status === "completed" ||
                (activities.length && (run.status === "running" || run.status === "pending")),
            )
            .map(
              (actor) =>
                [
                  actor.sessionId || `${run.runId}:${actor.siteId}:${actor.ordinal}`,
                  {
                    name: actor.name || actor.siteId,
                    status:
                      actor.status === "completed"
                        ? "done"
                        : actor.status === "running"
                          ? "running"
                          : undefined,
                    result: actor.status === "completed" ? "completed" : undefined,
                  },
                ] as const,
            ),
        ),
      ...avatarAgents.map((agent) => {
        // The message area and run details already read the configured color, so the capsule and the ended details must use the same identity source.
        const configuredColor = presentation.agentColor?.(agent.subagentType);
        const result: ActivityResult | undefined =
          agent.status === "success"
            ? "completed"
            : agent.status === "failed"
              ? "failed"
              : agent.status === "cancelled"
                ? "stopped"
                : undefined;
        return [
          agent.childSessionId,
          {
            name: agent.subagentType,
            status:
              result === undefined
                ? agent.status === "running"
                  ? "running"
                  : undefined
                : result === "completed"
                  ? "done"
                  : result === "failed"
                    ? "failed"
                    : undefined,
            result,
            color: configuredColor ? SUBAGENT_WORKFLOW_COLOR[configuredColor] : undefined,
          },
        ] as const;
      }),
    ]).entries(),
  )
    // Waiting and running both have no result, and the old ordering would let three waiting actors crowd out the agents that are actually running.
    // Slots are first taken by running, waiting, ended, and then the display positions are arranged separately.
    .sort(
      ([, left], [, right]) =>
        Number(left.result !== undefined) - Number(right.result !== undefined) ||
        Number(right.status === "running") - Number(left.status === "running"),
    )
    .slice(0, 3)
    // Slot priority is not display order: after selection completed ones go left and in-progress ones go right, and the order must not be swapped before truncating.
    .sort(
      ([, left], [, right]) =>
        Number(right.result !== undefined) - Number(left.result !== undefined),
    );

  const goal = model.goal;
  const goalSeconds = goal ? getConversationGoalElapsedSeconds(goal, now) : 0;
  const goalDuration = formatDurationUnits(goalSeconds, intl.formatMessage);
  const goalStatus =
    goal && goal.status !== "active"
      ? intl.formatMessage({ id: `chat.capsule.goal.${goal.status}` })
      : "";
  const todoStatus = model.plan?.items.some((item) => item.status === "inProgress")
    ? "running"
    : model.plan && model.plan.completedCount === model.plan.totalCount
      ? "completed"
      : "pending";
  return (
    <>
      {goal ? (
        <StatusCapsule
          id="goal"
          icon={
            goal.status === "verified" ? (
              <CircleCheckBigIcon className="size-4 text-success" />
            ) : (
              <GoalIcon className="size-4" />
            )
          }
          label={goal.summaryTitle || goal.objective}
          secondary={
            goal.status !== "verified"
              ? goal.status === "active"
                ? goalDuration
                : goalStatus
              : undefined
          }
        >
          <GoalStatusSection
            model={model}
            onPauseGoal={props.onPauseGoal}
            onResumeGoal={props.onResumeGoal}
          />
        </StatusCapsule>
      ) : null}
      {model.plan?.totalCount ? (
        <StatusCapsule
          id="todo"
          icon={
            model.plan.completedCount === model.plan.totalCount ? (
              <CheckCircle2Icon className="size-4 text-success" />
            ) : (
              <ListChecksIcon className="size-4" />
            )
          }
          label={intl.formatMessage({ id: "chat.capsule.todo." + todoStatus })}
          secondary={`${model.plan.completedCount}/${model.plan.totalCount}`}
        >
          <PlanStatusSection model={model} />
        </StatusCapsule>
      ) : null}
      {canGit ? (
        <StatusCapsule
          id="git"
          icon={<FileDiffIcon className="size-4" />}
          label={intl.formatMessage(
            { id: "chat.capsule.files" },
            { count: files.length || props.gitDirtyFileCount || 0 },
          )}
          secondary={
            <>
              <span className="text-diff-added">+{props.gitWorktreeChangeSummary?.added ?? 0}</span>
              <span className="text-diff-removed">
                −{props.gitWorktreeChangeSummary?.removed ?? 0}
              </span>
            </>
          }
        >
          {/* The scroll viewport reaches the panel edge, and the spacing is put inside the content, so the scrollbar does not get inset by the outer p-2. */}
          <ScrollFadeViewport
            data-testid="status-git-files"
            className="-mx-2 max-h-64 flex-none overscroll-y-contain px-2"
          >
            {changes.map(({ change, source }) => (
              <button
                key={source + ":" + change.path}
                type="button"
                title={`${change.workspaceRelativePath || change.path} · ${intl.formatMessage({ id: "chat.capsule." + source })}`}
                aria-label={`${change.workspaceRelativePath || change.path} ${intl.formatMessage({ id: "chat.capsule." + source })} ${change.added + change.removed > 0 ? `+${change.added} -${change.removed}` : intl.formatMessage({ id: "chat.capsule.fileChanged" })}`}
                className="flex w-full items-center gap-2 rounded-lg p-2 text-left text-ui-base hover:bg-hover"
                onClick={closeOnNavigate(() => gitData?.openChange(change.path, source))}
              >
                <FileDisplayIcon
                  src={resolveFileDisplayDescriptor(change.path).fileIconSrc}
                  size={16}
                  className="shrink-0"
                />
                <span className="min-w-0 flex-1 truncate">
                  {resolveFileDisplayDescriptor(change.path).fileName}
                </span>
                {change.added + change.removed > 0 ? (
                  <span className="shrink-0">
                    <span className="text-diff-added">+{change.added}</span>{" "}
                    <span className="text-diff-removed">-{change.removed}</span>
                  </span>
                ) : null}
              </button>
            ))}
          </ScrollFadeViewport>
          {gitSummary ? (
            <div>
              {/* The divider has its own spacing, to avoid uneven top and bottom spacing caused by one-sided padding of the action area. */}
              {changes.length > 0 ? (
                <div aria-hidden="true" className="my-1 border-t-[0.5px] border-border/50" />
              ) : null}
              <Button
                data-testid="status-git-view-all"
                variant="ghost"
                className="h-8 w-full justify-start gap-2 rounded-lg border-0 px-2 text-left text-ui-base"
                disabled={!onOpenGitReview}
                onClick={() => onOpenGitReview?.(props.gitWorktreeReviewSourceId ?? undefined)}
              >
                <FileDiffIcon className="size-4" />
                <span className="min-w-0 flex-1 text-left">
                  {intl.formatMessage({ id: "chat.statusPanel.viewAllChanges" })}
                </span>
                <span className="shrink-0 text-ui-sm text-foreground-subtle">
                  {files.length || props.gitDirtyFileCount || 0}
                </span>
              </Button>
              {onRefreshGit ? (
                <div data-testid="status-git-current-branch">
                  <HostedGitBranchSwitcher
                    restoreFocusToTrigger
                    workspacePath={gitCwd ?? workspacePath}
                    gitSummary={gitSummary}
                    dirtyFileCount={files.length || props.gitDirtyFileCount || 0}
                    onRefreshGit={onRefreshGit}
                    onModalOpen={() => capsuleContext?.setOpen(null)}
                    className="min-w-0 w-full p-0"
                    triggerClassName="h-8 w-full justify-start gap-2 rounded-lg border-0 px-2 text-left text-ui-base [&_svg]:shrink-0 [&_[data-branch-switcher-primary-icon]]:text-foreground"
                    renderTriggerLabel={(label) => (
                      <span className="min-w-0 flex-1">
                        <StatusCapsuleTitle title={label} />
                      </span>
                    )}
                  />
                </div>
              ) : (
                <div
                  data-testid="status-git-current-branch"
                  title={branchLabel}
                  className="flex h-8 w-full min-w-0 items-center gap-2 px-2 text-ui-base"
                >
                  <GitBranchIcon className="size-4 shrink-0" />
                  <StatusCapsuleTitle title={branchLabel} />
                </div>
              )}
              {onRefreshGit ? (
                <GitActionMenu
                  workspacePath={gitCwd ?? workspacePath}
                  workspaceIdentity={workspaceIdentity}
                  gitSummary={gitSummary}
                  activeTaskChangeSummary={props.activeTaskChangeSummary ?? null}
                  onRefreshGit={onRefreshGit}
                  triggerLayout="status-row"
                />
              ) : null}
            </div>
          ) : null}
        </StatusCapsule>
      ) : null}
      {activities.length > 0 || endedActivities.length > 0 || hasHistoryEntry ? (
        <StatusCapsule
          id="activity"
          // The count and the actual rendering share one dedup model; the ended summary is not counted in the running count.
          dataAttributes={{
            "data-background-bash-count": model.runningBashWorks.length,
            "data-background-workflow-count": model.runningWorkflowRuns.length,
            "data-background-subagent-count": model.runningSubagentWorks.length,
            "data-background-total-count": activities.length,
          }}
          icon={
            <span className="relative flex">
              {activityAvatars.length ? (
                <span className="isolate flex -space-x-1.5" aria-hidden="true">
                  {activityAvatars.map(([id, avatar], index) => (
                    // The badge is drawn at the avatar's bottom left; the later avatar is placed on top as a whole, so its own badge is not covered by the previous avatar.
                    <span
                      key={id}
                      className="relative size-4 shrink-0"
                      style={{ zIndex: index + 1 }}
                    >
                      <WorkflowAgentFace
                        avatarIndex={undefined}
                        name={avatar.name}
                        color={avatar.color}
                        status={avatar.status}
                        result={avatar.result}
                        idle={avatar.result === "stopped"}
                        motionPaused={Boolean(avatar.result)}
                        outlineColor="var(--color-input)"
                        className="relative size-4 min-h-4! min-w-4!"
                      />
                    </span>
                  ))}
                </span>
              ) : (
                <MonitorActivityIcon className="size-4" aria-hidden="true" />
              )}
              {!activityAvatars.length && !activities.length && endedActivities.length > 0 ? (
                <svg
                  aria-hidden
                  className="pointer-events-none absolute bottom-0 left-0 size-4 overflow-visible"
                  viewBox="0 0 20 20"
                >
                  <AgentResultBadge result={activityResult} />
                </svg>
              ) : null}
            </span>
          }
          label={intl.formatMessage({ id: activityLabel })}
          secondary={
            activityCount ||
            (endedActivities.length > 0 && activityResult === "stopped"
              ? intl.formatMessage({ id: `chat.capsule.activity.${activityResult}` })
              : activityCount === null
                ? undefined
                : 0)
          }
        >
          <div className="max-h-72 overflow-y-auto">
            {[...activities, ...endedActivities].map((activity) => (
              <ul key={activity.id} data-activity-id={activity.id}>
                {activity.node}
              </ul>
            ))}
          </div>
          {hasHistoryEntry ? (
            <>
              <EndedDirectoryRow
                count={hasSubagentDirectory ? (props.endedSubagentCount ?? 0) : 0}
                icon={<SubagentCollectionIcon className="size-4 min-h-4! min-w-4!" />}
                label={intl.formatMessage({ id: "sidePane.subagentDirectory" })}
                testId="activity-subagent-directory"
                separated={activities.length + endedActivities.length > 0}
                onOpen={
                  parentSessionId && onOpenSubagentDirectory
                    ? () =>
                        onOpenSubagentDirectory?.({
                          parentSessionId,
                          rootSessionId: rootSessionId ?? parentSessionId,
                        })
                    : undefined
                }
              />
              <EndedDirectoryRow
                count={hasWorkflowDirectory ? (props.endedWorkflowRunCount ?? 0) : 0}
                icon={<WorkflowIcon className="size-4 shrink-0 text-foreground-subtle" />}
                label={intl.formatMessage({ id: "sidePane.workflowDirectory" })}
                testId="activity-workflow-directory"
                separated={activities.length + endedActivities.length > 0 && !hasSubagentDirectory}
                onOpen={
                  parentSessionId && onOpenWorkflowRunDirectory
                    ? () => onOpenWorkflowRunDirectory?.({ parentSessionId })
                    : undefined
                }
              />
            </>
          ) : null}
        </StatusCapsule>
      ) : null}
    </>
  );
}

export const ConversationStatusPanel = memo(ConversationStatusPanelImpl);
